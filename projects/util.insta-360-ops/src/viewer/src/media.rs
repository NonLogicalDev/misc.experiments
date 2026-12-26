//! Keep image decoding and playback pacing off the GPUI thread.

use crate::cube::{IDENTITY, Matrix};
use anyhow::Context;
use async_channel::{Receiver, Sender};
use image::{RgbImage, RgbaImage};
use insta360_core::media::{Source, poster};
use insta360_core::{
    motion::{self, Orientation, Stabilization},
    stitch::{Rig, Stitch},
    timing::Timeline,
    trailer::Trailer,
};
use std::{
    io::{self, BufRead, BufReader, Read},
    path::Path,
    process::{Child, Command, Stdio},
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant},
};

pub const FPS: u32 = 12;

pub fn is_video(path: &Path) -> bool {
    matches!(extension(path).as_str(), "insv" | "lrv" | "mp4" | "mov")
}

fn extension(path: &Path) -> String {
    path.extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase()
}

fn export_command(path: &Path, seconds: f64, play: bool) -> io::Result<Command> {
    let width = if play { 1536 } else { 2048 };
    let mut cmd = match extension(path).as_str() {
        "mp4" | "mov" | "lrv" => {
            // Preserve the original proxy dimensions to identify the X5 dual-fisheye layout.
            let mut cmd = Command::new("ffmpeg");
            cmd.args([
                "-nostdin",
                "-v",
                "error",
                "-protocol_whitelist",
                "file,pipe",
            ]);
            if seconds > 0. {
                cmd.arg("-ss").arg(seconds.to_string());
            }
            cmd.arg("-i").arg(path).args(["-map", "0:V:0"]);
            let mut filter = if extension(path) == "lrv" {
                "null".to_owned()
            } else {
                format!("scale='min({width},iw)':-1")
            };
            if play {
                filter = format!("fps={FPS},{filter}");
            } else {
                cmd.args(["-frames:v", "1"]);
            }
            cmd.arg("-vf").arg(filter).args([
                "-q:v",
                "3",
                "-c:v",
                "mjpeg",
                "-f",
                "image2pipe",
                "pipe:1",
            ]);
            cmd
        }
        _ => {
            return Err(io::Error::other(
                "Open an INSP, INSV, LRV or a 2:1 JPEG, MP4 or MOV export",
            ));
        }
    };
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    Ok(cmd)
}

pub enum Event {
    MotionUnavailable,
    Duration(f64),
    Frame(f64, RgbImage, Matrix),
    /// Single-lens proxy, display-ready BGRA in track rotation.
    Flat(f64, RgbaImage),
    End,
    Warning(String),
    Error(String),
}

/// Dropping the handle closes the camera frame queue or interrupts the export
/// reader. FFmpeg is reaped on the decoding thread in both cases.
pub enum Decoder {
    Camera(Sender<Event>),
    Export(Arc<Mutex<Option<Child>>>),
}

impl Drop for Decoder {
    fn drop(&mut self) {
        match self {
            Self::Camera(tx) => {
                tx.close();
            }
            Self::Export(child) => {
                if let Some(child) = child.lock().unwrap().as_mut() {
                    let _ = child.kill();
                }
            }
        }
    }
}

