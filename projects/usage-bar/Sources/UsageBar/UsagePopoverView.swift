import AppKit
import SwiftUI
import UsageBarCore

struct UsagePopoverView: View {
    @ObservedObject var store: UsageStore
    @State private var showSettings = false

    var body: some View {
        TimelineView(.periodic(from: .now, by: 30)) { context in
            VStack(alignment: .leading, spacing: 12) {
                header(now: context.date)

                ProviderCardView(
                    provider: .chatgpt,
                    state: store.chatgpt,
                    now: context.date
                )

                ProviderCardView(
                    provider: .antigravity,
                    state: store.antigravity,
                    now: context.date
                )

                if showSettings {
                    settingsSection
                }

                Divider()
                footer
            }
            .padding(14)
            .frame(width: 326)
        }
    }

    private func header(now: Date) -> some View {
        HStack(alignment: .center, spacing: 8) {
            VStack(alignment: .leading, spacing: 1) {
                Text("Usage Limits")
                    .font(.system(size: 13, weight: .semibold))
                if let lastUpdatedAt = store.lastUpdatedAt {
                    Text("Updated \(UsageFormatting.relativeUpdated(from: lastUpdatedAt, to: now))")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                } else {
                    Text("Checking subscriptions…")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
            }

            Spacer()

            Button {
                store.refresh()
            } label: {
                if store.isRefreshing {
                    ProgressView()
                        .controlSize(.small)
                        .frame(width: 16, height: 16)
                } else {
                    Image(systemName: "arrow.clockwise")
                        .font(.system(size: 12, weight: .medium))
                        .frame(width: 16, height: 16)
                }
            }
            .buttonStyle(.borderless)
            .help("Refresh usage now (⌘R)")
            .disabled(store.isRefreshing)
            .keyboardShortcut("r", modifiers: .command)

            Button {
                withAnimation(.easeInOut(duration: 0.15)) {
                    showSettings.toggle()
                }
            } label: {
                Image(systemName: showSettings ? "gearshape.fill" : "gearshape")
                    .font(.system(size: 12, weight: .medium))
                    .frame(width: 16, height: 16)
                    .foregroundStyle(showSettings ? Color.accentColor : Color.secondary)
            }
            .buttonStyle(.borderless)
            .help("Preferences")
        }
    }

    private var settingsSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("Menu Bar")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Spacer()
                Picker("", selection: $store.menuBarStyle) {
                    ForEach(MenuBarStyle.allCases) { style in
                        Text(style.title).tag(style)
                    }
                }
                .labelsHidden()
                .pickerStyle(.menu)
                .controlSize(.small)
            }

            HStack {
                Text("Refresh Every")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Spacer()
                Picker("", selection: $store.refreshIntervalMinutes) {
                    ForEach(UsageStore.supportedIntervals, id: \.self) { minutes in
                        Text("\(minutes) min").tag(minutes)
                    }
                }
                .labelsHidden()
                .pickerStyle(.menu)
                .controlSize(.small)
            }

            Toggle(
                isOn: Binding(
                    get: { store.launchAtLogin },
                    set: { store.setLaunchAtLogin($0) }
                )
            ) {
                Text("Launch at Login")
                    .font(.caption)
            }
            .toggleStyle(.switch)
            .controlSize(.mini)

            if let error = store.launchAtLoginError {
                Text(error)
                    .font(.caption2)
                    .foregroundStyle(.orange)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(10)
        .background(
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .fill(.quaternary.opacity(0.45))
        )
    }

    private var footer: some View {
        HStack {
            Button("Refresh") {
                store.refresh()
            }
            .buttonStyle(.borderless)
            .font(.caption)
            .disabled(store.isRefreshing)

            Spacer()

            Button("Quit") {
                NSApplication.shared.terminate(nil)
            }
            .buttonStyle(.borderless)
            .font(.caption)
            .foregroundStyle(.secondary)
            .keyboardShortcut("q", modifiers: .command)
        }
    }
}

