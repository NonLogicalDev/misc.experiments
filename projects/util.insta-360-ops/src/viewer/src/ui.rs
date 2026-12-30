pub(crate) mod adjust;
mod map;
pub(crate) mod metadata;
pub(crate) mod trim;
use crate::{
    Orientation, Picture, Stitch, Viewer, Warp,
    export::{Format, Status},
    icons::icon,
};
use gpui::{
    Context, Div, ExternalPaths, MouseButton, MouseDownEvent, MouseMoveEvent, MouseUpEvent,
    ScrollWheelEvent, Stateful, Window, div, img, prelude::*, px, rgb, rgba, surface,
};

const BAR: f32 = 46.;
const CAMERA_MENU_WIDTH: f32 = 356.;
const PLAYBAR: f32 = 52.;
const DARK: u32 = 0x1c1f24;
const FG: u32 = 0xe5e8ee;
const MUTED: u32 = 0xa2abb9;
const ACCENT: u32 = 0x83beff;

#[derive(Clone, Copy, PartialEq)]
pub enum Panel {
    Orientation,
    Lens,
    Export,
}
struct Tip<T>(T);
impl<T: Into<gpui::SharedString> + Clone + 'static> Render for Tip<T> {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        div()
            .rounded_md()
            .bg(rgb(0x353941))
            .text_color(rgb(FG))
            .text_size(px(12.))
            .px_2()
            .py_1()
            .shadow_md()
            .child(Into::<gpui::SharedString>::into(self.0.clone()))
    }
}

fn row() -> Div {
    div().flex().items_center().gap(px(4.)).flex_none()
}
fn divider() -> Div {
    div().h(px(18.)).w(px(1.)).mx(px(6.)).bg(rgb(0x393e47))
}
fn tool(name: &'static str, tip: &'static str, active: bool) -> Stateful<Div> {
    row()
        .id(tip)
        .justify_center()
        .rounded(px(6.))
        .h(px(30.))
        .min_w(px(30.))
        .cursor_pointer()
        .when(active, |el| el.bg(rgb(0x2a415c)))
        .hover(|el| el.bg(rgb(0x353b45)))
        .active(|el| el.bg(rgb(0x464e5b)))
        .tooltip(move |_, cx| cx.new(|_| Tip(tip)).into())
        .child(icon(name, 17., if active { ACCENT } else { FG }))
}

fn label(text: impl Into<String>) -> Div {
    div()
        .text_color(rgb(MUTED))
        .text_size(px(12.))
        .child(text.into())
}
fn clock(t: f64) -> String {
    let t = (t * 10.).round() as u64;
    format!("{:02}:{:02}.{}", t / 600, (t / 10) % 60, t % 10)
}
fn option(
    id: &'static str,
    symbol: &'static str,
    title: &'static str,
    detail: String,
) -> Stateful<Div> {
    row()
        .id(id)
        .w_full()
        .gap_3()
        .p_2()
        .rounded_md()
        .cursor_pointer()
        .hover(|s| s.bg(rgb(0x383e49)))
        .child(icon(symbol, 20., ACCENT))
        .child(div().flex().flex_col().child(title).child(label(detail)))
}

#[derive(Clone, Copy)]
enum CameraChoice {
    Raw,
    Stitched,
    LookAround,
    Panorama,
    Off,
    Horizon,
    Full,
    Seam(Stitch),
}

impl CameraChoice {
    fn label(self) -> (&'static str, &'static str, &'static str) {
        match self {
            Self::Seam(mode) => match mode {
                Stitch::Feather => ("Feather", "", "Blend both lenses across the seam"),
                Stitch::OpticalFlow => ("Optical Flow", "", "Match nearby details before blending"),
                Stitch::HardCut => ("Hard Cut", "", "Switch lenses without blending"),
                Stitch::NoFill | Stitch::NoFillSoft => {
                    ("No Fill", "", "Leave the seam strip black")
                }
            },
            Self::Raw => (
                "Raw",
                "rectangle.split.2x1",
                "Original lenses side by side  ·  1",
            ),
            Self::Stitched => (
                "Stitched",
                "circle.lefthalf.filled",
                "Join both lenses into one sphere",
            ),
            Self::LookAround => (
                "Look Around",
                "globe",
                "Pan and zoom inside the sphere  ·  P",
            ),
            Self::Panorama => ("Panorama", "pano", "See the entire 2:1 panorama  ·  P"),
            Self::Off => ("Off", "lock.open", "Keep all camera motion  ·  4"),
            Self::Horizon => ("Horizon", "level", "Level the view and follow turns  ·  2"),
            Self::Full => (
                "Full Lock",
                "lock",
                "Hold a direction as the camera turns  ·  3",
            ),
        }
    }
}

pub(crate) const WARPS: [(Warp, &str, &str); 6] = [
    (Warp::Linear, "Linear", "Straight lines"),
    (Warp::Dewarp, "Dewarp", "Gentle edge correction"),
    (Warp::MegaView, "MegaView", "Balanced wide view"),
    (Warp::UltraWide, "UltraWide", "Steady horizontal pans"),
    (Warp::TinyPlanet, "Tiny Planet", "Look down"),
    (Warp::CrystalBall, "Crystal Ball", "Whole sphere"),
];

#[derive(Clone, Copy)]
pub struct ProjectionDrag {
    track: (f32, f32),
    // A click on a stop animates like the preset picker. As soon as the
    // pointer moves, scrub directly, without easing behind the pointer.
    preset: Option<(f32, Warp)>,
}

// Track lengths are in points, independent of the display scale factor.
fn projection_position(x: f32, (left, width): (f32, f32), snap: bool) -> f32 {
    let step = width / 5.;
    let value = ((x - left) / step).clamp(0., 5.);
    let nearest = value.round();
    if snap && (value - nearest).abs() * step <= 6. {
        nearest
    } else {
        value
    }
}

fn segments() -> Div {
    row()
        .rounded(px(8.))
        .bg(rgb(0x111419))
        .p(px(3.))
        .gap(px(1.))
}

impl Viewer {
    fn request_previews(&mut self, cx: &mut Context<Self>) {
        let (tx, rx) = async_channel::bounded(1);
        let epoch = self.epoch;
        let _ = self
            .requests
            .send(crate::Request::Previews(epoch, self.view.lens, tx));
        self.preview_task = Some(cx.spawn(async move |view, cx| {
            if let Ok(images) = rx.recv().await {
                let _ = view.update(cx, |this, cx| {
                    if this.epoch == epoch && this.panel == Some(Panel::Lens) {
                        this.previews = images
                            .into_iter()
                            .map(|pixels| {
                                std::sync::Arc::new(gpui::RenderImage::new([image::Frame::new(
                                    pixels,
                                )]))
                            })
                            .collect();
                        cx.notify();
                    }
                });
            }
        }));
    }

