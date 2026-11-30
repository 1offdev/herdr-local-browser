import AppKit
import ImageIO
import Darwin

// Herdr renders its terminal grid in another process. Two adjacent, uniquely
// colored cells at each corner identify this PTY in Herdr's own rendered frame.
private struct AnchorColors {
    let a = (Int.random(in: 43...65) << 16) | (Int.random(in: 50...75) << 8) | Int.random(in: 70...110)
    let b = (Int.random(in: 76...101) << 16) | (Int.random(in: 48...74) << 8) | Int.random(in: 42...60)

    private func cell(_ rgb: Int) -> String {
        "\u{1B}[48;2;\(rgb >> 16);\((rgb >> 8) & 255);\(rgb & 255)m "
    }

    func draw(tty: Int32, rows: Int, columns: Int) {
        let csi = "\u{1B}["
        let text = csi + "H" + csi + "2J" + cell(a) + cell(b) + csi + "0m" +
            csi + "2;1HLocal Browser" +
            csi + "\(rows);\(columns - 1)H" + cell(b) + cell(a) + csi + "0m" + csi + "H"
        writeTTY(text, tty)
    }

    func locate(in url: URL) -> (rect: CGRect, pixels: CGSize)? {
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
              let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { return nil }
        let w = image.width, h = image.height
        guard w > 4, h > 4, let space = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8,
                    bytesPerRow: 4 * w, space: space, bitmapInfo: CGBitmapInfo.byteOrder32Big.rawValue |
                    CGImageAlphaInfo.premultipliedLast.rawValue), let data = context.data else { return nil }
        context.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
        let pixels = data.assumingMemoryBound(to: UInt8.self)
        func color(_ i: Int) -> Int {
            (Int(pixels[i * 4]) << 16) | (Int(pixels[i * 4 + 1]) << 8) | Int(pixels[i * 4 + 2])
        }
        var left: Int?, top: Int?, right: Int?, bottom: Int?
        for y in 0..<h {
            var previous = color(y * w)
            for x in 1..<w {
                let i = y * w + x, current = color(i)
                if previous == a && current == b && top == nil {
                    var start = x - 1
                    while start > 0 && color(y * w + start - 1) == a { start -= 1 }
                    if x - start >= 3 { left = start; top = y }
                } else if previous == b && current == a && top != nil {
                    var end = x + 1
                    while end < w && color(y * w + end) == a { end += 1 }
                    if end - x >= 3 { right = end; bottom = y + 1 }
                }
                previous = current
            }
        }
        guard let l = left, let t = top, let r = right, let b = bottom, r > l + 20, b > t + 15 else { return nil }
        return (CGRect(x: l, y: t, width: r - l, height: b - t), CGSize(width: w, height: h))
    }
}

private func writeTTY(_ text: String, _ tty: Int32) {
    text.withCString { pointer in _ = Darwin.write(tty, pointer, strlen(pointer)) }
}

// Same read-only JSON commands as herdr-app ls/status/shot. Use its Unix
// socket to get the owning PID and avoid spawning a CLI on every state check.
private struct HerdrSocket {
    let directory: URL
    func request(_ object: [String: Any]) -> (pid_t, [String: Any])? {
        let path = directory.appendingPathComponent("herdr-app.sock").path
        var addr = sockaddr_un()
        let encoded = Array(path.utf8CString)
        guard encoded.count <= MemoryLayout.size(ofValue: addr.sun_path),
              let request = try? JSONSerialization.data(withJSONObject: object) else { return nil }
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { return nil }
        defer { Darwin.close(fd) }
        var timeout = object["shot"] == nil ? timeval(tv_sec: 0, tv_usec: 400_000) : timeval(tv_sec: 5, tv_usec: 0)
        var one: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
        setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
        setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))
        addr.sun_family = sa_family_t(AF_UNIX)
        addr.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
        withUnsafeMutableBytes(of: &addr.sun_path) { $0.copyBytes(from: encoded.map { UInt8(bitPattern: $0) }) }
        let connected = withUnsafePointer(to: &addr) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                Darwin.connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        }
        var peer: pid_t = 0, length = socklen_t(MemoryLayout<pid_t>.size)
        guard connected == 0, getsockopt(fd, SOL_LOCAL, LOCAL_PEERPID, &peer, &length) == 0 else { return nil }
        let line = request + Data([10])
        guard line.withUnsafeBytes({ Darwin.write(fd, $0.baseAddress, $0.count) }) == line.count else { return nil }
        var reply = Data(), chunk = [UInt8](repeating: 0, count: 8192)
        while reply.count < 4 * 1024 * 1024 {
            let count = Darwin.read(fd, &chunk, chunk.count)
            if count < 1 { return nil }
            reply.append(contentsOf: chunk[..<count])
            if reply.last == 10 { break }
        }
        guard let json = (try? JSONSerialization.jsonObject(with: reply)) as? [String: Any],
              json["error"] == nil else { return nil }
        return (peer, json)
    }
}

