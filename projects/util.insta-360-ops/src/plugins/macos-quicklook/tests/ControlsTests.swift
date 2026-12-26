import AppKit

@main
struct ControlsTests {
    @MainActor static func main() throws {
        _ = NSApplication.shared
        let parent = NSView(frame: NSRect(x: 0, y: 0, width: 800, height: 300))
        let hud = PreviewControls()
        parent.addSubview(hud)
        var seeks: [Double] = []
        var moves: [Int] = []
        var panorama = false
        var plays = 0
        hud.onSeek = { seeks.append($0) }
        hud.onMove = { moves.append($0) }
        hud.onMode = { panorama = $0 }
        hud.onPlay = { plays += 1 }

        for width in [180, 240, 320, 400, 600, 1200] {
            parent.setFrameSize(NSSize(width: width, height: 300))
            for (duration, sphere) in [(nil, true), (78.0, true), (78.0, false)] {
                hud.configure(duration: duration, spherical: sphere)
                parent.layoutSubtreeIfNeeded()
                precondition(parent.bounds.contains(hud.frame))
                let controls = hud.subviews.compactMap { $0 as? NSControl }.filter { !$0.isHidden }
                for control in controls {
                    precondition(hud.bounds.contains(control.frame))
                    precondition(!controls.contains { $0 !== control && $0.frame.intersects(control.frame) })
                    if let button = control as? NSButton {
                        precondition(button.image != nil && button.toolTip != nil)
                    }
                }
                precondition(controls.contains { $0 is NSSlider } == (duration != nil))
                precondition(controls.contains { $0 is NSSegmentedControl } == (duration == nil))
                if width >= 320 {
                    precondition(controls.contains { $0.toolTip == "Reset view" } == sphere)
                }
            }
        }
        func press(_ title: String) {
            let button = hud.subviews.first { !$0.isHidden && $0.toolTip == title } as! NSButton
            button.performClick(nil)
        }
        hud.configure(duration: nil, spherical: true)
        let mode = hud.subviews.compactMap { $0 as? NSSegmentedControl }.first!
        mode.selectedSegment = 1
        mode.sendAction(mode.action, to: mode.target)
        precondition(panorama)
        press("Reset view")
        precondition(moves == [2])

        hud.configure(duration: 78, spherical: true)
        press("Play")
        hud.transport(playing: true)
        press("Pause")
        hud.transport(playing: false, ended: true)
        press("Replay")
        precondition(plays == 3)
        press("Back 10 seconds")
        hud.updateTime(18)
        press("Forward 10 seconds")
        press("Back 10 seconds")
        hud.updateTime(75)
        press("Forward 10 seconds")
        let slider = hud.subviews.compactMap { $0 as? NSSlider }.first!
        slider.doubleValue = 33
        slider.sendAction(slider.action, to: slider.target)
        precondition(seeks == [0, 28, 8, 78, 33])
        let times = hud.subviews.compactMap { ($0 as? NSTextField)?.stringValue }
        precondition(times.contains("0:33") && times.contains("−0:45"))
        print("Quick Look layout, photo controls, transport, skip and seek tests passed.")
    }
}
