import AVFoundation
import CoreImage

/// The X5 writes one H.264 track per proxy. Its 1664×832 track packs two square lenses,
/// while regular clips have one landscape or portrait image and may carry a display transform.
enum MovieFrame: @unchecked Sendable {
    case flat(CGImage, Double)
    case pair(LensPair)

    var time: Double {
        switch self {
        case .flat(_, let pts): return pts
        case .pair(let pair): return pair.time
        }
    }
}

protocol MovieReader: Actor {
    nonisolated var duration: Double { get }
    func nextFrame(seek: Double?) throws -> MovieFrame?
}

extension Video: MovieReader {
    func nextFrame(seek: Double?) throws -> MovieFrame? {
        try nextPair(seek: seek).map(MovieFrame.pair)
    }
}

actor LRV: MovieReader {
    nonisolated let duration: Double
    nonisolated let frameRate: Double
    nonisolated let dual: Bool
    private let asset: AVURLAsset
    private let track: AVAssetTrack
    private let transform: CGAffineTransform
    private let context = CIContext(options: [.cacheIntermediates: false])
    private var reader: AVAssetReader?
    private var output: AVAssetReaderTrackOutput?

    init(url: URL) async throws {
        var options: [String: Any] = [:]
        if #available(macOS 14, iOS 17, *) { options[AVURLAssetOverrideMIMETypeKey] = "video/mp4" }
        let asset = AVURLAsset(url: url, options: options)
        let tracks = try await asset.loadTracks(withMediaType: .video)
        let length = try await asset.load(.duration)
        guard tracks.count == 1, let track = tracks.first, length.isNumeric, length.seconds > 0 else {
            throw CocoaError(.fileReadCorruptFile)
        }
        self.asset = asset
        self.track = track
        duration = length.seconds
        let (size, rate) = try await track.load(.naturalSize, .nominalFrameRate)
        frameRate = rate > 0 && rate.isFinite ? Double(rate) : 30
        dual = size == CGSize(width: 1664, height: 832)
        transform = try await track.load(.preferredTransform)
    }

    func nextFrame(seek: Double?) throws -> MovieFrame? {
        try Task.checkCancellation()
        if let seek {
            reader?.cancelReading()
            let next = try AVAssetReader(asset: asset)
            next.timeRange = CMTimeRange(start: CMTime(seconds: seek, preferredTimescale: 30000),
                                         duration: .positiveInfinity)
            let output = AVAssetReaderTrackOutput(track: track, outputSettings: [
                kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarFullRange
            ])
            output.alwaysCopiesSampleData = false
            guard next.canAdd(output) else { throw CocoaError(.featureUnsupported) }
            next.add(output)
            guard next.startReading() else { throw next.error ?? CocoaError(.fileReadUnknown) }
            self.reader = next
            self.output = output
        }
        guard let reader, let output else { throw CocoaError(.fileReadUnknown) }
        return try autoreleasepool {
            guard let sample = output.copyNextSampleBuffer() else {
                if let error = reader.error { throw error }
                return nil
            }
            let time = sample.presentationTimeStamp.seconds
            guard time.isFinite, let buffer = sample.imageBuffer else { throw CocoaError(.fileReadCorruptFile) }
            if dual {
                return .pair(try Self.unpack(buffer, time: time))
            }
            // AVFoundation's display matrix uses top-left coordinates. Core Image's origin is bottom-left.
            let matrix = CGAffineTransform(a: transform.a, b: -transform.b, c: -transform.c,
                                           d: transform.d, tx: 0, ty: 0)
            let image = CIImage(cvPixelBuffer: buffer).transformed(by: matrix)
            guard let flat = context.createCGImage(image, from: image.extent) else {
                throw CocoaError(.fileReadCorruptFile)
            }
            return .flat(flat, time)
        }
    }

    private static func unpack(_ frame: CVPixelBuffer, time: Double) throws -> LensPair {
        let side = 832
        let format = kCVPixelFormatType_420YpCbCr8BiPlanarFullRange
        guard CVPixelBufferGetWidth(frame) == side * 2, CVPixelBufferGetHeight(frame) == side,
              CVPixelBufferGetPixelFormatType(frame) == format,
              CVPixelBufferLockBaseAddress(frame, .readOnly) == kCVReturnSuccess else {
            throw CocoaError(.fileReadCorruptFile)
        }
        defer { CVPixelBufferUnlockBaseAddress(frame, .readOnly) }

        func crop(_ start: Int) throws -> CVPixelBuffer {
            let attributes: [String: Any] = [
                kCVPixelBufferMetalCompatibilityKey as String: true,
                kCVPixelBufferIOSurfacePropertiesKey as String: [String: Int]()
            ]
            var result: CVPixelBuffer?
            guard CVPixelBufferCreate(nil, side, side, format, attributes as CFDictionary, &result) == kCVReturnSuccess,
                  let result, CVPixelBufferLockBaseAddress(result, []) == kCVReturnSuccess else {
                throw CocoaError(.featureUnsupported)
            }
            defer { CVPixelBufferUnlockBaseAddress(result, []) }
            CVBufferPropagateAttachments(frame, result)
            // Both NV12 planes use the same horizontal byte offset, since CbCr is interleaved.
            for plane in 0..<2 {
                guard let src = CVPixelBufferGetBaseAddressOfPlane(frame, plane),
                      let dst = CVPixelBufferGetBaseAddressOfPlane(result, plane) else {
                    throw CocoaError(.fileReadCorruptFile)
                }
                let stride = CVPixelBufferGetBytesPerRowOfPlane(frame, plane)
                let out = CVPixelBufferGetBytesPerRowOfPlane(result, plane)
                for row in 0..<CVPixelBufferGetHeightOfPlane(result, plane) {
                    memcpy(dst + row * out, src + row * stride + start, side)
                }
            }
            return result
        }
        // The right half of an X5 proxy corresponds to INSV's first track.
        return try LensPair(left: crop(side), right: crop(0), time: time)
    }
}
