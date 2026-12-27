//! GPUI scene viewport and a standalone window that hosts one instance.
use crate::{Renderer, Scene};
use gpui::{
    App, Bounds, DevicePixels, Entity, MouseButton, MouseDownEvent, MouseMoveEvent, Pixels, Point,
    ScrollWheelEvent, SurfaceSource, TitlebarOptions, Window, WindowBounds, WindowOptions, canvas,
    div, prelude::*, px, rgb, size,
};
use gpui_ce_wgpu::{WgpuContextHandle, WgpuRenderTarget};

/// Turntable angles in radians and distance relative to the fitted view.
#[derive(Clone, Copy, PartialEq)]
pub struct Camera {
    pub yaw: f32,
    pub pitch: f32,
    pub zoom: f32,
}

impl Default for Camera {
    fn default() -> Self {
        Self {
            yaw: 0.4,
            pitch: 0.45,
            zoom: 1.0,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum CameraLayout {
    Track,
    Photos,
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct Selection {
    layout: CameraLayout,
    index: Option<usize>,
    follow: bool,
    visible: bool,
}

struct Gpu {
    context: WgpuContextHandle,
    renderer: Renderer,
    target: WgpuRenderTarget,
    last_draw: Option<(Camera, Selection)>,
}

fn device(window: &Window) -> Result<WgpuContextHandle, String> {
    let context = WgpuContextHandle::from_window(window)
        .filter(|c| !c.device_lost())
        .ok_or("GPUI has no active wgpu device")?;
    let expected = if cfg!(target_os = "macos") {
        wgpu::Backend::Metal
    } else {
        wgpu::Backend::Vulkan
    };
    let adapter = context.adapter_info();
    if adapter.backend != expected {
        return Err(format!(
            "Expected {expected:?}, got {:?} on {}",
            adapter.backend, adapter.name
        ));
    }
    Ok(context)
}

/// Create with `cx.new(|_| Viewport::new(scene))` and place the entity in any
/// sized container. Every viewport has its own camera, texture and controls.
pub struct Viewport {
    scene: Scene,
    gpu: Option<Gpu>,
    camera: Camera,
    // Orbit scales distance, while camera view scales field of view.
    inactive_zoom: f32,
    selection: Selection,
    drag: Option<Point<Pixels>>,
    error: Option<String>,
}

impl Viewport {
    pub fn new(scene: Scene) -> Self {
        let index = (scene.camera_count() > 0).then_some(0);
        Self {
            scene,
            gpu: None,
            camera: Camera::default(),
            inactive_zoom: 1.,
            selection: Selection {
                layout: CameraLayout::Track,
                index,
                follow: false,
                visible: true,
            },
            drag: None,
            error: None,
        }
    }

    /// Independent photos have no line connecting their camera positions.
    pub fn with_layout(mut self, layout: CameraLayout) -> Self {
        self.selection.layout = layout;
        self
    }

    pub fn scene(&self) -> &Scene {
        &self.scene
    }

    pub fn selected_camera(&self) -> Option<usize> {
        self.selection.index
    }

    pub fn camera_offset(&self, delta: isize) -> Option<usize> {
        self.selected_camera()?
            .checked_add_signed(delta)
            .filter(|&i| i < self.scene.camera_count())
    }

    /// Select a zero-based camera. Follow places the eye at that position
    /// without changing the view direction as the selection moves.
    pub fn select_camera(&mut self, index: Option<usize>, follow: bool, cx: &mut Context<Self>) {
        self.selection.index = index.filter(|&i| i < self.scene.camera_count());
        let follow = follow && self.selection.index.is_some();
        if follow != self.selection.follow {
            std::mem::swap(&mut self.camera.zoom, &mut self.inactive_zoom);
            self.selection.follow = follow;
        }
        cx.notify();
    }

    pub fn following(&self) -> bool {
        self.selection.follow
    }

    pub fn camera(&self) -> Camera {
        self.camera
    }

    pub fn set_camera(&mut self, camera: Camera, cx: &mut Context<Self>) {
        self.camera = camera;
        cx.notify();
    }

    pub fn has_track(&self) -> bool {
        self.selection.layout == CameraLayout::Track && self.scene.camera_count() > 0
    }

    pub fn markers_visible(&self) -> bool {
        self.selection.visible && self.scene.camera_count() > 0
    }

    pub fn set_markers_visible(&mut self, visible: bool, cx: &mut Context<Self>) {
        self.selection.visible = visible;
        cx.notify();
    }

    fn paint(&mut self, context: WgpuContextHandle, bounds: Bounds<Pixels>, window: &mut Window) {
        let width = f32::from(bounds.size.width);
        let height = f32::from(bounds.size.height);
        if width <= 0. || height <= 0. {
            return;
        }
        let limit = context.limits().max_texture_dimension_2d as f32;
        let scale = window.scale_factor().min(limit / width.max(height));
        let physical = |length: f32| DevicePixels((length * scale).round().max(1.) as i32);
        let extent = size(physical(width), physical(height));
        if self.gpu.as_ref().is_some_and(|gpu| {
            !context.is_same_device(&gpu.context) || context.texture_format() != gpu.target.format()
        }) {
            self.gpu = None;
        }
        let gpu = self.gpu.get_or_insert_with(|| {
            let adapter = context.adapter_info();
            eprintln!(
                "SphereDim viewport: {:?} · {}",
                adapter.backend, adapter.name
            );
            Gpu {
                renderer: Renderer::new(context.device(), context.texture_format(), &self.scene),
                target: WgpuRenderTarget::new(&context, extent),
                context,
                last_draw: None,
            }
        });
        // GPUI may repaint a panel without changing the scene. Reuse its texture.
        let state = (self.camera, self.selection);
        if gpu.target.size() != extent || gpu.last_draw != Some(state) {
            let context = &gpu.context;
            gpu.target.resize(context, extent);
            let mut encoder =
                context
                    .device()
                    .create_command_encoder(&wgpu::CommandEncoderDescriptor {
                        label: Some("SphereDim viewport"),
                    });
            gpu.renderer.select_camera(
                self.selection.index,
                self.selection.layout == CameraLayout::Track,
                self.selection.follow,
            );
            gpu.renderer.draw(
                context.queue(),
                &mut encoder,
                gpu.target.view(),
                extent.width.0 as u32,
                extent.height.0 as u32,
                self.camera.yaw,
                self.camera.pitch,
                self.camera.zoom,
                self.selection.visible,
            );
            context.queue().submit([encoder.finish()]);
            gpu.last_draw = Some(state);
        }
        window.paint_surface(
            bounds,
            SurfaceSource::Texture {
                texture: gpu.target.texture(),
                size: extent,
            },
        );
    }

    fn orbit(&mut self, event: &MouseMoveEvent, _: &mut Window, cx: &mut Context<Self>) {
        let Some(previous) = self.drag else { return };
        if !event.dragging() {
            self.drag = None;
            return;
        }
        self.drag = Some(event.position);
        let direction = if self.selection.follow { -1.0 } else { 1.0 };
        self.camera.yaw -= f32::from(event.position.x - previous.x) * 0.006 * direction;
        self.camera.pitch = (self.camera.pitch
            + f32::from(event.position.y - previous.y) * 0.006 * direction)
            .clamp(-1.5, 1.5);
        cx.notify();
    }

    fn zoom(&mut self, event: &ScrollWheelEvent, _: &mut Window, cx: &mut Context<Self>) {
        let delta = f32::from(event.delta.pixel_delta(px(18.)).y);
        let (minimum, maximum) = if self.following() {
            (20. / 55., 110. / 55.)
        } else {
            (0.1, 100.)
        };
        self.camera.zoom = (self.camera.zoom * (-delta * 0.003).exp()).clamp(minimum, maximum);
        cx.stop_propagation();
        cx.notify();
    }
}

impl Render for Viewport {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let context = match device(window) {
            Ok(context) => context,
            Err(message) => {
                self.gpu = None;
                if self.error.as_ref() != Some(&message) {
                    eprintln!("SphereDim viewport: {message}");
                    self.error = Some(message.clone());
                }
                return div().size_full().p_3().child(message);
            }
        };
        self.error = None;
        let view = cx.entity();
        div()
            .size_full()
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|this, event: &MouseDownEvent, _, _| {
                    this.drag = Some(event.position);
                }),
            )
            .on_mouse_move(cx.listener(Self::orbit))
            .on_mouse_up(
                MouseButton::Left,
                cx.listener(|this, _, _, _| this.drag = None),
            )
            .on_mouse_up_out(
                MouseButton::Left,
                cx.listener(|this, _, _, _| this.drag = None),
            )
            .on_scroll_wheel(cx.listener(Self::zoom))
            .child(
                canvas(
                    |_, _, _| (),
                    move |bounds, (), window, cx| {
                        view.update(cx, |this, _| this.paint(context, bounds, window));
                    },
                )
                .size_full(),
            )
    }
}

struct Desktop {
    title: String,
    viewport: Entity<Viewport>,
}

fn button(id: &'static str) -> gpui::Stateful<gpui::Div> {
    div()
        .id(id)
        .flex_none()
        .px_2()
        .py_1()
        .rounded_sm()
        .cursor_pointer()
        .bg(rgb(0x253141))
        .hover(|s| s.bg(rgb(0x354860)))
}

impl Desktop {
    fn camera_controls(&self, index: usize, cx: &Context<Self>) -> gpui::Div {
        let view = self.viewport.read(cx);
        let count = view.scene().camera_count();
        let follow = view.following();
        let (label, overlay, enter) = if view.has_track() {
            ("Sample", "track", "Follow track")
        } else {
            ("Photo", "markers", "View from photo")
        };
        let step = |id, label, next: Option<usize>| {
            button(id)
                .child(label)
                .when(next.is_none(), |b| b.opacity(0.4).cursor_default())
                .when_some(next, |b, next| {
                    b.on_click(cx.listener(move |this, _, _, cx| {
                        this.viewport
                            .update(cx, |view, cx| view.select_camera(Some(next), follow, cx));
                        cx.notify();
                    }))
                })
        };
        div()
            .flex()
            .items_center()
            .gap_1()
            .min_w_0()
            .when_some(view.scene().camera_name(index), |bar, name| {
                bar.child(
                    div()
                        .truncate()
                        .min_w_0()
                        .max_w(px(200.))
                        .mr_2()
                        .child(name.to_owned()),
                )
            })
            .child(step("prev", "Prev", view.camera_offset(-1)))
            .child(
                div()
                    .flex_none()
                    .px_1()
                    .text_xs()
                    .child(format!("{label} {} / {count}", index + 1)),
            )
            .child(step("next", "Next", view.camera_offset(1)))
            .child(
                button("follow")
                    .child(if follow { "Free orbit" } else { enter })
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.viewport
                            .update(cx, |view, cx| view.select_camera(Some(index), !follow, cx));
                        cx.notify();
                    })),
            )
            .child(
                button("track")
                    .child(format!(
                        "{} {overlay}",
                        if view.markers_visible() {
                            "Hide"
                        } else {
                            "Show"
                        }
                    ))
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.viewport.update(cx, |view, cx| {
                            view.set_markers_visible(!view.markers_visible(), cx)
                        });
                        cx.notify();
                    })),
            )
    }
}

