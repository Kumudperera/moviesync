import AppKit
import Foundation

// Render the app's vector mark at every macOS icon size.
let destination = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "desktop/icon.icns"
let folder = FileManager.default.temporaryDirectory.appendingPathComponent("moviesync-\(UUID().uuidString).iconset")
try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
defer { try? FileManager.default.removeItem(at: folder) }
for size in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let pixels = size * scale
        let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels,
            bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
            bytesPerRow: 0, bitsPerPixel: 0)!
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
        let transform = AffineTransform(scaleByX: CGFloat(pixels) / 128, byY: CGFloat(pixels) / 128)
        (transform as NSAffineTransform).concat()
        NSColor(calibratedRed: 0.663, green: 0.604, blue: 1, alpha: 1).setFill()
        NSBezierPath(roundedRect: NSRect(x: 4, y: 4, width: 120, height: 120), xRadius: 30, yRadius: 30).fill()
        NSColor(calibratedRed: 0.086, green: 0.075, blue: 0.133, alpha: 1).setFill()
        let play = NSBezierPath()
        play.move(to: NSPoint(x: 35, y: 34)); play.line(to: NSPoint(x: 35, y: 94)); play.line(to: NSPoint(x: 74, y: 64)); play.close(); play.fill()
        NSColor(calibratedRed: 0.086, green: 0.075, blue: 0.133, alpha: 0.65).setFill()
        let echo = NSBezierPath()
        echo.move(to: NSPoint(x: 73, y: 40)); echo.line(to: NSPoint(x: 73, y: 88)); echo.line(to: NSPoint(x: 100, y: 64)); echo.close(); echo.fill()
        NSGraphicsContext.restoreGraphicsState()
        let suffix = scale == 2 ? "@2x" : ""
        try bitmap.representation(using: .png, properties: [:])!.write(to: folder.appendingPathComponent("icon_\(size)x\(size)\(suffix).png"))
    }
}
let iconutil = Process()
iconutil.executableURL = URL(fileURLWithPath: "/usr/bin/iconutil")
iconutil.arguments = ["-c", "icns", folder.path, "-o", destination]
try iconutil.run(); iconutil.waitUntilExit()
if iconutil.terminationStatus != 0 { exit(iconutil.terminationStatus) }
print("Created \(destination)")
