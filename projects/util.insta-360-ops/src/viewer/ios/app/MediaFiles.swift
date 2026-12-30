import Foundation
import UniformTypeIdentifiers

/// Keep the original grants (including a split recording's companion) until the reader closes.
final class Selection: @unchecked Sendable {
    let urls: [URL]
    private let grants: [URL]

    init(_ urls: [URL]) {
        self.urls = urls
        grants = urls.filter { $0.startAccessingSecurityScopedResource() }
    }

    deinit { grants.forEach { $0.stopAccessingSecurityScopedResource() } }
}

enum MediaFiles {
    static let formats = ["insp", "insv", "lrv", "jpg", "jpeg", "png", "heic", "mp4", "mov"]
    static let types = ["insp", "insv", "lrv"].map { UTType(importedAs: "com.insta360.\($0)") }
        + [UTType.jpeg, .png, .heic, .mpeg4Movie, .quickTimeMovie]

    // Only descend through the well-known card layout. Don't crawl an entire Files provider.
    static func scan(_ selection: Selection) throws -> [URL] {
        var files = Set<URL>()
        func collect(_ url: URL, depth: Int) throws {
            try Task.checkCancellation()
            let values = try url.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
            guard values.isSymbolicLink != true else { return }
            guard values.isDirectory == true else {
                if formats.contains(url.pathExtension.lowercased()) { files.insert(url) }
                return
            }
            let children = try FileManager.default.contentsOfDirectory(at: url,
                includingPropertiesForKeys: [.isDirectoryKey, .isSymbolicLinkKey], options: [.skipsHiddenFiles])
            for child in children {
                let name = child.lastPathComponent.lowercased()
                guard !name.hasPrefix(".") else { continue }
                if formats.contains(child.pathExtension.lowercased()) ||
                    (depth < 2 && (name == "dcim" || name.hasPrefix("camera") || name.hasSuffix("insta"))) {
                    try collect(child, depth: depth + 1)
                }
            }
        }
        for url in selection.urls {
            if url.hasDirectoryPath {
                try MediaImage.coordinate(url) { try collect($0, depth: 0) }
            } else {
                try collect(url, depth: 0)
            }
        }
        let paths = Set(files.map(\.path))
        return files.filter { url in
            guard url.pathExtension.lowercased() == "insv" else { return true }
            var path = url.path.utf8CString
            let role = path.withUnsafeMutableBufferPointer { x5_peer($0.baseAddress!) }
            return role != 2 || !paths.contains(path.withUnsafeBufferPointer { String(cString: $0.baseAddress!) })
        }.sorted { $0.path.localizedStandardCompare($1.path) == .orderedAscending }
    }
}
