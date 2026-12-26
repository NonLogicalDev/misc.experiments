import AppKit
import CoreVideo
import MetalKit
import ImageIO

/// The full-resolution JPEG is already a side-by-side lens pair. Keep ImageIO's
/// RGBX decode alive until Metal has finished reading its last draw.
struct LensPhoto: @unchecked Sendable {
    let texture: MTLTexture

    init(url: URL, device: MTLDevice) throws {
        let options = [kCGImageSourceShouldCache: false] as CFDictionary
        guard let source = CGImageSourceCreateWithURL(url as CFURL, options),
              let image = CGImageSourceCreateImageAtIndex(source, 0, options),
              image.width == 2 * image.height, (128...11904).contains(image.width),
              image.bitsPerPixel == 32, image.bitsPerComponent == 8,
              image.colorSpace?.model == .rgb, image.alphaInfo == .noneSkipLast,
              !image.bitmapInfo.contains(.byteOrder32Little) else { throw CocoaError(.fileReadCorruptFile) }
        try Task.checkCancellation()
        let w = image.width, h = image.height
        let spec = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba8Unorm, width: w,
                                                           height: h, mipmapped: false)
        spec.storageMode = .shared
        spec.usage = .shaderRead
        guard let pixels = image.dataProvider?.data, let bytes = CFDataGetBytePtr(pixels),
              CFDataGetLength(pixels) >= image.bytesPerRow * h else { throw CocoaError(.fileReadCorruptFile) }
        try Task.checkCancellation()
        // X5's 11904×5952 allocation is page-aligned. Mapping it avoids a
        // second 270 MiB RGB buffer. Other row layouts can still use a copy.
        let page = Int(getpagesize())
        let count = CFDataGetLength(pixels)
        if Int(bitPattern: bytes).isMultiple(of: page), count.isMultiple(of: page),
           image.bytesPerRow.isMultiple(of: device.minimumLinearTextureAlignment(for: spec.pixelFormat)),
           let buffer = device.makeBuffer(bytesNoCopy: UnsafeMutableRawPointer(mutating: bytes),
                                          length: count, options: .storageModeShared,
                                          deallocator: { _, _ in withExtendedLifetime(pixels) {} }),
           let mapped = buffer.makeTexture(descriptor: spec, offset: 0, bytesPerRow: image.bytesPerRow) {
            texture = mapped
        } else {
            guard let copy = device.makeTexture(descriptor: spec) else { throw CocoaError(.featureUnsupported) }
            copy.replace(region: MTLRegionMake2D(0, 0, w, h), mipmapLevel: 0,
                         withBytes: bytes, bytesPerRow: image.bytesPerRow)
            texture = copy
        }
    }
}

/// Retain the underlying decoder surfaces and Metal wrappers for the full GPU command lifetime.
final class LensTextures: @unchecked Sendable {
    private let source: LensPair
    private let planes: [CVMetalTexture]
    let textures: [MTLTexture]
    let matrix: Float

    init(_ pair: LensPair, cache: CVMetalTextureCache) throws {
        source = pair
        planes = try Self.map(pair.left, cache, .shaderRead) + Self.map(pair.right, cache, .shaderRead)
        textures = planes.map { CVMetalTextureGetTexture($0)! }
        let tag = CVBufferCopyAttachment(pair.left, kCVImageBufferYCbCrMatrixKey, nil) as? String
        if tag == kCVImageBufferYCbCrMatrix_ITU_R_601_4 as String { matrix = 601 }
        else if tag == kCVImageBufferYCbCrMatrix_ITU_R_2020 as String { matrix = 2020 }
        else { matrix = 709 }
    }

    static func map(_ pixel: CVPixelBuffer, _ cache: CVMetalTextureCache, _ usage: MTLTextureUsage) throws -> [CVMetalTexture] {
        guard CVPixelBufferGetPixelFormatType(pixel) == kCVPixelFormatType_420YpCbCr8BiPlanarFullRange else { throw CocoaError(.featureUnsupported) }
        let attrs = [kCVMetalTextureUsage: usage.rawValue] as CFDictionary
        return try [0, 1].map { i in
            var plane: CVMetalTexture?
            let code = CVMetalTextureCacheCreateTextureFromImage(
                nil, cache, pixel, attrs, i == 0 ? .r8Unorm : .rg8Unorm,
                CVPixelBufferGetWidthOfPlane(pixel, i), CVPixelBufferGetHeightOfPlane(pixel, i), i, &plane)
            guard code == kCVReturnSuccess, let plane, CVMetalTextureGetTexture(plane) != nil
                else { throw CocoaError(.featureUnsupported) }
            return plane
        }
    }
}

