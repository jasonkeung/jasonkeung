import AppKit
import Foundation
import ServiceManagement
import UsageBarCore

@MainActor
final class UsageStore: ObservableObject {
    @Published private(set) var chatgpt: ProviderState = .loading
    @Published private(set) var antigravity: ProviderState = .loading
    @Published private(set) var isRefreshing = false
    @Published private(set) var lastUpdatedAt: Date?
    @Published var launchAtLoginError: String?

    @Published var menuBarStyle: MenuBarStyle {
        didSet {
            defaults.set(menuBarStyle.rawValue, forKey: Keys.menuBarStyle)
        }
    }

    @Published var refreshIntervalMinutes: Int {
        didSet {
            let clamped = Self.supportedIntervals.contains(refreshIntervalMinutes) ? refreshIntervalMinutes : 5
            if clamped != refreshIntervalMinutes {
                refreshIntervalMinutes = clamped
                return
            }
            defaults.set(clamped, forKey: Keys.refreshIntervalMinutes)
            restartAutoRefreshLoop()
        }
    }

    @Published private(set) var launchAtLogin = false

    static let supportedIntervals = [2, 5, 15, 30]

    private enum Keys {
        static let menuBarStyle = "UsageBar.menuBarStyle"
        static let refreshIntervalMinutes = "UsageBar.refreshIntervalMinutes"
    }

    private let defaults: UserDefaults
    private let codexProvider: any UsageFetching
    private let antigravityProvider: any UsageFetching
    private var refreshTask: Task<Void, Never>?
    private var scheduleTask: Task<Void, Never>?
    private var wakeObserver: NSObjectProtocol?

    init(
        defaults: UserDefaults = .standard,
        codexProvider: any UsageFetching = CodexUsageProvider(),
        antigravityProvider: any UsageFetching = AntigravityUsageProvider()
    ) {
        self.defaults = defaults
        self.codexProvider = codexProvider
        self.antigravityProvider = antigravityProvider

        if let savedStyle = defaults.string(forKey: Keys.menuBarStyle),
           let parsedStyle = MenuBarStyle(rawValue: savedStyle) {
            self.menuBarStyle = parsedStyle
        } else {
            self.menuBarStyle = .compact
        }

        let savedInterval = defaults.integer(forKey: Keys.refreshIntervalMinutes)
        self.refreshIntervalMinutes = Self.supportedIntervals.contains(savedInterval) ? savedInterval : 5

        self.launchAtLogin = Self.currentLaunchAtLoginStatus()

        if CommandLine.arguments.contains("--enable-launch-at-login") {
            setLaunchAtLogin(true)
        }

        wakeObserver = NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didWakeNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor in
                self?.refresh()
            }
        }

        refresh()
        restartAutoRefreshLoop()
    }

    deinit {
        refreshTask?.cancel()
        scheduleTask?.cancel()
        if let wakeObserver {
            NSWorkspace.shared.notificationCenter.removeObserver(wakeObserver)
        }
    }

    var menuBarText: String? {
        UsageFormatting.menuBarText(
            chatgpt: chatgpt,
            antigravity: antigravity,
            style: menuBarStyle
        )
    }

    var isRunningFromAppBundle: Bool {
        Bundle.main.bundleURL.pathExtension == "app"
    }

    func refresh() {
        guard !isRefreshing else { return }
        isRefreshing = true

        let prevGPT = chatgpt.snapshot
        let prevAGY = antigravity.snapshot
        let codex = codexProvider
        let agy = antigravityProvider

        refreshTask = Task { [weak self] in
            async let gptState = Self.fetchState(using: codex, previous: prevGPT)
            async let agyState = Self.fetchState(using: agy, previous: prevAGY)

            let (newGPT, newAGY) = await (gptState, agyState)
            guard !Task.isCancelled, let self else { return }
            self.chatgpt = newGPT
            self.antigravity = newAGY
            self.lastUpdatedAt = Date()
            self.isRefreshing = false
        }
    }

    func setLaunchAtLogin(_ enabled: Bool) {
        launchAtLoginError = nil
        guard isRunningFromAppBundle else {
            launchAtLogin = false
            launchAtLoginError = "Bundle and launch UsageBar.app to enable Launch at Login."
            return
        }
        do {
            if enabled {
                try SMAppService.mainApp.register()
            } else {
                try SMAppService.mainApp.unregister()
            }
            launchAtLogin = Self.currentLaunchAtLoginStatus()
        } catch {
            launchAtLogin = Self.currentLaunchAtLoginStatus()
            launchAtLoginError = error.localizedDescription
        }
    }

    private func restartAutoRefreshLoop() {
        scheduleTask?.cancel()
        let seconds = UInt64(max(2, refreshIntervalMinutes) * 60)
        scheduleTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: seconds * 1_000_000_000)
                guard !Task.isCancelled, let self else { break }
                self.refresh()
            }
        }
    }

    private static func fetchState(
        using provider: any UsageFetching,
        previous: ProviderSnapshot?
    ) async -> ProviderState {
        do {
            let snapshot = try await provider.fetch()
            return .loaded(snapshot)
        } catch {
            return .error(error.localizedDescription, lastSnapshot: previous)
        }
    }

    private static func currentLaunchAtLoginStatus() -> Bool {
        guard Bundle.main.bundleURL.pathExtension == "app" else { return false }
        return SMAppService.mainApp.status == .enabled
    }
}
