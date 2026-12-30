//! One worker owns the Metal device, lens textures and video reader. UI updates
//! replace pending poses instead of queuing an entire drag behind a slow frame.
use crate::color::Adjustments;
use crate::cube::{Basis, Matrix};
use crate::lens::{Lens, Projection};
use crate::navigation::Crop;
use anyhow::{Result, ensure};
use core_foundation::base::TCFType;
use core_video::pixel_buffer::{CVPixelBuffer, CVPixelBufferRef};
use image::{RgbImage, RgbaImage};
use insta360_core::{
    motion::{Orientation, Stabilization},
    stitch::Stitch,
};
use std::{
    ffi::{CString, c_char, c_void},
    path::PathBuf,
    sync::{Arc, mpsc},
    thread,
    time::{Duration, Instant},
};

type Handle = *mut c_void;

unsafe extern "C" {
    fn iv_create() -> Handle;
    fn iv_close(h: Handle);
    fn iv_destroy(h: Handle);
    fn iv_upload(h: Handle, rgb: *const u8, w: u32, height: u32) -> i32;
    fn iv_photo(h: Handle, path: *const c_char) -> i32;
    fn iv_open(h: Handle, path: *const c_char) -> f64;
    fn iv_prepare_jog(h: Handle, time: f64);
    fn iv_frame_rate(h: Handle) -> f64;
    fn iv_preview(h: Handle, seek: f64, speed: f64, pts: *mut f64, limit: *mut f64) -> i32;
    fn iv_next(h: Handle, seek: f64, pts: *mut f64) -> i32;
    fn iv_lens_side(h: Handle) -> u32;
    fn iv_rotation(h: Handle, out: *mut f32);
    fn iv_sampling(h: Handle, rows: *const f32);
    fn iv_adjustments(h: Handle, values: *const f32);
    fn iv_render(
        h: Handle,
        w: u32,
        height: u32,
        yaw: f32,
        pitch: f32,
        roll: f32,
        fov: f32,
        orientation: u8,
        stitch: u8,
        position: f32,
        scale0: f32,
        scale1: f32,
        left: f32,
        top: f32,
        span: f32,
    ) -> CVPixelBufferRef;
    fn iv_snapshot(
        h: Handle,
        rgb: *mut u8,
        w: u32,
        height: u32,
        yaw: f32,
        pitch: f32,
        roll: f32,
        fov: f32,
        orientation: u8,
        stitch: u8,
        position: f32,
        scale0: f32,
        scale1: f32,
        left: f32,
        top: f32,
        span: f32,
    ) -> i32;
}

struct Metal(Handle);
impl Drop for Metal {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { iv_destroy(self.0) };
        }
    }
}

// The worker hands off a retained, immutable IOSurface after Metal completes.
// Neither side writes to it. The pool can't reuse it until GPUI releases it.
pub struct Surface(pub CVPixelBuffer);
unsafe impl Send for Surface {}

pub enum Frame {
    Gpu(Surface),
    Cpu(RgbaImage),
    End,
    Fallback,
}
pub struct Output {
    pub epoch: u64,
    pub frame: Frame,
    pub source_width: u32,
    pub basis: Option<Basis>,
    pub pts: f64,
    pub duration: f64,
    pub frame_rate: f64,
    pub speed_limit: f64,
}

#[derive(Clone)]
pub enum Input {
    Movie(PathBuf),
    Photo(PathBuf),
    Image(Arc<RgbImage>, Matrix),
}

#[derive(Clone)]
pub struct Scene {
    pub input: Input,
    pub lens: Lens,
    pub orientation: Stabilization,
    pub stitch: Stitch,
    pub adjustments: Adjustments,
    pub crop: Crop,
    pub size: (u32, u32),
    pub epoch: u64,
    pub seconds: f64,
    pub playing: bool,
    pub preview_speed: Option<f64>,
}

pub enum Request {
    Draw(Scene),
    PrepareJog(u64),
    Previews(u64, Lens, async_channel::Sender<Vec<RgbaImage>>),
    Capture(u64, (u32, u32), async_channel::Sender<Result<RgbImage>>),
    Clear,
}

struct Engine {
    gpu: Metal,
    pose: Matrix,
    cpu: Projection,
    scene: Option<Scene>,
    duration: f64,
    frame_rate: f64,
    speed_limit: f64,
    pts: f64,
    clock: Option<(Instant, f64)>,
    next: Option<Instant>,
    uploaded: bool,
}

