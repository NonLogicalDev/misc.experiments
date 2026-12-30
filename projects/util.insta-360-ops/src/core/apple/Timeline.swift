import AVFoundation
import VideoToolbox

// Compressed video decodes forward from an independent frame. Decode a bounded
// group once and read the scaled, timestamped lens pairs in either direction.
actor Timeline {
    private struct Group: Sendable {
        let start, end: Double
        let frames: [LensPair]
        let cost: Double

        func contains(_ time: Double) -> Bool { start <= time && time < end }
        func closest(_ time: Double) -> LensPair {
            frames.min { abs($0.time - time) < abs($1.time - time) }!
        }
    }

    private let left, right: LensDecoder
    private let duration: Double
    private let rate: Double
    private var current: Group?
    private var previous: Group?
    private var ahead: (at: Double, task: Task<Group, Error>)?
    private var lastTime: Double?
    private var expiry: Task<Void, Never>?
    private(set) var speedLimit = 12.0

    init(_ video: Video) {
        let tracks = video.sources.flatMap { source in
            source.tracks.map { LensDecoder(source.asset, $0, side: video.frameRate > 40 ? 384 : 512) }
        }
        left = tracks[0]
        right = tracks[1]
        rate = video.frameRate
        duration = video.duration
    }

    deinit { ahead?.task.cancel(); expiry?.cancel() }

    // A bumper press often precedes the first jog by enough time to hide the
    // decoder startup. A five-second D-pad skip must not pin that memory.
    func prepare(at time: Double) {
        guard current == nil, ahead == nil else { return }
        ahead = (time, Task { try await self.decode(time, speed: 4) })
        expireWhenIdle()
    }

    func expireWhenIdle() {
        expiry?.cancel()
        expiry = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(3)) } catch { return }
            await self?.clear()
        }
    }

    private func clear() {
        ahead?.task.cancel()
        ahead = nil
        current = nil
        previous = nil
        lastTime = nil
        speedLimit = 12
    }

    private func decode(_ time: Double, speed: Double, syncOnly: Bool = false) async throws -> Group {
        let start = CACurrentMediaTime()
        // Keep more samples than the display needs so a change of speed or
        // direction can use the same group. Both tracks use the same stride.
        let stride = max(1, Int(min(12, abs(speed)) * rate / min(60, rate) / 2))
        async let a = left.decode(time, stride: stride, syncOnly: syncOnly)
        async let b = right.decode(time, stride: stride, syncOnly: syncOnly)
        let (front, back) = try await (a, b)
        guard !front.frames.isEmpty, front.frames.count == back.frames.count else { throw Video.PairError.mismatched }
        let pairs = try zip(front.frames, back.frames).map { l, r in
            guard abs(l.time - r.time) < 0.001 else { throw Video.PairError.mismatched }
            return LensPair(left: l.pixel, right: r.pixel, time: l.time)
        }
        return Group(start: front.start, end: min(front.end, duration), frames: pairs,
                     cost: CACurrentMediaTime() - start)
    }

    func frame(at time: Double, speed: Double) async throws -> LensPair {
        try Task.checkCancellation()
        expiry?.cancel()
        expiry = nil
        let backward = speed < 0 || (speed == 0 && time < (lastTime ?? time))
        lastTime = time
        if previous?.contains(time) == true { swap(&current, &previous) }
        if current?.contains(time) != true {
            // A fast pointer sweep can cross many groups in one display tick.
            // Show independent frames for distant jumps instead of reading the gap.
            let nearPrediction = ahead.map { abs($0.at - time) < 0.65 } ?? false
            if abs(speed) > 15 && !nearPrediction {
                ahead?.task.cancel()
                ahead = nil
                return try await decode(time, speed: speed, syncOnly: true).closest(time)
            }
            var next: Group?
            if let predicted = ahead {
                ahead = nil
                if nearPrediction {
                    next = try? await predicted.task.value
                } else { predicted.task.cancel() }
            }
            if next?.contains(time) != true { next = try await decode(time, speed: speed) }
            try Task.checkCancellation()
            previous = current
            current = next
            if let next, next.cost > 0, next.end - next.start > 0.4 {
                // Reserve headroom for rendering and SD card jitter. Avoid a
                // burst of catch-up frames when the source cannot sustain 12×.
                speedLimit = min(12, max(1, (next.end - next.start) * 0.88 / next.cost))
            }
        }
        guard let group = current else { throw Video.PairError.mismatched }
        let edge = backward ? group.start - 0.5 / rate : group.end + 0.5 / rate
        let remaining = backward ? time - group.start : group.end - time
        if let predicted = ahead, abs(predicted.at - edge) > 0.001 {
            predicted.task.cancel()
            ahead = nil
        }
        if ahead == nil, edge >= 0, edge < duration, previous?.contains(edge) != true,
           remaining < max(0.4, abs(speed) * (group.cost + 0.12)) {
            let predictedSpeed = min(abs(speed), speedLimit)
            ahead = (edge, Task { try await self.decode(edge, speed: predictedSpeed) })
        }
        return group.closest(time)
    }
}

