//! Dual-fisheye projection. World and camera axes are right, up, toward the viewer.
use crate::trailer::{Value, fields};
use anyhow::{Context, Result, ensure};
use rayon::prelude::*;
use std::f32::consts::PI;

mod flow;

#[repr(u8)]
#[derive(Copy, Clone, Debug, Default, PartialEq, Eq)]
pub enum Stitch {
    #[default]
    Feather = 0,
    OpticalFlow = 1,
    HardCut = 2,
    NoFill = 3,
    NoFillSoft = 4,
}

impl Stitch {
    pub fn name(self) -> &'static str {
        match self {
            Self::Feather => "feather",
            Self::OpticalFlow => "optical-flow",
            Self::HardCut => "hard-cut",
            Self::NoFill => "no-fill",
            Self::NoFillSoft => "no-fill-soft",
        }
    }
}

// Wider blends in the overlap double nearby edges.
const SEAM: f32 = 0.027;

pub struct Rig {
    lenses: [Lens; 2],
    front_second: bool,
    roll: (f32, f32),
}
struct Lens {
    xi: f32,
    f: [f32; 2],
    c: [f32; 2],
    k: [f32; 5],
}
fn bytes<'a>(f: &[(u32, Value<'a>)], i: u32) -> Result<&'a [u8]> {
    f.iter()
        .find_map(|&(n, v)| match v {
            Value::Bytes(b) if n == i => Some(b),
            _ => None,
        })
        .with_context(|| format!("missing metadata field {i}"))
}

#[derive(Copy, Clone)]
struct Window {
    sensor: [f32; 2],
    side: f32,
    shift: [f32; 2],
}
impl Window {
    fn parse(raw: &[u8]) -> Result<Self> {
        let crop = fields(raw)?;
        let value = |id| {
            crop.iter().find_map(|&(i, v)| match v {
                Value::Varint(n) if i == id => Some(n),
                _ => None,
            })
        };
        let dim = |id| {
            value(id)
                .filter(|v| (1..=65536).contains(v))
                .map(|v| v as f32)
                .context("invalid sensor dimension")
        };
        let sensor = [dim(1)?, dim(2)?];
        let side = dim(3)?;
        ensure!(side == dim(4)?, "non-square lens crop");
        // Fields 5 and 6 are signed protobuf int32 offsets from center.
        let shift = [5, 6].map(|id| value(id).unwrap_or(0) as i32 as f32);
        ensure!(
            (0..2).all(|i| 2. * shift[i].abs() + side <= sensor[i]),
            "crop exceeds sensor"
        );
        Ok(Self {
            sensor,
            side,
            shift,
        })
    }
}
impl Rig {
    pub fn new(metadata: &[u8], photo: bool) -> Result<Self> {
        let f = fields(metadata)?;
        let model = bytes(&f, 2)?;
        ensure!(
            matches!(model, b"Insta360 X3" | b"Insta360 X4" | b"Insta360 X5"),
            "unsupported dual-lens camera"
        );
        let window = f
            .iter()
            .find_map(|&(id, v)| match v {
                Value::Bytes(b) if id == 27 => Some(b),
                _ => None,
            })
            .map(Window::parse)
            .transpose()?;
        ensure!(
            model != b"Insta360 X5" || window.is_some(),
            "missing X5 sensor crop"
        );
        let offset = std::str::from_utf8(bytes(&f, 54)?)?
            .split('_')
            .take(41)
            .map(str::parse::<f32>)
            .collect::<Result<Vec<_>, _>>()?;
        ensure!(
            offset.len() == 40 && offset[0] == 2. && offset.iter().all(|x| x.is_finite()),
            "expected a dual offset_v3 calibration"
        );
        let lens = |l: &[f32], index: f32| -> Result<Lens> {
            let (width, height) = (l[16] * 0.5, l[17]);
            ensure!(
                width > 0.
                    && height > 0.
                    && width <= 65536.
                    && height <= 65536.
                    && l[0] > 1.
                    && l[1] > 0.
                    && l[2] > 0.,
                "invalid lens model"
            );
            // Each lens has its own sensor window. Calibration X coordinates
            // span both lenses, even when the files themselves are separate.
            let w = window.unwrap_or(Window {
                sensor: [width, height],
                side: width,
                shift: [0.; 2],
            });
            let [sx, sy] = w.sensor;
            ensure!(
                window.is_some() || width == height,
                "missing crop for rectangular calibration"
            );
            ensure!(
                width * sy == height * sx,
                "calibration and sensor aspect ratios disagree"
            );
            ensure!(
                model != b"Insta360 X5" || (width == sx && height == sy && sx == sy),
                "unsupported X5 calibration frame"
            );
            let scale = sx / width;
            let center = |value: f32, axis: usize| {
                let p = if scale == 1. {
                    value
                } else {
                    (value + 0.5) * scale - 0.5
                };
                0.5 + (p - w.sensor[axis] * 0.5 - w.shift[axis]) / w.side
            };
            let c = [center(l[3] - index * width, 0), center(l[4], 1)];
            ensure!(
                c.iter().all(|x| (0.0..=1.).contains(x)),
                "lens center outside crop"
            );
            Ok(Lens {
                xi: l[0],
                f: [l[1] * scale / w.side, l[2] * scale / w.side],
                c,
                k: l[11..16].try_into()?,
            })
        };
        ensure!(
            offset[17..19] == offset[36..38],
            "mismatched calibration frames"
        );
        // Keep the rig in the IMU frame. Stream 10 is forward, including
        // when it is stored second. Raw mode bypasses this remapping.
        let lenses = [lens(&offset[20..39], 1.)?, lens(&offset[1..20], 0.)?];
        let front_second = photo
            || model == b"Insta360 X3"
            || (model == b"Insta360 X4" && f.contains(&(80, Value::Varint(2))));
        let roll = (180. - offset[8] - offset[27]).to_radians().sin_cos();
        Ok(Self {
            lenses,
            front_second,
            roll,
        })
    }

