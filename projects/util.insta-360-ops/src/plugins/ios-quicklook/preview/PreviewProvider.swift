import QuickLook
import SwiftUI

final class PreviewProvider: UIViewController, QLPreviewingController {
    private var host: UIHostingController<MediaView>?

    func preparePreviewOfFile(at url: URL) async throws {
        host?.willMove(toParent: nil)
        host?.view.removeFromSuperview()
        host?.removeFromParent()

        let controller = UIHostingController(rootView: MediaView(url: url, preview: true))
        addChild(controller)
        controller.view.frame = view.bounds
        controller.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(controller.view)
        controller.didMove(toParent: self)
        host = controller
    }
}
