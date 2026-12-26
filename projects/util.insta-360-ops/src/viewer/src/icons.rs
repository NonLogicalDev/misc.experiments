//! SF Symbols rendered by AppKit, cached as GPUI images on the UI thread.
use gpui::{RenderImage, img, prelude::*, px};
use image::{Frame, RgbaImage};
use objc::{class, msg_send, rc::autoreleasepool, runtime::Object, sel, sel_impl};
use std::{cell::RefCell, collections::HashMap, ffi::CString, ptr, slice, sync::Arc};

type Cache = HashMap<(&'static str, u32), Arc<RenderImage>>;
thread_local! {
    static ICONS: RefCell<Cache> = RefCell::new(Cache::new());
}

/// Use a system symbol name, a square slot in logical pixels, and an RGB tint.
pub fn icon(name: &'static str, size: f32, color: u32) -> impl IntoElement {
    let image = ICONS.with_borrow_mut(|cache| {
        cache
            .entry((name, color))
            .or_insert_with(|| {
                let mut bitmap = symbol(name)
                    .or_else(|| symbol("questionmark.circle"))
                    .unwrap_or_else(|| RgbaImage::new(1, 1));
                // GPUI's atlas wants straight-alpha BGRA. Keep AppKit's coverage mask.
                let [_, r, g, b] = color.to_be_bytes();
                for pixel in bitmap.pixels_mut() {
                    pixel.0 = [b, g, r, pixel[3]];
                }
                Arc::new(RenderImage::new([Frame::new(bitmap)]))
            })
            .clone()
    });
    img(image).size(px(size)).flex_none()
}

#[allow(unexpected_cfgs)] // objc 0.2 checks the legacy cargo-clippy feature inside its macros.
fn symbol(name: &str) -> Option<RgbaImage> {
    let name = CString::new(name).ok()?;
    // SAFETY: GPUI renders on the main thread. All returned Cocoa objects stay in the
    // autorelease pool until the decoder has copied the TIFF into a Rust-owned image.
    autoreleasepool(|| unsafe {
        type Id = *mut Object;
        let key: Id = msg_send![class!(NSString), stringWithUTF8String: name.as_ptr()];
        let image: Id = msg_send![class!(NSImage),
            imageWithSystemSymbolName: key accessibilityDescription: ptr::null_mut::<Object>()
        ];
        if image.is_null() {
            return None;
        }
        let config: Id = msg_send![class!(NSImageSymbolConfiguration),
            configurationWithPointSize: 48.0f64 weight: 0.23f64
        ];
        let configured: Id = msg_send![image, imageWithSymbolConfiguration: config];
        if configured.is_null() {
            return None;
        }
        let data: Id = msg_send![configured, TIFFRepresentation];
        if data.is_null() {
            return None;
        }
        let len: usize = msg_send![data, length];
        let bytes: *const u8 = msg_send![data, bytes];
        if bytes.is_null() || len == 0 {
            return None;
        }
        image::load_from_memory(slice::from_raw_parts(bytes, len))
            .ok()
            .map(|image| image.into_rgba8())
    })
}
