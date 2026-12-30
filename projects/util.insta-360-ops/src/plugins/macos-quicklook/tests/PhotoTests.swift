import AppKit
import Metal

/// Exercise the same calibrated fragment shader as the preview, without Finder.
@main
struct PhotoTests {
    static func testNavigation() {
        var view = Navigation()
        let initial = view.fov
        view.scroll(dx: 80, dy: 40, width: 800, precise: true, control: false)
        precondition(abs(view.yaw + 0.2) < 1e-6 && abs(view.pitch - 0.1) < 1e-6)
        precondition(view.fov == initial)
        view.drag(dx: -80, dy: -40, width: 800)
        precondition(view.yaw == 0 && view.pitch == 0)
        view.scroll(dx: 10, dy: 1, width: 800, precise: false, control: false)
        precondition(view.fov < initial)
        view.scroll(dx: 10, dy: -28, width: 800, precise: true, control: true)
        precondition(view.yaw == 0 && view.pitch == 0 && abs(view.fov - initial) < 1e-6)
        view.magnify(0.25)
        precondition(view.fov < initial)
        view.magnify(-0.25)
        precondition(abs(view.fov - initial) < 1e-6)
        view.magnify(100)
        precondition(abs(view.fov - .pi * 24 / 180) < 1e-6)
        view.magnify(-100)
        precondition(abs(view.fov - .pi * 0.7) < 1e-6)
        view.drag(dx: 0, dy: 1000, width: 800)
        precondition(view.pitch == .pi / 2)
        precondition(!view.pick(x: 400, y: 10, width: 800, height: 800))
        precondition(!view.pick(x: 100, y: 150, width: 1000, height: 300))
        precondition(view.pick(x: 600, y: 500, width: 800, height: 800))
        precondition(abs(view.yaw - .pi / 2) < 1e-6 && abs(view.pitch - .pi / 4) < 1e-6)
        precondition(view.pick(x: 350, y: 75, width: 1000, height: 300))
        precondition(abs(view.yaw + .pi / 2) < 1e-6 && abs(view.pitch + .pi / 4) < 1e-6)
        print("Pan, wheel, pinch and overview picking tests passed.")
    }

