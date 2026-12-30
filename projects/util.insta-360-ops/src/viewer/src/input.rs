//! AppKit magnification gestures and controller input for the viewer's GPUI content view.
use async_channel::{Receiver, Sender};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use std::{ffi::c_void, ptr::NonNull, sync::Arc};

pub struct Pinch {
    pub x: f32,
    pub y: f32,
    pub factor: f32,
}

pub enum Event {
    Pinch(Pinch),
    Motion(f32, f32, f32, f32, f32),
    Projection(i32),
    Browse(isize),
    Scan(isize),
    EndBrowse,
    Seek(i32),
    Jog(f64),
    EndJog,
    PrepareJog,
    TogglePlayback,
    ToggleFilmstrip,
    ToggleControls,
    ResetView,
    EndSlide,
}

type GamepadCallback = unsafe extern "C" fn(*const c_void, f32, f32, f32, f32, f32, i32, i32);
type Callback = unsafe extern "C" fn(*const c_void, f32, f32, f32, f32);

unsafe extern "C" {
    fn iv_input_listen(
        view: *mut c_void,
        context: *const c_void,
        callback: Callback,
        gamepad: GamepadCallback,
    ) -> NonNull<c_void>;
    fn iv_input_stop(handle: NonNull<c_void>);
}

pub struct Monitor {
    // NonNull also keeps this AppKit object on GPUI's main thread.
    handle: NonNull<c_void>,
    _sender: Arc<Sender<Event>>,
}

impl Drop for Monitor {
    fn drop(&mut self) {
        // SAFETY: Detaching synchronously prevents callbacks before the sender drops.
        unsafe { iv_input_stop(self.handle) }
    }
}

pub fn listen(window: &gpui::Window) -> Option<(Monitor, Receiver<Event>)> {
    let RawWindowHandle::AppKit(view) = HasWindowHandle::window_handle(window).ok()?.as_raw()
    else {
        return None;
    };
    let (tx, rx) = async_channel::unbounded();
    let sender = Arc::new(tx);
    // SAFETY: GPUI lends a live NSView on the main thread. The context pointer
    // stays stable until Monitor::drop detaches both input sources on that thread.
    let handle = unsafe {
        iv_input_listen(
            view.ns_view.as_ptr(),
            Arc::as_ptr(&sender).cast(),
            receive,
            gamepad,
        )
    };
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
        let sender = unsafe { &*context.cast::<Sender<Event>>() };
        let _ = sender.try_send(Event::Pinch(Pinch { x, y, factor }));
    }
}

unsafe extern "C" fn gamepad(
    context: *const c_void,
    x: f32,
    y: f32,
    zoom: f32,
    roll: f32,
    slide: f32,
    command: i32,
    argument: i32,
) {
    // Keep in sync with Input.swift. A discrete command takes precedence over stick motion.
    let event = match (command, argument) {
        (1, -1 | 1) => Event::Browse(argument as isize),
        (2, -1 | 1) => Event::Projection(argument),
        (3, -5 | 5) => Event::Seek(argument),
        (4, 0) => Event::TogglePlayback,
        (5, 0) => Event::ToggleFilmstrip,
        (6, 0) => Event::ResetView,
        (7, 0) => Event::EndSlide,
        (8, 0) => Event::ToggleControls,
        (9, -1 | 1) => Event::Scan(argument as isize),
        (10, 0) => Event::EndBrowse,
        (11, 0) => Event::EndJog,
        (13, 0) => Event::PrepareJog,
        (12, micros) if micros != 0 => Event::Jog(f64::from(micros) / 1_000_000.),
        (0, 0) if [x, y, zoom, roll, slide].into_iter().all(f32::is_finite) => {
            Event::Motion(x, y, zoom, roll, slide)
        }
        _ => return,
    };
    // SAFETY: The monitor owns the sender until the main-thread callbacks detach.
    let sender = unsafe { &*context.cast::<Sender<Event>>() };
    let _ = sender.try_send(event);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gamepad_routes_motion_browse_projection_and_transport() {
        let (tx, rx) = async_channel::unbounded::<Event>();
        let context = (&raw const tx).cast();
        unsafe {
            gamepad(context, 0.01, 0.02, 0., 0., 0., 1, -1);
            gamepad(context, 0., 0., 0., 0., 0., 1, 1);
            gamepad(context, 0.01, -0.02, 0.03, 0.04, 0.05, 0, 0);
            gamepad(context, 0., 0., 0., 0., 0., 2, -1);
            gamepad(context, 0., 0., 0., 0., 0., 3, -5);
            gamepad(context, 0., 0., 0., 0., 0., 3, 5);
            gamepad(context, 0., 0., 0., 0., 0., 4, 0);
            gamepad(context, 0., 0., 0., 0., 0., 4, 1);
            for command in 5..=8 {
                gamepad(context, 0., 0., 0., 0., 0., command, 0);
            }
            gamepad(context, 0., 0., 0., 0., 0., 9, 1);
            gamepad(context, 0., 0., 0., 0., 0., 10, 0);
            for delta in [-125_000, 0, 250_000] {
                gamepad(context, 0., 0., 0., 0., 0., 12, delta);
            }
            gamepad(context, 0., 0., 0., 0., 0., 11, 0);
            gamepad(context, f32::NAN, 1., 0., 0., 0., 0, 0);
        }
        assert!(matches!(rx.try_recv(), Ok(Event::Browse(-1))));
        assert!(matches!(rx.try_recv(), Ok(Event::Browse(1))));
        assert!(matches!(
            rx.try_recv(),
            Ok(Event::Motion(0.01, -0.02, 0.03, 0.04, 0.05))
        ));
        assert!(matches!(rx.try_recv(), Ok(Event::Projection(-1))));
        assert!(matches!(rx.try_recv(), Ok(Event::Seek(-5))));
        assert!(matches!(rx.try_recv(), Ok(Event::Seek(5))));
        assert!(matches!(rx.try_recv(), Ok(Event::TogglePlayback)));
        assert!(matches!(rx.try_recv(), Ok(Event::ToggleFilmstrip)));
        assert!(matches!(rx.try_recv(), Ok(Event::ResetView)));
        assert!(matches!(rx.try_recv(), Ok(Event::EndSlide)));
        assert!(matches!(rx.try_recv(), Ok(Event::ToggleControls)));
        assert!(matches!(rx.try_recv(), Ok(Event::Scan(1))));
        assert!(matches!(rx.try_recv(), Ok(Event::EndBrowse)));
        assert!(matches!(rx.try_recv(), Ok(Event::Jog(-0.125))));
        assert!(matches!(rx.try_recv(), Ok(Event::Jog(0.25))));
        assert!(matches!(rx.try_recv(), Ok(Event::EndJog)));
        assert!(rx.is_empty());
    }

    #[test]
    fn incremental_zoom_reverses_without_drift() {
        let (tx, rx) = async_channel::unbounded::<Event>();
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
        let events: Vec<_> = std::iter::from_fn(|| rx.try_recv().ok())
            .map(|event| match event {
                Event::Pinch(pinch) => pinch,
                _ => unreachable!(),
            })
            .collect();
        assert_eq!(events.len(), 3);
        assert_eq!((events[0].x, events[0].y), (14., 21.));
        assert!(events[0].factor < 1. && events[1].factor < 1. && events[2].factor > 1.);
        assert!((events.iter().map(|p| p.factor).product::<f32>() - 1.).abs() < 1e-6);
    }
}
