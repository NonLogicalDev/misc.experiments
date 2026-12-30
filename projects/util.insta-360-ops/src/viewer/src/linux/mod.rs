mod decode;
mod render;

use crate::lens::{Lens, Warp};
use decode::{Layout, Picture, Pixels, Stream};
use eframe::egui::{self, Key, ViewportCommand};
use insta360_core::motion::Orientation;
use render::{Renderer, View};
use std::{
    collections::HashMap,
    path::PathBuf,
    process::Command,
    sync::mpsc::{self, TryRecvError},
    time::{Duration, Instant},
};

pub fn run() -> eframe::Result {
    // Begin I/O before window creation, driver initialization and GLSL compilation.
    let media = std::env::args_os()
        .nth(1)
        .map(|path| Media::open(path.into()));
    let options = eframe::NativeOptions {
        // Pace playback from PTS. Waiting for a compositor frame callback in
        // eglSwapBuffers can stall both playback and input on Wayland.
        vsync: std::env::var_os("WAYLAND_DISPLAY").is_none(),
        viewport: egui::ViewportBuilder::default()
            .with_inner_size([1100., 690.])
            .with_min_inner_size([610., 380.]),
        ..Default::default()
    };
    eframe::run_native(
        "Insta360 Viewer",
        options,
        Box::new(move |cc| {
            let gpu = Renderer::new(cc.gl.clone().expect("OpenGL renderer"))?;
            cc.egui_ctx.set_visuals(egui::Visuals::dark());
            Ok(Box::new(Viewer {
                gpu,
                media,
                view: View::default(),
                adjust: false,
                clean: std::env::var_os("INSTA360_BENCH_CAPTURE").is_some(),
                files: Vec::new(),
                scanning: None,
                saved: HashMap::new(),
                bench: std::env::var("INSTA360_BENCH_FRAMES")
                    .ok()
                    .and_then(|s| s.parse().ok()),
                message: String::new(),
                capture: None,
            }))
        }),
    )
}

struct Media {
    path: PathBuf,
    stream: Stream,
    next: Option<Picture>,
    started: Instant,
    clock: Option<(Instant, f64)>,
    waiting: bool,
    playing: bool,
    ended: bool,
    position: f64,
    duration: f64,
    shown: usize,
    failure: Option<String>,
}
impl Media {
    fn open(path: PathBuf) -> Self {
        let started = Instant::now();
        let path = std::path::absolute(&path).unwrap_or(path);
        Self {
            stream: Stream::open(path.clone()),
            path,
            next: None,
            started,
            clock: None,
            waiting: true,
            playing: false,
            ended: false,
            position: 0.,
            duration: 0.,
            shown: 0,
            failure: None,
        }
    }
    fn seek(&mut self, seconds: f64) {
        if self.duration <= 0. {
            return;
        }
        self.position = seconds.clamp(0., (self.duration - 0.05).max(0.));
        self.stream.seek(self.position);
        self.clock = None;
        self.ended = false;
        self.next = None;
        self.waiting = true;
    }
    fn toggle(&mut self) {
        if self.ended {
            self.seek(0.);
        }
        self.playing = !self.playing;
        self.clock = self.playing.then(|| (Instant::now(), self.position));
    }

    fn poll(&mut self, ctx: &egui::Context) -> anyhow::Result<Option<Picture>> {
        if !self.waiting && !self.playing {
            return Ok(None);
        }
        if self.next.is_none() {
            match self.stream.frames.try_recv() {
                Ok(pic) => self.next = Some(pic?),
                Err(TryRecvError::Empty) => {
                    ctx.request_repaint_after(Duration::from_millis(2));
                    return Ok(None);
                }
                Err(TryRecvError::Disconnected) => {
                    self.waiting = false;
                    self.playing = false;
                    self.ended = true;
                    return Ok(None);
                }
            }
        }
        let next = self.next.as_ref().unwrap();
        if self.playing
            && let Some((start, pts)) = self.clock
        {
            let remaining = next.pts - pts - start.elapsed().as_secs_f64();
            if remaining > 0.001 {
                ctx.request_repaint_after(Duration::from_secs_f64(remaining.min(0.05)));
                return Ok(None);
            }
        }
        let mut pic = self.next.take().unwrap();
        if matches!(pic.pixels, Pixels::Poster(_)) {
            // If window setup took longer than decoding, skip the preview.
            match self.stream.frames.try_recv() {
                Ok(Ok(original)) => self.next = Some(original),
                Ok(Err(err)) => {
                    // Keep a usable poster visible when full decode fails.
                    self.waiting = false;
                    self.failure = Some(format!("Showing embedded preview · {err:#}"));
                    return Ok(Some(pic));
                }
                Err(_) => {}
            }
            if let Some(original) = self.next.take() {
                pic = original
            } else {
                ctx.request_repaint();
                return Ok(Some(pic));
            }
        }
        self.waiting = false;
        self.shown += 1;
        self.position = pic.pts;
        self.duration = pic.duration;
        if self.playing {
            self.clock.get_or_insert((Instant::now(), pic.pts));
            ctx.request_repaint();
        }
        Ok(Some(pic))
    }
}