impl Decoder {
    pub fn open(
        path: &Path,
        seconds: f64,
        play: bool,
        orientation: Stabilization,
        stitch: Stitch,
    ) -> io::Result<(Self, Receiver<Event>)> {
        let (tx, rx) = async_channel::bounded(2);
        if matches!(extension(path).as_str(), "insp" | "insv" | "jpg" | "jpeg") {
            let decoder = Self::Camera(tx.clone());
            let path = path.to_owned();
            thread::spawn(move || {
                let result = if is_video(&path) {
                    camera_frames(&path, seconds, play, orientation, stitch, &tx)
                } else {
                    photo_frames(&path, orientation, stitch, &tx)
                };
                let event = match result {
                    Ok(()) => Event::End,
                    Err(error) => Event::Error(format!("{error:#}")),
                };
                let _ = tx.send_blocking(event);
            });
            return Ok((decoder, rx));
        }
        if is_video(path) && !play && seconds == 0. {
            let path = path.to_owned();
            let notify = tx.clone();
            thread::spawn(move || {
                if let Some(duration) = duration(&path) {
                    let _ = notify.send_blocking(Event::Duration(duration));
                }
            });
        }
        let proxy = (extension(path) == "lrv").then(|| path.to_owned());
        let mut cmd = export_command(path, seconds, play)?;
        let mut child = cmd.spawn().map_err(|err| {
            io::Error::other(format!(
                "Cannot launch {} · {err}",
                cmd.get_program().to_string_lossy()
            ))
        })?;
        let stdout = child.stdout.take().unwrap();
        let stderr = child.stderr.take().unwrap();
        let process = Arc::new(Mutex::new(Some(child)));
        let decoder = Self::Export(process.clone());
        thread::spawn(move || {
            // Drain stderr even while the output channel is backpressured.
            let errors = thread::spawn(move || {
                let mut last = String::new();
                for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                    if !line.is_empty() {
                        last = line.chars().take(220).collect();
                    }
                }
                last
            });
            let frames = read_frames(
                BufReader::new(stdout),
                seconds,
                &tx,
                proxy.as_deref(),
                orientation,
                stitch,
            );
            let mut child = process.lock().unwrap().take().unwrap();
            let status = child.wait();
            let message = errors.join().unwrap_or_default();
            let end = match (frames, status) {
                (Ok(()), Ok(status)) if status.success() => Event::End,
                (Err(error), _) if error.kind() == io::ErrorKind::InvalidData => {
                    Event::Error(error.to_string())
                }
                _ if !message.is_empty() => Event::Error(message),
                (Err(error), _) | (_, Err(error)) => Event::Error(error.to_string()),
                (_, Ok(status)) => Event::Error(format!("Decoder exited with {status}")),
            };
            let _ = tx.send_blocking(end);
        });
        Ok((decoder, rx))
    }
}

fn duration(path: &Path) -> Option<f64> {
    let result = Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-protocol_whitelist",
            "file,pipe",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
        ])
        .arg(path)
        .output()
        .ok()?;
    let seconds = std::str::from_utf8(&result.stdout)
        .ok()?
        .trim()
        .parse::<f64>()
        .ok()?;
    (seconds.is_finite() && seconds > 0.).then_some(seconds)
}

// FFmpeg emits raw, concatenated JPEGs for stitched exports. Skip length-prefixed header segments
// before scanning entropy-coded data so embedded EXIF thumbnails don't split frames.
fn next_jpeg(reader: &mut impl BufRead) -> io::Result<Option<Vec<u8>>> {
    if reader.fill_buf()?.is_empty() {
        return Ok(None);
    }
    let mut data = Vec::with_capacity(256 * 1024);
    let mut header = [0; 2];
    reader.read_exact(&mut header)?;
    if header != [0xff, 0xd8] {
        return Err(io::Error::other("Expected a JPEG frame"));
    }
    data.extend(header);
    loop {
        if data.len() > 16 * 1024 * 1024 {
            return Err(io::Error::other("Preview exceeds 16 MiB"));
        }
        if reader.take(16 * 1024 * 1024).read_until(0xff, &mut data)? == 0 {
            return Err(io::Error::other("Truncated JPEG frame"));
        }
        let mut marker = [0xff];
        while marker[0] == 0xff {
            reader.read_exact(&mut marker)?;
            data.push(marker[0]);
        }
        match marker[0] {
            0xd9 => return Ok(Some(data)),
            0x00 | 0xd0..=0xd7 => continue,
            _ => {
                reader.read_exact(&mut header)?;
                data.extend(header);
                let size = u16::from_be_bytes(header)
                    .checked_sub(2)
                    .ok_or_else(|| io::Error::other("Invalid JPEG header"))?;
                let start = data.len();
                data.resize(start + size as usize, 0);
                reader.read_exact(&mut data[start..])?;
            }
        }
    }
}

// Keep the visible stabilization controls and future exports in sync with
// the decoded pixels when a legacy recording has no usable sensor stream.
fn available_orientation(
    source: &Source,
    requested: Stabilization,
    tx: &Sender<Event>,
) -> Stabilization {
    if !source.has_motion() && matches!(requested.mode, Orientation::Full | Orientation::Horizon) {
        let _ = tx.send_blocking(Event::MotionUnavailable);
        Orientation::Stitched.into()
    } else {
        requested
    }
}

