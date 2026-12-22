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
import ImageIO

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
/// (same trick the open-source AltTab app uses), inside a time budget, and
/// stop as soon as every window we are looking for has turned up.
func deepWindows(pid: pid_t, missing: Set<CGWindowID>, budget: TimeInterval) -> [(CGWindowID, AXUIElement)] {
    var left = missing
    var token = Data(count: 20)
    token.replaceSubrange(0..<4, with: withUnsafeBytes(of: pid) { Data($0) })
    token.replaceSubrange(4..<8, with: withUnsafeBytes(of: Int32(0)) { Data($0) })
    token.replaceSubrange(8..<12, with: withUnsafeBytes(of: Int32(0x636f_636f)) { Data($0) })
    var out: [(CGWindowID, AXUIElement)] = []
    let start = Date()
    for axId: UInt64 in 0..<1000 {
        if left.isEmpty { break }
        token.replaceSubrange(12..<20, with: withUnsafeBytes(of: axId) { Data($0) })
        if let el = _AXUIElementCreateWithRemoteToken(token as CFData)?.takeRetainedValue() {
            AXUIElementSetMessagingTimeout(el, 0.25)
            if isRealWindow(el) {
                let wid = windowID(el)
                if wid != 0 { out.append((wid, el)); left.remove(wid) }
            }
        }
        if Date().timeIntervalSince(start) > budget { break }
    }
    return out
}

/// All windows of an app, de-duplicated by window id. `expected` are the window
/// ids the system says this app has; only the ones not found normally are searched for.
func allWindows(pid: pid_t, expected: Set<CGWindowID>) -> [(CGWindowID, AXUIElement)] {
    let app = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(app, 1.0)
    var seen = Set<CGWindowID>()
    var out: [(CGWindowID, AXUIElement)] = []
    for el in plainWindows(app) {
        let wid = windowID(el)
        if wid != 0, seen.insert(wid).inserted { out.append((wid, el)) }
    }
    let missing = expected.subtracting(seen)
    if !missing.isEmpty {
        for (wid, el) in deepWindows(pid: pid, missing: missing, budget: 0.15) where seen.insert(wid).inserted {
            out.append((wid, el))
        }
    }
    return out
}

// MARK: - Desktops (Spaces). macOS has no public way to read them.

typealias CGSConnFn = @convention(c) () -> Int32
typealias CGSDisplaySpacesFn = @convention(c) (Int32) -> Unmanaged<CFArray>?
typealias CGSWindowSpacesFn = @convention(c) (Int32, Int32, CFArray) -> Unmanaged<CFArray>?

struct Spaces {
    private var conn: Int32 = 0
    private var displaysFn: CGSDisplaySpacesFn?
    private var windowFn: CGSWindowSpacesFn?

    init() {
        guard let sky = dlopen("/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight", RTLD_NOW),
              let c = dlsym(sky, "CGSMainConnectionID"),
              let d = dlsym(sky, "CGSCopyManagedDisplaySpaces"),
              let w = dlsym(sky, "CGSCopySpacesForWindows") else { return }
        conn = unsafeBitCast(c, to: CGSConnFn.self)()
        displaysFn = unsafeBitCast(d, to: CGSDisplaySpacesFn.self)
        windowFn = unsafeBitCast(w, to: CGSWindowSpacesFn.self)
    }

    /// The desktops a window is on (more than one when it is shown on all of them).
    func of(_ wid: CGWindowID) -> [Int] {
        guard let windowFn else { return [] }
        return (windowFn(conn, 7, [Int(wid)] as CFArray)?.takeRetainedValue() as? [Int]) ?? []
    }

    /// [{display, current, spaces: [{id, full}]}] in Mission Control's order.
    func layout() -> [[String: Any]] {
        guard let displaysFn, let raw = displaysFn(conn)?.takeRetainedValue() as? [[String: Any]] else { return [] }
        var ids = [CGDirectDisplayID](repeating: 0, count: 16)
        var n: UInt32 = 0
        CGGetActiveDisplayList(16, &ids, &n)
        var byUUID: [String: Int] = [:]
        for id in ids.prefix(Int(n)) {
            if let u = CGDisplayCreateUUIDFromDisplayID(id)?.takeRetainedValue(),
               let str = CFUUIDCreateString(nil, u) as String? { byUUID[str] = Int(id) }
        }
        return raw.compactMap { d in
            guard let spaces = d["Spaces"] as? [[String: Any]] else { return nil }
            let uuid = d["Display Identifier"] as? String ?? ""
            let current = (d["Current Space"] as? [String: Any])?["id64"] as? Int ?? 0
            let rows: [[String: Any]] = spaces.compactMap { sp in
                guard let id = sp["id64"] as? Int else { return nil }
                return ["id": id, "full": (sp["type"] as? Int ?? 0) != 0]
            }
            // "Main" when all screens share one set of desktops
            return ["display": byUUID[uuid] ?? 0, "current": current, "spaces": rows]
        }
    }
}

