// Link the X5 C entry points referenced by the Swift renderer.
use insta360_quicklook as _;
mod browser;
use insta360_core::color;
mod cube;
mod export;
mod icons;
mod lens;
mod media;
mod navigation;
mod pinch;
mod renderer;
mod ui;

use browser::{Browser, Selected};
use gpui::{
    App, Application, Bounds, Context, Entity, FocusHandle, KeyDownEvent, MouseButton,
    MouseMoveEvent, PathPromptOptions, Pixels, Point, RenderImage, Task, Window, WindowBounds,
    WindowOptions, prelude::*, px, size,
};
use image::Frame;
use insta360_core::{
    motion::{Offset, Orientation, Stabilization},
    stitch::Stitch,
};
use lens::{Lens, Warp};
use media::{Decoder, Event};
use renderer::{Input, Request, Scene};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, mpsc},
};

enum Picture {
    Gpu(renderer::Surface),
    Bitmap(Arc<RenderImage>),
}

// Raw bypasses the view settings. Remember them when inspecting the lens pair.
#[derive(Default, Clone, Copy, Debug, PartialEq)]
struct CameraView {
    raw: bool,
    stabilization: Orientation,
}

impl CameraView {
    fn orientation(self) -> Orientation {
        if self.raw {
            Orientation::Raw
        } else {
            self.stabilization
        }
    }

    fn select(&mut self, mode: Orientation) {
        self.raw = mode == Orientation::Raw;
        if !self.raw {
            self.stabilization = mode;
        }
    }
}

// Only small, user-controlled values live past navigation. Decoder buffers,
// gestures, and playback state belong to the active item alone.
#[derive(Clone, Copy, Debug, PartialEq)]
struct FileView {
    adjustments: color::Adjustments,
    camera: CameraView,
    offset: Offset,
    lens: Lens,
    crop: navigation::Crop,
    stitch: Stitch,
    feather_edges: bool,
    overview: bool,
}

impl Default for FileView {
    fn default() -> Self {
        Self {
            adjustments: Default::default(),
            camera: CameraView::default(),
            offset: Offset::default(),
            lens: Lens::default(),
            crop: navigation::Crop::default(),
            stitch: Stitch::default(),
            feather_edges: true,
            overview: false,
        }
    }
}

impl FileView {
    fn switch(
        &mut self,
        saved: &mut HashMap<PathBuf, Self>,
        previous: Option<PathBuf>,
        next: &std::path::Path,
    ) {
        if let Some(previous) = previous {
            // A transient point between Planet and Ball cannot be a resting view.
            self.lens = self.lens.settled();
            saved.insert(previous, *self);
        }
        *self = saved.remove(next).unwrap_or_default();
    }
}

struct Transition {
    from: Lens,
    to: Lens,
    started: std::time::Instant,
    duration: f32,
}

struct Viewer {
    focus: FocusHandle,
    _pinch: Option<pinch::Monitor>,
    canvas: navigation::Canvas,
    flat_aspect: f32,
    previews: Vec<Arc<RenderImage>>,
    preview_task: Option<Task<()>>,
    path: Option<PathBuf>,
    title_dirty: bool,
    epoch: u64,
    video: bool,
    flat: bool,
    playing: bool,
    ended: bool,
    seconds: f64,
    duration: Option<f64>,
    message: Option<String>,
    decoder: Option<Decoder>,
    receive: Option<Task<()>>,
    input: Option<Input>,
    image: Option<Picture>,
    view: FileView,
    saved_views: HashMap<PathBuf, FileView>,
    editing_offset: bool,
    trim_drag: Option<ui::trim::Drag>,
    show_cube: bool,
    cube_drag: Option<cube::Drag>,
    basis: Option<cube::Basis>,
    last_point: Option<Point<Pixels>>,
    size: (u32, u32),
    source_width: u32,
    requests: mpsc::Sender<Request>,
    browser: Entity<Browser>,
    sidebar: bool,
    metadata: ui::metadata::Inspector,
    adjust: ui::adjust::Panel,
    flat_source: Option<image::RgbaImage>,
    clean: bool,
    scrubbing: Option<f64>,
    snap_projection: bool,
    projection_drag: Option<ui::ProjectionDrag>,
    transition: Option<Transition>,
    panel: Option<ui::Panel>,
    export: export::Status,
    quality: String,
}

