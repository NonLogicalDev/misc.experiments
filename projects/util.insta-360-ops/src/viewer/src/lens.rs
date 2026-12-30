//! View projections for a 2:1 panorama. Angles are in radians.

use image::{RgbImage, RgbaImage};
use rayon::prelude::*;
use std::f32::consts::{FRAC_PI_2, PI, TAU};

/// Stable preset IDs. Slider positions follow optical width instead of ID order.
#[repr(u8)]
#[derive(Default, Clone, Copy, Debug, PartialEq)]
pub enum Warp {
    #[default]
    Linear = 0,
    Dewarp,
    UltraWide,
    MegaView,
    TinyPlanet,
    CrystalBall,
}

impl Warp {
    const SLIDER: [Self; 6] = [
        Self::Linear,
        Self::Dewarp,
        Self::MegaView,
        Self::UltraWide,
        Self::TinyPlanet,
        Self::CrystalBall,
    ];

    pub fn position(self) -> f32 {
        Self::SLIDER.iter().position(|&p| p == self).unwrap() as f32
    }

    // Scaled image plane width, equal to the angular derivative at the center.
    fn scale(self, fov: f32) -> f32 {
        let half = fov * 0.5;
        match self {
            Self::Linear => 2. * half.tan(),
            Self::Dewarp | Self::TinyPlanet => 4. * (half * 0.5).tan(),
            Self::MegaView => 8. * (half * 0.25).tan(),
            Self::UltraWide | Self::CrystalBall => fov,
        }
    }

    // Initial, minimum and maximum long-edge field of view in degrees.
    fn angles(self) -> (f32, f32, f32) {
        match self {
            Self::Linear => (90., 24., 126.),
            Self::Dewarp => (110., 24., 150.),
            Self::UltraWide => (155., 32., 178.),
            Self::MegaView => (135., 32., 178.),
            Self::TinyPlanet => (300., 120., 340.),
            Self::CrystalBall => (360., 24., 360.),
        }
    }

    /// Inverse rays for a plane measured in equal units on both axes.
    /// Dewarp, Mega and Wide are conformal. A small circle on the sphere
    /// stays circular even when it moves to a corner of the viewport.
    fn ray(self, x: f32, y: f32) -> [f32; 3] {
        match self {
            Self::Linear => [x, y, 1.],
            Self::Dewarp | Self::TinyPlanet => [x, y, 1. - (x * x + y * y) * 0.25],
            Self::MegaView => {
                // Twice the complex half-angle of a stereographic lens.
                // Project z/(1-z²/16) stereographically, clearing the denominator.
                let r = (x * x + y * y) / 16.;
                [x * (1. - r), y * (1. + r), (1. - r) * (1. - r) - x * x / 4.]
            }
            Self::UltraWide => {
                // Fixed Mercator lens. Apply all camera rotation after projection.
                let (right, forward) = x.sin_cos();
                [right, y.sinh(), forward]
            }
            Self::CrystalBall => {
                let r = x.hypot(y);
                if r == 0. {
                    return [0., 0., 1.];
                }
                if r >= PI {
                    return [0., 0., -1.];
                }
                let (s, c) = r.sin_cos();
                [x * (s / r), y * (s / r), c]
            }
        }
    }
}

fn lerp(a: f32, b: f32, t: f32) -> f32 {
    a + (b - a) * t
}

#[derive(Clone, Copy)]
struct Segment {
    a: Warp,
    b: Warp,
    t: f32,
}

impl Segment {
    fn new(position: f32) -> Self {
        let index = position as usize;
        let f = position.fract();
        Self {
            a: Warp::SLIDER[index],
            b: Warp::SLIDER[(index + 1).min(5)],
            t: f * f * (3. - 2. * f),
        }
    }

    fn pitch(self) -> f32 {
        let tilt = |warp| {
            if warp == Warp::TinyPlanet {
                -FRAC_PI_2
            } else {
                0.
            }
        };
        lerp(tilt(self.a), tilt(self.b), self.t)
    }

    fn bounds(self) -> (f32, f32, f32) {
        let (a, lo, hi) = self.a.angles();
        let (b, min, max) = self.b.angles();
        (
            lerp(a, b, self.t).to_radians(),
            lerp(lo, min, self.t).to_radians(),
            lerp(hi, max, self.t).to_radians(),
        )
    }

    // A signed fraction of available zoom on either side of the default.
    // This keeps both endpoint lenses inside their optical limits.
    fn zoom(self, fov: f32) -> f32 {
        let (default, min, max) = self.bounds();
        if fov == default {
            return 0.;
        }
        let range = if fov < default {
            default - min
        } else {
            max - default
        };
        ((fov - default) / range).clamp(-1., 1.)
    }