/// AppKit reports precise scrolling in points and wheel movement in lines.
struct Navigation {
    private(set) var yaw: Float = 0
    private(set) var pitch: Float = 0
    private(set) var fov: Float = .pi / 2

    // Project a click in the centered 2:1 overview back onto the same sphere.
    mutating func pick(x: Float, y: Float, width: Float, height: Float) -> Bool {
        let span = min(width, 2 * height)
        guard span > 0 else { return false }
        let u = (x - width / 2) / span
        let v = (y - height / 2) / span
        guard abs(u) <= 0.5, abs(v) <= 0.25 else { return false }
        yaw = 2 * .pi * u
        pitch = 2 * .pi * v
        return true
    }

    mutating func pan(horizontal: Float, vertical: Float) {
        yaw = (yaw + horizontal).remainder(dividingBy: 2 * .pi)
        pitch = min(.pi / 2, max(-.pi / 2, pitch + vertical))
    }

    mutating func drag(dx: Float, dy: Float, width: Float) {
        guard width > 0 else { return }
        // A point at the center follows the pointer at any field of view.
        let scale = 2 * tan(fov / 2) / width
        pan(horizontal: -dx * scale, vertical: dy * scale)
    }

    mutating func scroll(dx: Float, dy: Float, width: Float, precise: Bool, control: Bool) {
        if precise && !control {
            drag(dx: dx, dy: dy, width: width)
        } else {
            magnify(dy * (precise ? 1 : 28) * 0.004)
        }
    }

    // NSEvent gives incremental deltas. Equal and opposite amounts cancel away from the zoom limits.
    mutating func magnify(_ delta: Float) {
        guard delta.isFinite else { return }
        fov = min(.pi * 0.7, max(.pi * (24.0 / 180.0), fov * exp(-delta)))
    }
}

/// Render directly from the two lens images. Keep the last frame for navigation while paused.
@MainActor
final class Viewport: MTKView {
    private let queue: MTLCommandQueue
    private var pipeline: MTLRenderPipelineState
    private let cache: CVMetalTextureCache
    private var source: Source?
    private var video: LensTextures?
    private var lenses: [Float] = []
    private var rotation: [Float] = []
    private var navigation = Navigation()
    private var previous: NSPoint?
    private var photoPipeline: MTLRenderPipelineState?
    private var hasFullPhoto = false
    var overview = false
    var onPick: (() -> Void)?

    init(panorama: CGImage? = nil) throws {
        guard let gpu = MTLCreateSystemDefaultDevice(), let commands = gpu.makeCommandQueue() else {
            throw CocoaError(.featureUnsupported)
        }
        queue = commands
        var textures: CVMetalTextureCache?
        guard CVMetalTextureCacheCreate(nil, nil, gpu, nil, &textures) == kCVReturnSuccess,
              let textures else { throw CocoaError(.featureUnsupported) }
        cache = textures
        let library = try gpu.makeLibrary(source: Self.shader, options: nil)
        let descriptor = MTLRenderPipelineDescriptor()
        descriptor.vertexFunction = library.makeFunction(name: "perspective")
        descriptor.fragmentFunction = library.makeFunction(name: panorama == nil ? "live" : "panorama")
        descriptor.colorAttachments[0].pixelFormat = .bgra8Unorm
        pipeline = try gpu.makeRenderPipelineState(descriptor: descriptor)
        super.init(frame: .zero, device: gpu)
        colorPixelFormat = .bgra8Unorm
        isPaused = true
        enableSetNeedsDisplay = true
        if let panorama {
            descriptor.fragmentFunction = library.makeFunction(name: "stitch")
            photoPipeline = try? gpu.makeRenderPipelineState(descriptor: descriptor)
            source = try Source(panorama, device: gpu)
            rotation = [1, 0, 0, 0, 1, 0, 0, 0, 1]
            needsDisplay = true
        }
    }

    @available(*, unavailable)
    required init(coder: NSCoder) { fatalError() }

