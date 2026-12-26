//! An Apple Maps snapshot lives only while the metadata panel shows this shot.
use super::{ACCENT, label, row};
use async_channel::Sender;
use gpui::{Context, Div, RenderImage, Task, div, img, prelude::*, px, rgb};
use image::{Frame, RgbaImage};
use insta360_core::gps::Location;
use std::{ffi::c_void, slice, sync::Arc, time::Duration};

type Reply = Sender<Option<RgbaImage>>;

unsafe extern "C" {
    fn iv_map_start(
        latitude: f64,
        longitude: f64,
        context: *const c_void,
        callback: unsafe extern "C" fn(*const c_void, *const u8, i32, i32),
    ) -> *mut c_void;
    fn iv_map_stop(handle: *mut c_void);
}

struct Request {
    handle: *mut c_void,
    _reply: Box<Reply>,
}

impl Drop for Request {
    fn drop(&mut self) {
        // Swift disables the main-thread callback before we release its context.
        unsafe { iv_map_stop(self.handle) }
    }
}

unsafe extern "C" fn receive(context: *const c_void, data: *const u8, width: i32, height: i32) {
    let image = if data.is_null() || !(1..=4096).contains(&width) || !(1..=4096).contains(&height) {
        None
    } else {
        // Map.swift borrows tightly packed, opaque BGRA pixels for this call only.
        let bytes = unsafe { slice::from_raw_parts(data, (width * height * 4) as usize) };
        RgbaImage::from_raw(width as u32, height as u32, bytes.to_vec())
    };
    let _ = unsafe { &*context.cast::<Reply>() }.try_send(image);
}

#[derive(Default)]
pub(super) struct Map {
    loading: Option<Task<()>>,
    image: Option<Arc<RenderImage>>,
}

impl Map {
    pub fn clear(&mut self, cx: &mut Context<crate::Viewer>) {
        self.loading = None;
        if let Some(image) = self.image.take() {
            cx.drop_image(image, None);
        }
    }

    pub fn load(&mut self, fix: Location, cx: &mut Context<crate::Viewer>) {
        // Remain on GPUI's foreground executor for MapKit's entire lifetime.
        self.loading = Some(cx.spawn(async move |viewer, cx| {
            // Skip intermediate shots while holding a navigation key.
            cx.background_executor()
                .timer(Duration::from_millis(150))
                .await;
            let (tx, rx) = async_channel::bounded(1);
            let tx = Box::new(tx);
            let request = Request {
                handle: unsafe {
                    iv_map_start(
                        fix.latitude,
                        fix.longitude,
                        std::ptr::from_ref(&*tx).cast(),
                        receive,
                    )
                },
                _reply: tx,
            };
            let pixels = rx.recv().await.ok().flatten();
            drop(request);
            let _ = viewer.update(cx, |this, cx| {
                let map = &mut this.metadata.map;
                map.image = pixels.map(|p| Arc::new(RenderImage::new([Frame::new(p)])));
                map.loading = None;
                cx.notify();
            });
        }));
    }

    pub fn preview(&self, fix: Location) -> Div {
        let link = format!(
            "maps://?ll={},{}&q=Capture%20location",
            fix.latitude, fix.longitude
        );
        let open = row()
            .id("shot-map")
            .flex_col()
            .items_end()
            .cursor_pointer()
            .on_click(move |_, _, cx| cx.open_url(&link))
            .child(
                div()
                    .rounded_lg()
                    .overflow_hidden()
                    .w_full()
                    .h(px(132.))
                    .bg(rgb(0x262b32))
                    .flex()
                    .items_center()
                    .justify_center()
                    .map(|el| match &self.image {
                        Some(image) => el.child(img(image.clone()).size_full()),
                        None if self.loading.is_some() => el.child(label("Loading map…")),
                        None => el.child(label("Map unavailable")),
                    }),
            )
            .child(
                row()
                    .text_color(rgb(ACCENT))
                    .text_size(px(11.))
                    .child("Open in Maps")
                    .child(super::icon("arrow.up.right", 11., ACCENT)),
            );
        div().mt_1().child(open)
    }
}