impl Render for Desktop {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let viewport = self.viewport.read(cx);
        let header =
            div()
                .flex()
                .flex_none()
                .items_center()
                .gap_2()
                .px_3()
                .h(px(38.))
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .truncate()
                        .child(self.title.clone()),
                )
                .when_some(device(window).ok(), |bar, gpu| {
                    let adapter = gpu.adapter_info();
                    bar.child(
                        div()
                            .text_xs()
                            .text_color(rgb(0x9faec1))
                            .truncate()
                            .child(format!("{:?} · {}", adapter.backend, adapter.name)),
                    )
                })
                .when_some(viewport.selected_camera(), |bar, index| {
                    bar.child(self.camera_controls(index, cx))
                })
                .child(button("reset").child("Reset view").on_click(cx.listener(
                    |this, _, _, cx| {
                        this.viewport.update(cx, |view, cx| {
                            view.select_camera(view.selected_camera(), false, cx);
                            view.set_camera(Camera::default(), cx);
                            view.inactive_zoom = 1.;
                        });
                        cx.notify();
                    },
                )));
        div()
            .flex()
            .flex_col()
            .size_full()
            .bg(rgb(0x111820))
            .text_color(rgb(0xe7ecf4))
            .text_sm()
            .child(header)
            .child(
                div()
                    .flex_1()
                    .min_h_0()
                    .w_full()
                    .child(self.viewport.clone()),
            )
    }
}

