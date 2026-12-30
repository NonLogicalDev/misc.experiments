import CoreGraphics
import Foundation

/// X5 files carry an already stitched, full-range NV12 image in trailer record 2.
struct Poster {
    let width: Int
    let height: Int
    private let nv12: Data

    init(url: URL) throws {
        let file = try FileHandle(forReadingFrom: url)
        defer { try? file.close() }
        let invalid = CocoaError(.fileReadCorruptFile)
        let size = try file.seekToEnd()

        func read(_ offset: UInt64, _ length: Int) throws -> Data {
            try file.seek(toOffset: offset)
            guard let data = try file.read(upToCount: length), data.count == length else { throw invalid }
            return data
        }

        guard size >= 72 else { throw invalid }
        var end = size - 72
        let footer = try read(end, 72)
        let length = UInt64(footer.le32(32))
        guard footer.suffix(32) == Data("8db42d694ccc418790edff439fe026bf".utf8),
              footer.le32(36) == 3, length <= size, length >= 72 else { throw invalid }
        let start = size - length

        // Stop early even on a malformed chain. The X5 samples need at most three record headers.
        for _ in 0..<32 {
            guard end - start >= 6 else { throw invalid }
            let record = try read(end - 6, 6)
            let count = record.le32(2)
            guard UInt64(count) <= end - start - 6 else { throw invalid }
            end -= UInt64(count) + 6
            guard record[1] == 2 else { continue }
            guard record[0] == 0, count >= 40 else { throw invalid }
            let header = try read(end, 40)
            width = header.le32(16)
            height = header.le32(20)
            let flatProxy = url.pathExtension.lowercased() == "lrv"
                && ((width == 1024 && height == 576) || (width == 576 && height == 1024))
            guard header.le32(0) == 1, header.le32(4) == count, header.le32(8) == 1,
                  height > 0, height <= 2048, height % 2 == 0, width == 2 * height || flatProxy,
                  count == 40 + width * height * 3 / 2 else { throw invalid }
            nv12 = try read(end + 40, count - 40)
            return
        }
        throw invalid
    }

    func image(maxWidth: Int? = nil) throws -> CGImage {
        let w = min(width, max(1, maxWidth ?? width))
        let h = max(1, height * w / width)
        var rgb = Data(count: w * h * 4)
        // Approximate full-range BT.601. Each 2×2 block shares one interleaved Cb/Cr pair.
        rgb.withUnsafeMutableBytes { (destination: UnsafeMutableRawBufferPointer) in
            nv12.withUnsafeBytes { (source: UnsafeRawBufferPointer) in
                for yOut in 0..<h {
                    let row = yOut * height / h
                    let chroma = width * (height + row / 2)
                    for xOut in 0..<w {
                        let col = xOut * width / w
                        let i = yOut * w + xOut
                        let uv = chroma + (col & ~1)
                        let y = Int(source[row * width + col]) * 256 + 128
                        let u = Int(source[uv]) - 128
                        let v = Int(source[uv + 1]) - 128
                        destination[i * 4] = UInt8(clamping: (y + 359 * v) >> 8)
                        destination[i * 4 + 1] = UInt8(clamping: (y - 88 * u - 183 * v) >> 8)
                        destination[i * 4 + 2] = UInt8(clamping: (y + 454 * u) >> 8)
                        destination[i * 4 + 3] = 255
                    }
                }
            }
        }
        guard let data = CGDataProvider(data: rgb as CFData),
              let image = CGImage(
                  width: w, height: h, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: w * 4,
                  space: CGColorSpaceCreateDeviceRGB(),
                  bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue),
                  provider: data, decode: nil, shouldInterpolate: true, intent: .defaultIntent
              ) else { throw CocoaError(.fileReadCorruptFile) }
        return image
    }
}

private extension Data {
    func le32(_ offset: Int) -> Int {
        withUnsafeBytes { Int(UInt32(littleEndian: $0.loadUnaligned(fromByteOffset: offset, as: UInt32.self))) }
    }
}
