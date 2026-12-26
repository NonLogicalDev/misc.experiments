import AppKit
import AVFoundation
import QuickLookUI

// Constructed on a worker thread, then read by the playback timer.
private final class Camera: @unchecked Sendable {
    let calibration: [Float]
    private let handle: UnsafeMutableRawPointer

    init(_ url: URL, split: Bool = false) throws {
        var values = [Float](repeating: 0, count: 23)
        guard let handle = url.path.withCString({ x5_open_video($0, split ? 1 : 0, &values) }) else {
            throw CocoaError(.fileReadCorruptFile)
        }
        self.handle = handle
        calibration = values
    }

    func rotation(_ seconds: Double) -> [Float] {
        var matrix = [Float](repeating: 0, count: 9)
        x5_rotation(handle, seconds, &matrix)
        return matrix
    }

    deinit { x5_close(handle) }
}

@MainActor
final class PreviewProvider: NSViewController, QLPreviewingController {
    private var camera: Camera?
    private var video: (any MovieReader)?
    private var viewport: Viewport?
    private var playback: Task<Void, Never>?
    private var load: Task<Void, Never>?
    private let poster = NSImageView()
    private let label = NSTextField(labelWithString: "")
    private let controls = PreviewControls()
    private var playing = false
    private var ended = false
    private var showingOverview = false

    override func loadView() {
        let canvas = PreviewCanvas(frame: NSRect(x: 0, y: 0, width: 960, height: 540))
        view = canvas
        canvas.activity = { [weak self] point in self?.controls.pointer(at: point) }
        view.wantsLayer = true
        view.layer?.backgroundColor = NSColor.black.cgColor
        poster.imageScaling = .scaleProportionallyUpOrDown
        poster.frame = view.bounds
        poster.autoresizingMask = [.width, .height]
        view.addSubview(poster)

        controls.isHidden = true
        controls.onMode = { [weak self] overview in
            self?.showingOverview = overview
            self?.updateOverview()
        }
        controls.onPlay = { [weak self] in self?.toggle() }
        controls.onMove = { [weak self] tag in self?.navigate(tag) }
        controls.onSeek = { [weak self] time in self?.seek(time) }
        view.addSubview(controls)
        label.font = .systemFont(ofSize: 12, weight: .medium)
        label.textColor = .white
        label.drawsBackground = true
        label.backgroundColor = .black.withAlphaComponent(0.7)
        label.lineBreakMode = .byTruncatingTail
        label.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(label)
        NSLayoutConstraint.activate([
            label.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            label.topAnchor.constraint(equalTo: view.topAnchor, constant: 12),
            label.widthAnchor.constraint(lessThanOrEqualTo: view.widthAnchor, constant: -20)
        ])
    }

    override func viewDidLayout() {
        super.viewDidLayout()
        controls.place()
    }

    func preparePreviewOfFile(at url: URL) async throws {
        _ = view
        load?.cancel()
        playback?.cancel()
        playing = false
        ended = false
        viewport?.removeFromSuperview()
        viewport = nil
        video = nil
        camera = nil
        poster.isHidden = false
        poster.image = nil
        label.stringValue = ""
        showingOverview = false
        controls.isHidden = true
        let isVideo = url.pathExtension.lowercased() == "insv"
        preferredContentSize = NSSize(width: 1000, height: 600)
        if url.pathExtension.lowercased() == "lrv" {
            let proxy = try await LRV(url: url)
            if !proxy.dual {
                try begin(proxy, nil)
                return
            }
            let still = try await Task.detached { try Poster(url: url).image() }.value
            poster.image = NSImage(cgImage: still, size: .zero)
            load = Task { [weak self] in
                do {
                    let camera = try await Task.detached { try Camera(url) }.value
                    try Task.checkCancellation()
                    try self?.begin(proxy, camera)
                } catch {
                    if !Task.isCancelled { self?.label.stringValue = "Embedded proxy preview" }
                }
            }
            return
        }
        guard isVideo else {
            let still = try await Task.detached { try Poster(url: url).image() }.value
            poster.image = NSImage(cgImage: still, size: .zero)
            if let viewport = try? Viewport(panorama: still) {
                attach(viewport)
                poster.isHidden = true
                controls.configure(duration: nil, spherical: true)
                viewport.onPick = { [weak self] in
                    self?.showingOverview = false
                    self?.updateOverview()
                }
                upgradePhoto(url, in: viewport)
            }
            return
        }
        // An X3 rear file can be a plain MP4 with no trailer or poster.
        if let still = await Task.detached(operation: { try? Poster(url: url).image() }).value {
            poster.image = NSImage(cgImage: still, size: .zero)
        }
        label.stringValue = "Preparing 360° playback…"
        load = Task { [weak self] in
            do {
                let video = try await Video(url: url)
                try Task.checkCancellation()
                let rig = try await Task.detached(priority: .userInitiated) {
                    try Camera(video.primaryURL, split: video.split)
                }.value
                try Task.checkCancellation()
                try self?.begin(video, rig)
            } catch Video.PairError.inaccessible {
                // Finder can grant access to only the selected file. Keep its poster if present.
                if !Task.isCancelled {
                    self?.label.stringValue = "Quick Look needs both lens files. Open the pair in Insta360 Viewer."
                }
            } catch Video.PairError.mismatched {
                if !Task.isCancelled { self?.label.stringValue = "The two lens tracks do not match." }
            } catch {
                if !Task.isCancelled { self?.label.stringValue = "Unable to start 360° playback" }
            }
        }
    }

