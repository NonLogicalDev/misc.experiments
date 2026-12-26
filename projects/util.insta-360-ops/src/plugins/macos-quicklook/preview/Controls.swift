import AppKit

/// Keep the viewport full size. Only the floating controls intercept input.
@MainActor
final class PreviewCanvas: NSView {
    var activity: ((NSPoint) -> Void)?
    private var tracking: NSTrackingArea?

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let tracking { removeTrackingArea(tracking) }
        let area = NSTrackingArea(rect: .zero, options: [.inVisibleRect, .activeAlways, .mouseMoved,
                                                         .mouseEnteredAndExited], owner: self)
        addTrackingArea(area)
        tracking = area
    }

    override func mouseMoved(with event: NSEvent) { activity?(convert(event.locationInWindow, from: nil)) }
    override func mouseEntered(with event: NSEvent) { mouseMoved(with: event) }
    override func mouseExited(with event: NSEvent) { mouseMoved(with: event) }
}

@MainActor
final class PreviewControls: NSVisualEffectView {
    private let mode = NSSegmentedControl()
    private let reset = NSButton()
    private let more = NSButton()
    private let back = NSButton()
    private let forward = NSButton()
    private let play = NSButton()
    private let elapsed = NSTextField(labelWithString: "")
    private let remaining = NSTextField(labelWithString: "")
    private let divider = NSView()
    private let slider = NSSlider()
    private var layoutWidth: CGFloat?
    private var movie = false
    private var spherical = true
    private var playing = false
    private var pointerOverControls: Bool?
    private var autoHide: Task<Void, Never>?

    var onMode: ((Bool) -> Void)?
    var onPlay: (() -> Void)?
    var onSeek: ((Double) -> Void)?
    var onMove: ((Int) -> Void)?
    var position: Double { slider.doubleValue }

    init() {
        super.init(frame: .zero)
        appearance = NSAppearance(named: .darkAqua)
        material = .hudWindow
        blendingMode = .withinWindow
        state = .active
        wantsLayer = true
        layer?.cornerRadius = 18
        layer?.cornerCurve = .continuous
        layer?.masksToBounds = true
        layer?.borderWidth = 0.5
        layer?.borderColor = NSColor.white.withAlphaComponent(0.24).cgColor
        divider.wantsLayer = true
        divider.layer?.backgroundColor = NSColor.white.withAlphaComponent(0.23).cgColor
        addSubview(divider)

        mode.font = .systemFont(ofSize: 12, weight: .medium)
        mode.segmentCount = 2
        mode.segmentStyle = .rounded
        mode.trackingMode = .selectOne
        mode.target = self
        mode.action = #selector(chooseProjection)
        for (i, name) in ["Look Around", "Panorama"].enumerated() {
            mode.setImage(NSImage(systemSymbolName: i == 0 ? "globe" : "pano",
                                  accessibilityDescription: name), forSegment: i)
            mode.setToolTip(i == 0 ? "Drag or swipe to pan. Pinch or scroll to zoom."
                                    : "Show the entire photo, then click a point to look there.", forSegment: i)
        }
        mode.selectedSegment = 0
        addSubview(mode)
        for label in [elapsed, remaining] {
            label.font = .monospacedDigitSystemFont(ofSize: 11, weight: .medium)
            label.textColor = .white
            label.alignment = .center
            addSubview(label)
        }
        remaining.textColor = NSColor.white.withAlphaComponent(0.8)
        slider.controlSize = .small
        slider.trackFillColor = .white
        slider.isContinuous = true
        slider.target = self
        slider.action = #selector(scrub)
        slider.setAccessibilityLabel("Playback position")
        addSubview(slider)
        for button in [play, back, forward, reset, more] {
            button.isBordered = false
            button.title = ""
            button.imagePosition = .imageOnly
            button.contentTintColor = .white
            button.target = self
            addSubview(button)
        }
        play.action = #selector(toggle)
        back.action = #selector(skip)
        forward.action = #selector(skip)
        reset.action = #selector(recenter)
        more.action = #selector(options)
        symbol(back, "gobackward.10", "Back 10 seconds")
        symbol(forward, "goforward.10", "Forward 10 seconds")
        symbol(reset, "scope", "Reset view")
        symbol(more, "ellipsis.circle", "Pan and zoom")
    }

    required init?(coder: NSCoder) { fatalError() }

    private func symbol(_ button: NSButton, _ name: String, _ description: String) {
        button.toolTip = description
        button.setAccessibilityLabel(description)
        button.image = NSImage(systemSymbolName: name, accessibilityDescription: description)?
            .withSymbolConfiguration(.init(pointSize: button == play ? 16 : 15, weight: .medium))
    }

