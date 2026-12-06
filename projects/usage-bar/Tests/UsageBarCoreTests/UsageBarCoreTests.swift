import Foundation
import UsageBarCore

#if canImport(Testing) && !DIRECT_TEST_RUNNER
import Testing

@Test func usageBarCoreAllTests() throws {
    try UsageBarCoreTestSuite.runAll()
}
#endif

enum TestFailure: Error, CustomStringConvertible {
    case failed(String)
    var description: String {
        switch self {
        case .failed(let message): return message
        }
    }
}

enum UsageBarCoreTestSuite {
    private static func expect(_ condition: @autoclosure () -> Bool, _ message: String) throws {
        if !condition() {
            throw TestFailure.failed(message)
        }
    }

    private static func expectEqual<T: Equatable>(_ actual: T, _ expected: T, _ label: String) throws {
        if actual != expected {
            throw TestFailure.failed("\(label): expected \(expected), got \(actual)")
        }
    }

    static func runAll() throws {
        let tests: [(String, () throws -> Void)] = [
            ("testCodexParsePrimaryWeeklyAndResetCredits", testCodexParsePrimaryWeeklyAndResetCredits),
            ("testCodexParseFiveHourAndWeeklyOrdersFiveHourFirstAndUsesBottleneck", testCodexParseFiveHourAndWeeklyOrdersFiveHourFirstAndUsesBottleneck),
            ("testCodexParseThrowsWhenNoWindowsPresent", testCodexParseThrowsWhenNoWindowsPresent),
            ("testAntigravityParseStructuredJSON", testAntigravityParseStructuredJSON),
            ("testAntigravityParseTSVFallback", testAntigravityParseTSVFallback),
            ("testMenuBarFormattingAndCountdowns", testMenuBarFormattingAndCountdowns),
            ("testBinaryLocatorFindsT3ActiveAntigravityRelease", testBinaryLocatorFindsT3ActiveAntigravityRelease)
        ]

        for (name, body) in tests {
            try body()
            print("PASS \(name)")
        }
        print("All \(tests.count) tests passed.")
    }

    static func testCodexParsePrimaryWeeklyAndResetCredits() throws {
        let account: [String: Any] = [
            "account": [
                "type": "chatgpt",
                "email": "user@example.com",
                "planType": "pro"
            ]
        ]
        let rateLimits: [String: Any] = [
            "rateLimits": [
                "limitId": "codex",
                "primary": [
                    "usedPercent": 11,
                    "windowDurationMins": 10080,
                    "resetsAt": 1796888471
                ],
                "planType": "pro"
            ],
            "rateLimitResetCredits": [
                "availableCount": 2,
                "credits": [
                    ["expiresAt": 1797115115],
                    ["expiresAt": 1798265590]
                ]
            ]
        ]

        let snapshot = try CodexUsageProvider.parse(
            accountResult: account,
            rateLimitsResult: rateLimits,
            fetchedAt: Date(timeIntervalSince1970: 1796000000)
        )

        try expectEqual(snapshot.provider, .chatgpt, "provider")
        try expectEqual(snapshot.accountLabel, "user@example.com", "accountLabel")
        try expectEqual(snapshot.planBadge, "Pro", "planBadge")
        try expectEqual(snapshot.headlineRemainingPercent, 89, "headlineRemainingPercent")
        try expectEqual(snapshot.health, .healthy, "health")
        try expectEqual(snapshot.groups.count, 1, "group count")
        try expectEqual(snapshot.groups[0].windows.count, 1, "window count")
        try expectEqual(snapshot.groups[0].windows[0].label, "Weekly", "window label")
        try expectEqual(snapshot.groups[0].windows[0].roundedPercent, 89, "roundedPercent")
        try expectEqual(snapshot.resetCredits?.availableCount, 2, "resetCredits count")
        try expectEqual(snapshot.resetCredits?.nextExpiresAt, Date(timeIntervalSince1970: 1797115115), "nextExpiresAt")
    }