    fn ray(self, [ka, kb]: [f32; 2], x: f32, y: f32) -> [f32; 3] {
        let a = self.a.ray(x * ka, y * ka);
        if self.t == 0. {
            return a;
        }
        let b = self.b.ray(x * kb, y * kb);
        // Interpolate directions on the unit sphere. Both endpoints point
        // into the same screen quadrant. Near parallel, lerp is sufficient.
        let dot = |a: [f32; 3], b: [f32; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
        let unit = |v: [f32; 3]| {
            let k = dot(v, v).sqrt().recip();
            v.map(|x| x * k)
        };
        let (a, b) = (unit(a), unit(b));
        let cos = dot(a, b);
        let (wa, wb) = if cos > 0.99995 {
            (1. - self.t, self.t)
        } else {
            let angle = cos.max(-1.).acos();
            (((1. - self.t) * angle).sin(), (self.t * angle).sin())
        };
        // Only the direction is used by the panorama sampler.
        std::array::from_fn(|i| a[i] * wa + b[i] * wb)
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Lens {
    pub yaw: f32,
    pub pitch: f32,
    /// Clockwise rotation of the picture about the viewing direction.
    pub roll: f32,
    pub fov: f32,
    pub warp: Warp,
    // Difference from the nearest preset, in slider units.
    pub(crate) offset: f32,
    // Retain the starting pitch offset and relative zoom across a drag,
    // even when one endpoint clamps pitch or has no room to zoom out.
    pub(crate) adjustments: Option<(f32, f32)>,
}

impl Default for Lens {
    fn default() -> Self {
        Self {
            yaw: 0.,
            pitch: 0.,
            roll: 0.,
            fov: FRAC_PI_2,
            warp: Warp::Linear,
            offset: 0.,
            adjustments: None,
        }
    }
}

impl Lens {
    pub fn set_warp(&mut self, warp: Warp) {
        self.pitch = match warp {
            Warp::TinyPlanet => -FRAC_PI_2,
            Warp::CrystalBall => 0.,
            _ if matches!(self.warp, Warp::TinyPlanet | Warp::CrystalBall) => 0.,
            _ => self.pitch,
        };
        self.fov = warp.angles().0.to_radians();
        self.warp = warp;
        self.offset = 0.;
        self.adjustments = None;
    }

    pub fn position(&self) -> f32 {
        self.warp.position() + self.offset
    }

    pub fn adjacent(self, step: i32) -> Option<Warp> {
        let position = self.position();
        let index = if step > 0 {
            position.floor()
        } else {
            position.ceil()
        } as i32;
        Warp::SLIDER.get((index + step) as usize).copied()
    }

    pub fn set_position(&mut self, value: f32) {
        if !value.is_finite() {
            return;
        }
        let value = value.clamp(0., 5.);
        let old = Segment::new(self.position());
        let (tilt, zoom) = *self
            .adjustments
            .get_or_insert_with(|| (self.pitch - old.pitch(), old.zoom(self.fov)));
        let segment = Segment::new(value);
        self.warp = Warp::SLIDER[value.round() as usize];
        self.offset = value - value.round();
        self.pitch = (segment.pitch() + tilt).clamp(-FRAC_PI_2, FRAC_PI_2);
        let (default, min, max) = segment.bounds();
        self.fov = lerp(default, if zoom < 0. { min } else { max }, zoom.abs());
    }

    /// Measure field of view on the long edge. Fit the globe to the short edge.
    pub fn span(&self, width: f32, height: f32) -> f32 {
        lerp(width.max(height), width.min(height), self.ball_weight())
    }

    pub fn contains(&self, x: f32, y: f32) -> bool {
        (x * x + y * y) * self.ball_weight().powi(2) <= 0.25
    }

    // Bring the circular rim in from outside the frame as the image plane
    // narrows. The nearest preset changes halfway through, the optics do not.
    fn ball_weight(self) -> f32 {
        let t = (self.position() - 4.).clamp(0., 1.);
        t * t * (3. - 2. * t)
    }

    pub fn controller_stop(mut self, snap: bool) -> Self {
        let p = self.position();
        // Snap only on release so small per-frame deltas can leave a preset.
        if p > 4. || (snap && (p - p.round()).abs() <= 0.09) {
            self.set_position(p.round());
        }
        self
    }

    pub fn settled(mut self) -> Self {
        let p = self.position();
        if p > 4. && p < 5. {
            self.set_position(p.round());
        }
        self
    }

    pub fn interpolate(self, target: Self, fraction: f32) -> Self {
        if fraction >= 1. {
            return target;
        }
        if fraction <= 0. {
            return self;
        }
        let t = fraction * fraction * (3. - 2. * fraction);
        let mut next = self;
        let p = lerp(self.position(), target.position(), t);
        next.set_position(p);
        next.pitch = lerp(self.pitch, target.pitch, t);
        let zoom = |lens: Self| Segment::new(lens.position()).zoom(lens.fov);
        let z = lerp(zoom(self), zoom(target), t);
        let (base, lo, hi) = Segment::new(p).bounds();
        next.fov = lerp(base, if z < 0. { lo } else { hi }, z.abs());
        next.adjustments = None;
        next
    }

    /// Scaled plane widths for the adjacent projections, also used by Metal.
    pub fn scales(&self) -> [f32; 2] {
        let segment = Segment::new(self.position());
        if segment.t == 0. {
            return [segment.a.scale(self.fov); 2];
        }
        let zoom = segment.zoom(self.fov);
        [segment.a, segment.b].map(|warp| {
            let (default, min, max) = warp.angles();
            warp.scale(lerp(default, if zoom < 0. { min } else { max }, zoom.abs()).to_radians())
        })
    }

    /// Source samples per display pixel at the center, before export limits.
    pub fn center_detail(&self, span: f32, source_width: u32) -> f64 {
        let [a, b] = self.scales();
        let angular_span = lerp(a, b, Segment::new(self.position()).t);
        f64::from(source_width) * f64::from(angular_span)
            / (std::f64::consts::TAU * f64::from(span))
    }

    /// Blends interpolate the two lens scales at a shared relative zoom. Invert
    /// that same monotone mapping so intermediate slider positions work too.
    pub fn native_fov(&self, span: f32, source_width: u32) -> (f32, &'static str) {
        let (_, mut lo, mut hi) = Segment::new(self.position()).bounds();
        let detail = |fov| Self { fov, ..*self }.center_detail(span, source_width);
        if detail(lo) > 1. {
            return (lo, "<");
        }
        if detail(hi) < 1. {
            return (hi, ">");
        }
        for _ in 0..20 {
            let mid = (lo + hi) * 0.5;
            if detail(mid) < 1. {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        (hi, "")
    }

    /// Match angular sampling at the optical center, independent of the display's
    /// pixel density. Extreme polar views can compress a whole sphere into a few
    /// pixels. Stop at the source pixel count and the renderer's dimension limit.
    pub fn detail_size(&self, (w, h): (u32, u32), source_width: u32, crop: f32) -> (u32, u32) {
        let source = source_width as f64;
        if self.fov == 0. {
            // Raw and equirectangular crops keep the native 2:1 pixel grid.
            let half = (source * 0.5 * f64::from(crop)).round().clamp(1., 8192.) as u32;
            return (2 * half, half);
        }
        let span = self.span(w as f32, h as f32);
        let (w, h) = (f64::from(w), f64::from(h));
        let scale = self
            .center_detail(span, source_width)
            .min(source / (2. * w * h).sqrt())
            .min(16384. / w.max(h));
        let size = |edge: f64| (edge * scale).round().max(1.) as u32;
        (size(w), size(h))
    }

    pub fn drag_scale(&self) -> f32 {
        let [a, b] = self.scales();
        let segment = Segment::new(self.position());
        // At 340° the planet's center derivative is 46 radians per viewport.
        // Limit orbit speed before blending so a tiny amount of Planet cannot
        // accelerate Wide. Leave the actual image and cursor zoom untouched.
        let speed = |warp, width: f32| match warp {
            Warp::TinyPlanet => width.min(PI),
            _ => width,
        };
        lerp(speed(segment.a, a), speed(segment.b, b), segment.t)
    }

    pub fn rotate(&mut self, horizontal: f32, vertical: f32) {
        self.adjustments = None;
        self.yaw = (self.yaw + horizontal + PI).rem_euclid(TAU) - PI;
        self.pitch = (self.pitch + vertical).clamp(-FRAC_PI_2, FRAC_PI_2);
    }

    pub fn roll_by(&mut self, radians: f32) {
        self.roll = (self.roll + radians + PI).rem_euclid(TAU) - PI;
    }

    pub fn turn_screen(&mut self, dx: f32, dy: f32) {
        let (s, c) = self.roll.sin_cos();
        self.rotate(c * dx - s * dy, s * dx + c * dy);
    }

    pub fn zoom(&mut self, factor: f32) {
        self.adjustments = None;
        let (_, min, max) = Segment::new(self.position()).bounds();
        self.fov = (self.fov * factor).clamp(min, max);
    }

    /// Zoom about a cursor offset right and up in long-edge units, or globe diameters.
    pub fn zoom_at(&mut self, factor: f32, x: f32, y: f32) {
        if self.fov == 0. || !factor.is_finite() || !self.contains(x, y) {
            return;
        }
        let old = *self;
        self.zoom(factor);
        if self.fov == old.fov || (x == 0. && y == 0.) || !x.is_finite() || !y.is_finite() {
            return;
        }

        // Work in the old heading frame. Use double precision for the small
        // differences between successive trackpad events near the poles.
        let pole = std::f64::consts::FRAC_PI_2;
        let pitch = f64::from(old.pitch).clamp(-pole, pole);
        let (s, c) = pitch.sin_cos();
        let ray = |lens: Lens| {
            let [r, u, f] = Segment::new(lens.position())
                .ray(lens.scales(), x, y)
                .map(f64::from);
            let (sr, cr) = f64::from(lens.roll).sin_cos();
            let (r, u) = (cr * r - sr * u, sr * r + cr * u);
            let length = r.hypot(u).hypot(f);
            [r, u * c + f * s, f * c - u * s].map(|v| v / length)
        };
        let [r0, u0, f0] = ray(old);
        let [r, u, f] = ray(*self);

        // Pitch rotates only (up, forward). Match the old elevation, retaining
        // the sign of forward to avoid flipping across a pole. If the new
        // right component is too large, the nearest elevation has forward = 0.
        let target = (r0 * r0 + f0 * f0 - r * r).max(0.).sqrt().copysign(f0);
        let tilt = (u0 * f - target * u).atan2(u0 * u + target * f);
        // Near a singularity a tiny zoom can require a half-turn. Bound the
        // correction relative to the actual angular movement of the cursor ray.
        let limit = 6. * (r0 - r).hypot(u0 - u).hypot(f0 - f);
        let next = (pitch + tilt.clamp(-limit, limit)).clamp(-pole, pole);
        let (sin, cos) = (next - pitch).sin_cos();
        let forward = f * cos - u * sin;
        // Restore longitude using the pitch actually reachable at this zoom.
        let turn = (r0 * forward - f0 * r).atan2(r0 * r + f0 * forward);
        self.rotate(turn.clamp(-limit, limit) as f32, (next - pitch) as f32);
    }
}

/// For video at a fixed viewpoint, only the final sampling pass runs per frame.
#[derive(Default)]
pub struct Projection {
    key: Option<(Lens, u32, u32, u32, u32)>,
    samples: Vec<Sample>,
}

#[derive(Default, Clone, Copy)]
struct Sample {
    x: u16,
    y: u16,
    fx: u8,
    fy: u8,
}

// Camera panoramas fit well below 65,536 rows. Reserve the last index for
// the opaque black area outside the globe without growing the sample cache.
const BLACK: Sample = Sample {
    x: 0,
    y: u16::MAX,
    fx: 0,
    fy: 0,
};

impl Projection {
    /// GPUI expects premultiplied BGRA. Panorama pixels are opaque.
    pub fn render(&mut self, source: &RgbImage, lens: Lens, width: u32, height: u32) -> RgbaImage {
        let (w, h) = source.dimensions();
        if lens.fov == 0. {
            let scaled = image::imageops::resize(
                source,
                width,
                height,
                image::imageops::FilterType::Triangle,
            );
            return RgbaImage::from_fn(width, height, |x, y| {
                let [r, g, b] = scaled.get_pixel(x, y).0;
                image::Rgba([b, g, r, 255])
            });
        }
        let key = (lens, width, height, w, h);
        if self.key != Some(key) {
            let rim = lens.ball_weight().powi(2);
            let diameter = lens.span(width as f32, height as f32);
            let segment = Segment::new(lens.position());
            let scales = lens.scales().map(|k| k / diameter);
            let (sin, cos) = lens.pitch.sin_cos();
            let (sr, cr) = lens.roll.sin_cos();
            self.samples
                .resize((width * height) as usize, Sample::default());
            self.samples
                .par_chunks_mut(width as usize)
                .enumerate()
                .for_each(|(row, pixels)| {
                    let up = height as f32 * 0.5 - row as f32 - 0.5;
                    for (col, sample) in pixels.iter_mut().enumerate() {
                        let right = col as f32 + 0.5 - width as f32 * 0.5;
                        if rim * (right * right + up * up) > diameter * diameter * 0.25 {
                            *sample = BLACK;
                            continue;
                        }
                        let [x, dy, dz] = segment.ray(scales, right, up);
                        let (x, dy) = (cr * x - sr * dy, sr * x + cr * dy);
                        let y = dy * cos + dz * sin;
                        let z = dz * cos - dy * sin;
                        let longitude = lens.yaw + x.atan2(z);
                        let latitude = y.atan2((x * x + z * z).sqrt());
                        let u = ((0.5 + longitude / TAU) * w as f32 - 0.5).rem_euclid(w as f32);
                        let v = ((0.5 - latitude / PI) * h as f32 - 0.5).clamp(0., (h - 1) as f32);
                        *sample = Sample {
                            x: (u as u32 % w) as u16,
                            y: v as u16,
                            fx: (u.fract() * 256.) as u8,
                            fy: (v.fract() * 256.) as u8,
                        };
                    }
                });
            self.key = Some(key);
        }
        let mut output = RgbaImage::new(width, height);
        output
            .par_chunks_mut(4 * width as usize)
            .zip(self.samples.par_chunks(width as usize))
            .for_each(|(row, samples)| {
                for (pixel, s) in row.as_chunks_mut::<4>().0.iter_mut().zip(samples) {
                    if s.y == BLACK.y {
                        pixel.copy_from_slice(&[0, 0, 0, 255]);
                        continue;
                    }
                    let (x, y) = (s.x as u32, s.y as u32);
                    let right = (x + 1) % w;
                    let down = (y + 1).min(h - 1);
                    let tl = source.get_pixel(x, y).0;
                    let tr = source.get_pixel(right, y).0;
                    let bl = source.get_pixel(x, down).0;
                    let br = source.get_pixel(right, down).0;
                    let (fx, fy) = (s.fx as u32, s.fy as u32);
                    for c in 0..3 {
                        let top = tl[c] as u32 * (256 - fx) + tr[c] as u32 * fx;
                        let bottom = bl[c] as u32 * (256 - fx) + br[c] as u32 * fx;
                        pixel[2 - c] = ((top * (256 - fy) + bottom * fy + 32768) >> 16) as u8;
                    }
                    pixel[3] = 255;
                }
            });
        output
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgb;

    const WARPS: [Warp; 6] = [
        Warp::Linear,
        Warp::Dewarp,
        Warp::UltraWide,
        Warp::MegaView,
        Warp::TinyPlanet,
        Warp::CrystalBall,
    ];

    fn world(lens: Lens, x: f32, y: f32) -> [f32; 3] {
        let [r, u, f] = Segment::new(lens.position()).ray(lens.scales(), x, y);
        let (sr, cr) = lens.roll.sin_cos();
        let (r, u) = (cr * r - sr * u, sr * r + cr * u);
        let (sp, cp) = lens.pitch.sin_cos();
        let (sy, cy) = lens.yaw.sin_cos();
        let z = f * cp - u * sp;
        [r * cy + z * sy, u * cp + f * sp, z * cy - r * sy].map(|v| v / r.hypot(u).hypot(f))
    }

    #[test]
    fn roll_wraps_without_moving_the_aim_or_zoom() {
        let mut lens = Lens::default();
        lens.rotate(0.4, -0.3);
        let aim = (lens.yaw, lens.pitch, lens.fov);
        lens.roll_by(PI + 0.125);
        assert!((lens.roll + PI - 0.125).abs() < 1e-6);
        assert_eq!(aim, (lens.yaw, lens.pitch, lens.fov));
    }

    #[test]
    fn stick_can_leave_a_preset_and_settles_only_on_release() {
        let mut lens = Lens::default();
        for _ in 0..52 {
            lens.set_position(lens.position() + 0.02);
        }
        assert!((lens.controller_stop(false).position() - 1.04).abs() < 1e-5);
        assert_eq!(lens.controller_stop(true).position(), 1.);
        lens.set_position(2.4);
        assert_eq!(lens.controller_stop(true).position(), 2.4);
        for p in [4.2_f32, 4.7] {
            lens.set_position(p);
            assert_eq!(lens.controller_stop(false).position(), p.round());
        }
    }

    #[test]
    fn controller_steps_follow_slider_order_and_stop_at_the_ends() {
        let mut lens = Lens::default();
        assert_eq!(lens.adjacent(-1), None);
        for next in [
            Warp::Dewarp,
            Warp::MegaView,
            Warp::UltraWide,
            Warp::TinyPlanet,
            Warp::CrystalBall,
        ] {
            assert_eq!(lens.adjacent(1), Some(next));
            let previous = lens.warp;
            lens.set_warp(next);
            assert_eq!(lens.adjacent(-1), Some(previous));
        }
        assert_eq!(lens.adjacent(1), None);
        lens.set_position(2.7);
        assert_eq!(lens.adjacent(-1), Some(Warp::MegaView));
        assert_eq!(lens.adjacent(1), Some(Warp::UltraWide));
    }

    #[test]
    fn slider_matches_named_endpoints_in_optical_order() {
        let mut lens = Lens::default();
        for (i, warp) in Warp::SLIDER.into_iter().enumerate() {
            let mut named = Lens::default();
            named.set_warp(warp);
            lens.set_position(i as f32);
            assert_eq!(lens.warp, warp);
            assert_eq!(lens.position(), warp.position());
            assert_eq!(lens.fov, named.fov);
            assert_eq!(lens.pitch, named.pitch);
            assert_eq!(world(lens, 0.2, -0.1), world(named, 0.2, -0.1));
        }
        lens.set_position(1.5);
        assert_eq!(lens.warp, Warp::MegaView);
        lens.set_position(2.5);
        assert_eq!(lens.warp, Warp::UltraWide);
        lens.set_warp(Warp::Dewarp);
        assert_eq!(lens.position(), 1.);
    }

    #[test]
    fn slider_is_continuous_and_reversible_with_zoom_and_pitch_limits() {
        let mut lens = Lens::default();
        lens.rotate(0.8, -0.25);
        lens.zoom(1.15);
        let heading = lens.yaw;
        let mut last = world(lens, 0.13, 0.17);
        let mut frames = Vec::new();
        for i in 0..=1000 {
            let position = i as f32 / 200.;
            lens.set_position(position);
            assert_eq!(lens.position(), position);
            assert_eq!(lens.yaw, heading);
            let ray = world(lens, 0.13, 0.17);
            for (a, b) in ray.into_iter().zip(last) {
                assert!((a - b).abs() < 0.04, "discontinuity at {position}");
            }
            last = ray;
            frames.push(lens);
        }
        for frame in frames.iter().rev() {
            lens.set_position(frame.position());
            assert_eq!(lens, *frame);
        }
    }

    #[test]
    fn intermediate_rays_follow_fov_and_cursor_zoom() {
        for position in [0.1, 0.5, 1.25, 2.55, 3.25, 3.9] {
            let mut lens = Lens::default();
            lens.set_position(position);
            let segment = Segment::new(position);
            for factor in [1., 0.01, 100.] {
                lens.zoom(factor);
                let [x, _, z] = segment.ray(lens.scales(), 0.5, 0.);
                assert!((2. * x.atan2(z) - lens.fov).abs() < 1e-5);
                let [x, _, z] = segment.ray(lens.scales(), 1e-5, 0.);
                let [a, b] = lens.scales();
                assert!((x.atan2(z) * 1e5 - lerp(a, b, segment.t)).abs() < 1e-4);
            }
            lens.pitch = 0.1;
            let cursor = world(lens, 0.03, 0.01);
            lens.zoom_at(0.98, 0.03, 0.01);
            for (a, b) in cursor.into_iter().zip(world(lens, 0.03, 0.01)) {
                assert!((a - b).abs() < 1e-5, "{position}");
            }
        }
    }

    #[test]
    fn transitions_end_on_exact_presets_and_are_interruptible() {
        for start in WARPS {
            let mut a = Lens::default();
            a.set_warp(start);
            a.roll = 0.75;
            a.yaw = -1.25;
            a.zoom(0.93);
            for end in WARPS {
                let mut b = a;
                b.set_warp(end);
                assert_eq!(a.interpolate(b, 0.), a);
                assert_eq!(a.interpolate(b, 1.), b);
                let mid = a.interpolate(b, 0.5);
                assert_eq!(mid.position(), (start.position() + end.position()) * 0.5);
                assert_eq!(mid.interpolate(a, 0.), mid);
                assert_eq!((mid.roll, mid.yaw), (a.roll, a.yaw));
                assert!(mid.scales().iter().all(|v| v.is_finite() && *v > 0.));
            }
        }
    }

    #[test]
    fn globe_rim_and_scale_blend_only_while_moving() {
        let mut lens = Lens::default();
        let mut proj = Projection::default();
        let p = RgbImage::from_pixel(16, 8, Rgb([255; 3]));
        for pos in [4., 4.3, 4.49, 4.5, 4.7, 5.] {
            lens.set_position(pos);
            assert_eq!(lens.position(), pos);
            assert_eq!(lens.settled().position(), pos.round());
            let image = proj.render(&p, lens, 80, 40);
            let diameter = lens.span(80., 40.);
            assert!((40. ..=80.).contains(&diameter));
            if pos == 4.5 {
                assert_eq!(diameter, 60.);
            }
            for (x, y, pixel) in image.enumerate_pixels() {
                let inside =
                    lens.contains((x as f32 - 39.5) / diameter, (19.5 - y as f32) / diameter);
                assert_eq!(inside, pixel[0] == 255);
            }
        }
    }

    #[test]
    fn zoom_keeps_off_center_ray_across_heading_seam() {
        for warp in WARPS {
            for (x, y) in [(0.07, -0.04), (-0.05, 0.08)] {
                let mut lens = Lens {
                    warp,
                    yaw: PI - 0.001,
                    pitch: 0.28,
                    roll: x * 9.,
                    fov: warp.angles().0.to_radians(),
                    ..Lens::default()
                };
                let expected = world(lens, x, y);
                for factor in [0.95, 1. / 0.95] {
                    lens.zoom_at(factor, x, y);
                    let actual = world(lens, x, y);
                    for (a, b) in actual.into_iter().zip(expected) {
                        assert!((a - b).abs() < 1e-5, "{warp:?}: {actual:?} vs {expected:?}");
                    }
                }
            }
        }
    }

    #[test]
    fn unreachable_cursor_elevation_uses_the_nearest_latitude() {
        let mut lens = Lens::default();
        lens.set_warp(Warp::TinyPlanet);
        lens.pitch = 0.28;
        let (x, y) = (0.17, -0.12);
        let [r0, u0, f0] = world(lens, x, y);
        lens.zoom_at(0.95, x, y);
        let [r, u, f] = world(lens, x, y);
        let side = world(
            Lens {
                yaw: 0.,
                pitch: 0.,
                ..lens
            },
            x,
            y,
        )[0];
        // Pitch alone cannot increase the absolute vertical component past
        // this limit. Longitude should still stay under the pointer.
        let max_up = (1. - side * side).sqrt();
        assert!(u0 < -max_up);
        assert!((u + max_up).abs() < 1e-5);
        assert!((r0.atan2(f0) - r.atan2(f)).abs() < 1e-5);
    }

    #[test]
    fn centered_and_clamped_zoom_never_move_the_view() {
        for warp in WARPS {
            let mut lens = Lens::default();
            lens.set_warp(warp);
            let mut expected = lens;
            expected.zoom(100.);
            lens.zoom_at(100., 0., 0.);
            assert_eq!(lens, expected);
            lens.zoom_at(1.2, -0.25, 0.15);
            assert_eq!(lens, expected);
        }
    }

    #[test]
    fn small_zoom_never_flips_near_poles() {
        for warp in WARPS {
            for pitch in [-FRAC_PI_2, -1.56, 1.56, FRAC_PI_2] {
                for (x, y) in [(0.21, 0.), (0., -0.2), (0.001, 0.21), (0.4, 0.3)] {
                    let mut lens = Lens {
                        warp,
                        pitch,
                        fov: warp.angles().0.to_radians(),
                        yaw: 0.,
                        ..Lens::default()
                    };
                    lens.zoom_at(0.999, x, y);
                    assert!(lens.yaw.abs() < 0.1 && (lens.pitch - pitch).abs() < 0.1);
                    assert!(lens.pitch.abs() <= FRAC_PI_2);
                }
            }
        }
    }

    #[test]
    fn presets_keep_heading_and_only_recenter_pitch_for_polar_views() {
        let mut lens = Lens {
            yaw: 1.,
            pitch: 0.25,
            ..Lens::default()
        };
        for warp in WARPS[..4].iter().copied() {
            lens.set_warp(warp);
            assert_eq!((lens.yaw, lens.pitch), (1., 0.25));
        }
        let p = RgbImage::from_fn(9, 5, |_, y| Rgb([0, y as u8, 0]));
        let mut proj = Projection::default();
        for (warp, row) in [
            (Warp::TinyPlanet, 4),
            (Warp::CrystalBall, 2),
            (Warp::Linear, 2),
        ] {
            lens.set_warp(warp);
            assert_eq!(lens.yaw, 1.);
            assert_eq!(proj.render(&p, lens, 3, 3).get_pixel(1, 1)[1], row);
        }
    }

    #[test]
    fn long_edge_field_matches_level_rays_at_all_zoom_limits() {
        let mut lens = Lens::default();
        for (index, warp) in WARPS.into_iter().enumerate() {
            assert_eq!(warp as usize, index);
            lens.set_warp(warp);
            let (default, min, max) = warp.angles();
            for (factor, expected) in [(1., default), (0., min), (100., max)] {
                lens.zoom(factor);
                assert_eq!(lens.fov, expected.to_radians());
                let edge = lens.scales()[0] * 0.5;
                assert!(edge > 0.);
                assert_eq!(warp.ray(0., 0.), [0., 0., 1.]);
                let [x, _, z] = warp.ray(edge, 0.);
                assert!((2. * x.atan2(z) - lens.fov).abs() < 1e-5);
                if warp == Warp::CrystalBall {
                    continue;
                }
                for (w, h) in [(1., 4.), (1., 1.), (4., 1.)] {
                    let scale = edge / lens.span(w, h);
                    let [x, y, z] = warp.ray(w * scale, h * scale);
                    assert!(x > 0. && y > 0. && z.is_finite());
                }
            }
        }
    }

    #[test]
    fn native_zoom_inverts_the_center_scale_including_blends() {
        for i in 0..=20 {
            let mut lens = Lens::default();
            lens.set_position(i as f32 / 4.);
            let span = lens.span(2800., 1900.);
            let (fov, bound) = lens.native_fov(span, 6000);
            lens.fov = fov;
            let detail = lens.center_detail(span, 6000);
            match bound {
                "" => assert!((detail - 1.).abs() < 0.00001),
                "<" => assert!(detail > 1.),
                ">" => assert!(detail < 1.),
                _ => unreachable!(),
            }
        }
        let lens = Lens::default();
        assert_eq!(lens.native_fov(300., 11904).1, "<");
        assert_eq!(lens.native_fov(4000., 2048).1, ">");
        let angle = |w| lens.native_fov(w, 11904).0.to_degrees();
        assert!((angle(3789.) - 90.).abs() < 0.02);
        assert!(angle(2200.) > angle(1100.));
    }

    #[test]
    fn source_detail_tracks_projection_and_zoom_independently_of_display() {
        let mut lens = Lens::default();
        let photo = 11904;
        let size = |lens: Lens| lens.detail_size((2200, 1320), photo, 1.);
        assert_eq!(size(lens), (3789, 2273));
        assert_eq!(size(lens), lens.detail_size((1100, 660), photo, 1.));
        assert_eq!(size(lens), lens.detail_size((4400, 2640), photo, 1.));
        lens.zoom(0.);
        assert_eq!(size(lens), (805, 483));
        lens.set_warp(Warp::UltraWide);
        assert_eq!(size(lens), (5125, 3075));
        assert_eq!(lens.detail_size((1320, 2200), photo, 1.), (3075, 5125));
        lens.set_position(2.5);
        let (w, _) = size(lens);
        assert!((4500..5125).contains(&w));
        lens.fov = 0.;
        assert_eq!(size(lens), (11904, 5952));
        assert_eq!(lens.detail_size((400, 200), 7680, 0.125), (960, 480));
    }

    #[test]
    fn polar_exports_respect_the_source_budget_and_renderer_limit() {
        let mut lens = Lens::default();
        for position in [3.8, 4., 4.5, 5.] {
            lens.set_position(position);
            lens.zoom(100.);
            for (w, h) in [(800, 800), (4096, 100), (1080, 1920)] {
                let (x, y) = lens.detail_size((w, h), 11904, 1.);
                assert!((1..=16384).contains(&x) && (1..=16384).contains(&y));
                assert!(x * y <= 11904 * 5952 + x + y);
                assert!((x as f32 * h as f32 - y as f32 * w as f32).abs() <= (w + h) as f32);
            }
        }
    }

    #[test]
    fn planet_drag_stays_bounded_through_zoom_and_blends() {
        for position in [3., 3.1, 3.5, 3.99, 4.] {
            let mut lens = Lens::default();
            lens.set_position(position);
            lens.zoom(0.);
            let mut previous = 0.;
            for _ in 0..100 {
                let speed = lens.drag_scale();
                assert!(speed >= previous - 1e-5 && speed <= PI + 1e-5);
                previous = speed;
                lens.zoom(1.05);
            }
        }
        let mut planet = Lens::default();
        planet.set_warp(Warp::TinyPlanet);
        planet.zoom(100.);
        let turn = planet.drag_scale() * 0.1;
        planet.turn_screen(-turn, turn);
        assert!((planet.yaw.to_degrees() + 18.).abs() < 1e-4);
        assert!((planet.pitch.to_degrees() + 72.).abs() < 1e-4);
    }

    #[test]
    fn level_wide_pans_slide_without_bowing_the_horizon() {
        let mut lens = Lens::default();
        lens.set_warp(Warp::UltraWide);
        for x in [-0.49, -0.2, 0., 0.25, 0.49] {
            assert!(world(lens, x, 0.)[1].abs() < 1e-6);
            let pan = Lens {
                yaw: lens.fov * x,
                ..lens
            };
            for y in [-0.3, 0., 0.27] {
                for (a, b) in world(lens, x, y).into_iter().zip(world(pan, 0., y)) {
                    assert!((a - b).abs() < 1e-6);
                }
            }
        }
    }

    #[test]
    fn tilting_and_panning_keep_the_same_lens_geometry() {
        // Rigid rotations preserve angles between any two screen rays, even
        // as we cross the old 25° tilt threshold or manually roll the view.
        let separation = |lens, (x, y), (u, v)| {
            let a = world(lens, x, y);
            let b = world(lens, u, v);
            a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
        };
        for position in [2.5, 3., 3.5] {
            let mut lens = Lens::default();
            lens.set_position(position);
            for degrees in [-90f32, -40., -24., 0., 10., 25., 26., 57., 90.] {
                let moved = Lens {
                    pitch: degrees.to_radians(),
                    yaw: 1.1,
                    roll: 0.3,
                    ..lens
                };
                for (a, b) in [
                    ((0., 0.), (0.48, 0.26)),
                    ((-0.45, 0.14), (-0.45, -0.24)),
                    ((-0.35, -0.22), (0.41, -0.22)),
                ] {
                    let difference = separation(lens, a, b) - separation(moved, a, b);
                    assert!(
                        difference.abs() < 1e-6,
                        "position {position} pitch {degrees}"
                    );
                }
            }
        }
    }

    #[test]
    fn wide_presets_preserve_small_circle_proportions_in_the_corners() {
        // The two screen derivatives must remain perpendicular, with equal length.
        let dot = |a: [f32; 3], b: [f32; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
        for warp in [Warp::Dewarp, Warp::MegaView, Warp::UltraWide] {
            let mut lens = Lens::default();
            lens.set_warp(warp);
            lens.rotate(0.65, 0.36);
            for (w, h) in [(16., 9.), (1., 1.), (9., 16.), (1., 4.)] {
                let span = lens.span(w, h);
                assert_eq!(span, w.max(h));
                for (x, y) in [(0., 0.), (0.49, 0.), (-0.47, -0.48), (0.48, 0.48)] {
                    let (x, y) = (x * w / span, y * h / span);
                    let difference = |dx, dy| {
                        let a = world(lens, x + dx, y + dy);
                        let b = world(lens, x - dx, y - dy);
                        std::array::from_fn(|i| a[i] - b[i])
                    };
                    let dx = difference(0.001, 0.);
                    let dy = difference(0., 0.001);
                    let scale = dot(dx, dx);
                    assert!((dot(dy, dy) / scale - 1.).abs() < 0.001);
                    assert!((dot(dx, dy) / scale).abs() < 0.001);
                }
            }
        }
    }

    #[test]
    fn globe_contains_the_sphere_and_stays_round_in_both_orientations() {
        let mut lens = Lens::default();
        lens.set_warp(Warp::CrystalBall);
        assert_eq!(lens.fov, TAU);
        assert_eq!(world(lens, 0., 0.), [0., 0., 1.]);
        assert_eq!(world(lens, 0., 0.5), [0., 0., -1.]);
        assert_eq!(world(lens, -0.5, 0.), [0., 0., -1.]);
        assert!(world(lens, 0., 0.25)[1] > 0.99999);
        let p = RgbImage::from_pixel(16, 8, Rgb([255; 3]));
        let mut proj = Projection::default();
        for (w, h) in [(15, 9), (9, 15)] {
            let image = proj.render(&p, lens, w, h);
            for (x, y, pixel) in image.enumerate_pixels() {
                let dx = x.abs_diff(w / 2);
                let dy = y.abs_diff(h / 2);
                let inside = (dx * dx + dy * dy) * 4 <= 9 * 9;
                assert_eq!(pixel.0, if inside { [255; 4] } else { [0, 0, 0, 255] });
            }
        }
        let original = lens;
        lens.zoom_at(0.8, 0.4, 0.4);
        assert_eq!(lens, original);
        lens.zoom_at(0.8, 0.1, 0.);
        assert!(lens.fov < TAU && lens.yaw > 0.);
    }

    #[test]
    fn wide_projections_differ_even_at_matched_zoom() {
        let mut angles = Vec::new();
        for warp in WARPS[..4].iter().copied() {
            let lens = Lens {
                warp,
                ..Lens::default()
            };
            let [x, _, z] = warp.ray(lens.scales()[0] * 0.25, 0.);
            let angle = x.atan2(z);
            for &other in &angles {
                assert!(f32::abs(angle - other) > 1e-3);
            }
            angles.push(angle);
        }
    }

    #[test]
    fn center_and_poles_and_seam() {
        let p = RgbImage::from_fn(9, 5, |x, y| Rgb([(x * x) as u8, y as u8, 130]));
        let mut proj = Projection::default();
        let mut lens = Lens::default();
        let mut center = |lens| proj.render(&p, lens, 3, 3).get_pixel(1, 1).0;
        assert_eq!(center(lens), [130, 2, 16, 255]);
        lens.rotate(PI, 0.);
        assert_eq!(center(lens), [130, 2, 32, 255]);
        lens.rotate(0., PI);
        assert_eq!(center(lens)[1], 0);
        lens.rotate(0., -PI);
        assert_eq!(center(lens)[1], 4);
    }
}