    // Preserve any panning and zooming that happened during decoding.
    func upgrade(_ photo: LensPhoto, calibration: [Float], rotation: [Float]) throws {
        guard let photoPipeline, calibration.count == 23, calibration.allSatisfy(\.isFinite),
              rotation.count == 9, rotation.allSatisfy(\.isFinite) else {
            throw CocoaError(.featureUnsupported)
        }
        source = Source(photo.texture)
        pipeline = photoPipeline
        lenses = calibration
        self.rotation = rotation
        hasFullPhoto = true
        needsDisplay = true
    }

    func configure(_ calibration: [Float]) {
        guard calibration.count == 23, calibration.allSatisfy(\.isFinite) else { return }
        lenses = calibration
        source = nil
        navigation = Navigation()
    }

    func show(_ frame: LensPair, rotation: [Float]) throws {
        guard rotation.count == 9, rotation.allSatisfy(\.isFinite), lenses.count == 23
            else { throw CocoaError(.fileReadCorruptFile) }
        let mapped = try LensTextures(frame, cache: cache)
        video = mapped
        self.rotation = rotation
        needsDisplay = true
    }

    override func mouseDown(with event: NSEvent) {
        let point = convert(event.locationInWindow, from: nil)
        if overview {
            previous = nil
            if navigation.pick(x: Float(point.x), y: Float(isFlipped ? bounds.height - point.y : point.y),
                               width: Float(bounds.width), height: Float(bounds.height)) {
                onPick?()
            }
            return
        }
        previous = point
        if event.clickCount == 2 { reset() }
    }

    func zoom(_ amount: Float) {
        navigation.magnify(amount)
        needsDisplay = true
    }

    func reset() {
        navigation = Navigation()
        needsDisplay = true
    }

    func pan(horizontal: Float, vertical: Float) {
        navigation.pan(horizontal: horizontal, vertical: vertical)
        needsDisplay = true
    }

    override func mouseDragged(with event: NSEvent) {
        guard !overview else { return }
        let point = convert(event.locationInWindow, from: nil)
        defer { previous = point }
        guard let previous else { return }
        let dy = Float(previous.y - point.y) * (isFlipped ? -1 : 1)
        navigation.drag(dx: Float(point.x - previous.x), dy: dy, width: Float(bounds.width))
        needsDisplay = true
    }

    override func scrollWheel(with event: NSEvent) {
        guard !overview else { return }
        navigation.scroll(dx: Float(event.scrollingDeltaX), dy: Float(event.scrollingDeltaY),
                          width: Float(bounds.width), precise: event.hasPreciseScrollingDeltas,
                          control: event.modifierFlags.contains(.control))
        needsDisplay = true
    }

    override func magnify(with event: NSEvent) {
        guard !overview else { return }
        navigation.magnify(Float(event.magnification))
        needsDisplay = true
    }

    /// Map the view's center and half-extents from world coordinates into the camera frame.
    nonisolated static func basis(yaw: Float, pitch: Float, fov: Float,
                                  aspect: Float, rotation: [Float]) -> [Float] {
        let sy = sin(yaw), cy = cos(yaw), sp = sin(pitch), cp = cos(pitch)
        let scale = tan(fov / 2)
        let right = SIMD3<Float>(cy, 0, sy) * scale
        let up = SIMD3<Float>(-sy * sp, cp, cy * sp) * (scale / aspect)
        let forward = SIMD3<Float>(sy * cp, sp, -cy * cp)
        return [right, up, forward].flatMap { axis in
            [0, 3, 6].map { i in
                let row = SIMD3<Float>(rotation[i], rotation[i+1], rotation[i+2])
                return simd_dot(row, axis)
            }
        }
    }

