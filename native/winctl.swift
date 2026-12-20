// winctl — tiny helper for WindowSweep.
// Lists, closes, raises, minimizes and moves other apps' windows through the
// macOS Accessibility API. Speaks JSON on stdout.
//
//   winctl trust [prompt]
//   winctl list
//   winctl icons /path/App.app ...
//   winctl close    pid:wid ...
//   winctl raise    pid:wid ...
//   winctl minimize pid:wid ...
//   winctl frame    pid:wid:x:y:w:h ...

import AppKit
import ApplicationServices

@_silgen_name("_AXUIElementGetWindow") @discardableResult
func _AXUIElementGetWindow(_ el: AXUIElement, _ wid: inout CGWindowID) -> AXError

@_silgen_name("_AXUIElementCreateWithRemoteToken")
func _AXUIElementCreateWithRemoteToken(_ data: CFData) -> Unmanaged<AXUIElement>?

// MARK: - AX helpers

func attr<T>(_ el: AXUIElement, _ name: String) -> T? {
    var v: CFTypeRef?
    guard AXUIElementCopyAttributeValue(el, name as CFString, &v) == .success, let v else { return nil }
    return v as? T
}

func axElement(_ el: AXUIElement, _ name: String) -> AXUIElement? {
    var v: CFTypeRef?
    guard AXUIElementCopyAttributeValue(el, name as CFString, &v) == .success, let v,
          CFGetTypeID(v) == AXUIElementGetTypeID() else { return nil }
    return (v as! AXUIElement)
}

func axPoint(_ el: AXUIElement, _ name: String) -> CGPoint? {
    var v: CFTypeRef?
    guard AXUIElementCopyAttributeValue(el, name as CFString, &v) == .success, let v,
          CFGetTypeID(v) == AXValueGetTypeID() else { return nil }
    var p = CGPoint.zero
    return AXValueGetValue(v as! AXValue, .cgPoint, &p) ? p : nil
}

func axSize(_ el: AXUIElement, _ name: String) -> CGSize? {
    var v: CFTypeRef?
    guard AXUIElementCopyAttributeValue(el, name as CFString, &v) == .success, let v,
          CFGetTypeID(v) == AXValueGetTypeID() else { return nil }
    var s = CGSize.zero
    return AXValueGetValue(v as! AXValue, .cgSize, &s) ? s : nil
}

func windowID(_ el: AXUIElement) -> CGWindowID {
    var wid: CGWindowID = 0
    _AXUIElementGetWindow(el, &wid)
    return wid
}

func isRealWindow(_ el: AXUIElement) -> Bool {
    guard let role: String = attr(el, kAXRoleAttribute), role == (kAXWindowRole as String) else { return false }
    let sub: String = attr(el, kAXSubroleAttribute) ?? ""
    return sub == (kAXStandardWindowSubrole as String) || sub == (kAXDialogSubrole as String)
}

/// Windows the normal way: only the current Space (plus minimized ones).
func plainWindows(_ app: AXUIElement) -> [AXUIElement] {
    let wins: [AXUIElement] = attr(app, kAXWindowsAttribute) ?? []
    return wins.filter(isRealWindow)
}

/// Windows on other Spaces are not in kAXWindows. Walk element ids directly
/// (same trick the open-source AltTab app uses), inside a time budget.
func deepWindows(pid: pid_t, budget: TimeInterval) -> [AXUIElement] {
    var token = Data(count: 20)
    token.replaceSubrange(0..<4, with: withUnsafeBytes(of: pid) { Data($0) })
    token.replaceSubrange(4..<8, with: withUnsafeBytes(of: Int32(0)) { Data($0) })
    token.replaceSubrange(8..<12, with: withUnsafeBytes(of: Int32(0x636f_636f)) { Data($0) })
    var out: [AXUIElement] = []
    let start = Date()
    for axId: UInt64 in 0..<1000 {
        token.replaceSubrange(12..<20, with: withUnsafeBytes(of: axId) { Data($0) })
        if let el = _AXUIElementCreateWithRemoteToken(token as CFData)?.takeRetainedValue() {
            AXUIElementSetMessagingTimeout(el, 0.25)
            if isRealWindow(el) { out.append(el) }
        }
        if Date().timeIntervalSince(start) > budget { break }
    }
    return out
}

/// All windows of an app, de-duplicated by window id.
func allWindows(pid: pid_t, expectMore: Bool) -> [(CGWindowID, AXUIElement)] {
    let app = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(app, 1.0)
    var seen = Set<CGWindowID>()
    var out: [(CGWindowID, AXUIElement)] = []
    for el in plainWindows(app) {
        let wid = windowID(el)
        if wid != 0, seen.insert(wid).inserted { out.append((wid, el)) }
    }
    if expectMore {
        for el in deepWindows(pid: pid, budget: 0.15) {
            let wid = windowID(el)
            if wid != 0, seen.insert(wid).inserted { out.append((wid, el)) }
        }
    }
    return out
}

