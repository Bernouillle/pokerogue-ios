import UIKit

/// Startauswahl Offline/Online, wie in der Desktop-App.
@MainActor
final class LauncherViewController: UIViewController {
    private let updater: GameUpdater
    private let store: ContentStore
    private let choose: (GameMode, Bool) -> Void
    private let remember = UISwitch()
    private let status = UILabel()
    private let progress = UIProgressView(progressViewStyle: .default)
    private let retry = UIButton(configuration: .plain())

    init(updater: GameUpdater, store: ContentStore, choose: @escaping (GameMode, Bool) -> Void) {
        self.updater = updater
        self.store = store
        self.choose = choose
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        overrideUserInterfaceStyle = .dark
        view.backgroundColor = UIColor(named: "LaunchBackground")

        let title = UILabel()
        title.text = "PokeRogue"
        title.font = .preferredFont(forTextStyle: .largeTitle).bold()
        title.textAlignment = .center

        let modes = UIStackView(arrangedSubviews: [
            modeButton("Offline", "Ohne Konto. Der Spielstand liegt nur auf diesem Gerät und wird automatisch gesichert.", .offline),
            modeButton("Online", "Mit deinem Konto von pokerogue.net. Der Spielstand liegt auf dem Server.", .online),
        ])
        modes.axis = .vertical
        modes.spacing = 12

        let rememberLabel = UILabel()
        rememberLabel.text = "Auswahl merken"
        rememberLabel.font = .preferredFont(forTextStyle: .body)
        remember.accessibilityLabel = rememberLabel.text
        let rememberRow = UIStackView(arrangedSubviews: [rememberLabel, UIView(), remember])
        rememberRow.alignment = .center

        status.font = .preferredFont(forTextStyle: .footnote)
        status.textColor = .secondaryLabel
        status.textAlignment = .center
        status.numberOfLines = 0
        retry.configuration?.title = "Erneut prüfen"
        retry.addAction(UIAction { [weak self] _ in Task { await self?.updater.check() } }, for: .primaryActionTriggered)

        let stack = UIStackView(arrangedSubviews: [title, modes, rememberRow, progress, status, retry])
        stack.axis = .vertical
        stack.spacing = 16
        stack.setCustomSpacing(24, after: title)
        stack.translatesAutoresizingMaskIntoConstraints = false

        // Scrollbar, damit im Querformat und bei grosser Schrift alles erreichbar bleibt.
        let scroll = UIScrollView()
        scroll.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(scroll)
        scroll.addSubview(stack)
        let area = scroll.contentLayoutGuide
        let fill = stack.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor, constant: -48)
        fill.priority = .defaultHigh
        let center = stack.centerYAnchor.constraint(equalTo: scroll.frameLayoutGuide.centerYAnchor)
        center.priority = .defaultLow
        NSLayoutConstraint.activate([
            scroll.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            scroll.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
            scroll.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor),
            area.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor),
            stack.topAnchor.constraint(greaterThanOrEqualTo: area.topAnchor, constant: 24),
            stack.bottomAnchor.constraint(lessThanOrEqualTo: area.bottomAnchor, constant: -24),
            stack.centerXAnchor.constraint(equalTo: area.centerXAnchor),
            stack.widthAnchor.constraint(lessThanOrEqualToConstant: 460),
            stack.widthAnchor.constraint(lessThanOrEqualTo: scroll.frameLayoutGuide.widthAnchor, constant: -48),
            fill,
            center,
        ])

        NotificationCenter.default.addObserver(self, selector: #selector(refresh), name: GameUpdater.changed, object: updater)
        refresh()
    }

    private func modeButton(_ title: String, _ detail: String, _ mode: GameMode) -> UIButton {
        var config = UIButton.Configuration.gray()
        config.title = title
        config.subtitle = detail
        config.titlePadding = 4
        config.titleAlignment = .leading
        config.baseForegroundColor = .white
        config.cornerStyle = .large
        config.contentInsets = .init(top: 16, leading: 16, bottom: 16, trailing: 16)
        config.titleTextAttributesTransformer = .init { var a = $0; a.font = .preferredFont(forTextStyle: .headline); return a }
        let button = UIButton(configuration: config)
        button.contentHorizontalAlignment = .leading
        button.addAction(UIAction { [weak self] _ in
            guard let self else { return }
            self.choose(mode, self.remember.isOn)
        }, for: .primaryActionTriggered)
        return button
    }

    @objc private func refresh() {
        // Solange nicht gespielt wird, kann ein fertiges Update sofort aktiv werden.
        if case .ready = updater.state { return updater.applyPending() }
        progress.isHidden = true
        retry.isHidden = true
        let version = "Spielversion \(store.current.manifest.game)"
        switch updater.state {
        case .idle, .ready:
            status.text = version
        case .checking:
            status.text = "\(version). Suche nach Updates …"
        case let .downloading(game, fraction):
            status.text = "Spielversion \(game) wird geladen: \(Int(fraction * 100)) %. Du kannst schon spielen."
            progress.isHidden = false
            progress.progress = Float(fraction)
        case .upToDate:
            status.text = "\(version) ist aktuell."
        case let .failed(reason):
            status.text = "\(version). Update nicht möglich: \(reason)"
            retry.isHidden = false
        }
    }
}

private extension UIFont {
    func bold() -> UIFont {
        fontDescriptor.withSymbolicTraits(.traitBold).map { UIFont(descriptor: $0, size: 0) } ?? self
    }
}
