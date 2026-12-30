//! Folder strip. Only rows requested by GPUI cause a poster read, one at a time.
use crate::media::{is_video, media_info};
use gpui::{
    Context, EventEmitter, RenderImage, ScrollStrategy, Task, UniformListScrollHandle, Window, div,
    img, prelude::*, px, rgb, rgba, uniform_list,
};
use image::{Frame, RgbaImage};
use insta360_core::{media::poster, pair};
use std::{
    collections::BTreeMap,
    fs,
    ops::Range,
    path::{Path, PathBuf},
    process::Command,
    sync::Arc,
};

pub struct Selected(pub PathBuf);
impl EventEmitter<Selected> for Browser {}

#[derive(Clone, Copy, Default, PartialEq)]
enum Kind {
    #[default]
    All,
    Photos,
    Videos,
}

impl Kind {
    fn includes(self, path: &Path) -> bool {
        self == Self::All || is_video(path) == (self == Self::Videos)
    }
}

#[derive(Clone, Copy, Default)]
struct Info {
    sphere: bool,
    duration: Option<f64>,
}

fn filtered(
    files: &[PathBuf],
    info: &BTreeMap<usize, Info>,
    kind: Kind,
    sphere_only: bool,
) -> (Vec<usize>, Vec<usize>) {
    let (mut rows, mut pending) = (Vec::new(), Vec::new());
    for (i, path) in files.iter().enumerate() {
        if !kind.includes(path) {
            continue;
        }
        if !sphere_only || camera(path) || info.get(&i).is_some_and(|m| m.sphere) {
            rows.push(i);
        } else if !info.contains_key(&i) {
            pending.push(i);
        }
    }
    pending.reverse();

    (rows, pending)
}

fn length(seconds: f64) -> String {
    let seconds = seconds.round() as u64;
    if seconds >= 3600 {
        format!(
            "{}:{:02}:{:02}",
            seconds / 3600,
            seconds / 60 % 60,
            seconds % 60
        )
    } else {
        format!("{}:{:02}", seconds / 60, seconds % 60)
    }
}

// Filters can hide the open shot. Keep it on screen until the user navigates.
fn neighbor(rows: &[usize], index: usize, step: isize) -> Option<usize> {
    let next = if step > 0 {
        rows.partition_point(|&i| i <= index)
            .checked_add_signed(step - 1)?
    } else {
        rows.partition_point(|&i| i < index)
            .checked_add_signed(step)?
    };
    rows.get(next).copied()
}

pub struct Browser {
    // Rows hold stable file indices. Filtering never invalidates an in-flight thumbnail.
    rows: Vec<usize>,
    kind: Kind,
    sphere_only: bool,
    info: BTreeMap<usize, Info>,
    probe: Option<(usize, Task<()>)>,
    pending: Vec<usize>,
    files: Vec<PathBuf>,
    index: Option<usize>,
    scroll: UniformListScrollHandle,
    // A failed decode is cached too, so a damaged file won't retry on each frame.
    cache: BTreeMap<usize, Option<Arc<RenderImage>>>,
    loading: Option<Task<()>>,
    // Prefer the current selection over background rows while the user holds a direction.
    scanning: bool,
    last_preview: Option<usize>,
}

impl Browser {
    pub fn new(_: &mut Context<Self>) -> Self {
        Self {
            rows: Vec::new(),
            kind: Kind::All,
            sphere_only: false,
            info: BTreeMap::new(),
            probe: None,
            pending: Vec::new(),
            files: Vec::new(),
            index: None,
            scroll: UniformListScrollHandle::new(),
            cache: BTreeMap::new(),
            loading: None,
            scanning: false,
            last_preview: None,
        }
    }