    // Both Metal renderers use forward then rear. The last slot tells
    // the host which texture holds the forward lens before drawing.
    pub fn shader_parameters(&self) -> [f32; 23] {
        let mut out = [0.; 23];
        for (slot, lens) in out.as_chunks_mut::<10>().0.iter_mut().zip(&self.lenses) {
            slot[0] = lens.xi;
            slot[1..3].copy_from_slice(&lens.f);
            slot[3..5].copy_from_slice(&lens.c);
            slot[5..10].copy_from_slice(&lens.k);
        }
        (out[20], out[21]) = self.roll;
        out[22] = self.front_second as u8 as f32;
        out
    }

    pub fn render(&self, src: &[u8], width: usize, rotation: [[f64; 3]; 3]) -> Vec<u8> {
        self.render_with(src, width, rotation, Stitch::Feather)
    }

    pub fn render_with(
        &self,
        src: &[u8],
        width: usize,
        rotation: [[f64; 3]; 3],
        stitch: Stitch,
    ) -> Vec<u8> {
        let side = ((src.len() / 6) as f64).sqrt() as usize;
        assert_eq!(src.len(), 6 * side * side);
        let mut dst = vec![0; width * width / 2 * 3];
        let angles: Vec<_> = (0..width)
            .map(|x| ((x as f32 + 0.5) * 2. * PI / width as f32 - PI).sin_cos())
            .collect();
        let [a, b, c] = rotation.map(|r| r.map(|v| v as f32));
        let frame = Frame {
            rig: self,
            src,
            side,
        };
        let field = (stitch == Stitch::OpticalFlow).then(|| flow::Field::estimate(&frame));
        dst.par_chunks_exact_mut(width * 3)
            .enumerate()
            .for_each(|(row, pixels)| {
                let (vy, h) = (PI / 2. - (row as f32 + 0.5) * 2. * PI / width as f32).sin_cos();
                for (pixel, &(lon, cos)) in pixels.as_chunks_mut::<3>().0.iter_mut().zip(&angles) {
                    let dot = |v: [f32; 3]| v[0] * lon * h + v[1] * vy - v[2] * cos * h;
                    let color = frame.color([dot(a), dot(b), dot(c)], stitch, field.as_ref());
                    for i in 0..3 {
                        pixel[i] = (color[i] + 0.5) as u8;
                    }
                }
            });
        dst
    }
}

struct Frame<'a> {
    rig: &'a Rig,
    src: &'a [u8],
    side: usize,
}

