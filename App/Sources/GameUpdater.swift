import CryptoKit
import Foundation

/// Holt neue Spielversionen aus dem GitHub-Release "spieldaten". Geladen werden nur Pakete mit
/// Dateien, die weder in der App noch in schon geladenen Paketen stecken.
@MainActor
final class GameUpdater {
    enum State: Equatable {
        case idle
        case checking
        case downloading(game: String, fraction: Double)
        case ready(game: String)
        case upToDate
        case failed(String)
    }

    static let changed = Notification.Name("GameUpdater.changed")

    private struct Latest: Decodable {
        struct File: Decodable {
            let name: String
            let sha256: String
        }

        let format: Int
        let content: Int
        let game: String
        let manifest: File
    }

    private let store: ContentStore
    private let source: URL
    private let session: URLSession
    private(set) var pending: GameContent?
    private var running = false

    private(set) var state: State = .idle {
        didSet { NotificationCenter.default.post(name: GameUpdater.changed, object: self) }
    }

    init(store: ContentStore, source: URL) {
        self.store = store
        self.source = source
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 20
        config.timeoutIntervalForResource = 3600
        session = URLSession(configuration: config)
    }

    /// Prueft auf eine neue Spielversion und laedt sie. Danach steht sie in `pending`.
    func check() async {
        guard !running, pending == nil else { return }
        running = true
        defer { running = false }
        state = .checking
        do {
            guard let content = try await fetchNewest() else {
                state = .upToDate
                return
            }
            pending = content
            state = .ready(game: content.manifest.game)
        } catch {
            NSLog("Spiel-Update nicht moeglich: \(error)")
            state = .failed(error.localizedDescription)
        }
    }

    /// Geladene Version aktivieren (danach muss die Spielseite neu geladen werden).
    func applyPending() {
        guard let content = pending else { return }
        pending = nil
        store.activate(content)
        state = .upToDate
    }

    private func fetchNewest() async throws -> GameContent? {
        let latestFile = try await download("latest.json") { _ in }
        defer { try? FileManager.default.removeItem(at: latestFile) }
        let latest = try JSONDecoder().decode(Latest.self, from: Data(contentsOf: latestFile))
        guard latest.content > store.current.manifest.content, !store.isBad(latest.content) else { return nil }
        guard latest.format == Manifest.supportedFormat else { throw ContentError.appTooOld }
        state = .downloading(game: latest.game, fraction: 0)

        let packed = try await download(latest.manifest.name) { _ in }
        defer { try? FileManager.default.removeItem(at: packed) }
        try await verify(packed, sha256: latest.manifest.sha256, name: latest.manifest.name)
        let json = try (Data(contentsOf: packed) as NSData).decompressed(using: .zlib) as Data
        let manifest = try Manifest(json: json)
        guard manifest.content == latest.content else { throw ContentError.invalidManifest }

        let wanted = neededPacks(for: manifest)
        let total = max(1, wanted.reduce(0) { $0 + (manifest.packs[$1]?.size ?? 0) })
        var done = 0
        for id in wanted {
            guard let info = manifest.packs[id] else { throw ContentError.incomplete("pack-\(id).bin") }
            let target = store.packURL(id)
            let finished = done
            let file = try await download("pack-\(id).bin") { [weak self] fraction in
                self?.state = .downloading(
                    game: latest.game,
                    fraction: (Double(finished) + fraction * Double(info.size)) / Double(total)
                )
            }
            do {
                try await verify(file, sha256: info.sha256, name: target.lastPathComponent)
                try? FileManager.default.removeItem(at: target)
                try FileManager.default.moveItem(at: file, to: target)
            } catch {
                try? FileManager.default.removeItem(at: file)
                throw error
            }
            done += info.size
        }
        try json.write(to: store.manifestURL(manifest.content), options: .atomic)
        return try store.load(manifest.content)
    }

    private func neededPacks(for manifest: Manifest) -> [Int] {
        var needed = Set<Int>()
        for entry in manifest.files.values where store.base.byHash[entry.hash] == nil { needed.insert(entry.pack) }
        return needed.filter { id in
            let size = (try? FileManager.default.attributesOfItem(atPath: store.packURL(id).path)[.size]) as? Int
            return size == nil || size != manifest.packs[id]?.size
        }.sorted()
    }

    private func verify(_ file: URL, sha256: String, name: String) async throws {
        let actual = try await Task.detached {
            let data = try Data(contentsOf: file, options: .alwaysMapped)
            return SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        }.value
        guard actual == sha256 else { throw ContentError.checksum(name) }
    }

    private func download(_ name: String, progress: @escaping @MainActor (Double) -> Void) async throws -> URL {
        var request = URLRequest(url: source.appendingPathComponent(name))
        request.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        NSLog("Spiel-Update: lade %@", name)
        var observation: NSKeyValueObservation?
        defer { observation?.invalidate() }
        return try await withCheckedThrowingContinuation { continuation in
            let task = session.downloadTask(with: request) { file, response, error in
                if let error { return continuation.resume(throwing: error) }
                let code = (response as? HTTPURLResponse)?.statusCode ?? 0
                guard let file, code == 200 else { return continuation.resume(throwing: ContentError.http(code)) }
                // Die Datei verschwindet nach diesem Block, daher sofort verschieben.
                let target = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
                do {
                    try FileManager.default.moveItem(at: file, to: target)
                    continuation.resume(returning: target)
                } catch {
                    continuation.resume(throwing: error)
                }
            }
            observation = task.progress.observe(\.fractionCompleted) { value, _ in
                let fraction = value.fractionCompleted
                Task { @MainActor in progress(fraction) }
            }
            task.resume()
        }
    }
}
