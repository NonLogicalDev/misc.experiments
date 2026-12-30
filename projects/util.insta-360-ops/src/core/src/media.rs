use crate::{
    motion::{self, Orientation, Stabilization},
    pair, spherical,
    stitch::{Rig, Stitch},
    trailer::{Trailer, Value, fields},
};
use anyhow::{Context, Result, bail, ensure};
use image::{ExtendedColorType, RgbImage, codecs::jpeg::JpegEncoder};
use serde_json::{Value as Json, json};
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
};

pub fn probe(path: &Path) -> Result<Json> {
    let entries = concat!(
        "stream=index,codec_name,codec_type,width,height,pix_fmt,r_frame_rate,",
        "duration,nb_frames,sample_rate,channels,color_space,color_transfer,color_primaries"
    );
    // Content probing alone misidentifies some INSP JPEGs as GSM audio.
    let mut header = [0; 2];
    File::open(path)?.read_exact(&mut header)?;
    let mut probe = Command::new("ffprobe");
    if header == [0xff, 0xd8] {
        probe.args(["-f", "jpeg_pipe"]);
    }
    let output = probe
        .args([
            "-v",
            "error",
            "-protocol_whitelist",
            "file,pipe",
            "-show_entries",
            entries,
            "-of",
            "json",
        ])
        .arg(path)
        .output()
        .context("run ffprobe")?;
    ensure!(
        output.status.success(),
        "ffprobe failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    Ok(serde_json::from_slice::<Json>(&output.stdout)?["streams"].take())
}

pub fn inspect(path: &Path) -> Result<Json> {
    let mut info = camera_metadata(path)?;
    info["streams"] = probe(path)?;
    Ok(info)
}

/// Read the camera trailer independently of container probing and codec support.
pub fn camera_metadata(path: &Path) -> Result<Json> {
    let trailer = Trailer::read(path)?;
    let bytes = trailer.payload(path, 1)?;
    let mut metadata = Vec::new();
    for (tag, v) in fields(&bytes)? {
        let (name, kind) = crate::schema::field(tag);
        let value = match v {
            Value::Varint(n) => json!(n),
            Value::Fixed64(n) if kind == 1 => json!(f64::from_bits(n)),
            Value::Fixed64(n) => json!(n),
            Value::Fixed32(n) if kind == 2 => json!(f32::from_bits(n)),
            Value::Fixed32(n) => json!(n),
            Value::Bytes(b) if matches!(tag, 19 | 27 | 44 | 65 | 78) => {
                let mut sub = serde_json::Map::new();
                for (i, x) in fields(b)? {
                    if let Value::Varint(n) = x {
                        sub.insert(i.to_string(), json!(n));
                    }
                }
                Json::Object(sub)
            }
            Value::Bytes(b) if kind == 9 && !matches!(tag, 1 | 6) => json!(std::str::from_utf8(b)?),
            Value::Bytes(b) => json!({"bytes":b.len()}),
        };
        metadata.push(json!({"id":tag,"name":name,"value":value}));
    }
    let mut preview = Json::Null;
    let mut samples = Json::Null;
    let mut physical = Json::Null;
    let format = motion::ImuFormat::read(&fields(&bytes)?).ok();
    let mut exposures = Json::Null;
    for record in &trailer.records {
        match record.id {
            2 if record.length >= 40 => {
                use std::io::{Seek, SeekFrom};
                let mut file = File::open(path)?;
                file.seek(SeekFrom::Start(record.offset + 16))?;
                let mut dim = [0; 8];
                file.read_exact(&mut dim)?;
                let width = u32::from_le_bytes(dim[..4].try_into()?);
                let height = u32::from_le_bytes(dim[4..].try_into()?);
                preview = json!({"width":width,"height":height,"format":"nv12"});
            }
            3 if record.length.is_multiple_of(20)
                && matches!(format, Some(motion::ImuFormat::Counts)) =>
            {
                samples = json!(record.length / 20);
            }
            3 if record.length.is_multiple_of(56)
                && matches!(format, Some(motion::ImuFormat::Physical)) =>
            {
                physical = json!(record.length / 56);
            }
            4 if record.length.is_multiple_of(16) => exposures = json!(record.length / 16),
            _ => {}
        }
    }
    Ok(json!({
        "trailer":trailer, "metadata":metadata,
        "preview":preview,"raw_imu_samples":samples,"physical_imu_samples":physical,
        "exposure_samples":exposures
    }))
}

fn jpeg(rgb: &[u8], width: usize, quality: u8) -> Result<Vec<u8>> {
    let mut buffer = Vec::new();
    JpegEncoder::new_with_quality(&mut buffer, quality).encode(
        rgb,
        width as u32,
        width as u32 / 2,
        ExtendedColorType::Rgb8,
    )?;
    Ok(buffer)
}
/// Validated X5 preview with its 40-byte header, ready for GPU plane uploads.
pub fn poster_nv12(path: &Path, trailer: &Trailer) -> Result<(usize, Vec<u8>)> {
    let b = trailer.payload(path, 2)?;
    ensure!(b.len() >= 40, "truncated preview");
    let u32_at = |offset| u32::from_le_bytes(b[offset..offset + 4].try_into().unwrap()) as usize;
    let (w, h) = (u32_at(16), u32_at(20));
    ensure!(
        u32_at(0) == 1
            && u32_at(4) == b.len()
            && u32_at(8) == 1
            && w <= 8192
            && h <= 4096
            && h > 0
            && w == 2 * h
            && h % 2 == 0
            && b.len() == 40 + w * h * 3 / 2,
        "expected a 2:1 NV12 panorama preview"
    );
    Ok((w, b))
}

/// Decode the embedded equirectangular NV12 poster without running FFmpeg.
pub fn poster(path: &Path, width: usize) -> Result<RgbImage> {
    ensure!(width >= 2, "invalid poster width");
    let primary = pair::primary(path);
    let (w, b) = poster_nv12(&primary, &Trailer::read(&primary)?)?;
    let h = w / 2;
    let nv12 = &b[40..];
    let mut rgb = vec![0; w * h * 3];
    for (i, p) in rgb.as_chunks_mut::<3>().0.iter_mut().enumerate() {
        let uv = w * h + (i / w / 2) * w + ((i % w) & !1);
        let y = nv12[i] as f32;
        let u = nv12[uv] as f32 - 128.;
        let v = nv12[uv + 1] as f32 - 128.;
        p.copy_from_slice(&[
            (y + 1.402 * v) as u8,
            (y - 0.344136 * u - 0.714136 * v) as u8,
            (y + 1.772 * u) as u8,
        ]);
    }
    let image = RgbImage::from_raw(w as u32, h as u32, rgb).context("invalid poster size")?;
    if width >= w {
        return Ok(image);
    }
    Ok(image::imageops::resize(
        &image,
        width as u32,
        width as u32 / 2,
        image::imageops::FilterType::Triangle,
    ))
}

struct Process(Child);
impl Process {
    fn start(cmd: &mut Command) -> Result<Self> {
        Ok(Self(cmd.spawn().context("start ffmpeg")?))
    }
    fn finish(&mut self) -> Result<()> {
        ensure!(self.0.wait()?.success(), "ffmpeg failed");
        Ok(())
    }
}
impl Drop for Process {
    fn drop(&mut self) {
        if !matches!(self.0.try_wait(), Ok(Some(_))) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
}
fn ffmpeg() -> Command {
    let mut cmd = Command::new("ffmpeg");
    cmd.args(["-nostdin", "-v", "error", "-xerror", "-n"]);
    cmd
}

/// Write a panorama, camera metadata and both motion sidecars to a new directory.
/// Progress counts output frames. A final (total, total) means the sidecars
/// are complete and the incomplete marker has been removed.
pub fn export_folder(
    path: &Path,
    parent: &Path,
    width: Option<usize>,
    level: bool,
    progress: impl FnMut(usize, usize),
) -> Result<PathBuf> {
    export_oriented(
        path,
        parent,
        width,
        if level {
            Orientation::Full
        } else {
            Orientation::Stitched
        },
        false,
        progress,
    )
}

/// Use VA-API on Linux or VideoToolbox on macOS for HEVC. Lens projection and
/// the JPEG path are shared with the portable exporter. No silent encoder fallback.
pub fn export_folder_accelerated(
    path: &Path,
    parent: &Path,
    width: Option<usize>,
    level: bool,
    progress: impl FnMut(usize, usize),
) -> Result<PathBuf> {
    export_oriented(
        path,
        parent,
        width,
        if level {
            Orientation::Full
        } else {
            Orientation::Stitched
        },
        true,
        progress,
    )
}

/// Export a stitched 2:1 panorama. Raw lens pairs cannot carry spherical projection tags.
pub fn export_oriented(
    path: &Path,
    parent: &Path,
    width: Option<usize>,
    orientation: Orientation,
    hardware: bool,
    progress: impl FnMut(usize, usize),
) -> Result<PathBuf> {
    export_stitched(
        path,
        parent,
        width,
        orientation,
        Stitch::Feather,
        hardware,
        progress,
    )
}

/// Choose how to join the lens overlap independently of the camera orientation.
pub fn export_stitched(
    path: &Path,
    parent: &Path,
    width: Option<usize>,
    correction: impl Into<Stabilization>,
    stitch: Stitch,
    hardware: bool,
    progress: impl FnMut(usize, usize),
) -> Result<PathBuf> {
    export_with_options(
        path,
        parent,
        correction,
        stitch,
        ExportOptions {
            width,
            hardware,
            ..Default::default()
        },
        progress,
    )
}

#[derive(Default)]
pub struct ExportOptions {
    pub width: Option<usize>,
    pub hardware: bool,
    pub adjustments: crate::color::Adjustments,
}

pub fn export_with_options(
    path: &Path,
    parent: &Path,
    correction: impl Into<Stabilization>,
    stitch: Stitch,
    options: ExportOptions,
    mut progress: impl FnMut(usize, usize),
) -> Result<PathBuf> {
    let ExportOptions {
        width,
        hardware,
        adjustments,
    } = options;
    let correction = correction.into();
    ensure!(
        correction.mode != Orientation::Raw,
        "Raw footage is a lens pair. Choose a stitched view for panorama export"
    );
    let file = path.canonicalize()?;
    let mut source = Source::open(&file)?;
    source.check_orientation(correction.mode)?;
    source.hardware = hardware && !source.photo;
    source.adjustments = adjustments;
    ensure!(
        !source.hardware || cfg!(any(target_os = "macos", target_os = "linux")),
        "Hardware video export requires macOS or Linux"
    );
    let width = width.unwrap_or(source.side * 2);
    check_width(width)?;
    let dir = parent.join(source.path.file_stem().context("missing file name")?);
    fs::create_dir_all(parent)?;
    fs::create_dir(&dir)
        .with_context(|| format!("cannot create {} (never overwrite)", dir.display()))?;
    let marker = dir.join(".incomplete");
    File::create_new(&marker)?;
    progress(0, source.count);
    let outputs = source.write_outputs(&dir, width, correction, stitch, &mut progress);
    if source.hardware {
        outputs.context("Hardware HEVC export failed. Check FFmpeg and hardware support, or retry without --hardware in another output directory")?;
    } else {
        outputs?;
    }
    fs::remove_file(marker)?;
    progress(source.count, source.count);
    Ok(dir)
}

fn check_width(width: usize) -> Result<()> {
    ensure!(
        (128..=11904).contains(&width) && width.is_multiple_of(4),
        "use a multiple of four between 128 and 11904"
    );
    Ok(())
}

fn video_tracks(streams: &Json) -> Result<Vec<&Json>> {
    Ok(streams
        .as_array()
        .context("missing streams")?
        .iter()
        .filter(|s| s["codec_type"] == "video")
        .collect())
}

fn check_tracks(front: &Json, back: &Json, split: bool) -> Result<(String, f64, usize)> {
    let side = front["height"].as_u64().context("missing dimensions")?;
    ensure!(
        (64..=8192).contains(&side)
            && front["width"] == side
            && back["width"] == side
            && back["height"] == side,
        "expected two equal square lens tracks"
    );
    ensure!(
        matches!(front["codec_name"].as_str(), Some("hevc" | "h264"))
            && front["codec_name"] == back["codec_name"],
        "expected matching AVC or HEVC lens tracks"
    );
    let rate = front["r_frame_rate"]
        .as_str()
        .context("missing frame rate")?;
    let (n, d) = rate.split_once('/').context("invalid frame rate")?;
    let fps = n.parse::<f64>()? / d.parse::<f64>()?;
    ensure!(
        fps.is_finite() && fps > 0. && front["r_frame_rate"] == back["r_frame_rate"],
        "mismatched or invalid lens frame rates"
    );
    let count: usize = front["nb_frames"]
        .as_str()
        .context("missing frame count")?
        .parse()?;
    ensure!(
        count > 0 && front["nb_frames"] == back["nb_frames"],
        "mismatched or empty lens frame counts"
    );
    if split {
        let seconds = |s: &Json| -> Result<f64> {
            Ok(s["duration"]
                .as_str()
                .context("missing X3 lens duration")?
                .parse()?)
        };
        let (a, b) = (seconds(front)?, seconds(back)?);
        ensure!(
            a > 0. && b > 0. && (a - b).abs() < 0.5 / fps,
            "mismatched X3 lens durations ({a} vs {b} seconds)"
        );
    }
    Ok((rate.to_owned(), fps, count))
}

pub struct Source {
    path: PathBuf,
    companion: Option<PathBuf>,
    rig: Rig,
    sensors: Result<(motion::Motion, crate::timing::Timeline), String>,
    photo: bool,
    hardware: bool,
    adjustments: crate::color::Adjustments,
    pub side: usize,
    rate: String,
    duration: f64,
    count: usize,
}

fn vaapi_device() -> std::ffi::OsString {
    std::env::var_os("INSTA360_VAAPI_DEVICE").unwrap_or_else(|| "/dev/dri/renderD128".into())
}

impl Source {
    fn encoder(&self) -> &'static str {
        if self.photo {
            "jpeg"
        } else if !self.hardware {
            "libx264"
        } else if cfg!(target_os = "linux") {
            "hevc_vaapi"
        } else {
            "hevc_videotoolbox"
        }
    }

    pub fn open(selected: &Path) -> Result<Self> {
        let path = pair::primary(selected);
        ensure!(path.is_file(), "missing camera file {}", path.display());
        if let Some([front, rear]) = pair::paths(selected)
            && selected == rear
            && !front.is_file()
            && Trailer::read(selected).is_err()
        {
            bail!("missing X3 primary lens file {}", front.display());
        }
        let streams = probe(&path)?;
        let video = video_tracks(&streams)?;
        let first = *video.first().context("no visual stream")?;
        let side = first["height"].as_u64().context("missing dimensions")? as usize;
        ensure!((64..=8192).contains(&side), "unsupported lens dimensions");
        let photo =
            video.len() == 1 && first["codec_name"] == "mjpeg" && first["width"] == 2 * side;
        let trailer = Trailer::read(&path)?;
        let meta = trailer.payload(&path, 1)?;
        let x3 = pair::is_x3(&meta)?;
        let x4 = fields(&meta)?.contains(&(2, Value::Bytes(b"Insta360 X4")));
        let mut companion = None;
        let (rate, fps, count) = if photo {
            (String::new(), 1., 1)
        } else if x3 {
            ensure!(
                video.len() == 1 && first["width"] == side,
                "unsupported X3 layout: expected one square lens track per INSV file"
            );
            let [_, other] =
                pair::paths(&path).context("expected X3 _00_ and _10_ INSV filenames")?;
            pair::validate(&path, &other)?;
            let streams =
                probe(&other).with_context(|| format!("probe X3 companion {}", other.display()))?;
            let rear = video_tracks(&streams)?;
            ensure!(rear.len() == 1, "expected one X3 rear lens track");
            companion = Some(other);
            check_tracks(first, rear[0], true)?
        } else {
            ensure!(
                selected == path,
                "selected rear file does not match a split X3 recording"
            );
            ensure!(
                video.len() == 2,
                "expected two lens tracks or a dual-fisheye JPEG"
            );
            // Decode in container order. Rig maps each track to its optical axis.
            let metadata = fields(&meta)?;
            ensure!(
                metadata.contains(&(80, Value::Varint(1)))
                    || (x4 && metadata.contains(&(80, Value::Varint(2)))),
                "unsupported lens order"
            );
            check_tracks(first, video[1], false)?
        };
        let rig = Rig::new(&meta, photo)?;
        let sensors = (|| -> Result<_> {
            let exposures = if photo {
                vec![]
            } else {
                trailer.payload(&path, 4)?
            };
            let timeline = crate::timing::Timeline::new(&meta, &exposures, count, fps)?;
            Ok((motion::load_from(&path, &trailer, &meta)?, timeline))
        })();
        let sensors = match sensors {
            Ok(data) => Ok(data),
            Err(e) if x3 || x4 => Err(format!("{e:#}")),
            Err(e) => return Err(e),
        };
        Ok(Self {
            path,
            companion,
            rig,
            sensors,
            photo,
            hardware: false,
            adjustments: Default::default(),
            side,
            rate,
            count,
            duration: if photo { 0. } else { count as f64 / fps },
        })
    }

    pub fn duration(&self) -> f64 {
        self.duration
    }

    pub fn has_motion(&self) -> bool {
        self.sensors.is_ok()
    }

    fn check_orientation(&self, mode: Orientation) -> Result<()> {
        if let Err(reason) = &self.sensors
            && matches!(mode, Orientation::Horizon | Orientation::Full)
        {
            bail!("Motion unavailable ({reason}). Use Stitched or export with --camera-frame");
        }
        Ok(())
    }

    fn decode(
        &self,
        start: f64,
        side: usize,
        fps: Option<u32>,
        single: bool,
        mut callback: impl FnMut(usize, &[u8]) -> Result<()>,
    ) -> Result<usize> {
        let mut cmd = ffmpeg();
        // FFmpeg input options reset after each -i. Seek both X3 lenses to
        // the same time and never apply a track transform to either one.
        for input in std::iter::once(&self.path).chain(self.companion.iter()) {
            if start > 0. {
                cmd.arg("-ss").arg(start.to_string());
            }
            if self.photo {
                cmd.args(["-f", "jpeg_pipe"]);
            } else if self.hardware && cfg!(target_os = "linux") {
                cmd.args(["-hwaccel", "vaapi", "-hwaccel_device"])
                    .arg(vaapi_device());
            } else if self.hardware {
                cmd.args(["-hwaccel", "videotoolbox"]);
            }
            cmd.args(["-noautorotate", "-protocol_whitelist", "file,pipe", "-i"])
                .arg(input);
        }
        let scale = format!("scale={}:{}:flags=bilinear", side * 2, side);
        if self.photo {
            cmd.args(["-vf", &scale]);
        } else {
            let rate = fps.map(|f| format!("fps={f},")).unwrap_or_default();
            let back = if self.companion.is_some() {
                "1:v:0"
            } else {
                "0:v:1"
            };
            cmd.args([
                "-filter_complex",
                &format!("[0:v:0][{back}]hstack=shortest=1,{rate}{scale}"),
            ]);
        }
        if single {
            cmd.args(["-frames:v", "1"]);
        }
        cmd.args([
            "-fps_mode",
            "passthrough",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgb24",
            "pipe:1",
        ])
        .stdout(Stdio::piped());
        let mut decoder = Process::start(&mut cmd)?;
        let mut pipe = decoder.0.stdout.take().unwrap();
        let mut src = vec![0; 6 * side * side];
        let mut i = 0;
        while pipe.read(&mut src[..1])? > 0 {
            pipe.read_exact(&mut src[1..])
                .context("partial decoded frame")?;
            callback(i, &src)?;
            i += 1;
        }
        decoder.finish()?;
        ensure!(i > 0, "no frames at requested time");
        Ok(i)
    }
    fn frame(
        &self,
        src: &[u8],
        width: usize,
        index: usize,
        correction: Stabilization,
        stitch: Stitch,
    ) -> Vec<u8> {
        let rotation = correction.apply(self.rotation(|timeline| timeline.seconds(index)));
        let mut rgb = self.rig.render_with(src, width, rotation, stitch);
        self.adjustments.apply_rgb(&mut rgb);
        rgb
    }
    fn rotation(&self, time: impl FnOnce(&crate::timing::Timeline) -> f64) -> [[f64; 3]; 3] {
        match &self.sensors {
            Ok((motion, timeline)) => motion.rotation(time(timeline)),
            Err(_) => [[1., 0., 0.], [0., 1., 0.], [0., 0., 1.]],
        }
    }

    /// World-to-camera rotation at the same presentation time used by preview_frames_with.
    pub fn preview_rotation(&self, pts: f64) -> [[f64; 3]; 3] {
        self.rotation(|timeline| timeline.preview_time(pts))
    }
    /// Deliver a single frame or a sequence of owned RGB panoramas. Returning
    /// an error from the consumer stops decoding and reaps FFmpeg.
    pub fn preview_frames(
        &self,
        width: usize,
        time: f64,
        fps: Option<u32>,
        emit: impl FnMut(RgbImage) -> Result<()>,
    ) -> Result<()> {
        self.preview_frames_oriented(width, time, fps, Orientation::Full, emit)
    }

    /// Raw bypasses the stitcher and returns both lens images side by side, in source order.
    pub fn preview_frames_oriented(
        &self,
        width: usize,
        time: f64,
        fps: Option<u32>,
        orientation: Orientation,
        emit: impl FnMut(RgbImage) -> Result<()>,
    ) -> Result<()> {
        self.preview_frames_with(width, time, fps, orientation, Stitch::Feather, emit)
    }

    /// Render dual-lens previews with the same seam method as a full export.
    /// Raw frames keep the original lens arrangement and ignore the stitch method.
    pub fn preview_frames_with(
        &self,
        width: usize,
        time: f64,
        fps: Option<u32>,
        orientation: impl Into<Stabilization>,
        stitch: Stitch,
        mut emit: impl FnMut(RgbImage) -> Result<()>,
    ) -> Result<()> {
        check_width(width)?;
        ensure!(
            fps.is_none_or(|rate| (1..=60).contains(&rate)),
            "invalid frame rate"
        );
        ensure!(time.is_finite() && time >= 0., "invalid time");
        ensure!(
            !self.photo || (time == 0. && fps.is_none()),
            "cannot play or seek a photo"
        );
        let orientation = orientation.into();
        self.check_orientation(orientation.mode)?;
        let raw = orientation.mode == Orientation::Raw;
        let side = self.side.min(width / 2);
        self.decode(time, side, fps, fps.is_none(), |i, src| {
            let (rendered_width, rgb) = if raw {
                (side * 2, src.to_vec())
            } else {
                let pts = time + i as f64 / fps.unwrap_or(1) as f64;
                (
                    width,
                    self.rig.render_with(
                        src,
                        width,
                        orientation.apply(self.preview_rotation(pts)),
                        stitch,
                    ),
                )
            };
            emit(
                RgbImage::from_raw(rendered_width as u32, rendered_width as u32 / 2, rgb)
                    .context("invalid rendered frame size")?,
            )
        })?;
        Ok(())
    }
    fn write_outputs(
        &self,
        dir: &Path,
        width: usize,
        correction: Stabilization,
        stitch: Stitch,
        progress: &mut impl FnMut(usize, usize),
    ) -> Result<()> {
        if self.photo {
            let mut file = File::create_new(dir.join("panorama.jpg"))?;
            self.decode(0., self.side, None, true, |_, src| {
                spherical::photo(
                    &mut file,
                    &jpeg(&self.frame(src, width, 0, correction, stitch), width, 96)?,
                    width,
                )
            })?;
        } else {
            let output = dir.join("panorama.mp4");
            let mut cmd = ffmpeg();
            let vaapi = self.encoder() == "hevc_vaapi";
            if vaapi {
                cmd.arg("-vaapi_device").arg(vaapi_device());
            }
            cmd.args([
                "-f",
                "rawvideo",
                "-pix_fmt",
                "rgb24",
                "-s",
                &format!("{width}x{}", width / 2),
                "-framerate",
                &self.rate,
                "-i",
                "pipe:0",
                "-i",
            ])
            .arg(&self.path)
            .args([
                "-map",
                "0:v:0",
                "-map",
                "1:a?",
                "-map_metadata",
                "-1",
                "-c:a",
                "copy",
            ]);
            cmd.args(["-c:v", self.encoder()]);
            if vaapi {
                // Keep the native hev1 tag. Forcing hvc1 corrupts VA-API output on FFmpeg 9.
                cmd.args(["-rc_mode", "CQP", "-qp", "20"]);
            } else if self.hardware {
                // The hardware H.264 encoder rejects the X5's 5760×2880 output.
                cmd.args([
                    "-allow_sw",
                    "0",
                    "-tag:v",
                    "hvc1",
                    "-q:v",
                    "72",
                    "-pix_fmt",
                    "nv12",
                ]);
            } else {
                cmd.args(["-preset", "fast", "-crf", "18", "-pix_fmt", "yuv420p"]);
            }
            cmd.args([
                "-vf",
                if vaapi {
                    "scale=out_color_matrix=bt709,format=nv12,hwupload"
                } else {
                    "scale=out_color_matrix=bt709"
                },
                "-colorspace",
                "bt709",
            ])
            .arg(&output)
            .stdin(Stdio::piped());
            let mut encoder = Process::start(&mut cmd)?;
            let mut pipe = encoder.0.stdin.take().unwrap();
            let count = self.decode(0., self.side, None, false, |i, src| {
                pipe.write_all(&self.frame(src, width, i, correction, stitch))?;
                if i + 1 < self.count {
                    progress(i + 1, self.count);
                }
                Ok(())
            })?;
            drop(pipe);
            encoder.finish()?;
            if count != self.count {
                bail!("expected {} frames, got {count}", self.count);
            }
            spherical::video(&output)?;
        }
        if let Ok((motion, timeline)) = &self.sensors {
            timeline.csv(motion, File::create_new(dir.join("frames.csv"))?)?;
            motion.csv(File::create_new(dir.join("motion.csv"))?)?;
        }
        let offset = correction.active_offset();
        let mut manifest = json!({
            "projection":"equirectangular", "width":width, "height":width/2,
            "stitch":stitch.name(),
            "orientation_applied":matches!(correction.mode, Orientation::Full | Orientation::Horizon), "source":inspect(&self.path)?,
            "stabilization_offset":{"roll_deg":offset.roll as f64/10., "pitch_deg":offset.pitch as f64/10.,
                "yaw_deg":offset.yaw as f64/10.},
            "orientation_mode":match correction.mode {
                Orientation::Horizon => "horizon",
                Orientation::Full => "full",
                _ => "camera",
            },
            "encoder":self.encoder(),
            "orientation":{"order":"wxyz","direction":"camera_to_world","axes":"right,up,back",
                "method":"inertial estimate","heading":"relative to first frame"}
        });
        if let Err(reason) = &self.sensors {
            manifest["orientation"] = Json::Null;
            manifest["motion_unavailable"] = json!(reason);
        }
        if let Some(back) = &self.companion {
            manifest["source"]["lens_files"] = json!(
                [&self.path, back].map(|p| p.file_name().unwrap_or_default().to_string_lossy())
            );
            manifest["source"]["companion_streams"] = probe(back)?;
        }
        if self.adjustments != Default::default() {
            let [
                exposure,
                contrast,
                highlights,
                shadows,
                vibrance,
                saturation,
                warmth,
                tint,
            ] = self.adjustments.0;
            manifest["adjustments"] = json!({
                "exposure_ev": f64::from(exposure)/50., "contrast": contrast, "highlights": highlights,
                "shadows": shadows, "vibrance": vibrance, "saturation": saturation, "warmth": warmth, "tint": tint
            });
        }
        serde_json::to_writer_pretty(File::create_new(dir.join("metadata.json"))?, &manifest)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "requires X5_PHOTO and FFmpeg"]
    fn adjusted_panorama_records_and_applies_color() -> Result<()> {
        let path = PathBuf::from(std::env::var_os("X5_PHOTO").context("missing X5_PHOTO")?);
        let root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../build")
            .join(format!("color-test-{}", std::process::id()));
        let dir = export_with_options(
            &path,
            &root,
            Orientation::Full,
            Stitch::Feather,
            ExportOptions {
                width: Some(512),
                hardware: false,
                adjustments: crate::color::Adjustments([25, 0, 0, 0, 0, -100, 0, 0]),
            },
            |_, _| {},
        )?;
        let metadata: Json = serde_json::from_reader(File::open(dir.join("metadata.json"))?)?;
        assert_eq!(metadata["adjustments"]["exposure_ev"], 0.5);
        assert_eq!(metadata["adjustments"]["saturation"], -100);
        let image = image::open(dir.join("panorama.jpg"))?.to_rgb8();
        assert!(image.pixels().any(|p| p[0] > 100));
        assert!(
            image
                .pixels()
                .all(|p| p[0].abs_diff(p[1]) <= 2 && p[0].abs_diff(p[2]) <= 2)
        );
        fs::remove_dir_all(root)?;
        Ok(())
    }

    #[test]
    #[ignore = "requires X5_PHOTO and FFmpeg"]
    fn heading_trim_rotates_export_and_preserves_recorded_motion() -> Result<()> {
        let path = PathBuf::from(std::env::var_os("X5_PHOTO").context("missing X5_PHOTO")?);
        let root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../build")
            .join(format!("angle-test-{}", std::process::id()));
        fs::create_dir(&root)?;
        let render = |yaw| {
            let mut correction = Stabilization::from(Orientation::Full);
            correction.offset.yaw = yaw;
            export_stitched(
                &path,
                &root.join(yaw.to_string()),
                Some(512),
                correction,
                Stitch::Feather,
                false,
                |_, _| {},
            )
        };
        let original = render(0)?;
        let turned = render(900)?;
        let metadata: Json = serde_json::from_reader(File::open(turned.join("metadata.json"))?)?;
        assert_eq!(metadata["stabilization_offset"]["yaw_deg"], 90.);
        for file in ["frames.csv", "motion.csv"] {
            assert!(fs::read(original.join(file))? == fs::read(turned.join(file))?);
        }
        let a = image::open(original.join("panorama.jpg"))?.to_rgb8();
        let b = image::open(turned.join("panorama.jpg"))?.to_rgb8();
        // A quarter turn moves the original right-hand view to the center.
        let error: u64 = b
            .enumerate_pixels()
            .map(|(x, y, pixel)| {
                let expected = a.get_pixel((x + 128) % 512, y);
                (0..3)
                    .map(|i| pixel[i].abs_diff(expected[i]) as u64)
                    .sum::<u64>()
            })
            .sum();
        assert_ne!(a, b);
        assert!(error < b.as_raw().len() as u64);
        fs::remove_dir_all(root)?;
        Ok(())
    }

    #[test]
    fn lens_tracks_must_match_before_decoding() {
        let track = json!({"codec_name":"h264", "width":2880,"height":2880,
                           "r_frame_rate":"30000/1001","duration":"1.001","nb_frames":"30"});
        let (_, fps, n) = check_tracks(&track, &track, true).unwrap();
        assert_eq!((fps, n), (30000. / 1001., 30));
        for (field, value) in [
            ("width", json!(2800)),
            ("height", json!(2800)),
            ("codec_name", json!("hevc")),
            ("duration", json!("1.034")),
            ("r_frame_rate", json!("30/1")),
            ("nb_frames", json!("29")),
        ] {
            let mut other = track.clone();
            other[field] = value;
            assert!(check_tracks(&track, &other, true).is_err(), "{field}");
        }
        let mut hevc = track;
        hevc["codec_name"] = json!("hevc");
        check_tracks(&hevc, &hevc, false).unwrap();
    }

    #[test]
    fn raw_pairs_cannot_be_exported_as_spherical_panoramas() {
        let err = export_oriented(
            Path::new("unused.insv"),
            Path::new("unused"),
            None,
            Orientation::Raw,
            false,
            |_, _| panic!(),
        )
        .unwrap_err();
        assert!(err.to_string().contains("lens pair"));
    }
}
