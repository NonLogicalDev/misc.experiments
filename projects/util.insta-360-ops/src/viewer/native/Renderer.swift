import Accelerate
import AVFoundation
import Metal

// The C API is serialized by the dedicated Rust render thread. No UI or Swift
// executor thread waits here. Keep AVFoundation's reader isolated on its actor.
private final class Pending<T: Sendable>: @unchecked Sendable {
    private let finished = DispatchSemaphore(value: 0)
    private var result: Result<T, Error>?

    static func start(_ run: @escaping @Sendable () async throws -> T) -> Pending<T> {
        let call = Pending()
        Task.detached(priority: .userInitiated) {
            do { call.result = .success(try await run()) }
            catch { call.result = .failure(error) }
            call.finished.signal()
        }
        return call
    }

    func wait() throws -> T {
        finished.wait()
        return try result!.get()
    }
}

private let identity: [Float] = [1,0,0, 0,1,0, 0,0,1]
private let nv12 = kCVPixelFormatType_420YpCbCr8BiPlanarFullRange

private final class Renderer {
    let gpu: MTLDevice
    let queue: MTLCommandQueue
    let cache: CVMetalTextureCache
    let project: MTLComputePipelineState
    // Build optional pipelines only when a capture or optical-flow stitch needs one.
    private let captureKernel: MTLFunction
    private let flowKernel: MTLFunction
    private lazy var capture = try? gpu.makeComputePipelineState(function: captureKernel)
    private lazy var estimateFlow = try? gpu.makeComputePipelineState(function: flowKernel)
    // Keep in sync with seamNodes in Projection.metal. Flow depends only on the lens pair.
    static let nodes = 512
    let flow: MTLBuffer
    var flowReady = false
    var adjustments = [Float](repeating: 0, count: 8)
    var pool: CVPixelBufferPool?
    var size = (0, 0)

    var video: Video?
    var timeline: Timeline?
    var rig: Camera?
    var calibration = [Float](repeating: 0, count: 23)
    var rotation = identity
    var sampling = identity
    // Zero selects a stitched panorama, -1 an INSP lens pair, positive values a video color matrix.
    var matrix: Float = 0
    var textures: [MTLTexture] = []
    // Retain the surfaces and their Metal wrappers while paused or navigating.
    var source: LensTextures?

    init() throws {
        guard let device = MTLCreateSystemDefaultDevice(), let commands = device.makeCommandQueue()
            else { throw CocoaError(.featureUnsupported) }
        gpu = device
        queue = commands
        var cache: CVMetalTextureCache?
        guard CVMetalTextureCacheCreate(nil, nil, device, nil, &cache) == kCVReturnSuccess,
              let cache else { throw CocoaError(.featureUnsupported) }
        self.cache = cache
        let library = try device.makeLibrary(source: Viewport.shader + "\n" + projectionShader, options: nil)
        guard let display = library.makeFunction(name: "project"), let export = library.makeFunction(name: "capture"),
              let match = library.makeFunction(name: "estimateFlow"),
              let displacements = device.makeBuffer(length: Self.nodes * MemoryLayout<SIMD2<Float>>.stride,
                                                    options: .storageModePrivate)
            else { throw CocoaError(.featureUnsupported) }
        flow = displacements
        flowKernel = match
        captureKernel = export
        project = try device.makeComputePipelineState(function: display)
    }

    func close() {
        flowReady = false
        textures = []
        source = nil
        timeline = nil
        video = nil
        rig = nil
        rotation = identity
        sampling = identity
        matrix = 0
        pool = nil
        CVMetalTextureCacheFlush(cache, 0)
    }

    deinit { close() }