struct Viewer {
    gpu: Renderer,
    media: Option<Media>,
    view: View,
    adjust: bool,
    clean: bool,
    files: Vec<PathBuf>,
    scanning: Option<mpsc::Receiver<Vec<PathBuf>>>,
    saved: HashMap<PathBuf, View>,
    message: String,
    capture: Option<PathBuf>,
    bench: Option<usize>,
}

fn choose(save: bool) -> Result<Option<PathBuf>, String> {
    let result = if save {
        Command::new("kdialog")
            .args(["--getsavefilename", "view.jpg", "*.jpg"])
            .output()
    } else {
        Command::new("kdialog").arg("--getopenfilename").output()
    }
    .or_else(|_| {
        let mut cmd = Command::new("zenity");
        cmd.arg("--file-selection");
        if save {
            cmd.args(["--save", "--filename=view.jpg"]);
        }
        cmd.output()
    })
    .map_err(
        |_| "Install kdialog or zenity to use the file dialog. You can also drop a file here.",
    )?;
    if !result.status.success() {
        return Ok(None);
    }
    Ok(Some(PathBuf::from(
        String::from_utf8_lossy(&result.stdout).trim_end(),
    )))
}

impl Viewer {
    fn open(&mut self, path: PathBuf) {
        if let Some(old) = self.media.take() {
            self.saved.insert(old.path, self.view);
        }
        let media = Media::open(path);
        self.view = self.saved.remove(&media.path).unwrap_or_default();
        if !self.files.contains(&media.path) {
            self.files.clear();
            self.scanning = None;
        }
        self.media = Some(media);
        self.gpu.clear();
        self.message.clear();
    }
    fn browse(&mut self, step: isize) {
        let Some(m) = &self.media else { return };
        if let Some(next) = self
            .files
            .iter()
            .position(|p| p == &m.path)
            .and_then(|i| i.checked_add_signed(step))
            .and_then(|i| self.files.get(i))
        {
            self.open(next.clone());
        }
    }

    fn dialog(&mut self, save: bool) {
        match choose(save) {
            Ok(Some(mut path)) if save => {
                path.set_extension("jpg");
                if path.exists() {
                    self.message = "Choose a new filename to keep the existing image.".into()
                } else {
                    self.capture = Some(path)
                }
            }
            Ok(Some(path)) => self.open(path),
            Ok(None) => {}
            Err(e) => self.message = e,
        }
    }
    fn shortcuts(&mut self, ctx: &egui::Context) {
        if let Some(path) = ctx.input(|i| i.raw.dropped_files.first()?.path.clone()) {
            self.open(path);
        }
        let key = |k| ctx.input(|i| i.key_pressed(k));
        if key(Key::O) && ctx.input(|i| i.modifiers.command) {
            self.dialog(false)
        }
        if key(Key::OpenBracket) {
            self.browse(-1)
        }
        if key(Key::CloseBracket) {
            self.browse(1)
        }
        if key(Key::F) {
            ctx.send_viewport_cmd(ViewportCommand::Fullscreen(
                !ctx.input(|i| i.viewport().fullscreen.unwrap_or(false)),
            ))
        }
        if key(Key::Escape) {
            self.clean = false;
            ctx.send_viewport_cmd(ViewportCommand::Fullscreen(false))
        }
        if key(Key::Tab) {
            self.clean = !self.clean
        }
        if key(Key::A) {
            self.adjust = !self.adjust
        }
        if key(Key::P) {
            self.view.overview = !self.view.overview;
            self.view.raw = false
        }
        if key(Key::V) && self.gpu.picture.as_ref().is_some_and(|p| p.layout.camera()) {
            self.view.raw = !self.view.raw
        }
        if key(Key::R) {
            self.view.lens = Lens::default()
        }
        if key(Key::E) && self.gpu.picture.is_some() {
            self.dialog(true)
        }
        if let Some(m) = &mut self.media
            && m.duration > 0.
        {
            if key(Key::Space) {
                m.toggle()
            }
            if key(Key::ArrowLeft) {
                m.seek(m.position - 5.)
            }
            if key(Key::ArrowRight) {
                m.seek(m.position + 5.)
            }
        }
    }