// MARK: - CG snapshot (which window ids exist, and which are on screen now)

struct CGInfo { var onScreen: Bool; var pid: pid_t }

func cgSnapshot() -> [CGWindowID: CGInfo] {
    var map: [CGWindowID: CGInfo] = [:]
    guard let list = CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID)
            as? [[String: Any]] else { return map }
    for w in list {
        guard let layer = w[kCGWindowLayer as String] as? Int, layer == 0,
              let wid = w[kCGWindowNumber as String] as? Int,
              let pid = w[kCGWindowOwnerPID as String] as? Int else { continue }
        let on = (w[kCGWindowIsOnscreen as String] as? Bool) ?? false
        map[CGWindowID(wid)] = CGInfo(onScreen: on, pid: pid_t(pid))
    }
    return map
}

// MARK: - Output

func emit(_ obj: Any) {
    let data = try! JSONSerialization.data(withJSONObject: obj, options: [])
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write("\n".data(using: .utf8)!)
}

// MARK: - Commands

func cmdList() {
    let trusted = AXIsProcessTrusted()
    guard trusted else { emit(["trusted": false, "apps": []]); return }

    let cg = cgSnapshot()
    var cgCount: [pid_t: Int] = [:]
    for (_, info) in cg { cgCount[info.pid, default: 0] += 1 }

    let me = ProcessInfo.processInfo.processIdentifier
    let apps = NSWorkspace.shared.runningApplications.filter {
        $0.activationPolicy == .regular && $0.processIdentifier != me && !$0.isTerminated
    }
    let front = NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0

    var results = [[String: Any]?](repeating: nil, count: apps.count)
    let lock = NSLock()
    DispatchQueue.concurrentPerform(iterations: apps.count) { i in
        let app = apps[i]
        let pid = app.processIdentifier
        let axApp = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(axApp, 1.0)
        let plainCount = plainWindows(axApp).count
        let wins = allWindows(pid: pid, expectMore: (cgCount[pid] ?? 0) > plainCount)
        var rows: [[String: Any]] = []
        for (wid, el) in wins {
            let title: String = attr(el, kAXTitleAttribute) ?? ""
            let minimized: Bool = attr(el, kAXMinimizedAttribute) ?? false
            let pos = axPoint(el, kAXPositionAttribute) ?? .zero
            let size = axSize(el, kAXSizeAttribute) ?? .zero
            if size.width < 60 || size.height < 40 { continue }
            var row: [String: Any] = [
                "id": "\(pid):\(wid)",
                "pid": Int(pid), "wid": Int(wid),
                "title": title,
                "minimized": minimized,
                "onScreen": cg[wid]?.onScreen ?? false,
                "x": Int(pos.x), "y": Int(pos.y), "w": Int(size.width), "h": Int(size.height),
            ]
            if let doc: String = attr(el, kAXDocumentAttribute), let url = URL(string: doc), url.isFileURL {
                row["path"] = url.path
            }
            rows.append(row)
        }
        guard !rows.isEmpty else { return }
        let entry: [String: Any] = [
            "pid": Int(pid),
            "name": app.localizedName ?? "App",
            "bundlePath": app.bundleURL?.path ?? "",
            "bundleId": app.bundleIdentifier ?? "",
            "hidden": app.isHidden,
            "frontmost": pid == front,
            "windows": rows,
        ]
        lock.lock(); results[i] = entry; lock.unlock()
    }
    emit(["trusted": true, "apps": results.compactMap { $0 }])
}

struct Target { var pid: pid_t; var wid: CGWindowID; var rest: [Double] }

func parseTargets(_ args: [String]) -> [Target] {
    args.compactMap { a in
        let p = a.split(separator: ":").map(String.init)
        guard p.count >= 2, let pid = Int32(p[0]), let wid = UInt32(p[1]) else { return nil }
        return Target(pid: pid, wid: wid, rest: p.dropFirst(2).compactMap(Double.init))
    }
}

/// Resolve targets to AX elements, one app lookup per pid.
func resolve(_ targets: [Target]) -> [(Target, AXUIElement)] {
    var out: [(Target, AXUIElement)] = []
    for (pid, group) in Dictionary(grouping: targets, by: { $0.pid }) {
        var wins = Dictionary(allWindows(pid: pid, expectMore: false), uniquingKeysWith: { a, _ in a })
        if group.contains(where: { wins[$0.wid] == nil }) {
            wins = Dictionary(allWindows(pid: pid, expectMore: true), uniquingKeysWith: { a, _ in a })
        }
        for t in group { if let el = wins[t.wid] { out.append((t, el)) } }
    }
    // keep the caller's order
    let order = Dictionary(uniqueKeysWithValues: targets.enumerated().map { ("\($1.pid):\($1.wid)", $0) })
    return out.sorted { (order["\($0.0.pid):\($0.0.wid)"] ?? 0) < (order["\($1.0.pid):\($1.0.wid)"] ?? 0) }
}

