import Foundation
import WebKit

/// Sicherungen des Offline-Spielstands, im selben Format wie die Desktop-App. Eine dort exportierte
/// Datei laesst sich also hier laden und umgekehrt.
@MainActor
enum Backups {
    private static let keep = 30

    static var directory: URL {
        let dir = Files.documents.appendingPathComponent("Sicherungen", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    static var newest: URL? { all().first }

    private static func all() -> [URL] {
        ((try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? [])
            .filter { $0.lastPathComponent.hasPrefix("save-") && $0.pathExtension == "json" }
            .sorted { $0.lastPathComponent > $1.lastPathComponent }
    }

    /// Spielstand als Datei ablegen. `nil`, wenn es noch keinen gibt.
    @discardableResult
    static func create(from webView: WKWebView, reason: String) async throws -> URL? {
        let result = try await webView.evaluateJavaScript(
            "JSON.stringify(Object.fromEntries(Object.keys(localStorage).map(k => [k, localStorage.getItem(k)])))"
        )
        guard let json = result as? String,
              let entries = try JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: String],
              !entries.isEmpty
        else { return nil }
        let now = ISO8601DateFormatter.string(from: Date(), timeZone: .gmt, formatOptions: [.withInternetDateTime, .withFractionalSeconds])
        let data = try JSONSerialization.data(withJSONObject: ["createdAt": now, "reason": reason, "localStorage": entries])
        let stamp = now.replacingOccurrences(of: ":", with: "-").replacingOccurrences(of: ".", with: "-")
        let file = directory.appendingPathComponent("save-\(stamp)-\(reason).json")
        try data.write(to: file, options: .atomic)
        for old in all().dropFirst(keep) { try? FileManager.default.removeItem(at: old) }
        return file
    }

    static func read(_ file: URL) throws -> [String: String] {
        let scoped = file.startAccessingSecurityScopedResource()
        defer { if scoped { file.stopAccessingSecurityScopedResource() } }
        let root = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any]
        guard let entries = (root?["localStorage"] ?? root as Any) as? [String: String], !entries.isEmpty else {
            throw CocoaError(.fileReadCorruptFile)
        }
        return entries
    }

    static func restore(_ entries: [String: String], into webView: WKWebView) async throws {
        _ = try await webView.callAsyncJavaScript(
            "localStorage.clear(); for (const [k, v] of Object.entries(entries)) localStorage.setItem(k, v);",
            arguments: ["entries": entries],
            contentWorld: .page
        )
    }
}

enum Files {
    static let documents = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
}
