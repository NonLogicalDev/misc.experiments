import AVFoundation

@main
struct VideoTests {
    static func main() async throws {
        for path in CommandLine.arguments.dropFirst() {
            let video = try await Video(url: URL(fileURLWithPath: path))
            for position in [0.0, video.duration * 0.55] {
                let frame = try await video.nextPair(seek: position)
                let next = try await video.nextPair()
                guard let frame, let next, frame.time < next.time, abs(frame.time - position) < 0.05 else {
                    throw CocoaError(.fileReadCorruptFile)
                }
                let side = CVPixelBufferGetHeight(frame.left)
                for pixel in [frame.left, frame.right] {
                    precondition(CVPixelBufferGetWidth(pixel) == side && CVPixelBufferGetHeight(pixel) == side)
                    precondition(CVPixelBufferGetPixelFormatType(pixel) == kCVPixelFormatType_420YpCbCr8BiPlanarFullRange)
                    precondition(CVPixelBufferGetIOSurface(pixel) != nil)
                }
                // Synthetic layout tests use a white 00 track and a black 10 track.
                if ProcessInfo.processInfo.environment["TEST_WHITE_FRONT"] == "1" {
                    func luma(_ pixel: CVPixelBuffer) -> UInt8 {
                        CVPixelBufferLockBaseAddress(pixel, .readOnly)
                        defer { CVPixelBufferUnlockBaseAddress(pixel, .readOnly) }
                        return CVPixelBufferGetBaseAddressOfPlane(pixel, 0)!.load(as: UInt8.self)
                    }
                    precondition(luma(frame.left) > 230 && luma(frame.right) < 20)
                }
                print("Original lens surfaces: 2 × \(side) × \(side)")
            }
            print("Dual-lens playback and seek passed (\(video.duration) s)")
        }
    }
}
