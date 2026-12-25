import UIKit

enum GameMode: String {
    case offline
    case online
}

/// Schaltet zwischen Startauswahl und Spiel um und stoesst beim Oeffnen die Updates an.
@MainActor
final class RootViewController: UIViewController {
    private enum Key {
        static let mode = "mode"
        static let remember = "remember"
    }

    private var store: ContentStore?
    private var updater: GameUpdater?
    private let autopilot = Autopilot()
    private var child: UIViewController?

    override var childForHomeIndicatorAutoHidden: UIViewController? { child }
    override var childForScreenEdgesDeferringSystemGestures: UIViewController? { child }
    override var prefersStatusBarHidden: Bool { true }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        do {
            let store = try ContentStore()
            self.store = store
            updater = GameUpdater(store: store, source: UpdateSource.current)
        } catch {
            let label = UILabel()
            label.text = "Die Spieldaten fehlen oder sind beschädigt. Bitte installiere die App neu.\n\n\(error.localizedDescription)"
            label.numberOfLines = 0
            label.textColor = .white
            label.textAlignment = .center
            label.frame = view.bounds.insetBy(dx: 32, dy: 32)
            label.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            view.addSubview(label)
            return
        }

        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--smoke-test") {
            Task { await runSmokeTest() }
            return
        }
        #endif

        let defaults = UserDefaults.standard
        if defaults.bool(forKey: Key.remember), let mode = GameMode(rawValue: defaults.string(forKey: Key.mode) ?? "") {
            open(mode)
        } else {
            showLauncher()
        }
        // Wie in der Desktop-App: nur beim Oeffnen nach Updates sehen.
        Task { await updater?.check() }
        Task { await autopilot.updateFromRemote() }
    }

    func showLauncher() {
        guard let updater, let store else { return }
        UserDefaults.standard.set(false, forKey: Key.remember)
        show(LauncherViewController(updater: updater, store: store) { [weak self] mode, remember in
            UserDefaults.standard.set(mode.rawValue, forKey: Key.mode)
            UserDefaults.standard.set(remember, forKey: Key.remember)
            self?.open(mode)
        })
    }

    @discardableResult
    private func open(_ mode: GameMode) -> GameViewController? {
        guard let updater, let store else { return nil }
        // Ein vor dem Spielstart fertig geladenes Update gleich verwenden.
        updater.applyPending()
        let game = GameViewController(mode: mode, store: store, updater: updater, autopilot: autopilot) { [weak self] in
            self?.showLauncher()
        }
        show(game)
        return game
    }

    private func show(_ next: UIViewController) {
        child?.willMove(toParent: nil)
        child?.view.removeFromSuperview()
        child?.removeFromParent()
        addChild(next)
        next.view.frame = view.bounds
        next.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(next.view)
        next.didMove(toParent: self)
        child = next
        setNeedsUpdateOfHomeIndicatorAutoHidden()
        setNeedsUpdateOfScreenEdgesDeferringSystemGestures()
    }

    #if DEBUG
    /// Test im Simulator (scripts/simulator-test.sh): Update laden, Spiel starten, Ergebnis als JSON ablegen.
    private func runSmokeTest() async {
        guard let store, let updater else { return }
        if ProcessInfo.processInfo.environment["LANDSCAPE"] != nil {
            view.window?.windowScene?.requestGeometryUpdate(.iOS(interfaceOrientations: .landscapeRight))
        }
        await updater.check()
        var result: [String: Any] = ["update": String(describing: updater.state)]
        guard let game = open(.offline) else { return }
        let ready = await game.waitUntilReady()
        result["ready"] = ready
        result["content"] = store.current.manifest.content
        result["base"] = store.base.manifest.content
        result["autopilot"] = autopilot.loadedVersion ?? ""
        result.merge(await game.smokeChecks()) { $1 }
        let data = try? JSONSerialization.data(withJSONObject: result, options: [.prettyPrinted, .sortedKeys])
        try? data?.write(to: Files.documents.appendingPathComponent("smoke-result.json"), options: .atomic)
    }
    #endif
}

enum UpdateSource {
    static var current: URL {
        #if DEBUG
        if let test = ProcessInfo.processInfo.environment["UPDATE_URL"], let url = URL(string: test) { return url }
        #endif
        return URL(string: "https://github.com/Bernouillle/pokerogue-ios/releases/download/spieldaten/")!
    }
}
