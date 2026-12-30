import AppKit
import SwiftUI

@_cdecl("iv_check_menu_item")
@MainActor public func checkMenuItem(_ title: UnsafePointer<CChar>, _ enabled: Int32) {
    let name = String(cString: title)
    for item in NSApp.mainMenu?.items ?? [] {
        if let command = item.submenu?.item(withTitle: name) {
            command.state = enabled == 0 ? .off : .on
            return
        }
    }
}

// Raw values match the persisted preference and the Rust Stitch enum.
private enum StitchMode: Int, CaseIterable {
    case feather = 0, flow, hardCut, noFill, softEdges

    var title: String {
        switch self {
        case .feather: "Feather"
        case .flow: "Optical Flow"
        case .hardCut: "Hard Cut"
        case .noFill: "No Fill"
        case .softEdges: "No Fill with Feathered Edges"
        }
    }

    var detail: String {
        switch self {
        case .feather: "Blend the two lenses where they overlap."
        case .flow: "Align nearby details before blending the lenses."
        case .hardCut: "Switch between lenses without blending."
        case .noFill: "Leave a black strip along the seam."
        case .softEdges: "Fade the edges of both lenses into a black strip."
        }
    }
}

private enum Preference {
    static let stitch = "DefaultStitchMode"
    static let carry = "CarryPhotoFOV"
}

private struct SettingsView: View {
    @AppStorage(Preference.stitch) private var mode = StitchMode.feather
    @AppStorage(Preference.carry) private var carryFov = false

    var body: some View {
        Form {
            Section {
                Picker("Default stitch mode", selection: $mode) {
                    ForEach(StitchMode.allCases, id: \.self) { mode in
                        Text(mode.title).tag(mode)
                    }
                }
                .pickerStyle(.menu)
            } footer: {
                Text(mode.detail)
            }
            Section {
                Toggle("Carry over field of view between photos", isOn: $carryFov)
            } footer: {
                Text("Start each new photo with the previous photo’s projection and zoom. Photos you revisit keep their own view.")
            }
        }
        .formStyle(.grouped)
        .frame(width: 480, height: 218)
    }
}

@MainActor private final class ViewerSettings: NSObject {
    static let shared = ViewerSettings()

    private lazy var window: NSWindow = {
        let window = NSWindow(contentViewController: NSHostingController(rootView: SettingsView()))
        window.title = "Settings"
        window.styleMask = [.titled, .closable, .miniaturizable]
        window.isReleasedWhenClosed = false
        window.tabbingMode = .disallowed
        window.collectionBehavior = [.fullScreenAuxiliary]
        window.center()
        window.setFrameAutosaveName("ViewerSettings")
        return window
    }()

    func install() {
        guard let bar = NSApp.mainMenu, let app = bar.items.first?.submenu else { return }
        let item = NSMenuItem(title: "Settings…", action: #selector(show), keyEquivalent: ",")
        item.target = self
        app.insertItem(item, at: 0)
        app.insertItem(.separator(), at: 1)

        // Route File > Close through the key window, including the native Settings window.
        if let close = bar.item(withTitle: "File")?.submenu?.item(withTitle: "Close") {
            close.target = nil
            close.action = #selector(NSWindow.performClose(_:))
        }
    }

    @objc private func show() {
        if window.isMiniaturized { window.deminiaturize(nil) }
        window.makeKeyAndOrderFront(nil)
    }
}

@_cdecl("iv_install_settings")
@MainActor public func installSettings() { ViewerSettings.shared.install() }

@_cdecl("iv_default_stitch")
@MainActor public func defaultStitch() -> Int32 {
    let stored = UserDefaults.standard.integer(forKey: Preference.stitch)
    return Int32((StitchMode(rawValue: stored) ?? .feather).rawValue)
}

@_cdecl("iv_carry_fov")
@MainActor public func carryFov() -> Bool { UserDefaults.standard.bool(forKey: Preference.carry) }