// MARK: - CG snapshot (which window ids exist, and which are on screen now)

struct CGInfo { var onScreen: Bool; var pid: pid_t; var z: Int; var visible: Bool }

func cgSnapshot() -> [CGWindowID: CGInfo] {
    var map: [CGWindowID: CGInfo] = [:]
    guard let list = CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID)
            as? [[String: Any]] else { return map }
    for (z, w) in list.enumerated() {
        guard let layer = w[kCGWindowLayer as String] as? Int, layer == 0,
              let wid = w[kCGWindowNumber as String] as? Int,
              let pid = w[kCGWindowOwnerPID as String] as? Int else { continue }
        let on = (w[kCGWindowIsOnscreen as String] as? Bool) ?? false
        // apps also keep tiny or see-through helper windows; nobody is looking for those
        let b = w[kCGWindowBounds as String] as? [String: Any] ?? [:]
        let big = (b["Width"] as? Double ?? 0) >= 60 && (b["Height"] as? Double ?? 0) >= 40
        let alpha = w[kCGWindowAlpha as String] as? Double ?? 1
        map[CGWindowID(wid)] = CGInfo(onScreen: on, pid: pid_t(pid), z: z, visible: big && alpha > 0)
    }
    return map
}

/// Window ids each app should have: real-looking ones that sit on some desktop.
func expectedWindows(_ cg: [CGWindowID: CGInfo], _ spaces: Spaces, only: Set<pid_t>? = nil) -> [pid_t: Set<CGWindowID>] {
    var out: [pid_t: Set<CGWindowID>] = [:]
    for (wid, info) in cg where info.visible {
        if let only, !only.contains(info.pid) { continue }
        if !spaces.of(wid).isEmpty { out[info.pid, default: []].insert(wid) }
    }
    return out
}

/// Some apps cut a title in the middle of an emoji. Half a character cannot be written as JSON, so mend it.
func clean(_ s: String) -> String { String(decoding: Array(s.utf16), as: UTF16.self) }

/// A whole number, also when an app reports a nonsense position.
func whole(_ v: CGFloat) -> Int { v.isFinite ? Int(max(-1e6, min(1e6, v))) : 0 }

// MARK: - Output

func emit(_ obj: Any) {
    let data = (try? JSONSerialization.data(withJSONObject: obj, options: [])) ?? Data(#"{"error":"could not write the answer"}"#.utf8)
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write("\n".data(using: .utf8)!)
}

// MARK: - Commands

func cmdList() {
    let trusted = AXIsProcessTrusted()
    guard trusted else { emit(["trusted": false, "apps": []]); return }

    let cg = cgSnapshot()
    let spaces = Spaces()
    let me = ProcessInfo.processInfo.processIdentifier
    let apps = NSWorkspace.shared.runningApplications.filter {
        $0.activationPolicy == .regular && $0.processIdentifier != me && !$0.isTerminated
    }
    let expected = expectedWindows(cg, spaces, only: Set(apps.map { $0.processIdentifier }))
    let front = NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0

    var results = [[String: Any]?](repeating: nil, count: apps.count)
    let lock = NSLock()
    DispatchQueue.concurrentPerform(iterations: apps.count) { i in
        let app = apps[i]
        let pid = app.processIdentifier
        let wins = allWindows(pid: pid, expected: expected[pid] ?? [])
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
                "title": clean(title),
                "minimized": minimized,
                "onScreen": cg[wid]?.onScreen ?? false,
                "z": cg[wid]?.z ?? 99999,
                "spaces": spaces.of(wid),
                "x": whole(pos.x), "y": whole(pos.y), "w": whole(size.width), "h": whole(size.height),
            ]
            if let doc: String = attr(el, kAXDocumentAttribute), let url = URL(string: doc), url.isFileURL {
                row["path"] = clean(url.path)
            }
            rows.append(row)
        }
        guard !rows.isEmpty else { return }
        let entry: [String: Any] = [
            "pid": Int(pid),
            "name": clean(app.localizedName ?? "App"),
            "bundlePath": app.bundleURL?.path ?? "",
            "bundleId": app.bundleIdentifier ?? "",
            "hidden": app.isHidden,
            "frontmost": pid == front,
            "windows": rows,
        ]
        lock.lock(); results[i] = entry; lock.unlock()
    }
    // Every window id the system still knows, so a slow app's windows are not taken for closed ones.
    let known = cg.map { "\($1.pid):\($0)" }
    emit(["trusted": true, "apps": results.compactMap { $0 }, "known": known, "displays": spaces.layout()])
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
        let wins = Dictionary(allWindows(pid: pid, expected: Set(group.map { $0.wid })), uniquingKeysWith: { a, _ in a })
        for t in group { if let el = wins[t.wid] { out.append((t, el)) } }
    }
    // keep the caller's order
    let order = Dictionary(targets.enumerated().map { ("\($1.pid):\($1.wid)", $0) }, uniquingKeysWith: { a, _ in a })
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

