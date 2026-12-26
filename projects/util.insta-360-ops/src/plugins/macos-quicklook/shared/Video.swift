import AVFoundation

/// Both viewers sample the original decoder surfaces directly in Metal.
struct LensPair: @unchecked Sendable {
    let left: CVPixelBuffer
    let right: CVPixelBuffer
    let time: Double
}

/// Decode the two lens tracks directly. Quick Look cannot rely on an AVPlayer routing session.
actor Video {
    nonisolated let duration: Double
    private let asset: AVURLAsset
    private let tracks: [AVAssetTrack]
    private var reader: AVAssetReader?
    private var outputs: [AVAssetReaderTrackOutput] = []

    init(url: URL) async throws {
        var options: [String: Any] = [:]
        if #available(macOS 14.0, *) {
            options[AVURLAssetOverrideMIMETypeKey] = "video/mp4"
        }
        let asset = AVURLAsset(url: url, options: options)
        let tracks = try await asset.loadTracks(withMediaType: .video)
        let length = try await asset.load(.duration)
        guard tracks.count == 2, length.isNumeric, length.seconds > 0 else {
            throw CocoaError(.fileReadCorruptFile)
        }
        for track in tracks {
            let size = try await track.load(.naturalSize)
            guard size.width == size.height, size.width > 0 else { throw CocoaError(.fileReadCorruptFile) }
        }
        self.tracks = tracks
        self.asset = asset
        duration = length.seconds
    }

    private func restart(_ seconds: Double) throws {
        reader?.cancelReading()
        let next = try AVAssetReader(asset: asset)
        next.timeRange = CMTimeRange(start: CMTime(seconds: seconds, preferredTimescale: 30000),
                                     duration: .positiveInfinity)
        outputs = try tracks.map {
            let output = AVAssetReaderTrackOutput(track: $0, outputSettings: [
                kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarFullRange,
                kCVPixelBufferMetalCompatibilityKey as String: true,
                kCVPixelBufferIOSurfacePropertiesKey as String: [String: Int]()
            ])
            output.alwaysCopiesSampleData = false
            guard next.canAdd(output) else { throw CocoaError(.featureUnsupported) }
            next.add(output)
            return output
        }
        guard next.startReading() else { throw next.error ?? CocoaError(.fileReadUnknown) }
        reader = next
    }

    func nextPair(seek: Double? = nil) throws -> LensPair? {
        try Task.checkCancellation()
        if let seek { try restart(seek) }
        guard let reader else { throw CocoaError(.fileReadUnknown) }
        return try autoreleasepool {
            guard let a = outputs[0].copyNextSampleBuffer(),
                  let b = outputs[1].copyNextSampleBuffer() else {
                if let error = reader.error { throw error }
                return nil
            }
            let time = a.presentationTimeStamp.seconds
            guard time.isFinite, abs(time - b.presentationTimeStamp.seconds) < 0.001,
                  let left = a.imageBuffer, let right = b.imageBuffer else {
                throw CocoaError(.fileReadCorruptFile)
            }
            return LensPair(left: left, right: right, time: time)
        }
    }
}
