//! Session-local edits. Compare bypasses the color pass without changing the framing.
use super::{ACCENT, DARK, FG, MUTED, Tip, icon, metadata::WIDTH, row, segments, tool};
use crate::{Picture, Viewer, color::Adjustments};
use gpui::{
    Context, Div, FontWeight, MouseButton, MouseDownEvent, RenderImage, canvas, div, prelude::*,
    px, rgb,
};
use std::sync::Arc;

const NAMES: [&str; 8] = [
    "Exposure",
    "Contrast",
    "Highlights",
    "Shadows",
    "Vibrance",
    "Saturation",
    "Warmth",
    "Tint",
];
const INSET: f32 = 7.;
const TRACK: f32 = WIDTH - 32. - 2. * INSET;

#[derive(Default)]
pub(crate) struct Panel {
    pub visible: bool,
    pub original: bool,
    pub drag: Option<Drag>,
}

#[derive(Clone, Copy)]
pub(crate) struct Drag {
    pub index: usize,
    left: f32,
}

impl Drag {
    pub(super) fn value(self, x: f32) -> i16 {
        ((x - self.left) * 200. / TRACK - 100.)
            .round()
            .clamp(-100., 100.) as i16
    }
}

impl Viewer {
    pub(crate) fn effective_adjustments(&self) -> Adjustments {
        if self.adjust.original {
            Adjustments::default()
        } else {
            self.view.adjustments
        }
    }

    pub(crate) fn refresh_adjustments(&mut self, cx: &mut Context<Self>) {
        if let Some(frame) = &self.flat_source {
            // Single-lens proxies arrive from FFmpeg as BGRA. Keep a clean frame
            // so editing a paused clip never applies the previous edit twice.
            let mut pixels = frame.clone();
            self.effective_adjustments().apply_bgra(&mut pixels);
            self.set_image(
                Some(Picture::Bitmap(Arc::new(RenderImage::new([
                    image::Frame::new(pixels),
                ])))),
                cx,
            );
        } else {
            self.project();
        }
        cx.notify();
    }

    pub(crate) fn toggle_adjustments(&mut self, cx: &mut Context<Self>) {
        if self.path.is_none() {
            return;
        }
        if self.metadata.visible {
            self.toggle_metadata(cx);
        }
        self.panel = None;
        self.clean = false;
        self.adjust.visible = !self.adjust.visible;
        self.adjust.drag = None;
        if std::mem::take(&mut self.adjust.original) {
            self.refresh_adjustments(cx);
        }
        cx.notify();
    }

    pub(super) fn set_adjustment(&mut self, index: usize, value: i16, cx: &mut Context<Self>) {
        if self.view.adjustments.0[index] == value && !self.adjust.original {
            return;
        }
        self.view.adjustments.0[index] = value;
        self.adjust.original = false;
        self.refresh_adjustments(cx);
    }

    fn adjustment_slider(&self, index: usize, cx: &mut Context<Self>) -> Div {
        let value = self.view.adjustments.0[index];
        let start = cx.listener(move |this, &(x, left, reset): &(f32, f32, bool), _, cx| {
            let drag = Drag {
                index,
                left: left + INSET,
            };
            this.adjust.drag = (!reset).then_some(drag);
            this.set_adjustment(index, if reset { 0 } else { drag.value(x) }, cx);
            cx.stop_propagation();
        });
        let hit = canvas(
            |bounds, window, _| window.insert_hitbox(bounds, gpui::HitboxBehavior::Normal),
            move |bounds, hitbox, window, _| {
                window.on_mouse_event(move |e: &MouseDownEvent, phase, window, cx| {
                    if phase.bubble() && e.button == MouseButton::Left && hitbox.is_hovered(window)
                    {
                        start(
                            &(
                                e.position.x.into(),
                                bounds.origin.x.into(),
                                e.click_count == 2,
                            ),
                            window,
                            cx,
                        );
                    }
                });
            },
        );
        let display = if index == 0 {
            format!("{:+.2} EV", f32::from(value) / 50.)
        } else if value == 0 {
            "0".to_string()
        } else {
            format!("{value:+}")
        };
        let center = TRACK / 2.;
        let delta = center * f32::from(value) / 100.;
        let accent = match (index, value < 0) {
            (6, false) => 0xffbb73,
            (7, true) => 0x73d6ac,
            (7, false) => 0xea98d2,
            _ => ACCENT,
        };
        div()
            .flex_none()
            .mb_1()
            .child(
                row()
                    .h(px(21.))
                    .child(NAMES[index])
                    .child(div().flex_1())
                    .child(
                        row()
                            .id(("adjust-value", index))
                            .px_1()
                            .rounded_md()
                            .text_color(rgb(if value == 0 { MUTED } else { accent }))
                            .font_family("Menlo")
                            .text_size(px(11.))
                            .cursor_pointer()
                            .hover(|el| el.bg(rgb(0x353b45)))
                            .tooltip(|_, cx| cx.new(|_| Tip("Reset to zero")).into())
                            .on_click(
                                cx.listener(move |this, _, _, cx| {
                                    this.set_adjustment(index, 0, cx)
                                }),
                            )
                            .child(display),
                    ),
            )
            .child(
                div()
                    .relative()
                    .w(px(TRACK + 2. * INSET))
                    .h(px(24.))
                    .cursor_pointer()
                    .child(
                        div()
                            .absolute()
                            .left(px(INSET))
                            .top(px(10.5))
                            .h(px(3.))
                            .w(px(TRACK))
                            .rounded_full()
                            .bg(rgb(0x464d58)),
                    )
                    .child(
                        div()
                            .absolute()
                            .left(px(INSET + center - 0.5))
                            .top(px(8.))
                            .w(px(1.))
                            .h(px(8.))
                            .bg(rgb(MUTED)),
                    )
                    .child(
                        div()
                            .absolute()
                            .left(px(INSET + center + delta.min(0.)))
                            .top(px(10.5))
                            .w(px(delta.abs()))
                            .h(px(3.))
                            .bg(rgb(accent)),
                    )
                    .child(
                        div()
                            .absolute()
                            .left(px(INSET + center + delta - 6.))
                            .top(px(6.))
                            .size(px(12.))
                            .rounded_full()
                            .shadow_sm()
                            .bg(rgb(0xf1f5fc)),
                    )
                    .child(hit.absolute().size_full()),
            )
    }

