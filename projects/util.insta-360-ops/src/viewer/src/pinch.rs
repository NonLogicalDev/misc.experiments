//! AppKit magnification gestures for the viewer's GPUI content view.
use async_channel::{Receiver, Sender};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use std::{ffi::c_void, ptr::NonNull, sync::Arc};

pub struct Pinch {
    pub x: f32,
    pub y: f32,
    pub factor: f32,
}

type Callback = unsafe extern "C" fn(*const c_void, f32, f32, f32, f32);

unsafe extern "C" {
    fn iv_pinch_listen(
        view: *mut c_void,
        context: *const c_void,
        callback: Callback,
    ) -> NonNull<c_void>;
    fn iv_pinch_stop(handle: NonNull<c_void>);
}

pub struct Monitor {
    // NonNull also keeps this AppKit object on GPUI's main thread.
    handle: NonNull<c_void>,
    _sender: Arc<Sender<Pinch>>,
}

impl Drop for Monitor {
    fn drop(&mut self) {
        // SAFETY: Detaching synchronously prevents callbacks before the sender drops.
        unsafe { iv_pinch_stop(self.handle) }
    }
}

pub fn listen(window: &gpui::Window) -> Option<(Monitor, Receiver<Pinch>)> {
    let RawWindowHandle::AppKit(view) = HasWindowHandle::window_handle(window).ok()?.as_raw()
    else {
        return None;
    };
    let (tx, rx) = async_channel::unbounded();
    let sender = Arc::new(tx);
    // SAFETY: GPUI lends a live NSView on the main thread. The context pointer
    // stays stable until Monitor::drop removes the recognizer on that thread.
    let handle =
        unsafe { iv_pinch_listen(view.ns_view.as_ptr(), Arc::as_ptr(&sender).cast(), receive) };
    Some((
        Monitor {
            handle,
            _sender: sender,
        },
        rx,
    ))
}

unsafe extern "C" fn receive(context: *const c_void, x: f32, y: f32, previous: f32, current: f32) {
    if ![x, y, previous, current].into_iter().all(f32::is_finite) {
        return;
    }
    // AppKit reports total magnification since the gesture began. Use the ratio
    // of successive scales so a pinch followed by its inverse restores the FOV.
    let factor = (1. + previous).max(0.01) / (1. + current).max(0.01);
    if factor != 1. && factor.is_finite() && factor > 0. {
        // SAFETY: Monitor owns this shared sender throughout each callback.
        let sender = unsafe { &*context.cast::<Sender<Pinch>>() };
        let _ = sender.try_send(Pinch { x, y, factor });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn incremental_zoom_reverses_without_drift() {
        let (tx, rx) = async_channel::unbounded::<Pinch>();
        let context = (&raw const tx).cast();
        for (before, after) in [
            (0., 0.25),
            (0.25, 0.5),
            (0.5, 0.5),
            (0.5, 0.),
            (0., f32::NAN),
        ] {
            unsafe { receive(context, 14., 21., before, after) };
        }
        let events: Vec<_> = std::iter::from_fn(|| rx.try_recv().ok()).collect();
        assert_eq!(events.len(), 3);
        assert_eq!((events[0].x, events[0].y), (14., 21.));
        assert!(events[0].factor < 1. && events[1].factor < 1. && events[2].factor > 1.);
        assert!((events.iter().map(|p| p.factor).product::<f32>() - 1.).abs() < 1e-6);
    }
}
