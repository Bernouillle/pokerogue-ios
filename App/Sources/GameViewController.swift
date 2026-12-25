import UIKit
import UniformTypeIdentifiers
import WebKit

@MainActor
final class GameViewController: UIViewController {
    private static let onlineURL = URL(string: "https://pokerogue.net/")!
    /// Seiten, die im Online-Modus in der App selbst laufen duerfen (Spiel und Anmeldung).
    private static let onlineHosts = ["pokerogue.net", "discord.com", "accounts.google.com"]
    private static let bootTimeout: TimeInterval = {
        #if DEBUG
        if let test = ProcessInfo.processInfo.environment["BOOT_TIMEOUT"].flatMap(TimeInterval.init) { return test }
        #endif
        return 120
    }()
    private static let backupInterval: TimeInterval = 10 * 60

    private let mode: GameMode
    private let store: ContentStore
    private let updater: GameUpdater
    private let autopilot: Autopilot
    private let leave: () -> Void
    private let schemeHandler: GameSchemeHandler
    private var webView: WKWebView!
    private let menuButton = UIButton(type: .system)
    private var bootTask: Task<Bool, Never>?
    private var housekeeping: Task<Void, Never>?
    private var downloads: [ObjectIdentifier: URL] = [:]
    private var offeredUpdate = false

    init(mode: GameMode, store: ContentStore, updater: GameUpdater, autopilot: Autopilot, leave: @escaping () -> Void) {
        self.mode = mode
        self.store = store
        self.updater = updater
        self.autopilot = autopilot
        self.leave = leave
        schemeHandler = GameSchemeHandler(content: store.current)
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override var prefersHomeIndicatorAutoHidden: Bool { false }
    // Wischen am Rand gehoert zuerst dem Spiel (Steuerkreuz liegt am Bildschirmrand).
    override var preferredScreenEdgesDeferringSystemGestures: UIRectEdge { .all }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        setUpWebView()
        setUpMenu()
        NotificationCenter.default.addObserver(self, selector: #selector(updaterChanged), name: GameUpdater.changed, object: updater)
        NotificationCenter.default.addObserver(self, selector: #selector(didEnterBackground), name: UIApplication.didEnterBackgroundNotification, object: nil)
        loadGame()
        if mode == .offline { startHousekeeping() }
    }

    // MARK: Spielseite

    private func setUpWebView() {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        if mode == .offline {
            config.setURLSchemeHandler(schemeHandler, forURLScheme: GameSchemeHandler.scheme)
            config.userContentController.addScriptMessageHandler(autopilot, contentWorld: .page, name: "bridge")
            if let url = Bundle.main.url(forResource: "bridge", withExtension: "js"), let code = try? String(contentsOf: url, encoding: .utf8) {
                config.userContentController.addUserScript(WKUserScript(source: code, injectionTime: .atDocumentStart, forMainFrameOnly: true))
            }
        }
        webView = WKWebView(frame: view.bounds, configuration: config)
        webView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        webView.isOpaque = false
        webView.backgroundColor = .black
        webView.scrollView.backgroundColor = .black
        // Das Spiel haelt selbst Abstand zu Kamera und Rundungen (env(safe-area-inset-*)).
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.scrollView.bounces = false
        webView.scrollView.isScrollEnabled = mode == .online
        webView.allowsLinkPreview = false
        webView.isInspectable = true
        webView.navigationDelegate = self
        webView.uiDelegate = self
        view.addSubview(webView)
    }

    private func loadGame() {
        bootTask?.cancel()
        guard mode == .offline else {
            webView.load(URLRequest(url: GameViewController.onlineURL))
            return
        }
        if !store.registerAttempt() { rollBack() }
        schemeHandler.content = store.current
        webView.load(URLRequest(url: GameSchemeHandler.startURL))
        bootTask = Task { await finishBoot() }
    }

    /// Wartet, bis das Spiel laeuft, und bestaetigt dann die Spielversion. Startet eine nachgeladene
    /// Version nicht, geht es mit der vorigen weiter.
    private func finishBoot() async -> Bool {
        var waited: TimeInterval = 0
        while !Task.isCancelled {
            if await gameIsReady() {
                store.confirm()
                do { try await autopilot.inject(into: webView) } catch { NSLog("Autopilot nicht geladen: \(error)") }
                await offerRestoreIfEmpty()
                return true
            }
            if waited >= GameViewController.bootTimeout {
                guard !store.isConfirmed else { return false }
                rollBack()
                schemeHandler.content = store.current
                webView.load(URLRequest(url: GameSchemeHandler.startURL))
                waited = 0
            }
            try? await Task.sleep(for: .seconds(1))
            // Im Hintergrund haelt iOS das Spiel an; diese Zeit zaehlt nicht.
            if UIApplication.shared.applicationState == .active { waited += 1 }
        }
        return false
    }

    private func gameIsReady() async -> Bool {
        let ready = try? await webView.evaluateJavaScript("!!globalThis.__pokerogue?.game?.scene?.getScene?.('battle')?.ui")
        return ready as? Bool ?? false
    }

    private func rollBack() {
        let broken = store.current.manifest.game
        store.rollBack()
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("--smoke-test") { return }
        #endif
        show("Neue Spielversion startet nicht", "Version \(broken) ließ sich nicht starten. Du spielst weiter mit \(store.current.manifest.game). Dein Spielstand ist unverändert.")
    }

    // MARK: Spielstand

    private func startHousekeeping() {
        housekeeping = Task { [weak self] in
            var elapsed: TimeInterval = 0
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(30))
                guard let self, !Task.isCancelled else { return }
                // Der Autopilot soll weiterspielen, statt dass der Bildschirm ausgeht.
                UIApplication.shared.isIdleTimerDisabled = await self.autopilot.isRunning(in: self.webView)
                if elapsed == 0 || elapsed >= GameViewController.backupInterval {
                    elapsed = 0
                    await self.backUp("auto")
                }
                elapsed += 30
            }
        }
    }