    fn projection_slider(&self, width: f32, cx: &mut Context<Self>) -> Div {
        let inset = 22.;
        let length = width - 2. * inset;
        let step = length / 5.;
        let value = self.view.lens.position();
        let offset = value * step;
        let solid = step * Warp::TinyPlanet.position();
        let dash_count = (step / 8.).round() as usize;
        let period = step / dash_count as f32;
        let start = cx.listener(move |this, &(x, left): &(f32, f32), _, cx| {
            let track = (left + inset, length);
            this.last_point = None;
            let value = projection_position(x, track, this.snap_projection);
            let preset = (value.fract() == 0.).then(|| (x, WARPS[value as usize].0));
            this.projection_drag = Some(ProjectionDrag { track, preset });
            if preset.is_none() {
                this.slide_projection(value, false, cx);
            }
            cx.stop_propagation();
        });
        // Use the painted position so the toolbar and the deferred lens menu
        // share the same control even after resizing or snapping to a window edge.
        let input = gpui::canvas(
            |bounds, window, _| window.insert_hitbox(bounds, gpui::HitboxBehavior::Normal),
            move |bounds, hitbox, window, _| {
                window.on_mouse_event(move |e: &MouseDownEvent, phase, window, cx| {
                    if phase.bubble() && e.button == MouseButton::Left && hitbox.is_hovered(window)
                    {
                        start(&(e.position.x.into(), bounds.origin.x.into()), window, cx);
                    }
                });
            },
        );
        div()
            .relative()
            .flex_none()
            .cursor_pointer()
            .w(px(width))
            .h(px(36.))
            .child(
                div()
                    .absolute()
                    .top(px(9.))
                    .left(px(inset))
                    .w(px(solid))
                    .h(px(3.))
                    .rounded_full()
                    .bg(rgb(0x535b67))
                    .child(
                        div()
                            .h_full()
                            .w(px(offset.min(solid)))
                            .rounded_full()
                            .bg(rgb(ACCENT)),
                    ),
            )
            // The dashed span only selects endpoints, even when Snap is off.
            .children((0..dash_count).map(|i| {
                div()
                    .absolute()
                    .top(px(9.))
                    .left(px(inset + solid + (i as f32 + 0.24) * period))
                    .w(px(0.52 * period))
                    .h(px(3.))
                    .rounded_full()
                    .bg(rgb(if offset > solid { ACCENT } else { 0x7e8796 }))
            }))
            .children(WARPS.iter().map(|&(warp, title, _)| {
                let position = warp.position();
                let x = inset + position * step;
                let selected = !self.view.overview && self.view.lens.warp == warp;
                let short = match warp {
                    Warp::MegaView => "Mega",
                    Warp::UltraWide => "Wide",
                    Warp::TinyPlanet => "Planet",
                    Warp::CrystalBall => "Ball",
                    _ => title,
                };
                div()
                    .absolute()
                    .left(px(x - step * 0.5))
                    .top(px(7.))
                    .w(px(step))
                    .flex()
                    .flex_col()
                    .items_center()
                    .gap(px(3.))
                    .child(
                        div()
                            .size(px(7.))
                            .rounded_full()
                            .bg(rgb(if position <= value { ACCENT } else { 0x7e8796 })),
                    )
                    .child(
                        div()
                            .text_size(px(10.))
                            .line_height(px(13.))
                            .whitespace_nowrap()
                            .text_color(rgb(if selected { ACCENT } else { MUTED }))
                            .child(short),
                    )
            }))
            .child(
                div()
                    .absolute()
                    .left(px(inset + offset - 6.5))
                    .top(px(4.))
                    .size(px(13.))
                    .rounded_full()
                    .shadow_sm()
                    .bg(rgb(0xf1f5fc)),
            )
            .child(input.absolute().size_full())
    }