    fn controls(&mut self, ctx: &egui::Context) {
        egui::TopBottomPanel::top("toolbar").show(ctx, |ui| {
            ui.add_space(4.);
            ui.horizontal_wrapped(|ui| {
                if ui.button("Open…").clicked() {
                    self.dialog(false)
                }
                if self.files.len() > 1 {
                    if ui.button("Previous").clicked() {
                        self.browse(-1)
                    }
                    if ui.button("Next").clicked() {
                        self.browse(1)
                    }
                }
                if let Some(m) = &self.media {
                    ui.strong(m.path.file_name().unwrap_or_default().to_string_lossy());
                }
                if let Some(p) = &self.gpu.picture {
                    ui.separator();
                    ui.weak(format!(
                        "{} × {}  ·  {}",
                        p.size[0], p.size[1], self.gpu.path
                    ));
                    if ui.button("Save view…").clicked() {
                        self.dialog(true)
                    }
                }
            });
            if !self.message.is_empty() {
                ui.colored_label(egui::Color32::LIGHT_RED, &self.message);
            }
            ui.add_space(4.);
        });
        if self.adjust {
            egui::SidePanel::right("adjust")
                .resizable(false)
                .show(ctx, |ui| {
                    ui.heading("Light and color");
                    for (v, label) in self.view.adjustments.0.iter_mut().zip([
                        "Exposure",
                        "Contrast",
                        "Highlights",
                        "Shadows",
                        "Vibrance",
                        "Saturation",
                        "Warmth",
                        "Tint",
                    ]) {
                        ui.label(label);
                        ui.add(egui::Slider::new(v, -100..=100));
                    }
                    if ui.button("Reset adjustments").clicked() {
                        self.view.adjustments = Default::default();
                    }
                });
        }
        let Some(pic) = &self.gpu.picture else { return };
        egui::TopBottomPanel::bottom("tools").show(ctx, |ui| {
            ui.add_space(5.);
            if let Some(m) = &mut self.media
                && m.duration > 0.
            {
                ui.horizontal(|ui| {
                    if ui
                        .button(if m.playing {
                            "Pause"
                        } else if m.ended {
                            "Replay"
                        } else {
                            "Play"
                        })
                        .clicked()
                    {
                        m.toggle()
                    }
                    ui.monospace(format!("{:.2} / {:.2} s", m.position, m.duration));
                    ui.spacing_mut().slider_width = (ui.available_width() - 12.).max(40.);
                    let mut t = m.position;
                    if ui
                        .add(egui::Slider::new(&mut t, 0.0..=m.duration).show_value(false))
                        .changed()
                    {
                        m.seek(t)
                    }
                });
            }
            ui.horizontal_wrapped(|ui| {
                if pic.layout != Layout::Flat {
                    let view = &mut self.view;
                    if ui
                        .selectable_label(!view.overview && !view.raw, "Look around")
                        .clicked()
                    {
                        view.overview = false;
                        view.raw = false
                    }
                    if ui
                        .selectable_label(view.overview && !view.raw, "Panorama")
                        .clicked()
                    {
                        view.overview = true;
                        view.raw = false
                    }
                    if pic.layout.camera() {
                        ui.toggle_value(&mut view.raw, "Raw");
                        if pic.camera.as_ref().is_some_and(|c| c.warning.is_none()) {
                            egui::ComboBox::from_id_salt("stabilization")
                                .selected_text(match view.stabilization {
                                    Orientation::Full => "Full lock",
                                    Orientation::Horizon => "Horizon",
                                    _ => "Off",
                                })
                                .show_ui(ui, |ui| {
                                    ui.selectable_value(
                                        &mut view.stabilization,
                                        Orientation::Full,
                                        "Full lock",
                                    );
                                    ui.selectable_value(
                                        &mut view.stabilization,
                                        Orientation::Horizon,
                                        "Horizon",
                                    );
                                    ui.selectable_value(
                                        &mut view.stabilization,
                                        Orientation::Stitched,
                                        "Off",
                                    );
                                });
                        }
                    }
                    if !view.overview && !view.raw {
                        ui.separator();
                        let lens = &mut view.lens;
                        for (warp, label) in [
                            (Warp::Linear, "Linear"),
                            (Warp::Dewarp, "Dewarp"),
                            (Warp::MegaView, "Mega"),
                            (Warp::UltraWide, "Wide"),
                            (Warp::TinyPlanet, "Planet"),
                            (Warp::CrystalBall, "Ball"),
                        ] {
                            if ui.selectable_label(lens.warp == warp, label).clicked() {
                                lens.set_warp(warp)
                            }
                        }
                        ui.weak(format!("{:.0}°", lens.fov.to_degrees()));
                        if ui.button("Reset").clicked() {
                            *lens = Lens::default();
                        }
                    }
                }
                ui.toggle_value(&mut self.adjust, "Adjust");
            });
            ui.add_space(5.);
        });
    }
}

