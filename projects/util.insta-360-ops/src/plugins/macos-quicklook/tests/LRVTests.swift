import AVFoundation
import QuickLookThumbnailing
import UniformTypeIdentifiers

/// Check both extension declarations and decode the same poster, calibration and frames they use.
@main
struct LRVTests {
    static func main() async throws {
        let types = try supportedTypes()
        let finder = ProcessInfo.processInfo.environment["X5_TEST_FINDER"] == "1"
        var counts: [String: Int] = [:]
        for path in CommandLine.arguments.dropFirst() {
            let file = URL(fileURLWithPath: path)
            let values = try file.resourceValues(forKeys: [.contentTypeKey])
            guard let type = values.contentType ?? UTType(filenameExtension: file.pathExtension.lowercased()),
                  types.contains(type.identifier) else { throw CocoaError(.featureUnsupported) }
            let proxy = try await LRV(url: file)
            let poster = try Poster(url: file)
            let category = try await verify(proxy, file, poster)
            if finder { try await checkThumbnail(file, poster) }
            counts[category, default: 0] += 1
        }
        print("LRV playback and seeks passed. \(counts)")
        if finder { print("System thumbnails passed for all supplied LRV files.") }
    }

    static func supportedTypes() throws -> Set<String> {
        var common: Set<String> = ["com.insta360.lrv", "dyn.ah62d4rv4ge8026x0"]
        for target in ["thumbnail", "preview"] {
            let file = URL(fileURLWithPath: "src/plugins/macos-quicklook/\(target)/Info.plist")
            let plist = try PropertyListSerialization.propertyList(from: Data(contentsOf: file), format: nil)
            guard let root = plist as? [String: Any],
                  let ext = root["NSExtension"] as? [String: Any],
                  let attributes = ext["NSExtensionAttributes"] as? [String: Any],
                  let types = attributes["QLSupportedContentTypes"] as? [String] else {
                throw CocoaError(.fileReadCorruptFile)
            }
            common.formIntersection(types)
        }
        guard common.count == 2 else { throw CocoaError(.featureUnsupported) }
        return common
    }

    static func verify(_ proxy: LRV, _ file: URL, _ poster: Poster) async throws -> String {
        var calibration = [Float](repeating: 0, count: 23)
        let camera = proxy.dual ? x5_open(file.path, &calibration) : nil
        defer { if let camera { x5_close(camera) } }
        for time in [0.0, proxy.duration * 0.55] {
            guard let frame = try await proxy.nextFrame(seek: time),
                  let next = try await proxy.nextFrame(seek: nil),
                  abs(frame.time - time) < 0.05, next.time > frame.time else {
                throw CocoaError(.fileReadCorruptFile)
            }
            switch frame {
            case .pair(let pair):
                guard let camera, calibration.allSatisfy(\.isFinite), poster.width == poster.height * 2 else {
                    throw CocoaError(.fileReadCorruptFile)
                }
                var rotation = [Float](repeating: 0, count: 9)
                x5_rotation(camera, pair.time, &rotation)
                precondition(rotation.allSatisfy(\.isFinite))
                for lens in [pair.left, pair.right] {
                    precondition(CVPixelBufferGetWidth(lens) == 832 && CVPixelBufferGetHeight(lens) == 832)
                    precondition(CVPixelBufferGetPixelFormatType(lens) == kCVPixelFormatType_420YpCbCr8BiPlanarFullRange)
                    precondition(CVPixelBufferGetIOSurface(lens) != nil)
                }
            case .flat(let image, _):
                precondition(!proxy.dual)
                precondition(image.width * poster.height == image.height * poster.width)
            }
        }
        if proxy.dual { return "dual" }
        return poster.width > poster.height ? "landscape" : "portrait"
    }

    static func checkThumbnail(_ file: URL, _ poster: Poster) async throws {
        let request = QLThumbnailGenerator.Request(fileAt: file, size: CGSize(width: 256, height: 256),
                                                   scale: 2, representationTypes: .thumbnail)
        let reply = try await QLThumbnailGenerator.shared.generateBestRepresentation(for: request)
        let image = reply.cgImage
        guard reply.type == .thumbnail, max(image.width, image.height) == 512,
              abs(image.width * poster.height - image.height * poster.width) <= max(poster.width, poster.height) else {
            throw CocoaError(.fileReadCorruptFile)
        }
    }
}