    // Capture moves and releases before other controls, including when the
    // pointer has left the slider or crossed the edge of the popup.
    fn slider_tracking(&self, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let view = cx.weak_entity();
        gpui::canvas(
            |_, _, _| (),
            move |_, _, window, _| {
                let drag = move |x: gpui::Pixels, end: bool, cx: &mut gpui::App| {
                    let Some(view) = view.upgrade() else { return };
                    if view.read(cx).scrubbing.is_some() {
                        cx.stop_propagation();
                        view.update(cx, |this, cx| this.scrub_to(x.into(), end, cx));
                        return;
                    }
                    if let Some(track) = view.read(cx).adjust.drag {
                        cx.stop_propagation();
                        view.update(cx, |this, cx| {
                            if end {
                                this.adjust.drag = None;
                            }
                            this.set_adjustment(track.index, track.value(x.into()), cx);
                        });
                        return;
                    }
                    let Some(mut drag) = view.read(cx).projection_drag else {
                        return;
                    };
                    cx.stop_propagation();
                    view.update(cx, |this, cx| {
                        let x = f32::from(x);
                        if let Some((start, warp)) = drag.preset
                            && (x - start).abs() < 2.
                        {
                            if end {
                                this.projection_drag = None;
                                this.warp(warp, cx);
                            }
                            return;
                        }
                        drag.preset = None;
                        this.projection_drag = (!end).then_some(drag);
                        this.slide_projection(
                            projection_position(x, drag.track, this.snap_projection),
                            end,
                            cx,
                        );
                    });
                };
                let update = drag.clone();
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
                        drag(e.position.x, true, cx);
                    }
                });
            },
        )
        .absolute()
    }

    fn lens_picker(&self, show_slider: bool, cx: &mut Context<Self>) -> Div {
        div()
            .occlude()
            .flex()
            .flex_col()
            .p(px(10.))
            .gap(px(6.))
            .rounded(px(12.))
            .border_1()
            .border_color(rgb(0x444953))
            .shadow_lg()
            .bg(rgb(0x22262d))
            .w(px(412.))
            .child(row().px_1().h(px(22.)).child("Lens projection"))
            .when(show_slider, |el| el.child(self.projection_slider(390., cx)))
            .children(WARPS.chunks(3).map(|group| {
                row()
                    .gap(px(6.))
                    .children(group.iter().map(|&(warp, title, description)| {
                        let selected =
                            self.view.lens.position() == warp.position() && !self.view.overview;
                        let preview = self.previews.get(warp.position() as usize);
                        div()
                            .flex()
                            .flex_col()
                            .w(px(126.))
                            .id(title)
                            .cursor_pointer()
                            .rounded(px(8.))
                            .p(px(2.))
                            .gap(px(3.))
                            .border_1()
                            .border_color(if selected { rgb(ACCENT) } else { rgb(0x22262d) })
                            .when(selected, |el| el.bg(rgb(0x263d56)))
                            .when(!selected, |el| {
                                el.hover(|s| s.bg(rgb(0x353c46)).border_color(rgb(0x657181)))
                            })
                            .child(
                                div()
                                    .w(px(120.))
                                    .h(px(72.))
                                    .overflow_hidden()
                                    .rounded(px(5.))
                                    .bg(rgb(0x111419))
                                    .flex()
                                    .items_center()
                                    .justify_center()
                                    .when_some(preview, |el, image| {
                                        el.child(img(image.clone()).size_full())
                                    })
                                    .when(preview.is_none(), |el| el.child(label(description))),
                            )
                            .child(
                                row()
                                    .px(px(4.))
                                    .h(px(22.))
                                    .text_size(px(12.))
                                    .child(title)
                                    .child(div().flex_1())
                                    .when(selected, |el| el.child(icon("checkmark", 12., ACCENT))),
                            )
                            .tooltip(move |_, cx| cx.new(|_| Tip(description)).into())
                            .on_click(cx.listener(move |this, _, _, cx| this.warp(warp, cx)))
                    }))
            }))
    }

    fn show_browser(&self, window: &Window) -> bool {
        self.sidebar
            && !self.clean
            && self.path.is_some()
            && f32::from(window.viewport_size().width) >= 640.
    }
    pub fn panel(&mut self, cx: &mut Context<Self>, panel: Panel) {
        if self.path.is_none()
            || (panel == Panel::Orientation && !self.has_lenses())
            || (panel == Panel::Lens && (self.flat || self.raw()))
            || (panel == Panel::Export && (self.flat || matches!(self.export, Status::Busy(_))))
        {
            return;
        }
        self.clean = false;
        self.panel = (self.panel != Some(panel)).then_some(panel);
        self.editing_offset = false;
        self.trim_drag = None;
        if self.panel == Some(Panel::Lens) {
            self.request_previews(cx);
        }
        if panel == Panel::Export && self.playing {
            self.toggle(cx);
        }
        cx.notify();
    }
    fn camera_menu(&self, cx: &mut Context<Self>) -> Div {
        use CameraChoice::*;
        let raw = self.raw();
        let stabilization = self.view.camera.stabilization;
        let automatic = !raw && matches!(stabilization, Orientation::Horizon | Orientation::Full);
        let menu = div()
            .occlude()
            .w(px(CAMERA_MENU_WIDTH))
            .p(px(14.))
            .flex()
            .flex_col()
            .gap(px(10.))
            .rounded(px(12.))
            .bg(rgb(0x22262d))
            .shadow_lg()
            .border_1()
            .border_color(rgb(0x444953));
        if automatic && self.editing_offset {
            return self.trim_controls(menu, cx);
        }
        let no_fill = if self.view.feather_edges {
            Stitch::NoFillSoft
        } else {
            Stitch::NoFill
        };
        let group = |title: &'static str,
                     options: &[CameraChoice],
                     disabled: bool,
                     cx: &mut Context<Self>| {
            div()
                .flex()
                .flex_col()
                .gap(px(6.))
                .when(disabled, |el| el.opacity(0.42))
                .child(
                    row()
                        .h(px(17.))
                        .child(label(title))
                        .when(automatic && matches!(options.first(), Some(Off)), |el| {
                            let adjusted = self.correction().offset != Default::default();
                            el.child(div().flex_1()).child(
                                row()
                                    .id("trim-angles")
                                    .h(px(22.))
                                    .cursor_pointer()
                                    .text_size(px(12.))
                                    .text_color(rgb(ACCENT))
                                    .hover(|s| s.text_color(rgb(FG)))
                                    .child(if adjusted {
                                        "Angle trim applied"
                                    } else {
                                        "Angle trim"
                                    })
                                    .child(icon("chevron.right", 10., ACCENT))
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.editing_offset = true;
                                        cx.notify();
                                    })),
                            )
                        })
                        .when(matches!(options.first(), Some(LookAround)), |el| {
                            el.child(div().flex_1()).child(
                                row()
                                    .id("cube-toggle")
                                    .text_size(px(12.))
                                    .child(icon(
                                        if self.show_cube {
                                            "checkmark.square.fill"
                                        } else {
                                            "square"
                                        },
                                        14.,
                                        if self.show_cube { ACCENT } else { MUTED },
                                    ))
                                    .child("Reference cube")
                                    .when(!disabled, |el| {
                                        el.cursor_pointer()
                                            .tooltip(|_, cx| {
                                                cx.new(|_| {
                                                    Tip("Show reference cube in Look Around  ·  C")
                                                })
                                                .into()
                                            })
                                            .on_click(
                                                cx.listener(|this, _, _, cx| this.toggle_cube(cx)),
                                            )
                                    }),
                            )
                        })
                        .when(
                            matches!(options.first(), Some(Seam(_))) && self.view.stitch == no_fill,
                            |el| {
                                let enabled = self.view.feather_edges;
                                el.child(div().flex_1()).child(
                                    row()
                                        .id("feather-edges")
                                        .text_size(px(12.))
                                        .child(icon(
                                            if enabled {
                                                "checkmark.square.fill"
                                            } else {
                                                "square"
                                            },
                                            14.,
                                            if enabled { ACCENT } else { MUTED },
                                        ))
                                        .child("Feather edges")
                                        .when(!disabled, |el| {
                                            el.cursor_pointer()
                                                .tooltip(|_, cx| {
                                                    cx.new(|_| Tip("Fade the edges into black"))
                                                        .into()
                                                })
                                                .on_click(cx.listener(|this, _, _, cx| {
                                                    this.view.feather_edges =
                                                        !this.view.feather_edges;
                                                    this.set_stitch(
                                                        if this.view.feather_edges {
                                                            Stitch::NoFillSoft
                                                        } else {
                                                            Stitch::NoFill
                                                        },
                                                        cx,
                                                    );
                                                }))
                                        }),
                                )
                            },
                        ),
                )
                .child(
                    segments()
                        .w_full()
                        .children(options.iter().copied().map(|choice| {
                            let (name, glyph, help) = choice.label();
                            let selected = match choice {
                                Seam(mode) => self.view.stitch == mode,
                                Raw => raw,
                                Stitched => !raw,
                                LookAround => !self.view.overview,
                                Panorama => self.view.overview,
                                Off => stabilization == Orientation::Stitched,
                                Horizon => stabilization == Orientation::Horizon,
                                Full => stabilization == Orientation::Full,
                            };
                            row()
                                .id(name)
                                .h(px(30.))
                                .flex_1()
                                .justify_center()
                                .rounded(px(5.))
                                .text_size(px(12.))
                                .text_color(rgb(if selected { FG } else { MUTED }))
                                .when(selected, |el| el.bg(rgb(0x2b4664)).shadow_sm())
                                .when(!glyph.is_empty(), |el| {
                                    el.child(icon(
                                        glyph,
                                        15.,
                                        if selected { ACCENT } else { MUTED },
                                    ))
                                })
                                .child(name)
                                .when(!disabled, |el| {
                                    el.cursor_pointer()
                                        .when(!selected, |el| el.hover(|s| s.bg(rgb(0x30353c))))
                                        .tooltip(move |_, cx| cx.new(|_| Tip(help)).into())
                                        .on_click(cx.listener(move |this, _, _, cx| {
                                            if !selected {
                                                match choice {
                                                    Seam(mode) => this.set_stitch(mode, cx),
                                                    Raw => this.orient(Orientation::Raw, cx),
                                                    Stitched => this
                                                        .orient(this.view.camera.stabilization, cx),
                                                    LookAround => this.mode(false, cx),
                                                    Panorama => this.mode(true, cx),
                                                    Off => this.orient(Orientation::Stitched, cx),
                                                    Horizon => {
                                                        this.orient(Orientation::Horizon, cx)
                                                    }
                                                    Full => this.orient(Orientation::Full, cx),
                                                }
                                                this.panel = Some(Panel::Orientation);
                                                cx.notify();
                                            }
                                        }))
                                })
                        })),
                )
        };
        menu.child(group("Source", &[Raw, Stitched], false, cx))
            .child(group(
                "Stitching",
                &[
                    Seam(Stitch::Feather),
                    Seam(Stitch::OpticalFlow),
                    Seam(Stitch::HardCut),
                    Seam(no_fill),
                ],
                raw,
                cx,
            ))
            .child(group("View", &[LookAround, Panorama], raw, cx))
            .child(group("Stabilization", &[Off, Horizon, Full], raw, cx))
    }

    fn dropdown(
        &self,
        panel: Panel,
        width: f32,
        toolbar_slider: bool,
        cx: &mut Context<Self>,
    ) -> Div {
        let expanded = self.panel == Some(panel);
        let (id, glyph, title, tip) = match panel {
            Panel::Orientation => {
                let (glyph, title) = match (self.view.camera.orientation(), self.view.overview) {
                    (Orientation::Raw, _) => ("rectangle.split.2x1", "Raw lenses"),
                    (Orientation::Stitched, false) => ("globe", "Look Around · Off"),
                    (Orientation::Stitched, true) => ("pano", "Panorama · Off"),
                    (Orientation::Horizon, false) => ("globe", "Look Around · Horizon"),
                    (Orientation::Horizon, true) => ("pano", "Panorama · Horizon"),
                    (Orientation::Full, false) => ("globe", "Look Around · Full Lock"),
                    (Orientation::Full, true) => ("pano", "Panorama · Full Lock"),
                };
                ("orientation", glyph, title, "Camera settings  ·  ⇧V")
            }
            Panel::Lens => {
                let name = if self.view.overview {
                    "Lens"
                } else {
                    WARPS[self.view.lens.warp.position() as usize].1
                };
                (
                    "projection",
                    "camera.aperture",
                    name,
                    "Lens projection  ·  L",
                )
            }
            _ => unreachable!(),
        };
        div()
            .relative()
            .flex_none()
            .child(
                row()
                    .id(id)
                    .cursor_pointer()
                    .w(px(width))
                    .h(px(30.))
                    .px(px(8.))
                    .gap(px(5.))
                    .rounded(px(7.))
                    .text_size(px(12.))
                    .bg(rgb(if expanded { 0x374452 } else { 0x292f37 }))
                    .hover(|s| s.bg(rgb(0x383f49)))
                    .child(icon(
                        glyph,
                        15.,
                        if panel == Panel::Orientation || expanded {
                            ACCENT
                        } else {
                            FG
                        },
                    ))
                    .when(width > 50., |el| el.child(title).child(div().flex_1()))
                    .child(icon(
                        if expanded {
                            "chevron.up"
                        } else {
                            "chevron.down"
                        },
                        10.,
                        MUTED,
                    ))
                    .tooltip(move |_, cx| cx.new(|_| Tip(tip)).into())
                    .on_click(cx.listener(move |this, _, _, cx| this.panel(cx, panel))),
            )
            .when(expanded, |el| {
                let (menu, menu_width) = if panel == Panel::Lens {
                    (self.lens_picker(!toolbar_slider, cx), 412.)
                } else {
                    (self.camera_menu(cx), CAMERA_MENU_WIDTH)
                };
                el.child(gpui::deferred(
                    gpui::anchored()
                        .offset(gpui::point(px((width - menu_width) / 2.), px(5.)))
                        .snap_to_window_with_margin(px(8.))
                        .child(menu),
                ))
            })
    }

    fn toolbar(&self, width: f32, scale: f32, cx: &mut Context<Self>) -> Div {
        let browser = self.browser.read(cx);
        let pos = browser.position();
        let prev = browser.neighbor(-1).is_some();
        let next = browser.neighbor(1).is_some();
        let active = self.path.is_some();
        // Reserve the projection controls in Raw mode, keeping the orientation
        // dropdown fixed when switching back and forth between camera views.
        let space = width - 82. + if self.has_lenses() { 0. } else { 120. };
        let slider = active && !self.flat && space >= 960.;
        let track = (270. + (space - 960.) * 0.4).clamp(270., 390.);
        let available = space - if slider { track } else { 0. };
        let wide = available >= 1190.;
        let mode = |title: &'static str, symbol: &'static str, overview: bool| {
            row()
                .id(title)
                .px(px(9.))
                .h(px(26.))
                .rounded(px(5.))
                .gap(px(6.))
                .cursor_pointer()
                .when(self.view.overview == overview, |s| {
                    s.bg(rgb(0x424953)).shadow_sm()
                })
                .when(self.view.overview != overview, |s| {
                    s.text_color(rgb(MUTED)).hover(|s| s.bg(rgb(0x30353c)))
                })
                .child(icon(
                    symbol,
                    15.,
                    if self.view.overview == overview {
                        FG
                    } else {
                        MUTED
                    },
                ))
                .when(wide, |el| el.child(title))
                .tooltip(move |_, cx| cx.new(|_| Tip(title)).into())
                .on_click(cx.listener(move |this, _, _, cx| this.mode(overview, cx)))
        };
        row()
            .h(px(BAR))
            .w_full()
            .px(px(12.))
            .bg(rgb(DARK))
            .border_b_1()
            .border_color(rgb(0x101216))
            .when(active, |el| {
                el.child(
                    tool("sidebar.left", "Thumbnails  ·  V", self.sidebar)
                        .on_click(cx.listener(|this, _, _, cx| this.toggle_filmstrip(cx))),
                )
            })
            .child(
                tool("folder", "Open  ·  ⌘O", false)
                    .on_click(cx.listener(|this, _, _, cx| this.pick(cx))),
            )
            .when_some(pos, |el, (current, total)| {
                el.when(available >= 710., |el| el.child(divider()))
                    .child(
                        tool("chevron.left", "Previous file  ·  [", false)
                            .opacity(if prev { 1. } else { 0.35 })
                            .on_click(cx.listener(|this, _, _, cx| this.browse(-1, cx))),
                    )
                    .when(available >= 990., |el| {
                        el.child(label(if current == 0 {
                            format!("{total} files")
                        } else {
                            format!("{current} of {total}")
                        }))
                    })
                    .child(
                        tool("chevron.right", "Next file  ·  ]", false)
                            .opacity(if next { 1. } else { 0.35 })
                            .on_click(cx.listener(|this, _, _, cx| this.browse(1, cx))),
                    )
            })
            .child(div().flex_1())
            .when(active && !self.flat && !self.has_lenses(), |el| {
                el.child(
                    segments()
                        .child(mode("Look around", "globe", false))
                        .child(mode("Panorama", "pano", true)),
                )
            })
            .when(self.has_lenses(), |el| {
                el.child(self.dropdown(Panel::Orientation, 192., slider, cx))
            })
            .when(active && !self.flat, |el| {
                el.child(
                    row()
                        .when(self.raw(), |el| el.invisible())
                        .child(self.dropdown(
                            Panel::Lens,
                            if available >= 925. { 122. } else { 47. },
                            slider,
                            cx,
                        ))
                        .when(slider, |el| el.child(self.projection_slider(track, cx))),
                )
            })
            .child(div().flex_1())
            .when(active, |el| {
                el.child(
                    tool("minus.magnifyingglass", "Zoom out  ·  −", false)
                        .on_click(cx.listener(|this, _, _, cx| this.zoom(1.15, cx))),
                )
                .child({
                    let detail = self.detail_zoom(scale);
                    let enlarged = detail.as_ref().is_some_and(|d| d.percent > 100);
                    let readout = match detail.as_ref() {
                        Some(d) if self.planar() => format!("{}%", d.percent),
                        Some(d) => {
                            format!("{:.0}° · {}%", self.view.lens.fov.to_degrees(), d.percent)
                        }
                        None => "—".to_owned(),
                    };
                    div()
                        .id("fov")
                        .cursor_pointer()
                        .flex_none()
                        .flex()
                        .items_center()
                        .justify_center()
                        .w(px(92.))
                        .h(px(30.))
                        .rounded(px(5.))
                        .hover(|s| s.bg(rgb(0x353b45)))
                        .text_color(rgb(if enlarged { 0xffbf75 } else { FG }))
                        .tooltip(move |_, cx| {
                            let tip = match detail.as_ref() {
                                None => "Reset view  ·  R".to_owned(),
                                Some(d) if d.limited => {
                                    format!("{}  ·  Click for closest fit", d.target)
                                }
                                Some(d) => format!("{}  ·  Click to match center detail", d.target),
                            };
                            cx.new(|_| Tip(tip)).into()
                        })
                        .text_size(px(12.))
                        .child(readout)
                        .on_click(cx.listener(|this, _, window, cx| {
                            this.match_detail(window.scale_factor(), cx);
                        }))
                })
                .child(
                    tool("plus.magnifyingglass", "Zoom in  ·  +", false)
                        .on_click(cx.listener(|this, _, _, cx| this.zoom(1. / 1.15, cx))),
                )
                .when(available >= 744., |el| {
                    el.child(
                        tool("scope", "Reset view  ·  R     Reset at 100%  ·  R R", false)
                            .on_click(cx.listener(|this, _, _, cx| this.reset(cx))),
                    )
                })
                .when(available >= 710., |el| el.child(divider()))
            })
            .when(active, |el| {
                el.child(
                    tool(
                        "slider.horizontal.3",
                        "Adjustments  ·  A",
                        self.adjust.visible || self.view.adjustments != Default::default(),
                    )
                    .on_click(cx.listener(|this, _, _, cx| this.toggle_adjustments(cx))),
                )
                .child(
                    tool("info.circle", "Metadata  ·  I", self.metadata.visible)
                        .on_click(cx.listener(|this, _, _, cx| this.toggle_metadata(cx))),
                )
            })
            .child(
                tool(
                    "arrow.up.left.and.arrow.down.right",
                    "Full screen  ·  F",
                    false,
                )
                .on_click(cx.listener(|_, _, win, _| win.toggle_fullscreen())),
            )
            .when(active && !self.flat, |el| {
                el.child(
                    row()
                        .id("export")
                        .ml(px(6.))
                        .h(px(28.))
                        .rounded(px(6.))
                        .px(px(10.))
                        .gap(px(6.))
                        .bg(rgb(0x2b415b))
                        .text_color(rgb(0xaad4ff))
                        .cursor_pointer()
                        .hover(|s| s.bg(rgb(0x375374)))
                        .child(icon("square.and.arrow.up", 16., 0xaad4ff))
                        .when(available >= 805., |el| el.child("Export"))
                        .on_click(cx.listener(|this, _, _, cx| this.panel(cx, Panel::Export))),
                )
            })
    }

    fn playback(&self, width: f32, cx: &mut Context<Self>) -> Div {
        let duration = self.duration.unwrap_or(0.);
        let current = self.jog.as_ref().map(|j| j.target).unwrap_or(self.seconds);
        let progress = if duration > 0. {
            (current / duration).clamp(0., 1.) as f32
        } else {
            0.
        };
        let left = 184.;
        let length = (width - left - 86.).max(50.);
        let start = cx.listener(move |this, &(x, origin, width): &(f32, f32, f32), _, cx| {
            if duration > 0. && width > 0. {
                this.scrubbing = Some((origin, width));
                this.scrub_to(x, false, cx);
                cx.stop_propagation();
            }
        });
        let input = gpui::canvas(
            |bounds, window, _| window.insert_hitbox(bounds, gpui::HitboxBehavior::Normal),
            move |bounds, hitbox, window, _| {
                window.on_mouse_event(move |e: &MouseDownEvent, phase, window, cx| {
                    if phase.bubble() && e.button == MouseButton::Left && hitbox.is_hovered(window)
                    {
                        start(
                            &(
                                e.position.x.into(),
                                bounds.origin.x.into(),
                                bounds.size.width.into(),
                            ),
                            window,
                            cx,
                        );
                    }
                });
            },
        );
        let (glyph, tip) = if self.jog.as_ref().map_or(self.playing, |j| j.resume) {
            ("pause.fill", "Pause  ·  Space")
        } else if self.ended {
            ("arrow.counterclockwise", "Replay  ·  Space")
        } else {
            ("play.fill", "Play  ·  Space")
        };
        row()
            .h(px(PLAYBAR))
            .w_full()
            .bg(rgb(DARK))
            .px(px(12.))
            .gap_0()
            .child(
                tool("gobackward.5", "Back 5 seconds  ·  ←", false).on_click(
                    cx.listener(|this, _, _, cx| this.load(this.seconds - 5., this.playing, cx)),
                ),
            )
            .child(
                tool(glyph, tip, false)
                    .w(px(40.))
                    .on_click(cx.listener(|this, _, _, cx| this.toggle(cx))),
            )
            .child(
                tool("goforward.5", "Forward 5 seconds  ·  →", false).on_click(
                    cx.listener(|this, _, _, cx| this.load(this.seconds + 5., this.playing, cx)),
                ),
            )
            .child(
                div()
                    .w(px(72.))
                    .text_center()
                    .font_family("Menlo")
                    .text_size(px(11.))
                    .child(clock(current)),
            )
            .child(
                row()
                    .id("timeline")
                    .w(px(length))
                    .h(px(32.))
                    .relative()
                    .cursor_pointer()
                    .child(
                        div()
                            .h(px(4.))
                            .w_full()
                            .rounded_full()
                            .bg(rgb(0x474d57))
                            .child(
                                div()
                                    .h_full()
                                    .w(px(progress * length))
                                    .rounded_full()
                                    .bg(rgb(ACCENT)),
                            ),
                    )
                    .child(
                        div()
                            .absolute()
                            .left(px(progress * length - 5.))
                            .size(px(10.))
                            .rounded_full()
                            .bg(rgb(0xf4f6fb)),
                    )
                    .child(input.absolute().size_full()),
            )
            .child(
                label(clock(duration))
                    .text_size(px(11.))
                    .font_family("Menlo")
                    .w(px(72.))
                    .text_center(),
            )
    }

    fn export_popover(&self, cx: &mut Context<Self>) -> Div {
        let file = self.path.as_ref().unwrap();
        let camera = file
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("insp") || e.eq_ignore_ascii_case("insv"));
        div()
            .occlude()
            .absolute()
            .top(px(BAR + 6.))
            .right(px(12.))
            .w(px(312.))
            .p_3()
            .bg(rgb(0x24282f))
            .border_1()
            .border_color(rgb(0x444953))
            .shadow_lg()
            .rounded_xl()
            .child(row().pl_2().child("Export").child(div().flex_1()).child(
                tool("xmark", "Close  ·  Esc", false).on_click(cx.listener(|this, _, _, cx| {
                    this.panel = None;
                    cx.notify();
                })),
            ))
            .when(self.image.is_none(), |el| {
                el.child(label("Waiting for an image…").p_2())
            })
            .when(self.image.is_some(), |el| {
                let detail = self.projected_lens().detail_size(
                    self.size,
                    self.source_width,
                    self.view.crop.span,
                );
                let views = [
                    (
                        "snapshot-source",
                        "camera",
                        "Save view at source detail…",
                        detail,
                    ),
                    (
                        "snapshot-window",
                        "macwindow",
                        "Save view at window size…",
                        self.size,
                    ),
                ];
                el.children(views.into_iter().map(|(id, glyph, title, (w, h))| {
                    option(id, glyph, title, format!("JPEG  ·  {w} × {h}")).on_click(cx.listener(
                        move |this, _, _, cx| this.export_media(Format::View((w, h)), cx),
                    ))
                }))
                .when(camera && !self.raw() && self.video, |el| {
                    el.child(
                        option(
                            "hevc",
                            "film",
                            "Export 360° HEVC…",
                            "MP4 · Hardware encoding + audio".into(),
                        )
                        .on_click(
                            cx.listener(|this, _, _, cx| this.export_media(Format::Hevc, cx)),
                        ),
                    )
                })
                .when(camera && !self.raw(), |el| {
                    el.child(
                        option(
                            "whole",
                            "globe",
                            if self.video {
                                "Export 360° H.264…"
                            } else {
                                "Export full panorama…"
                            },
                            if self.video {
                                "MP4 · Software encoding + audio".into()
                            } else {
                                "Full-size JPEG and motion data".into()
                            },
                        )
                        .on_click(
                            cx.listener(|this, _, _, cx| this.export_media(Format::Panorama, cx)),
                        ),
                    )
                })
            })
    }
}

