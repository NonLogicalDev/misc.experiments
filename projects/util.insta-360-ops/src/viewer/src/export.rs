//! Exports run independently of the open document. A new directory or file
//! is required so the viewer never replaces a camera original.
use crate::{Viewer, renderer::Request};
use anyhow::{Context as _, Result, ensure};
use gpui::{Context, PathPromptOptions};
use image::{RgbImage, codecs::jpeg::JpegEncoder};
use std::{
    fs::File,
    io::{BufWriter, Write},
    path::PathBuf,
    thread,
};

#[derive(Clone, Copy, PartialEq)]
pub enum Format {
    View((u32, u32)),
    Panorama,
    Hevc,
}

#[derive(Default)]
pub enum Status {
    #[default]
    Idle,
    Busy(String),
    Saved(PathBuf),
    Error(String),
}

fn save(path: PathBuf, image: RgbImage) -> Result<PathBuf> {
    ensure!(
        path.extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("jpg") || e.eq_ignore_ascii_case("jpeg")),
        "Choose a .jpg or .jpeg name"
    );
    let mut out = BufWriter::new(File::create_new(&path).context("Choose a new filename")?);
    JpegEncoder::new_with_quality(&mut out, 96).encode_image(&image)?;
    out.flush()?;
    Ok(path)
}

impl Viewer {
    pub fn export_media(&mut self, format: Format, cx: &mut Context<Self>) {
        let Some(file) = self.path.clone() else {
            return;
        };
        if self.image.is_none() || matches!(self.export, Status::Busy(_)) {
            return;
        }
        if self.playing {
            self.toggle(cx);
        }
        self.panel = None;
        self.export = Status::Busy("Choosing destination…".into());
        cx.notify();
        let (tx, rx) = async_channel::unbounded();
        if let Format::View(size) = format {
            let (result, image) = async_channel::bounded(1);
            let _ = self
                .requests
                .send(Request::Capture(self.epoch, size, result));
            let name = format!(
                "{}-view.jpg",
                file.file_stem().unwrap_or_default().to_string_lossy()
            );
            let dir = PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join("Pictures");
            let choice = cx.prompt_for_new_path(&dir, Some(&name));
            cx.spawn(async move |_, _| match choice.await {
                Ok(Ok(Some(path))) => {
                    thread::spawn(move || {
                        let result = image
                            .recv_blocking()
                            .context("Renderer stopped")
                            .and_then(|image| save(path, image?));
                        let _ = tx.try_send(finish(result));
                    });
                }
                Ok(Err(e)) => {
                    let _ = tx.try_send(Status::Error(e.to_string()));
                }
                _ => {
                    let _ = tx.try_send(Status::Idle);
                }
            })
            .detach();
        } else {
            let orientation = self.correction();
            let stitch = self.view.stitch;
            let adjustments = self.effective_adjustments();
            let choice = cx.prompt_for_paths(PathPromptOptions {
                files: false,
                directories: true,
                multiple: false,
                prompt: Some("Export here".into()),
            });
            cx.spawn(async move |_, _| match choice.await {
                Ok(Ok(Some(paths))) if !paths.is_empty() => {
                    thread::spawn(move || {
                        let mut last = None;
                        let _ = tx.try_send(Status::Busy("Preparing 360° export…".into()));
                        let result = insta360_core::media::export_with_options(
                            &file,
                            &paths[0],
                            orientation,
                            stitch,
                            insta360_core::media::ExportOptions {
                                width: None,
                                hardware: format == Format::Hevc,
                                adjustments,
                            },
                            |done: usize, total: usize| {
                                let percent = done * 100 / total.max(1);
                                if last != Some(percent) {
                                    let _ = tx.try_send(Status::Busy(format!(
                                        "Exporting 360°   {percent}%"
                                    )));
                                    last = Some(percent);
                                }
                            },
                        );
                        let _ = tx.try_send(finish(result));
                    });
                }
                Ok(Err(e)) => {
                    let _ = tx.try_send(Status::Error(e.to_string()));
                }
                _ => {
                    let _ = tx.try_send(Status::Idle);
                }
            })
            .detach();
        }
        cx.spawn(async move |this, cx| {
            while let Ok(status) = rx.recv().await {
                if this
                    .update(cx, |this, cx| {
                        this.export = status;
                        cx.notify();
                    })
                    .is_err()
                {
                    break;
                }
            }
        })
        .detach();
    }
}

fn finish(result: Result<PathBuf>) -> Status {
    match result {
        Ok(path) => Status::Saved(path),
        Err(e) => Status::Error(format!("{e:#}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn view_export_is_a_jpeg_and_never_overwrites() {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../build");
        let path = dir.join(format!("snapshot-{}.jpg", std::process::id()));
        let frame = RgbImage::new(200, 120);
        save(path.clone(), frame.clone()).unwrap();
        assert!(save(path.clone(), frame).is_err());
        assert_eq!(image::image_dimensions(&path).unwrap(), (200, 120));
        std::fs::remove_file(path).unwrap();
    }
}