impl Frame<'_> {
    #[inline]
    fn color(&self, d: [f32; 3], stitch: Stitch, flow: Option<&flow::Field>) -> [f32; 3] {
        let z = d[2];
        let mask = matches!(stitch, Stitch::NoFill | Stitch::NoFillSoft);
        if mask && z.abs() < SEAM {
            return [0.; 3];
        }
        if z.abs() > SEAM || mask || stitch == Stitch::HardCut {
            let rgb = self.sample(usize::from(z >= 0.), d, mask);
            if stitch == Stitch::NoFillSoft && z.abs() < 0.041 {
                let t = (z.abs() - SEAM) / (0.041 - SEAM);
                return rgb.map(|v| v * (t * t * (3. - 2. * t)));
            }
            return rgb;
        }
        let alpha = 0.5 + 0.5 * z / SEAM;
        let [front, back] = match flow {
            Some(field) if z.abs() < SEAM => field.align(d, alpha),
            _ => [d, d],
        };
        let l = self.sample(0, front, false);
        let r = self.sample(1, back, false);
        std::array::from_fn(|i| l[i] + alpha * (r[i] - l[i]))
    }

    #[inline(always)]
    fn sample(&self, i: usize, [x, y, z]: [f32; 3], mask: bool) -> [f32; 3] {
        let (s, t) = self.rig.roll;
        let ray = if i == 0 {
            [x, y, z]
        } else {
            [s * y - t * x, s * x + t * y, -z]
        };
        let [u, v] = self.rig.lenses[i].project(ray);
        if mask && !((0.0..=1.).contains(&u) && (0.0..=1.).contains(&v)) {
            return [0.; 3];
        }
        let side = self.side;
        let src = self.src;
        let half = i ^ self.rig.front_second as usize;
        let pixel = |coord: f32| (coord * side as f32 - 0.5).clamp(0., side as f32 - 1.001);
        let (px, py) = (pixel(u), pixel(v));
        let (dx, dy) = (px.fract(), py.fract());
        let stride = 6 * side;
        let base = py as usize * stride + (px as usize + half * side) * 3;
        std::array::from_fn(|i| {
            let line = |j: usize| src[j + i] as f32 * (1. - dx) + src[j + i + 3] as f32 * dx;
            line(base) * (1. - dy) + line(base + stride) * dy
        })
    }
}

