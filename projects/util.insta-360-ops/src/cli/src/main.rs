mod doctor;
mod gps;

use anyhow::{Result, ensure};
use clap::{
    Args, Parser, Subcommand,
    builder::{PossibleValuesParser, TypedValueParser},
};
use image::{RgbImage, codecs::jpeg::JpegEncoder};
use insta360_core::{media, motion, stitch::Stitch, trailer::Trailer};
use std::{
    io::{self, Write},
    path::PathBuf,
};

#[derive(Parser)]
#[command(
    name = "insta360",
    about = "Inspect, stitch and export Insta360 photos and videos",
    after_help = "Viewer: just insta360 view [FILE]  (macOS, GPUI)"
)]
struct Cli {
    #[command(subcommand)]
    command: Action,
}
#[derive(Args)]
struct Frame {
    file: PathBuf,
    #[arg(long,default_value_t=2048,value_parser=width)]
    width: usize,
    #[arg(long, default_value_t = 0.)]
    time: f64,
}
fn width(s: &str) -> Result<usize, String> {
    match s.parse::<usize>() {
        Ok(w) if (128..=11904).contains(&w) && w % 4 == 0 => Ok(w),
        _ => Err("use a multiple of four between 128 and 11904".into()),
    }
}

const STITCHES: [Stitch; 5] = [
    Stitch::Feather,
    Stitch::OpticalFlow,
    Stitch::HardCut,
    Stitch::NoFill,
    Stitch::NoFillSoft,
];

fn stitch_parser() -> impl TypedValueParser<Value = Stitch> {
    PossibleValuesParser::new(STITCHES.map(Stitch::name)).map(|name| {
        STITCHES
            .into_iter()
            .find(|s| s.name() == name)
            .expect("validated stitch method")
    })
}

#[derive(Subcommand)]
enum Action {
    /// Read or edit GPS coordinates embedded in X5 shots.
    #[command(subcommand)]
    Gps(gps::Command),
    /// Check X5 DCIM indexes, camera files and proxy pairings without writing to the card.
    Doctor {
        dcim: PathBuf,
        /// Emit a structured report, including any findings, on stdout.
        #[arg(long)]
        json: bool,
    },
    /// Describe media tracks, trailer records and protobuf fields as JSON.
    Inspect { file: PathBuf },
    /// Write one original trailer record as binary to stdout.
    Extract { file: PathBuf, id: u8 },
    /// Write timestamped IMU channels and estimated orientation as CSV.
    Motion { file: PathBuf },
    /// Write the camera preview as JPEG at time zero, or render a requested frame.
    Preview {
        #[command(flatten)]
        frame: Frame,
        #[arg(long)]
        render: bool,
    },
    /// Stream silent stitched motion JPEG to stdout.
    Stream {
        #[command(flatten)]
        frame: Frame,
        #[arg(long,default_value_t=12,value_parser=clap::value_parser!(u32).range(1..=60))]
        fps: u32,
    },
    /// Export each dual-lens source into a new directory with a motion CSV and metadata.
    Export {
        #[arg(required = true)]
        files: Vec<PathBuf>,
        #[arg(short, long)]
        out: PathBuf,
        /// Panorama width. Defaults to the combined lens width.
        #[arg(long,value_parser=width)]
        width: Option<usize>,
        /// Keep the camera orientation in the pixels.
        #[arg(long)]
        camera_frame: bool,
        /// Level roll and pitch while following horizontal camera turns.
        #[arg(long, conflicts_with = "camera_frame")]
        horizon_locked: bool,
        /// Select how to join the overlapping lens images.
        #[arg(long, default_value = "feather", value_parser = stitch_parser())]
        stitch: Stitch,
        /// Use VideoToolbox (macOS) or VA-API (Linux) for HEVC input and output. Photos are unchanged.
        #[arg(long)]
        hardware: bool,
    },
}
fn write_jpeg(out: &mut impl Write, frame: RgbImage, quality: u8) -> Result<()> {
    JpegEncoder::new_with_quality(&mut *out, quality).encode_image(&frame)?;
    out.flush()?;
    Ok(())
}

fn main() -> Result<()> {
    run(Cli::parse().command)
}

