//! File information is independent of playback and of the current projection.
use super::{ACCENT, DARK, FG, MUTED, icon, label, row, tool};
use crate::{Viewer, media::is_video};
use gpui::{Context, Div, FontWeight, ScrollHandle, Task, div, prelude::*, px, rgb};
use insta360_core::{gps, media};
use serde_json::Value;
use std::{fs::File, path::Path};

pub(super) const WIDTH: f32 = 276.;

#[derive(Default)]
pub(crate) struct Inspector {
    pub(super) visible: bool,
    sections: Vec<Section>,
    loading: Option<Task<()>>,
    scroll: ScrollHandle,
    pub(super) map: super::map::Map,
}

struct Section {
    title: &'static str,
    location: Option<gps::Location>,
    rows: Vec<(&'static str, String)>,
}

impl Section {
    fn new(title: &'static str) -> Self {
        Self {
            title,
            location: None,
            rows: Vec::new(),
        }
    }

    fn add(&mut self, name: &'static str, value: impl ToString) {
        let value = value.to_string();
        if !value.trim().is_empty() {
            self.rows.push((name, value));
        }
    }
}

fn camera_time(stamp: u64) -> Option<String> {
    // ExtraMetadata stores the camera clock as YYYYMMDDhhmmss, without a zone.
    let s = stamp.to_string();
    (s.len() == 14).then(|| {
        format!(
            "{}-{}-{}   {}:{}:{}",
            &s[..4],
            &s[4..6],
            &s[6..8],
            &s[8..10],
            &s[10..12],
            &s[12..]
        )
    })
}

fn camera(info: &Value) -> Section {
    let mut section = Section::new("Capture");
    let field = |name: &str| {
        info["metadata"]
            .as_array()?
            .iter()
            .find(|m| m["name"] == name)
            .map(|m| &m["value"])
    };
    if let Some(model) = field("camera_type").and_then(Value::as_str) {
        section.add("Camera", model);
    }
    if let Some(time) = field("creation_time")
        .and_then(Value::as_u64)
        .and_then(camera_time)
    {
        section.add("Taken", time);
    }
    if let Some(profile) = field("gamma_mode").and_then(Value::as_str) {
        section.add("Profile", profile);
    }
    if let Some(version) = field("fw_version").and_then(Value::as_str) {
        section.add("Firmware", version);
    }
    section
}

fn streams(tracks: &[Value], video: bool) -> Section {
    let mut section = Section::new(if video { "Video" } else { "Image" });
    let pictures: Vec<_> = tracks
        .iter()
        .filter(|s| s["codec_type"] == "video")
        .collect();
    if let Some(first) = pictures.first() {
        if let Some(codec) = first["codec_name"].as_str() {
            section.add(
                "Codec",
                if !video && codec == "mjpeg" {
                    "JPEG".into()
                } else {
                    codec.to_uppercase()
                },
            );
        }
        if let (Some(w), Some(h)) = (first["width"].as_u64(), first["height"].as_u64()) {
            if pictures.len() == 2 && pictures[1]["width"] == w && pictures[1]["height"] == h {
                section.add("Tracks", format!("2 × {w} × {h}"));
            } else {
                section.add("Dimensions", format!("{w} × {h}"));
            }
        }
        if video {
            if let Some(seconds) = first["duration"]
                .as_str()
                .and_then(|s| s.parse::<f64>().ok())
                .filter(|s| s.is_finite() && *s >= 0.)
            {
                section.add("Duration", super::clock(seconds));
            }
            if let Some((a, b)) = first["r_frame_rate"]
                .as_str()
                .and_then(|r| r.split_once('/'))
                && let (Ok(a), Ok(b)) = (a.parse::<u32>(), b.parse::<u32>())
                && a > 0
                && b > 0
            {
                section.add("Frame rate", format!("{:.2} fps", a as f64 / b as f64));
            }
            if let Some(n) = first["nb_frames"].as_str() {
                section.add("Frames", n);
            }
        }
        if let Some(space) = first["color_space"].as_str() {
            section.add("Color space", space.to_uppercase());
        }
        if let Some(format) = first["pix_fmt"].as_str() {
            section.add("Pixel format", format);
        }
    }
    for track in tracks.iter().filter(|s| s["codec_type"] == "audio") {
        let mut parts = Vec::new();
        if let Some(codec) = track["codec_name"].as_str() {
            parts.push(codec.to_uppercase());
        }
        if let Some(ch) = track["channels"].as_u64() {
            parts.push(format!("{ch} ch"));
        }
        if let Some(rate) = track["sample_rate"].as_str() {
            parts.push(format!("{rate} Hz"));
        }
        section.add("Audio", parts.join(" · "));
    }
    section
}

fn read(path: &Path) -> Vec<Section> {
    let mut file = Section::new("File");
    if let Some(ext) = path.extension() {
        file.add("Format", ext.to_string_lossy().to_uppercase());
    }
    if let Ok(stat) = path.metadata() {
        let mb = stat.len() as f64 / 1e6;
        file.add(
            "Size",
            if mb >= 1000. {
                format!("{:.2} GB", mb / 1000.)
            } else {
                format!("{mb:.2} MB")
            },
        );
    }
    let mut sections = Vec::new();
    // Keep file size and track details tied to the selected file. The X3
    // companion can lack the shot's camera trailer and location entirely.
    let primary = insta360_core::pair::primary(path);
    let info = media::camera_metadata(&primary).ok();
    if let Some(info) = &info {
        sections.push(camera(info));
    }
    match media::probe(path) {
        Ok(tracks) => sections.push(streams(
            tracks.as_array().map(Vec::as_slice).unwrap_or_default(),
            is_video(path),
        )),
        Err(_) => file.add("Media tracks", "Unavailable"),
    }
    let mut location = Section::new("Location");
    let standard = gps::Format::for_path(&primary).and_then(|f| f.read(&mut File::open(&primary)?));
    let camera = gps::CameraTag::read(&primary).ok();
    let fix = standard
        .ok()
        .flatten()
        .or_else(|| camera.as_ref()?.location);
    if let Some(fix) = fix {
        location.location = Some(fix);
        location.add("Latitude", format!("{:.6}°", fix.latitude));
        location.add("Longitude", format!("{:.6}°", fix.longitude));
        if let Some(alt) = fix.altitude {
            location.add("Altitude", format!("{alt:.1} m"));
        }
    } else {
        location.add("GPS", "No fix found");
    }
    if camera.is_some_and(|tag| tag.has_track) {
        location.add("GPS track", "Present");
    }
    sections.push(location);
    if let Some(info) = info {
        let mut sensors = Section::new("Camera data");
        if let Some(n) = info["raw_imu_samples"]
            .as_u64()
            .or_else(|| info["physical_imu_samples"].as_u64())
        {
            sensors.add("IMU samples", n);
        }
        if let Some(n) = info["exposure_samples"].as_u64() {
            sensors.add("Exposures", n);
        }
        if let (Some(w), Some(h)) = (
            info["preview"]["width"].as_u64(),
            info["preview"]["height"].as_u64(),
        ) {
            sensors.add("Preview", format!("{w} × {h}"));
        }
        if let Some(version) = info["trailer"]["version"].as_u64() {
            sensors.add("Trailer", format!("v{version}"));
        }
        sections.push(sensors);
    }
    sections.push(file);
    sections.retain(|s| !s.rows.is_empty());
    sections
}

impl Viewer {
    pub(crate) fn toggle_metadata(&mut self, cx: &mut Context<Self>) {
        if self.path.is_none() {
            return;
        }
        self.panel = None;
        self.clean = false;
        if self.adjust.visible {
            self.toggle_adjustments(cx);
        }
        self.metadata.visible = !self.metadata.visible;
        self.load_metadata(cx);
        cx.notify();
    }

