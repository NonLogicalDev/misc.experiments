import AVFoundation
import SwiftUI

// Serialize card reads. Tiles release their images as they scroll off screen.
private actor Thumbnails {
    static let shared = Thumbnails()

    func load(_ url: URL) async throws -> CGImage {
        try Task.checkCancellation()
        // Scrolling through an iCloud directory should not fetch every movie in it.
        let status = try url.resourceValues(forKeys: [.ubiquitousItemDownloadingStatusKey])
        if status.ubiquitousItemDownloadingStatus == .notDownloaded { throw CocoaError(.fileReadUnknown) }
        switch url.pathExtension.lowercased() {
        case "mov", "mp4":
            let generator = AVAssetImageGenerator(asset: AVURLAsset(url: url))
            generator.maximumSize = CGSize(width: 600, height: 600)
            generator.appliesPreferredTrackTransform = true
            return try await withTaskCancellationHandler {
                try await generator.image(at: .zero).image
            } onCancel: {
                generator.cancelAllCGImageGeneration()
            }
        case "insv", "insp", "lrv": return try MediaImage.coordinate(url) { try Poster(url: $0).image(maxWidth: 600) }
        default: return try MediaImage.coordinate(url) { try MediaImage.still($0, limit: 600) }
        }
    }
}

struct MediaTile: View {
    let url: URL
    var compact = false
    var showBadge = true
    @State private var image: CGImage?

    var body: some View {
        let ext = url.pathExtension.lowercased()
        let video = ["insv", "lrv", "mov", "mp4"].contains(ext)
        VStack(alignment: .leading, spacing: 6) {
            Rectangle().fill(.quaternary).aspectRatio(1.7, contentMode: .fit)
                .overlay {
                    if let image {
                        Image(decorative: image, scale: 1).resizable().scaledToFill()
                    } else {
                        Image(systemName: video ? "film" : "photo").foregroundStyle(.secondary)
                    }
                }
                .overlay(alignment: .bottomLeading) {
                    if showBadge {
                        Label(ext.uppercased(), systemImage: video ? "play.fill" : "photo")
                            .font(.caption2.bold()).padding(.horizontal, 7).padding(.vertical, 4)
                            .background(.black.opacity(0.65), in: Capsule()).padding(7)
                    }
                }
                .clipShape(RoundedRectangle(cornerRadius: 12))
            if !compact {
                Text(url.deletingPathExtension().lastPathComponent)
                    .font(.caption).lineLimit(1).truncationMode(.middle)
            }
        }
        .task(id: url) {
            let result = try? await Thumbnails.shared.load(url)
            if !Task.isCancelled { image = result }
        }
        .onDisappear { image = nil }
    }
}
