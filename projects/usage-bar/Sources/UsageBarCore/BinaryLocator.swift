import Foundation

public enum BinaryLocator {
    private struct ActiveRelease: Decodable {
        let releaseId: String
    }

    public static func augmentedEnvironment(
        base: [String: String] = ProcessInfo.processInfo.environment,
        homeDirectory: String = NSHomeDirectory(),
        extra: [String: String] = [:]
    ) -> [String: String] {
        var env = base
        let preferredPaths = [
            "\(homeDirectory)/.local/bin",
            "\(homeDirectory)/.antigravity/bin",
            "/opt/homebrew/bin",
            "/usr/local/bin",
            "/usr/bin",
            "/bin",
            "/usr/sbin",
            "/sbin"
        ]
        let existing = (env["PATH"] ?? "").split(separator: ":").map(String.init)
        var combined: [String] = []
        for entry in preferredPaths + existing where !entry.isEmpty && !combined.contains(entry) {
            combined.append(entry)
        }
        env["PATH"] = combined.joined(separator: ":")
        for (key, value) in extra {
            env[key] = value
        }
        return env
    }

    public static func findCodex(
        environment: [String: String] = ProcessInfo.processInfo.environment,
        homeDirectory: String = NSHomeDirectory(),
        fileManager: FileManager = .default
    ) -> String? {
        if let override = environment["CODEX_CLI_PATH"]?.trimmingCharacters(in: .whitespacesAndNewlines),
           !override.isEmpty {
            return fileManager.isExecutableFile(atPath: override) ? override : nil
        }

        var candidates = [
            "\(homeDirectory)/.local/bin/codex",
            "/opt/homebrew/bin/codex",
            "/usr/local/bin/codex",
            "\(homeDirectory)/.npm-global/bin/codex"
        ]
        candidates.append(contentsOf: nvmBinaries(named: "codex", homeDirectory: homeDirectory, fileManager: fileManager))
        candidates.append(contentsOf: pathCandidates(named: "codex", environment: environment))

        return candidates.first(where: { fileManager.isExecutableFile(atPath: $0) })
    }

    public static func findAntigravity(
        environment: [String: String] = ProcessInfo.processInfo.environment,
        homeDirectory: String = NSHomeDirectory(),
        fileManager: FileManager = .default
    ) -> String? {
        if let override = environment["ANTIGRAVITY_CLI_PATH"]?.trimmingCharacters(in: .whitespacesAndNewlines),
           !override.isEmpty {
            return fileManager.isExecutableFile(atPath: override) ? override : nil
        }

        var candidates: [String] = [
            "\(homeDirectory)/.local/bin/agy",
            "\(homeDirectory)/.local/bin/antigravity",
            "\(homeDirectory)/.antigravity/bin/agy",
            "\(homeDirectory)/.antigravity/bin/antigravity",
            "/opt/homebrew/bin/agy",
            "/opt/homebrew/bin/antigravity",
            "/usr/local/bin/agy",
            "/usr/local/bin/antigravity"
        ]

        candidates.append(contentsOf: pathCandidates(named: "agy", environment: environment))
        candidates.append(contentsOf: pathCandidates(named: "antigravity", environment: environment))
        candidates.append(contentsOf: t3AntigravityCandidates(homeDirectory: homeDirectory, fileManager: fileManager))
        candidates.append(contentsOf: [
            "/Applications/Gemini.app/Contents/Helpers/agy",
            "\(homeDirectory)/Applications/Gemini.app/Contents/Helpers/agy",
            "/Applications/Antigravity.app/Contents/Resources/app/bin/agy",
            "/Applications/Antigravity.app/Contents/Helpers/agy"
        ])

        return candidates.first(where: { fileManager.isExecutableFile(atPath: $0) })
    }

    private static func t3AntigravityCandidates(
        homeDirectory: String,
        fileManager: FileManager
    ) -> [String] {
        #if arch(arm64)
        let archFolders = ["darwin-arm64", "darwin-x64"]
        #else
        let archFolders = ["darwin-x64", "darwin-arm64"]
        #endif

        var results: [String] = []
        let base = "\(homeDirectory)/.t3/tools/antigravity-acp"
        for arch in archFolders {
            let archDir = "\(base)/\(arch)"
            let activePath = "\(archDir)/active.json"
            if let data = fileManager.contents(atPath: activePath),
               let active = try? JSONDecoder().decode(ActiveRelease.self, from: data),
               !active.releaseId.isEmpty {
                results.append("\(archDir)/versions/\(active.releaseId)/antigravity")
            }

            let versionsDir = "\(archDir)/versions"
            if let entries = try? fileManager.contentsOfDirectory(atPath: versionsDir) {
                let sorted = entries
                    .map { "\(versionsDir)/\($0)/antigravity" }
                    .filter { fileManager.isExecutableFile(atPath: $0) }
                    .sorted { lhs, rhs in
                        let lDate = (try? fileManager.attributesOfItem(atPath: lhs)[.modificationDate] as? Date) ?? .distantPast
                        let rDate = (try? fileManager.attributesOfItem(atPath: rhs)[.modificationDate] as? Date) ?? .distantPast
                        return lDate > rDate
                    }
                results.append(contentsOf: sorted)
            }
        }
        return results
    }

    private static func nvmBinaries(
        named name: String,
        homeDirectory: String,
        fileManager: FileManager
    ) -> [String] {
        let versionsDir = "\(homeDirectory)/.nvm/versions/node"
        guard let versions = try? fileManager.contentsOfDirectory(atPath: versionsDir) else {
            return []
        }
        return versions
            .sorted(by: >)
            .map { "\(versionsDir)/\($0)/bin/\(name)" }
    }

    private static func pathCandidates(named name: String, environment: [String: String]) -> [String] {
        guard let path = environment["PATH"] else { return [] }
        return path
            .split(separator: ":")
            .map { "\($0)/\(name)" }
    }
}