fn photo_frames(
    path: &Path,
    orientation: Stabilization,
    stitch: Stitch,
    tx: &Sender<Event>,
) -> anyhow::Result<()> {
    let insp = extension(path) == "insp";
    // A missing or corrupt poster need not prevent a full-resolution decode.
    let preview = if insp
        && orientation == Orientation::Full.into()
        && stitch == Stitch::Feather
        && !tx.is_closed()
    {
        poster(path, 2048).ok()
    } else {
        None
    };
    progressive_photo(tx, preview, || {
        if !insp || orientation.mode == Orientation::Raw {
            // INSP already contains both lenses in one JPEG. Decode directly to retain native order.
            let mut reader = image::ImageReader::open(path)?;
            reader.set_format(image::ImageFormat::Jpeg);
            let image = reader.decode()?;
            return Ok((image.into_rgb8(), IDENTITY));
        }
        let path = path.canonicalize()?;
        let source = Source::open(&path)?;
        anyhow::ensure!(!tx.is_closed(), "Photo cancelled");
        let orientation = available_orientation(&source, orientation, tx);
        let mut full = None;
        source.preview_frames_with(source.side * 2, 0., None, orientation, stitch, |frame| {
            full = Some(frame);
            Ok(())
        })?;
        Ok((
            full.context("Missing full-resolution panorama")?,
            source.preview_rotation(0.),
        ))
    })
}

fn progressive_photo(
    tx: &Sender<Event>,
    preview: Option<RgbImage>,
    render: impl FnOnce() -> anyhow::Result<(RgbImage, Matrix)>,
) -> anyhow::Result<()> {
    let has_preview = preview.is_some();
    if let Some(frame) = preview {
        Playback::new(tx, 0.).send(frame)?;
    }

    // A full X5 stitch needs two 71 MP RGB buffers. While browsing rapidly,
    // let posters bypass the queue, and skip any superseded full-size work.
    static FULL_PHOTO: Mutex<()> = Mutex::new(());
    let full = {
        let _guard = FULL_PHOTO.lock().unwrap_or_else(|e| e.into_inner());
        if tx.is_closed() {
            return Ok(());
        }
        render()
    };
    if tx.is_closed() {
        return Ok(());
    }
    match full {
        Ok((frame, pose)) => Playback::new(tx, 0.).send_with_pose(frame, pose)?,
        Err(error) if has_preview => {
            let _ = tx.send_blocking(Event::Warning(format!(
                "Showing embedded preview. Full-resolution stitch failed: {error:#}"
            )));
        }
        Err(error) => return Err(error),
    }
    Ok(())
}

fn camera_frames(
    path: &Path,
    seconds: f64,
    play: bool,
    orientation: Stabilization,
    stitch: Stitch,
    tx: &Sender<Event>,
) -> anyhow::Result<()> {
    let width = if play { 1536 } else { 2048 };
    let mut frames = Playback::new(tx, seconds);
    if !play && seconds == 0. {
        // The camera's baked panorama can appear while the real frame loads.
        // Always follow it with the selected stitch, even at time zero. Keep
        // its playback counter separate so the rendered frame stays at 0 s.
        if orientation == Orientation::Full.into()
            && stitch == Stitch::Feather
            && let Ok(preview) = poster(path, width)
        {
            Playback::new(tx, 0.).send(preview)?;
        }
        // Deliver the duration before End drops the camera handle and closes the queue.
        if !tx.is_closed()
            && let Some(value) = duration(path)
        {
            let _ = tx.send_blocking(Event::Duration(value));
        }
        if tx.is_closed() {
            return Ok(());
        }
    }
    let path = path.canonicalize()?;
    let source = Source::open(&path)?;
    if tx.is_closed() {
        return Ok(());
    }
    let orientation = available_orientation(&source, orientation, tx);
    let width = if orientation.mode == Orientation::Raw {
        source.side * 2
    } else {
        width
    };
    source.preview_frames_with(
        width,
        seconds,
        play.then_some(FPS),
        orientation,
        stitch,
        |frame| {
            let pose = source.preview_rotation(frames.pts());
            Ok(frames.send_with_pose(frame, pose)?)
        },
    )
}

