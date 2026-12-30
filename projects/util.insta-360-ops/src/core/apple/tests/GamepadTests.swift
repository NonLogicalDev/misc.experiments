import Foundation
import GameController

@main
struct GamepadTests {
    @MainActor static func main() {
        let zero = SIMD2<Float>.zero
        let right = SIMD2<Float>(1, 0)
        let up = SIMD2<Float>(0, 1)
        for frequency in [30, 60, 120] {
            var motion = GamepadMotion()
            var total = zero
            var zoom: Float = 0, roll: Float = 0
            for i in 0...frequency {
                let event = motion.sample(leftY: 1, right: right, pad: zero, bumper: false,
                                          triggers: up, now: Double(i) / Double(frequency))
                total += event.look
                zoom += event.zoom
                roll += event.roll
            }
            precondition(abs(total.x - 0.85) < 0.0001 && total.y == 0)
            precondition(abs(exp(-zoom) - 0.5) < 0.0001 && abs(roll - .pi / 2) < 0.0001)
            let reverse = motion.sample(leftY: -1, right: -right, pad: zero, bumper: false, triggers: right, now: 20)
            precondition(reverse.look.x < 0 && reverse.look.x > -0.05 && reverse.zoom < 0 && reverse.roll < 0)
            let fine = motion.sample(leftY: 0.25, right: up / 4, pad: zero, bumper: false, triggers: right / 4, now: 21)
            precondition(fine.look.y > 0 && fine.look.y < 0.005 && fine.zoom > 0 && fine.zoom < 0.005)
            precondition(fine.roll < 0 && fine.roll > reverse.roll / 10)
            let idle = motion.sample(leftY: 0.1, right: SIMD2(0.1, 0.1), pad: zero, bumper: false,
                                     triggers: SIMD2(0.75, 0.75), now: 22)
            precondition(idle.look == zero && idle.zoom == 0 && idle.roll == 0 && !motion.moving)
            precondition(motion.sample(leftY: 0, right: right, pad: zero, bumper: false, now: 23).look == zero)
            let diagonal = motion.sample(leftY: 0, right: up + right, pad: zero, bumper: false, now: 24).look
            precondition(abs(hypot(diagonal.x, diagonal.y) - 0.85 * 0.05) < 0.0001)
        }

        for frequency in [30, 60, 120] {
            var stick = GamepadMotion()
            var distance: Float = 0
            for i in 0...frequency {
                let event = stick.sample(leftX: 1, leftY: 0.2, right: zero, pad: zero,
                                         bumper: false, now: Double(i) / Double(frequency))
                precondition(event.zoom == 0)
                distance += event.slide
            }
            precondition(abs(distance - 2) < 0.0001)
        }
        for frequency in [30, 60, 120] {
            for direction: Float in [-1, 1] {
                var stick = GamepadMotion()
                var seconds: Float = 0
                for i in 0...frequency {
                    let event = stick.sample(leftX: direction, leftY: 0.2, right: right, pad: zero,
                                             bumper: false, leftBumper: true, now: Double(i) / Double(frequency))
                    precondition(event.zoom == 0 && event.slide == 0 && (i == 0 || event.look.x > 0))
                    seconds += event.jog
                }
                precondition(abs(seconds - direction * 12) < 0.0001)
                let fine = stick.sample(leftX: 0.3, leftY: 0, right: zero, pad: zero,
                                        bumper: false, leftBumper: true, now: 1.05)
                precondition(fine.jog > 0 && fine.jog < 0.005)
                let neutral = stick.sample(leftX: 0.1, leftY: 0, right: zero, pad: zero,
                                           bumper: false, leftBumper: true, now: 1.1)
                precondition(neutral.jog == 0 && !stick.moving)
            }
        }
        var axis = GamepadMotion()
        func deflect(_ x: Float, _ y: Float, _ time: Double) -> GamepadEvent {
            axis.sample(leftX: x, leftY: y, right: zero, pad: zero, bumper: false, now: time)
        }
        _ = deflect(0.34, 0, 0)
        precondition(!axis.moving)
        _ = deflect(0.8, 0.4, 1)
        precondition(!axis.projecting)
        _ = deflect(0.2, 1, 2)
        precondition(deflect(0.3, 0.7, 2.02).zoom > 0)
        precondition(deflect(0.9, 0.1, 2.04).slide == 0 && !axis.projecting)
        _ = deflect(0, 0, 3)
        _ = deflect(-0.8, 0.2, 4)
        precondition(deflect(-0.8, 0.2, 4.02).slide < 0 && axis.projecting)
        precondition(deflect(0.1, 0.7, 4.04).zoom == 0)
        _ = deflect(0, 0, 5)
        precondition(!axis.moving && !axis.projecting)

        // Exercise Apple's normalized button/axis representation without a paired controller.
        let controller = GCController.withExtendedGamepad()
        let pad = controller.extendedGamepad!.dpad
        var motion = GamepadMotion()
        func step(_ value: SIMD2<Float>, _ time: Double, rb: Bool = false, lb: Bool = false) -> GamepadEvent.Action {
            pad.setValueForXAxis(value.x, yAxis: value.y)
            let axes = SIMD2(pad.xAxis.value, pad.yAxis.value)
            let event = motion.sample(leftY: 0, right: zero, pad: axes, bumper: rb, leftBumper: lb, now: time)
            return event.action
        }
        precondition(step(right, 0) == .browse(1))
        precondition(step(right, 0.29) == .none)
        precondition(step(right, 0.30) == .scan(1))
        precondition(step(right, 0.45) == .none && motion.scanning)
        precondition(step(right, 0.47) == .scan(1))
        precondition(step(zero, 0.71) == .none)
        precondition(step(up, 0.72) == .browse(-1))
        precondition(step(up + right, 0.73) == .none)
        precondition(step(-up, 0.74) == .browse(1))
        precondition(step(-right, 0.75) == .browse(-1))
        precondition(step(zero, 0.76) == .none)
        precondition(step(right, 1, rb: true) == .projection(1))
        precondition(step(right, 1.46, rb: true) == .projection(1))
        precondition(step(right, 1.71, rb: true) == .none)
        precondition(step(-right, 1.8, rb: true) == .projection(-1))
        precondition(step(-right, 2) == .none)
        precondition(step(-right, 3) == .none)
        precondition(step(zero, 4) == .none)
        precondition(step(up, 5, rb: true) == .none)
        precondition(step(-up, 6, rb: true) == .none)
        precondition(step(-up, 7) == .none)
        precondition(step(zero, 8) == .none)
        precondition(step(-right, 9) == .browse(-1))
        precondition(step(zero, 10) == .none)
        precondition(step(right, 11, lb: true) == .seek(5))
        precondition(step(right, 11.44, lb: true) == .none)
        precondition(step(right, 11.46, lb: true) == .seek(5))
        precondition(step(right, 11.69, lb: true) == .seek(5))
        precondition(step(-right, 12, lb: true) == .seek(-5))
        precondition(step(up, 12.1, lb: true) == .none)
        precondition(step(-up, 12.2, lb: true) == .seek(5))
        precondition(step(-up, 13) == .none)
        precondition(step(-up, 14) == .none)
        precondition(step(zero, 15) == .none)
        precondition(step(right, 16, rb: true, lb: true) == .none)
        precondition(step(right, 17, rb: true) == .none)
        precondition(step(right, 18) == .none)
        precondition(step(zero, 19) == .none)
        precondition(step(up, 20, lb: true) == .seek(-5))
        precondition(step(zero, 21) == .none)
        precondition(step(right, 22) == .browse(1))

        precondition(step(zero, 23) == .none)
        precondition(step(right, 30) == .browse(1))
        var counts = [0, 0, 0, 0]
        for tick in 0..<240 {
            if step(right, 30.30 + Double(tick) / 60) == .scan(1) { counts[tick / 60] += 1 }
        }
        precondition(counts[0] < counts[1] && counts[1] < counts[2])
        precondition((23...25).contains(counts[2]) && (23...25).contains(counts[3]))
        precondition(step(-right, 35) == .browse(-1) && !motion.scanning)
        precondition(step(-right, 35.29) == .none)
        precondition(step(-right, 35.31) == .scan(-1))
        precondition(step(zero, 36) == .none && !motion.scanning)
        print("Files per second during hold: \(counts)")

        var actions: [GamepadEvent.Action] = []
        var jogSeconds: Float = 0
        var projection: Float = 0
        let monitor = GamepadMonitor(devices: [controller], active: { true }) {
            actions.append($0.action)
            jogSeconds += $0.jog
            projection += $0.slide
        }
        let button = controller.extendedGamepad!.buttonA
        button.setValue(1)
        button.setValue(0.9)
        button.setValue(0)
        button.setValue(1)
        button.setValue(0)
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.05))
        precondition(actions == [.togglePlayback, .togglePlayback], "A presses: \(actions)")
        actions.removeAll()
        // Apple's snapshot setters signal individual elements only. Deliver the profile
        // callbacks explicitly to exercise the monitor's live button and axis reads.
        let gamepad = controller.extendedGamepad!
        let lb = gamepad.leftShoulder
        let changed = gamepad.valueChangedHandler!
        lb.setValue(1)
        changed(gamepad, lb)
        pad.setValueForXAxis(-1, yAxis: 0)
        changed(gamepad, pad)
        button.setValue(1)
        button.setValue(0)
        lb.setValue(0)
        changed(gamepad, lb)
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.05))
        pad.setValueForXAxis(0, yAxis: 0)
        changed(gamepad, pad)
        precondition(actions.filter { $0 != .prepareJog } == [.seek(-5), .togglePlayback] && actions.contains(.prepareJog), "LB + D-pad and A: \(actions)")
        actions.removeAll()
        for face in [gamepad.buttonX, gamepad.buttonY, gamepad.buttonB] {
            face.setValue(1)
            face.setValue(0.9)
            face.setValue(0)
            RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.04))
        }
        precondition(actions == [.toggleControls, .toggleFilmstrip, .resetView])
        actions.removeAll()
        pad.setValueForXAxis(1, yAxis: 0)
        changed(gamepad, pad)
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.39))
        pad.setValueForXAxis(0, yAxis: 0)
        changed(gamepad, pad)
        precondition(actions.first == .browse(1) && actions.contains(.scan(1)) && actions.last == .endBrowse)
        actions.removeAll()
        lb.setValue(1)
        changed(gamepad, lb)
        gamepad.leftThumbstick.setValueForXAxis(-0.8, yAxis: 0.12)
        changed(gamepad, gamepad.leftThumbstick)
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.08))
        precondition(jogSeconds < 0)
        lb.setValue(0)
        changed(gamepad, lb)
        let released = jogSeconds
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.05))
        gamepad.leftThumbstick.setValueForXAxis(0, yAxis: 0)
        changed(gamepad, gamepad.leftThumbstick)
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.05))
        precondition(jogSeconds == released && projection == 0 && actions.last == .endJog)
        precondition(actions.filter { $0 == .endJog }.count == 1)
        actions.removeAll()
        gamepad.leftThumbstick.setValueForXAxis(0.8, yAxis: 0.12)
        changed(gamepad, gamepad.leftThumbstick)
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.08))
        gamepad.leftThumbstick.setValueForXAxis(0, yAxis: 0)
        changed(gamepad, gamepad.leftThumbstick)
        RunLoop.main.run(until: Date(timeIntervalSinceNow: 0.05))
        monitor.stop()
        precondition(lb.pressedChangedHandler == nil && gamepad.buttonX.pressedChangedHandler == nil && gamepad.buttonY.pressedChangedHandler == nil)
        precondition(projection > 0 && actions.contains(.none) && actions.last == .endSlide)
        precondition(actions.filter { $0 == .endSlide }.count == 1)
        print("Gamepad motion, smooth projection, face buttons, browse and transport checks passed.")
    }
}
