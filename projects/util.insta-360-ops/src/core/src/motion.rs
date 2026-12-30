//! X3, X4 and X5 inertial samples and an offline camera-to-world orientation estimate.
//! See docs/MOTION.md for clock, axis, and filtering conventions.
use crate::trailer::{Trailer, Value, fields};
use anyhow::{Context, Result, bail, ensure};
use std::{
    array::from_fn,
    io::{BufWriter, Write},
    path::Path,
};

type V = [f64; 3];
type Matrix = [V; 3];

/// How an output ray is mapped into the camera. Values are shared with the native renderer.
#[repr(u8)]
#[derive(Debug, Copy, Clone, Default, PartialEq, Eq)]
pub enum Orientation {
    Raw = 0,
    Horizon = 1,
    #[default]
    Full = 2,
    Stitched = 3,
}

impl Orientation {
    /// Select the correction to apply to a world-to-camera matrix from [Motion::rotation].
    pub fn apply(self, matrix: Matrix) -> Matrix {
        match self {
            Self::Raw | Self::Stitched => Q::ID.matrix(),
            Self::Full => matrix,
            Self::Horizon => {
                // The second column is world up in the camera frame. Apply only
                // the shortest swing from world up to that vector, leaving twist
                // around gravity to the operator. Projecting the optical axis
                // onto the ground instead turns a downward swing into a pan.
                let [x, y, z] = matrix.map(|row| row[1]);
                Q::level([-x, y, -z]).matrix()
            }
        }
    }
}

/// User correction relative to the auto-stabilized sphere. Angles use tenths
/// of a degree so repeated stepper changes return exactly to zero.
#[derive(Default, Debug, Clone, Copy, PartialEq, Eq)]
pub struct Offset {
    pub roll: i32,
    pub pitch: i32,
    pub yaw: i32,
}

#[derive(Default, Debug, Clone, Copy, PartialEq, Eq)]
pub struct Stabilization {
    pub mode: Orientation,
    pub offset: Offset,
}

impl From<Orientation> for Stabilization {
    fn from(mode: Orientation) -> Self {
        Self {
            mode,
            offset: Offset::default(),
        }
    }
}

impl Stabilization {
    pub fn active_offset(self) -> Offset {
        match self.mode {
            Orientation::Full | Orientation::Horizon => self.offset,
            _ => Offset::default(),
        }
    }

    pub fn apply(self, pose: Matrix) -> Matrix {
        let base = self.mode.apply(pose);
        let Offset { roll, pitch, yaw } = self.active_offset();
        if [roll, pitch, yaw] == [0; 3] {
            return base;
        }
        // Sample through the corrected axes before auto-stabilization.
        // Positive values roll clockwise, look up and turn right.
        let half = |value: i32| (value as f64 * 0.05).to_radians().sin_cos();
        let (sy, cy) = half(yaw);
        let (sp, cp) = half(pitch);
        let (sr, cr) = half(roll);
        let trim = Q([cy, 0., -sy, 0.])
            .compose(Q([cp, sp, 0., 0.]))
            .compose(Q([cr, 0., 0., sr]))
            .matrix();
        base.map(|row| from_fn(|j| row[0] * trim[0][j] + row[1] * trim[1][j] + row[2] * trim[2][j]))
    }
}

fn norm(v: V) -> f64 {
    v.iter().map(|x| x * x).sum::<f64>().sqrt()
}

// Unit quaternion, scalar first. Composition acts on column vectors, rightmost first.
#[derive(Clone, Copy, Debug)]
struct Q([f64; 4]);

impl Q {
    const ID: Self = Self([1., 0., 0., 0.]);

    fn unit(q: [f64; 4]) -> Self {
        let n = q.iter().map(|x| x * x).sum::<f64>().sqrt();
        Self(q.map(|x| x / n))
    }

    fn compose(self, other: Self) -> Self {
        let [a, b, c, d] = self.0;
        let [w, x, y, z] = other.0;
        Self::unit([
            a * w - b * x - c * y - d * z,
            a * x + b * w + c * z - d * y,
            a * y - b * z + c * w + d * x,
            a * z + b * y - c * x + d * w,
        ])
    }