impl eframe::App for Viewer {
    fn update(&mut self, ctx: &egui::Context, _: &mut eframe::Frame) {
        self.shortcuts(ctx);
        let mut measure = None;
        // Directory walks on a camera card must never delay the first draw.
        if self.files.is_empty()
            && self.gpu.picture.is_some()
            && self.bench.is_none()
            && let Some(m) = &self.media
        {
            let rx = self.scanning.get_or_insert_with(|| {
                let (tx, rx) = mpsc::channel();
                let path = m.path.clone();
                let ctx = ctx.clone();
                std::thread::spawn(move || {
                    let _ = tx.send(crate::folder::siblings(&path));
                    ctx.request_repaint();
                });
                rx
            });
            if let Ok(files) = rx.try_recv() {
                self.files = files;
                self.scanning = None;
            }
        }
        if let Some(m) = &mut self.media {
            if self
                .bench
                .is_some_and(|n| m.shown >= n || m.shown > 0 && (m.ended || m.duration == 0.))
            {
                eprintln!(
                    "Displayed {} frames through {:.3}s in {:.3}s",
                    m.shown,
                    m.position,
                    m.started.elapsed().as_secs_f64()
                );
                self.bench = None;
                m.playing = false;
                ctx.send_viewport_cmd(ViewportCommand::Close);
                return;
            }
            match m
                .poll(ctx)
                .and_then(|pic| pic.map(|p| self.gpu.upload(p)).transpose())
            {
                Ok(Some(())) => {
                    let pic = self.gpu.picture.as_ref().unwrap();
                    self.message = pic
                        .camera
                        .as_ref()
                        .and_then(|c| c.warning.clone())
                        .unwrap_or_default();
                    if let Some(failure) = m.failure.take() {
                        self.message = failure;
                        if self.bench.is_some() {
                            eprintln!("{}", self.message);
                            ctx.send_viewport_cmd(ViewportCommand::Close);
                        }
                    }
                    ctx.request_repaint();
                    if self.bench.is_some() {
                        if m.shown <= 1 {
                            measure = Some(m.started)
                        }
                        if m.shown == 1
                            && let Some(path) = std::env::var_os("INSTA360_BENCH_CAPTURE")
                        {
                            self.capture = Some(path.into());
                        }
                        if m.shown == 1 && m.duration > 0. {
                            m.toggle()
                        }
                    }
                }
                Ok(None) => {}
                Err(e) => {
                    self.message = format!("{e:#}");
                    eprintln!("Viewer · {}", self.message);
                    m.waiting = false;
                    m.playing = false;
                    if self.bench.is_some() {
                        ctx.send_viewport_cmd(ViewportCommand::Close);
                    }
                }
            }
        }
        if !self.clean || !self.message.is_empty() {
            self.controls(ctx)
        }
        egui::CentralPanel::default()
            .frame(egui::Frame::NONE.fill(egui::Color32::BLACK))
            .show(ctx, |ui| {
                let Some(pic) = &self.gpu.picture else {
                    ui.centered_and_justified(|ui| {
                        ui.heading(if self.media.is_none() {
                            "Drop a panorama or X5 recording here"
                        } else if self.message.is_empty() {
                            "Opening…"
                        } else {
                            "Unable to open media"
                        });
                    });
                    return;
                };
                let mut rect = ui.max_rect();
                if self.view.overview || self.view.raw || pic.layout == Layout::Flat {
                    let aspect = if pic.layout == Layout::Flat {
                        let [w, h] = pic.size;
                        if pic.rotation % 2 == 0 {
                            w as f32 / h as f32
                        } else {
                            h as f32 / w as f32
                        }
                    } else {
                        2.
                    };
                    let w = rect.width().min(rect.height() * aspect);
                    rect = egui::Rect::from_center_size(rect.center(), egui::vec2(w, w / aspect));
                } else {
                    let response = ui.allocate_rect(rect, egui::Sense::click_and_drag());
                    let lens = &mut self.view.lens;
                    let span = lens.span(rect.width(), rect.height()).max(1.);
                    if response.dragged() {
                        let d = response.drag_delta() * lens.drag_scale() / span;
                        lens.turn_screen(-d.x, d.y);
                    }
                    if response.double_clicked() {
                        *lens = Lens::default();
                    }
                    if response.hovered()
                        && let Some(pos) = response.hover_pos()
                    {
                        let delta = (pos - rect.center()) / span;
                        let zoom = ctx
                            .input(|i| (-i.smooth_scroll_delta.y * 0.002).exp() / i.zoom_delta());
                        if zoom != 1. {
                            lens.zoom_at(zoom, delta.x, -delta.y)
                        }
                    }
                }
                self.gpu
                    .paint(ui, rect, self.view, measure, self.capture.take());
            });
    }
    fn on_exit(&mut self, _: Option<&eframe::glow::Context>) {
        self.gpu.destroy()
    }
}
