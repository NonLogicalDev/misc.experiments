import Foundation
import ImageIO
import Metal

@main
struct MediaTests {
    static func main() {
        do { try run() }
        catch {
            FileHandle.standardError.write(Data("Media test failed: \(error.localizedDescription)\n".utf8))
            exit(1)
        }
    }

    static func testNavigation() {
        var view = Navigation()
        view.control(look: .zero, zoom: log(2), roll: .pi / 2, projection: 0)
        precondition(abs(view.fov - .pi / 4) < 1e-6 && view.yaw == 0 && view.pitch == 0)
        view.control(look: SIMD2(0.1, 0), zoom: 0, roll: 0, projection: 0)
        precondition(abs(view.yaw) < 1e-6 && view.pitch > 0)
        view = Navigation()
        for (i, degrees) in [90, 110, 135, 155, 300, 360, 360].enumerated() {
            view.control(look: .zero, zoom: 0, roll: 0, projection: i == 0 ? -1 : 1)
            precondition(view.preset == min(i, 5) && abs(view.fov * 180 / .pi - Float(degrees)) < 0.001)
            precondition(view.planeWidth > 0 && view.planeWidth.isFinite)
            precondition(view.diameter(width: 390, height: 844) == (i >= 5 ? 390 : 844))
            precondition(view.pitch == (i == 4 ? -.pi / 2 : 0))
        }
        view.control(look: .zero, zoom: -100, roll: 0, projection: -1)
        precondition(view.preset == 4 && abs(view.fov * 180 / .pi - 340) < 0.001)
        view = Navigation()
        func slide(_ amount: Float) {
            view.control(look: .zero, zoom: 0, roll: 0, projection: 0, slide: amount)
        }
        slide(1.45)
        view.endSlide()
        precondition(view.position == 1.45 && view.scales.x > 0 && view.scales.y > 0)
        slide(3.25)
        precondition(view.position == 4.7 && view.rim > 0 && view.rim < 1)
        view.endSlide()
        precondition(view.position == 5 && view.rim == 1)
        slide(-0.7)
        view.endSlide()
        precondition(view.position == 4 && view.pitch == -.pi / 2)
        slide(-3.04)
        view.endSlide()
        precondition(view.position == 1 && view.pitch == 0)
        slide(-2)
        precondition(view.position == 0)
        print("Screen-relative roll, zoom, continuous projection and release limits passed.")
    }

    static func run() throws {
        testNavigation()
        let manager = FileManager.default
        let root = URL(fileURLWithPath: "build/ios").appendingPathComponent(UUID().uuidString)
        let camera = root.appendingPathComponent("DCIM/Camera01")
        try manager.createDirectory(at: camera, withIntermediateDirectories: true)
        defer { try? manager.removeItem(at: root) }

        let names = ["A.insp", "B_00_001.insv", "B_10_001.insv", "C.LRV", "D.jpg", "E.MOV", "F.mp4",
                     "G_10_002.insv", "H.heic", "I.png", "._A.insp", "fileinfo_list.list"]
        let urls = names.map { camera.appendingPathComponent($0) }
        for url in urls { try Data().write(to: url) }
        let other = root.appendingPathComponent("Unrelated")
        try manager.createDirectory(at: other, withIntermediateDirectories: false)
        try Data().write(to: other.appendingPathComponent("hidden.jpg"))
        try manager.createSymbolicLink(at: root.appendingPathComponent("Camera02"), withDestinationURL: other)
        for folder in [root, root.appendingPathComponent("DCIM"), camera] {
            let result = try MediaFiles.scan(Selection([folder])).map(\.lastPathComponent)
            precondition(result == names.prefix(10).filter { $0 != names[2] }, "\(result)")
        }
        let pair = try MediaFiles.scan(Selection([urls[2], urls[1], urls[2]]))
        precondition(pair == [urls[1]])
        let rear = try MediaFiles.scan(Selection([urls[2]]))
        precondition(rear == [urls[2]])
        print("Folder, split lens selection and file filter tests passed.")

        let jpg = urls[4]
        let context = CGContext(data: nil, width: 4096, height: 2048, bitsPerComponent: 8, bytesPerRow: 0,
                                space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
        context.setFillColor(red: 1, green: 0, blue: 0, alpha: 1)
        context.fill(CGRect(x: 0, y: 0, width: 2048, height: 2048))
        let jpeg = CGImageDestinationCreateWithURL(jpg as CFURL, "public.jpeg" as CFString, 1, nil)!
        CGImageDestinationAddImage(jpeg, context.makeImage()!, nil)
        precondition(CGImageDestinationFinalize(jpeg))
        let pixels = try MediaImage.coordinate(jpg) { try MediaImage.rgba(MediaImage.still($0, limit: 600)) }
        let bytes = pixels.dataProvider!.data! as Data
        precondition(pixels.width == 600 && pixels.height == 300 && bytes[0] > 245 && bytes[2] < 5)
        guard let device = MTLCreateSystemDefaultDevice() else { throw CocoaError(.featureUnsupported) }
        let options = MTLCompileOptions()
        options.preprocessorMacros = ["MOBILE_VIEWER": "1" as NSString]
        let library = try device.makeLibrary(source: Viewport.shader, options: options)
        for fragment in ["panorama", "live", "stitch"] {
            let descriptor = MTLRenderPipelineDescriptor()
            descriptor.vertexFunction = library.makeFunction(name: "perspective")
            descriptor.fragmentFunction = library.makeFunction(name: fragment)
            descriptor.colorAttachments[0].pixelFormat = .bgra8Unorm
            _ = try device.makeRenderPipelineState(descriptor: descriptor)
        }
        print("Mobile photo and video projection pipelines compiled.")
        let full = try LensPhoto(url: jpg, device: device).texture
        let small = try LensPhoto(url: jpg, device: device, preview: true).texture
        precondition(full.width == 4096 && small.width == 3072 && small.height == 1536)
        for texture in [full, small] {
            var sample = [UInt8](repeating: 0, count: 4)
            texture.getBytes(&sample, bytesPerRow: 4, from: MTLRegionMake2D(100, 100, 1, 1), mipmapLevel: 0)
            let red = texture.pixelFormat == .bgra8Unorm ? 2 : 0
            precondition(sample[red] > 245 && sample[2 - red] < 5)
        }
        print("Coordinated JPEG read, RGBA conversion and bounded Metal decode passed.")

        for path in CommandLine.arguments.dropFirst() {
            let files = try MediaFiles.scan(Selection([URL(fileURLWithPath: path)]))
            let groups = Dictionary(grouping: files, by: { $0.pathExtension.lowercased() })
            print(groups.mapValues(\.count))
            for ext in ["insp", "insv", "lrv"] {
                guard let url = groups[ext]?.first else { continue }
                let poster = try Poster(url: url)
                let thumb = try poster.image(maxWidth: 600)
                precondition(thumb.width <= 600 && thumb.height == poster.height * thumb.width / poster.width)
            }
            if let url = groups["jpg"]?.first {
                let still = try MediaImage.still(url, limit: 600)
                let rgba = try MediaImage.rgba(still)
                precondition(max(rgba.width, rgba.height) <= 600 && rgba.bitsPerPixel == 32)
            }
        }
    }
}
