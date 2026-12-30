// Link the X5 C entry points referenced by the Swift renderer.
use insta360_quicklook as _;
mod browser;
use insta360_core::color;
mod cube;
mod export;
mod icons;
mod input;
mod lens;
mod media;
mod navigation;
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
    time::{Duration, Instant},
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
    fn initial(stitch: Stitch, previous_lens: Option<Lens>) -> Self {
        let mut view = Self {
            stitch,
            feather_edges: stitch != Stitch::NoFill,
            ..Self::default()
        };
        if let Some(previous) = previous_lens {
            // Preserve the lens as well. Linear cannot represent a 300° planet.
            view.lens.set_position(previous.position());
            view.lens.fov = previous.fov;
            view.lens.adjustments = None;
        }
        view
    }

    fn switch(
        &mut self,
        saved: &mut HashMap<PathBuf, Self>,
        previous: Option<PathBuf>,
        next: &std::path::Path,
        defaults: Self,
    ) {
        if let Some(previous) = previous {
            // A transient point between Planet and Ball cannot be a resting view.
            self.lens = self.lens.settled();
            saved.insert(previous, *self);
        }
        *self = saved.remove(next).unwrap_or(defaults);
    }
}

struct Transition {
    from: Lens,
    to: Lens,
    started: std::time::Instant,
    duration: f32,
}

#[derive(Default)]
struct ResetKey(Option<std::time::Instant>);

impl ResetKey {
    fn double_tap(&mut self, now: std::time::Instant) -> bool {
        if self
            .0
            .take()
            .is_some_and(|last| now.duration_since(last) <= std::time::Duration::from_millis(500))
        {
            return true;
        }
        self.0 = Some(now);
        false
    }
}

// Keep the playhead independent of decoded timestamps. Slow seeks and frame rounding
// must not discard small deltas or leave a queue of obsolete seeks on the SD card.
struct Jog {
    target: f64,
    resume: bool,
    pending: bool,
    speed: f64,
    limit: f64,
    updated: Instant,
    next: Instant,
    preview: Option<(f64, f64)>,
}

impl Jog {
    fn new(target: f64, resume: bool, now: Instant) -> Self {
        Self {
            target,
            resume,
            pending: false,
            speed: 0.,
            limit: 12.,
            updated: now,
            next: now,
            preview: None,
        }
    }

    fn move_to(&mut self, target: f64, duration: f64, pointer: bool, now: Instant) {
        let dt = now
            .duration_since(self.updated)
            .as_secs_f64()
            .clamp(1. / 240., 0.05);
        let delta = target - self.target;
        let rate = delta / dt;
        if pointer || delta.abs() >= 1. {
            self.speed = rate.clamp(-1000., 1000.);
        } else {
            // Avoid turning a slow disk read into a burst of dropped frames.
            self.speed = rate.clamp(-self.limit, self.limit);
        }
        // Bound controller lead during a cold decode. Pointer position and
        // explicit five-second jumps always take precedence over prediction.
        if !pointer
            && delta.abs() < 1.
            && self.pending
            && let Some((last, _)) = self.preview
            && (self.target - last) * delta.signum() > self.limit * 0.05
        {
            self.updated = now;
            return;
        }
        let step = if pointer || delta.abs() >= 1. || self.preview.is_none() {
            delta
        } else {
            delta.clamp(-self.limit * dt, self.limit * dt)
        };
        self.target = (self.target + step).clamp(0., (duration - 0.04).max(0.));
        self.updated = now;
    }

    fn due(&mut self, rate: f64, now: Instant) -> bool {
        if self.pending || now < self.next {
            return false;
        }
        let interval = Duration::from_secs_f64(1. / rate.clamp(1., 60.));
        let speed = if now.duration_since(self.updated) >= Duration::from_millis(100) {
            0.
        } else {
            self.speed
        };
        if self.preview.is_some_and(|(last, old_speed)| {
            (self.target - last).abs() < 0.5 / rate
                && !(old_speed.abs() > 15. && speed.abs() <= 15.)
        }) {
            return false;
        }
        // Carry fractional time forward (e.g. 29.97 fps on a 120 Hz display).
        // Re-anchor after a stall instead of trying to replay missed ticks.
        self.next = if now.duration_since(self.next) >= interval {
            now + interval
        } else {
            self.next + interval
        };
        self.preview = Some((self.target, speed));
        self.pending = true;
        true
    }
}