    pub fn select(&mut self, path: &Path, cx: &mut Context<Self>) {
        self.scanning = false;
        self.last_preview = None;
        if self
            .index
            .and_then(|i| self.files.get(i))
            .is_some_and(|p| p == path)
        {
            return;
        }
        if let Some(index) = self.files.iter().position(|p| p == path) {
            self.highlight(index, cx);
            return;
        }
        self.files.clear();
        self.rows.clear();
        self.info.clear();
        self.probe = None;
        self.pending.clear();
        self.kind = Kind::All;
        self.sphere_only = false;
        self.index = None;
        self.loading = None;
        self.scroll = UniformListScrollHandle::new();
        for image in std::mem::take(&mut self.cache).into_values().flatten() {
            cx.drop_image(image, None);
        }

        let path = path.to_owned();
        self.loading = Some(cx.spawn(async move |view, cx| {
            let (files, index) = cx
                .background_executor()
                .spawn(async move {
                    let path = paired_front(&path).unwrap_or(path);
                    let files = siblings(&path);
                    let index = files.iter().position(|p| p == &path).unwrap_or(0);
                    (files, index)
                })
                .await;
            let _ = view.update(cx, |this, cx| {
                this.rows = (0..files.len()).collect();
                this.files = files;
                this.loading = None;
                this.highlight(index, cx);
            });
        }));
        cx.notify();
    }

    fn highlight(&mut self, index: usize, cx: &mut Context<Self>) {
        self.index = Some(index);
        if let Ok(row) = self.rows.binary_search(&index) {
            self.scroll.scroll_to_item(row, ScrollStrategy::Center);
        }
        cx.notify();
    }

    pub fn advance(
        &mut self,
        offset: isize,
        scanning: bool,
        cx: &mut Context<Self>,
    ) -> Option<PathBuf> {
        let index = self.neighbor(offset)?;
        let path = self.files.get(index)?.clone();
        self.highlight(index, cx);
        self.scanning = scanning;
        if scanning {
            if self.cache.get(&index).is_some_and(Option::is_some) {
                self.last_preview = Some(index);
            }
            self.request(index, cx);
        }
        Some(path)
    }

    pub fn preview(&self) -> Option<Arc<RenderImage>> {
        self.cache.get(&self.last_preview?)?.clone()
    }

    pub fn position(&self) -> Option<(usize, usize)> {
        let selected = self.rows.binary_search(&self.index?).ok();
        Some((selected.map_or(0, |i| i + 1), self.rows.len()))
    }

    pub fn neighbor(&self, step: isize) -> Option<usize> {
        neighbor(&self.rows, self.index?, step)
    }

    fn filter(&mut self, kind: Kind, sphere_only: bool, cx: &mut Context<Self>) {
        self.kind = kind;
        self.sphere_only = sphere_only;
        self.scroll = UniformListScrollHandle::new();
        (self.rows, self.pending) = filtered(&self.files, &self.info, kind, sphere_only);
        self.probe_next(cx);
        if let Some(index) = self.index {
            self.highlight(index, cx);
        }
        cx.notify();
    }

    // Probe visible videos for their duration. Only a 360° filter needs to
    // check offscreen files, and one outstanding read keeps SD card I/O bounded.
    fn probe_next(&mut self, cx: &mut Context<Self>) {
        if self.probe.is_some() {
            return;
        }
        while let Some(index) = self.pending.pop() {
            if self.info.contains_key(&index) {
                continue;
            }
            let path = self.files[index].clone();
            self.probe = Some((
                index,
                cx.spawn(async move |view, cx| {
                    let info = cx
                        .background_executor()
                        .spawn(async move {
                            media_info(&path)
                                .map(|(sphere, duration)| Info { sphere, duration })
                                .unwrap_or_default()
                        })
                        .await;
                    let _ = view.update(cx, |this, cx| {
                        this.probe = None;
                        this.info.insert(index, info);
                        if this.sphere_only
                            && info.sphere
                            && this.kind.includes(&this.files[index])
                            && let Err(row) = this.rows.binary_search(&index)
                        {
                            this.rows.insert(row, index);
                            if this.index == Some(index) {
                                this.scroll.scroll_to_item(row, ScrollStrategy::Center);
                            }
                        }
                        if this.sphere_only && !this.pending.is_empty() {
                            this.probe_next(cx);
                        }
                        cx.notify();
                    });
                }),
            ));
            break;
        }
    }