    override func draw(_ dirtyRect: NSRect) {
        guard (source != nil || video != nil), rotation.count == 9, let pass = currentRenderPassDescriptor,
              let drawable = currentDrawable, let commands = queue.makeCommandBuffer(),
              let encoder = commands.makeRenderCommandEncoder(descriptor: pass) else { return }
        let axes = Self.basis(yaw: navigation.yaw, pitch: navigation.pitch, fov: navigation.fov,
                              aspect: Float(drawable.texture.width) / Float(drawable.texture.height),
                              rotation: rotation)
        encoder.setRenderPipelineState(pipeline)
        axes.withUnsafeBytes { encoder.setVertexBytes($0.baseAddress!, length: $0.count, index: 0) }
        if !lenses.isEmpty {
            var params = lenses
            if let video { params[22] = video.matrix }
            if hasFullPhoto {
                params[22] = overview ? 1 : 0
                params += rotation + [Float(drawable.texture.width), Float(drawable.texture.height)]
            }
            params.withUnsafeBytes { encoder.setFragmentBytes($0.baseAddress!, length: $0.count, index: 0) }
        } else {
            let params: [Float] = [overview ? 1 : 0, Float(drawable.texture.width), Float(drawable.texture.height)]
            params.withUnsafeBytes { encoder.setFragmentBytes($0.baseAddress!, length: $0.count, index: 0) }
        }
        if let video {
            // Each lens uses two planes. Swap both bindings together without copying pixels.
            let swap = lenses[22] == 1 ? 2 : 0
            for (i, texture) in video.textures.enumerated() { encoder.setFragmentTexture(texture, index: i ^ swap) }
            commands.addCompletedHandler { _ in withExtendedLifetime(video) {} }
        } else if let source {
            encoder.setFragmentTexture(source.texture, index: 0)
        }
        encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        encoder.endEncoding()
        commands.present(drawable)
        commands.commit()
    }

    private final class Source: @unchecked Sendable {
        let texture: MTLTexture

        init(_ texture: MTLTexture) { self.texture = texture }

