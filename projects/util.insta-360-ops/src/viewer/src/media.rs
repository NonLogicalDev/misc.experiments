//! Keep image decoding and playback pacing off the GPUI thread.

use crate::cube::{IDENTITY, Matrix};
use anyhow::Context;
use async_channel::{Receiver, Sender};
use image::{DynamicImage, ImageDecoder, RgbImage, RgbaImage, metadata::Orientation as Exif};
use insta360_core::media::{Source, poster};
use insta360_core::{
    motion::{self, Orientation, Stabilization},
    stitch::{Rig, Stitch},
    timing::Timeline,
    trailer::Trailer,
};
use std::{
    fs::File,
    io::{self, BufRead, BufReader, Cursor, Read},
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
                "Open an INSP, INSV, LRV, JPEG, MP4 or MOV file",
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
    Duration(f64, f64),
    Frame(f64, RgbImage, Matrix),
    /// Flat photo or video, display-ready BGRA in display orientation.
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
        let path = path.to_owned();
        let mut cmd = export_command(&path, seconds, play)?;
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
            // Probe once per decoder, never per frame. If ffprobe fails, use the decoded dimensions.
            let proxy = extension(&path) == "lrv";
            let info = (!proxy || (!play && seconds == 0.))
                .then(|| probe_video(&path).ok())
                .flatten();
            if !play
                && seconds == 0.
                && let Some((_, Some(duration), rate)) = info
            {
                let _ = tx.send_blocking(Event::Duration(duration, rate));
            }
            let frames = read_frames(
                BufReader::new(stdout),
                seconds,
                &tx,
                if proxy {
                    Layout::Proxy(&path)
                } else {
                    Layout::Export(info.map(|(sphere, _, _)| sphere))
                },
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

/// Shared by the filmstrip and decoder. JPEG scans stop at the first compressed scan.
/// Videos use the same non-cover video stream as the FFmpeg preview.
pub fn media_info(path: &Path) -> anyhow::Result<(bool, Option<f64>)> {
    match extension(path).as_str() {
        "insp" => return Ok((true, None)),
        "jpg" | "jpeg" => {
            let header = jpeg_bytes(&mut BufReader::new(File::open(path)?), true)?
                .context("Missing JPEG header")?;
            let mut decoder = image::codecs::jpeg::JpegDecoder::new(Cursor::new(header))?;
            return Ok((photo_info(&mut decoder)?.0, None));
        }
        _ => {}
    }
    probe_video(path).map(|(sphere, duration, _)| (sphere, duration))
}

fn probe_video(path: &Path) -> anyhow::Result<(bool, Option<f64>, f64)> {
    let result = Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-protocol_whitelist",
            "file,pipe",
            "-select_streams",
            "V:0",
            "-show_entries",
            concat!(
                "stream=width,height,duration,r_frame_rate:stream_side_data=rotation,projection:",
                "stream_tags=projection,spherical:format=duration:format_tags=projection,spherical"
            ),
            "-of",
            "json",
        ])
        .arg(path)
        .output()
        .context("run ffprobe")?;
    anyhow::ensure!(
        result.status.success(),
        "ffprobe: {}",
        String::from_utf8_lossy(&result.stderr)
    );
    let probe: serde_json::Value = serde_json::from_slice(&result.stdout)?;
    let (sphere, duration) = video_info(path, &probe)?;
    let rate = probe["streams"][0]["r_frame_rate"]
        .as_str()
        .and_then(|value| value.split_once('/'))
        .and_then(|(a, b)| Some(a.parse::<f64>().ok()? / b.parse::<f64>().ok()?))
        .filter(|fps| fps.is_finite() && *fps > 0.)
        .unwrap_or(30.);
    Ok((sphere, duration, rate))
}