    fn request(&mut self, index: usize, cx: &mut Context<Self>) {
        if self.loading.is_some()
            || self.cache.contains_key(&index)
            || (self.scanning && self.index != Some(index))
        {
            return;
        }
        let path = self.files[index].clone();
        self.loading = Some(cx.spawn(async move |view, cx| {
            let image = cx
                .background_executor()
                .spawn(async move { thumbnail(&path) })
                .await;
            let _ = view.update(cx, |this, cx| {
                this.loading = None;
                if this.cache.len() >= 48
                    && let Some(&old) = this
                        .cache
                        .keys()
                        .filter(|&&i| Some(i) != this.index)
                        .max_by_key(|i| i.abs_diff(index))
                    && let Some(Some(image)) = this.cache.remove(&old)
                {
                    cx.drop_image(image, None);
                }
                if this.scanning
                    && image.is_some()
                    && !this.index.is_some_and(|i| this.cache.contains_key(&i))
                {
                    this.last_preview = Some(index);
                }
                this.cache.insert(index, image);
                if this.scanning
                    && let Some(current) = this.index
                {
                    this.request(current, cx);
                }
                cx.notify();
            });
        }));
    }

    fn row(&mut self, index: usize, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        self.request(index, cx);
        if !self.scanning
            && self.probe.is_none()
            && !self.info.contains_key(&index)
            && is_video(&self.files[index])
        {
            self.pending.push(index);
            self.probe_next(cx);
        }
        let path = &self.files[index];
        let selected = self.index == Some(index);
        let name = path.file_stem().unwrap_or_default().to_string_lossy();
        let label = match name
            .strip_prefix("VID_")
            .or_else(|| name.strip_prefix("IMG_"))
            .or_else(|| name.strip_prefix("LRV_"))
        {
            Some(key) if key.len() == 22 && key.is_ascii() => {
                format!(
                    "{}:{}:{}  ·  {}",
                    &key[9..11],
                    &key[11..13],
                    &key[13..15],
                    &key[19..]
                )
            }
            _ => name.into_owned(),
        };
        let format = path
            .extension()
            .unwrap_or_default()
            .to_string_lossy()
            .to_ascii_uppercase();
        let path = path.clone();
        let tile = div()
            .w(px(172.))
            .h(px(86.))
            .rounded(px(5.))
            .overflow_hidden()
            .bg(rgb(0x13161a))
            .flex()
            .items_center()
            .justify_center();
        let tile = match self.cache.get(&index) {
            Some(Some(image)) => tile.child(img(image.clone()).size_full()),
            Some(None) => tile.child("No preview"),
            None => tile,
        };
        let tile = tile.relative().when_some(
            self.info.get(&index).and_then(|m| m.duration),
            |tile, duration| {
                tile.child(
                    div()
                        .absolute()
                        .bottom(px(4.))
                        .right(px(4.))
                        .rounded(px(4.))
                        .px(px(5.))
                        .py(px(1.))
                        .bg(rgba(0x080a0ed9))
                        .text_color(rgb(0xffffff))
                        .text_size(px(11.))
                        .child(length(duration)),
                )
            },
        );
        div().h(px(122.)).w_full().px(px(6.)).py(px(2.)).child(
            div()
                .id(("file", index))
                .size_full()
                .p(px(6.))
                .rounded(px(9.))
                .cursor_pointer()
                .flex()
                .flex_col()
                .gap(px(5.))
                .when(selected, |el| el.bg(rgb(0x273c54)))
                .when(!selected, |el| el.hover(|s| s.bg(rgb(0x282d34))))
                .on_click(cx.listener(move |_, _, _, cx| {
                    if !selected {
                        cx.emit(Selected(path.clone()));
                    }
                }))
                .child(tile)
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(6.))
                        .w_full()
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .truncate()
                                .text_color(rgb(0xe5e8ee))
                                .child(label),
                        )
                        .child(
                            div()
                                .text_size(px(10.))
                                .when(selected, |el| el.text_color(rgb(0x79b9ff)))
                                .child(format),
                        ),
                ),
        )
    }
}

