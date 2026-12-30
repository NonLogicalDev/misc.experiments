import AVFoundation
import SwiftUI

@MainActor
final class Playback: ObservableObject {
    @Published private(set) var viewport: Viewport?
    @Published private(set) var still: CGImage?
    @Published private(set) var flatPlayer: AVPlayer?
    @Published private(set) var message: String?
    @Published private(set) var duration = 0.0
    @Published private(set) var position = 0.0
    @Published private(set) var playing = false
    @Published private(set) var jogPosition: Double?
    @Published private(set) var jogResume: Bool?
    private var timeline: Timeline?
    private var frameRate = 30.0
    private var jogLimit = 12.0
    private var jogSpeed = 0.0
    private var lastUpdate = 0.0
    var onTap: (() -> Void)?
    @Published var overview = false {
        didSet { viewport?.overview = overview }
    }

    private var movie: (any MovieReader)?
    private var camera: Camera?
    private var task: Task<Void, Never>?
    private var player: AVPlayer?
    private var output: AVPlayerItemVideoOutput?

    private func install(_ view: Viewport) {
        view.onPick = { [weak self] in self?.overview = false }
        view.onTap = onTap
        view.overview = overview
        viewport = view
        still = nil
    }

    func open(_ url: URL, preview: Bool) async {
        let ext = url.pathExtension.lowercased()
        do {
            // Ask a Files provider to materialize only the selected file before handing it to AVFoundation.
            let source = url
            let url = preview ? source : try await Task.detached {
                try MediaImage.coordinate(source) { $0 }
            }.value
            try Task.checkCancellation()
            if ["insp", "insv", "lrv"].contains(ext) {
                if let poster = try? await Task.detached(operation: { try Poster(url: url).image() }).value {
                    try Task.checkCancellation()
                    if poster.width == 2 * poster.height { install(try Viewport(panorama: poster)) }
                    else { still = poster }
                }
                if ext == "insp" {
                    // The extension has a smaller memory budget. Leave the embedded sphere interactive.
                    if preview && viewport != nil { return }
                    guard let gpu = MTLCreateSystemDefaultDevice() else { throw CocoaError(.featureUnsupported) }
                    let decode = Task.detached(priority: .userInitiated) {
                        (try Camera(url), try LensPhoto(url: url, device: gpu, preview: preview))
                    }
                    let (rig, image) = try await withTaskCancellationHandler {
                        try await decode.value
                    } onCancel: { decode.cancel() }
                    try Task.checkCancellation()
                    let view = try viewport ?? Viewport(photo: true)
                    try view.upgrade(image, calibration: rig.calibration, rotation: rig.rotation(0))
                    install(view)
                    return
                }
                if ext == "insv" {
                    let video = try await Video(url: url)
                    camera = try await Task.detached { try Camera(video.primaryURL, split: video.split) }.value
                    movie = video
                    frameRate = video.frameRate
                } else {
                    let proxy = try await LRV(url: url)
                    if proxy.dual { camera = try await Task.detached { try Camera(url) }.value }
                    movie = proxy
                    frameRate = proxy.frameRate
                }
                try Task.checkCancellation()
                guard let movie, let frame = try await movie.nextFrame(seek: 0) else {
                    throw CocoaError(.fileReadCorruptFile)
                }
                try Task.checkCancellation()
                try present(frame, first: true)
                duration = movie.duration
            } else if ["mov", "mp4"].contains(ext) {
                try await openMovie(url)
            } else {
                let image = try await Task.detached {
                    let image = try MediaImage.still(url, limit: 8192)
                    return image.width == 2 * image.height ? try MediaImage.rgba(image) : image
                }.value
                try Task.checkCancellation()
                if image.width == 2 * image.height { install(try Viewport(panorama: image)) }
                else { still = image }
            }
        } catch {
            guard !Task.isCancelled else { return }
            switch error {
            case Video.PairError.inaccessible: message = "Open the folder containing both lens files in Viewer."
            case Video.PairError.mismatched: message = "The two lens tracks don’t match."
            default:
                message = viewport != nil || still != nil
                    ? "Showing the embedded preview. The original couldn’t be decoded."
                    : "Can’t read this file. Check the card connection and file format."
            }
        }
    }