    private func backUp(_ reason: String) async {
        guard mode == .offline else { return }
        do { try await Backups.create(from: webView, reason: reason) } catch { NSLog("Sicherung fehlgeschlagen: \(error)") }
    }

    @objc private func didEnterBackground() {
        var id = UIBackgroundTaskIdentifier.invalid
        let end = {
            guard id != .invalid else { return }
            UIApplication.shared.endBackgroundTask(id)
            id = .invalid
        }
        id = UIApplication.shared.beginBackgroundTask(expirationHandler: end)
        Task {
            await backUp("background")
            end()
        }
    }

    /// iOS darf Webdaten bei Platzmangel loeschen. Dann die letzte Sicherung anbieten.
    private func offerRestoreIfEmpty() async {
        let hasSave = try? await webView.evaluateJavaScript("window.pokerogueDesktop.hadSave") as? Bool
        guard hasSave == false, let newest = Backups.newest, let entries = try? Backups.read(newest),
              entries.keys.contains(where: { $0.hasPrefix("data") || $0.hasPrefix("sessionData") })
        else { return }
        ask("Spielstand wiederherstellen?", "Auf diesem Gerät ist kein Spielstand mehr da, aber es gibt eine Sicherung.", action: "Wiederherstellen") { [weak self] in
            self?.restore(entries)
        }
    }

    private func restore(_ entries: [String: String]) {
        Task {
            do {
                await backUp("before-restore")
                try await Backups.restore(entries, into: webView)
                loadGame()
            } catch {
                show("Laden fehlgeschlagen", error.localizedDescription)
            }
        }
    }

    // MARK: Menue