impl Render for Browser {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let button = |title: &'static str, active: bool| {
            div()
                .id(title)
                .flex()
                .items_center()
                .justify_center()
                .h(px(24.))
                .px(px(5.))
                .rounded(px(5.))
                .cursor_pointer()
                .when(active, |s| s.bg(rgb(0x2a4563)).text_color(rgb(0xd3eaff)))
                .when(!active, |s| s.hover(|s| s.bg(rgb(0x353b45))))
                .child(title)
        };
        let filters = div()
            .w_full()
            .flex_none()
            .flex()
            .items_center()
            .justify_between()
            .p(px(6.))
            .border_b_1()
            .border_color(rgb(0x101216))
            .children(
                [
                    ("All", Kind::All),
                    ("Photos", Kind::Photos),
                    ("Videos", Kind::Videos),
                ]
                .map(|(title, kind)| {
                    button(title, self.kind == kind).on_click(cx.listener(move |this, _, _, cx| {
                        this.filter(kind, this.sphere_only, cx);
                    }))
                }),
            )
            .child(div().w(px(1.)).h(px(14.)).bg(rgb(0x424953)))
            .child(
                button("360°", self.sphere_only).on_click(cx.listener(|this, _, _, cx| {
                    this.filter(this.kind, !this.sphere_only, cx);
                })),
            );
        let checking = self.sphere_only
            && (!self.pending.is_empty()
                || self
                    .probe
                    .as_ref()
                    .is_some_and(|(i, _)| !camera(&self.files[*i])));
        div()
            .w(px(196.))
            .h_full()
            .flex_none()
            .flex()
            .flex_col()
            .overflow_hidden()
            .bg(rgb(0x1c1f24))
            .text_color(rgb(0xb1bac8))
            .text_size(px(11.))
            .line_height(px(15.))
            .when(self.index.is_some(), |el| el.child(filters))
            .when(
                checking || (self.index.is_some() && self.rows.is_empty()),
                |el| {
                    el.child(div().p(px(10.)).flex_none().child(if checking {
                        "Checking for 360°…"
                    } else {
                        "No matching files"
                    }))
                },
            )
            .when(!self.rows.is_empty(), |el| {
                el.child(
                    uniform_list(
                        "folder",
                        self.rows.len(),
                        cx.processor(|this, range: Range<usize>, _, cx| {
                            range.map(|row| this.row(this.rows[row], cx)).collect()
                        }),
                    )
                    .with_width_from_item(self.index.and_then(|i| self.rows.binary_search(&i).ok()))
                    .track_scroll(self.scroll.clone())
                    .w_full()
                    .flex_1()
                    .min_h_0(),
                )
            })
    }
}

fn camera(path: &Path) -> bool {
    path.extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("insp") || ext.eq_ignore_ascii_case("insv"))
}

fn proxy(path: &Path) -> bool {
    path.extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("lrv"))
}

// Only collapse a validated X3 pair. Other cameras can use the same suffixes.
fn paired_front(path: &Path) -> Option<PathBuf> {
    let [front, rear] = pair::paths(path)?;
    (rear == path && pair::validate(&front, &rear).is_ok()).then_some(front)
}

fn siblings(path: &Path) -> Vec<PathBuf> {
    let mut files = vec![path.to_owned()];
    let Ok(entries) = fs::read_dir(path.parent().unwrap_or(Path::new("."))) else {
        return files;
    };
    // Keep proxy clips separate so each original appears only once.
    for entry in entries.flatten() {
        let candidate = entry.path();
        if candidate == path || entry.file_name().as_encoded_bytes().starts_with(b".") {
            continue;
        }
        let include = if proxy(path) {
            proxy(&candidate)
        } else {
            camera(&candidate)
                || candidate.extension().is_some_and(|ext| {
                    ["jpg", "jpeg", "mp4", "mov"]
                        .iter()
                        .any(|suffix| ext.eq_ignore_ascii_case(suffix))
                })
        };
        if include && entry.file_type().is_ok_and(|kind| kind.is_file()) {
            if camera(&candidate) && paired_front(&candidate).is_some() {
                continue;
            }
            files.push(candidate);
        }
    }
    files.sort_by_cached_key(|path| {
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        name.strip_prefix("VID_")
            .or_else(|| name.strip_prefix("IMG_"))
            .or_else(|| name.strip_prefix("LRV_"))
            .unwrap_or(&name)
            .to_ascii_lowercase()
    });
    files
}