    func upload(_ pixels: UnsafePointer<UInt8>, _ w: Int, _ h: Int) -> Bool {
        guard w > 0, h > 0, w == 2 * h, w <= 16384 else { return false }
        close()
        // Convert directly into the unified-memory texture backing, once per panorama.
        let alignment = gpu.minimumLinearTextureAlignment(for: .rgba8Unorm)
        let stride = (w * 4 + alignment - 1) / alignment * alignment
        let spec = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba8Unorm, width: w,
                                                           height: h, mipmapped: false)
        spec.storageMode = .shared
        spec.usage = .shaderRead
        guard let backing = gpu.makeBuffer(length: stride * h, options: .storageModeShared),
              let photo = backing.makeTexture(descriptor: spec, offset: 0, bytesPerRow: stride) else { return false }
        var input = vImage_Buffer(data: UnsafeMutableRawPointer(mutating: pixels), height: UInt(h),
                                  width: UInt(w), rowBytes: w * 3)
        var output = vImage_Buffer(data: backing.contents(), height: UInt(h), width: UInt(w), rowBytes: stride)
        guard vImageConvert_RGB888toRGBA8888(&input, nil, 255, &output, false, 0) == kvImageNoError else { return false }
        textures = Array(repeating: photo, count: 4)
        return true
    }

    func photo(_ path: UnsafePointer<CChar>) throws {
        let url = URL(fileURLWithPath: String(cString: path))
        guard url.pathExtension.lowercased() == "insp" else { throw CocoaError(.fileReadCorruptFile) }
        let loading = Pending.start { try Camera(url) }
        let photo = try LensPhoto(url: url, device: gpu)
        let camera = try loading.wait()
        // Only replace a usable embedded poster after both calibration and image decoding succeeded.
        close()
        calibration = camera.calibration
        camera.rotation(0, into: &rotation)
        textures = Array(repeating: photo.texture, count: 4)
        matrix = -1
    }

    func open(_ path: UnsafePointer<CChar>) throws -> Double {
        close()
        let url = URL(fileURLWithPath: String(cString: path))
        let loading = Pending.start { try await Video(url: url) }
        // Read calibration while AVFoundation probes the tracks. Split X3 files
        // require both lenses and always use metadata from the primary file.
        let single = Result { try Camera(url) }
        let clip = try loading.wait()
        let camera = try clip.split ? Camera(clip.primaryURL, split: true) : single.get()
        calibration = camera.calibration
        rig = camera
        video = clip
        return clip.duration
    }

    func preview(_ seconds: Double, speed: Double) throws -> (Double, Double) {
        guard let video, let rig else { throw CocoaError(.fileReadUnknown) }
        let cache = timeline ?? Timeline(video)
        timeline = cache
        let (pair, limit) = try Pending.start {
            let frame = try await cache.frame(at: seconds, speed: speed)
            return (frame, await cache.speedLimit)
        }.wait()
        try install(pair, rig: rig)
        return (pair.time, limit)
    }

    func next(_ seconds: Double) throws -> Double? {
        if seconds >= 0, let timeline { Task { await timeline.expireWhenIdle() } }
        guard let video, let rig, seconds.isFinite else { throw CocoaError(.fileReadUnknown) }
        let seek = seconds < 0 ? nil : seconds
        guard let pair = try Pending.start({ try await video.nextPair(seek: seek) }).wait() else { return nil }
        try install(pair, rig: rig)
        return pair.time
    }

    private func install(_ pair: LensPair, rig: Camera) throws {
        let mapped = try LensTextures(pair, cache: cache)
        source = mapped
        flowReady = false
        textures = mapped.textures
        matrix = mapped.matrix
        rig.rotation(pair.time, into: &rotation)
    }

    private func surface(_ w: Int, _ h: Int) throws -> CVPixelBuffer {
        guard w % 2 == 0, h % 2 == 0 else { throw CocoaError(.featureUnsupported) }
        if pool == nil || size != (w, h) {
            let attrs: [String: Any] = [
                kCVPixelBufferPixelFormatTypeKey as String: nv12,
                kCVPixelBufferWidthKey as String: w, kCVPixelBufferHeightKey as String: h,
                kCVPixelBufferMetalCompatibilityKey as String: true,
                kCVPixelBufferIOSurfacePropertiesKey as String: [String: Int]()
            ]
            guard CVPixelBufferPoolCreate(nil, nil, attrs as CFDictionary, &pool) == kCVReturnSuccess
                else { throw CocoaError(.featureUnsupported) }
            size = (w, h)
        }
        var pixel: CVPixelBuffer?
        guard let pool, CVPixelBufferPoolCreatePixelBuffer(nil, pool, &pixel) == kCVReturnSuccess,
              let pixel else { throw CocoaError(.fileReadUnknown) }
        return pixel
    }

    func render(_ w: Int, _ h: Int, _ yaw: Float, _ pitch: Float, _ roll: Float, _ fov: Float,
                orientation: UInt8, stitch: UInt8, position: Float, scales: SIMD2<Float>,
                crop: SIMD3<Float>, rgb: UnsafeMutablePointer<UInt8>? = nil) throws -> CVPixelBuffer? {
        guard !textures.isEmpty, (1...16384).contains(w), (1...16384).contains(h),
              yaw.isFinite, pitch.isFinite, roll.isFinite, fov.isFinite, fov >= 0, fov <= 2 * .pi + 0.00001,
              let commands = queue.makeCommandBuffer()
        else { throw CocoaError(.featureUnsupported) }

        var axes = Viewport.basis(yaw: yaw, pitch: pitch, fov: .pi / 2, aspect: 1, rotation: sampling)
            + [fov, matrix, Float(w), Float(h), position, Float(orientation), crop.x, crop.y, crop.z,
               scales.x, scales.y, Float(stitch)]
        axes.append(contentsOf: adjustments)
        // Roll the orthonormal basis before applying any projection. This
        // preserves the optical center even for the polar lenses.
        if roll != 0 && fov > 0 {
            let s = sin(roll), c = cos(roll)
            for i in 0..<3 {
                let right = axes[i], up = axes[i + 3]
                axes[i] = c * right + s * up
                axes[i + 3] = c * up - s * right
            }
        }
        func startPass() throws -> MTLComputeCommandEncoder {
            guard let encoder = commands.makeComputeCommandEncoder() else { throw CocoaError(.featureUnsupported) }
            axes.withUnsafeBytes { encoder.setBytes($0.baseAddress!, length: $0.count, index: 0) }
            calibration.withUnsafeBytes { encoder.setBytes($0.baseAddress!, length: $0.count, index: 1) }
            encoder.setBuffer(flow, offset: 0, index: 3)
            // Raw shows file order. For stitching, bind the forward lens first (two planes per lens).
            let swap = matrix > 0 && orientation != 0 && calibration[22] == 1 ? 2 : 0
            for (i, texture) in textures.enumerated() { encoder.setTexture(texture, index: i ^ swap) }
            return encoder
        }
        let needsFlow = stitch == 1 && orientation != 0 && matrix != 0 && !flowReady
        if needsFlow {
            guard let estimateFlow else { throw CocoaError(.featureUnsupported) }
            let matcher = try startPass()
            matcher.setComputePipelineState(estimateFlow)
            matcher.dispatchThreadgroups(MTLSize(width: Self.nodes, height: 1, depth: 1),
                                         threadsPerThreadgroup: MTLSize(width: 25, height: 1, depth: 1))
            matcher.endEncoding()
        }
        let pipeline: MTLComputePipelineState
        if rgb != nil {
            guard let capture else { throw CocoaError(.featureUnsupported) }
            pipeline = capture
        } else {
            pipeline = project
        }
        let encoder = try startPass()
        encoder.setComputePipelineState(pipeline)
        var output: CVPixelBuffer?
        var targets: [CVMetalTexture] = []
        var buffer: MTLBuffer?
        let grid: MTLSize
        if rgb != nil {
            guard let bytes = gpu.makeBuffer(length: w * h * 3, options: .storageModeShared)
                else { throw CocoaError(.featureUnsupported) }
            buffer = bytes
            encoder.setBuffer(bytes, offset: 0, index: 2)
            grid = MTLSize(width: w, height: h, depth: 1)
        } else {
            let pixel = try surface(w, h)
            output = pixel
            targets = try LensTextures.map(pixel, cache, .shaderWrite)
            for (i, plane) in targets.enumerated() {
                encoder.setTexture(CVMetalTextureGetTexture(plane), index: i + 4)
            }
            grid = MTLSize(width: w / 2, height: h / 2, depth: 1)
        }
        encoder.dispatchThreads(grid, threadsPerThreadgroup: MTLSize(width: 16, height: 8, depth: 1))
        encoder.endEncoding()
        commands.commit()
        withExtendedLifetime(targets) { commands.waitUntilCompleted() }
        if let error = commands.error { throw error }
        if needsFlow { flowReady = true }
        if let rgb, let buffer { memcpy(rgb, buffer.contents(), w * h * 3) }
        return output
    }
}

