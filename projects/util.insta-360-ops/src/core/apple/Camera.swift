import Foundation

// Constructed on a worker thread, then read by the playback timer.
final class Camera: @unchecked Sendable {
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