fn software(
    cpu: &mut Projection,
    src: &RgbImage,
    lens: Lens,
    crop: Crop,
    w: u32,
    h: u32,
) -> RgbaImage {
    if lens.fov == 0. && crop.span < 1. {
        let (sw, sh) = src.dimensions();
        let cw = ((sw as f32 * crop.span).round() as u32).max(1);
        let ch = ((sh as f32 * crop.span).round() as u32).max(1);
        let x = ((sw as f32 * crop.left).round() as u32).min(sw - cw);
        let y = ((sh as f32 * crop.top).round() as u32).min(sh - ch);
        return cpu.render(
            &image::imageops::crop_imm(src, x, y, cw, ch).to_image(),
            lens,
            w,
            h,
        );
    }
    cpu.render(src, lens, w, h)
}

impl Engine {
    fn new() -> Self {
        Self {
            gpu: Metal(unsafe { iv_create() }),
            cpu: Projection::default(),
            pose: crate::cube::IDENTITY,
            scene: None,
            duration: 0.,
            frame_rate: 30.,
            speed_limit: 12.,
            pts: 0.,
            clock: None,
            next: None,
            uploaded: false,
        }
    }

    fn clear(&mut self) {
        if !self.gpu.0.is_null() {
            unsafe { iv_close(self.gpu.0) };
        }
        self.scene = None;
        self.uploaded = false;
        self.clock = None;
        self.next = None;
        self.duration = 0.;
        self.speed_limit = 12.;
        self.pts = 0.;
    }

    fn update(&mut self, scene: Scene) -> Result<()> {
        let h = self.gpu.0;
        match &scene.input {
            Input::Photo(path) => {
                ensure!(!h.is_null(), "Metal unavailable");
                if !matches!(self.scene.as_ref().map(|s| &s.input), Some(Input::Photo(p)) if p==path)
                {
                    self.clear();
                    let name = CString::new(path.as_os_str().as_encoded_bytes())?;
                    ensure!(
                        unsafe { iv_photo(h, name.as_ptr()) } == 1,
                        "Cannot load original"
                    );
                    self.uploaded = true;
                }
            }
            Input::Movie(path) => {
                ensure!(!h.is_null(), "Metal unavailable");
                if !matches!(self.scene.as_ref().map(|s| &s.input), Some(Input::Movie(p)) if p == path)
                {
                    self.clear();
                    let name = CString::new(path.as_os_str().as_encoded_bytes())?;
                    self.duration = unsafe { iv_open(h, name.as_ptr()) };
                    ensure!(self.duration > 0., "Cannot open clip");
                    self.frame_rate = unsafe { iv_frame_rate(h) };
                }
                if self.scene.as_ref().is_none_or(|s| s.epoch != scene.epoch) {
                    let start = scene.seconds.min((self.duration - 0.04).max(0.));
                    // Unsupported sample layouts retain the normal AVAssetReader seek path.
                    let preview = scene.preview_speed.is_some_and(|speed| unsafe {
                        iv_preview(h, start, speed, &mut self.pts, &mut self.speed_limit) == 1
                    });
                    if !preview {
                        self.speed_limit = 12.;
                        ensure!(
                            unsafe { iv_next(h, start, &mut self.pts) } == 1,
                            "Seek failed"
                        );
                    }
                    self.clock = None;
                    self.uploaded = true;
                }
                if scene.playing {
                    if self.clock.is_none() {
                        let now = Instant::now();
                        self.clock = Some((now, self.pts));
                        self.next = Some(now);
                    }
                } else {
                    self.next = None;
                    self.clock = None;
                }
            }
            Input::Image(image, _) => {
                if !matches!(self.scene.as_ref().map(|s| &s.input), Some(Input::Image(p, _)) if Arc::ptr_eq(p,image))
                {
                    self.clear();
                    self.uploaded = !h.is_null()
                        && unsafe {
                            iv_upload(h, image.as_ptr(), image.width(), image.height()) == 1
                        };
                }
            }
        }
        if self.uploaded {
            // SAFETY: The native renderer copies all eight values synchronously.
            unsafe { iv_adjustments(h, scene.adjustments.coefficients().as_ptr()) };
        }
        self.scene = Some(scene);
        self.sync_pose();
        Ok(())
    }

    fn advance(&mut self) -> Result<bool> {
        let (wall, first) = self.clock.unwrap();
        let old = self.pts;
        match unsafe { iv_next(self.gpu.0, -1., &mut self.pts) } {
            0 => {
                self.clock = None;
                self.next = None;
                return Ok(false);
            }
            1 => {}
            _ => anyhow::bail!("Video read failed"),
        }
        self.sync_pose();
        let interval = (self.pts - old).clamp(0.001, 1.);
        let target = wall + Duration::from_secs_f64((self.pts - first).max(0.));
        // Start the next decode just before it is due. Re-anchor after a stall.
        if target.elapsed() > Duration::from_millis(100) {
            self.clock = Some((Instant::now(), self.pts));
            self.next = Some(Instant::now() + Duration::from_secs_f64(interval));
        } else {
            self.next = Some(target + Duration::from_secs_f64(interval * 0.7));
            thread::sleep(target.saturating_duration_since(Instant::now()));
        }
        Ok(true)
    }

