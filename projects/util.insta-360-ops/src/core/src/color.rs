//! Viewer color controls, applied to display RGB after the projection and stitch.
//! Keep the pixel operations in sync with adjustRGB in the viewer’s Projection.metal.
use image::RgbaImage;
use rayon::prelude::*;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct Adjustments(pub [i16; 8]);

impl Adjustments {
    /// Zero gain signals a neutral bypass. One stop doubles linear light, so
    /// display-encoded channels scale by 2^(1/2.2) for each stop.
    pub fn coefficients(self) -> [f32; 8] {
        if self == Self::default() {
            return [0.; 8];
        }
        let mut values = self.0.map(|v| f32::from(v.clamp(-100, 100)) / 100.);
        values[0] = (values[0] * 2. / 2.2).exp2();
        values
    }

    pub fn apply_bgra(self, frame: &mut RgbaImage) {
        self.apply::<4>(frame.as_mut());
    }

    pub fn apply_rgb(self, frame: &mut [u8]) {
        self.apply::<3>(frame);
    }

    fn apply<const STRIDE: usize>(self, frame: &mut [u8]) {
        let channels = if STRIDE == 4 { [2, 1, 0] } else { [0, 1, 2] };
        let [
            gain,
            contrast,
            highlights,
            shadows,
            vibrance,
            saturation,
            warmth,
            tint,
        ] = self.coefficients();
        if gain == 0. {
            return;
        }
        let balance = [
            gain * (1. + 0.20 * warmth + 0.09 * tint),
            gain * (1. - 0.12 * tint),
            gain * (1. - 0.20 * warmth + 0.09 * tint),
        ];
        frame.par_chunks_mut(4096 * STRIDE).for_each(|chunk| {
            for pixel in chunk.as_chunks_mut::<STRIDE>().0 {
                let rgb: [f32; 3] =
                    std::array::from_fn(|i| f32::from(pixel[channels[i]]) / 255. * balance[i]);
                let [r, g, b] = rgb;
                let luma = 0.299 * r + 0.587 * g + 0.114 * b;
                let y = luma.min(1.);
                // Shape the tonal ranges with gains, so black masks stay black.
                let dark = 1. - y;
                let lift = 1. + shadows * 0.9 * dark * dark * dark * dark;
                let tone = (1. + contrast * 0.95 * (2. * y - 1.) * dark)
                    * (1. + highlights * 0.35 * y * y)
                    * lift
                    * lift;
                let muted = 1. - (r.max(g).max(b) - r.min(g).min(b)).min(1.);
                let chroma = (1. + saturation) * (1. + vibrance * muted * muted);
                for (dst, value) in channels.into_iter().zip(rgb) {
                    pixel[dst] = ((luma + (value - luma) * chroma) * tone * 255. + 0.5) as u8;
                }
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(values: [i16; 8], rgb: [u8; 3]) -> [u8; 3] {
        let mut image = RgbaImage::from_pixel(1, 1, image::Rgba([rgb[2], rgb[1], rgb[0], 133]));
        Adjustments(values).apply_bgra(&mut image);
        let [b, g, r, a] = image.get_pixel(0, 0).0;
        assert_eq!(a, 133);
        let mut packed = rgb;
        Adjustments(values).apply_rgb(&mut packed);
        assert_eq!(packed, [r, g, b]);
        [r, g, b]
    }

    #[test]
    fn neutral_and_masks_are_exact() {
        for v in 0..=255 {
            let rgb = [v, 255 - v, v / 3];
            assert_eq!(sample([0; 8], rgb), rgb);
        }
        assert_eq!(sample([100; 8], [0; 3]), [0; 3]);
        assert_eq!(sample([-100; 8], [0; 3]), [0; 3]);
    }

    #[test]
    fn tonal_ranges_and_color_axes() {
        let adjust = |i: usize, v, rgb| {
            let mut controls = [0; 8];
            controls[i] = v;
            sample(controls, rgb)
        };
        assert_eq!(adjust(0, 50, [100; 3]), [137; 3]);
        assert!(adjust(1, 100, [60; 3])[0] < 60 && adjust(1, 100, [180; 3])[0] > 180);
        assert!(adjust(2, -100, [220; 3])[0] < 200 && adjust(2, -100, [30; 3])[0] >= 29);
        assert!(adjust(3, 100, [30; 3])[0] > 50 && adjust(3, 100, [220; 3])[0] <= 221);
        assert!(adjust(4, 100, [130, 120, 120])[0] > 130);
        assert_eq!(adjust(4, 100, [255, 0, 0]), [255, 0, 0]);
        assert_eq!(adjust(5, -100, [255, 0, 0]), [76; 3]);
        let [r, g, b] = adjust(6, 100, [100; 3]);
        assert!(r > g && g > b);
        let [r, g, b] = adjust(7, 100, [100; 3]);
        assert!(r == b && g < r);
    }
}
