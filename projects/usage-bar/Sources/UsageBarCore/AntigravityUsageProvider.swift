import Foundation

public struct AntigravityUsageProvider: UsageFetching {
    public let provider: ProviderID = .antigravity
    private let executableOverride: String?

    public init(executableOverride: String? = nil) {
        self.executableOverride = executableOverride
    }

    public func fetch() async throws -> ProviderSnapshot {
        guard let agyPath = executableOverride ?? BinaryLocator.findAntigravity() else {
            throw ProviderFetchError.binaryNotFound("Antigravity CLI not found. Install `agy` or launch T3 Code.")
        }

        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("UsageBar-agy-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let result = try await SubprocessRunner.run(
            executable: agyPath,
            arguments: ["-p", "/usage", "--output-format", "json"],
            environment: BinaryLocator.augmentedEnvironment(extra: [
                "AGY_CLI_DISABLE_AUTO_UPDATE": "true"
            ]),
            workingDirectory: tempDir,
            timeout: 30
        )

        if result.exitCode != 0 {
            let stderr = String(data: result.stderr, encoding: .utf8) ?? ""
            throw SubprocessError.nonZeroExit(result.exitCode, stderr)
        }

        return try Self.parse(outputData: result.stdout, fetchedAt: Date())
    }

    private struct CLIUsageEnvelope: Decodable {
        let status: String?
        let response: String?
        let command: CommandPayload?
    }

    private struct CommandPayload: Decodable {
        let name: String?
        let data: UsageData?
    }

    private struct UsageData: Decodable {
        let groups: [GroupPayload]?
    }

    private struct GroupPayload: Decodable {
        let name: String
        let description: String?
        let buckets: [BucketPayload]
    }

    private struct BucketPayload: Decodable {
        let id: String
        let name: String
        let description: String?
        let window: String?
        let remaining_fraction: Double
        let reset_time: String?
    }

    public static func parse(outputData: Data, fetchedAt: Date = Date()) throws -> ProviderSnapshot {
        let trimmedData = extractJSONPayload(from: outputData)
        guard let envelope = try? JSONDecoder().decode(CLIUsageEnvelope.self, from: trimmedData) else {
            throw ProviderFetchError.malformedResponse("Could not decode Antigravity usage output.")
        }

        if let status = envelope.status, status.uppercased() != "SUCCESS" {
            throw ProviderFetchError.unauthenticated("Antigravity returned status: \(status)")
        }

        var groups: [QuotaGroup] = []
        if let rawGroups = envelope.command?.data?.groups, !rawGroups.isEmpty {
            for rawGroup in rawGroups {
                let windows: [QuotaWindow] = rawGroup.buckets.map { bucket in
                    let label = normalizedWindowLabel(window: bucket.window, fallbackName: bucket.name)
                    return QuotaWindow(
                        id: bucket.id,
                        label: label,
                        remainingPercent: bucket.remaining_fraction * 100.0,
                        resetsAt: parseISO8601(bucket.reset_time),
                        detail: bucket.description
                    )
                }
                .sorted { windowSortRank($0.label) < windowSortRank($1.label) }

                guard !windows.isEmpty else { continue }
                groups.append(
                    QuotaGroup(
                        id: rawGroup.name.lowercased().replacingOccurrences(of: " ", with: "-"),
                        name: cleanGroupName(rawGroup.name),
                        subtitle: cleanGroupSubtitle(rawGroup.description),
                        windows: windows
                    )
                )
            }
        } else if let tsv = envelope.response, !tsv.isEmpty {
            groups = parseTSVFallback(tsv)
        }

        guard !groups.isEmpty else {
            throw ProviderFetchError.unauthenticated("No Antigravity quota groups returned. Sign in with `agy`.")
        }

        return ProviderSnapshot(
            provider: .antigravity,
            accountLabel: "Google Account",
            planBadge: nil,
            groups: groups,
            resetCredits: nil,
            fetchedAt: fetchedAt
        )
    }