private struct PlacementKey: Equatable {
    var rows: Int, columns: Int, pixelWidth: Int, pixelHeight: Int
    var windowSize: CGSize
    var view: String
    var zoom: Double, font: Double
}

private struct HostWindow: Equatable {
    let number: Int, frame: CGRect
}

private func visibleHostWindow(_ pid: pid_t) -> HostWindow? {
    let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], 0) as? [[String: Any]] ?? []
    let candidates = windows.compactMap { entry -> HostWindow? in
        guard entry[kCGWindowOwnerPID as String] as? pid_t == pid,
              entry[kCGWindowLayer as String] as? Int == 0,
              let number = entry[kCGWindowNumber as String] as? Int,
              let dict = entry[kCGWindowBounds as String] as? [String: Any],
              let frame = CGRect(dictionaryRepresentation: dict as CFDictionary),
              frame.width > 100, frame.height > 100 else { return nil }
        return HostWindow(number: number, frame: frame)
    }
    return candidates.max { $0.frame.width * $0.frame.height < $1.frame.width * $1.frame.height }
}

private func belongsToPreview(_ foreground: pid_t, host: pid_t) -> Bool {
    if foreground == host || foreground == ProcessInfo.processInfo.processIdentifier { return true }
    guard foreground > 0, let file = NSRunningApplication(processIdentifier: foreground)?.executableURL else { return false }
    return file == NSRunningApplication.current.executableURL
}

private struct ConfirmedPane {
    let host: pid_t, window: HostWindow, rect: CGRect, space: String, tab: String, zoomed: String?
    let checked: TimeInterval
}

private struct VisiblePlacement {
    let host: pid_t, rect: CGRect
    var retained = false
}

// All measurements and screenshots run serially off the UI thread. No screen
// capture or Accessibility privileges are required. Snapshots are discarded as
// soon as their markers have been measured. Movement reuses cached coordinates.
private final class PaneLocator: @unchecked Sendable {
    let tty: Int32, terminal: String, service: HerdrSocket
    let anchorPane: String?
    var colors = AnchorColors()
    var lastKey: PlacementKey?
    var cached: CGRect?
    var confirmed: ConfirmedPane?
    var attempts = 0
    var lastMarkerCheck: TimeInterval = -.infinity
    let scratch = FileManager.default.temporaryDirectory.appendingPathComponent("herdr-placement-" + UUID().uuidString)

    init(tty: Int32, terminal: String, home: URL, anchorPane: String? = nil) {
        self.tty = tty; self.terminal = terminal; self.service = HerdrSocket(directory: home)
        self.anchorPane = anchorPane
    }

    private func savedView() -> [String: Any]? {
        guard let data = try? Data(contentsOf: service.directory.appendingPathComponent("view.json")) else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }

    // A timeout alone is insufficient reason to flash a visible window. Reuse
    // only an existing position, for one second from the last confirmed check.
    private func retainAcrossTimeout(_ front: pid_t) -> VisiblePlacement? {
        let now = ProcessInfo.processInfo.systemUptime
        guard let confirmed, let lastKey,
              now - confirmed.checked <= 1.1,
              anchorPane == nil || now - lastMarkerCheck <= 1.5,
              belongsToPreview(front, host: confirmed.host),
              visibleHostWindow(confirmed.host) == confirmed.window,
              let view = savedView(), view["active"] as? String == confirmed.space,
              (view["spaces"] as? [String: String])?[confirmed.space] == confirmed.tab,
              let tab = (view["tabs"] as? [String: [String: Any]])?[confirmed.tab],
              tab["zoomed"] as? String == confirmed.zoomed else { invalidate(); return nil }
        var size = winsize()
        guard ioctl(tty, TIOCGWINSZ, &size) == 0, Int(size.ws_col) == lastKey.columns,
              Int(size.ws_row) == lastKey.rows, Int(size.ws_xpixel) == lastKey.pixelWidth,
              Int(size.ws_ypixel) == lastKey.pixelHeight else { invalidate(); return nil }
        return VisiblePlacement(host: confirmed.host, rect: confirmed.rect, retained: true)
    }