    static func testCodexParseFiveHourAndWeeklyOrdersFiveHourFirstAndUsesBottleneck() throws {
        let rateLimits: [String: Any] = [
            "rateLimits": [
                "limitId": "codex",
                "primary": [
                    "usedPercent": 20,
                    "windowDurationMins": 10080,
                    "resetsAt": 1796888471
                ],
                "secondary": [
                    "usedPercent": 85,
                    "windowDurationMins": 300,
                    "resetsAt": 1796540000
                ],
                "planType": "plus"
            ]
        ]

        let snapshot = try CodexUsageProvider.parse(accountResult: nil, rateLimitsResult: rateLimits)

        try expectEqual(snapshot.planBadge, "Plus", "planBadge")
        try expectEqual(snapshot.groups[0].windows.map(\.label), ["5-Hour", "Weekly"], "window order")
        try expectEqual(snapshot.headlineRemainingPercent, 15, "bottleneck remaining")
        try expectEqual(snapshot.health, .critical, "health")
    }

    static func testCodexParseThrowsWhenNoWindowsPresent() throws {
        var didThrow = false
        do {
            _ = try CodexUsageProvider.parse(accountResult: nil, rateLimitsResult: [:])
        } catch {
            didThrow = true
        }
        try expect(didThrow, "expected CodexUsageProvider.parse to throw on empty payload")
    }

    static func testAntigravityParseStructuredJSON() throws {
        let raw = """
        spinner noise{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[{"name":"Gemini Models","description":"Models within this group: Gemini 4 Neon, Gemini 4 Carbon","buckets":[{"id":"gemini-weekly","name":"Weekly Limit Remaining","window":"weekly","remaining_fraction":0.9312,"reset_time":"2026-12-12T21:55:38Z"},{"id":"gemini-5h","name":"Five Hour Limit Remaining","window":"5h","remaining_fraction":0.9098,"reset_time":"2026-12-06T08:59:28Z"}]},{"name":"Claude and GPT models","description":"Models within this group: Claude Opus 5.5","buckets":[{"id":"3p-weekly","name":"Weekly Limit Remaining","window":"weekly","remaining_fraction":1,"reset_time":"1970-01-01T00:00:00Z"},{"id":"3p-5h","name":"Five Hour Limit Remaining","window":"5h","remaining_fraction":1,"reset_time":"1970-01-01T00:00:00Z"}]}]}}}
        """

        let snapshot = try AntigravityUsageProvider.parse(outputData: Data(raw.utf8))

        try expectEqual(snapshot.provider, .antigravity, "provider")
        try expectEqual(snapshot.groups.count, 2, "group count")
        try expectEqual(snapshot.groups[0].name, "Gemini Models", "first group name")
        try expectEqual(snapshot.groups[0].subtitle, "Gemini 4 Neon, Gemini 4 Carbon", "first group subtitle")
        try expectEqual(snapshot.groups[0].windows.map(\.label), ["5-Hour", "Weekly"], "window order")
        try expectEqual(snapshot.groups[0].windows[0].roundedPercent, 91, "5h rounded")
        try expect(snapshot.groups[0].windows[0].resetsAt != nil, "5h reset date present")
        try expectEqual(snapshot.groups[1].name, "Claude & GPT", "second group name")
        try expect(snapshot.groups[1].windows[0].resetsAt == nil, "1970 sentinel should be ignored")
        try expectEqual(snapshot.headlineRemainingPercent, 91, "headline remaining")
        try expectEqual(snapshot.health, .healthy, "health")
    }