// One actor owns one decompression session. The two lenses can decode in parallel.
private actor LensDecoder {
    struct Sample: @unchecked Sendable {
        let time: Double
        let pixel: CVPixelBuffer
    }

    struct Batch: Sendable {
        let start, end: Double
        let frames: [Sample]
    }

    private let generator: AVSampleBufferGenerator
    private let track: AVAssetTrack
    private let side: Int
    private var session: VTDecompressionSession?

    init(_ asset: AVAsset, _ track: AVAssetTrack, side: Int) {
        self.side = side
        generator = AVSampleBufferGenerator(asset: asset, timebase: nil)
        self.track = track
    }

    private func decoder(for sample: CMSampleBuffer) throws -> VTDecompressionSession {
        if let session { return session }
        let attrs: [String: Any] = [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarFullRange,
            kCVPixelBufferMetalCompatibilityKey as String: true,
            kCVPixelBufferIOSurfacePropertiesKey as String: [String: Int](),
            kCVPixelBufferWidthKey as String: side, kCVPixelBufferHeightKey as String: side
        ]
        guard let format = sample.formatDescription,
              VTDecompressionSessionCreate(allocator: nil, formatDescription: format, decoderSpecification: nil,
                  imageBufferAttributes: attrs as CFDictionary, outputCallback: nil,
                  decompressionSessionOut: &session) == noErr, let session else { throw CocoaError(.featureUnsupported) }
        return session
    }

    // VideoToolbox callbacks can arrive on another thread and out of order.
    private final class Results: @unchecked Sendable {
        let lock = NSLock()
        var frames: [Sample] = []
        func append(_ sample: Sample) { lock.withLock { frames.append(sample) } }
    }

    func decode(_ seconds: Double, stride: Int, syncOnly: Bool) throws -> Batch {
        try Task.checkCancellation()
        let time = CMTime(seconds: seconds, preferredTimescale: 60000)
        guard let cursor = track.makeSampleCursor(presentationTimeStamp: time) else { throw CocoaError(.featureUnsupported) }
        var steps = 0
        while !cursor.currentSampleSyncInfo.sampleIsFullSync.boolValue {
            guard steps < 300, cursor.stepInDecodeOrder(byCount: -1) != 0 else { throw CocoaError(.featureUnsupported) }
            steps += 1
        }
        let start = cursor.presentationTimeStamp.seconds
        let result = Results()
        var count = 0, requested = 0
        var end = Double.infinity
        repeat {
            try Task.checkCancellation()
            let sample = try generator.makeSampleBuffer(for: AVSampleBufferRequest(start: cursor))
            let decoder = try decoder(for: sample)
            let keep = count % stride == 0
            var flags: VTDecodeFrameFlags = [._EnableAsynchronousDecompression]
            if !keep { flags.insert(._DoNotOutputFrame) }
            let status = VTDecompressionSessionDecodeFrame(decoder, sampleBuffer: sample, flags: flags,
                                                          infoFlagsOut: nil) { status, _, buffer, pts, _ in
                if status == noErr, let buffer, pts.isNumeric,
                   CVPixelBufferGetWidth(buffer) == self.side, CVPixelBufferGetHeight(buffer) == self.side {
                    result.append(Sample(time: pts.seconds, pixel: buffer))
                }
            }
            guard status == noErr else { throw CocoaError(.fileReadCorruptFile) }
            if keep { requested += 1 }
            count += 1
            if syncOnly || cursor.stepInDecodeOrder(byCount: 1) == 0 { break }
            if cursor.currentSampleSyncInfo.sampleIsFullSync.boolValue {
                end = cursor.presentationTimeStamp.seconds
                break
            }
            guard count < 300, requested < (side == 512 ? 90 : 150) else { throw CocoaError(.featureUnsupported) }
        } while true
        guard let session, VTDecompressionSessionWaitForAsynchronousFrames(session) == noErr,
              result.frames.count == requested else { throw CocoaError(.fileReadCorruptFile) }
        return Batch(start: start, end: end, frames: result.frames.sorted { $0.time < $1.time })
    }
}