    // Exercise the actual AppKit subview stack in an offscreen window, including
    // the transition back from Panorama before the full-resolution task runs.
    @MainActor static func testPreview(_ url: URL) async throws {
        _ = NSApplication.shared
        let controller = PreviewProvider()
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 960, height: 600),
                              styleMask: .borderless, backing: .buffered, defer: false)
        window.contentView = controller.view
        try await controller.preparePreviewOfFile(at: url)
        controller.view.layoutSubtreeIfNeeded()
        let controls = controller.view.subviews.compactMap { $0 as? PreviewControls }.first!
        let mode = controls.subviews.compactMap { $0 as? NSSegmentedControl }.first!
        mode.selectedSegment = 1
        mode.sendAction(mode.action, to: mode.target)
        let point = NSPoint(x: 720, y: 360)
        let viewport = controller.view.hitTest(point) as! Viewport
        precondition(viewport.overview)
        let click = NSEvent.mouseEvent(with: .leftMouseDown, location: point, modifierFlags: [], timestamp: 0,
                                      windowNumber: window.windowNumber, context: nil, eventNumber: 1,
                                      clickCount: 1, pressure: 1)!
        viewport.mouseDown(with: click)
        precondition(!viewport.overview && mode.selectedSegment == 0)
        controller.viewWillDisappear()
        print("AppKit panorama hit testing and return to Look Around passed.")
    }

    @MainActor static func main() async throws {
        testNavigation()
        guard CommandLine.arguments.count > 1 else { return }
        try await testPreview(URL(fileURLWithPath: CommandLine.arguments[1]))
        try testProjection()
    }

    static func testProjection() throws {
        guard let gpu = MTLCreateSystemDefaultDevice(), let queue = gpu.makeCommandQueue() else {
            throw CocoaError(.featureUnsupported)
        }
        let library = try gpu.makeLibrary(source: Viewport.shader, options: nil)
        let descriptor = MTLRenderPipelineDescriptor()
        descriptor.vertexFunction = library.makeFunction(name: "perspective")
        descriptor.fragmentFunction = library.makeFunction(name: "stitch")
        descriptor.colorAttachments[0].pixelFormat = .rgba8Unorm
        let pipeline = try gpu.makeRenderPipelineState(descriptor: descriptor)
        for path in CommandLine.arguments.dropFirst() {
            try autoreleasepool {
                var calibration = [Float](repeating: 0, count: 23)
                guard let camera = x5_open(path, &calibration) else { throw CocoaError(.fileReadCorruptFile) }
                defer { x5_close(camera) }
                var rotation = [Float](repeating: 0, count: 9)
                x5_rotation(camera, 0, &rotation)
                let texture = try LensPhoto(url: URL(fileURLWithPath: path), device: gpu).texture
                precondition(texture.width > 2560 && texture.width == 2 * texture.height)

                let preview = try LensPhoto(url: URL(fileURLWithPath: path), device: gpu, preview: true).texture
                precondition(preview.width <= 3072 && preview.width == 2 * preview.height)

                // An odd viewport gives both projections the same central ray.
                let w = 513, h = 257
                let spec = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba8Unorm, width: w,
                                                                   height: h, mipmapped: false)
                spec.usage = .renderTarget
                spec.storageMode = .shared
                guard let target = gpu.makeTexture(descriptor: spec) else { throw CocoaError(.featureUnsupported) }
                let pass = MTLRenderPassDescriptor()
                pass.colorAttachments[0].texture = target
                pass.colorAttachments[0].storeAction = .store
                func render(overview: Bool, view: Navigation = Navigation()) throws -> [UInt8] {
                    let axes = Viewport.basis(yaw: view.yaw, pitch: view.pitch, fov: view.fov,
                                              aspect: Float(w) / Float(h), rotation: rotation)
                    guard let commands = queue.makeCommandBuffer(),
                          let encoder = commands.makeRenderCommandEncoder(descriptor: pass) else {
                        throw CocoaError(.featureUnsupported)
                    }
                    encoder.setRenderPipelineState(pipeline)
                    var params = calibration + rotation + [Float(w), Float(h)]
                    params[22] = overview ? 1 : 0
                    axes.withUnsafeBytes { encoder.setVertexBytes($0.baseAddress!, length: $0.count, index: 0) }
                    params.withUnsafeBytes { encoder.setFragmentBytes($0.baseAddress!, length: $0.count, index: 0) }
                    encoder.setFragmentTexture(texture, index: 0)
                    encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
                    encoder.endEncoding()
                    commands.commit()
                    commands.waitUntilCompleted()
                    if let error = commands.error { throw error }
                    var bytes = [UInt8](repeating: 0, count: w * h * 4)
                    target.getBytes(&bytes, bytesPerRow: 4 * w, from: MTLRegionMake2D(0, 0, w, h), mipmapLevel: 0)
                    return bytes
                }
                let perspective = try render(overview: false)
                let panorama = try render(overview: true)
                let center = (w * h / 2) * 4
                for i in center..<(center + 3) {
                    precondition(abs(Int(perspective[i]) - Int(panorama[i])) <= 2)
                }
                precondition(perspective != panorama)
                // Aim at a pixel off both axes. Metal uses a top-left pixel origin.
                let x = 343, y = 91
                var view = Navigation()
                precondition(view.pick(x: Float(x) + 0.5, y: Float(h - y) - 0.5, width: Float(w), height: Float(h)))
                let aimed = try render(overview: false, view: view)
                for channel in 0..<3 {
                    let original = panorama[(y * w + x) * 4 + channel]
                    precondition(abs(Int(original) - Int(aimed[center + channel])) <= 2)
                }
                print("Photo projections passed (\(texture.width)×\(texture.height), shared buffer: \(texture.buffer != nil))")
            }
        }
    }
}
