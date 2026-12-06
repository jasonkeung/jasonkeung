import Foundation

public enum ProviderID: String, CaseIterable, Identifiable, Sendable {
    case chatgpt
    case antigravity

    public var id: String { rawValue }

    public var shortName: String {
        switch self {
        case .chatgpt: return "GPT"
        case .antigravity: return "AGY"
        }
    }

    public var displayName: String {
        switch self {
        case .chatgpt: return "ChatGPT"
        case .antigravity: return "Antigravity"
        }
    }
}

public enum HealthLevel: Equatable, Hashable, Sendable {
    case healthy
    case warning
    case critical
    case unknown

    public static func from(remainingPercent: Double?) -> HealthLevel {
        guard let remainingPercent else { return .unknown }
        if remainingPercent >= 50 { return .healthy }
        if remainingPercent >= 20 { return .warning }
        return .critical
    }
}

public struct QuotaWindow: Identifiable, Equatable, Sendable {
    public let id: String
    public let label: String
    public let remainingPercent: Double
    public let resetsAt: Date?
    public let detail: String?

    public init(
        id: String,
        label: String,
        remainingPercent: Double,
        resetsAt: Date? = nil,
        detail: String? = nil
    ) {
        self.id = id
        self.label = label
        self.remainingPercent = max(0, min(100, remainingPercent))
        self.resetsAt = resetsAt
        self.detail = detail
    }

    public var roundedPercent: Int {
        Int(remainingPercent.rounded())
    }

    public var health: HealthLevel {
        HealthLevel.from(remainingPercent: remainingPercent)
    }
}

public struct QuotaGroup: Identifiable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let subtitle: String?
    public let windows: [QuotaWindow]

    public init(id: String, name: String, subtitle: String? = nil, windows: [QuotaWindow]) {
        self.id = id
        self.name = name
        self.subtitle = subtitle
        self.windows = windows
    }

    public var lowestRemainingWindow: QuotaWindow? {
        windows.min(by: { $0.remainingPercent < $1.remainingPercent })
    }
}

public struct ResetCreditSummary: Equatable, Sendable {
    public let availableCount: Int
    public let nextExpiresAt: Date?

    public init(availableCount: Int, nextExpiresAt: Date? = nil) {
        self.availableCount = availableCount
        self.nextExpiresAt = nextExpiresAt
    }
}

public struct ProviderSnapshot: Equatable, Sendable {
    public let provider: ProviderID
    public let accountLabel: String?
    public let planBadge: String?
    public let groups: [QuotaGroup]
    public let resetCredits: ResetCreditSummary?
    public let fetchedAt: Date

    public init(
        provider: ProviderID,
        accountLabel: String? = nil,
        planBadge: String? = nil,
        groups: [QuotaGroup],
        resetCredits: ResetCreditSummary? = nil,
        fetchedAt: Date = Date()
    ) {
        self.provider = provider
        self.accountLabel = accountLabel
        self.planBadge = planBadge
        self.groups = groups
        self.resetCredits = resetCredits
        self.fetchedAt = fetchedAt
    }

    public var allWindows: [QuotaWindow] {
        groups.flatMap(\.windows)
    }

    /// Returns the tightest (lowest remaining) quota window across all groups.
    public var bottleneckWindow: QuotaWindow? {
        allWindows.min(by: { $0.remainingPercent < $1.remainingPercent })
    }

    public var headlineRemainingPercent: Int? {
        bottleneckWindow?.roundedPercent
    }

    public var health: HealthLevel {
        HealthLevel.from(remainingPercent: bottleneckWindow?.remainingPercent)
    }
}

public enum ProviderState: Equatable, Sendable {
    case loading
    case loaded(ProviderSnapshot)
    case error(String, lastSnapshot: ProviderSnapshot?)

    public var snapshot: ProviderSnapshot? {
        switch self {
        case .loading:
            return nil
        case .loaded(let snapshot):
            return snapshot
        case .error(_, let lastSnapshot):
            return lastSnapshot
        }
    }