impl Viewer {
    fn new(path: Option<PathBuf>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let focus = cx.focus_handle();
        focus.focus(window);
        cx.observe_window_activation(window, |this, window, cx| {
            if !window.is_window_active() {
                this.cube_drag = None;
                this.trim_drag = None;
                this.adjust.drag = None;
                this.last_point = None;
                if this.projection_drag.take().is_some() {
                    this.view.lens = this.view.lens.settled();
                    this.project();
                    cx.notify();
                }
            }
        })
        .detach();
        let browser = cx.new(Browser::new);
        cx.subscribe(&browser, |this, _, event: &Selected, cx| {
            this.open(event.0.clone(), cx)
        })
        .detach();
        cx.observe(&browser, |_, _, cx| cx.notify()).detach();
        let (requests, frames) = renderer::start();
        cx.spawn(async move |view, cx| {
            while let Ok(output) = frames.recv().await {
                if view
                    .update(cx, |this, cx| {
                        if output.epoch != this.epoch {
                            return;
                        }
                        let image = match output.frame {
                            renderer::Frame::End => {
                                this.ended = true;
                                this.playing = false;
                                cx.notify();
                                return;
                            }
                            renderer::Frame::Fallback => {
                                this.input = None;
                                this.load(this.seconds, this.playing, cx);
                                return;
                            }
                            renderer::Frame::Gpu(surface) => Picture::Gpu(surface),
                            renderer::Frame::Cpu(frame) => {
                                Picture::Bitmap(Arc::new(RenderImage::new([Frame::new(frame)])))
                            }
                        };
                        if matches!(this.input, Some(Input::Photo(_))) {
                            this.message = None;
                            this.quality = "Original lenses · Metal".into();
                        }
                        if output.duration > 0. {
                            this.duration = Some(output.duration);
                            this.seconds = output.pts;
                            this.message = None;
                            this.quality = "Dual lens · Metal".into();
                        }
                        this.source_width = output.source_width;
                        this.basis = output.basis;
                        this.set_image(Some(image), cx);
                        cx.notify();
                    })
                    .is_err()
                {
                    break;
                }
            }
        })
        .detach();
        let monitor = pinch::listen(window).map(|(monitor, rx)| {
            cx.spawn(async move |view, cx| {
                while let Ok(event) = rx.recv().await {
                    if view
                        .update(cx, |this, cx| {
                            if this.panel.is_none() {
                                this.zoom_at(event.factor, event.x, event.y, cx);
                            }
                        })
                        .is_err()
                    {
                        break;
                    }
                }
            })
            .detach();
            monitor
        });
        let mut this = Self {
            _pinch: monitor,
            canvas: Default::default(),
            flat_aspect: 1.,
            previews: Vec::new(),
            preview_task: None,
            focus,
            path: None,
            title_dirty: true,
            epoch: 0,
            video: false,
            flat: false,
            playing: false,
            ended: false,
            seconds: 0.,
            duration: None,
            message: None,
            decoder: None,
            receive: None,
            input: None,
            image: None,
            view: FileView::default(),
            saved_views: HashMap::new(),
            editing_offset: false,
            trim_drag: None,
            show_cube: true,
            cube_drag: None,
            basis: None,
            last_point: None,
            size: (1600, 900),
            source_width: 0,
            requests,
            browser,
            sidebar: false,
            metadata: Default::default(),
            adjust: Default::default(),
            flat_source: None,
            clean: false,
            scrubbing: None,
            snap_projection: ui::SNAP_DEFAULT,
            projection_drag: None,
            transition: None,
            panel: None,
            export: export::Status::Idle,
            quality: String::new(),
        };
        if let Some(path) = path {
            this.open(path, cx);
        }
        this
    }