    static func testAntigravityParseTSVFallback() throws {
        let raw = """
        {"status":"SUCCESS","response":"Gemini Models\\tWeekly Limit Remaining\\t64%\\t2026-12-12T21:55:38Z\\nGemini Models\\tFive Hour Limit Remaining\\t42%\\t2026-12-06T08:59:28Z\\n"}
        """
        let snapshot = try AntigravityUsageProvider.parse(outputData: Data(raw.utf8))

        try expectEqual(snapshot.groups.count, 1, "group count")
        try expectEqual(snapshot.groups[0].windows.map(\.label), ["5-Hour", "Weekly"], "window order")
        try expectEqual(snapshot.headlineRemainingPercent, 42, "headline remaining")
        try expectEqual(snapshot.health, .warning, "health")
    }

    static func testMenuBarFormattingAndCountdowns() throws {
        let gpt = ProviderState.loaded(
            ProviderSnapshot(
                provider: .chatgpt,
                groups: [QuotaGroup(id: "g", name: "Sub", windows: [QuotaWindow(id: "w", label: "Weekly", remainingPercent: 89)])]
            )
        )
        let agy = ProviderState.loaded(
            ProviderSnapshot(
                provider: .antigravity,
                groups: [QuotaGroup(id: "a", name: "Gemini", windows: [QuotaWindow(id: "5h", label: "5-Hour", remainingPercent: 91)])]
            )
        )

        try expectEqual(UsageFormatting.menuBarText(chatgpt: gpt, antigravity: agy, style: .compact), "GPT 89% · AGY 91%", "compact")
        try expectEqual(UsageFormatting.menuBarText(chatgpt: gpt, antigravity: agy, style: .minimal), "89% · 91%", "minimal")
        try expectEqual(UsageFormatting.menuBarText(chatgpt: gpt, antigravity: agy, style: .iconOnly), nil, "iconOnly")
        try expectEqual(UsageFormatting.menuBarText(chatgpt: .loading, antigravity: .error("err", lastSnapshot: nil), style: .compact), "GPT … · AGY —", "loading/error")

        let now = Date(timeIntervalSince1970: 1_700_000_000)
        try expectEqual(UsageFormatting.relativeReset(from: now, to: now.addingTimeInterval(2 * 3600 + 48 * 60)), "in 2h 48m", "hours+mins")
        try expectEqual(UsageFormatting.relativeReset(from: now, to: now.addingTimeInterval(6 * 86400 + 15 * 3600)), "in 6d 15h", "days+hours")
        try expectEqual(UsageFormatting.relativeReset(from: now, to: now.addingTimeInterval(10)), "resetting", "imminent")
    }

    static func testBinaryLocatorFindsT3ActiveAntigravityRelease() throws {
        let tempHome = FileManager.default.temporaryDirectory
            .appendingPathComponent("UsageBar-home-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: tempHome) }

        #if arch(arm64)
        let arch = "darwin-arm64"
        #else
        let arch = "darwin-x64"
        #endif

        let releaseID = "abc123"
        let archDir = tempHome.appendingPathComponent(".t3/tools/antigravity-acp/\(arch)", isDirectory: true)
        let versionDir = archDir.appendingPathComponent("versions/\(releaseID)", isDirectory: true)
        try FileManager.default.createDirectory(at: versionDir, withIntermediateDirectories: true)

        let activeJSON = Data("{\"releaseId\":\"\(releaseID)\"}".utf8)
        try activeJSON.write(to: archDir.appendingPathComponent("active.json"))

        let binURL = versionDir.appendingPathComponent("antigravity")
        try Data("#!/bin/sh\nexit 0\n".utf8).write(to: binURL)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: binURL.path)

        let resolved = BinaryLocator.findAntigravity(environment: [:], homeDirectory: tempHome.path)
        try expectEqual(resolved, binURL.path, "resolved active release")
    }
}

#if DIRECT_TEST_RUNNER
@main
struct DirectTestRunner {
    static func main() {
        do {
            try UsageBarCoreTestSuite.runAll()
        } catch {
            fputs("FAIL: \(error)\n", stderr)
            exit(1)
        }
    }
}
#endif