fn thumbnail(path: &Path) -> Option<Arc<RenderImage>> {
    // Dual LRVs include a stitched record 2. For single-lens proxies FFmpeg applies track rotation.
    let panorama = (camera(path) || proxy(path))
        .then(|| poster(path, 344).ok())
        .flatten();
    let bitmap = if let Some(rgb) = panorama {
        RgbaImage::from_fn(rgb.width(), rgb.height(), |x, y| {
            let [r, g, b] = rgb.get_pixel(x, y).0;
            image::Rgba([b, g, r, 255])
        })
    } else if camera(path) {
        return None;
    } else {
        let frame = Command::new("ffmpeg")
            .args(["-nostdin", "-v", "error", "-protocol_whitelist", "file,pipe", "-threads", "1", "-i"])
            .arg(path)
            .args(["-map", "0:V:0", "-frames:v", "1", "-vf",
                "scale=344:172:force_original_aspect_ratio=decrease,pad=344:172:(ow-iw)/2:(oh-ih)/2",
                "-f", "rawvideo", "-pix_fmt", "bgra", "pipe:1"])
            .output().ok()?;
        if !frame.status.success() {
            return None;
        }
        RgbaImage::from_raw(344, 172, frame.stdout)?
    };
    Some(Arc::new(RenderImage::new([Frame::new(bitmap)])))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mixed_folders_keep_proxies_separate_from_originals_and_exports() -> anyhow::Result<()> {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join(format!("../../build/siblings-{}", std::process::id()));
        fs::create_dir(&dir)?;
        let files = [
            "IMG_1.insp",
            "VID_2.INSV",
            "IMG_3.JPG",
            "VID_4.mp4",
            "5.jpeg",
            "6.MOV",
        ];
        for name in files
            .into_iter()
            .chain(["clip.lrv", "note.txt", "._mac.jpg"])
        {
            fs::write(dir.join(name), [])?;
        }
        fs::create_dir(dir.join("folder.mp4"))?;
        let expected = files.map(|f| dir.join(f));
        for path in &expected {
            assert_eq!(siblings(path), expected);
        }
        assert_eq!(siblings(&dir.join("clip.lrv")), [dir.join("clip.lrv")]);
        fs::remove_dir_all(dir)?;
        Ok(())
    }

    #[test]
    fn filters_compose_and_keep_original_indices() {
        let files = ["1.insp", "2.insv", "3.jpg", "4.mp4", "5.jpeg", "6.mov"].map(PathBuf::from);
        let mut info = BTreeMap::new();
        assert_eq!(
            filtered(&files, &info, Kind::All, false),
            ((0..6).collect(), vec![])
        );
        assert_eq!(
            filtered(&files, &info, Kind::Photos, true),
            (vec![0], vec![4, 2])
        );
        for i in 2..6 {
            info.insert(
                i,
                Info {
                    sphere: i >= 4,
                    duration: None,
                },
            );
        }
        assert_eq!(filtered(&files, &info, Kind::Videos, false).0, [1, 3, 5]);
        assert_eq!(filtered(&files, &info, Kind::Videos, true).0, [1, 5]);
        assert_eq!(filtered(&files, &info, Kind::Photos, true).0, [0, 4]);
        assert_eq!(filtered(&files, &info, Kind::All, true).0, [0, 1, 4, 5]);
        let rows = [1, 5];
        assert_eq!(neighbor(&rows, 1, 1), Some(5));
        assert_eq!(neighbor(&rows, 3, -1), Some(1));
        assert_eq!(neighbor(&rows, 3, 1), Some(5));
        assert_eq!(neighbor(&rows, 1, -1), None);
        assert_eq!(neighbor(&[], 3, 1), None);
    }

    #[test]
    fn video_badge_rounds_across_minutes_and_hours() {
        assert_eq!(length(63.96), "1:04");
        assert_eq!(length(3599.6), "1:00:00");
    }
}
