//! A flat image (including Raw and Panorama) has a bounded, unwarped crop.
//! Perspective projections use angular movement instead.
use crate::Viewer;
use gpui::{Context, Pixels, Point, ScrollWheelEvent, px};

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Crop {
    pub left: f32,
    pub top: f32,
    pub span: f32,
}

impl Default for Crop {
    fn default() -> Self {
        Self {
            left: 0.,
            top: 0.,
            span: 1.,
        }
    }
}

impl Crop {
    fn zoom(&mut self, factor: f32, x: f32, y: f32) {
        let old = self.span;
        self.span = (old * factor).clamp(1. / 12., 1.);
        self.shift(
            (self.span - old) * x.clamp(0., 1.),
            (self.span - old) * y.clamp(0., 1.),
        );
    }

    fn shift(&mut self, dx: f32, dy: f32) {
        self.left = (self.left - dx).clamp(0., 1. - self.span);
        self.top = (self.top - dy).clamp(0., 1. - self.span);
    }
}

#[derive(Default, Clone, Copy)]
pub struct Canvas {
    pub left: f32,
    pub top: f32,
    pub w: f32,
    pub h: f32,
}

impl Canvas {
    pub fn fit(self, aspect: f32) -> Self {
        let w = self.w.min(self.h * aspect);
        let h = w / aspect;
        Self {
            w,
            h,
            left: self.left + (self.w - w) * 0.5,
            top: self.top + (self.h - h) * 0.5,
        }
    }
}

impl Viewer {
    pub fn planar(&self) -> bool {
        self.flat || self.raw() || self.view.overview
    }
    pub fn rect(&self) -> Canvas {
        if self.flat {
            self.canvas.fit(self.flat_aspect)
        } else if self.planar() {
            self.canvas.fit(2.)
        } else {
            self.canvas
        }
    }
    fn span(&self) -> f32 {
        self.view.lens.span(self.canvas.w, self.canvas.h)
    }
    pub fn zoom(&mut self, factor: f32, cx: &mut Context<Self>) {
        self.zoom_at(
            factor,
            self.canvas.left + self.canvas.w * 0.5,
            self.canvas.top + self.canvas.h * 0.5,
            cx,
        );
    }

    pub fn zoom_at(&mut self, factor: f32, x: f32, y: f32, cx: &mut Context<Self>) {
        let c = self.canvas;
        if self.path.is_none()
            || !factor.is_finite()
            || factor <= 0.
            || factor == 1.
            || c.w <= 0.
            || c.h <= 0.
            || !(c.left..=c.left + c.w).contains(&x)
            || !(c.top..=c.top + c.h).contains(&y)
        {
            return;
        }
        let rect = self.rect();
        if self.planar() {
            self.view
                .crop
                .zoom(factor, (x - rect.left) / rect.w, (y - rect.top) / rect.h);
        } else {
            let s = self.span();
            let x = (x - c.left - c.w * 0.5) / s;
            let y = (c.top + c.h * 0.5 - y) / s;
            if !self.view.lens.contains(x, y) {
                return;
            }
            self.finish_transition();
            self.view.lens.zoom_at(factor, x, y);
        }
        self.project();
        cx.notify();
    }

    pub fn pan(&mut self, delta: Point<Pixels>, cx: &mut Context<Self>) {
        if self.image.is_none() || self.canvas.w <= 0. || self.canvas.h <= 0. {
            return;
        }
        let dx = f32::from(delta.x);
        let dy = f32::from(delta.y);
        if dx == 0. && dy == 0. {
            return;
        }
        if self.planar() {
            if self.view.crop.span == 1. {
                return;
            }
            let rect = self.rect();
            self.view.crop.shift(
                dx * self.view.crop.span / rect.w,
                dy * self.view.crop.span / rect.h,
            );
        } else {
            self.finish_transition();
            let scale = self.view.lens.drag_scale() / self.span();
            self.view.lens.turn_screen(-dx * scale, dy * scale);
        }
        self.project();
        cx.notify();
    }

    pub fn scroll(&mut self, event: &ScrollWheelEvent, cx: &mut Context<Self>) {
        let delta = event.delta.pixel_delta(px(32.));
        if event.delta.precise() && !event.modifiers.control {
            self.pan(delta, cx);
        } else {
            let amount = (-0.003 * f32::from(delta.y)).clamp(-0.6, 0.6);
            self.zoom_at(
                amount.exp(),
                event.position.x.into(),
                event.position.y.into(),
                cx,
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn crop_tracks_pointer_and_stops_at_edges() {
        let mut c = Crop::default();
        c.zoom(0.5, 0.4, 0.7);
        assert_eq!(c.left + 0.4 * c.span, 0.4);
        assert_eq!(c.top + 0.7 * c.span, 0.7);
        c.shift(-9., 9.);
        assert_eq!((c.left, c.top), (0.5, 0.));
        c.zoom(3., 0., 0.);
        assert_eq!(c, Crop::default());
    }
}