private struct ProviderCardView: View {
    let provider: ProviderID
    let state: ProviderState
    let now: Date

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .center, spacing: 6) {
                Circle()
                    .fill(statusColor(for: state.health))
                    .frame(width: 7, height: 7)

                Text(provider.displayName)
                    .font(.system(size: 12.5, weight: .semibold))

                if let badge = state.snapshot?.planBadge {
                    Text(badge)
                        .font(.system(size: 10, weight: .medium))
                        .padding(.horizontal, 5)
                        .padding(.vertical, 1)
                        .background(
                            Capsule().fill(.quaternary)
                        )
                        .foregroundStyle(.secondary)
                }

                Spacer(minLength: 4)

                if let account = state.snapshot?.accountLabel {
                    Text(account)
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
            }

            if let snapshot = state.snapshot {
                VStack(alignment: .leading, spacing: 9) {
                    ForEach(snapshot.groups) { group in
                        GroupSectionView(
                            group: group,
                            showGroupHeader: snapshot.groups.count > 1,
                            now: now
                        )
                    }

                    if let resetCredits = snapshot.resetCredits, resetCredits.availableCount > 0 {
                        HStack(spacing: 4) {
                            Image(systemName: "arrow.counterclockwise.circle")
                                .font(.caption2)
                            let unit = resetCredits.availableCount == 1 ? "full reset" : "full resets"
                            Text("\(resetCredits.availableCount) \(unit) available")
                                .font(.caption2)
                            Spacer()
                        }
                        .foregroundStyle(.secondary)
                    }
                }
            } else if case .loading = state {
                HStack(spacing: 6) {
                    ProgressView()
                        .controlSize(.small)
                    Text("Fetching \(provider.displayName) limits…")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                .padding(.vertical, 4)
            }

            if let errorMessage = state.errorMessage {
                HStack(alignment: .top, spacing: 5) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .font(.caption2)
                        .foregroundStyle(.orange)
                        .padding(.top, 1)
                    Text(errorMessage)
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .padding(10)
        .background(
            RoundedRectangle(cornerRadius: 9, style: .continuous)
                .fill(.quaternary.opacity(0.45))
        )
    }

    private func statusColor(for health: HealthLevel) -> Color {
        switch health {
        case .healthy: return .green
        case .warning: return .orange
        case .critical: return .red
        case .unknown: return .secondary.opacity(0.5)
        }
    }
}

private struct GroupSectionView: View {
    let group: QuotaGroup
    let showGroupHeader: Bool
    let now: Date

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if showGroupHeader {
                HStack(spacing: 4) {
                    Text(group.name)
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(.secondary)
                    if let subtitle = group.subtitle {
                        Image(systemName: "info.circle")
                            .font(.system(size: 10))
                            .foregroundStyle(.tertiary)
                            .help(subtitle)
                    }
                    Spacer()
                }
            }

            ForEach(group.windows) { window in
                QuotaWindowRow(window: window, now: now)
            }
        }
    }
}

private struct QuotaWindowRow: View {
    let window: QuotaWindow
    let now: Date

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(window.label)
                    .font(.caption)
                    .foregroundStyle(.primary)

                Spacer()

                if let resetsAt = window.resetsAt {
                    Text("Resets \(UsageFormatting.relativeReset(from: now, to: resetsAt))")
                        .font(.caption2)
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                        .help("Resets \(UsageFormatting.shortResetTimestamp(resetsAt, now: now))")
                } else if window.roundedPercent >= 100 {
                    Text("Full")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }

                Text("\(window.roundedPercent)%")
                    .font(.system(size: 11.5, weight: .semibold))
                    .monospacedDigit()
                    .foregroundStyle(barColor(for: window.health))
                    .frame(minWidth: 34, alignment: .trailing)
            }

            GeometryReader { proxy in
                let fraction = max(0, min(1, window.remainingPercent / 100.0))
                ZStack(alignment: .leading) {
                    Capsule()
                        .fill(Color.primary.opacity(0.10))
                    Capsule()
                        .fill(barColor(for: window.health))
                        .frame(width: max(fraction > 0 ? 4 : 0, proxy.size.width * fraction))
                }
            }
            .frame(height: 5)
        }
    }

    private func barColor(for health: HealthLevel) -> Color {
        switch health {
        case .healthy: return .green
        case .warning: return .orange
        case .critical: return .red
        case .unknown: return .secondary
        }
    }
}