    fn set_image(&mut self, image: Option<Picture>, cx: &mut Context<Self>) {
        if let Some(Picture::Bitmap(old)) = std::mem::replace(&mut self.image, image) {
            cx.drop_image(old, None);
        }
    }

    fn pick(&mut self, cx: &mut Context<Self>) {
        let paths = cx.prompt_for_paths(PathPromptOptions {
            files: true,
            directories: false,
            multiple: false,
            prompt: Some("Open panorama".into()),
        });
        cx.spawn(async move |view, cx| {
            if let Ok(Ok(Some(mut files))) = paths.await
                && let Some(path) = files.pop()
            {
                let _ = view.update(cx, |this, cx| this.open(path, cx));
            }
        })
        .detach();
    }

    fn browse(&mut self, step: isize, cx: &mut Context<Self>) {
        let next = self.browser.read(cx).neighbor(step);
        if let Some(path) = next {
            self.open(path, cx);
        }
    }

    fn open(&mut self, path: PathBuf, cx: &mut Context<Self>) {
        let path = std::path::absolute(&path).unwrap_or(path);
        self.browser
            .update(cx, |browser, cx| browser.select(&path, cx));
        if let Some(transition) = self.transition.take() {
            self.view.lens = transition.to;
        }
        self.view
            .switch(&mut self.saved_views, self.path.take(), &path);
        self.flat = false;
        self.flat_source = None;
        self.adjust.original = false;
        self.adjust.drag = None;
        self.video = media::is_video(&path);
        self.input = match path.extension() {
            Some(ext) if ext.eq_ignore_ascii_case("insv") => Some(Input::Movie(path.clone())),
            Some(ext) if ext.eq_ignore_ascii_case("insp") => Some(Input::Photo(path.clone())),
            _ => None,
        };
        let _ = self.requests.send(Request::Clear);
        self.path = Some(path);
        self.load_metadata(cx);
        self.editing_offset = false;
        self.trim_drag = None;
        if !matches!(self.export, export::Status::Busy(_)) {
            self.export = export::Status::Idle;
        }
        self.duration = None;
        self.quality.clear();
        self.source_width = 0;
        self.scrubbing = None;
        self.projection_drag = None;
        self.panel = None;
        self.title_dirty = true;
        self.last_point = None;
        self.basis = None;
        self.cube_drag = None;
        self.set_image(None, cx);
        self.load(0., false, cx);
    }

    fn load(&mut self, seconds: f64, play: bool, cx: &mut Context<Self>) {
        let Some(path) = &self.path else { return };
        self.receive = None;
        self.decoder = None;
        self.epoch += 1;
        self.seconds = seconds.clamp(0., self.duration.map_or(f64::MAX, |d| (d - 0.04).max(0.)));
        self.playing = play;
        self.ended = false;
        self.message = self.image.is_none().then(|| "Opening…".into());
        cx.notify();
        if matches!(self.input, Some(Input::Movie(_) | Input::Photo(_))) {
            self.project();
            return;
        }
        let (decoder, events) = match Decoder::open(
            path,
            self.seconds,
            play,
            self.correction(),
            self.view.stitch,
        ) {
            Ok(result) => result,
            Err(error) => {
                self.message = Some(error.to_string());
                self.playing = false;
                return;
            }
        };
        self.decoder = Some(decoder);
        self.receive = Some(cx.spawn(async move |view, cx| {
            while let Ok(event) = events.recv().await {
                if view
                    .update(cx, |this, cx| {
                        match event {
                            Event::MotionUnavailable => {
                                this.view.camera.select(Orientation::Stitched);
                            }
                            Event::Duration(value) => this.duration = Some(value),
                            Event::Flat(seconds, frame) => {
                                this.seconds = seconds;
                                this.flat = true;
                                this.flat_aspect = frame.width() as f32 / frame.height() as f32;
                                this.message = None;
                                this.quality = format!("{} × {}", frame.width(), frame.height());
                                this.flat_source = Some(frame);
                                this.refresh_adjustments(cx);
                            }
                            Event::Frame(seconds, panorama, pose) => {
                                this.seconds = seconds;
                                this.quality =
                                    format!("{} × {}", panorama.width(), panorama.height());
                                this.input = Some(Input::Image(Arc::new(panorama), pose));
                                this.message = None;
                                this.project();
                            }
                            Event::End => {
                                this.decoder = None;
                                this.ended = this.playing;
                                this.playing = false;
                            }
                            Event::Error(message) | Event::Warning(message) => {
                                this.message = Some(message);
                                this.playing = false;
                                this.decoder = None;
                            }
                        }
                        cx.notify();
                    })
                    .is_err()
                {
                    break;
                }
            }
        }));
    }

