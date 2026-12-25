import Foundation
import WebKit

/// Laedt die Autopilot-Datei der Desktop-App ins Offline-Spiel und verwaltet ihre Lerndaten.
@MainActor
final class Autopilot: NSObject, WKScriptMessageHandlerWithReply {
    private static let remote = URL(string: "https://raw.githubusercontent.com/Bernouillle/pokerogue-desktop/main/autopilot/autopilot.js")!
    /// Nur diese Dateien darf das Spielfenster lesen und schreiben.
    private static let allowedFiles: Set<String> = ["lerndaten.json", "netz.json", "netz-puffer.json"]

    private struct Script {
        let code: String
        let version: String
    }

    private(set) var loadedVersion: String?

    private var directory: URL {
        let dir = Files.documents.appendingPathComponent("Autopilot", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    private var downloaded: URL {
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("autopilot.js")
    }

    /// Hoechste @version gewinnt; bei Gleichstand die eigene Datei, dann die heruntergeladene.
    private func newestScript() -> Script? {
        let candidates = [
            directory.appendingPathComponent("autopilot.js"),
            downloaded,
            Bundle.main.url(forResource: "autopilot", withExtension: "js"),
        ]
        var best: Script?
        for case let url? in candidates {
            guard let code = try? String(contentsOf: url, encoding: .utf8), let version = Autopilot.version(of: code) else { continue }
            if best == nil || version.compare(best!.version, options: .numeric) == .orderedDescending {
                best = Script(code: code, version: version)
            }
        }
        return best
    }

    private static func version(of code: String) -> String? {
        guard let match = code.firstMatch(of: #/@version\s+([0-9][0-9A-Za-z.+\-]*)/#) else { return nil }
        return String(match.1)
    }

    func updateFromRemote() async {
        var request = URLRequest(url: Autopilot.remote, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: 20)
        request.setValue("text/plain", forHTTPHeaderField: "Accept")
        guard let (data, response) = try? await URLSession.shared.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200, data.count < 5_000_000,
              let code = String(data: data, encoding: .utf8), code.contains("window.__autopilot"),
              Autopilot.version(of: code) != nil
        else { return }
        try? data.write(to: downloaded, options: .atomic)
    }

    /// Nach jedem Laden der Spielseite, sobald das Spiel bereit ist.
    func inject(into webView: WKWebView) async throws {
        loadedVersion = nil
        guard let script = newestScript() else { return }
        _ = try await webView.evaluateJavaScript(script.code + "\n;0;")
        loadedVersion = try await webView.evaluateJavaScript("window.__autopilot?.version ?? null") as? String
    }

    func isRunning(in webView: WKWebView) async -> Bool {
        (try? await webView.evaluateJavaScript("!!window.__autopilot?.running")) as? Bool ?? false
    }

    func setRunning(_ on: Bool, in webView: WKWebView) async throws {
        _ = try await webView.evaluateJavaScript(on ? "void window.__autopilot.start(); 0" : "window.__autopilot.stop('von Hand'); 0")
    }

    func userContentController(
        _ controller: WKUserContentController,
        didReceive message: WKScriptMessage,
        replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void
    ) {
        guard message.frameInfo.isMainFrame, message.frameInfo.securityOrigin.protocol == GameSchemeHandler.scheme,
              let body = message.body as? [String: Any], let op = body["op"] as? String
        else { return replyHandler(nil, "nicht erlaubt") }
        let raw = body["raw"] as? String ?? ""
        if op == "log" {
            NSLog("[Spiel] %@", raw)
            return replyHandler(nil, nil)
        }
        guard let name = body["name"] as? String, Autopilot.allowedFiles.contains(name) else {
            return replyHandler(nil, "unbekannte Datei")
        }
        let file = directory.appendingPathComponent(name)
        switch op {
        case "load":
            replyHandler(try? String(contentsOf: file, encoding: .utf8), nil)
        case "save":
            let data = Data(raw.utf8)
            guard data.count < 60_000_000, (try? JSONSerialization.jsonObject(with: data)) != nil else { return replyHandler(false, nil) }
            if name == "lerndaten.json" {
                let copy = directory.appendingPathComponent("lerndaten.bak.json")
                try? FileManager.default.removeItem(at: copy)
                try? FileManager.default.copyItem(at: file, to: copy)
            }
            replyHandler((try? data.write(to: file, options: .atomic)) != nil, nil)
        default:
            replyHandler(nil, "unbekannter Befehl")
        }
    }
}
