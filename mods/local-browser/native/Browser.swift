import AppKit
import WebKit

private func isLocal(_ url: URL) -> Bool {
    ["http", "https"].contains(url.scheme?.lowercased() ?? "") &&
        ["localhost", "127.0.0.1", "::1", "[::1]"].contains(url.host?.lowercased() ?? "") &&
        url.user == nil && url.password == nil
}

private func previewRequest(for url: URL) -> URLRequest {
    URLRequest(url: url, cachePolicy: isLocal(url) ? .reloadIgnoringLocalCacheData : .useProtocolCachePolicy)
}

private final class ToolbarButton: NSButton {
    // Borderless icons occupy the same bounds as their circular background.
    override var alignmentRectInsets: NSEdgeInsets { NSEdgeInsets() }
}

@main
@MainActor
private final class Browser: NSObject, NSApplicationDelegate, NSWindowDelegate,
                             WKNavigationDelegate, WKScriptMessageHandler {
    private let startURL: URL
    private let overlay: String?
    private let world = WKContentWorld.world(name: "Herdr Local Browser Annotations")
    private let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 720, height: 640),
                                  styleMask: [.titled, .closable, .miniaturizable, .resizable],
                                  backing: .buffered, defer: false)
    private var web: WKWebView!
    private var back: NSButton!
    private var forward: NSButton!
    private var annotate: NSButton!
    private var annotationMode: Bool?
    private let address = NSTextField()
    private let status = NSTextField(labelWithString: "")
    private var observations: [NSKeyValueObservation] = []
    private var pendingID: String?
    private var pendingURL: URL?
    private var requestedURL: URL
    private var placement: HerdrPlacement?

    static func main() {
        let args = CommandLine.arguments
        guard (2...3).contains(args.count), let url = URL(string: args[1]), isLocal(url) else {
            fputs("Expected a loopback HTTP(S) URL and optional annotation script path.\n", stderr)
            exit(2)
        }
        let source: String?
        do {
            source = args.count == 3 ? try String(contentsOfFile: args[2], encoding: .utf8) : nil
        } catch {
            fputs("Cannot load annotation controls: \(error.localizedDescription)\n", stderr)
            exit(1)
        }
        let application = NSApplication.shared
        application.setActivationPolicy(.accessory)
        let browser = Browser(url: url, overlay: source)
        application.delegate = browser
        withExtendedLifetime(browser) { application.run() }
    }

    private init(url: URL, overlay: String?) {
        self.startURL = url
        self.requestedURL = url
        self.overlay = overlay
        super.init()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let config = WKWebViewConfiguration()
        if let overlay {
            let binding = """
                globalThis.herdrAnnotationSend = json => window.webkit.messageHandlers.annotation.postMessage(json);
                globalThis.herdrAnnotationState = active => window.webkit.messageHandlers.annotationState.postMessage({active, url:location.href});
                """
            let script = WKUserScript(source: binding + "\n" + overlay, injectionTime: .atDocumentEnd,
                                      forMainFrameOnly: true, in: world)
            config.userContentController.addUserScript(script)
            config.userContentController.add(self, contentWorld: world, name: "annotation")
            config.userContentController.add(self, contentWorld: world, name: "annotationState")
        }
        web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self
        web.allowsBackForwardNavigationGestures = true

        window.title = "Herdr Local Browser"
        window.minSize = NSSize(width: 240, height: 140)
        window.isReleasedWhenClosed = false
        window.delegate = self

        back = button("chevron.left", "Back", #selector(goBack))
        forward = button("chevron.right", "Forward", #selector(goForward))
        let reload = button("arrow.clockwise", "Reload", #selector(reloadPage))
        let divider = NSBox()
        divider.boxType = .separator
        let nav = NSStackView(views: [back, forward, divider, reload])
        nav.spacing = 0
        nav.edgeInsets = NSEdgeInsets(top: 0, left: 3, bottom: 0, right: 3)
        roundSurface(nav)
        annotate = button("cursorarrow.and.square.on.square.dashed", "Annotate", #selector(toggleAnnotation))
        annotate.setButtonType(.toggle)
        annotate.isHidden = overlay == nil
        roundSurface(annotate)
        setAnnotationMode(nil)
        address.placeholderString = "URL"
        address.stringValue = startURL.absoluteString
        address.setAccessibilityLabel("Address")
        address.target = self
        address.action = #selector(openAddress)
        address.lineBreakMode = .byTruncatingTail
        address.alignment = .center
        address.font = .systemFont(ofSize: 12)
        address.isBezeled = false
        address.drawsBackground = false
        address.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        let field = NSView()
        roundSurface(field)
        address.translatesAutoresizingMaskIntoConstraints = false
        field.addSubview(address)
        let bar = NSStackView(views: [nav, annotate, field])
        bar.appearance = NSAppearance(named: .darkAqua)
        bar.wantsLayer = true
        bar.layer?.backgroundColor = NSColor(white: 0.09, alpha: 1).cgColor
        bar.spacing = 5
        bar.edgeInsets = NSEdgeInsets(top: 6, left: 8, bottom: 6, right: 8)
        let content = window.contentView!
        for view in [bar, status, web!] {
            view.translatesAutoresizingMaskIntoConstraints = false
            content.addSubview(view)
        }
        status.font = .systemFont(ofSize: 12)
        status.textColor = .secondaryLabelColor
        status.lineBreakMode = .byTruncatingTail
        status.isHidden = true
        let statusHeight = status.heightAnchor.constraint(equalToConstant: 0)
        statusHeight.isActive = true
        statusHeightConstraint = statusHeight
        NSLayoutConstraint.activate([
            bar.topAnchor.constraint(equalTo: content.topAnchor),
            bar.leadingAnchor.constraint(equalTo: content.leadingAnchor),
            bar.trailingAnchor.constraint(equalTo: content.trailingAnchor),
            bar.heightAnchor.constraint(equalToConstant: 42),
            nav.heightAnchor.constraint(equalToConstant: 30),
            divider.widthAnchor.constraint(equalToConstant: 1),
            divider.heightAnchor.constraint(equalToConstant: 14),
            field.heightAnchor.constraint(equalToConstant: 30),
            address.centerYAnchor.constraint(equalTo: field.centerYAnchor),
            address.leadingAnchor.constraint(equalTo: field.leadingAnchor, constant: 8),
            address.trailingAnchor.constraint(equalTo: field.trailingAnchor, constant: -8),
            status.topAnchor.constraint(equalTo: bar.bottomAnchor),
            status.leadingAnchor.constraint(equalTo: bar.leadingAnchor),
            status.trailingAnchor.constraint(equalTo: bar.trailingAnchor),
            web.topAnchor.constraint(equalTo: status.bottomAnchor),
            web.bottomAnchor.constraint(equalTo: content.bottomAnchor),
            web.leadingAnchor.constraint(equalTo: content.leadingAnchor),
            web.trailingAnchor.constraint(equalTo: content.trailingAnchor)
        ])
        window.initialFirstResponder = web
        observations = [
            web.observe(\.url, options: [.new]) { [weak self] view, _ in
                DispatchQueue.main.async {
                    if let url = view.url { self?.address.stringValue = url.absoluteString }
                }
            },
            web.observe(\.canGoBack, options: [.initial, .new]) { [weak self] view, _ in
                DispatchQueue.main.async { self?.back.isEnabled = view.canGoBack }
            },
            web.observe(\.canGoForward, options: [.initial, .new]) { [weak self] view, _ in
                DispatchQueue.main.async { self?.forward.isEnabled = view.canGoForward }
            }
        ]
        installMenus()
        let placement = HerdrPlacement(window: window)
        self.placement = placement
        placement.start()
        web.load(previewRequest(for: startURL))
        readParentCommands()
    }

    private var statusHeightConstraint: NSLayoutConstraint?

    private func showStatus(_ message: String) {
        status.stringValue = message
        status.toolTip = message
        status.isHidden = message.isEmpty
        statusHeightConstraint?.constant = message.isEmpty ? 0 : 22
    }

    private func button(_ symbol: String, _ label: String, _ action: Selector) -> NSButton {
        let image = NSImage(systemSymbolName: symbol, accessibilityDescription: label)
            ?? NSImage(systemSymbolName: "cursorarrow", accessibilityDescription: label)!
        let button = ToolbarButton(image: image, target: self, action: action)
        button.isBordered = false
        button.symbolConfiguration = NSImage.SymbolConfiguration(pointSize: 13, weight: .medium)
        button.widthAnchor.constraint(equalToConstant: label == "Annotate" ? 30 : 25).isActive = true
        button.heightAnchor.constraint(equalToConstant: 30).isActive = true
        button.setAccessibilityLabel(label)
        button.toolTip = label
        return button
    }

    private func roundSurface(_ view: NSView) {
        view.wantsLayer = true
        view.layer?.cornerRadius = 15
        view.layer?.backgroundColor = NSColor(white: 0.17, alpha: 1).cgColor
        view.layer?.borderWidth = 1
        view.layer?.borderColor = NSColor(white: 1, alpha: 0.06).cgColor
    }

    private func setAnnotationMode(_ active: Bool?) {
        annotationMode = active
        annotate.isEnabled = active != nil
        annotate.state = active == true ? .on : .off
        annotate.layer?.backgroundColor = active == true
            ? NSColor(srgbRed: 0.12, green: 0.36, blue: 0.73, alpha: 1).cgColor
            : NSColor(white: 0.17, alpha: 1).cgColor
        annotate.setAccessibilityValue(NSNumber(value: active == true))
    }

    private func installMenus() {
        let root = NSMenu()
        let browserMenu = NSMenu()
        let editMenu = NSMenu()
        for (name, menu) in [("Preview", browserMenu), ("Edit", editMenu)] {
            let item = root.addItem(withTitle: name, action: nil, keyEquivalent: "")
            item.submenu = menu
        }
        for (name, key, action) in [("Open Location…", "l", #selector(focusAddress)),
                                    ("Reload", "r", #selector(reloadPage)),
                                    ("Close Preview", "w", #selector(closeWindow))] {
            browserMenu.addItem(withTitle: name, action: action, keyEquivalent: key).target = self
        }
        for (name, key, action) in [("Cut", "x", "cut:"), ("Copy", "c", "copy:"),
                                    ("Paste", "v", "paste:"), ("Select All", "a", "selectAll:"),
                                    ("Undo", "z", "undo:")] {
            editMenu.addItem(withTitle: name, action: Selector(action), keyEquivalent: key)
        }
        NSApp.mainMenu = root
    }

    @objc private func focusAddress() { window.makeFirstResponder(address); address.selectText(nil) }
    @objc private func closeWindow() { window.close() }
    @objc private func goBack() { web.goBack() }
    @objc private func goForward() { web.goForward() }
    @objc private func toggleAnnotation() {
        guard let mode = annotationMode, let url = web.url, isLocal(url) else { return }
        // The private world's response owns the pressed state, including Escape.
        annotate.state = mode ? .on : .off
        window.makeFirstResponder(web)
        web.callAsyncJavaScript("globalThis.herdrAnnotationToggle?.();", arguments: [:],
                                in: nil, in: world, completionHandler: nil)
    }
    @objc private func reloadPage() {
        if web.url != requestedURL {
            web.load(previewRequest(for: requestedURL))
        } else if isLocal(requestedURL) {
            web.reloadFromOrigin()
        } else {
            web.reload()
        }
    }
    @objc private func openAddress() {
        let input = address.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        let absolute = input.contains("://") ? input : "http://" + input
        guard let url = URL(string: absolute), ["http", "https"].contains(url.scheme?.lowercased()),
              url.host != nil else { showStatus("Enter an HTTP or HTTPS URL."); return }
        window.makeFirstResponder(web)
        web.load(previewRequest(for: url))
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard action.targetFrame?.isMainFrame != false else { decisionHandler(.allow); return }
        guard let url = action.request.url, ["http", "https"].contains(url.scheme?.lowercased()) else {
            decisionHandler(.cancel)
            return
        }
        if action.targetFrame == nil {
            decisionHandler(.cancel)
            webView.load(action.request)
        } else {
            requestedURL = url
            decisionHandler(.allow)
        }
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        setAnnotationMode(nil)
        pendingID = nil
        pendingURL = nil
        showStatus("")
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
                 withError error: Error) { showLoadError(error) }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!,
                 withError error: Error) { showLoadError(error) }
    private func showLoadError(_ error: Error) {
        guard (error as NSError).code != NSURLErrorCancelled else { return }
        showStatus(error.localizedDescription)
    }

    func windowWillClose(_ notification: Notification) { NSApp.terminate(nil) }
    func applicationWillTerminate(_ notification: Notification) { placement?.stop() }

    // Parent messages and EOF are serialized on the UI thread with WebKit callbacks.
    private func readParentCommands() {
        DispatchQueue.global(qos: .utility).async {
            while let line = readLine() {
                guard let message = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any]
                else { continue }
                DispatchQueue.main.async { self.receive(message) }
            }
            DispatchQueue.main.async { NSApp.terminate(nil) }
        }
    }

    private func receive(_ message: [String: Any]) {
        guard message["type"] as? String == "result", let id = message["id"] as? String,
              id == pendingID, let ok = message["ok"] as? Bool, let text = message["message"] as? String
        else { return }
        if pendingURL == web.url { result(ok, text) }
        pendingID = nil
        pendingURL = nil
    }

    private func result(_ ok: Bool, _ message: String) {
        web.callAsyncJavaScript("globalThis.herdrAnnotationResult?.(ok, message);",
                                arguments: ["ok": ok, "message": message], in: nil, in: world,
                                completionHandler: nil)
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        if message.name == "annotationState" {
            guard message.frameInfo.isMainFrame, let url = web.url, isLocal(url),
                  let state = message.body as? [String: Any],
                  let href = state["url"] as? String, URL(string: href) == url,
                  let active = state["active"] as? Bool else { return }
            setAnnotationMode(active)
            return
        }
        guard message.frameInfo.isMainFrame, pendingID == nil,
              let url = web.url, isLocal(url), let json = message.body as? String,
              json.utf8.count <= 256 * 1024,
              let payload = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any],
              let href = payload["url"] as? String, URL(string: href) == url,
              let notes = payload["annotations"] as? [[String: Any]], (1...20).contains(notes.count)
        else { result(false, "The selection changed. Select it again."); return }
        let id = UUID().uuidString
        pendingID = id
        pendingURL = url
        Task { @MainActor in
            do {
                _ = try await web.callAsyncJavaScript("globalThis.herdrAnnotationCapture(true);",
                                                       arguments: [:], in: nil, contentWorld: world)
                let snapshot = WKSnapshotConfiguration()
                snapshot.afterScreenUpdates = true
                let image = try await web.takeSnapshot(configuration: snapshot)
                guard pendingID == id, web.url == url else { throw CaptureError.pageChanged }
                guard let tiff = image.tiffRepresentation, let bitmap = NSBitmapImageRep(data: tiff),
                      let png = bitmap.representation(using: .png, properties: [:]) else { throw CaptureError.image }
                _ = try await web.callAsyncJavaScript("globalThis.herdrAnnotationCapture(false);",
                                                       arguments: [:], in: nil, contentWorld: world)
                guard pendingID == id, web.url == url else { throw CaptureError.pageChanged }
                var data = try JSONSerialization.data(withJSONObject: [
                    "type": "annotation", "id": id, "payload": payload, "screenshot": png.base64EncodedString()
                ])
                data.append(10)
                try FileHandle.standardOutput.write(contentsOf: data)
            } catch {
                guard pendingID == id else { return }
                result(false, error.localizedDescription)
                pendingID = nil
                pendingURL = nil
            }
        }
    }
}

private enum CaptureError: LocalizedError {
    case image, pageChanged
    var errorDescription: String? {
        switch self {
        case .image: return "Could not save the preview image. Try again."
        case .pageChanged: return "The page changed during capture. Select it again."
        }
    }
}