private func renderer(_ handle: UnsafeMutableRawPointer) -> Renderer {
    Unmanaged<Renderer>.fromOpaque(handle).takeUnretainedValue()
}

@_cdecl("iv_create")
public func create() -> UnsafeMutableRawPointer? {
    autoreleasepool {
        do { return Unmanaged.passRetained(try Renderer()).toOpaque() }
        catch { NSLog("Insta360 Metal initialization failed: %@", String(describing: error)); return nil }
    }
}

@_cdecl("iv_close")
public func closeRenderer(_ handle: UnsafeMutableRawPointer) {
    autoreleasepool { renderer(handle).close() }
}

@_cdecl("iv_destroy")
public func destroy(_ handle: UnsafeMutableRawPointer) {
    autoreleasepool { Unmanaged<Renderer>.fromOpaque(handle).release() }
}

@_cdecl("iv_upload")
public func uploadRGB(_ handle: UnsafeMutableRawPointer, _ pixels: UnsafePointer<UInt8>,
                      _ w: UInt32, _ h: UInt32) -> Int32 {
    autoreleasepool { renderer(handle).upload(pixels, Int(w), Int(h)) ? 1 : -1 }
}

@_cdecl("iv_photo")
public func openPhoto(_ handle: UnsafeMutableRawPointer, _ path: UnsafePointer<CChar>) -> Int32 {
    autoreleasepool {
        do {
            try renderer(handle).photo(path)
            return 1
        } catch { return -1 }
    }
}