    private func setUpMenu() {
        menuButton.setImage(UIImage(systemName: "ellipsis"), for: .normal)
        menuButton.tintColor = .white
        menuButton.backgroundColor = UIColor.black.withAlphaComponent(0.45)
        menuButton.layer.cornerRadius = 11
        menuButton.alpha = 0.6
        menuButton.accessibilityLabel = "App-Menü"
        menuButton.showsMenuAsPrimaryAction = true
        menuButton.menu = UIMenu(children: [UIDeferredMenuElement.uncached { [weak self] done in
            Task { @MainActor in done(await self?.menuItems() ?? []) }
        }])
        menuButton.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(menuButton)
        NSLayoutConstraint.activate([
            menuButton.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 2),
            menuButton.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            menuButton.widthAnchor.constraint(equalToConstant: 44),
            menuButton.heightAnchor.constraint(equalToConstant: 22),
        ])
    }

    private func item(_ title: String, _ symbol: String, _ action: @escaping @MainActor () -> Void) -> UIAction {
        UIAction(title: title, image: UIImage(systemName: symbol)) { _ in action() }
    }

    private func menuItems() async -> [UIMenuElement] {
        var items: [UIMenuElement] = []
        if mode == .offline {
            if autopilot.loadedVersion != nil {
                let running = await autopilot.isRunning(in: webView)
                items.append(item(running ? "Autopilot stoppen" : "Autopilot starten", running ? "stop.fill" : "play.fill") { [weak self] in
                    self?.toggleAutopilot(running)
                })
            }
            items.append(UIMenu(title: "Spielstand", image: UIImage(systemName: "externaldrive"), children: [
                item("Sichern und teilen", "square.and.arrow.up") { [weak self] in self?.exportSave() },
                item("Aus Datei laden", "square.and.arrow.down") { [weak self] in self?.importSave() },
            ]))
        }
        if updater.pending != nil {
            items.append(item("Update jetzt verwenden", "arrow.down.circle") { [weak self] in self?.applyUpdate() })
        }
        items.append(item("Neu laden", "arrow.clockwise") { [weak self] in self?.loadGame() })
        items.append(item("Modus wechseln", "arrow.left.arrow.right") { [weak self] in self?.close() })
        items.append(item("Version", "info.circle") { [weak self] in self?.showVersion() })
        return items
    }

    private func toggleAutopilot(_ running: Bool) {
        Task {
            do {
                try await autopilot.setRunning(!running, in: webView)
                UIApplication.shared.isIdleTimerDisabled = !running
            } catch {
                show("Autopilot", error.localizedDescription)
            }
        }
    }

    private func exportSave() {
        Task {
            do {
                guard let file = try await Backups.create(from: webView, reason: "export") else {
                    return show("Noch kein Spielstand", "Spiele zuerst einen Kampf, dann gibt es etwas zu sichern.")
                }
                share(file)
            } catch {
                show("Sichern fehlgeschlagen", error.localizedDescription)
            }
        }
    }

    private func importSave() {
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.json], asCopy: true)
        picker.directoryURL = Backups.directory
        picker.delegate = self
        present(picker, animated: true)
    }

    private func close() {
        Task {
            await backUp("quit")
            bootTask?.cancel()
            housekeeping?.cancel()
            UIApplication.shared.isIdleTimerDisabled = false
            webView.configuration.userContentController.removeAllScriptMessageHandlers()
            webView.stopLoading()
            leave()
        }
    }

    private func showVersion() {
        let app = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?"
        let game = store.current.manifest
        show("PokeRogue für iOS \(app)", "Offline-Spiel: \(game.game) (\(game.commit.prefix(7)))\nAutopilot: \(autopilot.loadedVersion ?? "nicht geladen")\nOnline: immer die aktuelle Version von pokerogue.net\n\nInoffizielles Fanprojekt, Quellcode unter AGPL-3.0:\ngithub.com/Bernouillle/pokerogue-ios")
    }

    // MARK: Update waehrend des Spielens

    @objc private func updaterChanged() {
        guard mode == .offline, case let .ready(game) = updater.state, !offeredUpdate else { return }
        offeredUpdate = true
        ask("Spielversion \(game) ist geladen", "Zum Verwenden wird das Spiel neu geladen. Der Stand der laufenden Welle geht dabei verloren. Sonst ist sie beim nächsten Öffnen aktiv.", action: "Jetzt verwenden") { [weak self] in
            self?.applyUpdate()
        }
    }

    private func applyUpdate() {
        Task {
            await backUp("before-update")
            updater.applyPending()
            loadGame()
        }
    }

    // MARK: Hinweise

    private func show(_ title: String, _ message: String) {
        let alert = UIAlertController(title: title, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default))
        presentOnTop(alert)
    }

    private func ask(_ title: String, _ message: String, action: String, then: @escaping @MainActor () -> Void) {
        let alert = UIAlertController(title: title, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Später", style: .cancel))
        alert.addAction(UIAlertAction(title: action, style: .default) { _ in then() })
        presentOnTop(alert)
    }

    private func presentOnTop(_ controller: UIViewController) {
        var top: UIViewController = self
        while let next = top.presentedViewController, !next.isBeingDismissed { top = next }
        top.present(controller, animated: true)
    }

    private func share(_ file: URL) {
        let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
        sheet.popoverPresentationController?.sourceView = menuButton
        presentOnTop(sheet)
    }

    private func isAllowed(_ url: URL) -> Bool {
        if mode == .offline { return url.scheme == GameSchemeHandler.scheme }
        guard url.scheme == "https", let host = url.host() else { return url.scheme == "about" || url.scheme == "blob" }
        return GameViewController.onlineHosts.contains { host == $0 || host.hasSuffix(".\($0)") }
    }

    #if DEBUG
    func waitUntilReady() async -> Bool { await bootTask?.value ?? false }

    /// Pruefungen fuer scripts/simulator-test.sh.
    func smokeChecks() async -> [String: Any] {
        var result: [String: Any] = [:]
        let page = try? await webView.callAsyncJavaScript(
            """
            const b = window.pokerogueDesktop.autopilot;
            const raw = '{"test":1}';
            const saved = await b.saveFile("netz-puffer.json", raw);
            const audio = await fetch("./audio/ui/select.wav");
            const g = globalThis.__pokerogue.game;
            return {
              bridge: saved === true && (await b.loadFile("netz-puffer.json")) === raw,
              badFile: await b.loadFile("../x").then(() => false, () => true),
              audio: audio.ok && (await audio.arrayBuffer()).byteLength,
              missing: (await fetch("./gibt-es-nicht.png")).status,
              marker: document.documentElement.dataset.updateTest ?? "",
              runs: Number(localStorage.getItem("smokeRuns") ?? 0),
              renderer: g.renderer.type,
              scenes: g.scene.getScenes(true).map(s => s.sys.settings.key),
              touch: document.querySelector("#touchControls").classList.contains("visible"),
            };
            """,
            arguments: [:],
            contentWorld: .page
        )
        result["page"] = page ?? "Fehler"
        _ = try? await webView.evaluateJavaScript("localStorage.setItem('smokeRuns', Number(localStorage.getItem('smokeRuns') ?? 0) + 1); 0")
        do {
            if let file = try await Backups.create(from: webView, reason: "test") {
                let entries = try Backups.read(file)
                try await Backups.restore(entries, into: webView)
                let count = try await webView.evaluateJavaScript("Object.keys(localStorage).length") as? Int
                result["backup"] = !entries.isEmpty && count == entries.count
            }
        } catch {
            result["backup"] = "\(error)"
        }
        return result
    }
    #endif
}

