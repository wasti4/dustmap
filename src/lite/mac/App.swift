import AppKit
import WebKit

private final class MainWindow: NSWindow {
    var caption: ClosedRange<CGFloat>?
    override func sendEvent(_ event: NSEvent) {
        if event.type == .leftMouseDown, event.locationInWindow.y > frame.height - 48,
           caption?.contains(event.locationInWindow.x) == true, attachedSheet == nil {
            if event.clickCount == 2 { performZoom(nil) }
            else { performDrag(with: event) }
            return
        }
        super.sendEvent(event)
    }
}

@main
@MainActor
final class App: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKScriptMessageHandlerWithReply {
    private let page = Bundle.main.resourceURL!.appendingPathComponent("web/index.html").absoluteURL
    private let files = FileOperations(helper: Bundle.main.executableURL!.deletingLastPathComponent().appendingPathComponent("mac-walker"))
    private let scanner = Scanner()
    private let queue = DispatchQueue(label: "io.github.dustmap.lite.files", qos: .userInitiated)
    private let smoke = CommandLine.arguments.contains("--smoke")
    private var window: MainWindow!
    private var view: WKWebView!
    private var cleaning = false

    static func main() {
        let app = NSApplication.shared
        let delegate = App()
        app.setActivationPolicy(.regular)
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let menu = NSMenu()
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "Quit Dustmap Lite", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let appItem = NSMenuItem()
        menu.addItem(appItem)
        appItem.submenu = appMenu
        let edit = NSMenu(title: "Edit")
        for (name, key) in [("Cut","x"), ("Copy","c"), ("Paste","v"), ("Select All","a")] {
            let action = name == "Select All" ? "selectAll:" : name.lowercased() + ":"
            edit.addItem(withTitle: name, action: NSSelectorFromString(action), keyEquivalent: key)
        }
        let editItem = NSMenuItem()
        menu.addItem(editItem)
        editItem.submenu = edit
        NSApp.mainMenu = menu

        let config = WKWebViewConfiguration()
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "dustmap")
        if smoke {
            config.websiteDataStore = .nonPersistent()
            // Report only lifecycle stages and error categories. Never collect page content or paths.
            config.userContentController.addUserScript(WKUserScript(source: """
                window.probe = { stage: 'document' };
                addEventListener('securitypolicyviolation', e => probe.blocked = e.effectiveDirective);
                addEventListener('error', e => probe.error = e.error?.name || e.target?.tagName || 'script', true);
                addEventListener('unhandledrejection', e => probe.rejection = e.reason?.name || 'bridge');
                addEventListener('DOMContentLoaded', () => {
                  probe.stage = 'loaded';
                  window.storage?.onEngineEvent(e => probe.stage = e.type);
                });
                """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        let area = NSScreen.main?.visibleFrame.size ?? NSSize(width: 1280, height: 800)
        let rect = NSRect(x: 0, y: 0, width: min(1400, area.width - 32), height: min(900, area.height - 48))
        window = MainWindow(contentRect: rect, styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                            backing: .buffered, defer: false)
        window.title = "Dustmap Lite"
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.minSize = NSSize(width: 760, height: 540)
        window.delegate = self
        window.isReleasedWhenClosed = false
        view = WKWebView(frame: rect, configuration: config)
        view.navigationDelegate = self
        window.contentView = view
        window.center()
        window.makeKeyAndOrderFront(nil)
        view.loadFileURL(page, allowingReadAccessTo: page.deletingLastPathComponent())
        if smoke { checkSmoke(100) }
        else { NSApp.activate(ignoringOtherApps: true) }
    }

    // Exercise the bundled page, native scan and worker. No writable debug port.
    private func checkSmoke(_ remaining: Int) {
        guard remaining > 0 else { exit(1) }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
            self.view.evaluateJavaScript("""
                (() => {
                  const mac = !!document.querySelector('.titlebar.mac');
                  const enabled = !!document.querySelector('#global-search:enabled');
                  const turbo = !!document.querySelector('.turbo');
                  const listed = document.body?.innerText.includes('fixture.bin') ?? false;
                  if (mac && enabled && !turbo && listed) return 'passed';
                  return JSON.stringify({ ...window.probe, ready: document.readyState,
                    bridge: !!window.storage, mac, enabled, turbo, listed });
                })()
                """) { result, error in
                if result as? String == "passed" { print("WKWebView scan passed"); exit(0) }
                if remaining == 1 {
                    print("WKWebView startup failed:", result as? String ?? "no result", (error as NSError?)?.code ?? 0)
                }
                self.checkSmoke(remaining - 1)
            }
        }
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool { !cleaning }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        cleaning ? .terminateCancel : .terminateNow
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func applicationWillTerminate(_ notification: Notification) {
        scanner.cancel()
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void) {
        let allowed = action.targetFrame?.isMainFrame == true && isAppPage(action.request.url)
        if smoke && !allowed { print("WKWebView blocked navigation") }
        decisionHandler(allowed ? .allow : .cancel)
    }

    // WebKit and Bundle can represent the same absolute file URL with different bases.
    private func isAppPage(_ location: URL?) -> Bool {
        guard let url = location?.absoluteURL, url.isFileURL, url.query == nil, url.fragment == nil,
              (url.host ?? "").isEmpty || url.host == "localhost" else { return false }
        return url.standardizedFileURL.path.utf8.elementsEqual(page.standardizedFileURL.path.utf8)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        scanner.cancel()
        queue.async { [scanner] in
            scanner.cancel()
            DispatchQueue.main.async { webView.reload() }
        }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler reply: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
        guard message.webView === view, message.frameInfo.isMainFrame, isAppPage(view.url),
              let body = message.body as? [String: Any], let method = body["method"] as? String else {
            if smoke { print("WKWebView rejected message") }
            reply(nil, "invalid-message")
            return
        }
        if smoke && ["startup", "scan", "read", "cancel"].contains(method) { print("WKWebView request", method) }
        let path = body["path"] as? String ?? ""
        let scanId = body["scanId"] as? Int ?? 0
        switch method {
        case "startup":
            var data: [String: Any] = ["platform": "darwin", "systemDrive": "/", "elevated": false,
                "home": FileManager.default.homeDirectoryForCurrentUser.path,
                "version": Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""]
            if let arg = CommandLine.arguments.first(where: { $0.hasPrefix("--scan=/") }) {
                data["autoScan"] = String(arg.dropFirst(7))
            }
            reply(data, nil)
        case "caption":
            if let left = body["left"] as? Double, let right = body["right"] as? Double, left <= right {
                window.caption = CGFloat(left)...CGFloat(right)
            }
            reply(true, nil)
        case "theme":
            window.appearance = NSAppearance(named: body["dark"] as? Bool == true ? .darkAqua : .aqua)
            reply(true, nil)
        case "chooseFolder":
            let panel = NSOpenPanel()
            panel.canChooseDirectories = true
            panel.canChooseFiles = false
            panel.allowsMultipleSelection = false
            panel.beginSheetModal(for: window) { response in
                reply(response == .OK ? panel.url?.path : nil, nil)
            }
        case "dropped":
            let pasteboard = NSPasteboard(name: .drag)
            let first = (pasteboard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL])?.first
            reply(first?.lastPathComponent == (body["name"] as? String) ? first?.path : "", nil)
        case "copy":
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(body["text"] as? String ?? "", forType: .string)
            reply(true, nil)
        case "open", "reveal":
            guard path.hasPrefix("/"), !path.utf8.contains(0) else { reply(nil, "invalid-path"); return }
            let url = URL(fileURLWithPath: path)
            if method == "reveal" { NSWorkspace.shared.activateFileViewerSelecting([url]); reply(true, nil) }
            else { reply(NSWorkspace.shared.open(url) ? "" : "open-failed", nil) }
        case "diskAccess":
            NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles")!)
            reply(true, nil)
        case "cancel":
            scanner.cancel(scanId)
            // A scan may still be resolving its root on the queue.
            queue.async { [scanner] in scanner.cancel(scanId) }
            reply(true, nil)
        case "cleanup":
            guard !cleaning, !smoke, let paths = body["paths"] as? [String], let mode = body["mode"] as? String else {
                reply(nil, "unavailable")
                return
            }
            cleaning = true
            queue.async { [files] in
                let result = try? files.cleanup(paths, mode: mode) { n in
                    DispatchQueue.main.async {
                        self.view.evaluateJavaScript("dispatchEvent(new CustomEvent('dustmap-progress',{detail:\(n)}))", completionHandler: nil)
                    }
                }
                DispatchQueue.main.async {
                    self.cleaning = false
                    reply(result, result == nil ? "operation-failed" : nil)
                }
            }
        default:
            queue.async { [scanner, files] in
                do {
                    let value: Any
                    switch method {
                    case "drives": value = try files.drives()
                    case "space": value = try files.space(path)
                    case "scan": value = try scanner.begin(scanId, path: path, files: files)
                    case "read": value = try scanner.next(scanId)
                    default: throw CocoaError(.featureUnsupported)
                    }
                    DispatchQueue.main.async { reply(value, nil) }
                } catch {
                    DispatchQueue.main.async {
                        if self.smoke { print("WKWebView native operation failed") }
                        reply(nil, "operation-failed")
                    }
                }
            }
        }
    }
}
