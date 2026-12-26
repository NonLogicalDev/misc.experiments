import AppKit

public typealias PinchCallback = @convention(c) (UnsafeRawPointer, Float, Float, Float, Float) -> Void

/// A single GPUI content view owns the gesture, so gestures in other windows
/// never reach this viewer. AppKit holds the recognizer's target weakly.
@MainActor
private final class PinchMonitor: NSObject {
    let recognizer = NSMagnificationGestureRecognizer(target: nil, action: nil)
    let context: UnsafeRawPointer
    let callback: PinchCallback
    var previous: CGFloat = 0

    init(view: NSView, context: UnsafeRawPointer, callback: @escaping PinchCallback) {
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
        recognizer.action = nil
        recognizer.target = nil
        recognizer.view?.removeGestureRecognizer(recognizer)
    }
}

@MainActor
@_cdecl("iv_pinch_listen")
public func listenForPinch(_ view: UnsafeMutableRawPointer, _ context: UnsafeRawPointer,
                           _ callback: @escaping PinchCallback) -> UnsafeMutableRawPointer {
    let content = Unmanaged<NSView>.fromOpaque(view).takeUnretainedValue()
    let monitor = PinchMonitor(view: content, context: context, callback: callback)
    return Unmanaged.passRetained(monitor).toOpaque()
}

@MainActor
@_cdecl("iv_pinch_stop")
public func stopPinch(_ handle: UnsafeMutableRawPointer) {
    Unmanaged<PinchMonitor>.fromOpaque(handle).takeRetainedValue().detach()
}
