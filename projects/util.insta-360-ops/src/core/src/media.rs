use crate::{
    motion::{self, Orientation, Stabilization},
    spherical,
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
                && fields(&bytes)?.contains(&(62, Value::Varint(1))) =>
            {
                samples = json!(record.length / 20);
            }
            4 if record.length.is_multiple_of(16) => exposures = json!(record.length / 16),
            _ => {}
        }
    }
    Ok(json!({
        "trailer":trailer, "metadata":metadata,
        "preview":preview,"raw_imu_samples":samples,"exposure_samples":exposures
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
/// Decode the embedded equirectangular NV12 poster without running FFmpeg.
pub fn poster(path: &Path, width: usize) -> Result<RgbImage> {
    ensure!(width >= 2, "invalid poster width");
    let b = Trailer::read(path)?.payload(path, 2)?;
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
        "expected an X5 panorama preview"
    );
    let nv12 = &b[40..];
    let mut rgb = vec![0; w * h * 3];
    for (i, p) in rgb.chunks_exact_mut(3).enumerate() {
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

/// Request Apple VideoToolbox for HEVC decoding and encoding. Lens projection and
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
    source.hardware = hardware && !source.photo;
    source.adjustments = adjustments;
    ensure!(
        !source.hardware || cfg!(target_os = "macos"),
        "VideoToolbox exports require macOS"
    );
    let width = width.unwrap_or(source.side * 2);
    check_width(width)?;
    let dir = parent.join(file.file_stem().context("missing file name")?);
    fs::create_dir_all(parent)?;
    fs::create_dir(&dir)
        .with_context(|| format!("cannot create {} (never overwrite)", dir.display()))?;
    let marker = dir.join(".incomplete");
    File::create_new(&marker)?;
    progress(0, source.count);
    let outputs = source.write_outputs(&dir, width, correction, stitch, &mut progress);
    if source.hardware {
        outputs.context("VideoToolbox HEVC export failed. Check FFmpeg and hardware support, or retry without --hardware in another output directory")?;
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

pub struct Source<'a> {
    path: &'a Path,
    rig: Rig,
    motion: motion::Motion,
    photo: bool,
    hardware: bool,
    adjustments: crate::color::Adjustments,
    pub side: usize,
    rate: String,
    timeline: crate::timing::Timeline,
    count: usize,
}
impl<'a> Source<'a> {
    pub fn open(path: &'a Path) -> Result<Self> {
        let streams = probe(path)?;
        let video: Vec<_> = streams
            .as_array()
            .context("missing streams")?
            .iter()
            .filter(|s| s["codec_type"] == "video")
            .collect();
        let first = *video.first().context("no visual stream")?;
        let side = first["height"].as_u64().context("missing dimensions")? as usize;
        ensure!((64..=8192).contains(&side), "unsupported lens dimensions");
        let photo =
            video.len() == 1 && first["codec_name"] == "mjpeg" && first["width"] == 2 * side;
        let trailer = Trailer::read(path)?;
        let meta = trailer.payload(path, 1)?;
        let mut rate = String::new();
        let mut fps = 1.;
        let mut count = 1;
        if !photo {
            ensure!(
                video.len() == 2
                    && video.iter().all(|v| v["codec_name"] == "hevc"
                        && v["width"] == side
                        && v["height"] == side
                        && v["r_frame_rate"] == first["r_frame_rate"]
                        && v["nb_frames"] == first["nb_frames"]),
                "expected matched dual HEVC tracks or a dual-fisheye JPEG"
            );
            ensure!(
                fields(&meta)?.contains(&(80, Value::Varint(1))),
                "unsupported lens order"
            );
            rate = first["r_frame_rate"]
                .as_str()
                .context("no frame rate")?
                .to_string();
            let (n, d) = rate.split_once('/').context("invalid frame rate")?;
            fps = n.parse::<f64>()? / d.parse::<f64>()?;
            ensure!(fps.is_finite() && fps > 0., "invalid frame rate");
            count = first["nb_frames"]
                .as_str()
                .context("no frame count")?
                .parse()?;
        }
        Ok(Self {
            path,
            rig: Rig::new(&meta, photo)?,
            motion: motion::load(path)?,
            photo,
            hardware: false,
            adjustments: Default::default(),
            side,
            rate,
            timeline: crate::timing::Timeline::new(
                &meta,
                &if photo {
                    vec![]
                } else {
                    trailer.payload(path, 4)?
                },
                count,
                fps,
            )?,
            count,
        })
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
        if start > 0. {
            cmd.arg("-ss").arg(start.to_string());
        }
        if self.photo {
            cmd.args(["-f", "jpeg_pipe"]);
        } else if self.hardware {
            cmd.args(["-hwaccel", "videotoolbox"]);
        }
        cmd.args(["-noautorotate", "-protocol_whitelist", "file,pipe", "-i"])
            .arg(self.path);
        let scale = format!("scale={}:{}:flags=bilinear", side * 2, side);
        if self.photo {
            cmd.args(["-vf", &scale]);
        } else {
            let rate = fps.map(|f| format!("fps={f},")).unwrap_or_default();
            cmd.args([
                "-filter_complex",
                &format!("[0:v:0][0:v:1]hstack=shortest=1,{rate}{scale}"),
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
        seconds: f64,
        correction: Stabilization,
        stitch: Stitch,
    ) -> Vec<u8> {
        let rotation = correction.apply(self.motion.rotation(seconds));
        let mut rgb = self.rig.render_with(src, width, rotation, stitch);
        self.adjustments.apply_rgb(&mut rgb);
        rgb
    }
    /// World-to-camera rotation at the same presentation time used by preview_frames_with.
    pub fn preview_rotation(&self, pts: f64) -> [[f64; 3]; 3] {
        self.motion.rotation(self.timeline.preview_time(pts))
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
                    &jpeg(&self.frame(src, width, 0., correction, stitch), width, 96)?,
                    width,
                )
            })?;
        } else {
            let output = dir.join("panorama.mp4");
            let mut cmd = ffmpeg();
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
            .arg(self.path)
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
            if self.hardware {
                // The hardware H.264 encoder rejects the X5's 5760×2880 output.
                cmd.args([
                    "-c:v",
                    "hevc_videotoolbox",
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
                cmd.args([
                    "-c:v", "libx264", "-preset", "fast", "-crf", "18", "-pix_fmt", "yuv420p",
                ]);
            }
            cmd.args([
                "-vf",
                "scale=out_color_matrix=bt709",
                "-colorspace",
                "bt709",
            ])
            .arg(&output)
            .stdin(Stdio::piped());
            let mut encoder = Process::start(&mut cmd)?;
            let mut pipe = encoder.0.stdin.take().unwrap();
            let count = self.decode(0., self.side, None, false, |i, src| {
                pipe.write_all(&self.frame(
                    src,
                    width,
                    self.timeline.seconds(i),
                    correction,
                    stitch,
                ))?;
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
        self.timeline
            .csv(&self.motion, File::create_new(dir.join("frames.csv"))?)?;
        self.motion.csv(File::create_new(dir.join("motion.csv"))?)?;
        let offset = correction.active_offset();
        let mut manifest = json!({
            "projection":"equirectangular", "width":width, "height":width/2,
            "stitch":stitch.name(),
            "orientation_applied":matches!(correction.mode, Orientation::Full | Orientation::Horizon), "source":inspect(self.path)?,
            "stabilization_offset":{"roll_deg":offset.roll as f64/10., "pitch_deg":offset.pitch as f64/10.,
                "yaw_deg":offset.yaw as f64/10.},
            "orientation_mode":match correction.mode {
                Orientation::Horizon => "horizon",
                Orientation::Full => "full",
                _ => "camera",
            },
            "encoder":if self.photo {"jpeg"} else if self.hardware {"hevc_videotoolbox"} else {"libx264"},
            "orientation":{"order":"wxyz","direction":"camera_to_world","axes":"right,up,back",
                "method":"inertial estimate","heading":"relative to first frame"}
        });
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