struct Viewer {
    reset_key: ResetKey,
    focus: FocusHandle,
    _input_monitor: Option<input::Monitor>,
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
    scan_target: Option<PathBuf>,
    held_key: Option<(String, Task<()>)>,
    sidebar: bool,
    metadata: ui::metadata::Inspector,
    adjust: ui::adjust::Panel,
    flat_source: Option<image::RgbaImage>,
    clean: bool,
    scrubbing: Option<(f32, f32)>,
    frame_rate: f64,
    jog: Option<Jog>,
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
                this.end_browse(cx);
                this.scrubbing = None;
                this.end_jog(cx);
                this.cube_drag = None;
                this.trim_drag = None;
                this.adjust.drag = None;
                this.last_point = None;
                this.reset_key = ResetKey::default();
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
                        if let Some(jog) = &mut this.jog {
                            jog.pending = false;
                            jog.limit = output.speed_limit;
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
                            this.frame_rate = output.frame_rate;
                            this.seconds = output.pts;
                            this.message = None;
                            this.quality = "Dual lens · Metal".into();
                        }
                        if this.jog.is_none() || this.source_width == 0 {
                            this.source_width = output.source_width;
                        }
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
        let monitor = input::listen(window).map(|(monitor, rx)| {
            cx.spawn(async move |view, cx| {
                while let Ok(event) = rx.recv().await {
                    if view
                        .update(cx, |this, cx| {
                            if this.panel.is_some()
                                && !matches!(
                                    event,
                                    input::Event::EndSlide
                                        | input::Event::EndJog
                                        | input::Event::EndBrowse
                                        | input::Event::ToggleControls
                                        | input::Event::ToggleFilmstrip
                                )
                            {
                                return;
                            }
                            match event {
                                input::Event::Pinch(p) => this.zoom_at(p.factor, p.x, p.y, cx),
                                input::Event::Browse(step) => this.browse(step, cx),
                                input::Event::Scan(step) => {
                                    this.scan(step, cx);
                                }
                                input::Event::EndBrowse => this.end_browse(cx),
                                input::Event::TogglePlayback => {
                                    if this.scrubbing.is_none() {
                                        this.toggle(cx);
                                    }
                                }
                                input::Event::PrepareJog => {
                                    if this.jog.is_none()
                                        && matches!(this.input, Some(Input::Movie(_)))
                                    {
                                        let _ = this.requests.send(Request::PrepareJog(this.epoch));
                                    }
                                }
                                input::Event::Jog(delta) => this.jog_by(delta, cx),
                                input::Event::EndJog => {
                                    if this.scrubbing.is_none() {
                                        this.end_jog(cx)
                                    }
                                }
                                input::Event::Seek(delta) if this.jog.is_some() => {
                                    this.jog_by(f64::from(delta), cx)
                                }
                                input::Event::Seek(delta) => {
                                    if this.video
                                        && this.scrubbing.is_none()
                                        && this.duration.is_some()
                                    {
                                        this.load(
                                            this.seconds + f64::from(delta),
                                            this.playing,
                                            cx,
                                        );
                                    }
                                }
                                input::Event::ToggleFilmstrip => this.toggle_filmstrip(cx),
                                input::Event::ToggleControls => this.toggle_controls(cx),
                                input::Event::ResetView => this.reset(cx),
                                input::Event::Motion(x, y, zoom, roll, slide) => {
                                    this.look_around(x, y, zoom, roll, slide, cx)
                                }
                                input::Event::EndSlide => {
                                    if this.projection_drag.is_none() && this.transition.is_none() {
                                        let lens = this.view.lens;
                                        let stop = lens.controller_stop(this.snap_projection);
                                        if lens.position() != stop.position() {
                                            this.animate_to(stop, cx);
                                        }
                                    }
                                }
                                input::Event::Projection(step) => {
                                    // Count fast taps from the destination even during an animation.
                                    let lens =
                                        this.transition.as_ref().map_or(this.view.lens, |t| t.to);
                                    if this.projection_drag.is_none()
                                        && let Some(warp) = lens.adjacent(step)
                                    {
                                        this.warp(warp, cx);
                                    }
                                }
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
            reset_key: ResetKey::default(),
            _input_monitor: monitor,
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
            scan_target: None,
            held_key: None,
            sidebar: false,
            metadata: Default::default(),
            adjust: Default::default(),
            flat_source: None,
            clean: false,
            scrubbing: None,
            frame_rate: 30.,
            jog: None,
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
            prompt: Some("Open photo or video".into()),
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
        let next = self
            .browser
            .update(cx, |browser, cx| browser.advance(step, false, cx));
        if let Some(path) = next {
            self.open(path, cx);
        }
    }

    // During repeat, move the selection and read only embedded posters. Opening
    // the destination on release avoids launching a full decoder for each file.
    fn scan(&mut self, step: isize, cx: &mut Context<Self>) -> bool {
        let Some(path) = self
            .browser
            .update(cx, |browser, cx| browser.advance(step, true, cx))
        else {
            return false;
        };
        self.scan_target = Some(path);
        cx.notify();
        true
    }

    fn end_browse(&mut self, cx: &mut Context<Self>) {
        self.held_key = None;
        if let Some(path) = self.scan_target.take() {
            self.open(path, cx);
        }
    }

    fn browse_key(&mut self, key: &str, step: isize, cx: &mut Context<Self>) {
        self.browse(step, cx);
        let repeat = cx.spawn(async move |view, cx| {
            use std::time::{Duration, Instant};
            gpui::Timer::after(Duration::from_millis(300)).await;
            let start = Instant::now();
            while view
                .update(cx, |this, cx| this.scan(step, cx))
                .unwrap_or(false)
            {
                let rate = 6. + 18. * (start.elapsed().as_secs_f64() / 2.).min(1.);
                gpui::Timer::after(Duration::from_secs_f64(1. / rate)).await;
            }
        });
        self.held_key = Some((key.to_owned(), repeat));
    }

    fn open(&mut self, path: PathBuf, cx: &mut Context<Self>) {
        self.held_key = None;
        self.reset_key = ResetKey::default();
        self.scan_target = None;
        let path = std::path::absolute(&path).unwrap_or(path);
        self.browser
            .update(cx, |browser, cx| browser.select(&path, cx));
        if let Some(transition) = self.transition.take() {
            self.view.lens = transition.to;
        }
        unsafe extern "C" {
            fn iv_default_stitch() -> i32;
            fn iv_carry_fov() -> bool;
        }
        // SAFETY: Open runs on the main thread and both getters return scalar preferences.
        let (mode, carry) = unsafe { (iv_default_stitch(), iv_carry_fov()) };
        let stitch = [
            Stitch::Feather,
            Stitch::OpticalFlow,
            Stitch::HardCut,
            Stitch::NoFill,
            Stitch::NoFillSoft,
        ]
        .into_iter()
        .find(|s| *s as i32 == mode)
        .unwrap_or_default();
        let carry = carry
            && self.path.is_some()
            && !self.video
            && !media::is_video(&path)
            && !self.planar();
        let defaults = FileView::initial(stitch, carry.then(|| self.view.lens.settled()));
        self.view
            .switch(&mut self.saved_views, self.path.take(), &path, defaults);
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
        self.frame_rate = 30.;
        self.quality.clear();
        self.source_width = 0;
        self.scrubbing = None;
        self.jog = None;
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
                            Event::Duration(value, rate) => {
                                this.duration = Some(value);
                                this.frame_rate = rate;
                            }
                            Event::Flat(seconds, frame) => {
                                if let Some(jog) = &mut this.jog {
                                    jog.pending = false;
                                }
                                this.seconds = seconds;
                                this.input = None;
                                this.flat = true;
                                this.source_width = frame.width();
                                this.flat_aspect = frame.width() as f32 / frame.height() as f32;
                                this.message = None;
                                this.quality = format!("{} × {}", frame.width(), frame.height());
                                this.flat_source = Some(frame);
                                this.refresh_adjustments(cx);
                            }
                            Event::Frame(seconds, panorama, pose) => {
                                this.flat = false;
                                this.flat_source = None;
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

    fn jog_by(&mut self, delta: f64, cx: &mut Context<Self>) {
        let Some(duration) = self.duration else {
            return;
        };
        if !self.video || self.scrubbing.is_some() || self.scan_target.is_some() {
            return;
        }
        let now = Instant::now();
        let jog = self
            .jog
            .get_or_insert_with(|| Jog::new(self.seconds, self.playing, now));
        jog.move_to(jog.target + delta, duration, false, now);
        cx.notify();
    }

    fn scrub_to(&mut self, x: f32, end: bool, cx: &mut Context<Self>) {
        let (Some((left, width)), Some(duration)) = (self.scrubbing, self.duration) else {
            return;
        };
        let target = duration * f64::from(((x - left) / width).clamp(0., 1.));
        let now = Instant::now();
        let jog = self
            .jog
            .get_or_insert_with(|| Jog::new(self.seconds, self.playing, now));
        jog.move_to(target, duration, true, now);
        if end {
            self.scrubbing = None;
            self.end_jog(cx);
        }
        cx.notify();
    }

    fn preview_timeline(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(jog) = &mut self.jog else { return };
        let now = Instant::now();
        if jog.due(self.frame_rate, now) {
            let target = jog.target;
            self.load(target, false, cx);
        }
        // A fast sweep initially shows independent frames. Refine the final
        // pointer position even if the mouse is held still before release.
        if self.scrubbing.is_some()
            && self.jog.as_ref().is_some_and(|j| {
                !j.pending
                    && (j.next > now || j.preview.is_some_and(|(_, speed)| speed.abs() > 15.))
            })
        {
            window.request_animation_frame();
        }
    }

    fn end_jog(&mut self, cx: &mut Context<Self>) {
        if let Some(jog) = self.jog.take() {
            self.load(jog.target, jog.resume, cx);
        }
    }

    fn toggle(&mut self, cx: &mut Context<Self>) {
        if let Some(jog) = &mut self.jog {
            jog.resume = !jog.resume;
            cx.notify();
            return;
        }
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
                preview_speed: self
                    .jog
                    .as_ref()
                    .and_then(|j| j.preview.map(|(_, speed)| speed)),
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

    fn match_detail(&mut self, scale: f32, cx: &mut Context<Self>) {
        self.finish_transition();
        if let Some(d) = self.detail_zoom(scale) {
            self.zoom(d.factor, cx);
        } else {
            self.reset(cx);
        }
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

    fn toggle_controls(&mut self, cx: &mut Context<Self>) {
        self.cube_drag = None;
        self.trim_drag = None;
        self.adjust.drag = None;
        self.editing_offset = false;
        self.finish_transition();
        self.clean = !self.clean;
        self.panel = None;
        cx.notify();
    }

    fn toggle_filmstrip(&mut self, cx: &mut Context<Self>) {
        // While the UI is hidden the strip is invisible, regardless of the saved layout.
        self.sidebar = self.clean || !self.sidebar;
        self.clean = false;
        self.panel = None;
        cx.notify();
    }

    fn toggle_cube(&mut self, cx: &mut Context<Self>) {
        self.show_cube = !self.show_cube;
        self.cube_drag = None;
        cx.notify();
    }

    fn key(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        let key = event.keystroke.key.as_str();
        let modifiers = event.keystroke.modifiers;
        if key != "r" || modifiers.modified() {
            self.reset_key = ResetKey::default();
        }
        if event.is_held && self.held_key.as_ref().is_some_and(|(held, _)| held == key) {
            return;
        }
        if self.scan_target.is_some() && !event.is_held {
            self.end_browse(cx);
        }
        match key {
            "x" | "tab" if !event.is_held && !modifiers.modified() => {
                return self.toggle_controls(cx);
            }
            "v" | "b" if !event.is_held && !modifiers.modified() => {
                return self.toggle_filmstrip(cx);
            }
            "v" if !event.is_held && modifiers == gpui::Modifiers::shift() => {
                self.panel(cx, ui::Panel::Orientation)
            }
            "o" => self.pick(cx),
            "e" => self.panel(cx, ui::Panel::Export),
            "1" => self.orient(Orientation::Raw, cx),
            "4" => self.orient(Orientation::Stitched, cx),
            "2" => self.orient(Orientation::Horizon, cx),
            "3" => self.orient(Orientation::Full, cx),
            "l" => self.panel(cx, ui::Panel::Lens),
            "i" => self.toggle_metadata(cx),
            "a" if !event.keystroke.modifiers.platform => self.toggle_adjustments(cx),
            "c" if !event.keystroke.modifiers.platform => self.toggle_cube(cx),
            "space" => self.toggle(cx),
            "left" | "right" if self.video && !event.keystroke.modifiers.platform => {
                self.load(
                    self.seconds + if key == "left" { -5. } else { 5. },
                    self.playing,
                    cx,
                );
            }
            "left" | "up" | "[" if !event.is_held => self.browse_key(key, -1, cx),
            "right" | "down" | "]" if !event.is_held => self.browse_key(key, 1, cx),
            "r" if !event.is_held && !modifiers.modified() => {
                self.reset(cx);
                if self.reset_key.double_tap(std::time::Instant::now()) {
                    self.match_detail(window.scale_factor(), cx);
                }
            }
            "0" => self.reset(cx),
            "-" | "_" => self.zoom(1.16, cx),
            "=" | "+" => self.zoom(1. / 1.16, cx),
            "p" => self.mode(!self.view.overview, cx),
            "f" => window.toggle_fullscreen(),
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
        view.switch(&mut saved, Some(a.clone()), &b, FileView::default());
        assert_eq!(view, FileView::default());
        view.camera.select(Orientation::Raw);
        view.overview = true;
        view.crop.span = 0.6;
        let second = view;
        view.switch(&mut saved, Some(b.clone()), &a, FileView::default());
        assert_eq!(view, first);
        view.offset = Offset::default();
        view.switch(&mut saved, Some(a.clone()), &b, FileView::default());
        assert_eq!(view, second);
        view.switch(&mut saved, Some(b), &a, FileView::default());
        assert_eq!(view.offset, Offset::default());
        assert_eq!(view.lens, first.lens);
        view.switch(&mut HashMap::new(), None, &a, FileView::default());
        assert_eq!(view, FileView::default());
    }

    #[test]
    fn navigating_during_a_projection_drag_saves_a_valid_stop() {
        let mut saved = HashMap::new();
        let path = PathBuf::from("one.insp");
        let mut view = FileView::default();
        view.lens.set_position(4.7);
        view.switch(
            &mut saved,
            Some(path.clone()),
            &PathBuf::from("two.insp"),
            FileView::default(),
        );
        assert_eq!(saved[&path].lens.position(), 5.);
    }

    #[test]
    fn photo_defaults_carry_optics_only_and_preserve_revisited_edits() {
        let mut lens = Lens::default();
        lens.set_position(2.3);
        lens.zoom(0.85);
        lens.rotate(0.3, -0.1);
        lens.roll_by(0.5);
        let defaults = FileView::initial(Stitch::NoFill, Some(lens));
        assert!(!defaults.feather_edges);
        assert_eq!(defaults.stitch, Stitch::NoFill);
        assert_eq!(defaults.lens.position(), lens.position());
        assert_eq!(defaults.lens.fov, lens.fov);
        assert_eq!(
            (defaults.lens.yaw, defaults.lens.pitch, defaults.lens.roll),
            (0., 0., 0.)
        );
        let path = PathBuf::from("new.jpg");
        let mut saved = HashMap::new();
        let mut view = FileView::default();
        view.switch(&mut saved, None, &path, defaults);
        assert_eq!(view, defaults);
        view.switch(
            &mut saved,
            Some(path.clone()),
            &PathBuf::from("next.jpg"),
            FileView::default(),
        );
        view.switch(
            &mut saved,
            None,
            &path,
            FileView::initial(Stitch::OpticalFlow, None),
        );
        assert_eq!(view, defaults);
        lens.set_warp(Warp::TinyPlanet);
        assert_eq!(
            FileView::initial(Stitch::Feather, Some(lens)).lens.pitch,
            lens.pitch
        );
    }

    #[test]
    fn jogging_tracks_clip_cadence_without_queueing_old_seeks() {
        let start = Instant::now();
        for (rate, expected) in [(24., 24), (29.97, 30), (60., 60), (120., 60)] {
            let mut jog = Jog::new(3., true, start);
            let mut count = 0;
            for frame in 0..120 {
                let now = start + Duration::from_secs_f64(f64::from(frame) / 120.);
                jog.move_to(jog.target + 0.04, 10., false, now);
                if jog.due(rate, now) {
                    count += 1;
                    assert!(!jog.due(rate, now + Duration::from_secs(1)));
                    jog.pending = false;
                }
            }
            assert_eq!(count, expected);
            assert!((jog.target - 7.8).abs() < 1e-8 && jog.resume);
        }
    }

    #[test]
    fn dragging_refines_a_stationary_target_and_preserves_pause() {
        let now = Instant::now();
        let mut jog = Jog::new(0., false, now);
        jog.move_to(20., 10., true, now);
        assert_eq!(jog.target, 9.96);
        assert!(jog.due(30., now));
        jog.pending = false;
        assert!(!jog.due(30., now + Duration::from_millis(60)));
        assert!(jog.due(30., now + Duration::from_millis(110)));
        assert_eq!(jog.preview, Some((9.96, 0.)));
        jog.move_to(-2., 10., true, now + Duration::from_millis(120));
        assert_eq!(jog.target, 0.);
        assert!(!jog.resume);
    }

    #[test]
    fn reset_key_pairs_only_successive_quick_taps() {
        let mut key = ResetKey::default();
        let now = std::time::Instant::now();
        let mut tap = |ms| key.double_tap(now + std::time::Duration::from_millis(ms));
        assert!(!tap(0));
        assert!(tap(180));
        assert!(!tap(230));
        assert!(!tap(900));
        assert!(tap(1400));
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