/// Standalone preset. Embedders can use [Viewport] directly.
pub fn run(scene: Scene, title: String, layout: CameraLayout) {
    gpui_platform::application().run(move |cx: &mut App| {
        cx.on_window_closed(|cx, _| {
            if cx.windows().is_empty() {
                cx.quit();
            }
        })
        .detach();
        let bounds = Bounds::centered(None, size(px(1100.), px(740.)), cx);
        cx.open_window(
            WindowOptions::new()
                .titlebar(Some(TitlebarOptions {
                    title: Some("SphereDim".into()),
                    ..Default::default()
                }))
                .window_bounds(Some(WindowBounds::Windowed(bounds))),
            move |_, cx| {
                cx.new(|cx| Desktop {
                    title,
                    viewport: cx.new(|_| Viewport::new(scene).with_layout(layout)),
                })
            },
        )
        .expect("open SphereDim desktop viewer");
        cx.activate(true);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stepping_stops_at_each_end_and_leaves_photos_disconnected() {
        let ply = b"ply\nformat ascii 1.0\nelement vertex 0\nproperty float x\nproperty float y\nproperty float z\nend_header\n";
        let poses =
            br#"{"positions":[[0,0,0],[1,0,0]],"cameraPoses":[{"name":"first"},{"name":"last"}]}"#;
        let scene = Scene::parse(ply, poses).unwrap();
        let mut view = Viewport::new(scene);
        assert!(view.has_track());
        assert_eq!(view.camera_offset(-1), None);
        assert_eq!(view.camera_offset(1), Some(1));
        view.selection.index = view.camera_offset(1);
        let view = view.with_layout(CameraLayout::Photos);
        assert!(!view.has_track());
        assert!(view.markers_visible());
        assert_eq!(
            view.scene().camera_name(view.selected_camera().unwrap()),
            Some("last")
        );
        assert_eq!(view.camera_offset(-1), Some(0));
        assert_eq!(view.camera_offset(1), None);

        let empty = Viewport::new(Scene::parse(ply, br#"{"positions":[]}"#).unwrap());
        assert_eq!(empty.selected_camera(), None);
        assert_eq!(empty.camera_offset(1), None);
    }
}