    private func present(_ frame: MovieFrame, first: Bool = false) throws {
        switch frame {
        case .pair(let pair):
            guard let camera else { throw CocoaError(.fileReadCorruptFile) }
            let view = try first ? Viewport() : viewport
            guard let view else { throw CocoaError(.featureUnsupported) }
            if first { view.configure(camera.calibration) }
            try view.show(pair, rotation: camera.rotation(pair.time))
            if first { install(view) }
        case .flat(let image, _):
            viewport = nil
            still = image
        }
        position = frame.time
    }

    func toggle() {
        guard duration > 0 else { return }
        if let jogResume { self.jogResume = !jogResume; return }
        if playing { pause() }
        else { seek(position >= duration ? 0 : position, play: true) }
    }

    func prepareJog() {
        guard jogPosition == nil, let video = movie as? Video else { return }
        let buffer = timeline ?? Timeline(video)
        timeline = buffer
        let time = position
        Task { await buffer.prepare(at: time) }
    }

    func jog(by delta: Double) {
        movePlayhead(to: (jogPosition ?? position) + delta, dragging: false)
    }

    func movePlayhead(to seconds: Double, dragging: Bool) {
        guard duration > 0 else { return }
        let now = CACurrentMediaTime()
        let delta = seconds - (jogPosition ?? position)
        let dt = jogPosition == nil ? 1.0 / 60 : min(0.05, max(1.0 / 240, now - lastUpdate))
        let direct = dragging || abs(delta) >= 1
        let step = direct ? delta : min(jogLimit * dt, max(-jogLimit * dt, delta))
        jogSpeed = step / dt
        lastUpdate = now
        if jogPosition == nil {
            jogResume = playing
            stopPlayback()
            if timeline == nil, let video = movie as? Video { timeline = Timeline(video) }
            task = Task { await previewLoop() }
        }
        jogPosition = min(max(0, (jogPosition ?? position) + step), max(0, duration - 0.05))
    }

    private func previewLoop() async {
        let interval = 1 / min(60, max(1, frameRate))
        var next = CACurrentMediaTime()
        var last: (time: Double, coarse: Bool)?
        while !Task.isCancelled, let target = jogPosition {
            let now = CACurrentMediaTime()
            let speed = now - lastUpdate >= 0.1 ? 0 : jogSpeed
            if let last, abs(target - last.time) < 0.5 / frameRate && !(last.coarse && abs(speed) <= 15) {
                try? await Task.sleep(for: .seconds(interval))
                continue
            }
            last = (target, abs(speed) > 15)
            do {
                if let player {
                    let tolerance = CMTime(seconds: interval, preferredTimescale: 600)
                    let done = await player.seek(to: CMTime(seconds: target, preferredTimescale: 600),
                                                 toleranceBefore: tolerance, toleranceAfter: tolerance)
                    try Task.checkCancellation()
                    if done, let output, let frame = output.copyPixelBuffer(forItemTime: player.currentTime(),
                                                                            itemTimeForDisplay: nil) {
                        try viewport?.showPanorama(frame)
                    }
                } else if let movie {
                    if let timeline, let pair = try? await timeline.frame(at: target, speed: speed) {
                        let limit = await timeline.speedLimit
                        try Task.checkCancellation()
                        jogLimit = limit
                        try present(.pair(pair))
                    } else {
                        try Task.checkCancellation()
                        if let frame = try await movie.nextFrame(seek: target) {
                            try Task.checkCancellation()
                            try present(frame)
                        }
                    }
                }
            } catch {
                if Task.isCancelled { return }
                // Leave the last image visible. Releasing performs an original-quality seek.
            }
            next = max(next + interval, CACurrentMediaTime())
            try? await Task.sleep(for: .seconds(max(0, next - CACurrentMediaTime())))
        }
    }

