import Foundation

/// Verzeichnis einer Spielversion: welche Datei liegt in welchem Paket an welcher Stelle.
/// Erzeugt von scripts/pack.mjs.
struct Manifest {
    struct Entry {
        let hash: String
        let pack: Int
        let offset: Int
        let storedLength: Int
        let size: Int
    }

    struct Pack {
        let size: Int
        let sha256: String
    }

    static let supportedFormat = 1

    let content: Int
    let game: String
    let commit: String
    let packs: [Int: Pack]
    let files: [String: Entry]

    init(json: Data) throws {
        guard let root = try JSONSerialization.jsonObject(with: json) as? [String: Any],
              root["format"] as? Int == Manifest.supportedFormat,
              let content = root["content"] as? Int,
              let rawFiles = root["files"] as? [String: [Any]]
        else { throw ContentError.invalidManifest }

        self.content = content
        game = root["game"] as? String ?? "?"
        commit = root["commit"] as? String ?? ""

        var packs: [Int: Pack] = [:]
        for (key, value) in root["packs"] as? [String: [String: Any]] ?? [:] {
            guard let id = Int(key), let size = value["size"] as? Int, let sha = value["sha256"] as? String
            else { throw ContentError.invalidManifest }
            packs[id] = Pack(size: size, sha256: sha)
        }
        self.packs = packs

        var files: [String: Entry] = [:]
        files.reserveCapacity(rawFiles.count)
        for (path, v) in rawFiles {
            guard v.count == 5, let hash = v[0] as? String, let pack = v[1] as? Int, let offset = v[2] as? Int,
                  let stored = v[3] as? Int, let size = v[4] as? Int, offset >= 0, stored >= 0, size >= 0
            else { throw ContentError.invalidManifest }
            files[path] = Entry(hash: hash, pack: pack, offset: offset, storedLength: stored, size: size)
        }
        guard files["index.html"] != nil else { throw ContentError.invalidManifest }
        self.files = files
    }
}

enum ContentError: LocalizedError {
    case invalidManifest
    case checksum(String)
    case incomplete(String)
    case http(Int)
    case appTooOld

    var errorDescription: String? {
        switch self {
        case .invalidManifest: return "Das Spielverzeichnis ist beschädigt."
        case let .checksum(name): return "Prüfsumme von \(name) stimmt nicht."
        case let .incomplete(path): return "Die Datei \(path) fehlt im Update."
        case let .http(code): return "Der Server antwortet mit Fehler \(code)."
        case .appTooOld: return "Für diese Spielversion brauchst du eine neuere App-Version."
        }
    }
}

/// Eine lesbare Spielversion: Verzeichnis + die dazugehoerigen Pakete (eingebautes und nachgeladene).
/// Unveraenderlich, daher von mehreren Threads gleichzeitig lesbar.
final class GameContent: @unchecked Sendable {
    let manifest: Manifest
    private let base: BaseContent
    private let packs: [Int: Data]

    init(manifest: Manifest, base: BaseContent, packs: [Int: Data]) {
        self.manifest = manifest
        self.base = base
        self.packs = packs
    }

    func has(_ entry: Manifest.Entry) -> Bool {
        if let pack = packs[entry.pack] { return entry.offset + entry.storedLength <= pack.count }
        return base.byHash[entry.hash] != nil
    }

    func data(for path: String) throws -> Data? {
        guard let entry = manifest.files[path] else { return nil }
        if let pack = packs[entry.pack] { return try GameContent.read(entry, from: pack) }
        guard let inBase = base.byHash[entry.hash] else { throw ContentError.incomplete(path) }
        return try GameContent.read(inBase, from: base.data)
    }

    private static func read(_ entry: Manifest.Entry, from pack: Data) throws -> Data {
        let start = pack.startIndex + entry.offset
        let end = start + entry.storedLength
        guard end <= pack.endIndex else { throw ContentError.incomplete(entry.hash) }
        let stored = pack.subdata(in: start..<end)
        if entry.storedLength == entry.size { return stored }
        return try (stored as NSData).decompressed(using: .zlib) as Data
    }
}

/// Das mit der App gelieferte Spiel (base.bin). Wird nur eingeblendet (mmap), nicht in den Speicher geladen.
final class BaseContent: @unchecked Sendable {
    let manifest: Manifest
    let data: Data
    let byHash: [String: Manifest.Entry]

    init() throws {
        guard let manifestURL = Bundle.main.url(forResource: "base-manifest", withExtension: "json"),
              let dataURL = Bundle.main.url(forResource: "base", withExtension: "bin")
        else { throw ContentError.invalidManifest }
        manifest = try Manifest(json: Data(contentsOf: manifestURL))
        data = try Data(contentsOf: dataURL, options: .alwaysMapped)
        var byHash: [String: Manifest.Entry] = [:]
        byHash.reserveCapacity(manifest.files.count)
        for entry in manifest.files.values { byHash[entry.hash] = entry }
        self.byHash = byHash
    }
}

