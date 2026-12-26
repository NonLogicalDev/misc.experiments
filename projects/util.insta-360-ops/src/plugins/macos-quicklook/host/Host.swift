import AppKit

let app = NSApplication.shared
app.setActivationPolicy(.regular)
app.activate(ignoringOtherApps: true)
let help = NSAlert()
help.messageText = "Insta360 Quick Look"
help.informativeText = """
Select an INSV, INSP or LRV file in Finder and press Space.

Pan with two fingers or drag. Pinch, use a mouse wheel or hold Control while scrolling to zoom. Double-click to reset. Video previews are silent. Finder thumbnails use the camera’s panorama.

If Finder shows a generic icon, check Quick Look extensions in System Settings.
"""
help.runModal()
