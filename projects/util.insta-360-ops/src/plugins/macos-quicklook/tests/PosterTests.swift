import CoreGraphics
import Foundation

@main
struct PosterTests {
    static func main() throws {
        try synthetic()
        print("Poster decoder tests passed.")
        for path in CommandLine.arguments.dropFirst() {
            try autoreleasepool {
                let url = URL(fileURLWithPath: path)
                // A split rear lens can contain only a video track. The
                // video test still decodes both files when this image is absent.
                let image: CGImage
                do { image = try Poster(url: url).image() }
                catch where url.pathExtension.lowercased() == "insv"
                    && url.deletingPathExtension().lastPathComponent.split(separator: "_").dropLast().last == "10" {
                    print("No usable INSV poster")
                    return
                }
                print("\(url.pathExtension) \(image.width)×\(image.height)")
            }
        }
    }

    static func synthetic() throws {
        let path = URL(fileURLWithPath: "build/quicklook/\(UUID().uuidString).bin")
        defer { try? FileManager.default.removeItem(at: path) }
        // Two rows of four pixels, with a neutral pair on the left and a red pair on the right.
        var data = Data([UInt8](repeating: 0, count: 40))
        data[0] = 1
        data[4] = 52
        data[8] = 1
        data[16] = 4
        data[20] = 2
        data.append(contentsOf: [0, 255, 76, 76, 20, 30, 76, 76, 128, 128, 85, 255])
        data.append(contentsOf: [0, 2, 52, 0, 0, 0, 16, 17, 1, 1, 2, 0, 0, 0])
        data.append(Data(count: 32))
        data.append(contentsOf: [138, 0, 0, 0, 3, 0, 0, 0])
        data.append(contentsOf: "8db42d694ccc418790edff439fe026bf".utf8)

        try data.write(to: path)
        let poster = try Poster(url: path)
        let image = try poster.image()
        let small = try poster.image(maxWidth: 2)
        let sampled = small.dataProvider!.data! as Data
        precondition(small.width == 2 && small.height == 1 && sampled[0] == 0 && sampled[4] > 250)
        precondition(image.width == 4 && image.height == 2)
        let rgb = image.dataProvider!.data! as Data
        precondition(rgb.prefix(8) == Data([0, 0, 0, 255, 255, 255, 255, 255]))
        precondition(rgb[8] > 250 && rgb[9] < 3 && rgb[10] < 3)
        precondition(rgb[16] == 20 && rgb[20] == 30)

        for offset in [4, 8, 16, 20, 53, 54, 65, 98, 102, 137] {
            var broken = data
            broken[offset] ^= 255
            try reject(broken, path)
        }
        try reject(data.prefix(71), path)
    }

    static func reject(_ data: Data, _ path: URL) throws {
        try data.write(to: path)
        do {
            _ = try Poster(url: path)
            fatalError("Accepted an invalid poster")
        } catch CocoaError.fileReadCorruptFile {}
    }
}
