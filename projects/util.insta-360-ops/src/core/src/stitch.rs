//! X5 dual-fisheye projection. World and camera axes are right, up, toward the viewer.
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
    photo: bool,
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
impl Rig {
    pub fn new(metadata: &[u8], photo: bool) -> Result<Self> {
        let f = fields(metadata)?;
        ensure!(
            bytes(&f, 2)? == b"Insta360 X5",
            "only X5 geometry is supported"
        );
        let crop = fields(bytes(&f, 27)?)?;
        let dim = |id: u32| {
            crop.iter()
                .find_map(|&(i, v)| match v {
                    Value::Varint(x) if i == id => Some(x as f32),
                    _ => None,
                })
                .context("missing crop dimension")
        };
        let full = dim(1)?;
        let active = dim(3)?;
        ensure!(
            full == dim(2)? && active == dim(4)? && active > 0.0 && active <= full,
            "unsupported crop"
        );
        let offset = std::str::from_utf8(bytes(&f, 54)?)?
            .split('_')
            .map(str::parse::<f32>)
            .collect::<Result<Vec<_>, _>>()?;
        ensure!(
            offset.len() == 40 && offset[0] == 2. && offset.iter().all(|x| x.is_finite()),
            "expected a dual offset_v3 calibration"
        );
        let lens = |l: &[f32], index: f32| -> Result<Lens> {
            ensure!(
                l[16] == 2. * full && l[17] == full && l[0] > 1. && l[1] > 0. && l[2] > 0.,
                "invalid lens model"
            );
            Ok(Lens {
                xi: l[0],
                f: [l[1] / active, l[2] / active],
                c: [
                    0.5 + (l[3] - (index + 0.5) * full) / active,
                    0.5 + (l[4] - 0.5 * full) / active,
                ],
                k: l[11..16].try_into()?,
            })
        };
        // INSV track 0 and INSP's right half use the second calibration block.
        let roll = (180. - offset[8] - offset[27]).to_radians().sin_cos();
        Ok(Self {
            lenses: [lens(&offset[20..39], 1.)?, lens(&offset[1..20], 0.)?],
            photo,
            roll,
        })
    }

    // Quick Look uses normalized sensor coordinates in track order, even for photos.
    pub fn shader_parameters(&self) -> [f32; 23] {
        let mut out = [0.; 23];
        for (slot, lens) in out.chunks_exact_mut(10).zip(&self.lenses) {
            slot[0] = lens.xi;
            slot[1..3].copy_from_slice(&lens.f);
            slot[3..5].copy_from_slice(&lens.c);
            slot[5..10].copy_from_slice(&lens.k);
        }
        (out[20], out[21]) = self.roll;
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
                for (pixel, &(lon, cos)) in pixels.chunks_exact_mut(3).zip(&angles) {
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
        let half = i ^ self.rig.photo as usize;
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
    fn rig() -> Rig {
        let lens = || Lens {
            xi: 2.,
            f: [0.8; 2],
            c: [0.5; 2],
            k: [0.; 5],
        };
        Rig {
            lenses: [lens(), lens()],
            photo: false,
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
        rig.photo = true;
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
        for (i, rgb) in src.chunks_exact_mut(3).enumerate() {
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
