//! Folder strip. Only rows requested by GPUI cause a poster read, one at a time.
use gpui::{
    Context, EventEmitter, RenderImage, ScrollStrategy, Task, UniformListScrollHandle, Window, div,
    img, prelude::*, px, rgb, uniform_list,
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

pub struct Browser {
    files: Vec<PathBuf>,
    index: Option<usize>,
    scroll: UniformListScrollHandle,
    // A failed decode is cached too, so a damaged file won't retry on each frame.
    cache: BTreeMap<usize, Option<Arc<RenderImage>>>,
    loading: Option<Task<()>>,
}

impl Browser {
    pub fn new(_: &mut Context<Self>) -> Self {
        Self {
            files: Vec::new(),
            index: None,
            scroll: UniformListScrollHandle::new(),
            cache: BTreeMap::new(),
            loading: None,
        }
    }

    pub fn select(&mut self, path: &Path, cx: &mut Context<Self>) {
        if let Some(index) = self.files.iter().position(|p| p == path) {
            self.highlight(index, cx);
            return;
        }
        self.files.clear();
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
                this.files = files;
                this.loading = None;
                this.highlight(index, cx);
            });
        }));
        cx.notify();
    }

    fn highlight(&mut self, index: usize, cx: &mut Context<Self>) {
        self.index = Some(index);
        self.scroll.scroll_to_item(index, ScrollStrategy::Center);
        cx.notify();
    }

    pub fn neighbor(&self, offset: isize) -> Option<PathBuf> {
        self.files
            .get(self.index?.checked_add_signed(offset)?)
            .cloned()
    }

    pub fn position(&self) -> Option<(usize, usize)> {
        Some((self.index? + 1, self.files.len()))
    }

    fn request(&mut self, index: usize, cx: &mut Context<Self>) {
        if self.loading.is_some() || self.cache.contains_key(&index) {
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
                this.cache.insert(index, image);
                cx.notify();
            });
        }));
    }

    fn row(&mut self, index: usize, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        self.request(index, cx);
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
        div()
            .w(px(196.))
            .h_full()
            .flex_none()
            .overflow_hidden()
            .bg(rgb(0x1c1f24))
            .text_color(rgb(0x9aa3b1))
            .text_size(px(11.))
            .line_height(px(15.))
            .child(
                uniform_list(
                    "folder",
                    self.files.len(),
                    cx.processor(|this, range: Range<usize>, _, cx| {
                        range.map(|index| this.row(index, cx)).collect()
                    }),
                )
                .with_width_from_item(self.index)
                .track_scroll(self.scroll.clone())
                .size_full(),
            )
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
    // Camera folders also contain flat JPEG/MP4 shots and proxies, which aren't panoramas.
    let originals = camera(path);
    for entry in entries.flatten() {
        let candidate = entry.path();
        if candidate == path || entry.file_name().as_encoded_bytes().starts_with(b".") {
            continue;
        }
        let include = if proxy(path) {
            proxy(&candidate)
        } else if originals {
            camera(&candidate)
        } else {
            candidate.extension().is_some_and(|ext| {
                ["jpg", "jpeg", "mp4", "mov"]
                    .iter()
                    .any(|suffix| ext.eq_ignore_ascii_case(suffix))
            })
        };
        if include && entry.file_type().is_ok_and(|kind| kind.is_file()) {
            if originals && paired_front(&candidate).is_some() {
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
            .args(["-frames:v", "1", "-vf",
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