    fn toggle(&mut self, cx: &mut Context<Self>) {
        if !self.video {
            return;
        }
        if self.ended {
            self.load(0., true, cx);
        } else if matches!(self.input, Some(Input::Movie(_))) {
            self.playing = !self.playing;
            self.project();
        } else if self.playing {
            self.receive = None;
            self.decoder = None;
            self.playing = false;
            self.message = None;
        } else {
            self.load(self.seconds, true, cx);
        }
        cx.notify();
    }

    fn projected_lens(&self) -> Lens {
        if self.view.overview || self.raw() {
            Lens {
                fov: 0.,
                ..Lens::default()
            }
        } else {
            self.view.lens
        }
    }

    fn project(&self) {
        if let Some(input) = &self.input {
            let _ = self.requests.send(Request::Draw(Scene {
                lens: self.projected_lens(),
                adjustments: self.effective_adjustments(),
                crop: self.view.crop,
                stitch: self.view.stitch,
                orientation: self.correction(),
                input: input.clone(),
                size: self.size,
                epoch: self.epoch,
                seconds: self.seconds,
                playing: self.playing,
            }));
        }
    }

    fn correction(&self) -> Stabilization {
        Stabilization {
            mode: self.view.camera.orientation(),
            offset: self.view.offset,
        }
    }

    fn has_lenses(&self) -> bool {
        !self.flat
            && self
                .path
                .as_ref()
                .and_then(|p| p.extension())
                .is_some_and(|ext| {
                    ext.eq_ignore_ascii_case("insp")
                        || ext.eq_ignore_ascii_case("insv")
                        || (ext.eq_ignore_ascii_case("lrv") && self.input.is_some())
                })
    }

    fn raw(&self) -> bool {
        self.has_lenses() && self.view.camera.raw
    }

    fn orient(&mut self, value: Orientation, cx: &mut Context<Self>) {
        if !self.has_lenses() {
            return;
        }
        self.panel = None;
        if self.view.camera.orientation() != value {
            self.view.crop = Default::default();
            self.cube_drag = None;
            self.finish_transition();
            self.view.camera.select(value);
            self.reproject_camera(cx);
        }
        cx.notify();
    }

    fn set_stitch(&mut self, mode: Stitch, cx: &mut Context<Self>) {
        if !self.has_lenses() || self.raw() || self.view.stitch == mode {
            return;
        }
        self.view.stitch = mode;
        self.reproject_camera(cx);
        cx.notify();
    }

    fn reproject_camera(&mut self, cx: &mut Context<Self>) {
        if matches!(self.input, Some(Input::Movie(_) | Input::Photo(_))) {
            self.project();
        } else {
            // The software decoder already baked the pose and seam into this frame.
            self.load(self.seconds, self.playing, cx);
        }
    }

    fn warp(&mut self, warp: Warp, cx: &mut Context<Self>) {
        if self.flat || self.raw() || self.path.is_none() {
            return;
        }
        self.panel = None;
        self.view.overview = false;
        self.view.crop = Default::default();
        let mut target = self.view.lens;
        target.set_warp(warp);
        self.animate_to(target, cx);
    }

    fn animate_to(&mut self, target: Lens, cx: &mut Context<Self>) {
        let distance = (target.position() - self.view.lens.position()).abs();
        self.transition = Some(Transition {
            from: self.view.lens,
            to: target,
            started: std::time::Instant::now(),
            duration: 0.14 + 0.06 * distance,
        });
        cx.notify();
    }