    fn sync_pose(&mut self) {
        let scene = self.scene.as_ref().unwrap();
        if let Input::Image(_, pose) = &scene.input {
            // The fallback decoder already applied the full correction.
            self.pose = *pose;
            return;
        }
        let mut rows = [[0f32; 3]; 3];
        // SAFETY: The render worker owns the native state. Both C entry points
        // synchronously copy nine row-major floats, never retaining a pointer.
        unsafe { iv_rotation(self.gpu.0, rows.as_mut_ptr().cast()) };
        self.pose = rows.map(|row| row.map(f64::from));
        let sampling = scene
            .orientation
            .apply(self.pose)
            .map(|row| row.map(|v| v as f32));
        unsafe { iv_sampling(self.gpu.0, sampling.as_ptr().cast()) };
    }

    fn view_basis(&self) -> Option<Basis> {
        let scene = self.scene.as_ref()?;
        if scene.lens.fov == 0. || scene.orientation.mode == Orientation::Raw {
            return None;
        }
        Some(Basis::new(scene.lens, scene.orientation, self.pose))
    }

    fn render(&mut self) -> Result<Frame> {
        let s = self.scene.as_ref().unwrap();
        let (w, h) = s.size;
        let Lens {
            yaw,
            pitch,
            roll,
            fov,
            ..
        } = s.lens;
        let [scale0, scale1] = s.lens.scales();
        if self.uploaded {
            let buffer = unsafe {
                iv_render(
                    self.gpu.0,
                    w,
                    h,
                    yaw,
                    pitch,
                    roll,
                    fov,
                    s.orientation.mode as u8,
                    s.stitch as u8,
                    s.lens.position(),
                    scale0,
                    scale1,
                    s.crop.left,
                    s.crop.top,
                    s.crop.span,
                )
            };
            if !buffer.is_null() {
                return Ok(Frame::Gpu(Surface(unsafe {
                    CVPixelBuffer::wrap_under_create_rule(buffer)
                })));
            }
        }
        let Input::Image(source, _) = &s.input else {
            anyhow::bail!("GPU render failed")
        };
        let mut frame = software(&mut self.cpu, source, s.lens, s.crop, w, h);
        s.adjustments.apply_bgra(&mut frame);
        Ok(Frame::Cpu(frame))
    }

    fn source_width(&self) -> u32 {
        match self.scene.as_ref().map(|s| &s.input) {
            Some(Input::Image(image, _)) => image.width(),
            // SAFETY: Only a successful native decode installs a camera scene.
            // The render thread owns the handle and its textures.
            Some(Input::Photo(_) | Input::Movie(_)) => unsafe { 2 * iv_lens_side(self.gpu.0) },
            None => 0,
        }
    }

    fn capture(&mut self, epoch: u64, size: (u32, u32)) -> Result<RgbImage> {
        let s = self
            .scene
            .as_ref()
            .filter(|s| s.epoch == epoch)
            .ok_or_else(|| anyhow::anyhow!("View changed"))?;
        self.snapshot(s.lens, size)
    }

    // Reuse a single decoded frame for every lens. Don't seek, alter the live
    // projection, or request six new decodes for a single menu opening.
    fn previews(&mut self, epoch: u64, lens: Lens) -> Result<Vec<RgbaImage>> {
        ensure!(
            self.scene.as_ref().is_some_and(|s| s.epoch == epoch),
            "View changed"
        );
        crate::ui::WARPS
            .iter()
            .map(|&(warp, _, _)| {
                let mut preview = lens;
                preview.set_warp(warp);
                let image = self.snapshot(preview, (240, 144))?;
                Ok(RgbaImage::from_fn(240, 144, |x, y| {
                    let [r, g, b] = image.get_pixel(x, y).0;
                    image::Rgba([b, g, r, 255])
                }))
            })
            .collect()
    }

    fn snapshot(&mut self, lens: Lens, (w, h): (u32, u32)) -> Result<RgbImage> {
        let s = self.scene.as_ref().unwrap();
        let Lens {
            yaw,
            pitch,
            roll,
            fov,
            ..
        } = lens;
        let [scale0, scale1] = lens.scales();
        let mut result = RgbImage::new(w, h);
        if self.uploaded
            && unsafe {
                iv_snapshot(
                    self.gpu.0,
                    result.as_mut_ptr(),
                    w,
                    h,
                    yaw,
                    pitch,
                    roll,
                    fov,
                    s.orientation.mode as u8,
                    s.stitch as u8,
                    lens.position(),
                    scale0,
                    scale1,
                    s.crop.left,
                    s.crop.top,
                    s.crop.span,
                )
            } == 1
        {
            return Ok(result);
        }
        let Input::Image(source, _) = &s.input else {
            anyhow::bail!("Could not capture video frame")
        };
        let image = software(&mut self.cpu, source, lens, s.crop, w, h);
        for (a, b) in result.pixels_mut().zip(image.pixels()) {
            a.0 = [b[2], b[1], b[0]];
        }
        s.adjustments.apply_rgb(result.as_mut());
        Ok(result)
    }
}