    public var errorMessage: String? {
        if case .error(let message, _) = self {
            return message
        }
        return nil
    }

    public var headlineRemainingPercent: Int? {
        snapshot?.headlineRemainingPercent
    }

    public var health: HealthLevel {
        snapshot?.health ?? .unknown
    }
}

public enum MenuBarStyle: String, CaseIterable, Identifiable, Sendable {
    case compact
    case minimal
    case iconOnly

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .compact: return "Labels & %"
        case .minimal: return "Numbers Only"
        case .iconOnly: return "Meters Only"
        }
    }
}

public enum UsageFormatting {
    public static func menuBarText(
        chatgpt: ProviderState,
        antigravity: ProviderState,
        style: MenuBarStyle
    ) -> String? {
        switch style {
        case .iconOnly:
            return nil
        case .compact:
            let gpt = formattedValue(for: chatgpt)
            let agy = formattedValue(for: antigravity)
            return "GPT \(gpt) · AGY \(agy)"
        case .minimal:
            let gpt = formattedValue(for: chatgpt)
            let agy = formattedValue(for: antigravity)
            return "\(gpt) · \(agy)"
        }
    }

    private static func formattedValue(for state: ProviderState) -> String {
        if let pct = state.headlineRemainingPercent {
            return "\(pct)%"
        }
        switch state {
        case .loading:
            return "…"
        case .error:
            return "—"
        case .loaded:
            return "—"
        }
    }

    public static func windowLabel(minutes: Int) -> String {
        if minutes <= 0 { return "Limit" }
        if minutes == 10_080 { return "Weekly" }
        if minutes == 1_440 { return "Daily" }
        if minutes % 1_440 == 0 {
            return "\(minutes / 1_440)-Day"
        }
        if minutes % 60 == 0 {
            return "\(minutes / 60)-Hour"
        }
        return "\(minutes)m"
    }

    public static func relativeReset(from now: Date, to resetsAt: Date) -> String {
        let delta = Int(resetsAt.timeIntervalSince(now))
        if delta <= 30 {
            return "resetting"
        }
        let days = delta / 86_400
        let hours = (delta % 86_400) / 3_600
        let minutes = (delta % 3_600) / 60
        if days > 0 {
            return hours > 0 ? "in \(days)d \(hours)h" : "in \(days)d"
        }
        if hours > 0 {
            return minutes > 0 ? "in \(hours)h \(minutes)m" : "in \(hours)h"
        }
        return "in \(max(1, minutes))m"
    }

    public static func shortResetTimestamp(_ date: Date, now: Date = Date(), calendar: Calendar = .current) -> String {
        let formatter = DateFormatter()
        formatter.calendar = calendar
        if calendar.isDate(date, inSameDayAs: now) {
            formatter.dateFormat = "h:mm a"
        } else if date.timeIntervalSince(now) < 6 * 86_400 {
            formatter.dateFormat = "EEE h:mm a"
        } else {
            formatter.dateFormat = "MMM d, h:mm a"
        }
        return formatter.string(from: date)
    }

    public static func relativeUpdated(from updatedAt: Date, to now: Date = Date()) -> String {
        let seconds = max(0, Int(now.timeIntervalSince(updatedAt)))
        if seconds < 45 { return "just now" }
        let minutes = seconds / 60
        if minutes < 60 { return "\(minutes)m ago" }
        let hours = minutes / 60
        return "\(hours)h ago"
    }

    public static func formatPlanBadge(_ rawPlan: String?) -> String? {
        guard let raw = rawPlan?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
            return nil
        }
        switch raw.lowercased() {
        case "pro": return "Pro"
        case "plus": return "Plus"
        case "team": return "Team"
        case "enterprise": return "Enterprise"
        case "free": return "Free"
        case "go": return "Go"
        default:
            return raw.prefix(1).uppercased() + raw.dropFirst()
        }
    }
}