    func measure(front: pid_t) -> VisiblePlacement? {
        guard let (host, status) = service.request(["status": true]) else { return retainAcrossTimeout(front) }
        guard belongsToPreview(front, host: host), (status["overlays"] as? [Any])?.isEmpty == true,
              let space = status["space"] as? String, let activeTab = status["tab"] as? String else {
            invalidate(); return nil
        }
        if let prior = confirmed, prior.host != host || prior.space != space || prior.tab != activeTab { invalidate() }
        // Ordered terminal identities change when equal-sized panes swap places.
        guard let (_, listing) = service.request(["ls": true]) else { return retainAcrossTimeout(front) }
        let active = (listing["spaces"] as? [[String: Any]])?.first { $0["active"] as? Bool == true }
        let shown = (active?["tabs"] as? [[String: Any]])?.first { $0["active"] as? Bool == true }
        let terminals = shown?["terminals"] as? [[String: Any]] ?? []
        guard let item = terminals.first(where: { $0["terminal"] as? String == terminal }),
              let pane = item["pane"] as? String, let tab = shown?["id"] as? String,
              anchorPane == nil || anchorPane == pane,
              tab == activeTab, active?["id"] as? String == space else { invalidate(); return nil }
        var topology = [status["layout"] as? String ?? "", tab] + terminals.compactMap { $0["pane"] as? String }
        let view = savedView()
        let zoomed = (view?["tabs"] as? [String: [String: Any]])?[tab]?["zoomed"] as? String
        if let zoomed, zoomed != pane { invalidate(); return nil }
        topology.append(zoomed ?? "")
        guard let hostWindow = visibleHostWindow(host) else { invalidate(); return nil }
        let frame = hostWindow.frame
        var size = winsize()
        guard ioctl(tty, TIOCGWINSZ, &size) == 0, size.ws_col >= 4, size.ws_row >= 3 else { invalidate(); return nil }
        let key = PlacementKey(rows: Int(size.ws_row), columns: Int(size.ws_col), pixelWidth: Int(size.ws_xpixel),
                               pixelHeight: Int(size.ws_ypixel), windowSize: frame.size, view: topology.joined(separator: "|"),
                               zoom: status["zoom"] as? Double ?? 1, font: status["font_size"] as? Double ?? 14)
        if key != lastKey {
            invalidate()
            lastKey = key
            // TTY writes are asynchronous to the host's rendering. Give each
            // layout its own colors so an old frame can never be accepted.
            colors = AnchorColors()
            colors.draw(tty: tty, rows: key.rows, columns: key.columns)
            return nil
        }
        let now = ProcessInfo.processInfo.systemUptime
        // Herdr's layout lists the remote holder even when it stops showing our
        // local PTY. Verify its existing colors without repainting or focusing it.
        let verifySwap = anchorPane != nil && now - lastMarkerCheck >= 1
        if (cached == nil && attempts < 5) || verifySwap {
            attempts += 1
            do { try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700]) }
            catch { showPlacementFailure(); return nil }
            let shot = scratch.appendingPathComponent("pane.png")
            defer { try? FileManager.default.removeItem(at: scratch) }
            guard service.request(["shot": shot.path]) != nil else {
                if anchorPane != nil && confirmed != nil { return retainAcrossTimeout(front) }
                if attempts == 5 && anchorPane == nil { showPlacementFailure() }
                return nil
            }
            lastMarkerCheck = now
            if let (rect, pixels) = colors.locate(in: shot) {
                // Full-frame windows occupy their screenshot; a standard opaque
                // macOS titlebar, if present, sits ABOVE the drawn content.
                let scale = frame.width / pixels.width
                cached = CGRect(x: rect.minX * scale, y: frame.height - (pixels.height - rect.minY) * scale,
                                width: rect.width * scale, height: rect.height * scale)
            } else {
                cached = nil
                confirmed = nil
                if attempts == 5 && anchorPane == nil { showPlacementFailure() }
            }
        }
        guard let positioned = cached?.offsetBy(dx: frame.minX, dy: frame.minY) else { return nil }
        confirmed = ConfirmedPane(host: host, window: hostWindow, rect: positioned, space: space, tab: tab,
                                  zoomed: zoomed, checked: ProcessInfo.processInfo.systemUptime)
        return VisiblePlacement(host: host, rect: positioned)
    }
    private func showPlacementFailure() {
        writeTTY("\u{1B}[3;1HPreview placement failed. Resize this pane to retry.", tty)
    }
    private func invalidate() {
        cached = nil; lastKey = nil; confirmed = nil; attempts = 0; lastMarkerCheck = -.infinity
    }
}