pub fn start() -> (mpsc::Sender<Request>, async_channel::Receiver<Output>) {
    let (send, receive) = mpsc::channel();
    let (out, frames) = async_channel::bounded(2);
    thread::spawn(move || {
        let mut engine = Engine::new();
        loop {
            let request = match engine.next {
                None => match receive.recv() {
                    Ok(r) => Some(r),
                    Err(_) => break,
                },
                Some(at) => {
                    match receive.recv_timeout(at.saturating_duration_since(Instant::now())) {
                        Ok(r) => Some(r),
                        Err(mpsc::RecvTimeoutError::Timeout) => None,
                        Err(_) => break,
                    }
                }
            };
            let mut update = None;
            for r in request.into_iter().chain(receive.try_iter()) {
                match r {
                    Request::Clear => {
                        engine.clear();
                        update = None;
                    }
                    Request::Draw(scene) => update = Some(scene),
                    Request::PrepareJog(epoch) => {
                        if engine
                            .scene
                            .as_ref()
                            .is_some_and(|s| s.epoch == epoch && matches!(s.input, Input::Movie(_)))
                        {
                            // The renderer owns the open clip. Warming never touches its displayed textures.
                            unsafe { iv_prepare_jog(engine.gpu.0, engine.pts) };
                        }
                    }
                    Request::Previews(epoch, lens, reply) => {
                        if !reply.is_closed()
                            && let Ok(images) = engine.previews(epoch, lens)
                        {
                            let _ = reply.try_send(images);
                        }
                    }
                    Request::Capture(epoch, size, reply) => {
                        let result = update
                            .take()
                            .map_or(Ok(()), |scene| engine.update(scene))
                            .and_then(|_| engine.capture(epoch, size));
                        let _ = reply.try_send(result);
                    }
                }
            }
            let (epoch, result) = if let Some(scene) = update {
                let epoch = scene.epoch;
                (
                    epoch,
                    engine.update(scene).and_then(|_| {
                        // A continuous stream of drag events must not starve playback.
                        if engine.next.is_some_and(|at| at <= Instant::now())
                            && !engine.advance()?
                        {
                            return Ok(Frame::End);
                        }
                        engine.render()
                    }),
                )
            } else if engine.next.is_some_and(|at| at <= Instant::now()) {
                let epoch = engine.scene.as_ref().unwrap().epoch;
                (
                    epoch,
                    engine.advance().and_then(|more| {
                        if more {
                            engine.render()
                        } else {
                            Ok(Frame::End)
                        }
                    }),
                )
            } else {
                continue;
            };
            let frame = result.unwrap_or_else(|_| {
                engine.clear();
                Frame::Fallback
            });
            if out
                .send_blocking(Output {
                    epoch,
                    frame,
                    basis: engine.view_basis(),
                    source_width: engine.source_width(),
                    pts: engine.pts,
                    duration: engine.duration,
                    frame_rate: engine.frame_rate,
                    speed_limit: engine.speed_limit,
                })
                .is_err()
            {
                break;
            }
        }
    });
    (send, frames)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::lens::Warp;

    #[test]
    #[ignore = "requires a Metal device and textured X5_PHOTO and X5_VIDEO"]
    fn metal_stitch_edges_match_cpu() -> Result<()> {
        use insta360_core::{stitch::Rig, trailer::Trailer};
        let mut engine = Engine::new();
        for (epoch, var, photo) in [(1, "X5_PHOTO", true), (2, "X5_VIDEO", false)] {
            let path = PathBuf::from(std::env::var(var)?);
            let rig = Rig::new(&Trailer::read(&path)?.payload(&path, 1)?, photo)?;
            let mut scene = Scene {
                input: if photo {
                    Input::Photo(path)
                } else {
                    Input::Movie(path)
                },
                lens: Lens {
                    fov: 0.,
                    ..Lens::default()
                },
                crop: Crop::default(),
                adjustments: Adjustments::default(),
                stitch: Stitch::Feather,
                orientation: Orientation::Raw.into(),
                size: (2880, 1440),
                epoch,
                seconds: 0.,
                playing: false,
                preview_speed: None,
            };
            engine.update(scene.clone())?;
            let raw = engine.capture(epoch, scene.size)?;
            let pts = engine.pts;
            scene.size = (1024, 512);
            scene.orientation = Orientation::Stitched.into();
            let mut shots = Vec::new();
            for method in [
                Stitch::Feather,
                Stitch::OpticalFlow,
                Stitch::HardCut,
                Stitch::NoFill,
                Stitch::NoFillSoft,
            ] {
                scene.stitch = method;
                engine.update(scene.clone())?;
                ensure!(matches!(engine.render()?, Frame::Gpu(_)));
                let gpu = engine.capture(epoch, scene.size)?;
                ensure!(pts == engine.pts);
                let cpu = rig.render_with(
                    raw.as_raw(),
                    1024,
                    [[1., 0., 0.], [0., 1., 0.], [0., 0., 1.]],
                    method,
                );
                // Raw has already been scaled once. Compare the average channel
                // error, then test the mask independently at the equator.
                let error = gpu
                    .iter()
                    .zip(cpu)
                    .map(|(&a, b)| a.abs_diff(b) as f64)
                    .sum::<f64>()
                    / gpu.len() as f64;
                eprintln!("{var} {method:?} GPU vs downsampled CPU mean error {error:.2}/255");
                ensure!(error < 15.);
                shots.push(gpu);
            }
            let [feather, flow, cut, gap, soft] = shots.as_slice() else {
                unreachable!()
            };
            ensure!(feather != flow && feather != cut && gap != soft);
            for x in [256, 768] {
                for y in 192..320 {
                    for u in x - 4..x + 4 {
                        ensure!(
                            gap.get_pixel(u, y).0 == [0; 3] && soft.get_pixel(u, y).0 == [0; 3]
                        );
                    }
                    for u in [x - 6, x + 5] {
                        let sharp = gap.get_pixel(u, y);
                        let faded = soft.get_pixel(u, y);
                        ensure!(sharp == cut.get_pixel(u, y));
                        for c in 0..3 {
                            ensure!(faded[c] <= sharp[c]);
                        }
                    }
                    for image in &shots[1..] {
                        ensure!(image.get_pixel(x + 10, y) == feather.get_pixel(x + 10, y));
                    }
                }
            }
        }
        Ok(())
    }

    #[test]
    #[ignore = "requires a Metal device, ffmpeg and X5_VIDEO"]
    fn metal_raw_matches_native_video_tracks() -> Result<()> {
        let path = PathBuf::from(std::env::var("X5_VIDEO")?);
        let mut engine = Engine::new();
        let mut scene = Scene {
            input: Input::Movie(path.clone()),
            lens: Lens {
                fov: 0.,
                ..Lens::default()
            },
            crop: Crop::default(),
            adjustments: Adjustments::default(),
            stitch: Stitch::default(),
            orientation: Orientation::Raw.into(),
            size: (1440, 720),
            epoch: 1,
            seconds: 0.,
            playing: false,
            preview_speed: None,
        };
        engine.update(scene.clone())?;
        let raw = engine.capture(1, scene.size)?;
        scene.stitch = Stitch::NoFillSoft;
        // Even stale view parameters must not warp the decoder's two squares.
        scene.lens.set_warp(Warp::TinyPlanet);
        scene.lens.rotate(0.5, 0.2);
        engine.update(scene.clone())?;
        ensure!(engine.capture(1, scene.size)? == raw);
        // FFmpeg decodes each video track independently with no matrix rotation.
        let reference = std::process::Command::new("ffmpeg")
            .args(["-v", "error", "-nostdin", "-noautorotate", "-i"])
            .arg(path)
            .args([
                "-filter_complex",
                "[0:v:0][0:v:1]hstack,scale=1440:720",
                "-frames:v",
                "1",
                "-pix_fmt",
                "rgb24",
                "-f",
                "rawvideo",
                "-",
            ])
            .output()?;
        ensure!(
            reference.status.success(),
            "{}",
            String::from_utf8_lossy(&reference.stderr)
        );
        ensure!(reference.stdout.len() == raw.len());
        let error = raw
            .iter()
            .zip(reference.stdout)
            .map(|(&a, b)| a.abs_diff(b) as f64)
            .sum::<f64>()
            / raw.len() as f64;
        eprintln!("Raw vs unrotated FFmpeg tracks: mean channel error {error:.2}/255");
        // Allow for YUV conversion and the different downsampling kernels.
        ensure!(error < 12.);
        Ok(())
    }

    #[test]
    #[ignore = "requires a Metal device"]
    fn metal_adjustments_match_cpu() -> Result<()> {
        let source = Arc::new(RgbImage::from_fn(512, 256, |x, y| {
            image::Rgb([(x / 2) as u8, y as u8, ((x + y) % 256) as u8])
        }));
        let mut engine = Engine::new();
        let mut scene = Scene {
            input: Input::Image(source.clone(), crate::cube::IDENTITY),
            lens: Lens {
                fov: 0.,
                ..Lens::default()
            },
            crop: Crop::default(),
            adjustments: Adjustments::default(),
            stitch: Stitch::default(),
            orientation: Orientation::Raw.into(),
            size: source.dimensions(),
            epoch: 1,
            seconds: 0.,
            playing: false,
            preview_speed: None,
        };
        for controls in [
            [0; 8],
            [22, -23, -60, 40, 32, 10, 35, -10],
            [-45, 80, 55, -35, -64, 30, -65, 60],
            [100; 8],
            [-100; 8],
            [0; 8],
        ] {
            scene.adjustments = Adjustments(controls);
            engine.update(scene.clone())?;
            ensure!(matches!(engine.render()?, Frame::Gpu(_)));
            let actual = engine.capture(scene.epoch, scene.size)?;
            let mut expected = source.as_ref().clone();
            scene.adjustments.apply_rgb(expected.as_mut());
            let worst = actual
                .iter()
                .zip(expected.iter())
                .map(|(a, b)| a.abs_diff(*b))
                .max()
                .unwrap();
            ensure!(
                worst <= u8::from(controls != [0; 8]),
                "{controls:?} worst error {worst}/255"
            );
            ensure!(actual.get_pixel(0, 0).0 == [0; 3]);
        }
        Ok(())
    }

    #[test]
    #[ignore = "requires a Metal device"]
    fn metal_warps_match_cpu() -> Result<()> {
        let image = Arc::new(RgbImage::from_fn(512, 256, |x, y| {
            image::Rgb([(x / 2) as u8, y as u8, (x % 64) as u8])
        }));
        let mut engine = Engine::new();
        let mut scene = Scene {
            input: Input::Image(image.clone(), crate::cube::IDENTITY),
            lens: Lens::default(),
            crop: Crop::default(),
            adjustments: Adjustments::default(),
            stitch: Stitch::default(),
            orientation: Orientation::Raw.into(),
            size: image.dimensions(),
            epoch: 1,
            seconds: 0.,
            playing: false,
            preview_speed: None,
        };
        engine.update(scene.clone())?;
        ensure!(engine.uploaded && engine.capture(1, scene.size)? == *image);
        scene.crop = Crop {
            left: 0.25,
            top: 0.25,
            span: 0.5,
        };
        scene.size = (256, 128);
        engine.update(scene.clone())?;
        ensure!(
            engine.capture(1, scene.size)?
                == image::imageops::crop_imm(image.as_ref(), 128, 64, 256, 128).to_image()
        );
        scene.crop = Crop::default();
        scene.orientation = Orientation::Full.into();
        let mut cpu = Projection::default();
        for size in [(300, 202), (202, 300), (240, 240)] {
            scene.size = size;
            for position in [0., 0.5, 1., 1.5, 2., 2.5, 3., 3.5, 4., 4.2, 4.5, 4.8, 5.] {
                scene.lens.set_position(position);
                scene.lens.rotate(0.19, -0.09);
                scene.lens.roll += 0.27;
                engine.update(scene.clone())?;
                ensure!(matches!(engine.render()?, Frame::Gpu(_)));
                let captured = engine.capture(1, scene.size)?;
                let expected = cpu.render(&image, scene.lens, scene.size.0, scene.size.1);
                let error = captured
                    .pixels()
                    .zip(expected.pixels())
                    .flat_map(|(rgb, bgra)| {
                        [
                            rgb[0].abs_diff(bgra[2]),
                            rgb[1].abs_diff(bgra[1]),
                            rgb[2].abs_diff(bgra[0]),
                        ]
                    })
                    .map(f64::from)
                    .sum::<f64>()
                    / captured.len() as f64;
                eprintln!("Lens {position} {size:?} GPU vs CPU mean channel error {error:.3}/255");
                ensure!(error < 1.);
            }
        }
        Ok(())
    }

    #[test]
    #[ignore = "requires Metal and a dual-track X5_VIDEO over 32 seconds"]
    fn metal_timeline() -> Result<()> {
        let mut engine = Engine::new();
        let mut scene = Scene {
            input: Input::Movie(std::env::var("X5_VIDEO")?.into()),
            lens: Lens::default(),
            crop: Crop::default(),
            adjustments: Adjustments::default(),
            stitch: Stitch::OpticalFlow,
            orientation: Orientation::Full.into(),
            size: (2200, 1186),
            epoch: 1,
            seconds: 28.,
            playing: false,
            preview_speed: None,
        };
        engine.update(scene.clone())?;
        ensure!(engine.duration > 32.);
        let width = engine.source_width();
        let rate = engine.frame_rate.min(60.);
        // Simulate the delay between pressing the bumper and moving the stick.
        unsafe { iv_prepare_jog(engine.gpu.0, engine.pts) };
        thread::sleep(Duration::from_millis(350));
        for direction in [-1., 1.] {
            let mut last = engine.pts;
            let mut times = vec![];
            let mut unique = 0;
            let mut speed = 12.;
            let mut due = Instant::now();
            for i in 0..(2. * rate).round() as usize {
                scene.epoch += 1;
                scene.seconds += direction * speed / rate;
                scene.preview_speed = Some(direction * speed);
                let now = Instant::now();
                engine.update(scene.clone())?;
                ensure!(engine.source_width() == if engine.frame_rate > 40. { 768 } else { 1024 });
                ensure!(matches!(engine.render()?, Frame::Gpu(_)));
                ensure!(
                    (engine.pts - last) * direction >= -0.001,
                    "wrong direction at {i}"
                );
                ensure!((scene.seconds - engine.pts).abs() < 0.25, "drift at {i}");
                if last != engine.pts {
                    unique += 1;
                }
                last = engine.pts;
                speed = engine.speed_limit;
                if i == 0 {
                    eprintln!("first frame {:?}", now.elapsed());
                    due = Instant::now();
                } else {
                    times.push(now.elapsed());
                }
                due += Duration::from_secs_f64(1. / rate);
                thread::sleep(due.saturating_duration_since(Instant::now()));
            }
            times.sort();
            eprintln!(
                "direction {direction} rate {rate} distinct {unique} of {} p95 {:?} max {:?} late {} speed {speed}",
                times.len() + 1,
                times[times.len() * 95 / 100],
                times.last().unwrap(),
                times
                    .iter()
                    .filter(|dt| dt.as_secs_f64() > 1. / rate)
                    .count()
            );
            ensure!(unique > times.len() * 8 / 10);
        }
        scene.epoch += 1;
        scene.seconds = 4.23;
        scene.preview_speed = Some(-100.);
        engine.update(scene.clone())?;
        ensure!(engine.pts <= scene.seconds && scene.seconds - engine.pts < 3.);
        scene.epoch += 1;
        scene.preview_speed = Some(0.);
        engine.update(scene.clone())?;
        ensure!((engine.pts - scene.seconds).abs() < 0.04);
        scene.epoch += 1;
        scene.preview_speed = None;
        engine.update(scene.clone())?;
        ensure!(engine.source_width() == width && (engine.pts - scene.seconds).abs() < 0.04);
        Ok(())
    }

    #[test]
    #[ignore = "requires a Metal device, X5_PHOTO and a multi-second X5_VIDEO"]
    fn metal_playback_and_snapshot() -> Result<()> {
        let mut engine = Engine::new();
        let mut scene = Scene {
            input: Input::Photo(std::env::var("X5_PHOTO")?.into()),
            lens: Lens::default(),
            crop: Crop::default(),
            adjustments: Adjustments::default(),
            stitch: Stitch::default(),
            orientation: Orientation::Full.into(),
            size: (2200, 1290),
            epoch: 1,
            seconds: 0.,
            playing: false,
            preview_speed: None,
        };
        let start = Instant::now();
        engine.update(scene.clone())?;
        ensure!(matches!(engine.render()?, Frame::Gpu(_)));
        let still = engine.capture(1, scene.size)?;
        let width = engine.source_width();
        ensure!(width > 0);
        for zoom in [1., 0.] {
            scene.lens.zoom(zoom);
            engine.update(scene.clone())?;
            let size = scene.lens.detail_size(scene.size, width, 1.);
            let detail = engine.capture(1, size)?;
            ensure!(detail.dimensions() == size && detail.pixels().any(|p| p[0] > 100));
            eprintln!(
                "Source detail {width} at {:.0}°: {size:?}",
                scene.lens.fov.to_degrees()
            );
        }
        scene.lens = Lens::default();
        engine.update(scene.clone())?;
        let choices = engine.previews(1, scene.lens)?;
        ensure!(choices.len() == 6 && choices.iter().all(|im| im.dimensions() == (240, 144)));
        ensure!(choices.windows(2).all(|p| p[0] != p[1]));
        ensure!(engine.capture(1, scene.size)? == still && engine.previews(2, scene.lens).is_err());
        ensure!(still.dimensions() == scene.size && still.pixels().any(|p| p[0] > 100));
        eprintln!("Full photo and capture in {:?}", start.elapsed());
        // A quarter-width yaw on a level Wide view should translate every
        // overlapping pixel by exactly that distance, even near the edges.
        let original = scene.clone();
        scene.size = (640, 416);
        scene.lens.set_warp(crate::Warp::UltraWide);
        scene.lens.pitch = 0.;
        engine.update(scene.clone())?;
        let first = engine.capture(1, scene.size)?;
        scene.lens.yaw += scene.lens.fov * 0.25;
        engine.update(scene.clone())?;
        let second = engine.capture(1, scene.size)?;
        let mut error = 0u64;
        for y in 0..416 {
            for x in 0..480 {
                let a = first.get_pixel(x + 160, y);
                let b = second.get_pixel(x, y);
                error += (0..3).map(|i| a[i].abs_diff(b[i]) as u64).sum::<u64>();
            }
        }
        let mean = error as f64 / (480. * 416. * 3.);
        eprintln!("Wide pan mean channel error {mean:.5}/255");
        ensure!(mean < 0.1);
        // The same tilt applied in reverse as trim must restore the full frame.
        scene.lens.yaw = 0.;
        for degrees in [15, 45] {
            scene.lens.pitch = (degrees as f32).to_radians();
            scene.orientation.offset.pitch = -degrees * 10;
            engine.update(scene.clone())?;
            let restored = engine.capture(1, scene.size)?;
            let error = first
                .as_raw()
                .iter()
                .zip(restored.as_raw())
                .map(|(&a, &b)| f64::from(a.abs_diff(b)))
                .sum::<f64>()
                / first.len() as f64;
            eprintln!("Wide tilt {degrees}° mean channel error {error:.5}/255");
            ensure!(error < 0.1);
        }
        scene = original;
        scene.lens.rotate(0.5, 0.2);
        engine.update(scene.clone())?;
        ensure!(still != engine.capture(1, scene.size)?);
        scene.input = Input::Movie(std::env::var("X5_VIDEO")?.into());
        scene.epoch += 1;
        scene.size = (2200, 1186);
        engine.update(scene.clone())?;
        ensure!(engine.duration > 3.);
        ensure!(matches!(engine.render()?, Frame::Gpu(_)));
        let before = engine.pts;
        ensure!(engine.previews(scene.epoch, scene.lens)?.len() == 6);
        ensure!(engine.pts == before && engine.next.is_none());
        let start = Instant::now();
        scene.stitch = Stitch::OpticalFlow;
        scene.playing = true;
        engine.update(scene.clone())?;
        for _ in 0..60 {
            thread::sleep(
                engine
                    .next
                    .unwrap()
                    .saturating_duration_since(Instant::now()),
            );
            ensure!(engine.advance()?);
            ensure!(matches!(engine.render()?, Frame::Gpu(_)));
        }
        eprintln!(
            "60 Metal optical flow frames in {:?}, camera time {:.3}s",
            start.elapsed(),
            engine.pts
        );
        ensure!((engine.pts - start.elapsed().as_secs_f64()).abs() < 0.3);
        scene.playing = false;
        scene.seconds = engine.duration / 2.;
        scene.epoch += 1;
        engine.update(scene.clone())?;
        ensure!((engine.pts - scene.seconds).abs() < 0.06);
        let width = engine.source_width();
        ensure!(width > 0);
        let size = scene.lens.detail_size(scene.size, width, 1.);
        ensure!(engine.capture(scene.epoch, size)?.dimensions() == size);
        eprintln!("Video source detail {width}: {size:?}");
        let full = engine.capture(scene.epoch, scene.size)?;
        ensure!(full.dimensions() == scene.size);
        // A new seek would return to zero. Changing only orientation must leave
        // the mid-clip timestamp and the decoded pair intact.
        let pts = engine.pts;
        scene.seconds = 0.;
        let mut captures = Vec::new();
        for mode in [
            Orientation::Raw,
            Orientation::Stitched,
            Orientation::Horizon,
            Orientation::Full,
        ] {
            scene.orientation = mode.into();
            engine.update(scene.clone())?;
            ensure!(matches!(engine.render()?, Frame::Gpu(_)));
            ensure!(engine.view_basis().is_some() == (mode != Orientation::Raw));
            let baseline = engine.capture(scene.epoch, scene.size)?;
            scene.orientation.offset.roll = 125;
            engine.update(scene.clone())?;
            let trimmed = engine.capture(scene.epoch, scene.size)?;
            ensure!(
                (trimmed != baseline) == matches!(mode, Orientation::Full | Orientation::Horizon)
            );
            scene.orientation.offset = Default::default();
            engine.update(scene.clone())?;
            ensure!(engine.capture(scene.epoch, scene.size)? == baseline);
            captures.push(baseline);
            ensure!(engine.pts == pts);
        }
        ensure!(captures.windows(2).all(|pair| pair[0] != pair[1]));
        ensure!(captures[0] != full && captures[3] == full);
        Ok(())
    }
}