    fn matrix(self) -> Matrix {
        let [w, x, y, z] = self.0;
        [
            [
                1. - 2. * (y * y + z * z),
                2. * (x * y - w * z),
                2. * (x * z + w * y),
            ],
            [
                2. * (x * y + w * z),
                1. - 2. * (x * x + z * z),
                2. * (y * z - w * x),
            ],
            [
                2. * (x * z - w * y),
                2. * (y * z + w * x),
                1. - 2. * (x * x + y * y),
            ],
        ]
    }

    fn rotate(self, v: V) -> V {
        self.matrix()
            .map(|r| r[0] * v[0] + r[1] * v[1] + r[2] * v[2])
    }

    // Shortest rotation taking measured up to +Y. Inverted cameras need a
    // definite 180° axis since the cross product vanishes at the antipode.
    fn level([x, y, z]: V) -> Self {
        let w = norm([x, y, z]) + y;
        if w < 1e-12 {
            Self([0., 1., 0., 0.])
        } else {
            Self::unit([w, -z, 0., x])
        }
    }
}

struct Sample {
    us: u64,
    sensor: [f64; 6],
    pose: Q,
}

// See telemetry-parser/src/insta360/{record.rs,mod.rs}: is_raw_gyro
// selects both the record layout and the unit of the camera clock.
// Never infer the layout from length: 280 bytes is valid for either.
#[derive(Debug, Copy, Clone, PartialEq, Eq)]
pub(crate) enum ImuFormat {
    Counts,
    Physical,
}