impl Render for Viewer {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        self.advance_transition(window);
        self.preview_timeline(window, cx);
        let width = f32::from(window.viewport_size().width);
        let left = if self.show_browser(window) { 196. } else { 0. };
        let inspector = self.metadata.visible && !self.clean && self.path.is_some();
        let adjust = self.adjust.visible && !self.clean && self.path.is_some();
        let right = if inspector || adjust {
            metadata::WIDTH
        } else {
            0.
        };
        let w = (width - left - right).max(1.);
        let h = (f32::from(window.viewport_size().height)
            - if self.clean {
                0.
            } else {
                BAR + if self.video { PLAYBAR } else { 0. }
            })
        .max(1.);
        self.canvas = crate::navigation::Canvas {
            left,
            top: if self.clean { 0. } else { BAR },
            w,
            h,
        };
        if self.panel != Some(Panel::Lens) {
            self.preview_task = None;
            for image in self.previews.drain(..) {
                cx.drop_image(image, None);
            }
        }
        let scale = window.scale_factor().min(5120. / w).min(3200. / h);
        let even = |x: f32| (x.round() as u32).max(2) & !1;
        let size = if self.view.overview || self.raw() {
            let half = even((w / 2.).min(h) * scale);
            (half * 2, half)
        } else {
            (even(w * scale), even(h * scale))
        };
        if self.size != size {
            self.size = size;
            self.project();
        }
        if self.title_dirty {
            let name = self
                .path
                .as_ref()
                .and_then(|p| p.file_name())
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_else(|| "Insta360 Viewer".into());
            window.set_window_title(&name);
            self.title_dirty = false;
        }
        let canvas = div()
            .relative()
            .w(px(w))
            .h(px(h))
            .flex_none()
            .flex()
            .items_center()
            .justify_center()
            .overflow_hidden()
            .when(!self.planar() || self.view.crop.span < 1., |el| {
                el.cursor_move()
            })
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|this, e: &MouseDownEvent, _, cx| {
                    if this.panel.take().is_some() {
                        cx.notify();
                        return;
                    }
                    this.last_point = Some(e.position);
                    if e.click_count == 2 {
                        this.reset(cx);
                    }
                }),
            )
            .on_mouse_move(cx.listener(Self::drag))
            .on_scroll_wheel(cx.listener(|this, e: &ScrollWheelEvent, _, cx| this.scroll(e, cx)))
            .when_some(self.image.as_ref(), |el, image| match image {
                Picture::Gpu(frame) => el.child(surface(frame.0.clone()).size_full()),
                Picture::Bitmap(image) if self.flat => {
                    let rect = self.rect();
                    let crop = self.view.crop;
                    let (iw, ih) = (rect.w / crop.span, rect.h / crop.span);
                    el.child(
                        div()
                            .relative()
                            .overflow_hidden()
                            .w(px(rect.w))
                            .h(px(rect.h))
                            .child(
                                img(image.clone())
                                    .absolute()
                                    .w(px(iw))
                                    .h(px(ih))
                                    .left(px(-crop.left * iw))
                                    .top(px(-crop.top * ih)),
                            ),
                    )
                }
                Picture::Bitmap(image) => el.child(img(image.clone()).size_full()),
            })
            .when_some(
                self.basis
                    .filter(|_| self.show_cube && !self.planar() && !self.clean),
                |el, basis| el.child(self.cube_overlay(basis, window, cx)),
            )
            .when(self.path.is_none(), |el| {
                el.child(
                    div()
                        .flex()
                        .flex_col()
                        .items_center()
                        .gap_3()
                        .child(icon("pano", 48., ACCENT))
                        .child(div().text_xl().child("Open a photo or video"))
                        .child(label("Drop a file here or choose one from your Mac."))
                        .child(
                            row()
                                .id("pick")
                                .mt_2()
                                .rounded_md()
                                .px_4()
                                .py_2()
                                .bg(rgb(0x315d90))
                                .hover(|el| el.bg(rgb(0x4074ad)))
                                .cursor_pointer()
                                .child("Open File…")
                                .on_click(cx.listener(|this, _, _, cx| this.pick(cx))),
                        ),
                )
            })
            .when_some(self.message.as_ref(), |el, m| {
                el.child(
                    div()
                        .absolute()
                        .rounded_lg()
                        .max_w(px(w - 30.))
                        .bg(rgba(0x20242dee))
                        .px_4()
                        .py_2()
                        .child(m.clone()),
                )
            })
            .when(
                !self.clean && !self.video && self.image.is_some() && self.decoder.is_some(),
                |el| {
                    el.child(
                        div()
                            .absolute()
                            .bottom(px(12.))
                            .right(px(12.))
                            .bg(rgba(0x10141cdd))
                            .rounded_md()
                            .px_3()
                            .py_1()
                            .child("Loading original…"),
                    )
                },
            );
        let canvas = if let Some(path) = &self.scan_target {
            let browser = self.browser.read(cx);
            let preview = browser.preview();
            let (position, count) = browser.position().unwrap_or_default();
            let name = path.file_name().unwrap_or_default().to_string_lossy();
            div()
                .w(px(w))
                .h(px(h))
                .flex_none()
                .relative()
                .flex()
                .items_center()
                .justify_center()
                .when_some(preview, |el, image| {
                    el.child(img(image).size_full().object_fit(gpui::ObjectFit::Contain))
                })
                .when(!self.clean, |el| {
                    el.child(
                        div()
                            .absolute()
                            .bottom(px(14.))
                            .max_w(px((w - 24.).max(1.)))
                            .truncate()
                            .rounded_md()
                            .bg(rgba(0x10141cde))
                            .px_3()
                            .py_2()
                            .child(format!("{position} / {count}   ·   {name}")),
                    )
                })
        } else {
            canvas
        };
        div()
            .relative()
            .size_full()
            .flex()
            .flex_col()
            .bg(rgb(0x0e1014))
            .font_family(".SystemUIFont")
            .text_size(px(13.))
            .text_color(rgb(FG))
            .track_focus(&self.focus)
            .child(self.slider_tracking(cx))
            .on_action(cx.listener(|this, _: &Open, _, cx| this.pick(cx)))
            .on_action(cx.listener(|this, _: &Export, _, cx| this.panel(cx, Panel::Export)))
            .on_action(cx.listener(|this, _: &Adjust, _, cx| this.toggle_adjustments(cx)))
            .on_action(cx.listener(|this, _: &Inspector, _, cx| this.toggle_metadata(cx)))
            .on_action(cx.listener(|this, _: &ToggleBrowser, _, cx| this.toggle_filmstrip(cx)))
            .on_action(cx.listener(|this, _: &ResetView, _, cx| this.reset(cx)))
            .on_action(cx.listener(|this, _: &ZoomIn, _, cx| this.zoom(1. / 1.16, cx)))
            .on_action(cx.listener(|this, _: &ZoomOut, _, cx| this.zoom(1.16, cx)))
            .on_action(cx.listener(|this, _: &ToggleProjectionSnap, _, cx| {
                this.snap_projection = !this.snap_projection;
                sync_snap_menu(this.snap_projection);
                cx.notify();
            }))
            .on_action(cx.listener(|this, _: &ToggleCube, _, cx| {
                this.toggle_cube(cx);
            }))
            .on_action(
                cx.listener(|this, _: &ToggleMode, _, cx| this.mode(!this.view.overview, cx)),
            )
            .on_action(cx.listener(|this, _: &RawFootage, _, cx| this.orient(Orientation::Raw, cx)))
            .on_action(
                cx.listener(|this, _: &Stitched, _, cx| this.orient(Orientation::Stitched, cx)),
            )
            .on_action(
                cx.listener(|this, _: &HorizonLocked, _, cx| this.orient(Orientation::Horizon, cx)),
            )
            .on_action(cx.listener(|this, _: &FullLock, _, cx| this.orient(Orientation::Full, cx)))
            .on_action(cx.listener(|this, _: &LensOptions, _, cx| this.panel(cx, Panel::Lens)))
            .on_action(cx.listener(|this, _: &Previous, _, cx| this.browse(-1, cx)))
            .on_action(cx.listener(|this, _: &Next, _, cx| this.browse(1, cx)))
            .on_action(cx.listener(|_, _: &FullScreen, window, _| window.toggle_fullscreen()))
            .on_action(cx.listener(|_, _: &Close, window, _| window.remove_window()))
            .on_key_down(cx.listener(Self::key))
            .on_key_up(cx.listener(|this, event: &gpui::KeyUpEvent, _, cx| {
                if this
                    .held_key
                    .as_ref()
                    .is_some_and(|(key, _)| *key == event.keystroke.key)
                {
                    this.end_browse(cx);
                }
            }))
            .on_drop(cx.listener(|this, files: &ExternalPaths, _, cx| {
                if let Some(path) = files.paths().first() {
                    this.open(path.clone(), cx);
                }
            }))
            .when(!self.clean, |el| {
                el.child(self.toolbar(width, window.scale_factor(), cx))
            })
            .child(
                row()
                    .gap_0()
                    .w_full()
                    .h(px(h))
                    .when(self.show_browser(window), |el| {
                        el.child(self.browser.clone())
                    })
                    .child(canvas)
                    .when(adjust, |el| el.child(self.adjustment_sidebar(cx)))
                    .when(inspector, |el| el.child(self.metadata_sidebar(cx))),
            )
            .when(self.video && !self.clean, |el| {
                el.child(self.playback(width, cx))
            })
            .when(self.panel == Some(Panel::Export), |el| {
                el.child(self.export_popover(cx))
            })
            .when(!self.clean && !matches!(self.export, Status::Idle), |el| {
                let message = match &self.export {
                    Status::Busy(m) | Status::Error(m) => m.clone(),
                    Status::Saved(_) => "Saved".into(),
                    Status::Idle => String::new(),
                };
                el.child(
                    row()
                        .absolute()
                        .occlude()
                        .left(px(16.))
                        .bottom(px(if self.video { 64. } else { 16. }))
                        .max_w(px(width - 32.))
                        .p_2()
                        .rounded_lg()
                        .shadow_md()
                        .bg(rgb(0x282d36))
                        .child(div().px_2().child(message))
                        .when(matches!(self.export, Status::Saved(_)), |el| {
                            el.child(
                                row()
                                    .id("show")
                                    .px_2()
                                    .text_color(rgb(ACCENT))
                                    .cursor_pointer()
                                    .child("Show in Finder")
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        if let Status::Saved(path) = &this.export {
                                            cx.reveal_path(path);
                                        }
                                    })),
                            )
                        })
                        .when(!matches!(self.export, Status::Busy(_)), |el| {
                            el.child(tool("xmark", "Dismiss", false).on_click(cx.listener(
                                |this, _, _, cx| {
                                    this.export = Status::Idle;
                                    cx.notify();
                                },
                            )))
                        }),
                )
            })
    }
}

