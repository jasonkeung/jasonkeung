import Foundation

public protocol UsageFetching: Sendable {
    var provider: ProviderID { get }
    func fetch() async throws -> ProviderSnapshot
}

public enum ProviderFetchError: LocalizedError, Sendable {
    case binaryNotFound(String)
    case unauthenticated(String)
    case malformedResponse(String)

    public var errorDescription: String? {
        switch self {
        case .binaryNotFound(let message),
             .unauthenticated(let message),
             .malformedResponse(let message):
            return message
        }
    }
}

public struct CodexUsageProvider: UsageFetching {
    public let provider: ProviderID = .chatgpt
    private let executableOverride: String?

    public init(executableOverride: String? = nil) {
        self.executableOverride = executableOverride
    }

    public func fetch() async throws -> ProviderSnapshot {
        guard let codexPath = executableOverride ?? BinaryLocator.findCodex() else {
            throw ProviderFetchError.binaryNotFound("Codex CLI not found. Install Codex CLI and sign in.")
        }

        let requests: [[String: Any]] = [
            [
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": [
                    "clientInfo": [
                        "name": "UsageBar",
                        "version": "0.1.0"
                    ]
                ]
            ],
            [
                "jsonrpc": "2.0",
                "method": "initialized",
                "params": [:]
            ],
            [
                "jsonrpc": "2.0",
                "id": 2,
                "method": "account/read",
                "params": [:]
            ],
            [
                "jsonrpc": "2.0",
                "id": 3,
                "method": "account/rateLimits/read",
                "params": [:]
            ]
        ]

        let responses = try await SubprocessRunner.runJSONRPC(
            executable: codexPath,
            arguments: ["app-server", "--stdio"],
            environment: BinaryLocator.augmentedEnvironment(),
            requests: requests,
            expectedIDs: [2, 3],
            timeout: 15
        )

        guard let rateLimitsEnvelope = responses[3] else {
            throw ProviderFetchError.malformedResponse("No rate limit response from Codex.")
        }
        if let rpcError = rateLimitsEnvelope["error"] as? [String: Any],
           let message = rpcError["message"] as? String {
            throw ProviderFetchError.unauthenticated(message)
        }
        guard let rateLimitsResult = rateLimitsEnvelope["result"] as? [String: Any] else {
            throw ProviderFetchError.malformedResponse("Unexpected Codex rate limit payload.")
        }

        let accountResult = responses[2]?["result"] as? [String: Any]
        return try Self.parse(
            accountResult: accountResult,
            rateLimitsResult: rateLimitsResult,
            fetchedAt: Date()
        )
    }

    public static func parse(
        accountResult: [String: Any]?,
        rateLimitsResult: [String: Any],
        fetchedAt: Date = Date()
    ) throws -> ProviderSnapshot {
        let accountDict = accountResult?["account"] as? [String: Any]
        let email = accountDict?["email"] as? String
        let rateLimits = rateLimitsResult["rateLimits"] as? [String: Any]
        let rawPlan = (accountDict?["planType"] as? String) ?? (rateLimits?["planType"] as? String)
        let planBadge = UsageFormatting.formatPlanBadge(rawPlan)

        var groups: [QuotaGroup] = []

        if let primaryLimit = rateLimits {
            let windows = extractWindows(from: primaryLimit, prefix: "primary")
            if !windows.isEmpty {
                let name = (primaryLimit["limitName"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
                groups.append(
                    QuotaGroup(
                        id: (primaryLimit["limitId"] as? String) ?? "codex",
                        name: (name?.isEmpty == false ? name! : "Subscription Limit"),
                        subtitle: nil,
                        windows: windows
                    )
                )
            }
        }

        if let byID = rateLimitsResult["rateLimitsByLimitId"] as? [String: Any] {
            let primaryID = rateLimits?["limitId"] as? String
            for key in byID.keys.sorted() where key != primaryID {
                guard let entry = byID[key] as? [String: Any] else { continue }
                let windows = extractWindows(from: entry, prefix: key)
                guard !windows.isEmpty else { continue }
                let label = (entry["limitName"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
                groups.append(
                    QuotaGroup(
                        id: key,
                        name: (label?.isEmpty == false ? label! : key.capitalized),
                        subtitle: nil,
                        windows: windows
                    )
                )
            }
        }

        guard !groups.isEmpty else {
            throw ProviderFetchError.unauthenticated("No ChatGPT subscription limits returned. Run `codex login`.")
        }

        var resetCredits: ResetCreditSummary?
        if let resetDict = rateLimitsResult["rateLimitResetCredits"] as? [String: Any],
           let count = intValue(resetDict["availableCount"]),
           count > 0 {
            let credits = (resetDict["credits"] as? [[String: Any]]) ?? []
            let nextExpiry = credits
                .compactMap { epochDate($0["expiresAt"]) }
                .min()
            resetCredits = ResetCreditSummary(availableCount: count, nextExpiresAt: nextExpiry)
        }

        return ProviderSnapshot(
            provider: .chatgpt,
            accountLabel: email,
            planBadge: planBadge,
            groups: groups,
            resetCredits: resetCredits,
            fetchedAt: fetchedAt
        )
    }

    private static func extractWindows(from limitDict: [String: Any], prefix: String) -> [QuotaWindow] {
        var windows: [QuotaWindow] = []
        if let secondary = limitDict["secondary"] as? [String: Any],
           let window = parseWindow(secondary, id: "\(prefix)-secondary") {
            windows.append(window)
        }
        if let primary = limitDict["primary"] as? [String: Any],
           let window = parseWindow(primary, id: "\(prefix)-primary") {
            windows.append(window)
        }
        // Sort shorter rolling windows (e.g. 5-hour) before longer ones (e.g. weekly).
        return windows.sorted { lhs, rhs in
            windowSortRank(lhs.label) < windowSortRank(rhs.label)
        }
    }

    private static func parseWindow(_ dict: [String: Any], id: String) -> QuotaWindow? {
        guard let usedPercent = doubleValue(dict["usedPercent"]) else {
            return nil
        }
        let durationMins = intValue(dict["windowDurationMins"]) ?? 0
        let label = UsageFormatting.windowLabel(minutes: durationMins)
        let resetsAt = epochDate(dict["resetsAt"])
        let remaining = max(0, min(100, 100 - usedPercent))
        return QuotaWindow(
            id: id,
            label: label,
            remainingPercent: remaining,
            resetsAt: resetsAt
        )
    }

    private static func windowSortRank(_ label: String) -> Int {
        let lower = label.lowercased()
        if lower.contains("hour") { return 0 }
        if lower.contains("day") || lower == "daily" { return 1 }
        if lower.contains("week") { return 2 }
        return 3
    }

    private static func doubleValue(_ raw: Any?) -> Double? {
        if let value = raw as? Double { return value }
        if let value = raw as? Int { return Double(value) }
        if let value = raw as? NSNumber { return value.doubleValue }
        return nil
    }

    private static func intValue(_ raw: Any?) -> Int? {
        if let value = raw as? Int { return value }
        if let value = raw as? Double { return Int(value) }
        if let value = raw as? NSNumber { return value.intValue }
        return nil
    }

    private static func epochDate(_ raw: Any?) -> Date? {
        guard let ts = doubleValue(raw), ts > 86_400 else { return nil }
        return Date(timeIntervalSince1970: ts)
    }
}