// MARK: - Thumbnails (needs Screen Recording permission)

typealias CGSCaptureFn = @convention(c) (Int32, UnsafeMutablePointer<UInt32>, UInt32, UInt32) -> Unmanaged<CFArray>?

func cmdScreen(prompt: Bool) {
    var ok = CGPreflightScreenCaptureAccess()
    if !ok && prompt { ok = CGRequestScreenCaptureAccess() }
    emit(["access": ok])
}

/// thumbs <dir> <maxWidth> wid ...  — writes <dir>/<wid>.jpg for every window it can capture.
/// Says "new <wid>" or "same <wid>" the moment each one is ready, then a JSON summary.
func cmdThumbs(_ args: [String]) {
    guard args.count >= 2, let maxW = Double(args[1]) else { emit(["error": "usage"]); return }
    guard CGPreflightScreenCaptureAccess() else { emit(["access": false, "done": []]); return }
    let dir = args[0]
    try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true,
                                             attributes: [.posixPermissions: 0o700])
    let wids = args.dropFirst(2).compactMap { UInt32($0) }
    guard let sky = dlopen("/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight", RTLD_NOW),
          let connSym = dlsym(sky, "CGSMainConnectionID"),
          let capSym = dlsym(sky, "CGSHWCaptureWindowList") else { emit(["access": true, "done": []]); return }
    let conn = unsafeBitCast(connSym, to: CGSConnFn.self)()
    let capture = unsafeBitCast(capSym, to: CGSCaptureFn.self)
    // ignore clip shape; full resolution only for the one window that is being zoomed into
    let options: UInt32 = (1 << 11) | (maxW > 2000 ? 1 << 8 : 1 << 9)

    var done = [Int]()
    let lock = NSLock()
    // Two at a time: the window server handles them one by one, and a crowd only slows it (and the animation) down.
    let queue = OperationQueue()
    queue.maxConcurrentOperationCount = 2
    queue.qualityOfService = .userInitiated
    for target in wids { queue.addOperation {
        var wid = target
        guard let arr = capture(conn, &wid, 1, options)?.takeRetainedValue() as? [CGImage],
              let img = arr.first, img.width > 8, img.height > 8 else { return }
        let scale = min(1.0, maxW / Double(img.width))
        let w = max(1, Int(Double(img.width) * scale)), h = max(1, Int(Double(img.height) * scale))
        guard let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                                  space: CGColorSpaceCreateDeviceRGB(),
                                  bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return }
        ctx.interpolationQuality = .high
        ctx.setFillColor(CGColor(red: 0.15, green: 0.145, blue: 0.14, alpha: 1))
        ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
        ctx.draw(img, in: CGRect(x: 0, y: 0, width: w, height: h))
        guard let small = ctx.makeImage() else { return }
        let data = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(data, "public.jpeg" as CFString, 1, nil) else { return }
        CGImageDestinationAddImage(dest, small, [kCGImageDestinationLossyCompressionQuality: 0.72] as CFDictionary)
        guard CGImageDestinationFinalize(dest) else { return }
        let url = URL(fileURLWithPath: dir).appendingPathComponent("\(wid).jpg")
        let fresh = data as Data
        let same = (try? Data(contentsOf: url)) == fresh
        if !same { do { try fresh.write(to: url, options: .atomic) } catch { return } }
        lock.lock()
        done.append(Int(wid))
        FileHandle.standardOutput.write("\(same ? "same" : "new") \(wid)\n".data(using: .utf8)!)
        lock.unlock()
    } }
    queue.waitUntilAllOperationsAreFinished()
    emit(["access": true, "done": done])
}

// MARK: - Trackpad gesture (four fingers up / down)

