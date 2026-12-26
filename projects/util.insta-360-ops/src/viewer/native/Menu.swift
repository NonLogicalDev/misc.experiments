import AppKit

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
