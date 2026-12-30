import QuickLookThumbnailing

final class ThumbnailProvider: QLThumbnailProvider {
    override func provideThumbnail(
        for request: QLFileThumbnailRequest,
        _ handler: @escaping (QLThumbnailReply?, Error?) -> Void
    ) {
        do {
            let poster = try Poster(url: request.fileURL)
            let width = CGFloat(poster.width)
            let height = CGFloat(poster.height)
            let fit = min(request.maximumSize.width / width, request.maximumSize.height / height)
            let size = CGSize(
                width: max(request.minimumSize.width, width * fit),
                height: max(request.minimumSize.height, height * fit)
            )
            let reply = QLThumbnailReply(contextSize: size) { context in
                guard let image = try? poster.image() else { return false }
                // Quick Look supplies a Retina-scaled bitmap. Fit in its actual pixels, then draw in user space.
                let pixels = CGSize(width: context.width, height: context.height)
                let scale = min(pixels.width / width, pixels.height / height)
                let rect = CGRect(
                    x: (pixels.width - width * scale) / 2,
                    y: (pixels.height - height * scale) / 2,
                    width: width * scale,
                    height: height * scale
                )
                context.interpolationQuality = .high
                context.draw(image, in: context.convertToUserSpace(rect))
                return true
            }
            handler(reply, nil)
        } catch {
            handler(nil, error)
        }
    }
}