fn video_info(path: &Path, probe: &serde_json::Value) -> anyhow::Result<(bool, Option<f64>)> {
    let stream = &probe["streams"][0];
    let format = &probe["format"];
    let duration = [&format["duration"], &stream["duration"]]
        .into_iter()
        .filter_map(|v| v.as_str()?.parse::<f64>().ok())
        .find(|s| s.is_finite() && *s > 0.);
    if extension(path) == "insv" {
        return Ok((true, duration));
    }
    let mut w = stream["width"].as_u64().context("Missing video width")?;
    let mut h = stream["height"].as_u64().context("Missing video height")?;
    let side = stream["side_data_list"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    if side.iter().any(|item| {
        item["rotation"]
            .as_i64()
            .is_some_and(|r| r.rem_euclid(180) == 90)
    }) {
        std::mem::swap(&mut w, &mut h);
    }
    let sphere = if extension(path) == "lrv" {
        (w, h) == (1664, 832)
    } else {
        side.iter()
            .find_map(|item| item["projection"].as_str().map(equirectangular))
            .or_else(|| {
                [&stream["tags"], &format["tags"]]
                    .into_iter()
                    .find_map(|tags| {
                        tags["projection"]
                            .as_str()
                            .map(equirectangular)
                            .or_else(|| flag(tags["spherical"].as_str()?))
                    })
            })
            .unwrap_or(w == 2 * h)
    };
    Ok((sphere, duration))
}

fn equirectangular(value: &str) -> bool {
    value.trim().eq_ignore_ascii_case("equirectangular")
}

fn flag(value: &str) -> Option<bool> {
    match value.trim().to_ascii_lowercase().as_str() {
        "false" | "0" => Some(false),
        "true" | "1" => Some(true),
        _ => None,
    }
}

fn photo_info(decoder: &mut impl ImageDecoder) -> anyhow::Result<(bool, Exif)> {
    let orientation = decoder.orientation()?;
    let (w, h) = decoder.dimensions();
    // EXIF orientations 5 through 8 exchange the displayed axes.
    let ratio = if orientation.to_exif() >= 5 {
        h == 2 * w
    } else {
        w == 2 * h
    };
    let sphere = decoder
        .xmp_metadata()?
        .as_deref()
        .and_then(gpano)
        .unwrap_or(ratio);
    Ok((sphere, orientation))
}

fn gpano(xmp: &[u8]) -> Option<bool> {
    const NS: &str = "http://ns.google.com/photos/1.0/panorama/";
    let doc = roxmltree::Document::parse(std::str::from_utf8(xmp).ok()?).ok()?;
    let value = |key: &str| {
        doc.descendants().find_map(|node| {
            if node.has_tag_name((NS, key)) {
                node.text()
            } else {
                node.attribute((NS, key))
            }
        })
    };
    let viewer = value("UsePanoramaViewer").and_then(flag);
    if viewer == Some(false) {
        return Some(false);
    }
    // A partial sphere needs its missing pixels restored before it can wrap correctly.
    for (full, crop) in [
        ("FullPanoWidthPixels", "CroppedAreaImageWidthPixels"),
        ("FullPanoHeightPixels", "CroppedAreaImageHeightPixels"),
    ] {
        let pixels = |key| value(key)?.trim().parse::<u32>().ok();
        if let (Some(full), Some(crop)) = (pixels(full), pixels(crop))
            && full != crop
        {
            return Some(false);
        }
    }
    value("ProjectionType").map(equirectangular).or(viewer)
}

// FFmpeg emits raw, concatenated JPEGs for stitched exports. Skip length-prefixed header segments
// before scanning entropy-coded data so embedded EXIF thumbnails don't split frames.
fn next_jpeg(reader: &mut impl BufRead) -> io::Result<Option<Vec<u8>>> {
    jpeg_bytes(reader, false)
}

fn jpeg_bytes(reader: &mut impl BufRead, header_only: bool) -> io::Result<Option<Vec<u8>>> {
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
                if header_only && marker[0] == 0xda {
                    return Ok(Some(data));
                }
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

// A full X5 stitch needs two 71 MP RGB buffers. Let posters bypass the queue.
static FULL_PHOTO: Mutex<()> = Mutex::new(());

fn photo_frames(
    path: &Path,
    orientation: Stabilization,
    stitch: Stitch,
    tx: &Sender<Event>,
) -> anyhow::Result<()> {
    if extension(path) != "insp" {
        let _guard = FULL_PHOTO.lock().unwrap_or_else(|e| e.into_inner());
        if tx.is_closed() {
            return Ok(());
        }
        let mut decoder = image::ImageReader::open(path)?.into_decoder()?;
        let (sphere, orientation) = photo_info(&mut decoder)?;
        let mut photo = DynamicImage::from_decoder(decoder)?;
        photo.apply_orientation(orientation);
        if !tx.is_closed() {
            Playback::new(tx, 0.).export(photo.into_rgb8(), sphere)?;
        }
        return Ok(());
    }
    // A missing or corrupt poster need not prevent a full-resolution decode.
    let preview = if orientation == Orientation::Full.into()
        && stitch == Stitch::Feather
        && !tx.is_closed()
    {
        poster(path, 2048).ok()
    } else {
        None
    };
    progressive_photo(tx, preview, || {
        if orientation.mode == Orientation::Raw {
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
            && let Ok((_, Some(value), rate)) = probe_video(path)
        {
            let _ = tx.send_blocking(Event::Duration(value, rate));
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

    fn export(&mut self, frame: RgbImage, sphere: bool) -> io::Result<()> {
        if !sphere {
            let bgra = RgbaImage::from_fn(frame.width(), frame.height(), |x, y| {
                let [r, g, b] = frame.get_pixel(x, y).0;
                image::Rgba([b, g, r, 255])
            });
            return self.deliver(|pts| Event::Flat(pts, bgra));
        }
        if frame.width() == 2 * frame.height() {
            return self.send(frame);
        }
        // A tagged full sphere may use non-square pixels. Metal requires a 2:1 texture.
        let h = frame.height().min(frame.width() / 2).max(1);
        self.send(image::imageops::resize(
            &frame,
            h * 2,
            h,
            image::imageops::FilterType::Triangle,
        ))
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
            motion: motion::load_from(path, &trailer, &meta)?,
        })
    }
}

enum Layout<'a> {
    Proxy(&'a Path),
    Export(Option<bool>),
}

fn read_frames(
    mut reader: impl BufRead,
    seconds: f64,
    tx: &Sender<Event>,
    layout: Layout<'_>,
    orientation: Stabilization,
    stitch: Stitch,
) -> io::Result<()> {
    let mut frames = Playback::new(tx, seconds);
    let mut dual = None;
    while let Some(data) = next_jpeg(&mut reader)? {
        let frame = image::load_from_memory_with_format(&data, image::ImageFormat::Jpeg)
            .map_err(io::Error::other)?
            .into_rgb8();
        match layout {
            Layout::Export(sphere) => {
                let sphere = sphere.unwrap_or(frame.width() == 2 * frame.height());
                frames.export(frame, sphere)?;
            }
            Layout::Proxy(path) if frame.dimensions() == (1664, 832) => {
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
            }
            Layout::Proxy(_) => frames.export(frame, false)?,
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
    use image::{ImageEncoder, codecs::jpeg::JpegEncoder};
    use serde_json::json;

    #[test]
    fn jpeg_header_and_display_agree_on_exif_and_gpano() -> anyhow::Result<()> {
        let photo = RgbImage::from_pixel(32, 16, image::Rgb([255, 0, 0]));
        let path = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join(format!("../../build/preview-{}.JPEG", std::process::id()));
        for (rotation, xmp, expected) in [
            (1, "", true),
            (6, "", false),
            (1, r#"p:ProjectionType="rectilinear""#, false),
            (
                1,
                r#"p:ProjectionType="equirectangular" p:UsePanoramaViewer="False""#,
                false,
            ),
            (
                1,
                r#"p:ProjectionType="equirectangular" p:FullPanoWidthPixels="64" p:CroppedAreaImageWidthPixels="32""#,
                false,
            ),
        ] {
            let mut bytes = Vec::new();
            let mut encoder = JpegEncoder::new(&mut bytes);
            // Little-endian TIFF with one orientation entry.
            encoder.set_exif_metadata(vec![
                b'I', b'I', 42, 0, 8, 0, 0, 0, 1, 0, 18, 1, 3, 0, 1, 0, 0, 0, rotation, 0, 0, 0, 0,
                0, 0, 0,
            ])?;
            encoder.encode_image(&photo)?;
            if !xmp.is_empty() {
                let packet = format!(
                    "http://ns.adobe.com/xap/1.0/\0<photo xmlns:p=\"http://ns.google.com/photos/1.0/panorama/\" {xmp}/>"
                );
                let size = u16::try_from(packet.len() + 2)?.to_be_bytes();
                bytes.splice(
                    2..2,
                    [0xff, 0xe1].into_iter().chain(size).chain(packet.bytes()),
                );
            }
            std::fs::write(&path, bytes)?;
            let info = media_info(&path);
            let (tx, rx) = async_channel::bounded(1);
            let result = photo_frames(&path, Orientation::Full.into(), Stitch::Feather, &tx);
            std::fs::remove_file(&path)?;
            result?;
            assert_eq!(info?, (expected, None), "{xmp} rotation {rotation}");
            match rx.try_recv()? {
                Event::Frame(_, frame, _) if expected => assert_eq!(frame.dimensions(), (32, 16)),
                Event::Flat(_, frame) if !expected => {
                    assert_eq!(
                        frame.dimensions(),
                        if rotation == 6 { (16, 32) } else { (32, 16) }
                    );
                    let [b, _, r, a] = frame.get_pixel(0, 0).0;
                    assert!(b < 3 && r > 252 && a == 255);
                }
                _ => panic!("wrong projection for {xmp} rotation {rotation}"),
            }
        }
        Ok(())
    }

    #[test]
    fn video_projection_and_rotation_take_priority_over_storage_dimensions() -> anyhow::Result<()> {
        let path = Path::new("camera.MOV");
        let mut info = json!({"streams":[{"width":32,"height":16,"duration":"2.5"}]});
        assert_eq!(video_info(path, &info)?, (true, Some(2.5)));
        info["streams"][0]["side_data_list"] = json!([{"rotation":-90}]);
        assert!(!video_info(path, &info)?.0);
        info["streams"][0]["side_data_list"] = json!([{"projection":"cubemap"}]);
        assert!(!video_info(path, &info)?.0);
        info["streams"][0]["height"] = json!(18);
        info["streams"][0]["side_data_list"] = json!([{"projection":"equirectangular"}]);
        assert!(video_info(path, &info)?.0);
        assert!(!video_info(Path::new("clip.lrv"), &info)?.0);
        assert!(video_info(Path::new("clip.insv"), &info)?.0);
        Ok(())
    }

    #[test]
    #[ignore = "requires ffmpeg and ffprobe"]
    fn mp4_and_mov_decode_duration_and_projection() -> anyhow::Result<()> {
        for (ext, size, tag, expected) in [
            ("mp4", "32x16", "", true),
            ("MP4", "32x16", "flat", false),
            ("MOV", "32x18", "", false),
            ("mov", "32x18", "equirectangular", true),
        ] {
            let path = Path::new(env!("CARGO_MANIFEST_DIR"))
                .join(format!("../../build/preview-{}.{ext}", std::process::id()));
            let mut cmd = Command::new("ffmpeg");
            cmd.args(["-nostdin", "-v", "error", "-f", "lavfi", "-i"])
                .arg(format!("color=red:size={size}:rate=5:duration=1"))
                .args(["-c:v", "mpeg4", "-movflags", "use_metadata_tags"]);
            if !tag.is_empty() {
                cmd.arg("-metadata").arg(format!("projection={tag}"));
            }
            assert!(cmd.arg(&path).status()?.success());
            for time in [0., 0.4] {
                let (_decoder, events) = Decoder::open(
                    &path,
                    time,
                    false,
                    Orientation::Full.into(),
                    Stitch::Feather,
                )?;
                if time == 0. {
                    assert!(matches!(events.recv_blocking()?, Event::Duration(1., _)));
                }
                match events.recv_blocking()? {
                    Event::Frame(t, image, _) if expected && t == time => {
                        assert_eq!(image.dimensions(), (32, 16))
                    }
                    Event::Flat(t, _) if !expected && t == time => {}
                    Event::Error(e) => panic!("{e}"),
                    _ => panic!("unexpected frame for {ext} {tag}"),
                }
                assert!(matches!(events.recv_blocking()?, Event::End));
            }
            std::fs::remove_file(path)?;
        }
        Ok(())
    }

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
                    Event::Duration(value, _) => duration = Some(value),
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
            Layout::Proxy(Path::new("missing.LRV")),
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
            Layout::Proxy(path),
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
    fn untagged_flat_video_preserves_aspect() {
        let mut bytes = Vec::new();
        image::codecs::jpeg::JpegEncoder::new(&mut bytes)
            .encode_image(&RgbImage::new(16, 9))
            .unwrap();
        let (tx, rx) = async_channel::bounded(1);
        read_frames(
            bytes.as_slice(),
            0.,
            &tx,
            Layout::Export(None),
            Orientation::Full.into(),
            Stitch::HardCut,
        )
        .unwrap();
        assert!(
            matches!(rx.try_recv(), Ok(Event::Flat(0., image)) if image.dimensions() == (16, 9))
        );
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
            Layout::Export(None),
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