typealias MTCreateListFn = @convention(c) () -> Unmanaged<CFArray>?
typealias MTFrameCallback = @convention(c) (UnsafeMutableRawPointer?, UnsafeMutableRawPointer?, Int32, Double, Int32) -> Int32
typealias MTRegisterFn = @convention(c) (UnsafeMutableRawPointer, MTFrameCallback) -> Void
typealias MTDeviceIDFn = @convention(c) (UnsafeMutableRawPointer, UnsafeMutablePointer<UInt64>) -> Int32
typealias MTStartFn = @convention(c) (UnsafeMutableRawPointer, Int32) -> Void

nonisolated(unsafe) var gTracking = false
nonisolated(unsafe) var gFired = false
nonisolated(unsafe) var gX0 = 0.0, gY0 = 0.0, gT0 = 0.0, gLastFire = 0.0
nonisolated(unsafe) var gAwaitLift = false
nonisolated(unsafe) var gLastTouch = 0.0

// One touch record is 96 bytes: state at +20, normalized x at +32, y at +36 (0 = bottom, 1 = top).
let touchFrame: MTFrameCallback = { _, touches, count, time, _ in
    guard let touches, count > 0 else {
        gTracking = false
        if gAwaitLift { gAwaitLift = false; print("lift"); fflush(stdout) }
        return 0
    }
    var n = 0, sx = 0.0, sy = 0.0
    for i in 0..<Int(count) {
        let t = touches + i * 96
        let state = t.load(fromByteOffset: 20, as: UInt32.self)
        guard state == 3 || state == 4 else { continue }
        sx += Double(t.load(fromByteOffset: 32, as: Float.self))
        sy += Double(t.load(fromByteOffset: 36, as: Float.self))
        n += 1
    }
    guard n == 4 else { gTracking = false; return 0 }
    let x = sx / 4, y = sy / 4
    if !gTracking {
        gTracking = true; gFired = false; gX0 = x; gY0 = y; gT0 = time
        return 0
    }
    if gFired { return 0 }
    let dx = x - gX0, dy = y - gY0
    // on its way up: enough to start reading the window list, not yet enough to open
    if dy > 0.02, dy > abs(dx) * 1.5, time - gLastTouch > 1.0 { gLastTouch = time; print("touch"); fflush(stdout) }
    if abs(dy) > 0.06, abs(dy) > abs(dx) * 1.5, time - gLastFire > 0.7 {
        gFired = true; gLastFire = time; gAwaitLift = true
        print(dy > 0 ? "up" : "down"); fflush(stdout)
    } else if time - gT0 > 0.5 {
        gX0 = x; gY0 = y; gT0 = time // slow drift: restart the measurement
    }
    return 0
}

func cmdGesture() {
    guard let mt = dlopen("/System/Library/PrivateFrameworks/MultitouchSupport.framework/MultitouchSupport", RTLD_NOW),
          let listSym = dlsym(mt, "MTDeviceCreateList"),
          let regSym = dlsym(mt, "MTRegisterContactFrameCallback"),
          let startSym = dlsym(mt, "MTDeviceStart") else { print("unsupported"); return }
    let list = { (unsafeBitCast(listSym, to: MTCreateListFn.self)()?.takeRetainedValue() as [AnyObject]?) ?? [] }
    let devices = list()
    let register = unsafeBitCast(regSym, to: MTRegisterFn.self)
    let start = unsafeBitCast(startSym, to: MTStartFn.self)
    for d in devices {
        let ref = Unmanaged.passUnretained(d).toOpaque()
        register(ref, touchFrame)
        start(ref, 0)
    }
    print("ready \(devices.count)"); fflush(stdout)
    // Quit when the app that started us goes away.
    Thread.detachNewThread {
        while FileHandle.standardInput.availableData.count > 0 {}
        exit(0)
    }
    // A trackpad that connects later (Bluetooth) is not in our list. When the set changes, quit:
    // the app starts us again, and we begin with the right ones.
    if let idSym = dlsym(mt, "MTDeviceGetDeviceID") {
        let deviceID = unsafeBitCast(idSym, to: MTDeviceIDFn.self)
        let ids = { (some: [AnyObject]) -> Set<UInt64> in
            Set(some.map { d in var id: UInt64 = 0; _ = deviceID(Unmanaged.passUnretained(d).toOpaque(), &id); return id })
        }
        let mine = ids(devices)
        Timer.scheduledTimer(withTimeInterval: 20, repeats: true) { _ in if ids(list()) != mine { exit(0) } }
    }
    CFRunLoopRun()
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
case "screen":
    cmdScreen(prompt: rest.first == "prompt")
case "thumbs":
    cmdThumbs(rest)
case "gesture":
    cmdGesture()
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