    pub(crate) fn load_metadata(&mut self, cx: &mut Context<Self>) {
        self.metadata.loading = None;
        self.metadata.map.clear(cx);
        self.metadata.sections.clear();
        self.metadata.scroll = ScrollHandle::new();
        if !self.metadata.visible {
            return;
        }
        let Some(path) = self.path.clone() else {
            return;
        };
        self.metadata.loading = Some(cx.spawn(async move |view, cx| {
            let (path, data) = cx
                .background_executor()
                .spawn(async move {
                    let data = read(&path);
                    (path, data)
                })
                .await;
            let _ = view.update(cx, |this, cx| {
                if this.metadata.visible && this.path.as_ref() == Some(&path) {
                    if let Some(fix) = data.iter().find_map(|s| s.location) {
                        this.metadata.map.load(fix, cx);
                    }
                    this.metadata.sections = data;
                    this.metadata.loading = None;
                    cx.notify();
                }
            });
        }));
    }

    pub(super) fn metadata_sidebar(&self, cx: &mut Context<Self>) -> Div {
        let file = self.path.as_deref().unwrap();
        let name = file
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        let section = |group: &Section| {
            div()
                .flex_none()
                .flex()
                .flex_col()
                .py_3()
                .mx_3()
                .border_t_1()
                .border_color(rgb(0x33373f))
                .child(
                    div()
                        .mb_1()
                        .font_weight(FontWeight::SEMIBOLD)
                        .child(group.title),
                )
                .children(group.rows.iter().map(|(key, value)| {
                    row()
                        .h(px(22.))
                        .w_full()
                        .child(label(*key))
                        .child(div().flex_1().text_right().truncate().child(value.clone()))
                }))
                .when_some(group.location, |el, fix| {
                    el.child(self.metadata.map.preview(fix))
                })
        };
        div()
            .w(px(WIDTH))
            .h_full()
            .flex_none()
            .flex()
            .flex_col()
            .bg(rgb(DARK))
            .text_size(px(12.))
            .text_color(rgb(FG))
            .border_l_1()
            .border_color(rgb(0x121417))
            .child(
                row()
                    .pl_3()
                    .pr_2()
                    .h(px(39.))
                    .gap_2()
                    .child(icon("sidebar.right", 15., ACCENT))
                    .child(
                        div()
                            .text_size(px(13.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .child("Metadata"),
                    )
                    .child(div().flex_1())
                    .child(
                        tool("folder", "Show in Finder", false).on_click(cx.listener(
                            |this, _, _, cx| {
                                if let Some(file) = &this.path {
                                    cx.reveal_path(file);
                                }
                            },
                        )),
                    )
                    .child(
                        tool("xmark", "Close metadata  ·  I", false)
                            .on_click(cx.listener(|this, _, _, cx| this.toggle_metadata(cx))),
                    ),
            )
            .child(
                div()
                    .id("metadata")
                    .flex_1()
                    .min_h_0()
                    .overflow_y_scroll()
                    .track_scroll(&self.metadata.scroll)
                    .child(div().px_3().pb_3().text_color(rgb(MUTED)).child(name))
                    .when(self.metadata.loading.is_some(), |el| {
                        el.child(label("Reading metadata…").px_3())
                    })
                    .children(self.metadata.sections.iter().map(section))
                    .when(!self.quality.is_empty(), |el| {
                        el.child(section(&Section {
                            title: "Viewer",
                            location: None,
                            rows: vec![("Source", self.quality.clone())],
                        }))
                    }),
            )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn camera_clock_and_track_rates_are_distinct_from_filename_and_jpeg_defaults() {
        assert_eq!(
            camera_time(20261225142422).as_deref(),
            Some("2026-12-25   14:24:22")
        );
        assert_eq!(camera_time(0), None);
        let stream =
            json!({"codec_type":"video","width":2880,"height":2880,"r_frame_rate":"30000/1001"});
        let tracks = [stream.clone(), stream];
        let video = streams(&tracks, true);
        assert!(video.rows.contains(&("Frame rate", "29.97 fps".into())));
        assert!(video.rows.contains(&("Tracks", "2 × 2880 × 2880".into())));
        assert!(
            !streams(&tracks, false)
                .rows
                .iter()
                .any(|(k, _)| *k == "Frame rate")
        );
    }

    #[test]
    #[ignore = "requires an X5 photo, video and ffprobe"]
    fn reads_camera_and_media_sections_from_originals() {
        for (var, kind) in [("X5_VIDEO", "Video"), ("X5_PHOTO", "Image")] {
            let sections = read(Path::new(&std::env::var(var).unwrap()));
            for name in ["Capture", kind, "Camera data", "File"] {
                assert!(sections.iter().any(|s| s.title == name), "{var}: {name}");
            }
        }
    }
}