func cmdClose(_ targets: [Target]) {
    var done = 0
    for (_, el) in resolve(targets) {
        // Press the window's own close button, so the app can still ask to save.
        if let btn = axElement(el, kAXCloseButtonAttribute),
           AXUIElementPerformAction(btn, kAXPressAction as CFString) == .success {
            done += 1
        }
    }
    emit(["ok": true, "done": done, "asked": targets.count])
}

func cmdMinimize(_ targets: [Target]) {
    var done = 0
    for (_, el) in resolve(targets) {
        if AXUIElementSetAttributeValue(el, kAXMinimizedAttribute as CFString, kCFBooleanTrue) == .success { done += 1 }
    }
    emit(["ok": true, "done": done, "asked": targets.count])
}

func raise(_ el: AXUIElement) {
    if let m: Bool = attr(el, kAXMinimizedAttribute), m {
        AXUIElementSetAttributeValue(el, kAXMinimizedAttribute as CFString, kCFBooleanFalse)
    }
    AXUIElementPerformAction(el, kAXRaiseAction as CFString)
}

func cmdRaise(_ targets: [Target]) {
    let resolved = resolve(targets)
    // Raise back to front, so the first one asked for ends on top.
    for (_, el) in resolved.reversed() { raise(el) }
    var pids: [pid_t] = []
    for (t, _) in resolved.reversed() where !pids.contains(t.pid) { pids.append(t.pid) }
    for pid in pids {
        if let app = NSRunningApplication(processIdentifier: pid) {
            if app.isHidden { app.unhide() }
            app.activate(options: [])
        }
    }
    if let (_, first) = resolved.first {
        AXUIElementSetAttributeValue(first, kAXMainAttribute as CFString, kCFBooleanTrue)
        AXUIElementPerformAction(first, kAXRaiseAction as CFString)
    }
    emit(["ok": true, "done": resolved.count, "asked": targets.count])
}

func cmdFrame(_ targets: [Target]) {
    var done = 0
    let resolved = resolve(targets)
    for (t, el) in resolved where t.rest.count >= 4 {
        if let m: Bool = attr(el, kAXMinimizedAttribute), m {
            AXUIElementSetAttributeValue(el, kAXMinimizedAttribute as CFString, kCFBooleanFalse)
        }
        var p = CGPoint(x: t.rest[0], y: t.rest[1])
        var s = CGSize(width: t.rest[2], height: t.rest[3])
        guard let pv = AXValueCreate(.cgPoint, &p), let sv = AXValueCreate(.cgSize, &s) else { continue }
        AXUIElementSetAttributeValue(el, kAXSizeAttribute as CFString, sv)
        AXUIElementSetAttributeValue(el, kAXPositionAttribute as CFString, pv)
        AXUIElementSetAttributeValue(el, kAXSizeAttribute as CFString, sv)
        done += 1
    }
    emit(["ok": true, "done": done, "asked": targets.count])
}

func cmdIcons(_ paths: [String]) {
    var out: [String: String] = [:]
    for path in paths {
        let src = NSWorkspace.shared.icon(forFile: path)
        let px = 64
        guard let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: px, pixelsHigh: px,
                                         bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                                         colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) else { continue }
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
        src.draw(in: NSRect(x: 0, y: 0, width: px, height: px), from: .zero, operation: .copy, fraction: 1)
        NSGraphicsContext.restoreGraphicsState()
        if let png = rep.representation(using: .png, properties: [:]) {
            out[path] = "data:image/png;base64," + png.base64EncodedString()
        }
    }
    emit(out)
}

// MARK: - Main

let args = Array(CommandLine.arguments.dropFirst())
guard let cmd = args.first else {
    emit(["error": "usage: winctl list|trust|close|raise|minimize|frame"]); exit(2)
}
let rest = Array(args.dropFirst())

switch cmd {
case "trust":
    let prompt = rest.first == "prompt"
    let opts = ["AXTrustedCheckOptionPrompt": prompt] as CFDictionary
    emit(["trusted": AXIsProcessTrustedWithOptions(opts)])
case "list":
    cmdList()
case "icons":
    cmdIcons(rest)
case "close", "raise", "minimize", "frame":
    guard AXIsProcessTrusted() else { emit(["ok": false, "trusted": false]); exit(1) }
    let targets = parseTargets(rest)
    switch cmd {
    case "close": cmdClose(targets)
    case "raise": cmdRaise(targets)
    case "minimize": cmdMinimize(targets)
    default: cmdFrame(targets)
    }
default:
    emit(["error": "unknown command \(cmd)"]); exit(2)
}