    fn advance_transition(&mut self, window: &mut Window) {
        if let Some(t) = &self.transition {
            let fraction = t.started.elapsed().as_secs_f32() / t.duration;
            self.view.lens = t.from.interpolate(t.to, fraction);
            if fraction >= 1. {
                self.transition = None;
            } else {
                window.request_animation_frame();
            }
            self.project();
        }
    }

    fn finish_transition(&mut self) {
        if self.projection_drag.take().is_some() {
            self.view.lens = self.view.lens.settled();
            self.project();
        }
        if let Some(t) = self.transition.take() {
            self.view.lens = t.to;
            self.project();
        }
    }

    fn slide_projection(&mut self, value: f32, end: bool, cx: &mut Context<Self>) {
        if self.flat || self.raw() || self.path.is_none() || !value.is_finite() {
            return;
        }
        self.view.overview = false;
        self.view.crop = Default::default();
        self.transition = None;
        let mut next = self.view.lens;
        next.set_position(value);
        if end && next.position() != next.settled().position() {
            self.animate_to(next.settled(), cx);
            return;
        }
        self.view.lens = next;
        self.project();
        cx.notify();
    }

    fn reset(&mut self, cx: &mut Context<Self>) {
        self.transition = None;
        self.view.crop = Default::default();
        if self.raw() || self.flat || self.view.overview {
            self.project();
            cx.notify();
            return;
        }
        self.view.overview = false;
        self.view.lens = Lens::default();
        self.project();
        cx.notify();
    }

    fn mode(&mut self, overview: bool, cx: &mut Context<Self>) {
        if self.flat || self.raw() {
            return;
        }
        self.finish_transition();
        self.cube_drag = None;
        self.view.crop = Default::default();
        self.panel = None;
        self.view.overview = overview;
        self.project();
        cx.notify();
    }

    fn toggle_cube(&mut self, cx: &mut Context<Self>) {
        self.show_cube = !self.show_cube;
        self.cube_drag = None;
        cx.notify();
    }

    fn key(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        let key = event.keystroke.key.as_str();
        match key {
            "o" => self.pick(cx),
            "e" => self.panel(cx, ui::Panel::Export),
            "1" => self.orient(Orientation::Raw, cx),
            "4" => self.orient(Orientation::Stitched, cx),
            "2" => self.orient(Orientation::Horizon, cx),
            "3" => self.orient(Orientation::Full, cx),
            "v" => self.panel(cx, ui::Panel::Orientation),
            "l" => self.panel(cx, ui::Panel::Lens),
            "i" => self.toggle_metadata(cx),
            "a" if !event.keystroke.modifiers.platform => self.toggle_adjustments(cx),
            "c" if !event.keystroke.modifiers.platform => self.toggle_cube(cx),
            "b" => self.sidebar = !self.sidebar,
            "space" => self.toggle(cx),
            "left" | "right" if self.video && !event.keystroke.modifiers.platform => {
                self.load(
                    self.seconds + if key == "left" { -5. } else { 5. },
                    self.playing,
                    cx,
                );
            }
            "left" | "up" | "[" => self.browse(-1, cx),
            "right" | "down" | "]" => self.browse(1, cx),
            "r" | "0" => self.reset(cx),
            "-" | "_" => self.zoom(1.16, cx),
            "=" | "+" => self.zoom(1. / 1.16, cx),
            "p" => self.mode(!self.view.overview, cx),
            "f" => window.toggle_fullscreen(),
            "tab" => {
                self.cube_drag = None;
                self.finish_transition();
                self.clean = !self.clean;
                self.panel = None;
            }
            "escape" => {
                if self.panel.take().is_none() {
                    if self.clean {
                        self.clean = false;
                    } else if window.is_fullscreen() {
                        window.toggle_fullscreen();
                    } else {
                        self.reset(cx);
                    }
                }
            }
            "w" | "q" if event.keystroke.modifiers.platform => window.remove_window(),
            _ => return,
        }
        cx.notify();
    }