    func endJog() {
        guard let target = jogPosition, let resume = jogResume else { return }
        seek(target, play: resume)
    }

    func pause() {
        jogPosition = nil
        jogResume = nil
        timeline = nil
        jogLimit = 12
        stopPlayback()
    }

    private func stopPlayback() {
        task?.cancel()
        task = nil
        playing = false
        player?.pause()
    }

    func seek(_ seconds: Double, play: Bool) {
        pause()
        startSeek(seconds, play: play)
    }

    private func startSeek(_ seconds: Double, play: Bool) {
        let start = min(max(0, seconds), max(0, duration - 0.05))
        playing = play
        position = start
        if let player {
            task = Task {
                defer { if !Task.isCancelled { self.task = nil } }
                guard !Task.isCancelled else { return }
                let exact = CMTime(seconds: start, preferredTimescale: 600)
                let finished = await player.seek(to: exact, toleranceBefore: .zero, toleranceAfter: .zero)
                if Task.isCancelled { return }
                guard finished else { playing = false; return }
                if play { player.play() }
                await follow(player)
            }
            return
        }
        guard let movie else { return }
        task = Task {
            defer { if !Task.isCancelled { self.task = nil } }
            do {
                var seek: Double? = start
                var origin: Double?
                repeat {
                    let frame = try await movie.nextFrame(seek: seek)
                    try Task.checkCancellation()
                    guard let frame else { position = duration; playing = false; break }
                    seek = nil
                    let now = CACurrentMediaTime()
                    if origin == nil { origin = now - frame.time }
                    let delay = (origin ?? now) + frame.time - now
                    if delay > 0 { try await Task.sleep(for: .seconds(delay)) }
                    try Task.checkCancellation()
                    try present(frame)
                } while play
            } catch {
                if !Task.isCancelled { playing = false; message = "Playback stopped. Check the source file." }
            }
        }
    }

    // Let AVPlayer handle audio, buffering and the playback clock for standard movies.
    private func openMovie(_ url: URL) async throws {
        let asset = AVURLAsset(url: url)
        let length = try await asset.load(.duration)
        guard let track = try await asset.loadTracks(withMediaType: .video).first,
              length.isNumeric, length.seconds > 0 else { throw CocoaError(.fileReadCorruptFile) }
        let (size, transform, rate) = try await track.load(.naturalSize, .preferredTransform, .nominalFrameRate)
        frameRate = rate.isFinite && rate > 0 ? Double(rate) : 30
        try Task.checkCancellation()
        let item = AVPlayerItem(asset: asset)
        if size.width == 2 * size.height && transform.isIdentity {
            let video = AVPlayerItemVideoOutput(pixelBufferAttributes: [
                kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
                kCVPixelBufferMetalCompatibilityKey as String: true,
                kCVPixelBufferIOSurfacePropertiesKey as String: [String: Int]()
            ])
            item.add(video)
            output = video
            install(try Viewport(panoramaVideo: true))
        }
        let player = AVPlayer(playerItem: item)
        self.player = player
        if output == nil { flatPlayer = player }
        duration = length.seconds
        seek(0, play: false)
    }

    private func follow(_ player: AVPlayer) async {
        let deadline = CACurrentMediaTime() + 10
        while !Task.isCancelled {
            let time = player.currentTime()
            if player.currentItem?.status == .failed || (!playing && CACurrentMediaTime() > deadline) {
                message = "This movie couldn’t be decoded."
                pause()
                return
            }
            if time.isNumeric {
                if let output, output.hasNewPixelBuffer(forItemTime: time),
                   let frame = output.copyPixelBuffer(forItemTime: time, itemTimeForDisplay: nil) {
                    do { try viewport?.showPanorama(frame) }
                    catch { message = "Can’t display this frame."; pause(); return }
                    if !playing { return }
                }
                if !playing && output == nil { return }
                if abs(time.seconds - position) >= 0.1 { position = time.seconds }
                if time.seconds >= duration - 0.005 { position = duration; pause(); return }
            }
            try? await Task.sleep(for: .milliseconds(16))
        }
    }
}