@_cdecl("iv_open")
public func openClip(_ handle: UnsafeMutableRawPointer, _ path: UnsafePointer<CChar>) -> Double {
    autoreleasepool { (try? renderer(handle).open(path)) ?? -1 }
}

@_cdecl("iv_prepare_jog")
public func prepareJog(_ handle: UnsafeMutableRawPointer, _ time: Double) {
    let renderer = renderer(handle)
    guard let video = renderer.video else { return }
    let timeline = renderer.timeline ?? Timeline(video)
    renderer.timeline = timeline
    Task { await timeline.prepare(at: time) }
}

@_cdecl("iv_frame_rate")
public func frameRate(_ handle: UnsafeMutableRawPointer) -> Double { renderer(handle).video?.frameRate ?? 30 }

@_cdecl("iv_preview")
public func preview(_ handle: UnsafeMutableRawPointer, _ seek: Double, _ speed: Double,
                    _ time: UnsafeMutablePointer<Double>, _ limit: UnsafeMutablePointer<Double>) -> Int32 {
    autoreleasepool {
        guard let (pts, rate) = try? renderer(handle).preview(seek, speed: speed) else { return -1 }
        time.pointee = pts
        limit.pointee = rate
        return 1
    }
}

@_cdecl("iv_next")
public func advance(_ handle: UnsafeMutableRawPointer, _ seek: Double, _ time: UnsafeMutablePointer<Double>) -> Int32 {
    autoreleasepool {
        do {
            guard let pts = try renderer(handle).next(seek) else { return 0 }
            time.pointee = pts
            return 1
        } catch { return -1 }
    }
}

@_cdecl("iv_lens_side")
public func lensSide(_ handle: UnsafeMutableRawPointer) -> UInt32 {
    // First texture is the entire side-by-side JPEG or one video luma plane.
    UInt32(renderer(handle).textures.first?.height ?? 0)
}

// Keep the sensor pose intact so adjusting trim never accumulates rotation.
@_cdecl("iv_rotation")
public func copyRotation(_ handle: UnsafeMutableRawPointer, _ out: UnsafeMutablePointer<Float>) {
    renderer(handle).rotation.withUnsafeBufferPointer { rows in
        out.update(from: rows.baseAddress!, count: 9)
    }
}

@_cdecl("iv_sampling")
public func setSampling(_ handle: UnsafeMutableRawPointer, _ rows: UnsafePointer<Float>) {
    renderer(handle).sampling.withUnsafeMutableBufferPointer { $0.baseAddress!.update(from: rows, count: 9) }
}

@_cdecl("iv_adjustments")
public func setAdjustments(_ handle: UnsafeMutableRawPointer, _ values: UnsafePointer<Float>) {
    renderer(handle).adjustments.withUnsafeMutableBufferPointer { $0.baseAddress!.update(from: values, count: 8) }
}

@_cdecl("iv_render")
public func renderSurface(_ handle: UnsafeMutableRawPointer, _ w: UInt32, _ h: UInt32,
                          _ yaw: Float, _ pitch: Float, _ roll: Float, _ fov: Float, _ orientation: UInt8, _ stitch: UInt8, _ position: Float,
                          _ scale0: Float, _ scale1: Float, _ left: Float, _ top: Float,
                          _ span: Float) -> UnsafeMutableRawPointer? {
    autoreleasepool {
        guard let image = try? renderer(handle).render(
            Int(w), Int(h), yaw, pitch, roll, fov, orientation: orientation, stitch: stitch, position: position,
            scales: SIMD2(scale0, scale1), crop: SIMD3(left, top, span)) else { return nil }
        return Unmanaged.passRetained(image).toOpaque()
    }
}

@_cdecl("iv_snapshot")
public func snapshot(_ handle: UnsafeMutableRawPointer, _ rgb: UnsafeMutablePointer<UInt8>, _ w: UInt32, _ h: UInt32,
                     _ yaw: Float, _ pitch: Float, _ roll: Float, _ fov: Float, _ orientation: UInt8, _ stitch: UInt8, _ position: Float,
                     _ scale0: Float, _ scale1: Float, _ left: Float, _ top: Float, _ span: Float) -> Int32 {
    autoreleasepool {
        do {
            _ = try renderer(handle).render(
                Int(w), Int(h), yaw, pitch, roll, fov, orientation: orientation, stitch: stitch, position: position,
                scales: SIMD2(scale0, scale1), crop: SIMD3(left, top, span), rgb: rgb)
            return 1
        } catch { return -1 }
    }
}