    private func upgradePhoto(_ url: URL, in viewport: Viewport) {
        guard let device = viewport.device else { return }
        let decode = Task.detached(priority: .userInitiated) {
            let camera = try Camera(url)
            try Task.checkCancellation()
            let photo = try LensPhoto(url: url, device: device)
            return (camera, photo)
        }
        load = Task { [weak self, weak viewport] in
            do {
                let (camera, photo) = try await withTaskCancellationHandler {
                    try await decode.value
                } onCancel: {
                    decode.cancel()
                }
                guard !Task.isCancelled, let self, let viewport, self.viewport === viewport else { return }
                try viewport.upgrade(photo, calibration: camera.calibration, rotation: camera.rotation(0))
                self.updateOverview()
                self.poster.image = nil
            } catch {
                if !Task.isCancelled {
                    self?.label.stringValue = "Embedded preview · Full resolution unavailable"
                }
            }
        }
    }

    private func begin(_ video: any MovieReader, _ camera: Camera?) throws {
        if let camera {
            let viewport = try Viewport()
            viewport.configure(camera.calibration)
            attach(viewport)
            viewport.isHidden = true
        }
        self.video = video
        self.camera = camera

        label.stringValue = ""
        controls.configure(duration: video.duration, spherical: camera != nil)
        run(from: 0, playThrough: true)
    }

    private func attach(_ viewport: Viewport) {
        viewport.frame = view.bounds
        viewport.autoresizingMask = [.width, .height]
        view.addSubview(viewport, positioned: .below, relativeTo: controls)
        self.viewport = viewport
    }

    private func updateOverview() {
        guard let viewport else { return }
        viewport.overview = showingOverview
        controls.selectOverview(showingOverview)
        viewport.needsDisplay = true
    }

    private func navigate(_ tag: Int) {
        if showingOverview {
            showingOverview = false
            updateOverview()
        }
        let step = Float.pi / 4
        switch tag {
        case 0: viewport?.pan(horizontal: -step, vertical: 0)
        case 1: viewport?.pan(horizontal: 0, vertical: step)
        case 3: viewport?.pan(horizontal: 0, vertical: -step)
        case 4: viewport?.pan(horizontal: step, vertical: 0)
        case 5: viewport?.zoom(0.2)
        case 6: viewport?.zoom(-0.2)
        default: viewport?.reset()
        }
    }

    private func run(from start: Double, playThrough: Bool) {
        guard let video else { return }
        playback?.cancel()
        playing = playThrough
        ended = false
        label.stringValue = ""
        controls.transport(playing: playing)
        playback = Task { [weak self] in
            var seek: Double? = start
            var origin: Double?
            do {
                while !Task.isCancelled {
                    guard let frame = try await video.nextFrame(seek: seek) else {
                        guard !Task.isCancelled else { return }
                        self?.playing = false
                        self?.ended = true
                        self?.controls.transport(playing: false, ended: true)
                        return
                    }
                    seek = nil
                    let now = ProcessInfo.processInfo.systemUptime
                    if origin == nil { origin = now - frame.time }
                    let wait = (origin ?? now) + frame.time - now
                    if wait > 0 { try await Task.sleep(for: .seconds(min(wait, 1))) }
                    try Task.checkCancellation()
                    guard let self else { return }
                    switch frame {
                    case .pair(let pair):
                        guard let viewport = self.viewport, let camera = self.camera else { return }
                        viewport.isHidden = false
                        try viewport.show(pair, rotation: camera.rotation(pair.time))
                        self.poster.isHidden = true
                    case .flat(let image, _):
                        self.poster.image = NSImage(cgImage: image, size: .zero)
                        self.poster.isHidden = false
                    }
                    self.controls.updateTime(frame.time)
                    if !playThrough { break }
                }
            } catch {
                if !Task.isCancelled {
                    self?.label.stringValue = "Video unavailable (\((error as NSError).code))"
                    self?.playing = false
                    self?.controls.transport(playing: false, retry: true)
                }
            }
        }
    }

    @objc private func toggle() {
        if playing {
            playback?.cancel()
            controls.transport(playing: false)
            playing = false
        } else {
            run(from: ended ? 0 : controls.position, playThrough: true)
        }
    }

    private func seek(_ seconds: Double) {
        guard let video else { return }
        let t = min(seconds, max(0, video.duration - 0.04))
        controls.updateTime(t)
        run(from: t, playThrough: playing)
    }

    override func viewWillDisappear() {
        super.viewWillDisappear()
        load?.cancel()
        playback?.cancel()
        video = nil
        camera = nil
    }
}