gpui::actions!(
    viewer,
    [
        Open,
        Export,
        Inspector,
        Adjust,
        ToggleBrowser,
        ResetView,
        ZoomIn,
        ZoomOut,
        ToggleMode,
        ToggleCube,
        ToggleProjectionSnap,
        RawFootage,
        Stitched,
        HorizonLocked,
        FullLock,
        LensOptions,
        FullScreen,
        Next,
        Previous,
        Close,
        Quit
    ]
);

pub const SNAP_DEFAULT: bool = true;
const SNAP_TITLE: &std::ffi::CStr = c"Snap to Projection Presets";

// GPUI 0.2 exposes menu actions but has no checked item state.
fn sync_snap_menu(enabled: bool) {
    unsafe extern "C" {
        fn iv_check_menu_item(title: *const std::ffi::c_char, enabled: i32);
    }
    // SAFETY: Menu setup and action dispatch run on the main thread. The title is static.
    unsafe { iv_check_menu_item(SNAP_TITLE.as_ptr(), enabled.into()) }
}

pub fn menus(cx: &mut gpui::App) {
    use gpui::{KeyBinding, Menu, MenuItem};
    cx.on_action(|_: &Quit, cx| cx.quit());
    cx.bind_keys([
        KeyBinding::new("cmd-o", Open, None),
        KeyBinding::new("cmd-e", Export, None),
        KeyBinding::new("cmd-shift-a", Adjust, None),
        KeyBinding::new("cmd-i", Inspector, None),
        KeyBinding::new("cmd-b", ToggleBrowser, None),
        KeyBinding::new("cmd-0", ResetView, None),
        KeyBinding::new("cmd-=", ZoomIn, None),
        KeyBinding::new("cmd--", ZoomOut, None),
        KeyBinding::new("cmd-1", RawFootage, None),
        KeyBinding::new("cmd-4", Stitched, None),
        KeyBinding::new("cmd-2", HorizonLocked, None),
        KeyBinding::new("cmd-3", FullLock, None),
        KeyBinding::new("cmd-l", LensOptions, None),
        KeyBinding::new("cmd-p", ToggleMode, None),
        KeyBinding::new("cmd-shift-c", ToggleCube, None),
        KeyBinding::new("cmd-ctrl-f", FullScreen, None),
        KeyBinding::new("cmd-]", Next, None),
        KeyBinding::new("cmd-[", Previous, None),
        KeyBinding::new("cmd-w", Close, None),
        KeyBinding::new("cmd-q", Quit, None),
    ]);
    cx.set_menus(vec![
        Menu {
            name: "Insta360 Viewer".into(),
            items: vec![MenuItem::action("Quit Insta360 Viewer", Quit)],
        },
        Menu {
            name: "File".into(),
            items: vec![
                MenuItem::action("Open…", Open),
                MenuItem::action("Export…", Export),
                MenuItem::separator(),
                MenuItem::action("Close", Close),
            ],
        },
        Menu {
            name: "View".into(),
            items: vec![
                MenuItem::action("Toggle Thumbnails", ToggleBrowser),
                MenuItem::action("Toggle Adjustments", Adjust),
                MenuItem::action("Toggle Metadata", Inspector),
                MenuItem::action("Previous File", Previous),
                MenuItem::action("Next File", Next),
                MenuItem::separator(),
                MenuItem::action("Raw Footage", RawFootage),
                MenuItem::action("Stitched Without Stabilization", Stitched),
                MenuItem::action("Horizon Locked", HorizonLocked),
                MenuItem::action("Full Orientation Locked", FullLock),
                MenuItem::separator(),
                MenuItem::action("Lens Projection…", LensOptions),
                MenuItem::action(SNAP_TITLE.to_str().unwrap(), ToggleProjectionSnap),
                MenuItem::action("Toggle Panorama", ToggleMode),
                MenuItem::action("Toggle Reference Cube", ToggleCube),
                MenuItem::action("Zoom In", ZoomIn),
                MenuItem::action("Zoom Out", ZoomOut),
                MenuItem::action("Reset View", ResetView),
                MenuItem::separator(),
                MenuItem::action("Toggle Full Screen", FullScreen),
            ],
        },
    ]);
    sync_snap_menu(SNAP_DEFAULT);
    unsafe extern "C" {
        fn iv_install_settings();
    }
    // SAFETY: GPUI has installed the main menu on the AppKit thread.
    unsafe { iv_install_settings() };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dashed_span_previews_between_stops_with_or_without_snap() {
        // Planet at 290, Ball at 340. Keep regular blending to the left.
        for snap in [false, true] {
            let track = (90., 250.);
            assert_eq!(projection_position(265., track, snap), 3.5);
            assert!(projection_position(314.9, track, snap) > 4.49);
            assert_eq!(projection_position(315., track, snap), 4.5);
            assert_eq!(projection_position(322., track, snap), 4.64);
        }
    }

    #[test]
    fn slider_respects_optical_order_and_magnetizes_only_near_stops() {
        let track = (90., 250.);
        for (index, (warp, _, _)) in WARPS.iter().enumerate() {
            let position = index as f32;
            assert_eq!(warp.position(), position);
            let x = 90. + position * 50.;
            assert_eq!(projection_position(x - 5., track, true), position);
            assert_eq!(projection_position(x + 5., track, true), position);
        }
        assert_eq!(projection_position(115., track, true), 0.5);
        assert_eq!(projection_position(145., track, false), 1.1);
        assert_eq!(projection_position(0., track, false), 0.);
        assert_eq!(projection_position(450., track, false), 5.);
    }
}