    func configure(duration: Double?, spherical: Bool) {
        layoutWidth = nil
        pointerOverControls = nil
        movie = duration != nil
        self.spherical = spherical
        mode.selectedSegment = 0
        slider.maxValue = duration ?? 1
        updateTime(0)
        transport(playing: false)
        isHidden = false
        place()
    }

    func place() {
        guard let parent = superview else { return }
        let width = max(0, min(parent.bounds.width - 20, movie ? 580 : 330))
        frame = NSRect(x: floor((parent.bounds.width - width) / 2), y: parent.bounds.height < 200 ? 6 : 14,
                       width: width, height: 40)
        let w = bounds.width
        guard layoutWidth != w else { return }
        layoutWidth = w
        for v in [mode, reset, more, play, back, forward, elapsed, remaining, slider, divider] as [NSView] { v.isHidden = true }
        func put(_ v: NSView, _ x: CGFloat, _ width: CGFloat, _ height: CGFloat = 30) {
            v.isHidden = false
            v.frame = NSRect(x: x, y: (40 - height) / 2, width: width, height: height)
        }
        var end = w - 7
        if spherical && w >= 184 {
            put(more, end - 30, 30)
            end -= 30
            if w >= 235 {
                put(reset, end - 30, 30)
                end -= 30
            }
            put(divider, end - 4, 1, 18)
            end -= 10
        }
        if !movie {
            let text = end >= 250
            for (i, title) in ["Look Around", "Panorama"].enumerated() {
                mode.setLabel(text ? title : "", forSegment: i)
                mode.setWidth(max(30, (end - 14) / 2), forSegment: i)
            }
            put(mode, 8, max(0, end - 8), 26)
            return
        }
        var x: CGFloat = 7
        if w >= 365 { put(back, x, 30); x += 30 }
        put(play, x, 32)
        x += 32
        if w >= 365 { put(forward, x, 30); x += 30 }
        if w >= 275 { put(elapsed, x, 52, 15); x += 52 }
        if w >= 430 { end -= 58; put(remaining, end, 58, 15) }
        if end > x + 28 { put(slider, x + 3, end - x - 6, 20) }
    }

    func transport(playing: Bool, ended: Bool = false, retry: Bool = false) {
        self.playing = playing
        if ended || retry {
            symbol(play, "arrow.counterclockwise", retry ? "Retry" : "Replay")
        } else {
            symbol(play, playing ? "pause.fill" : "play.fill", playing ? "Pause" : "Play")
        }
        reveal()
    }

    func pointer(at point: NSPoint) {
        pointerOverControls = frame.insetBy(dx: -8, dy: -8).contains(point)
        reveal()
    }

    private func reveal() {
        autoHide?.cancel()
        alphaValue = 1
        // Only auto-hide in hosts that send pointer movement. An embedded
        // Finder preview without tracking must always have a visible pause.
        guard (playing || !movie), pointerOverControls == false, !NSWorkspace.shared.isVoiceOverEnabled else { return }
        autoHide = Task { [weak self] in
            try? await Task.sleep(for: .seconds(2.5))
            guard !Task.isCancelled, let self, self.slider.cell?.isHighlighted != true else { return }
            await NSAnimationContext.runAnimationGroup { context in
                context.duration = 0.18
                self.animator().alphaValue = 0
            }
        }
    }

    func updateTime(_ seconds: Double) {
        if slider.cell?.isHighlighted != true { slider.doubleValue = seconds }
        func stamp(_ t: Double) -> String { String(format: "%d:%02d", Int(t) / 60, Int(t) % 60) }
        elapsed.stringValue = stamp(slider.doubleValue)
        remaining.stringValue = "−" + stamp(ceil(max(0, slider.maxValue - slider.doubleValue)))
    }

    func selectOverview(_ overview: Bool) {
        mode.selectedSegment = overview ? 1 : 0
    }

    @objc private func chooseProjection() { onMode?(mode.selectedSegment == 1) }
    @objc private func toggle() { onPlay?() }
    @objc private func recenter() { onMove?(2) }
    @objc private func scrub() { updateTime(position); onSeek?(position) }
    @objc private func skip(_ sender: NSButton) {
        onSeek?(max(0, min(slider.maxValue, position + (sender === back ? -10 : 10))))
    }
    @objc private func options(_ sender: NSButton) {
        let menu = NSMenu()
        for (i, title) in ["Pan Left", "Look Up", "Reset View", "Look Down", "Pan Right", "Zoom In", "Zoom Out"].enumerated() {
            if i == 5 { menu.addItem(.separator()) }
            let item = menu.addItem(withTitle: title, action: #selector(moveView), keyEquivalent: "")
            item.target = self
            item.tag = i
        }
        menu.popUp(positioning: nil, at: NSPoint(x: 0, y: sender.bounds.maxY), in: sender)
    }
    @objc private func moveView(_ item: NSMenuItem) { onMove?(item.tag) }
}
