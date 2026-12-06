import AppKit
import SwiftUI
import UsageBarCore

final class AppDelegate: NSObject, NSApplicationDelegate {
    func applicationDidFinishLaunching(_ notification: Notification) {
        // Keep the app out of the Dock even when run directly via `swift run`.
        NSApp.setActivationPolicy(.accessory)
    }
}

@main
struct UsageBarApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @StateObject private var store = UsageStore()

    var body: some Scene {
        MenuBarExtra {
            UsagePopoverView(store: store)
        } label: {
            menuBarLabel
        }
        .menuBarExtraStyle(.window)
    }

    @ViewBuilder
    private var menuBarLabel: some View {
        let icon = MenuBarIconRenderer.image(
            chatgpt: store.chatgpt,
            antigravity: store.antigravity,
            iconOnly: store.menuBarStyle == .iconOnly
        )
        HStack(spacing: 5) {
            Image(nsImage: icon)
            if let text = store.menuBarText {
                Text(text)
                    .monospacedDigit()
            }
        }
        .accessibilityLabel(accessibilitySummary)
    }

    private var accessibilitySummary: String {
        let gpt = store.chatgpt.headlineRemainingPercent.map { "\($0)% remaining" } ?? "unavailable"
        let agy = store.antigravity.headlineRemainingPercent.map { "\($0)% remaining" } ?? "unavailable"
        return "UsageBar: ChatGPT \(gpt), Antigravity \(agy)"
    }
}
