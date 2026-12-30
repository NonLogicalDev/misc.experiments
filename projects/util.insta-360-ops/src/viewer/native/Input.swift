import AppKit

public typealias PinchCallback = @convention(c) (UnsafeRawPointer, Float, Float, Float, Float) -> Void

public typealias GamepadCallback = @convention(c) (UnsafeRawPointer, Float, Float, Float, Float, Float, Int32, Int32) -> Void

/// A single GPUI content view owns the gesture, so gestures in other windows
/// never reach this viewer. AppKit holds the recognizer's target weakly.
@MainActor
private final class InputMonitor: NSObject {
    let gamepad: GamepadMonitor
    let recognizer = NSMagnificationGestureRecognizer(target: nil, action: nil)
    let context: UnsafeRawPointer
    let callback: PinchCallback
    var previous: CGFloat = 0

    init(view: NSView, context: UnsafeRawPointer, callback: @escaping PinchCallback,
         gamepadCallback: @escaping GamepadCallback) {
        gamepad = GamepadMonitor(active: { [weak view] in
            NSApp.isActive && view?.window?.isKeyWindow == true
        }) { event in
            // Command and signed argument match input.rs::gamepad.
            let command: (Int32, Int32)
            switch event.action {
            case .none: command = (0, 0)
            case .browse(let step): command = (1, Int32(step))
            case .projection(let step): command = (2, Int32(step))
            case .seek(let seconds): command = (3, Int32(seconds))
            case .togglePlayback: command = (4, 0)
            case .toggleFilmstrip: command = (5, 0)
            case .resetView: command = (6, 0)
            case .endSlide: command = (7, 0)
            case .toggleControls: command = (8, 0)
            case .scan(let step): command = (9, Int32(step))
            case .endBrowse: command = (10, 0)
            case .endJog: command = (11, 0)
            case .prepareJog: command = (13, 0)
            }
            // Keep analog jog independent of simultaneous look and roll motion.
            if event.jog != 0 && event.action == .none {
                gamepadCallback(context, 0, 0, 0, 0, 0, 12, Int32((event.jog * 1_000_000).rounded()))
                if event.look == .zero && event.roll == 0 { return }
            }
            gamepadCallback(context, event.look.x, event.look.y, event.zoom, event.roll, event.slide,
                            command.0, command.1)
        }
        self.context = context
        self.callback = callback
        super.init()
        recognizer.target = self
        recognizer.action = #selector(magnify(_:))
        view.addGestureRecognizer(recognizer)
    }

    @objc private func magnify(_ sender: NSMagnificationGestureRecognizer) {
        guard let view = sender.view else { return }
        switch sender.state {
        case .began: previous = 0
        case .changed, .ended: break
        default: return
        }
        let current = sender.magnification
        let point = sender.location(in: view)
        let x = point.x - view.bounds.minX
        let y = view.isFlipped ? point.y - view.bounds.minY : view.bounds.maxY - point.y
        callback(context, Float(x), Float(y), Float(previous), Float(current))
        previous = current
    }

    func detach() {
        gamepad.stop()
        recognizer.action = nil
        recognizer.target = nil
        recognizer.view?.removeGestureRecognizer(recognizer)
    }
}

@MainActor
@_cdecl("iv_input_listen")
public func listenForInput(_ view: UnsafeMutableRawPointer, _ context: UnsafeRawPointer,
                           _ callback: @escaping PinchCallback, _ gamepad: @escaping GamepadCallback) -> UnsafeMutableRawPointer {
    let content = Unmanaged<NSView>.fromOpaque(view).takeUnretainedValue()
    let monitor = InputMonitor(view: content, context: context, callback: callback, gamepadCallback: gamepad)
    return Unmanaged.passRetained(monitor).toOpaque()
}

@MainActor
@_cdecl("iv_input_stop")
public func stopInput(_ handle: UnsafeMutableRawPointer) {
    Unmanaged<InputMonitor>.fromOpaque(handle).takeRetainedValue().detach()
}