    private static func extractJSONPayload(from data: Data) -> Data {
        guard let text = String(data: data, encoding: .utf8) else { return data }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.first == "{" {
            return Data(trimmed.utf8)
        }
        // Handle any leading spinner/control output before the JSON object.
        if let start = trimmed.firstIndex(of: "{"), let end = trimmed.lastIndex(of: "}") {
            return Data(trimmed[start...end].utf8)
        }
        return data
    }

    private static func parseTSVFallback(_ response: String) -> [QuotaGroup] {
        var grouped: [String: [QuotaWindow]] = [:]
        var order: [String] = []
        for rawLine in response.split(whereSeparator: \.isNewline) {
            let cols = rawLine.split(separator: "\t", omittingEmptySubsequences: false).map(String.init)
            guard cols.count >= 3 else { continue }
            let groupName = cleanGroupName(cols[0])
            let bucketName = cols[1]
            let pctString = cols[2].replacingOccurrences(of: "%", with: "").trimmingCharacters(in: .whitespaces)
            guard let pct = Double(pctString) else { continue }
            let resetDate = cols.count >= 4 ? parseISO8601(cols[3]) : nil
            let label = normalizedWindowLabel(window: nil, fallbackName: bucketName)
            let window = QuotaWindow(
                id: "\(groupName)-\(label)".lowercased(),
                label: label,
                remainingPercent: pct,
                resetsAt: resetDate
            )
            if grouped[groupName] == nil {
                order.append(groupName)
            }
            grouped[groupName, default: []].append(window)
        }
        return order.compactMap { name in
            guard let windows = grouped[name], !windows.isEmpty else { return nil }
            let sorted = windows.sorted { windowSortRank($0.label) < windowSortRank($1.label) }
            return QuotaGroup(
                id: name.lowercased().replacingOccurrences(of: " ", with: "-"),
                name: name,
                subtitle: nil,
                windows: sorted
            )
        }
    }

    private static func normalizedWindowLabel(window: String?, fallbackName: String) -> String {
        switch window?.lowercased() {
        case "5h": return "5-Hour"
        case "weekly": return "Weekly"
        case "daily": return "Daily"
        default: break
        }
        let lower = fallbackName.lowercased()
        if lower.contains("five hour") || lower.contains("5-hour") || lower.contains("5h") {
            return "5-Hour"
        }
        if lower.contains("weekly") {
            return "Weekly"
        }
        if lower.contains("daily") {
            return "Daily"
        }
        return fallbackName
            .replacingOccurrences(of: " Limit Remaining", with: "")
            .trimmingCharacters(in: .whitespaces)
    }

    private static func cleanGroupName(_ name: String) -> String {
        if name.caseInsensitiveCompare("Claude and GPT models") == .orderedSame {
            return "Claude & GPT"
        }
        return name
    }

    private static func cleanGroupSubtitle(_ description: String?) -> String? {
        guard let description else { return nil }
        let prefix = "Models within this group: "
        let cleaned = description.hasPrefix(prefix)
            ? String(description.dropFirst(prefix.count))
            : description
        let trimmed = cleaned.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    private static func parseISO8601(_ raw: String?) -> Date? {
        guard let raw = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
            return nil
        }
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let standard = ISO8601DateFormatter()
        standard.formatOptions = [.withInternetDateTime]

        guard let date = fractional.date(from: raw) ?? standard.date(from: raw) else {
            return nil
        }
        // Ignore Unix epoch sentinel (1970-01-01T00:00:00Z) returned for unused 100% buckets.
        if date.timeIntervalSince1970 <= 86_400 {
            return nil
        }
        return date
    }

    private static func windowSortRank(_ label: String) -> Int {
        switch label.lowercased() {
        case "5-hour": return 0
        case "daily": return 1
        case "weekly": return 2
        default: return 3
        }
    }
}