        // Poster.image() provides top-down RGBA8 pixels in a 2:1 equirectangular image.
        init(_ photo: CGImage, device: MTLDevice) throws {
            let spec = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba8Unorm, width: photo.width,
                                                               height: photo.height, mipmapped: false)
            spec.storageMode = .shared
            spec.usage = .shaderRead
            guard photo.bitsPerPixel == 32, let pixels = photo.dataProvider?.data,
                  let bytes = CFDataGetBytePtr(pixels), let copy = device.makeTexture(descriptor: spec) else {
                throw CocoaError(.fileReadCorruptFile)
            }
            copy.replace(region: MTLRegionMake2D(0, 0, photo.width, photo.height), mipmapLevel: 0,
                         withBytes: bytes, bytesPerRow: photo.bytesPerRow)
            texture = copy
        }
    }

    nonisolated static let shader = """
    #include <metal_stdlib>
    using namespace metal;

    struct Ray {
        float4 position [[position]];
        float3 direction;
    };

    vertex Ray perspective(uint id [[vertex_id]], constant float *a [[buffer(0)]]) {
        float2 p = float2(id == 1 ? 3.0 : -1.0, id == 2 ? 3.0 : -1.0);
        float3 right(a[0], a[1], a[2]);
        float3 up(a[3], a[4], a[5]);
        float3 forward(a[6], a[7], a[8]);
        return {float4(p, 0, 1), forward + p.x * right + p.y * up};
    }

    // Same normalized unified camera model and radial/tangential terms as src/core/src/stitch.rs.
    float2 lensUV(constant float *l, float3 ray) {
        float2 uv = float2(ray.x, -ray.y) / (l[0] - ray.z);
        float r = dot(uv, uv);
        float radial = 1.0 + r * (l[5] + r * (l[6] + r * l[7]));
        float2 tangent = 2.0 * uv.x * uv.y * float2(l[8], l[9])
                       + (r + 2.0 * uv * uv) * float2(l[9], l[8]);
        return float2(l[3], l[4]) + float2(l[1], l[2]) * (uv * radial + tangent);
    }

    float3 lensRGB(float2 uv, texture2d<float> y, texture2d<float> chroma, float matrix) {
        constexpr sampler bilinear(coord::normalized, address::clamp_to_edge, filter::linear);
        float luma = y.sample(bilinear, uv).r;
        float2 c = chroma.sample(bilinear, uv).rg - (128.0 / 255.0);
        if (matrix == 601)
            return luma + float3(1.402 * c.y, -0.34414 * c.x - 0.71414 * c.y, 1.772 * c.x);
        if (matrix == 2020)
            return luma + float3(1.4746 * c.y, -0.16455 * c.x - 0.57135 * c.y, 1.8814 * c.x);
        return luma + float3(1.5748 * c.y, -0.18732 * c.x - 0.46812 * c.y, 1.8556 * c.x);
    }

    float3 cameraRGB(float3 d, constant float *lensData, float matrix,
                     texture2d<float> left, texture2d<float> leftUV,
                     texture2d<float> right, texture2d<float> rightUV) {
        constexpr float seam = 0.027;
        if (d.z < -seam) return lensRGB(lensUV(lensData, d), left, leftUV, matrix);
        float s = lensData[20], c = lensData[21];
        float3 rear(s * d.y - c * d.x, s * d.x + c * d.y, -d.z);
        float3 back = lensRGB(lensUV(lensData + 10, rear), right, rightUV, matrix);
        if (d.z > seam) return back;
        return mix(lensRGB(lensUV(lensData, d), left, leftUV, matrix), back, 0.5 + 0.5 * d.z / seam);
    }

    fragment float4 live(Ray pixel [[stage_in]], constant float *c [[buffer(0)]],
                         texture2d<float> left [[texture(0)]], texture2d<float> leftUV [[texture(1)]],
                         texture2d<float> right [[texture(2)]], texture2d<float> rightUV [[texture(3)]]) {
        return float4(cameraRGB(normalize(pixel.direction), c, c[22], left, leftUV, right, rightUV), 1.0);
    }

    float3 lens(texture2d<float> image, constant float *l, float3 ray, float index) {
        float2 xy = lensUV(l, ray);
        float edge = 0.5 / float(image.get_height());
        xy = clamp(xy, edge, 1.0 - edge);
        xy.x = (index + xy.x) * 0.5;
        constexpr sampler bilinear(coord::normalized, address::clamp_to_edge, filter::linear);
        return image.sample(bilinear, xy).rgb;
    }

    float4 equirectangular(float3 d, texture2d<float> image) {
        float2 uv = float2(0.5 + atan2(d.x, -d.z) / (2.0 * M_PI_F),
                           0.5 - asin(clamp(d.y, -1.0f, 1.0f)) / M_PI_F);
        constexpr sampler sphere(coord::normalized, s_address::repeat, t_address::clamp_to_edge, filter::linear);
        return image.sample(sphere, uv);
    }

    float2 overviewPoint(float2 position, float2 size) {
        return (position - 0.5 * size) * float2(2.0, -4.0) / min(size.x, 2.0 * size.y);
    }

    fragment float4 panorama(Ray pixel [[stage_in]], texture2d<float> image [[texture(0)]],
                             constant float *c [[buffer(0)]]) {
        if (c[0] != 0.0) {
            float2 p = overviewPoint(pixel.position.xy, float2(c[1], c[2]));
            if (any(abs(p) > 1.0)) return float4(0, 0, 0, 1);
            constexpr sampler bilinear(coord::normalized, address::clamp_to_edge, filter::linear);
            return image.sample(bilinear, 0.5 + p * float2(0.5, -0.5));
        }
        return equirectangular(normalize(pixel.direction), image);
    }

    float3 photoRGB(float3 d, constant float *c, texture2d<float> image) {
        constexpr float seam = 0.027;
        // INSP stores the front lens in the right half, opposite INSV track order.
        if (d.z < -seam) return lens(image, c, d, 1.0);
        float3 rear(c[20] * d.y - c[21] * d.x, c[20] * d.x + c[21] * d.y, -d.z);
        float3 back = lens(image, c + 10, rear, 0.0);
        if (d.z > seam) return back;
        return mix(lens(image, c, d, 1.0), back, 0.5 + 0.5 * d.z / seam);
    }

    fragment float4 stitch(Ray pixel [[stage_in]], texture2d<float> image [[texture(0)]],
                           constant float *c [[buffer(0)]]) {
        float3 d = normalize(pixel.direction);
        if (c[22] != 0.0) {
            // Reconstruct equirectangular rays in a centered 2:1 rectangle.
            float2 p = overviewPoint(pixel.position.xy, float2(c[32], c[33]));
            if (any(abs(p) > 1.0)) return float4(0, 0, 0, 1);
            float lon = p.x * M_PI_F, lat = p.y * M_PI_F * 0.5;
            float3 v(sin(lon) * cos(lat), sin(lat), -cos(lon) * cos(lat));
            d = float3(dot(float3(c[23], c[24], c[25]), v),
                       dot(float3(c[26], c[27], c[28]), v),
                       dot(float3(c[29], c[30], c[31]), v));
        }
        return float4(photoRGB(d, c, image), 1.0);
    }
    """
}
