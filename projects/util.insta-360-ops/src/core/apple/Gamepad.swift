import Foundation
import GameController

struct GamepadEvent {
    var look: SIMD2<Float> = .zero
    // Logarithmic zoom, positive for a narrower field of view.
    var zoom: Float = 0
    var roll: Float = 0
    var slide: Float = 0
    var jog: Float = 0 // Signed timeline delta in seconds.
    enum Action: Equatable {
        case none, browse(Int), projection(Int), seek(Int), togglePlayback
        case toggleControls, toggleFilmstrip, resetView, endSlide, endJog
        case scan(Int), endBrowse, prepareJog
    }
    var action: Action = .none
}

struct GamepadMotion {
    private var direction = 0
    private enum Mode { case browse, projection, seek, blocked }
    private var mode: Mode = .browse
    private var nextStep = 0.0
    private var repeatStart = 0.0
    private(set) var scanning = false
    private var lastTick: Double?

    private enum Axis { case zoom, projection, jog, blocked }
    private var axis: Axis?
    var jogging: Bool { axis == .jog }
    var projecting: Bool { axis == .projection }

    private static func response(_ magnitude: Float, deadZone: Float = 0.16) -> Float {
        guard magnitude.isFinite, magnitude > deadZone else { return 0 }
        let amount = (min(magnitude, 1) - deadZone) / (1 - deadZone)
        return amount * (0.25 + 0.75 * amount)
    }

    mutating func sample(leftX: Float = 0, leftY: Float, right: SIMD2<Float>, pad: SIMD2<Float>,
                         bumper: Bool, leftBumper: Bool = false,
                         triggers: SIMD2<Float> = .zero, now: Double) -> GamepadEvent {
        let magnitude = hypot(right.x, right.y)
        let speed = Self.response(magnitude)
        // Lock the chosen axis until the thumb returns to center. A diagonal
        // zoom must not morph the projection as the stick springs back.
        let ax = abs(leftX), ay = abs(leftY)
        if max(ax, ay) <= 0.16 { axis = nil }
        // Releasing LB before the stick must never turn a jog into a lens change.
        // Keep the existing vertical zoom axis independent of the horizontal modifier.
        if jogging && (!leftBumper || bumper || ax <= 0.16) { axis = .blocked }
        if leftBumper && axis == .projection { axis = nil }
        if axis == nil {
            if leftBumper && ax > 0.16 && ax >= ay {
                axis = bumper ? .blocked : .jog
            } else if ax > 0.35 && ay <= ax * 0.325 { axis = .projection }
            else if ay > 0.16 && ay > ax { axis = .zoom }
        }
        let zoom = axis == .zoom ? Self.response(ay) : 0
        let slide = projecting ? Self.response(ax, deadZone: 0.35) : 0
        let jog = jogging ? Self.response(ax) : 0
        // Trigger pressure controls signed roll velocity, independent of both sticks.
        let roll = Self.response(triggers.y) - Self.response(triggers.x)
        let elapsed = Float(min(0.05, max(0, now - (lastTick ?? now))))
        lastTick = speed > 0 || zoom > 0 || slide > 0 || jog > 0 || roll != 0 ? now : nil
        var event = GamepadEvent()
        // Two projection intervals per second at full travel.
        event.slide = (leftX < 0 ? -slide : slide) * 2 * elapsed
        // Square the response for fine positioning just outside the dead zone.
        event.jog = (leftX < 0 ? -1 : 1) * jog * jog * 12 * elapsed
        event.roll = roll * (.pi / 2) * elapsed
        if speed > 0 { event.look = right / magnitude * (speed * 0.85 * elapsed) }
        // At full deflection halve or double FOV once per second, independent of frame rate.
        event.zoom = (leftY < 0 ? -zoom : zoom) * log(2) * elapsed

        let previousScan = scanning
        scanning = false
        let x = abs(pad.x) > 0.5 ? (pad.x > 0 ? 1 : -1) : 0
        let y = abs(pad.y) > 0.5 ? (pad.y > 0 ? -1 : 1) : 0
        guard x != 0 || y != 0 else {
            direction = 0
            mode = .browse
            return event
        }
        // A modified press cannot become a browse command until the pad returns to neutral.
        let selected: Mode = leftBumper ? (bumper ? .blocked : .seek) : (bumper ? .projection : .browse)
        if selected != mode {
            direction = 0
            mode = mode == .browse ? selected : .blocked
        }
        guard mode != .blocked else { return event }
        let horizontal = mode == .projection || y == 0 || (x != 0 && y != direction)
        let step = horizontal ? x : y
        guard step != 0 else { direction = 0; return event }
        if step != direction {
            direction = step
            nextStep = now + (mode == .browse ? 0.30 : 0.45)
            repeatStart = nextStep
        } else if mode == .browse {
            scanning = previousScan
            guard now >= nextStep else { return event }
            scanning = true
            let rate = 6 + 18 * min(1, (now - repeatStart) / 2)
            // Keep fractional frames without replaying missed steps after a stall.
            nextStep = max(nextStep + 1 / rate, now + 1 / 60)
            event.action = .scan(step)
            return event
        } else if now >= nextStep {
            nextStep = now + (mode == .projection ? 0.32 : 0.22)
        } else {
            return event
        }
        switch mode {
        case .browse: event.action = .browse(step)
        case .projection: event.action = .projection(step)
        case .seek: event.action = .seek(5 * step)
        case .blocked: break
        }
        return event
    }

