import Foundation
import WebKit

/// Liefert das Spiel ueber pokerogue://game/ aus. Der feste Ursprung haelt den Spielstand
/// (localStorage) stabil, auch wenn sich die Spielversion aendert.
final class GameSchemeHandler: NSObject, WKURLSchemeHandler {
    nonisolated static let scheme = "pokerogue"
    nonisolated static let startURL = URL(string: "pokerogue://game/index.html")!

    var content: GameContent
    private var active: [ObjectIdentifier: WKURLSchemeTask] = [:]
    private let queue = DispatchQueue(label: "spieldateien", qos: .userInitiated, attributes: .concurrent)

    init(content: GameContent) {
        self.content = content
    }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        let id = ObjectIdentifier(task)
        active[id] = task
        let request = task.request
        let content = content
        queue.async { [weak self] in
            let (response, body) = GameSchemeHandler.respond(to: request, content: content)
            DispatchQueue.main.async {
                // Abgebrochene Anfragen duerfen nicht mehr beantwortet werden.
                guard let self, let task = self.active.removeValue(forKey: id) else { return }
                task.didReceive(response)
                task.didReceive(body)
                task.didFinish()
            }
        }
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
        active.removeValue(forKey: ObjectIdentifier(task))
    }

    nonisolated private static func respond(to request: URLRequest, content: GameContent) -> (HTTPURLResponse, Data) {
        let url = request.url ?? startURL
        var path = url.path(percentEncoded: false)
        while path.hasPrefix("/") { path.removeFirst() }
        if path.isEmpty { path = "index.html" }

        func reply(_ status: Int, _ headers: [String: String], _ body: Data) -> (HTTPURLResponse, Data) {
            var all = headers
            all["Content-Length"] = String(body.count)
            all["Cache-Control"] = "no-cache"
            return (HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: all)!, body)
        }

        let data: Data
        do {
            guard let found = try content.data(for: path) else { return reply(404, ["Content-Type": "text/plain"], Data()) }
            data = found
        } catch {
            NSLog("Spieldatei \(path): \(error)")
            return reply(500, ["Content-Type": "text/plain"], Data())
        }
        var headers = ["Content-Type": mimeType(path), "Accept-Ranges": "bytes"]
        // Videos fragt WebKit stueckweise an.
        if let range = byteRange(request.value(forHTTPHeaderField: "Range"), count: data.count) {
            headers["Content-Range"] = "bytes \(range.lowerBound)-\(range.upperBound - 1)/\(data.count)"
            return reply(206, headers, data.subdata(in: range))
        }
        return reply(200, headers, data)
    }

    nonisolated private static func byteRange(_ header: String?, count: Int) -> Range<Int>? {
        guard let header, header.hasPrefix("bytes="), count > 0 else { return nil }
        let parts = header.dropFirst(6).split(separator: "-", omittingEmptySubsequences: false)
        guard parts.count == 2 else { return nil }
        if parts[0].isEmpty {
            guard let suffix = Int(parts[1]), suffix > 0 else { return nil }
            return max(0, count - suffix)..<count
        }
        guard let start = Int(parts[0]), start >= 0, start < count else { return nil }
        let end = min(Int(parts[1]) ?? count - 1, count - 1)
        return end >= start ? start..<(end + 1) : nil
    }

    nonisolated private static func mimeType(_ path: String) -> String {
        switch (path as NSString).pathExtension.lowercased() {
        case "html": return "text/html; charset=utf-8"
        case "js": return "text/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "json": return "application/json; charset=utf-8"
        case "webmanifest": return "application/manifest+json"
        case "xml": return "application/xml"
        case "png": return "image/png"
        case "ttf": return "font/ttf"
        case "wav": return "audio/wav"
        case "mp3": return "audio/mpeg"
        case "m4a": return "audio/mp4"
        case "mp4": return "video/mp4"
        case "wasm": return "application/wasm"
        default: return "application/octet-stream"
        }
    }
}