struct Playback<'a> {
    tx: &'a Sender<Event>,
    seconds: f64,
    next: Instant,
    count: usize,
}

impl<'a> Playback<'a> {
    fn new(tx: &'a Sender<Event>, seconds: f64) -> Self {
        Self {
            tx,
            seconds,
            next: Instant::now(),
            count: 0,
        }
    }

    fn pts(&self) -> f64 {
        self.seconds + self.count as f64 / FPS as f64
    }

    fn send(&mut self, frame: RgbImage) -> io::Result<()> {
        self.send_with_pose(frame, IDENTITY)
    }

    fn send_with_pose(&mut self, frame: RgbImage, pose: Matrix) -> io::Result<()> {
        if frame.width() != 2 * frame.height() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Expected a 2:1 equirectangular panorama",
            ));
        }
        self.deliver(|seconds| Event::Frame(seconds, frame, pose))
    }

    fn deliver(&mut self, event: impl FnOnce(f64) -> Event) -> io::Result<()> {
        thread::sleep(self.next.saturating_duration_since(Instant::now()));
        self.next = Instant::now() + Duration::from_secs_f64(1. / FPS as f64);
        let event = event(self.pts());
        self.tx
            .send_blocking(event)
            .map_err(|_| io::Error::new(io::ErrorKind::Interrupted, "Playback cancelled"))?;
        self.count += 1;
        Ok(())
    }
}

struct Proxy360 {
    rig: Rig,
    motion: motion::Motion,
    timeline: Timeline,
}

impl Proxy360 {
    fn open(path: &Path) -> anyhow::Result<Self> {
        let trailer = Trailer::read(path)?;
        let meta = trailer.payload(path, 1)?;
        Ok(Self {
            // The proxy packs both lenses into a single frame in INSP order.
            rig: Rig::new(&meta, true)?,
            timeline: Timeline::for_preview(&meta, &trailer.payload(path, 4)?)?,
            motion: motion::load(path)?,
        })
    }
}