impl Lens {
    #[inline(always)]
    fn project(&self, [x, y, z]: [f32; 3]) -> [f32; 2] {
        let denom = 1. / (self.xi - z);
        let (u, v) = (x * denom, -y * denom);
        let r = u * u + v * v;
        let [k1, k2, k3, p1, p2] = self.k;
        let radial = 1. + r * (k1 + r * (k2 + r * k3));
        [
            self.c[0] + self.f[0] * (u * radial + 2. * p1 * u * v + p2 * (r + 2. * u * u)),
            self.c[1] + self.f[1] * (v * radial + 2. * p2 * u * v + p1 * (r + 2. * v * v)),
        ]
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn calibration(model: u8, order: u8, crop: &[u8]) -> Vec<u8> {
        let mut m = b"\x12\x0bInsta360 X".to_vec();
        m.extend([model, 0x80, 5, order]);
        if !crop.is_empty() {
            m.extend([0xda, 1, crop.len() as u8]);
            m.extend(crop);
        }
        let data = b"2_2_40_40_40_30_0_0_90_0_0_0_0_0_0_0_0_160_60_0_3_42_42_120_30_0_0_90_0_0_0_0_0_0_0_0_160_60_0_196608";
        m.extend([0xb2, 3, data.len() as u8]);
        m.extend(data);
        m
    }

    #[test]
    fn rectangular_windows_follow_the_track_order_and_signed_offsets() {
        // An 80×60 sensor per lens with a 56×56 crop shifted +3 and -1.
        let mut crop = vec![8, 80, 16, 60, 24, 56, 32, 56, 40, 3, 48];
        crop.extend([255; 9]);
        crop.push(1);
        for (camera, order, photo, second) in [
            (b'3', 0, false, true),
            (b'4', 1, false, false),
            (b'4', 2, false, true),
            (b'3', 0, true, true),
            (b'4', 0, true, true),
        ] {
            let rig = Rig::new(&calibration(camera, order, &crop), photo).unwrap();
            let params = rig.shader_parameters();
            assert_eq!([params[0], params[10]], [3., 2.]);
            assert_eq!(params[22] == 1., second);
            let src = [vec![0; 12], vec![255; 12]].concat().repeat(4);
            let frame = Frame {
                rig: &rig,
                src: &src,
                side: 4,
            };
            let center = frame.color([0., 0., -1.], Stitch::Feather, None);
            assert_eq!(center[0] > 128., second);
            for c in [&params[3..5], &params[13..15]] {
                assert!((c[0] - 25. / 56.).abs() < 1e-6);
                assert!((c[1] - 29. / 56.).abs() < 1e-6);
            }
        }
    }

    #[test]
    fn unsupported_sensor_geometry_is_rejected() {
        for (model, crop) in [
            (b'3', &[][..]),
            (b'4', &[8, 80, 16, 60, 24, 56, 32, 56, 40, 13]),
            (b'4', &[8, 80, 16, 80, 24, 56, 32, 56]),
            (b'5', &[8, 80, 16, 60, 24, 56, 32, 56]),
            (b'9', &[8, 80, 16, 60, 24, 56, 32, 56]),
        ] {
            assert!(Rig::new(&calibration(model, 1, crop), false).is_err());
        }
    }

    fn rig() -> Rig {
        let lens = || Lens {
            xi: 2.,
            f: [0.8; 2],
            c: [0.5; 2],
            k: [0.; 5],
        };
        Rig {
            lenses: [lens(), lens()],
            front_second: false,
            roll: (0., 1.),
        }
    }

    #[test]
    fn lens_order_and_blend() {
        let mut rig = rig();
        let src = [vec![0; 12], vec![255; 12]].concat().repeat(4);
        let identity = [[1., 0., 0.], [0., 1., 0.], [0., 0., 1.]];
        let result = rig.render(&src, 256, identity);
        assert_eq!(Stitch::default(), Stitch::Feather);
        assert_eq!(
            result,
            rig.render_with(&src, 256, identity, Stitch::Feather)
        );
        // Two flat lenses have no texture to track, even at different exposures.
        assert_eq!(
            result,
            rig.render_with(&src, 256, identity, Stitch::OpticalFlow)
        );
        let row = &result[64 * 256 * 3..];
        assert_eq!(row[0], 255);
        assert!(row[64 * 3] > 0 && row[64 * 3] < 255);
        assert_eq!(row[128 * 3], 0);
        rig.front_second = true;
        assert_eq!(rig.render(&src, 256, identity)[64 * 256 * 3], 0);
    }

    #[test]
    fn seam_cut_and_masks() {
        let mut rig = rig();
        let src = [vec![80; 12], vec![160; 12]].concat().repeat(4);
        let sample = |rig: &Rig, mode, z: f32| {
            let frame = Frame {
                rig,
                src: &src,
                side: 4,
            };
            frame.color([(1. - z * z).sqrt(), 0., z], mode, None)[0].round() as u8
        };
        assert_eq!(sample(&rig, Stitch::Feather, 0.), 120);
        assert_eq!(sample(&rig, Stitch::HardCut, -0.001), 80);
        assert_eq!(sample(&rig, Stitch::HardCut, 0.), 160);
        for sign in [-1., 1.] {
            let full = if sign > 0. { 160 } else { 80 };
            assert_eq!(sample(&rig, Stitch::NoFill, sign * 0.026), 0);
            assert_eq!(sample(&rig, Stitch::NoFill, sign * SEAM), full);
            assert_eq!(sample(&rig, Stitch::NoFillSoft, sign * SEAM), 0);
            assert_eq!(sample(&rig, Stitch::NoFillSoft, sign * 0.034), full / 2);
            assert_eq!(sample(&rig, Stitch::NoFillSoft, sign * 0.041), full);
        }
        // Only the mask modes reject a projected point outside the sensor.
        rig.lenses[0].c[0] = 1.;
        assert_eq!(sample(&rig, Stitch::HardCut, -0.1), 80);
        assert_eq!(sample(&rig, Stitch::NoFill, -0.1), 0);
        assert_eq!(sample(&rig, Stitch::NoFillSoft, -0.1), 0);
        assert_eq!(sample(&rig, Stitch::NoFillSoft, 0.1), 160);
    }

    #[test]
    fn flow_aligns_shifted_texture_across_the_seam() {
        // Synthesize two camera images with known parallax and exposure shift.
        // Invert the undistorted test rig's r² = (1 - z²) / (2 - z)² near z=0.
        let side = 640;
        let rig = rig();
        let mut src = vec![0; 6 * side * side];
        let signal = |phi: f32, z: f32| 110. + 45. * (140. * phi).cos() + 45. * (170. * z).sin();
        for (i, rgb) in src.as_chunks_mut::<3>().0.iter_mut().enumerate() {
            let rear = i / side % 2 == 1;
            let coord = |i| ((i as f32 + 0.5) / side as f32 - 0.5) / 0.8;
            let x = coord(i % side);
            let y = -coord(i / (2 * side));
            let r2 = x * x + y * y;
            if !(0.23..0.27).contains(&r2) {
                continue;
            }
            let z = (2. * r2 - (1. - 3. * r2).sqrt()) / (1. + r2);
            let luma = if rear {
                signal(y.atan2(-x) - 0.008, -z + 0.008) + 20.
            } else {
                signal(y.atan2(x), z)
            };
            rgb.fill(luma.round() as u8);
        }
        let frame = Frame {
            rig: &rig,
            src: &src,
            side,
        };
        let field = flow::Field::estimate(&frame);
        let mut baseline = 0.;
        let mut aligned = 0.;
        for i in 0..1024 {
            let phi = (i as f32 / 512. - 1.) * PI;
            let d = [phi.cos(), phi.sin(), 0.];
            let mismatch = |[front, back]: [[f32; 3]; 2]| {
                (frame.sample(0, front, false)[0] - frame.sample(1, back, false)[0] + 20.).abs()
            };
            baseline += mismatch([d, d]);
            aligned += mismatch(field.align(d, 0.5));
        }
        assert!(
            aligned < baseline * 0.3,
            "unaligned {baseline}, aligned {aligned}"
        );
    }
}