    pub(super) fn adjustment_sidebar(&self, cx: &mut Context<Self>) -> Div {
        let changed = self.view.adjustments != Adjustments::default();
        let compare = segments().children(["Original", "Adjusted"].into_iter().enumerate().map(
            |(i, name)| {
                let original = i == 0;
                row()
                    .id(("compare", i))
                    .flex_1()
                    .justify_center()
                    .h(px(25.))
                    .rounded_md()
                    .cursor_pointer()
                    .when(self.adjust.original == original, |s| {
                        s.bg(rgb(0x424953)).shadow_sm()
                    })
                    .when(self.adjust.original != original, |s| {
                        s.text_color(rgb(MUTED)).hover(|s| s.bg(rgb(0x30353c)))
                    })
                    .child(name)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.adjust.original = original;
                        this.refresh_adjustments(cx);
                    }))
            },
        ));
        let mut body = div()
            .id("adjust-list")
            .flex_1()
            .min_h_0()
            .overflow_y_scroll()
            .px(px(15.))
            .pb_3();
        for (name, range) in [("Light", 0..4), ("Color", 4..8)] {
            body = body.child(
                div()
                    .mt_3()
                    .pt_2()
                    .mb_2()
                    .border_t_1()
                    .border_color(rgb(0x33373f))
                    .font_weight(FontWeight::SEMIBOLD)
                    .child(name),
            );
            for i in range {
                body = body.child(self.adjustment_slider(i, cx));
            }
        }
        div()
            .w(px(WIDTH))
            .h_full()
            .flex_none()
            .flex()
            .flex_col()
            .bg(rgb(DARK))
            .text_size(px(12.))
            .text_color(rgb(FG))
            .border_l_1()
            .border_color(rgb(0x121417))
            .child(
                row()
                    .pl_3()
                    .pr_2()
                    .h(px(43.))
                    .gap_2()
                    .child(icon("slider.horizontal.3", 15., ACCENT))
                    .child(
                        div()
                            .text_size(px(13.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .child("Adjustments"),
                    )
                    .child(div().flex_1())
                    .child(
                        row()
                            .id("adjust-reset")
                            .h(px(24.))
                            .px_1()
                            .rounded_md()
                            .child("Reset all")
                            .text_color(rgb(if changed { ACCENT } else { MUTED }))
                            .when(changed, |el| {
                                el.cursor_pointer().hover(|s| s.bg(rgb(0x353b45))).on_click(
                                    cx.listener(|this, _, _, cx| {
                                        this.view.adjustments = Adjustments::default();
                                        this.adjust.original = false;
                                        this.refresh_adjustments(cx);
                                    }),
                                )
                            }),
                    )
                    .child(
                        tool("xmark", "Close adjustments  ·  A", false)
                            .on_click(cx.listener(|this, _, _, cx| this.toggle_adjustments(cx))),
                    ),
            )
            .child(div().px_3().flex_none().child(compare))
            .child(body)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn slider_uses_its_actual_track_and_clamps_outside() {
        let drag = Drag {
            index: 0,
            left: 427.,
        };
        for n in -110..=110 {
            let x = drag.left + TRACK * (n as f32 + 100.) / 200.;
            assert_eq!(drag.value(x), n.clamp(-100, 100));
        }
    }
}
