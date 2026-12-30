#if os(iOS)
import UIKit
#else
import AppKit
#endif
import CoreVideo
import MetalKit
import ImageIO

/// The full-resolution JPEG is already a side-by-side lens pair. Keep ImageIO's
/// RGBX decode alive until Metal has finished reading its last draw.
struct LensPhoto: @unchecked Sendable {
    let texture: MTLTexture

    init(url: URL, device: MTLDevice, preview: Bool = false) throws {
        let options = [kCGImageSourceShouldCache: false] as CFDictionary
        guard let source = CGImageSourceCreateWithURL(url as CFURL, options) else {
            throw CocoaError(.fileReadCorruptFile)
        }
        // A preview without a trailer poster still needs a bounded decode in the Files extension.
        let thumbnail = [kCGImageSourceCreateThumbnailFromImageAlways: true,
                         kCGImageSourceThumbnailMaxPixelSize: 3072] as CFDictionary
        guard var image = preview ? CGImageSourceCreateThumbnailAtIndex(source, 0, thumbnail)
                                   : CGImageSourceCreateImageAtIndex(source, 0, options),
              image.width == 2 * image.height, (128...11904).contains(image.width),
              image.bitsPerPixel == 32, image.bitsPerComponent == 8,
              image.colorSpace?.model == .rgb else { throw CocoaError(.fileReadCorruptFile) }
        let format: MTLPixelFormat
        if image.bitmapInfo.contains(.byteOrder32Little) && [.noneSkipFirst, .premultipliedFirst].contains(image.alphaInfo) {
            format = .bgra8Unorm
        } else if !image.bitmapInfo.contains(.byteOrder32Little) && [.noneSkipLast, .premultipliedLast].contains(image.alphaInfo) {
            format = .rgba8Unorm
        } else {
            // ImageIO thumbnails can also be XRGB. Convert only when no native texture layout matches.
            guard let context = CGContext(data: nil, width: image.width, height: image.height,
                      bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                      bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue)
            else { throw CocoaError(.fileReadTooLarge) }
            context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
            guard let converted = context.makeImage() else { throw CocoaError(.fileReadCorruptFile) }
            image = converted
            format = .rgba8Unorm
        }
        try Task.checkCancellation()
        let w = image.width, h = image.height
        let spec = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: format, width: w,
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
    private(set) var position: Float = 0
    private var relativeZoom: Float = 0
    private var slideTilt: Float?
    var fov: Float { blend(field(at: lower), field(at: upper)) }
    private(set) var roll: Float = 0
    var preset: Int { Int(position.rounded()) }
    private var lower: Int { Int(position) }
    private var upper: Int { min(lower + 1, 5) }
    private var weight: Float {
        let f = position - Float(lower)
        return f * f * (3 - 2 * f)
    }
    private func blend(_ a: Float, _ b: Float) -> Float { a + weight * (b - a) }
    private var defaultPitch: Float { blend(lower == 4 ? -.pi / 2 : 0, upper == 4 ? -.pi / 2 : 0) }
    var rim: Float { blend(lower == 5 ? 1 : 0, upper == 5 ? 1 : 0) }

    // Ordered like the Mac slider and presetRay. Long-edge fields of view in degrees.
    private static let angles: [(initial: Float, min: Float, max: Float)] = [
        (90, 24, 126), (110, 24, 150), (135, 32, 178), (155, 32, 178), (300, 120, 340), (360, 24, 360)
    ]

    // Preserve zoom relative to each endpoint lens. A single interpolated
    // field of view could exceed an individual lens's optical limits.
    private func field(at index: Int) -> Float {
        let a = Self.angles[index]
        let limit = relativeZoom < 0 ? a.min : a.max
        return (a.initial + abs(relativeZoom) * (limit - a.initial)) * (.pi / 180)
    }

    private func scale(at preset: Int) -> Float {
        let fov = field(at: preset)
        switch preset {
        case 0: return 2 * tan(fov / 2)
        case 1, 4: return 4 * tan(fov / 4)
        case 2: return 8 * tan(fov / 8)
        default: return fov
        }
    }

    var scales: SIMD2<Float> { SIMD2(scale(at: lower), scale(at: upper)) }
    var planeWidth: Float {
        let widths = scales
        return blend(lower == 4 ? min(.pi, widths.x) : widths.x, upper == 4 ? min(.pi, widths.y) : widths.y)
    }

    func diameter(width: Float, height: Float) -> Float {
        max(width, height) - rim * abs(width - height)
    }

    private mutating func slideTo(_ value: Float) {
        let tilt = slideTilt ?? (pitch - defaultPitch)
        slideTilt = tilt
        position = min(5, max(0, value))
        pitch = min(.pi / 2, max(-.pi / 2, defaultPitch + tilt))
    }

    mutating func endSlide() {
        guard slideTilt != nil || position > 4 else { return }
        if position > 4 || abs(position - position.rounded()) <= 0.09 { slideTo(position.rounded()) }
        slideTilt = nil
    }

    mutating func control(look: SIMD2<Float>, zoom: Float, roll: Float, projection: Int, slide: Float = 0) {
        let next = Int(position.rounded(projection > 0 ? .down : .up)) + projection
        if projection != 0, Self.angles.indices.contains(next) {
            if next == 4 { pitch = -.pi / 2 }
            else if next == 5 || position > 3 { pitch = 0 }
            position = Float(next)
            slideTilt = nil
            relativeZoom = 0
        } else if slide != 0 && slide.isFinite {
            slideTo(position + slide)
        }
        if zoom != 0 { magnify(zoom) }
        self.roll = (self.roll + roll).remainder(dividingBy: 2 * .pi)
        if look != .zero {
            let speed = min(Float.pi, planeWidth)
            pan(horizontal: look.x * speed, vertical: look.y * speed)
        }
    }

    // Project a click in the centered 2:1 overview back onto the same sphere.
    mutating func pick(x: Float, y: Float, width: Float, height: Float) -> Bool {
        let span = min(width, 2 * height)
        guard span > 0 else { return false }
        let u = (x - width / 2) / span
        let v = (y - height / 2) / span
        guard abs(u) <= 0.5, abs(v) <= 0.25 else { return false }
        yaw = 2 * .pi * u
        slideTilt = nil
        pitch = 2 * .pi * v
        return true
    }

    mutating func pan(horizontal: Float, vertical: Float) {
        slideTilt = nil
        let c = cos(roll), s = sin(roll)
        yaw = (yaw + c * horizontal - s * vertical).remainder(dividingBy: 2 * .pi)
        pitch = min(.pi / 2, max(-.pi / 2, pitch + s * horizontal + c * vertical))
    }

    mutating func drag(dx: Float, dy: Float, width: Float) {
        guard width > 0 else { return }
        // A point at the center follows the pointer at any field of view.
        let scale = planeWidth / width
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
        let a = Self.angles[lower], b = Self.angles[upper]
        let base = blend(a.initial, b.initial)
        let target = fov * (180 / .pi) * exp(-delta)
        let bound = target < base ? blend(a.min, b.min) : blend(a.max, b.max)
        let range = abs(bound - base)
        relativeZoom = range == 0 ? 0 : min(1, max(-1, (target - base) / range))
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
    #if os(macOS)
    private var previous: NSPoint?
    #endif
    private var photoPipeline: MTLRenderPipelineState?
    private var hasFullPhoto = false
    var overview = false { didSet { setNeedsDisplay(bounds) } }
    var onPick: (() -> Void)?

    init(panorama: CGImage? = nil, panoramaVideo: Bool = false, photo: Bool = false) throws {
        guard let gpu = MTLCreateSystemDefaultDevice(), let commands = gpu.makeCommandQueue() else {
            throw CocoaError(.featureUnsupported)
        }
        queue = commands
        var textures: CVMetalTextureCache?
        guard CVMetalTextureCacheCreate(nil, nil, gpu, nil, &textures) == kCVReturnSuccess,
              let textures else { throw CocoaError(.featureUnsupported) }
        cache = textures
        let options = MTLCompileOptions()
        #if os(iOS)
        options.preprocessorMacros = ["MOBILE_VIEWER": "1" as NSString]
        #endif
        let library = try gpu.makeLibrary(source: Self.shader, options: options)
        let descriptor = MTLRenderPipelineDescriptor()
        descriptor.vertexFunction = library.makeFunction(name: "perspective")
        descriptor.fragmentFunction = library.makeFunction(name: panorama == nil && !panoramaVideo ? "live" : "panorama")
        descriptor.colorAttachments[0].pixelFormat = .bgra8Unorm
        pipeline = try gpu.makeRenderPipelineState(descriptor: descriptor)
        super.init(frame: .zero, device: gpu)
        colorPixelFormat = .bgra8Unorm
        isPaused = true
        enableSetNeedsDisplay = true
        #if os(iOS)
        let drag = UIPanGestureRecognizer(target: self, action: #selector(dragged))
        drag.maximumNumberOfTouches = 1
        addGestureRecognizer(drag)
        addGestureRecognizer(UIPinchGestureRecognizer(target: self, action: #selector(pinched)))
        let tap = UITapGestureRecognizer(target: self, action: #selector(tapped))
        let reset = UITapGestureRecognizer(target: self, action: #selector(doubleTapped))
        reset.numberOfTapsRequired = 2
        tap.require(toFail: reset)
        addGestureRecognizer(tap)
        addGestureRecognizer(reset)
        #endif
        if panoramaVideo { rotation = [1,0,0, 0,1,0, 0,0,1] }
        if panorama != nil || photo {
            descriptor.fragmentFunction = library.makeFunction(name: "stitch")
            photoPipeline = try? gpu.makeRenderPipelineState(descriptor: descriptor)
            if let panorama { source = try Source(panorama, device: gpu) }
            rotation = [1, 0, 0, 0, 1, 0, 0, 0, 1]
            setNeedsDisplay(bounds)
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
        setNeedsDisplay(bounds)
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
        setNeedsDisplay(bounds)
    }

    #if os(iOS)
    var onTap: (() -> Void)?

    override func layoutSubviews() {
        super.layoutSubviews()
        // Paused Metal views must redraw after attachment, rotation and split-view resizing.
        setNeedsDisplay()
    }

    func endSlide() {
        navigation.endSlide()
        setNeedsDisplay()
    }

    func control(look: SIMD2<Float>, zoom: Float, roll: Float, projection: Int, slide: Float) {
        guard !overview else { return }
        navigation.control(look: look, zoom: zoom, roll: roll, projection: projection, slide: slide)
        setNeedsDisplay()
    }

    @objc private func dragged(_ gesture: UIPanGestureRecognizer) {
        guard !overview else { return }
        let delta = gesture.translation(in: self)
        gesture.setTranslation(.zero, in: self)
        let span = navigation.diameter(width: Float(bounds.width), height: Float(bounds.height))
        navigation.drag(dx: Float(delta.x), dy: Float(delta.y), width: span)
        setNeedsDisplay(bounds)
    }

    @objc private func pinched(_ gesture: UIPinchGestureRecognizer) {
        guard !overview else { return }
        zoom(log(Float(gesture.scale)))
        gesture.scale = 1
    }

    @objc private func doubleTapped() {
        if overview { onPick?() }
        reset()
    }

    @objc private func tapped(_ gesture: UITapGestureRecognizer) {
        let point = gesture.location(in: self)
        if overview && navigation.pick(x: Float(point.x), y: Float(bounds.height - point.y),
                                        width: Float(bounds.width), height: Float(bounds.height)) {
            onPick?()
        } else { onTap?() }
    }

    // Bind the decoded BGRA surface directly for stitched MP4/MOV playback.
    func showPanorama(_ pixel: CVPixelBuffer) throws {
        var wrapper: CVMetalTexture?
        guard CVMetalTextureCacheCreateTextureFromImage(nil, cache, pixel, nil, .bgra8Unorm,
                  CVPixelBufferGetWidth(pixel), CVPixelBufferGetHeight(pixel), 0, &wrapper) == kCVReturnSuccess,
              let wrapper, let texture = CVMetalTextureGetTexture(wrapper) else {
            throw CocoaError(.featureUnsupported)
        }
        source = Source(texture, backing: (pixel, wrapper))
        setNeedsDisplay(bounds)
    }
    #else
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

    #endif

    func zoom(_ amount: Float) {
        navigation.magnify(amount)
        setNeedsDisplay(bounds)
    }

    func reset() {
        navigation = Navigation()
        setNeedsDisplay(bounds)
    }

    func pan(horizontal: Float, vertical: Float) {
        navigation.pan(horizontal: horizontal, vertical: vertical)
        setNeedsDisplay(bounds)
    }

    #if os(macOS)
    override func mouseDragged(with event: NSEvent) {
        guard !overview else { return }
        let point = convert(event.locationInWindow, from: nil)
        defer { previous = point }
        guard let previous else { return }
        let dy = Float(previous.y - point.y) * (isFlipped ? -1 : 1)
        navigation.drag(dx: Float(point.x - previous.x), dy: dy, width: Float(bounds.width))
        setNeedsDisplay(bounds)
    }

    override func scrollWheel(with event: NSEvent) {
        guard !overview else { return }
        navigation.scroll(dx: Float(event.scrollingDeltaX), dy: Float(event.scrollingDeltaY),
                          width: Float(bounds.width), precise: event.hasPreciseScrollingDeltas,
                          control: event.modifierFlags.contains(.control))
        setNeedsDisplay(bounds)
    }

    override func magnify(with event: NSEvent) {
        guard !overview else { return }
        navigation.magnify(Float(event.magnification))
        setNeedsDisplay(bounds)
    }

    #endif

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

    override func draw(_ dirtyRect: CGRect) {
        guard (source != nil || video != nil), rotation.count == 9, let pass = currentRenderPassDescriptor,
              let drawable = currentDrawable, let commands = queue.makeCommandBuffer(),
              let encoder = commands.makeRenderCommandEncoder(descriptor: pass) else { return }
        let w = Float(drawable.texture.width), h = Float(drawable.texture.height)
        #if os(iOS)
        // Rotate right and up in the view plane, keeping the center ray fixed.
        var axes = Self.basis(yaw: navigation.yaw, pitch: navigation.pitch, fov: .pi / 2,
                              aspect: 1, rotation: rotation)
        let s = sin(navigation.roll), c = cos(navigation.roll)
        for i in 0..<3 {
            let right = axes[i], up = axes[i + 3]
            axes[i] = right * c + up * s
            axes[i + 3] = up * c - right * s
        }
        let span = navigation.diameter(width: w, height: h)
        let scales = navigation.scales
        axes += [0.5 * w / span, 0.5 * h / span, navigation.position, scales.x, scales.y, navigation.rim]
        #else
        let axes = Self.basis(yaw: navigation.yaw, pitch: navigation.pitch, fov: navigation.fov,
                              aspect: w / h, rotation: rotation)
        #endif
        encoder.setRenderPipelineState(pipeline)
        axes.withUnsafeBytes { encoder.setVertexBytes($0.baseAddress!, length: $0.count, index: 0) }
        if !lenses.isEmpty {
            var params = lenses
            if let video {
                params[22] = video.matrix
                params += rotation + [Float(drawable.texture.width), Float(drawable.texture.height), overview ? 1 : 0]
            }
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
            commands.addCompletedHandler { _ in withExtendedLifetime(source) {} }
        }
        encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        encoder.endEncoding()
        commands.present(drawable)
        commands.commit()
    }

    private final class Source: @unchecked Sendable {
        let texture: MTLTexture

        private var backing: (CVPixelBuffer, CVMetalTexture)?
        init(_ texture: MTLTexture, backing: (CVPixelBuffer, CVMetalTexture)? = nil) {
            self.texture = texture
            self.backing = backing
        }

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

    // Input is measured in the projection's scaled plane, right and up.
    float3 presetRay(int preset, float2 p) {
        if (preset == 0) return float3(p, 1);
        if (preset == 2) {
            // Conformal double-angle projection, between stereographic and cylindrical.
            float r = dot(p,p) * 0.0625;
            return float3(p.x*(1-r), p.y*(1+r), (1-r)*(1-r) - 0.25*p.x*p.x);
        }
        if (preset == 3) return float3(sin(p.x), sinh(p.y), cos(p.x));
        if (preset == 5) {
            float r = length(p);
            if (r >= M_PI_F) return float3(0, 0, -1);
            return float3(p * (r > 0 ? sin(r) / r : 1.0), cos(r));
        }
        // Stereographic Dewarp and Tiny Planet.
        return float3(p, 1.0 - dot(p, p) * 0.25);
    }

    float3 projectionRay(float2 p, float position, float2 scales) {
        int index = int(position);
        float t = smoothstep(0.0, 1.0, fract(position));
        float3 ray = presetRay(index, p * scales.x);
        if (t > 0) {
            // Spherical interpolation before a single image sample.
            float3 first = normalize(ray);
            float3 second = normalize(presetRay(index + 1, p * scales.y));
            float cosine = dot(first, second);
            if (cosine > 0.99995) {
                ray = mix(first, second, t);
            } else {
                float angle = acos(max(cosine, -1.0));
                ray = first * sin((1.0 - t) * angle) + second * sin(t * angle);
            }
        }
        return ray;
    }

    struct Ray {
        float4 position [[position]];
        float3 direction;
        #ifdef MOBILE_VIEWER
        float3 right [[flat]];
        float3 up [[flat]];
        float2 plane;
        float4 lens [[flat]];
        #endif
    };

    vertex Ray perspective(uint id [[vertex_id]], constant float *a [[buffer(0)]]) {
        float2 p = float2(id == 1 ? 3.0 : -1.0, id == 2 ? 3.0 : -1.0);
        float3 right(a[0], a[1], a[2]);
        float3 up(a[3], a[4], a[5]);
        float3 forward(a[6], a[7], a[8]);
        #ifdef MOBILE_VIEWER
        return {float4(p, 0, 1), forward, right, up, p * float2(a[9], a[10]), float4(a[11], a[12], a[13], a[14])};
        #else
        return {float4(p, 0, 1), forward + p.x * right + p.y * up};
        #endif
    }

    float3 viewRay(Ray pixel) {
        #ifdef MOBILE_VIEWER
        float2 rim = pixel.plane * pixel.lens.w;
        if (dot(rim, rim) > 0.25) return float3(0);
        float3 ray = projectionRay(pixel.plane, pixel.lens.x, pixel.lens.yz);
        return normalize(ray.x * pixel.right + ray.y * pixel.up + ray.z * pixel.direction);
        #else
        return normalize(pixel.direction);
        #endif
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
        float3 d = viewRay(pixel);
        if (all(d == 0)) return float4(0, 0, 0, 1);
        return equirectangular(d, image);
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

    bool overviewRay(float2 position, constant float *c, thread float3 &d) {
        float2 p = overviewPoint(position, float2(c[32], c[33]));
        if (any(abs(p) > 1.0)) return false;
        float lon = p.x * M_PI_F, lat = p.y * M_PI_F * 0.5;
        float3 v(sin(lon) * cos(lat), sin(lat), -cos(lon) * cos(lat));
        d = float3(dot(float3(c[23], c[24], c[25]), v),
                   dot(float3(c[26], c[27], c[28]), v),
                   dot(float3(c[29], c[30], c[31]), v));
        return true;
    }

    fragment float4 live(Ray pixel [[stage_in]], constant float *c [[buffer(0)]],
                         texture2d<float> left [[texture(0)]], texture2d<float> leftUV [[texture(1)]],
                         texture2d<float> right [[texture(2)]], texture2d<float> rightUV [[texture(3)]]) {
        float3 d = viewRay(pixel);
        if (c[34] != 0.0) {
            if (!overviewRay(pixel.position.xy, c, d)) return float4(0, 0, 0, 1);
        }
        if (all(d == 0)) return float4(0, 0, 0, 1);
        return float4(cameraRGB(d, c, c[22], left, leftUV, right, rightUV), 1.0);
    }

    fragment float4 stitch(Ray pixel [[stage_in]], texture2d<float> image [[texture(0)]],
                           constant float *c [[buffer(0)]]) {
        float3 d = viewRay(pixel);
        if (c[22] != 0.0) {
            // Reconstruct equirectangular rays in a centered 2:1 rectangle.
            if (!overviewRay(pixel.position.xy, c, d)) return float4(0, 0, 0, 1);
        }
        if (all(d == 0)) return float4(0, 0, 0, 1);
        return float4(photoRGB(d, c, image), 1.0);
    }
    """
}