fn read_frames(
    mut reader: impl BufRead,
    seconds: f64,
    tx: &Sender<Event>,
    proxy: Option<&Path>,
    orientation: Stabilization,
    stitch: Stitch,
) -> io::Result<()> {
    let mut frames = Playback::new(tx, seconds);
    let mut dual = None;
    while let Some(data) = next_jpeg(&mut reader)? {
        let frame = image::load_from_memory_with_format(&data, image::ImageFormat::Jpeg)
            .map_err(io::Error::other)?
            .into_rgb8();
        if let Some(path) = proxy {
            if frame.dimensions() == (1664, 832) {
                if orientation.mode == Orientation::Raw {
                    frames.send(frame)?;
                    continue;
                }
                let rig = match &dual {
                    Some(rig) => rig,
                    None => dual.insert(Proxy360::open(path).map_err(io::Error::other)?),
                };
                let pose = rig.motion.rotation(rig.timeline.preview_time(frames.pts()));
                let rotation = orientation.apply(pose);
                let pixels = rig.rig.render_with(frame.as_raw(), 1536, rotation, stitch);
                let panorama =
                    RgbImage::from_raw(1536, 768, pixels).expect("fixed projection dimensions");
                frames.send_with_pose(panorama, pose)?;
            } else {
                let bgra = RgbaImage::from_fn(frame.width(), frame.height(), |x, y| {
                    let [r, g, b] = frame.get_pixel(x, y).0;
                    image::Rgba([b, g, r, 255])
                });
                frames.deliver(|pts| Event::Flat(pts, bgra))?;
            }
        } else {
            frames.send(frame)?;
        }
    }
    if frames.count == 0 {
        return Err(io::Error::other("No preview at this position"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selects_native_camera_or_stitched_export_decoder() {
        let (camera, events) = Decoder::open(
            Path::new("missing.INSV"),
            2.,
            true,
            Orientation::Full.into(),
            Stitch::Feather,
        )
        .unwrap();
        assert!(matches!(camera, Decoder::Camera(_)));
        assert!(matches!(events.recv_blocking(), Ok(Event::Error(_))));
        let panorama = export_command(Path::new("sample.mp4"), 2., true).unwrap();
        assert_eq!(panorama.get_program(), "ffmpeg");
        assert!(panorama.get_args().any(|a| a == "-ss"));
        assert!(export_command(Path::new("sample.txt"), 0., false).is_err());
    }

    #[test]
    fn dropping_camera_cancels_frame_delivery() {
        let (tx, _rx) = async_channel::bounded(1);
        let decoder = Decoder::Camera(tx.clone());
        let mut frames = Playback::new(&tx, 0.);
        drop(decoder);
        let err = frames.send(RgbImage::new(16, 8)).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::Interrupted);
    }

    #[test]
    #[ignore = "requires an X5 photo and video"]
    fn camera_playback() {
        for (key, seconds, play, width, stitch, expected_frames) in [
            ("X5_PHOTO", 0., false, None, Stitch::Feather, 2),
            ("X5_VIDEO", 0., false, None, Stitch::Feather, 2),
            ("X5_VIDEO", 0., false, Some(2048), Stitch::NoFillSoft, 1),
            ("X5_VIDEO", 0.1, false, Some(2048), Stitch::HardCut, 1),
            ("X5_VIDEO", 0., true, Some(1536), Stitch::OpticalFlow, 2),
        ] {
            let path = std::env::var_os(key).expect(key);
            let (_decoder, events) = Decoder::open(
                Path::new(&path),
                seconds,
                play,
                Orientation::Full.into(),
                stitch,
            )
            .unwrap();
            let mut frames = 0;
            let mut duration = None;
            loop {
                match events.recv_blocking().unwrap() {
                    Event::MotionUnavailable => panic!("expected stabilization"),
                    Event::Duration(value) => duration = Some(value),
                    Event::Error(e) | Event::Warning(e) => panic!("{e}"),
                    Event::Flat(..) => panic!("expected a panorama"),
                    Event::End => break,
                    Event::Frame(time, frame, _) => {
                        assert_eq!(frame.width(), 2 * frame.height());
                        if let Some(width) = width {
                            assert_eq!(frame.width(), width);
                        } else if key == "X5_PHOTO" && frames == 1 {
                            let size = image::ImageReader::with_format(
                                BufReader::new(std::fs::File::open(&path).unwrap()),
                                image::ImageFormat::Jpeg,
                            )
                            .into_dimensions()
                            .unwrap();
                            assert_eq!(frame.dimensions(), size);
                        } else {
                            // Embedded posters are capped at 2048 and never upscaled.
                            assert!((1..=2048).contains(&frame.width()));
                        }
                        assert_eq!(
                            time,
                            if play {
                                frames as f64 / FPS as f64
                            } else {
                                seconds
                            }
                        );
                        frames += 1;
                        if play && frames == 2 {
                            break;
                        }
                    }
                }
            }
            if key == "X5_VIDEO" && !play && seconds == 0. {
                assert!(duration.is_some_and(|value| value > 0.));
            }
            assert_eq!(frames, expected_frames);
        }
    }

    #[test]
    fn raw_dual_proxy_keeps_both_lenses_in_file_order_without_metadata() {
        let pair = RgbImage::from_fn(1664, 832, |x, _| {
            if x < 832 {
                image::Rgb([255, 0, 0])
            } else {
                image::Rgb([0, 0, 255])
            }
        });
        let mut bytes = Vec::new();
        image::codecs::jpeg::JpegEncoder::new(&mut bytes)
            .encode_image(&pair)
            .unwrap();
        let (tx, rx) = async_channel::bounded(1);
        read_frames(
            bytes.as_slice(),
            0.,
            &tx,
            Some(Path::new("missing.LRV")),
            Orientation::Raw.into(),
            Stitch::NoFill,
        )
        .unwrap();
        let Event::Frame(_, frame, _) = rx.try_recv().unwrap() else {
            panic!("expected lens pair")
        };
        assert_eq!(frame.dimensions(), pair.dimensions());
        assert!(frame.get_pixel(416, 416)[0] > 250);
        assert!(frame.get_pixel(1248, 416)[2] > 250);
    }

    #[test]
    fn failed_stitch_keeps_preview_but_no_preview_is_fatal() {
        let (tx, rx) = async_channel::bounded(2);
        let fail = || anyhow::bail!("missing calibration");
        let preview = RgbImage::new(32, 16);
        progressive_photo(&tx, Some(preview), fail).unwrap();
        assert!(matches!(rx.try_recv(), Ok(Event::Frame(0., _, _))));
        assert!(
            matches!(rx.try_recv(), Ok(Event::Warning(msg)) if msg.contains("missing calibration"))
        );
        assert!(progressive_photo(&tx, None, fail).is_err());
    }

    #[test]
    fn cancelled_photo_skips_or_discards_expensive_render() {
        let (tx, rx) = async_channel::bounded(2);
        let decoder = Decoder::Camera(tx.clone());
        progressive_photo(&tx, Some(RgbImage::new(16, 8)), || {
            assert!(matches!(rx.try_recv(), Ok(Event::Frame(0., _, _))));
            drop(decoder);
            Ok((RgbImage::new(32, 16), IDENTITY))
        })
        .unwrap();
        assert!(rx.try_recv().is_err());
        progressive_photo(&tx, None, || panic!("cancelled task started")).unwrap();
    }

    #[test]
    fn proxy_preserves_portrait_shape_and_uses_bgra() {
        let path = Path::new("proxy.LRV");
        assert!(is_video(path));
        let mut bytes = Vec::new();
        let frame = RgbImage::from_pixel(9, 16, image::Rgb([255, 0, 0]));
        image::codecs::jpeg::JpegEncoder::new(&mut bytes)
            .encode_image(&frame)
            .unwrap();
        let (tx, rx) = async_channel::bounded(1);
        read_frames(
            bytes.as_slice(),
            0.,
            &tx,
            Some(path),
            Orientation::Full.into(),
            Stitch::OpticalFlow,
        )
        .unwrap();
        let Event::Flat(_, image) = rx.try_recv().unwrap() else {
            panic!("expected flat proxy")
        };
        assert_eq!(image.dimensions(), (9, 16));
        let [b, _, r, a] = image.get_pixel(0, 0).0;
        assert!(b < 3 && r > 252 && a == 255);
    }

    #[test]
    fn flat_media_is_rejected() {
        let mut bytes = Vec::new();
        image::codecs::jpeg::JpegEncoder::new(&mut bytes)
            .encode_image(&RgbImage::new(16, 9))
            .unwrap();
        let (tx, _) = async_channel::bounded(1);
        let error = read_frames(
            bytes.as_slice(),
            0.,
            &tx,
            None,
            Orientation::Full.into(),
            Stitch::HardCut,
        )
        .unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
    }

    #[test]
    fn reads_concatenated_frames_with_embedded_thumbnail_and_stuffed_bytes() {
        let frame = [
            255, 216, 255, 225, 0, 6, 255, 216, 255, 217, 255, 218, 0, 2, 4, 255, 0, 217, 255, 217,
        ];
        let bytes = frame.repeat(2);
        let mut stream = bytes.as_slice();
        assert_eq!(next_jpeg(&mut stream).unwrap().unwrap(), frame);
        assert_eq!(next_jpeg(&mut stream).unwrap().unwrap(), frame);
        assert!(next_jpeg(&mut stream).unwrap().is_none());
        assert!(next_jpeg(&mut &frame[..10]).is_err());
    }

    #[test]
    fn decodes_real_mjpeg_in_order() {
        let pano = RgbImage::new(16, 8);
        let mut bytes = Vec::new();
        image::codecs::jpeg::JpegEncoder::new(&mut bytes)
            .encode_image(&pano)
            .unwrap();
        let (tx, rx) = async_channel::bounded(2);
        read_frames(
            bytes.repeat(2).as_slice(),
            5.,
            &tx,
            None,
            Orientation::Full.into(),
            Stitch::NoFill,
        )
        .unwrap();
        for n in 0..2 {
            let Event::Frame(time, image, _) = rx.try_recv().unwrap() else {
                panic!()
            };
            assert_eq!(time, 5. + n as f64 / FPS as f64);
            assert_eq!(image.dimensions(), (16, 8));
        }
    }
}