impl ImuFormat {
    pub(crate) fn read(meta: &[(u32, Value<'_>)]) -> Result<Self> {
        match meta.iter().find(|v| v.0 == 62).map(|v| v.1) {
            Some(Value::Varint(1)) => Ok(Self::Counts),
            None | Some(Value::Varint(0)) => Ok(Self::Physical),
            _ => bail!("invalid is_raw_gyro flag"),
        }
    }

    pub(crate) fn micros(self, stamp: u64) -> Result<u64> {
        match self {
            Self::Counts => Ok(stamp),
            Self::Physical => stamp.checked_mul(1000).context("IMU timestamp overflow"),
        }
    }
}

struct Config {
    format: ImuFormat,
    origin_us: f64,
    g_per_unit: f64,
    dps_per_unit: f64,
}

impl Config {
    fn read(bytes: &[u8]) -> Result<Self> {
        let meta = fields(bytes)?;
        let get = |id| meta.iter().find(|f| f.0 == id).map(|f| f.1);
        // telemetry-parser/src/insta360/mod.rs groups v3 X3/X4/X5
        // bodies under one IMU convention. Earlier layouts use another
        // orientation table, so do not extend the X5 mapping to those.
        match get(2) {
            Some(Value::Bytes(b"Insta360 X5")) => {}
            Some(Value::Bytes(b"Insta360 X3" | b"Insta360 X4")) => {
                let Some(Value::Bytes(data)) = get(54) else {
                    bail!("X3/X4 IMU requires offset_v3 calibration")
                };
                let fields = std::str::from_utf8(data)?
                    .split('_')
                    .take(41)
                    .collect::<Vec<_>>();
                ensure!(
                    matches!(
                        (fields.first().copied(), fields.len()),
                        (Some("1"), 21) | (Some("2"), 40)
                    ) && fields
                        .iter()
                        .all(|n| n.parse::<f64>().is_ok_and(f64::is_finite)),
                    "invalid X3/X4 offset_v3 calibration"
                );
            }
            _ => bail!("unsupported IMU axis convention (expected Insta360 X3, X4 or X5)"),
        }
        let format = ImuFormat::read(&meta)?;
        let Some(Value::Varint(start)) = get(24) else {
            bail!("missing first-frame timestamp")
        };
        let offset_ms = match (get(29), get(28)) {
            (Some(Value::Varint(1)), Some(Value::Fixed64(n))) => f64::from_bits(n),
            (None | Some(Value::Varint(0)), _) => 0.,
            _ => bail!("missing IMU time offset"),
        };
        ensure!(
            offset_ms.is_finite() && offset_ms.abs() <= 1000.,
            "invalid IMU time offset"
        );
        let origin_us = format.micros(start)? as f64 + offset_ms * 1000.;
        if format == ImuFormat::Physical {
            return Ok(Self {
                format,
                origin_us,
                g_per_unit: 1.,
                dps_per_unit: 1f64.to_degrees(),
            });
        }
        let Some(Value::Bytes(bytes)) = get(65) else {
            bail!("missing IMU scales")
        };
        let cfg = fields(bytes)?;
        let scale = |id| -> Result<f64> {
            let Some((_, Value::Varint(n @ 1..=65535))) = cfg.iter().find(|f| f.0 == id) else {
                bail!("invalid IMU range {id}")
            };
            Ok(*n as f64 / 32768.)
        };
        Ok(Self {
            format,
            origin_us,
            g_per_unit: scale(1)?,
            dps_per_unit: scale(2)?,
        })
    }

    // Nominal rig axes with the same forward lens as our X5 stitcher:
    // -Z forward, +X right, +Y up. This is a body-axis conversion, not
    // a correction for each individual camera's lens mounting error.
    fn values(&self, s: &Sample) -> (V, V) {
        let [a, b, c, x, y, z] = s.sensor;
        (
            [c, -a, -b].map(|v| v * self.g_per_unit),
            [z, -x, -y].map(|v| v * self.dps_per_unit),
        )
    }
}

pub struct Motion {
    cfg: Config,
    samples: Vec<Sample>,
}

pub fn load(path: &Path) -> Result<Motion> {
    let data = Trailer::read(path)?;
    load_from(path, &data, &data.payload(path, 1)?)
}

/// Reuse the trailer and metadata already read for lens calibration on this file.
pub fn load_from(path: &Path, data: &Trailer, meta: &[u8]) -> Result<Motion> {
    Motion::decode(Config::read(meta)?, &data.payload(path, 3)?)
}

impl Motion {
    fn decode(cfg: Config, bytes: &[u8]) -> Result<Self> {
        let stride = match cfg.format {
            ImuFormat::Counts => 20,
            ImuFormat::Physical => 56,
        };
        ensure!(
            !bytes.is_empty() && bytes.len().is_multiple_of(stride),
            "empty or partial {stride}-byte IMU record"
        );
        let mut samples = Vec::with_capacity(bytes.len() / stride);
        let mut prev = None;
        for row in bytes.chunks_exact(stride) {
            let us = cfg
                .format
                .micros(u64::from_le_bytes(row[..8].try_into()?))?;
            if let Some(last) = prev {
                ensure!(
                    us > last && us - last <= 10_000,
                    "discontinuous IMU clock at {us} µs"
                );
            }
            prev = Some(us);
            let sensor = match cfg.format {
                ImuFormat::Counts => from_fn(|i| {
                    let n = u16::from_le_bytes([row[8 + 2 * i], row[9 + 2 * i]]);
                    f64::from(n) - 32768.
                }),
                ImuFormat::Physical => {
                    let mut values = [0.; 6];
                    for (v, channel) in values.iter_mut().zip(row[8..].chunks_exact(8)) {
                        *v = f64::from_le_bytes(channel.try_into()?);
                        ensure!(
                            v.is_finite() && v.abs() <= 65535.,
                            "invalid floating IMU sample at {us} µs"
                        );
                    }
                    values
                }
            };
            samples.push(Sample {
                us,
                sensor,
                pose: Q::ID,
            });
        }
        let mut m = Self { cfg, samples };
        m.fuse()?;
        Ok(m)
    }

    // Estimate a constant gyro bias only when enough half-second windows
    // resemble rest. Keep the measured channels unmodified in the CSV.
    fn bias(&self) -> V {
        let mut estimates = Vec::new();
        for window in self.samples.as_chunks::<500>().0 {
            let mut sum = [0.; 3];
            let mut sum_sq = 0.;
            for s in window {
                let (_, w) = self.cfg.values(s);
                for i in 0..3 {
                    sum[i] += w[i];
                    sum_sq += w[i] * w[i];
                }
            }
            let mean = sum.map(|x| x / 500.);
            let speed = norm(mean);
            if speed < 1. && sum_sq / 500. - speed * speed < 0.25 {
                estimates.push(mean);
            }
        }
        if estimates.len() < 4 {
            return [0.; 3];
        }
        let mid = estimates.len() / 2;
        from_fn(|i| {
            estimates
                .select_nth_unstable_by(mid, |a, b| a[i].total_cmp(&b[i]))
                .1[i]
        })
    }

    fn fuse(&mut self) -> Result<()> {
        let bias = self.bias();
        let mut q = Q::ID;
        let first = self.samples[0].us;
        let mut last = first;
        let mut sum = [0.; 3];
        let mut previous = [0.; 3];
        for sample in &mut self.samples {
            let (a, w) = self.cfg.values(sample);
            let dt = (sample.us - last) as f64 * 1e-6;
            let [x, y, z]: V =
                from_fn(|i| ((w[i] + previous[i]) * 0.5 - bias[i]).to_radians() * dt);
            let angle = norm([x, y, z]);
            if angle > 0. {
                let (s, c) = (0.5 * angle).sin_cos();
                let k = s / angle;
                q = q.compose(Q([c, x * k, y * k, z * k]));
            }
            sample.pose = q;
            // Estimate initial gravity in a common frame, even during a turn.
            if sample.us - first < 1_000_000 {
                let up = q.rotate(a);
                sum = from_fn(|i| sum[i] + up[i]);
            }
            last = sample.us;
            previous = w;
        }
        ensure!(norm(sum) > 1e-6, "cannot infer up from the accelerometer");
        let mut correction = Q::level(sum);
        last = first;
        for s in &mut self.samples {
            let dt = (s.us - last) as f64 * 1e-6;
            let (a, _) = self.cfg.values(s);
            let mag = norm(a);
            // A horizontal correction proportional to measured_up × +Y.
            // Downweight impacts. Gravity alone supplies no heading reference.
            if (mag - 1.).abs() < 0.35 {
                let [x, _, z] = correction.compose(s.pose).rotate(a);
                let gain = 0.5 * dt / 1.5 / mag * (1. - (mag - 1.).abs() / 0.35);
                correction = Q::unit([1., -z * gain, 0., x * gain]).compose(correction);
            }
            s.pose = correction.compose(s.pose);
            last = s.us;
        }
        // Strip the twist about world up at frame zero, retaining the tilt.
        let [w, _, y, _] = self.pose(0.).0;
        if w.hypot(y) > 1e-6 {
            let zero = Q::unit([w, 0., -y, 0.]);
            for s in &mut self.samples {
                s.pose = zero.compose(s.pose);
            }
        }
        Ok(())
    }

    fn pose(&self, seconds: f64) -> Q {
        let clock = self.cfg.origin_us + seconds * 1e6;
        let k = self.samples.partition_point(|s| (s.us as f64) < clock);
        if k == 0 {
            return self.samples[0].pose;
        }
        let a = &self.samples[k - 1];
        let Some(b) = self.samples.get(k) else {
            return a.pose;
        };
        let t = (clock - a.us as f64) / (b.us - a.us) as f64;
        Q::unit(from_fn(|i| a.pose.0[i] * (1. - t) + b.pose.0[i] * t))
    }

    /// Scalar-first camera-to-world unit quaternion at the requested motion time.
    pub fn quaternion(&self, seconds: f64) -> [f64; 4] {
        self.pose(seconds).0
    }

    /// Rotate world rays into the source camera frame. Rows multiply column vectors.
    pub fn rotation(&self, seconds: f64) -> Matrix {
        let r = self.pose(seconds).matrix();
        from_fn(|i| from_fn(|j| r[j][i]))
    }

    pub fn csv(&self, out: impl Write) -> Result<()> {
        let mut out = BufWriter::new(out);
        let columns = match self.cfg.format {
            ImuFormat::Counts => "raw_ax,raw_ay,raw_az,raw_gx,raw_gy,raw_gz",
            ImuFormat::Physical => {
                "sensor_ax_g,sensor_ay_g,sensor_az_g,sensor_gx_rad_s,sensor_gy_rad_s,sensor_gz_rad_s"
            }
        };
        writeln!(
            out,
            "time_s,sensor_us,{columns},ax_g,ay_g,az_g,gx_dps,gy_dps,gz_dps,qw,qx,qy,qz"
        )?;
        for s in &self.samples {
            let t = (s.us as f64 - self.cfg.origin_us) * 1e-6;
            let [a, b, c, d, e, f] = s.sensor;
            let ([ax, ay, az], [gx, gy, gz]) = self.cfg.values(s);
            let [w, x, y, z] = s.pose.0;
            writeln!(
                out,
                "{t:.9},{},{a},{b},{c},{d},{e},{f},{ax:.9},{ay:.9},{az:.9},{gx:.9},{gy:.9},{gz:.9},{w:.10},{x:.10},{y:.10},{z:.10}",
                s.us
            )?;
        }
        out.flush()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config() -> Config {
        Config {
            format: ImuFormat::Counts,
            origin_us: 0.,
            g_per_unit: 1. / 1024.,
            dps_per_unit: 2000. / 32768.,
        }
    }

    fn row(us: u64, counts: [i16; 6]) -> Vec<u8> {
        let mut row = us.to_le_bytes().to_vec();
        for n in counts {
            row.extend_from_slice(&((i32::from(n) + 32768) as u16).to_le_bytes());
        }
        row
    }

    // Compose a camera pose in degrees, then invert it for ray sampling.
    fn sampling(yaw: f64, pitch: f64, roll: f64) -> Matrix {
        let (y, w) = (yaw.to_radians() / 2.).sin_cos();
        let (x, v) = (pitch.to_radians() / 2.).sin_cos();
        let (z, u) = (roll.to_radians() / 2.).sin_cos();
        let pose = Q([w, 0., y, 0.])
            .compose(Q([v, x, 0., 0.]))
            .compose(Q([u, 0., 0., z]))
            .matrix();
        from_fn(|i| from_fn(|j| pose[j][i]))
    }

    fn close(a: Matrix, b: Matrix) {
        for (x, y) in a.iter().flatten().zip(b.iter().flatten()) {
            assert!((x - y).abs() < 1e-10, "{a:?} != {b:?}");
        }
    }

    #[test]
    fn trim_is_relative_to_each_automatic_mode_and_bypassed_elsewhere() {
        let pose = sampling(69., -24., 16.);
        let offset = Offset {
            roll: 127,
            pitch: -45,
            yaw: 210,
        };
        for mode in [
            Orientation::Raw,
            Orientation::Stitched,
            Orientation::Full,
            Orientation::Horizon,
        ] {
            let base = mode.apply(pose);
            assert_eq!(Stabilization::from(mode).apply(pose), base);
            let adjusted = Stabilization { mode, offset }.apply(pose);
            if matches!(mode, Orientation::Raw | Orientation::Stitched) {
                assert_eq!(adjusted, base);
            } else {
                let trim = Stabilization { mode, offset }.apply(Q::ID.matrix());
                close(
                    adjusted,
                    base.map(|row| from_fn(|j| (0..3).map(|i| row[i] * trim[i][j]).sum())),
                );
                assert_ne!(adjusted, base);
            }
        }
    }

    #[test]
    fn trim_uses_tenths_of_degrees_and_viewer_directions() {
        let apply = |roll, pitch, yaw| {
            Stabilization {
                mode: Orientation::Full,
                offset: Offset { roll, pitch, yaw },
            }
            .apply(Q::ID.matrix())
        };
        close(apply(9, 0, 0), sampling(0., 0., -0.9));
        close(apply(0, 900, 0), sampling(0., -90., 0.));
        close(apply(0, 0, 900), sampling(90., 0., 0.));
    }

    #[test]
    fn orientation_preserves_or_removes_the_requested_axes() {
        let m = sampling(125., -32., 19.);
        assert_eq!(Orientation::Raw.apply(m), Q::ID.matrix());
        assert_eq!(Orientation::default(), Orientation::Full);
        assert_eq!(Orientation::Full.apply(m), m);
        assert_eq!(Orientation::Stitched.apply(m), Q::ID.matrix());
        close(
            Orientation::Horizon.apply(m),
            Orientation::Horizon.apply(sampling(0., -32., 19.)),
        );
        close(
            Orientation::Horizon.apply(sampling(125., -32., 0.)),
            sampling(0., -32., 0.),
        );
        close(
            Orientation::Horizon.apply(sampling(-128., 0., 0.)),
            Q::ID.matrix(),
        );
    }

    #[test]
    fn horizon_preserves_up_through_vertical() {
        for sign in [-1., 1.] {
            for pitch in [89.99999, 90., 90.00001] {
                close(
                    Orientation::Horizon.apply(sampling(179., sign * pitch, 0.)),
                    sampling(0., sign * pitch, 0.),
                );
            }
            for pitch in [84., 87., 89., 90.] {
                let m = sampling(-177., sign * pitch, 38.);
                let h = Orientation::Horizon.apply(m);
                assert!(h.iter().zip(m).all(|(a, b)| (a[1] - b[1]).abs() < 1e-10));
                close(
                    h,
                    Orientation::Horizon.apply(sampling(12., sign * pitch, 38.)),
                );
                for row in h {
                    assert!((norm(row) - 1.).abs() < 1e-10);
                }
            }
        }
    }

    #[test]
    fn horizon_does_not_pan_during_oblique_swings_past_vertical() {
        // A tilted grip turns both X and Z gyro channels during an up/down swing.
        // After leveling, only the intended turn about world up should remain.
        for yaw in [0_f64, -72., 179., 210.] {
            let (y, w) = (yaw.to_radians() / 2.).sin_cos();
            let heading = Q([w, 0., y, 0.]);
            for degrees in -150..=150 {
                let (s, c) = ((degrees as f64).to_radians() / 2.).sin_cos();
                let tilt = Q([c, 0.96 * s, 0., -0.28 * s]);
                let camera = heading.compose(tilt).matrix();
                let inverse = from_fn(|i| from_fn(|j| camera[j][i]));
                let corrected = Orientation::Horizon.apply(inverse);
                let world: Matrix =
                    from_fn(|i| from_fn(|j| (0..3).map(|k| camera[i][k] * corrected[k][j]).sum()));
                close(world, heading.matrix());
            }
        }
    }

    fn v3_meta(model: u8) -> Vec<u8> {
        let mut meta = b"\x12\x0bInsta360 X".to_vec();
        meta.push(model);
        // Synthetic two-lens v3 layout. The clock starts at 100 device ticks.
        let calibration = format!("2{}{}", "_1".repeat(38), "_3");
        meta.extend([0xc0, 1, 100, 0xb2, 3, calibration.len() as u8]);
        meta.extend(calibration.bytes());
        meta.extend([0xe8, 1, 1, 0xe1, 1]);
        meta.extend(1.6f64.to_le_bytes());
        meta
    }

    #[test]
    fn v3_raw_models_use_declared_ranges_and_require_a_known_axis_family() {
        for model in *b"34" {
            let mut meta = v3_meta(model);
            meta.extend([0xf0, 3, 1]);
            assert!(Config::read(&meta).is_err()); // no invented sensor ranges
            meta.extend([0x8a, 4, 5, 8, 16, 16, 0xd0, 0x0f]);
            let cfg = Config::read(&meta).unwrap();
            assert_eq!(cfg.origin_us, 1700.);
            let m = Motion::decode(cfg, &row(1700, [-2048, 0, 0, 16384, 0, -32768])).unwrap();
            assert_eq!(
                m.cfg.values(&m.samples[0]),
                ([0., 1., 0.], [-2000., -1000., 0.])
            );
            meta[16] = 0xba; // no offset_v3
            assert!(Config::read(&meta).is_err());
        }
        assert!(Config::read(&v3_meta(b'9')).is_err());
    }

    #[test]
    fn floating_imu_preserves_physical_channels_and_converts_clock_and_rates() {
        let meta = v3_meta(b'3');
        let cfg = Config::read(&meta).unwrap();
        assert_eq!(cfg.origin_us, 101600.);
        // Five rows (280 bytes) also divide into fourteen 20-byte rows.
        let mut rows = Vec::new();
        for t in 100_u64..105 {
            rows.extend(t.to_le_bytes());
            for value in [-1., 0., 0., -std::f64::consts::FRAC_PI_2, 0., 0.] {
                rows.extend(value.to_le_bytes());
            }
        }
        let m = Motion::decode(cfg, &rows).unwrap();
        assert_eq!(m.samples.len(), 5);
        assert_eq!(m.cfg.values(&m.samples[0]), ([0., 1., 0.], [0., 90., 0.]));
        close(m.rotation(0.002), sampling(0.18, 0., 0.));
        let mut csv = Vec::new();
        m.csv(&mut csv).unwrap();
        let csv = String::from_utf8(csv).unwrap();
        assert!(csv.contains("sensor_gx_rad_s"));
        assert!(
            csv.lines()
                .nth(1)
                .unwrap()
                .starts_with("-0.001600000,100000,-1,0,0,")
        );
        let mut explicit = meta.clone();
        explicit.extend([0xf0, 3, 0]);
        assert_eq!(Config::read(&explicit).unwrap().format, ImuFormat::Physical);
        rows[8..16].copy_from_slice(&f64::NAN.to_le_bytes());
        assert!(Motion::decode(Config::read(&meta).unwrap(), &rows).is_err());
        assert!(Motion::decode(Config::read(&meta).unwrap(), &rows[1..]).is_err());
    }

    #[test]
    fn field_clock_scales_and_csv() {
        // X5, start 100 µs, raw IMU, range 32 g / 2000 dps, 1.6 ms offset.
        let mut meta=b"\x12\x0bInsta360 X5\xc0\x01\x64\xf0\x03\x01\x8a\x04\x05\x08\x20\x10\xd0\x0f\xe8\x01\x01\xe1\x01".to_vec();
        meta.extend_from_slice(&1.6_f64.to_le_bytes());
        let cfg = Config::read(&meta).unwrap();
        assert_eq!(cfg.origin_us, 1700.);
        let m = Motion::decode(cfg, &row(700, [-1024, 0, 0, 16384, 0, -32768])).unwrap();
        let mut csv = Vec::new();
        m.csv(&mut csv).unwrap();
        let csv = String::from_utf8(csv).unwrap();
        let sample = csv.lines().nth(1).unwrap();
        assert!(sample.starts_with("-0.001000000,700,-1024,0,0,16384,0,-32768,"));
        assert_eq!(
            sample.split(',').count(),
            csv.lines().next().unwrap().split(',').count()
        );
        assert_eq!(
            m.cfg.values(&m.samples[0]),
            ([0., 1., 0.], [-2000., -1000., 0.])
        );
        meta[2] = b'X';
        assert!(Config::read(&meta).is_err());
    }

    #[test]
    fn up_is_second_column_even_when_inverted() {
        for (a, b, c) in [
            (1024, 0, 0),
            (-1024, 0, 0),
            (0, 1024, 0),
            (0, 0, 1024),
            (-800, -300, 200),
        ] {
            let m = Motion::decode(config(), &row(0, [a, b, c, 0, 0, 0])).unwrap();
            let v = [c as f64, -(a as f64), -(b as f64)];
            let up = m.rotation(0.).map(|r| r[1]);
            assert!(norm(from_fn(|i| up[i] - v[i] / norm(v))) < 1e-10);
        }
    }

    #[test]
    fn yaw_is_relative_to_first_frame_and_inverse_for_sampling() {
        let mut cfg = config();
        cfg.origin_us = 100_000.;
        cfg.dps_per_unit = 1.;
        let bytes: Vec<_> = (0..=1100)
            .flat_map(|i| row(i * 1000, [-1024, 0, 0, -90, 0, 0]))
            .collect();
        let m = Motion::decode(cfg, &bytes).unwrap();
        for seconds in [-0.1, 0., 0.1235, 1.] {
            let r = m.rotation(seconds);
            let (sin, cos) = (seconds * std::f64::consts::FRAC_PI_2).sin_cos();
            assert!((r[0][2] + sin).abs() < 1e-9 && (r[2][2] - cos).abs() < 1e-9);
        }
        assert_eq!(m.rotation(1.), m.rotation(5.));
    }

    #[test]
    fn rest_bias_affects_pose_only() {
        let bytes: Vec<_> = (0..=2100)
            .flat_map(|i| row(i * 1000, [-1024, 0, 0, 5, -3, 2]))
            .collect();
        let m = Motion::decode(config(), &bytes).unwrap();
        assert_eq!(m.pose(2.).0, Q::ID.0);
        assert_eq!(&m.samples[2000].sensor[3..], &[5., -3., 2.]);
    }

    #[test]
    fn rejects_incomplete_samples_bad_clocks_and_missing_gravity() {
        let first = row(20, [-1024, 0, 0, 0, 0, 0]);
        for bytes in [vec![], first[..19].to_vec(), row(0, [0; 6])] {
            assert!(Motion::decode(config(), &bytes).is_err());
        }
        for us in [10, 20, 100_000] {
            assert!(Motion::decode(config(), &[first.clone(), row(us, [0; 6])].concat()).is_err());
        }
    }
}