/// Verwaltet, welche Spielversion laeuft: eingebaut oder nachgeladen, mit Rueckfall,
/// falls eine nachgeladene Version nicht startet.
@MainActor
final class ContentStore {
    private enum Key {
        static let active = "content.active"
        static let previous = "content.previous"
        static let confirmed = "content.confirmed"
        static let attempts = "content.attempts"
        static let bad = "content.bad"
    }

    private static let maxAttempts = 3

    let base: BaseContent
    private(set) var current: GameContent
    let directory: URL
    private let defaults = UserDefaults.standard

    init() throws {
        base = try BaseContent()
        current = GameContent(manifest: base.manifest, base: base, packs: [:])
        var dir = try FileManager.default
            .url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            .appendingPathComponent("Spieldaten", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true // laesst sich jederzeit neu laden
        try? dir.setResourceValues(values)
        directory = dir
        activateStored()
    }

    func manifestURL(_ content: Int) -> URL { directory.appendingPathComponent("manifest-\(content).json") }
    func packURL(_ pack: Int) -> URL { directory.appendingPathComponent("pack-\(pack).bin") }

    var isConfirmed: Bool {
        current.manifest.content == base.manifest.content || defaults.integer(forKey: Key.confirmed) == current.manifest.content
    }

    func isBad(_ content: Int) -> Bool {
        (defaults.array(forKey: Key.bad) as? [Int] ?? []).contains(content)
    }

    /// Spielversion von der Platte zusammensetzen. Wirft, wenn etwas fehlt.
    func load(_ content: Int) throws -> GameContent {
        let manifest = try Manifest(json: Data(contentsOf: manifestURL(content)))
        var packs: [Int: Data] = [:]
        for (id, info) in manifest.packs {
            guard let data = try? Data(contentsOf: packURL(id), options: .alwaysMapped), data.count == info.size else { continue }
            packs[id] = data
        }
        let result = GameContent(manifest: manifest, base: base, packs: packs)
        for (path, entry) in manifest.files where !result.has(entry) { throw ContentError.incomplete(path) }
        return result
    }

    private func activateStored() {
        let wanted = defaults.integer(forKey: Key.active)
        // Eine neu installierte App kann ein neueres Spiel mitbringen als das nachgeladene.
        guard wanted > base.manifest.content, !isBad(wanted), let stored = try? load(wanted) else {
            defaults.removeObject(forKey: Key.active)
            defaults.removeObject(forKey: Key.previous)
            cleanUp()
            return
        }
        current = stored
    }

    /// Fertig geladene Version ab dem naechsten Laden der Spielseite verwenden.
    func activate(_ content: GameContent) {
        defaults.set(isConfirmed ? current.manifest.content : defaults.integer(forKey: Key.previous), forKey: Key.previous)
        defaults.set(content.manifest.content, forKey: Key.active)
        defaults.set(0, forKey: Key.attempts)
        current = content
        cleanUp()
    }

    /// Vor jedem Laden der Spielseite. `false`: diese Version ist zu oft nicht gestartet.
    func registerAttempt() -> Bool {
        guard !isConfirmed else { return true }
        let attempts = defaults.integer(forKey: Key.attempts) + 1
        defaults.set(attempts, forKey: Key.attempts)
        return attempts <= ContentStore.maxAttempts
    }

    func confirm() {
        defaults.set(current.manifest.content, forKey: Key.confirmed)
        defaults.set(0, forKey: Key.attempts)
    }

    /// Aktuelle Version startet nicht: als fehlerhaft merken und zur vorigen zurueck.
    func rollBack() {
        let bad = current.manifest.content
        guard bad != base.manifest.content else { return }
        defaults.set((defaults.array(forKey: Key.bad) as? [Int] ?? []) + [bad], forKey: Key.bad)
        let previous = defaults.integer(forKey: Key.previous)
        if previous > base.manifest.content, previous != bad, let content = try? load(previous) {
            current = content
            defaults.set(previous, forKey: Key.active)
            defaults.set(previous, forKey: Key.confirmed)
        } else {
            current = GameContent(manifest: base.manifest, base: base, packs: [:])
            defaults.removeObject(forKey: Key.active)
        }
        defaults.removeObject(forKey: Key.previous)
        defaults.set(0, forKey: Key.attempts)
        cleanUp()
    }

    /// Dateien loeschen, die weder die aktuelle noch die vorige Version braucht.
    private func cleanUp() {
        var keep = Set<String>()
        for id in [defaults.integer(forKey: Key.active), defaults.integer(forKey: Key.previous)] where id > base.manifest.content {
            guard let data = try? Data(contentsOf: manifestURL(id)), let manifest = try? Manifest(json: data) else { continue }
            keep.insert(manifestURL(id).lastPathComponent)
            for pack in manifest.packs.keys { keep.insert(packURL(pack).lastPathComponent) }
        }
        for file in (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []
        where !keep.contains(file.lastPathComponent) {
            try? FileManager.default.removeItem(at: file)
        }
    }
}
