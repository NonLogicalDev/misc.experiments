//! Fine correction on the stabilized sphere, independent of viewport navigation.
use super::{ACCENT, FG, MUTED, label, row, segments};
use crate::{Offset, Viewer, icons::icon, renderer::Input};
use gpui::{
    ClickEvent, Context, CursorStyle, Div, MouseButton, MouseDownEvent, MouseMoveEvent,
    MouseUpEvent, canvas, div, prelude::*, px, rgb,
};

#[derive(Clone, Copy, PartialEq)]
enum Axis {
    Roll,
    Pitch,
    Heading,
}

impl Axis {
    fn value(self, offset: Offset) -> i32 {
        match self {
            Self::Roll => offset.roll,
            Self::Pitch => offset.pitch,
            Self::Heading => offset.yaw,
        }
    }

    fn with_value(self, mut offset: Offset, value: i32) -> Offset {
        match self {
            Self::Roll => offset.roll = value.clamp(-1800, 1800),
            Self::Pitch => offset.pitch = value.clamp(-900, 900),
            Self::Heading => offset.yaw = value.clamp(-1800, 1800),
        }
        offset
    }
}

#[derive(Clone, Copy)]
pub(crate) struct Drag {
    axis: Axis,
    start_x: f32,
    start_value: i32,
    step: i32,
    current: i32,
}

impl Viewer {
    fn set_trim(&mut self, offset: Offset, cx: &mut Context<Self>) {
        if offset == self.view.offset {
            return;
        }
        self.view.offset = offset;
        self.reproject_camera(cx);
        cx.notify();
    }

    pub(super) fn trim_controls(&self, menu: Div, cx: &mut Context<Self>) -> Div {
        let offset = self.view.offset;
        let header = row()
            .child(
                row()
                    .id("trim-back")
                    .h(px(26.))
                    .cursor_pointer()
                    .text_color(rgb(ACCENT))
                    .hover(|s| s.text_color(rgb(FG)))
                    .child(icon("chevron.left", 13., ACCENT))
                    .child("Stabilization")
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.editing_offset = false;
                        this.trim_drag = None;
                        cx.notify();
                    })),
            )
            .child(div().flex_1())
            .child(
                row()
                    .id("reset-trim")
                    .h(px(26.))
                    .px_1()
                    .rounded_md()
                    .text_size(px(12.))
                    .child("Reset all")
                    .when(offset == Offset::default(), |el| el.text_color(rgb(MUTED)))
                    .when(offset != Offset::default(), |el| {
                        el.cursor_pointer()
                            .text_color(rgb(ACCENT))
                            .hover(|s| s.bg(rgb(0x353b45)))
                            .on_click(
                                cx.listener(|this, _, _, cx| this.set_trim(Offset::default(), cx)),
                            )
                    }),
            );
        let axes = [
            (Axis::Roll, "Roll", "rotate.right"),
            (Axis::Pitch, "Pitch", "arrow.up.and.down"),
            (Axis::Heading, "Heading", "arrow.left.and.right"),
        ];
        menu.child(header)
            .child(label("Angle trim for this file"))
            .children(
                axes.into_iter()
                    .enumerate()
                    .map(|(i, (axis, name, symbol))| {
                        let stepper = |sign: i32, glyph, cx: &mut Context<Self>| {
                            row()
                                .id((glyph, i))
                                .size(px(30.))
                                .justify_center()
                                .rounded(px(5.))
                                .cursor_pointer()
                                .hover(|s| s.bg(rgb(0x353b45)))
                                .active(|s| s.bg(rgb(0x464e5b)))
                                .child(icon(glyph, 13., FG))
                                .on_click(cx.listener(move |this, e: &ClickEvent, _, cx| {
                                    let offset = this.view.offset;
                                    let step = if e.modifiers().shift { 10 } else { 1 };
                                    this.set_trim(
                                        axis.with_value(offset, axis.value(offset) + sign * step),
                                        cx,
                                    );
                                }))
                        };
                        let mut value = axis.value(offset);
                        if let Some(drag) = self.trim_drag.filter(|d| d.axis == axis) {
                            value = drag.current;
                        }
                        let text = if value == 0 {
                            "0.0°".into()
                        } else {
                            format!("{:+.1}°", value as f64 / 10.)
                        };
                        row()
                            .gap_2()
                            .child(icon(symbol, 16., MUTED))
                            .child(name)
                            .child(div().flex_1())
                            .child(
                                segments()
                                    .child(stepper(-1, "minus", cx))
                                    .child(
                                        row()
                                            .id(("trim-value", i))
                                            .w(px(92.))
                                            .h(px(30.))
                                            .justify_center()
                                            .rounded(px(5.))
                                            .font_family("Menlo")
                                            .text_size(px(13.))
                                            .text_color(rgb(if value == 0 { FG } else { ACCENT }))
                                            .bg(rgb(0x262c34))
                                            .hover(|s| s.bg(rgb(0x353b45)))
                                            .cursor(CursorStyle::ResizeLeftRight)
                                            .child(text)
                                            .on_mouse_down(
                                                MouseButton::Left,
                                                cx.listener(
                                                    move |this, e: &MouseDownEvent, _, cx| {
                                                        this.trim_drag = Some(Drag {
                                                            axis,
                                                            current: value,
                                                            start_x: e.position.x.into(),
                                                            start_value: axis
                                                                .value(this.view.offset),
                                                            step: if e.modifiers.shift {
                                                                10
                                                            } else {
                                                                1
                                                            },
                                                        });
                                                        cx.stop_propagation();
                                                        cx.notify();
                                                    },
                                                ),
                                            ),
                                    )
                                    .child(stepper(1, "plus", cx)),
                            )
                    }),
            )
            .child(label("Drag a value or use ± for 0.1°. Hold Shift for 1°."))
            .child(self.trim_tracking(cx))
    }

    // Listen before mouse-down so short drags can finish in the same frame.
    fn trim_tracking(&self, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let view = cx.weak_entity();
        canvas(
            |_, _, _| (),
            move |_, _, window, _| {
                let adjust = move |x: gpui::Pixels, end: bool, cx: &mut gpui::App| {
                    let Some(view) = view.upgrade() else { return };
                    let Some(drag) = view.read(cx).trim_drag else {
                        return;
                    };
                    cx.stop_propagation();
                    view.update(cx, |this, cx| {
                        let delta = ((f32::from(x) - drag.start_x) / 2.).round() as i32;
                        let offset = drag
                            .axis
                            .with_value(this.view.offset, drag.start_value + delta * drag.step);
                        if end {
                            this.trim_drag = None;
                        } else if let Some(active) = &mut this.trim_drag {
                            active.current = drag.axis.value(offset);
                        }
                        if end || !matches!(this.input, Some(Input::Image(..))) {
                            this.set_trim(offset, cx);
                        }
                        cx.notify();
                    });
                };
                let update = adjust.clone();
                window.on_mouse_event(move |e: &MouseMoveEvent, phase, _, cx| {
                    if phase.capture() {
                        update(
                            e.position.x,
                            e.pressed_button != Some(MouseButton::Left),
                            cx,
                        );
                    }
                });
                window.on_mouse_event(move |e: &MouseUpEvent, phase, _, cx| {
                    if phase.capture() && e.button == MouseButton::Left {
                        adjust(e.position.x, true, cx);
                    }
                });
            },
        )
        .absolute()
    }
}
