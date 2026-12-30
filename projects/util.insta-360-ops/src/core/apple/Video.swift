import AVFoundation

/// Both viewers sample the original decoder surfaces directly in Metal.
struct LensPair: @unchecked Sendable {
    let left: CVPixelBuffer
    let right: CVPixelBuffer
    let time: Double
}

/// X4/X5 use one container with two tracks. X3 uses one container per lens.
actor Video {
    enum PairError: Error { case inaccessible, mismatched }
    nonisolated let duration: Double
    nonisolated let primaryURL: URL
    nonisolated let split: Bool
    nonisolated let frameRate: Double
    nonisolated let sources: [(asset: AVURLAsset, tracks: [AVAssetTrack])]
    private var readers: [AVAssetReader] = []
    private var outputs: [AVAssetReaderTrackOutput] = []

    init(url: URL) async throws {
        var options: [String: Any] = [:]
        if #available(macOS 14.0, iOS 17.0, *) {
            options[AVURLAssetOverrideMIMETypeKey] = "video/mp4"
        }
        let asset = AVURLAsset(url: url, options: options)
        let tracks = try await asset.loadTracks(withMediaType: .video)
        var groups = [(asset: asset, tracks: tracks)]
        if tracks.count == 1 {
            let size = try await tracks[0].load(.naturalSize)
            guard size.width == size.height else { throw CocoaError(.featureUnsupported) }
            // Only look for another file after observing one video track.
            // Selecting either half must produce the same texture and metadata order.
            var name = url.path.utf8CString
            let role = name.withUnsafeMutableBufferPointer { x5_peer($0.baseAddress!) }
            guard role != 0 else { throw PairError.inaccessible }
            let sibling = URL(fileURLWithPath: name.withUnsafeBufferPointer { String(cString: $0.baseAddress!) })
            let other = AVURLAsset(url: sibling, options: options)
            let companion: [AVAssetTrack]
            do {
                companion = try await other.loadTracks(withMediaType: .video)
            } catch {
                throw PairError.inaccessible
            }
            guard companion.count == 1 else { throw PairError.mismatched }
            groups.insert((other, companion), at: role == 1 ? 1 : 0)
        }
        let lenses = groups.flatMap(\.tracks)
        guard lenses.count == 2 else { throw CocoaError(.fileReadCorruptFile) }
        let (size, rate, range) = try await lenses[0].load(.naturalSize, .nominalFrameRate, .timeRange)
        let (otherSize, otherRate, otherRange) = try await lenses[1].load(.naturalSize, .nominalFrameRate, .timeRange)
        guard size == otherSize, size.width == size.height, size.width > 0,
              abs(rate - otherRate) < 0.001, range.duration.isNumeric, range.duration.seconds > 0,
              abs(range.start.seconds - otherRange.start.seconds) < 0.001,
              abs(range.duration.seconds - otherRange.duration.seconds) < 0.001
        else { throw PairError.mismatched }
        frameRate = rate.isFinite && rate > 0 ? Double(rate) : 30
        sources = groups
        primaryURL = groups[0].asset.url
        split = groups.count == 2
        duration = range.duration.seconds
    }

    private func restart(_ seconds: Double) throws {
        readers.forEach { $0.cancelReading() }
        readers = []
        outputs = []
        for (asset, tracks) in sources {
            let next = try AVAssetReader(asset: asset)
            next.timeRange = CMTimeRange(start: CMTime(seconds: seconds, preferredTimescale: 30000),
                                         duration: .positiveInfinity)
            for track in tracks {
                let output = AVAssetReaderTrackOutput(track: track, outputSettings: [
                    kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarFullRange,
                    kCVPixelBufferMetalCompatibilityKey as String: true,
                    kCVPixelBufferIOSurfacePropertiesKey as String: [String: Int]()
                ])
                output.alwaysCopiesSampleData = false
                guard next.canAdd(output) else { throw CocoaError(.featureUnsupported) }
                next.add(output)
                outputs.append(output)
            }
            readers.append(next)
        }
        for reader in readers where !reader.startReading() {
            let failure = reader.error ?? CocoaError(.fileReadUnknown)
            readers.forEach { $0.cancelReading() }
            throw failure
        }
    }

    func nextPair(seek: Double? = nil) throws -> LensPair? {
        try Task.checkCancellation()
        if let seek { try restart(seek) }
        guard outputs.count == 2 else { throw CocoaError(.fileReadUnknown) }
        return try autoreleasepool {
            let first = outputs[0].copyNextSampleBuffer()
            let second = outputs[1].copyNextSampleBuffer()
            guard let a = first, let b = second else {
                for reader in readers {
                    if let error = reader.error { throw error }
                }
                guard first == nil && second == nil else { throw PairError.mismatched }
                return nil
            }
            let time = a.presentationTimeStamp.seconds
            guard time.isFinite, abs(time - b.presentationTimeStamp.seconds) < 0.001,
                  let left = a.imageBuffer, let right = b.imageBuffer,
                  CVPixelBufferGetWidth(left) == CVPixelBufferGetHeight(left),
                  CVPixelBufferGetWidth(left) == CVPixelBufferGetWidth(right),
                  CVPixelBufferGetHeight(left) == CVPixelBufferGetHeight(right)
            else { throw PairError.mismatched }
            return LensPair(left: left, right: right, time: time)
        }
    }
}
