// Peek for Dia helper: tells the extension which display the mouse pointer is
// on, so a popup for a link from another app opens on that display.
// It speaks Chrome native messaging on stdin/stdout (a 4-byte native-endian
// length, then JSON) and never receives URLs.
import AppKit

func readMessage() -> [String: Any]? {
  let header = FileHandle.standardInput.readData(ofLength: 4)
  guard header.count == 4 else { return nil }
  let length = header.withUnsafeBytes { $0.loadUnaligned(as: UInt32.self) }
  guard length > 0, length < 1 << 20 else { return nil }
  let body = FileHandle.standardInput.readData(ofLength: Int(length))
  return (try? JSONSerialization.jsonObject(with: body)) as? [String: Any]
}

func send(_ object: [String: Any]) {
  guard let body = try? JSONSerialization.data(withJSONObject: object) else { return }
  var length = UInt32(body.count)
  FileHandle.standardOutput.write(Data(bytes: &length, count: 4) + body)
}

// Chromium places windows in points from the top-left corner of the primary
// display, y down. AppKit measures from its bottom-left corner, y up.
func chromiumRect(_ r: NSRect, primaryHeight: CGFloat) -> [String: Int] {
  ["left": Int(r.minX.rounded()), "top": Int((primaryHeight - r.maxY).rounded()),
   "width": Int(r.width.rounded()), "height": Int(r.height.rounded())]
}

func pointerDisplay() -> [String: Any] {
  let screens = NSScreen.screens
  guard let primary = screens.first else { return ["ok": false, "error": "no-display"] }
  let pointer = NSEvent.mouseLocation
  guard let screen = screens.first(where: { NSMouseInRect(pointer, $0.frame, false) }) else {
    return ["ok": false, "error": "pointer-off-screen"]
  }
  let h = primary.frame.height
  // workArea leaves out the menu bar and the Dock.
  return ["ok": true, "displays": screens.count,
          "display": chromiumRect(screen.frame, primaryHeight: h),
          "workArea": chromiumRect(screen.visibleFrame, primaryHeight: h)]
}

while let message = readMessage() {
  switch message["type"] as? String {
  case "pointer-display": send(pointerDisplay())
  case "ping": send(["ok": true, "version": 1])
  default: send(["ok": false, "error": "unknown-request"])
  }
}