@MainActor
final class HerdrPlacement {
    private let window: NSWindow
    private var locator: PaneLocator?
    private let queue = DispatchQueue(label: "dev.herdr.local-browser.placement", qos: .userInitiated)
    private var timer: Timer?, busy = false
    private var tty: Int32 = -1

    init(window: NSWindow) { self.window = window }

    func start() {
        let env = ProcessInfo.processInfo.environment
        guard let terminal = env["HC_TERMINAL_ID"], !terminal.isEmpty else { fail(); return }
        let holder = env["HERDR_BROWSER_ANCHOR_TERMINAL"], pane = env["HERDR_BROWSER_ANCHOR_PANE"]
        if holder != nil || pane != nil {
            guard let holder, !holder.isEmpty, let pane, !pane.isEmpty else {
                fputs("Herdr Local Browser needs both the remote holder terminal and its pane.\n", stderr)
                NSApp.terminate(nil)
                return
            }
        }
        tty = Darwin.open("/dev/tty", O_RDWR | O_NOCTTY | O_CLOEXEC)
        guard tty >= 0 else { fail(); return }
        let home = env["HERDR_APP_HOME"].map { URL(fileURLWithPath: $0) } ??
            FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".config/herdr-app")
        locator = PaneLocator(tty: tty, terminal: holder ?? terminal, home: home, anchorPane: pane)
        writeTTY("\u{1B}[?1049h\u{1B}[?25lOpening Herdr Local Browser…", tty)
        window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
        window.level = .floating
        window.hasShadow = false
        window.isMovable = false
        window.standardWindowButton(.zoomButton)?.isHidden = true
        window.standardWindowButton(.miniaturizeButton)?.isHidden = true
        let timer = Timer(timeInterval: 0.35, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.update() }
        }
        RunLoop.main.add(timer, forMode: .common)
        self.timer = timer
        update()
    }

    private func fail() {
        fputs("Herdr Local Browser needs the preview terminal's controlling PTY.\n", stderr)
        NSApp.terminate(nil)
    }

    func stop() {
        timer?.invalidate(); timer = nil
        locator = nil
        if tty >= 0 {
            let fd = tty
            tty = -1
            queue.async {
                writeTTY("\u{1B}[0m\u{1B}[?25h\u{1B}[?1049l", fd)
                Darwin.close(fd)
            }
        }
    }

    private func update() {
        guard !busy, let locator else { return }
        let front = NSWorkspace.shared.frontmostApplication?.processIdentifier ?? -1
        busy = true
        queue.async { [weak self] in
            let placement = locator.measure(front: front)
            DispatchQueue.main.async { [weak self] in
                guard let self, self.locator === locator else { return }
                self.busy = false
                let currentFront = NSWorkspace.shared.frontmostApplication?.processIdentifier ?? -1
                guard let placement, belongsToPreview(currentFront, host: placement.host),
                      let main = NSScreen.screens.first else {
                    if self.window.isVisible { self.window.orderOut(nil) }
                    return
                }
                if placement.retained { return }
                let rect = placement.rect
                let target = CGRect(x: rect.minX, y: main.frame.maxY - rect.maxY, width: rect.width, height: rect.height)
                if self.window.frame != target { self.window.setFrame(target, display: true) }
                if !self.window.isVisible { self.window.orderFrontRegardless() }
            }
        }
    }
}
