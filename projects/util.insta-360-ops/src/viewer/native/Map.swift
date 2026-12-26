import AppKit
import MapKit

public typealias MapCallback = @convention(c) (UnsafeRawPointer, UnsafePointer<UInt8>?, Int32, Int32) -> Void

/// The GPUI task owns this request. Cancellation and completion both run on the main thread.
@MainActor
private final class ShotMap {
    private let snapshotter: MKMapSnapshotter
    private var completion: ((MKMapSnapshotter.Snapshot?) -> Void)?

    init(_ coordinate: CLLocationCoordinate2D, context: UnsafeRawPointer, send: @escaping MapCallback) {
        let options = MKMapSnapshotter.Options()
        options.size = NSSize(width: 250, height: 132)
        options.appearance = NSAppearance(named: .darkAqua)
        options.region = MKCoordinateRegion(center: coordinate, latitudinalMeters: 1100, longitudinalMeters: 2000)
        snapshotter = MKMapSnapshotter(options: options)
        completion = { snapshot in
            guard let snapshot, let image = snapshot.image.cgImage(forProposedRect: nil, context: nil, hints: nil)
            else { return send(context, nil, 0, 0) }
            let w = image.width, h = image.height
            let format = CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue
            guard let canvas = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8,
                                         bytesPerRow: w * 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: format),
                  let data = canvas.data else { return send(context, nil, 0, 0) }
            let size = snapshot.image.size
            canvas.scaleBy(x: CGFloat(w) / size.width, y: CGFloat(h) / size.height)
            canvas.draw(image, in: CGRect(origin: .zero, size: size))
            // MapKit can adjust the region near the poles. Use its projected point.
            let point = snapshot.point(for: coordinate)
            canvas.setShadow(offset: CGSize(width: 0, height: -1), blur: 3, color: NSColor.black.cgColor)
            canvas.setFillColor(NSColor.white.cgColor)
            canvas.fillEllipse(in: CGRect(x: point.x - 7, y: point.y - 7, width: 14, height: 14))
            canvas.setShadow(offset: .zero, blur: 0, color: nil)
            canvas.setFillColor(NSColor.systemRed.cgColor)
            canvas.fillEllipse(in: CGRect(x: point.x - 5, y: point.y - 5, width: 10, height: 10))
            send(context, data.assumingMemoryBound(to: UInt8.self), Int32(w), Int32(h))
        }
        snapshotter.start { [weak self] snapshot, _ in self?.finish(snapshot) }
        DispatchQueue.main.asyncAfter(deadline: .now() + 10) { [weak self] in self?.finish(nil) }
    }

    private func finish(_ snapshot: MKMapSnapshotter.Snapshot?) {
        let callback = completion
        completion = nil
        callback?(snapshot)
    }

    func cancel() {
        completion = nil
        snapshotter.cancel()
    }
}

@MainActor
@_cdecl("iv_map_start")
public func startMap(_ latitude: Double, _ longitude: Double, _ context: UnsafeRawPointer,
                     _ send: @escaping MapCallback) -> UnsafeMutableRawPointer {
    let point = CLLocationCoordinate2D(latitude: latitude, longitude: longitude)
    return Unmanaged.passRetained(ShotMap(point, context: context, send: send)).toOpaque()
}

@MainActor
@_cdecl("iv_map_stop")
public func stopMap(_ handle: UnsafeMutableRawPointer) {
    Unmanaged<ShotMap>.fromOpaque(handle).takeRetainedValue().cancel()
}