    var moving: Bool { lastTick != nil || axis != nil }
}

/// One monitor per viewer window. The timer runs only while a control is deflected.
@MainActor
final class GamepadMonitor: NSObject {
    private var controller: GCController?
    private var timer: Timer?
    private var motion = GamepadMotion()
    private let active: () -> Bool
    private let send: (GamepadEvent) -> Void

    init(devices: [GCController] = GCController.controllers(),
         active: @escaping () -> Bool, send: @escaping (GamepadEvent) -> Void) {
        self.active = active
        self.send = send
        super.init()
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(connected), name: .GCControllerDidConnect, object: nil)
        center.addObserver(self, selector: #selector(disconnected), name: .GCControllerDidDisconnect, object: nil)
        attach(devices)
    }

    @objc private func connected(_ note: Notification) {
        if controller == nil { attach() }
    }

    @objc private func disconnected(_ note: Notification) {
        guard let old = note.object as? GCController, old === controller else { return }
        detach()
        attach(excluding: old)
    }

    private func attach(_ devices: [GCController] = GCController.controllers(), excluding old: GCController? = nil) {
        guard let device = devices.first(where: { $0 !== old && $0.extendedGamepad != nil }),
              let pad = device.extendedGamepad else { return }
        controller = device
        // Game Controller delivers events on the main queue by default.
        // Holding a face button must not repeat, even during stick motion.
        func bind(_ button: GCControllerButtonInput, _ action: GamepadEvent.Action) {
            button.pressedChangedHandler = { [weak self] _, _, pressed in
                guard pressed, let self, self.active() else { return }
                self.send(GamepadEvent(action: action))
            }
        }
        bind(pad.leftShoulder, .prepareJog)
        bind(pad.buttonA, .togglePlayback)
        bind(pad.buttonX, .toggleControls)
        bind(pad.buttonY, .toggleFilmstrip)
        bind(pad.buttonB, .resetView)
        pad.valueChangedHandler = { [weak self] pad, element in
            guard let self, self.timer == nil || element === pad.dpad ||
                    element === pad.rightShoulder || element === pad.leftShoulder else { return }
            self.tick()
        }
    }

    @objc private func tick() {
        guard active(), let pad = controller?.extendedGamepad else { stopTimer(); return }
        func axes(_ input: GCControllerDirectionPad) -> SIMD2<Float> {
            SIMD2(input.xAxis.value, input.yAxis.value)
        }
        let dpad = axes(pad.dpad)
        let wasJogging = motion.jogging
        let wasProjecting = motion.projecting
        let wasScanning = motion.scanning
        let left = axes(pad.leftThumbstick)
        let event = motion.sample(leftX: left.x, leftY: left.y, right: axes(pad.rightThumbstick),
                                  pad: dpad, bumper: pad.rightShoulder.isPressed,
                                  leftBumper: pad.leftShoulder.isPressed,
                                  triggers: SIMD2(pad.leftTrigger.value, pad.rightTrigger.value),
                                  now: ProcessInfo.processInfo.systemUptime)
        if wasJogging && !motion.jogging { send(GamepadEvent(action: .endJog)) }
        if wasScanning && !motion.scanning { send(GamepadEvent(action: .endBrowse)) }
        if wasProjecting && !motion.projecting { send(GamepadEvent(action: .endSlide)) }
        if event.action != .none || event.look != .zero || event.zoom != 0 || event.roll != 0 || event.slide != 0 || event.jog != 0 {
            send(event)
        }
        guard motion.moving || abs(dpad.x) > 0.5 || abs(dpad.y) > 0.5 else { stopTimer(); return }
        if timer == nil {
            let timer = Timer(timeInterval: 1 / 60, target: self, selector: #selector(tick), userInfo: nil, repeats: true)
            self.timer = timer
            RunLoop.main.add(timer, forMode: .common)
        }
    }

    private func stopTimer() {
        if motion.jogging { send(GamepadEvent(action: .endJog)) }
        if motion.scanning { send(GamepadEvent(action: .endBrowse)) }
        if motion.projecting { send(GamepadEvent(action: .endSlide)) }
        timer?.invalidate()
        timer = nil
        motion = GamepadMotion()
    }

    private func detach() {
        stopTimer()
        controller?.extendedGamepad?.leftShoulder.pressedChangedHandler = nil
        controller?.extendedGamepad?.buttonA.pressedChangedHandler = nil
        controller?.extendedGamepad?.buttonX.pressedChangedHandler = nil
        controller?.extendedGamepad?.buttonY.pressedChangedHandler = nil
        controller?.extendedGamepad?.buttonB.pressedChangedHandler = nil
        controller?.extendedGamepad?.valueChangedHandler = nil
        controller = nil
    }

    func stop() {
        NotificationCenter.default.removeObserver(self)
        detach()
    }
}