    fn drag(&mut self, event: &MouseMoveEvent, _: &mut Window, cx: &mut Context<Self>) {
        if event.pressed_button != Some(MouseButton::Left) {
            self.last_point = None;
        } else if let Some(last) = self.last_point {
            self.last_point = Some(event.position);
            self.pan(event.position - last, cx);
        }
    }
}
fn main() {
    let path = std::env::args_os().nth(1).map(PathBuf::from);
    let app = Application::new();
    let (send, files) = async_channel::bounded(1);
    app.on_open_urls(move |urls| {
        if let Some(file) = urls
            .iter()
            .filter_map(|s| url::Url::parse(s).ok()?.to_file_path().ok())
            .next()
        {
            let _ = send.force_send(file);
        }
    });
    app.run(move |cx: &mut App| {
        ui::menus(cx);
        cx.on_window_closed(|cx| cx.quit()).detach();
        let bounds = Bounds::centered(None, size(px(1100.), px(690.)), cx);
        cx.open_window(
            WindowOptions {
                window_bounds: Some(WindowBounds::Windowed(bounds)),
                window_min_size: Some(size(px(670.), px(400.))),
                ..Default::default()
            },
            |window, cx| {
                cx.new(|cx| {
                    cx.spawn(async move |view: gpui::WeakEntity<Viewer>, cx| {
                        while let Ok(path) = files.recv().await {
                            if view.update(cx, |this, cx| this.open(path, cx)).is_err() {
                                break;
                            }
                        }
                    })
                    .detach();
                    Viewer::new(path, window, cx)
                })
            },
        )
        .expect("open viewer");
        cx.activate(true);
    });
}

#[cfg(test)]
mod camera_tests {
    use super::*;

    #[test]
    fn navigation_restores_each_files_view_only_within_the_session() {
        let a = PathBuf::from("/card1/shot.insp");
        let b = PathBuf::from("/card2/shot.insp");
        let mut saved = HashMap::new();
        let mut view = FileView::default();
        view.camera.select(Orientation::Horizon);
        view.adjustments.0[0] = 42;
        view.offset.roll = -12;
        view.offset.yaw = 134;
        view.stitch = Stitch::NoFill;
        view.feather_edges = false;
        view.lens.set_warp(Warp::MegaView);
        view.lens.rotate(0.3, -0.1);
        view.lens.roll = 0.4;
        let first = view;
        view.switch(&mut saved, Some(a.clone()), &b);
        assert_eq!(view, FileView::default());
        view.camera.select(Orientation::Raw);
        view.overview = true;
        view.crop.span = 0.6;
        let second = view;
        view.switch(&mut saved, Some(b.clone()), &a);
        assert_eq!(view, first);
        view.offset = Offset::default();
        view.switch(&mut saved, Some(a.clone()), &b);
        assert_eq!(view, second);
        view.switch(&mut saved, Some(b), &a);
        assert_eq!(view.offset, Offset::default());
        assert_eq!(view.lens, first.lens);
        view.switch(&mut HashMap::new(), None, &a);
        assert_eq!(view, FileView::default());
    }

    #[test]
    fn navigating_during_a_projection_drag_saves_a_valid_stop() {
        let mut saved = HashMap::new();
        let path = PathBuf::from("one.insp");
        let mut view = FileView::default();
        view.lens.set_position(4.7);
        view.switch(&mut saved, Some(path.clone()), &PathBuf::from("two.insp"));
        assert_eq!(saved[&path].lens.position(), 5.);
    }

    #[test]
    fn raw_inspection_retains_stabilization() {
        let mut view = CameraView::default();
        assert_eq!(view.orientation(), Orientation::Full);
        for mode in [
            Orientation::Stitched,
            Orientation::Horizon,
            Orientation::Full,
        ] {
            view.select(mode);
            view.select(Orientation::Raw);
            assert_eq!(view.orientation(), Orientation::Raw);
            assert_eq!(view.stabilization, mode);
            view.select(view.stabilization);
            assert_eq!(view.orientation(), mode);
        }
    }
}