fn run(action: Action) -> Result<()> {
    let mut out = io::stdout().lock();
    match action {
        Action::Gps(command) => command.run(&mut out)?,
        Action::Doctor { dcim, json } => doctor::check(&dcim, json, &mut out)?,
        Action::Inspect { file } => {
            serde_json::to_writer_pretty(&mut out, &media::inspect(&file.canonicalize()?)?)?;
            writeln!(out)?;
        }
        Action::Extract { file, id } => {
            out.write_all(&Trailer::read(&file)?.payload(&file, id)?)?
        }
        Action::Motion { file } => motion::load(&file)?.csv(out)?,
        Action::Preview { frame, render } => {
            if !render && frame.time == 0. {
                write_jpeg(&mut out, media::poster(&frame.file, frame.width)?, 90)?;
            } else {
                media::Source::open(&frame.file.canonicalize()?)?.preview_frames(
                    frame.width,
                    frame.time,
                    None,
                    |rgb| write_jpeg(&mut out, rgb, 88),
                )?;
            }
        }
        Action::Stream { frame, fps } => media::Source::open(&frame.file.canonicalize()?)?
            .preview_frames(frame.width, frame.time, Some(fps), |rgb| {
                write_jpeg(&mut out, rgb, 88)
            })?,
        Action::Export {
            files,
            out,
            width,
            camera_frame,
            horizon_locked,
            stitch,
            hardware,
        } => {
            let orientation = if horizon_locked {
                motion::Orientation::Horizon
            } else if camera_frame {
                motion::Orientation::Stitched
            } else {
                motion::Orientation::Full
            };
            let mut failed = 0;
            let mut seen = std::collections::HashSet::new();
            for path in files {
                let primary = insta360_core::pair::primary(&path);
                if !seen.insert(primary.canonicalize().unwrap_or(primary)) {
                    continue;
                }
                let progress = |done, total| {
                    if done == total && total > 1 {
                        eprintln!("\rDecoded {total} frames");
                    } else if done < total && done % 100 == 1 {
                        eprint!("\rFrame {done} / {total}");
                    }
                };
                let result = media::export_stitched(
                    &path,
                    &out,
                    width,
                    orientation,
                    stitch,
                    hardware,
                    progress,
                );
                match result {
                    Ok(dir) => eprintln!("Saved {}", dir.display()),
                    Err(e) => {
                        eprintln!("{}: {e:#}", path.display());
                        failed += 1;
                    }
                }
            }
            ensure!(failed == 0, "{failed} export(s) failed");
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn export_accepts_independent_stitch_and_orientation_options() {
        let options = ["insta360", "export", "clip.insv", "--out", "panoramas"];
        let action = Cli::try_parse_from(options).unwrap().command;
        assert!(matches!(
            action,
            Action::Export {
                stitch: Stitch::Feather,
                ..
            }
        ));
        for method in STITCHES {
            let args = options
                .into_iter()
                .chain(["--horizon-locked", "--stitch", method.name()]);
            let action = Cli::try_parse_from(args).unwrap().command;
            assert!(
                matches!(action, Action::Export { stitch, horizon_locked: true, .. } if stitch == method)
            );
        }
        assert!(Cli::try_parse_from(options.into_iter().chain(["--stitch", "invalid"])).is_err());
    }

    #[test]
    #[ignore = "requires FFmpeg with libx264"]
    fn batch_exports_a_split_x3_shot_once_in_lens_order() -> Result<()> {
        let root = tempfile::tempdir_in(concat!(env!("CARGO_MANIFEST_DIR"), "/../../build"))?;
        let front = root.path().join("VID_20240102_123456_00_007.insv");
        let rear = front.with_file_name("VID_20240102_123456_10_007.insv");
        let out = root.path().join("out");
        let lens = |file: &PathBuf, color: &str| -> Result<()> {
            let status = std::process::Command::new("ffmpeg")
                .args([
                    "-v",
                    "error",
                    "-f",
                    "lavfi",
                    "-i",
                    &format!("color={color}:s=128x128:d=1:r=4"),
                    "-c:v",
                    "libx264",
                    "-f",
                    "mp4",
                ])
                .arg(file)
                .status()?;
            ensure!(status.success(), "cannot create test lens");
            Ok(())
        };
        lens(&front, "red")?;
        let add_trailer = |path: &PathBuf, model: u8, order: Option<u8>| -> Result<()> {
            // Synthetic v3 primary, with calibration but no motion or exposure data.
            let mut meta = b"\x12\x0bInsta360 X3\xda\x01\x08\x08d\x10d\x18d\x20d\xb2\x03".to_vec();
            let calibration = b"2_2_57_57_50_50_0_0_90_0_0_0_0_0_0_0_0_200_100_0_2_57_57_150_50_0_0_90_0_0_0_0_0_0_0_0_200_100_0_0";
            meta.push(calibration.len() as u8);
            meta.extend(calibration);
            meta[12] = model;
            if let Some(order) = order {
                meta.extend([0x80, 5, order]);
            }
            let size = meta.len() as u32;
            meta.extend([0, 1]);
            meta.extend(size.to_le_bytes());
            meta.extend([0; 32]);
            meta.extend((size + 78).to_le_bytes());
            meta.extend(3u32.to_le_bytes());
            meta.extend(b"8db42d694ccc418790edff439fe026bf");
            std::fs::OpenOptions::new()
                .append(true)
                .open(path)?
                .write_all(&meta)?;
            Ok(())
        };
        add_trailer(&front, b'3', None)?;
        assert!(insta360_core::pair::validate(&front, &rear).is_err());
        lens(&rear, "blue")?;
        let source = media::Source::open(&rear)?;
        assert_eq!(source.duration(), 1.);
        assert!(!source.has_motion());
        assert!(source.preview_frames(256, 0., None, |_| Ok(())).is_err());
        source.preview_frames_oriented(256, 0.5, None, motion::Orientation::Raw, |frame| {
            assert!(frame.get_pixel(64, 64)[0] > 240 && frame.get_pixel(192, 64)[2] > 240);
            Ok(())
        })?;
        // A blue marker in stream 10 must face forward in all three layouts.
        let check_forward = |source: &media::Source| {
            source.preview_frames_oriented(256, 0.5, None, motion::Orientation::Stitched, |frame| {
                assert!(frame.get_pixel(128, 64)[2] > 240 && frame.get_pixel(0, 64)[0] > 240);
                Ok(())
            })
        };
        check_forward(&source)?;
        for (order, first, second) in [(1, &rear, &front), (2, &front, &rear)] {
            let clip = root.path().join(format!("x4-{order}.insv"));
            let status = std::process::Command::new("ffmpeg")
                .args(["-v", "error", "-i"])
                .arg(first)
                .arg("-i")
                .arg(second)
                .args(["-map", "0:v", "-map", "1:v", "-c", "copy", "-f", "mp4"])
                .arg(&clip)
                .status()?;
            ensure!(status.success(), "cannot create X4 test tracks");
            add_trailer(&clip, b'4', Some(order))?;
            check_forward(&media::Source::open(&clip)?)?;
        }
        run(Action::Export {
            files: vec![rear, front.clone()],
            out: out.clone(),
            width: Some(256),
            camera_frame: true,
            horizon_locked: false,
            hardware: false,
            stitch: Stitch::Feather,
        })?;
        assert_eq!(std::fs::read_dir(&out)?.count(), 1);
        let folder = out.join(front.file_stem().unwrap());
        assert!(folder.join("panorama.mp4").is_file());
        assert!(!folder.join("motion.csv").exists());
        let metadata: serde_json::Value =
            serde_json::from_slice(&std::fs::read(folder.join("metadata.json"))?)?;
        assert_eq!(metadata["orientation_applied"], false);
        assert!(metadata["motion_unavailable"].is_string());
        assert_eq!(
            metadata["source"]["lens_files"][1],
            "VID_20240102_123456_10_007.insv"
        );
        Ok(())
    }

    #[test]
    #[ignore = "requires FFmpeg and an X5_PHOTO with visible details near the seam"]
    fn export_records_and_applies_each_stitch_method() -> Result<()> {
        let photo = PathBuf::from(std::env::var_os("X5_PHOTO").expect("X5_PHOTO"));
        let output = tempfile::tempdir_in(concat!(env!("CARGO_MANIFEST_DIR"), "/../../build"))?;
        let mut exports = Vec::new();
        for method in STITCHES {
            let out = output.path().join(method.name());
            let args = [
                "insta360",
                "export",
                "--width",
                "1024",
                "--camera-frame",
                "--stitch",
                method.name(),
                "--out",
            ];
            let cli = Cli::try_parse_from(
                args.map(std::ffi::OsStr::new)
                    .into_iter()
                    .chain([out.as_os_str(), photo.as_os_str()]),
            )?;
            run(cli.command)?;
            let folder = out.join(photo.file_stem().unwrap());
            let metadata: serde_json::Value =
                serde_json::from_slice(&std::fs::read(folder.join("metadata.json"))?)?;
            assert_eq!(metadata["orientation_mode"], "camera");
            assert_eq!(metadata["stitch"], method.name());
            let pixels = image::open(folder.join("panorama.jpg"))?.into_rgb8();
            assert_eq!(pixels.dimensions(), (1024, 512));
            assert!(
                !exports.contains(&pixels),
                "{} yielded duplicate pixels",
                method.name()
            );
            exports.push(pixels);
        }
        Ok(())
    }
}