extension GameViewController: WKNavigationDelegate, WKUIDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        if action.shouldPerformDownload { return .download }
        guard let url = action.request.url else { return .cancel }
        // Eingebettete Rahmen (z. B. Anmeldung) nicht stoeren.
        if let frame = action.targetFrame, !frame.isMainFrame { return .allow }
        if isAllowed(url) { return .allow }
        if url.scheme == "https" || url.scheme == "http" { await UIApplication.shared.open(url) }
        return .cancel
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        // iOS beendet die Seite bei Speichermangel; das Spiel hat bis zur letzten Welle gespeichert.
        loadGame()
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        guard mode == .online, (error as NSError).code != NSURLErrorCancelled, (error as NSError).domain == NSURLErrorDomain else { return }
        let alert = UIAlertController(title: "pokerogue.net ist nicht erreichbar", message: error.localizedDescription, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Zur Startauswahl", style: .cancel) { [weak self] _ in self?.close() })
        alert.addAction(UIAlertAction(title: "Erneut versuchen", style: .default) { [weak self] _ in self?.loadGame() })
        presentOnTop(alert)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        // Links mit neuem Fenster (Wiki, Discord ...) im Browser oeffnen, Anmeldung in der App.
        guard let url = action.request.url else { return nil }
        if mode == .online, isAllowed(url) {
            webView.load(action.request)
        } else if url.scheme == "https" || url.scheme == "http" {
            UIApplication.shared.open(url)
        }
        return nil
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor @Sendable () -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
        presentOnTop(alert)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor @Sendable (Bool) -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Abbrechen", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
        presentOnTop(alert)
    }
}

/// "Export Data" im Spiel laedt eine Datei herunter: danach den Teilen-Dialog zeigen.
extension GameViewController: WKDownloadDelegate {
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String) async -> URL? {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let file = dir.appendingPathComponent((suggestedFilename as NSString).lastPathComponent)
        downloads[ObjectIdentifier(download)] = file
        return file
    }

    func downloadDidFinish(_ download: WKDownload) {
        if let file = downloads.removeValue(forKey: ObjectIdentifier(download)) { share(file) }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        downloads.removeValue(forKey: ObjectIdentifier(download))
        show("Export fehlgeschlagen", error.localizedDescription)
    }
}

extension GameViewController: UIDocumentPickerDelegate {
    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard let url = urls.first else { return }
        do {
            let entries = try Backups.read(url)
            ask("Aktuellen Spielstand ersetzen?", "Vorher wird automatisch eine Sicherung des jetzigen Stands angelegt.", action: "Ersetzen") { [weak self] in
                self?.restore(entries)
            }
        } catch {
            show("Kein gültiger Spielstand", "Wähle eine Sicherung aus dieser App oder eine Datei, die du in der Desktop-App über „Spielstand exportieren“ gespeichert hast.")
        }
    }
}
