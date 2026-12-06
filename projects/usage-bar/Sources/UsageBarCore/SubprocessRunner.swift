import Foundation

public enum SubprocessError: LocalizedError, Sendable {
    case launchFailed(String)
    case timedOut(TimeInterval)
    case nonZeroExit(Int32, String)
    case cancelled

    public var errorDescription: String? {
        switch self {
        case .launchFailed(let message):
            return message
        case .timedOut(let seconds):
            return "Timed out after \(Int(seconds))s"
        case .nonZeroExit(let code, let stderr):
            let trimmed = stderr.trimmingCharacters(in: .whitespacesAndNewlines)
            if trimmed.isEmpty {
                return "Process exited with code \(code)"
            }
            let firstLine = trimmed.split(whereSeparator: \.isNewline).first.map(String.init) ?? trimmed
            return firstLine
        case .cancelled:
            return "Cancelled"
        }
    }
}

public struct SubprocessResult: Sendable {
    public let exitCode: Int32
    public let stdout: Data
    public let stderr: Data
}

private final class LockedDataBuffer: @unchecked Sendable {
    private let lock = NSLock()
    private var data = Data()
    private let maxBytes: Int

    init(maxBytes: Int = 2 * 1024 * 1024) {
        self.maxBytes = maxBytes
    }

    func append(_ chunk: Data) {
        guard !chunk.isEmpty else { return }
        lock.lock()
        defer { lock.unlock() }
        if data.count < maxBytes {
            let remaining = maxBytes - data.count
            data.append(chunk.prefix(remaining))
        }
    }

    func snapshot() -> Data {
        lock.lock()
        defer { lock.unlock() }
        return data
    }
}

private final class ProcessGuard: @unchecked Sendable {
    private let lock = NSLock()
    private var process: Process?
    private var terminated = false

    func attach(_ process: Process) {
        lock.lock()
        defer { lock.unlock() }
        if terminated {
            if process.isRunning {
                process.terminate()
            }
        } else {
            self.process = process
        }
    }

    func terminateIfRunning() {
        lock.lock()
        terminated = true
        let proc = process
        lock.unlock()
        if let proc, proc.isRunning {
            proc.terminate()
        }
    }
}

public enum SubprocessRunner {
    public static func run(
        executable: String,
        arguments: [String],
        environment: [String: String],
        workingDirectory: URL? = nil,
        timeout: TimeInterval = 30
    ) async throws -> SubprocessResult {
        let processGuard = ProcessGuard()

        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                DispatchQueue.global(qos: .utility).async {
                    let process = Process()
                    process.executableURL = URL(fileURLWithPath: executable)
                    process.arguments = arguments
                    process.environment = environment
                    process.currentDirectoryURL = workingDirectory

                    let stdoutPipe = Pipe()
                    let stderrPipe = Pipe()
                    let stdinPipe = Pipe()
                    process.standardOutput = stdoutPipe
                    process.standardError = stderrPipe
                    process.standardInput = stdinPipe

                    let stdoutBuffer = LockedDataBuffer()
                    let stderrBuffer = LockedDataBuffer()

                    stdoutPipe.fileHandleForReading.readabilityHandler = { handle in
                        let chunk = handle.availableData
                        if chunk.isEmpty {
                            handle.readabilityHandler = nil
                        } else {
                            stdoutBuffer.append(chunk)
                        }
                    }
                    stderrPipe.fileHandleForReading.readabilityHandler = { handle in
                        let chunk = handle.availableData
                        if chunk.isEmpty {
                            handle.readabilityHandler = nil
                        } else {
                            stderrBuffer.append(chunk)
                        }
                    }

                    let finished = DispatchSemaphore(value: 0)
                    process.terminationHandler = { _ in
                        finished.signal()
                    }

                    do {
                        try process.run()
                        processGuard.attach(process)
                        try? stdinPipe.fileHandleForWriting.close()
                    } catch {
                        stdoutPipe.fileHandleForReading.readabilityHandler = nil
                        stderrPipe.fileHandleForReading.readabilityHandler = nil
                        continuation.resume(throwing: SubprocessError.launchFailed(error.localizedDescription))
                        return
                    }

                    let waitResult = finished.wait(timeout: .now() + timeout)
                    var timedOut = false
                    if waitResult == .timedOut {
                        timedOut = true
                        processGuard.terminateIfRunning()
                        _ = finished.wait(timeout: .now() + 2)
                    }

                    stdoutPipe.fileHandleForReading.readabilityHandler = nil
                    stderrPipe.fileHandleForReading.readabilityHandler = nil
                    if let remainingOut = try? stdoutPipe.fileHandleForReading.readToEnd() {
                        stdoutBuffer.append(remainingOut)
                    }
                    if let remainingErr = try? stderrPipe.fileHandleForReading.readToEnd() {
                        stderrBuffer.append(remainingErr)
                    }
                    try? stdoutPipe.fileHandleForReading.close()
                    try? stderrPipe.fileHandleForReading.close()

                    if Task.isCancelled {
                        continuation.resume(throwing: SubprocessError.cancelled)
                    } else if timedOut {
                        continuation.resume(throwing: SubprocessError.timedOut(timeout))
                    } else {
                        continuation.resume(
                            returning: SubprocessResult(
                                exitCode: process.terminationStatus,
                                stdout: stdoutBuffer.snapshot(),
                                stderr: stderrBuffer.snapshot()
                            )
                        )
                    }
                }
            }
        } onCancel: {
            processGuard.terminateIfRunning()
        }
    }

    /// Launches a line-delimited JSON-RPC stdio server, sends `requests`, collects responses for
    /// `expectedIDs`, and shuts the server down cleanly as soon as all responses arrive.
    public static func runJSONRPC(
        executable: String,
        arguments: [String],
        environment: [String: String],
        requests: [[String: Any]],
        expectedIDs: Set<Int>,
        timeout: TimeInterval = 15
    ) async throws -> [Int: [String: Any]] {
        let encodedLines: [Data] = try requests.map { payload in
            var data = try JSONSerialization.data(withJSONObject: payload, options: [])
            data.append(0x0A)
            return data
        }

        let processGuard = ProcessGuard()

        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                DispatchQueue.global(qos: .utility).async {
                    let process = Process()
                    process.executableURL = URL(fileURLWithPath: executable)
                    process.arguments = arguments
                    process.environment = environment

                    let stdinPipe = Pipe()
                    let stdoutPipe = Pipe()
                    let stderrPipe = Pipe()
                    process.standardInput = stdinPipe
                    process.standardOutput = stdoutPipe
                    process.standardError = stderrPipe

                    let stderrBuffer = LockedDataBuffer(maxBytes: 64 * 1024)
                    stderrPipe.fileHandleForReading.readabilityHandler = { handle in
                        let chunk = handle.availableData
                        if chunk.isEmpty {
                            handle.readabilityHandler = nil
                        } else {
                            stderrBuffer.append(chunk)
                        }
                    }

                    let lock = NSLock()
                    var lineBuffer = Data()
                    var responses: [Int: [String: Any]] = [:]
                    let done = DispatchSemaphore(value: 0)
                    var signalled = false

                    func signalDone() {
                        lock.lock()
                        let shouldSignal = !signalled
                        signalled = true
                        lock.unlock()
                        if shouldSignal {
                            done.signal()
                        }
                    }

                    stdoutPipe.fileHandleForReading.readabilityHandler = { handle in
                        let chunk = handle.availableData
                        if chunk.isEmpty {
                            handle.readabilityHandler = nil
                            signalDone()
                            return
                        }
                        lock.lock()
                        lineBuffer.append(chunk)
                        while let newlineIndex = lineBuffer.firstIndex(of: 0x0A) {
                            let lineData = lineBuffer.subdata(in: 0..<newlineIndex)
                            lineBuffer.removeSubrange(0...newlineIndex)
                            if let obj = try? JSONSerialization.jsonObject(with: lineData) as? [String: Any],
                               let id = obj["id"] as? Int,
                               expectedIDs.contains(id) {
                                responses[id] = obj
                            }
                        }
                        let isComplete = expectedIDs.isSubset(of: responses.keys)
                        lock.unlock()
                        if isComplete {
                            handle.readabilityHandler = nil
                            signalDone()
                        }
                    }

                    process.terminationHandler = { _ in
                        signalDone()
                    }

                    do {
                        try process.run()
                        processGuard.attach(process)
                        for line in encodedLines {
                            try stdinPipe.fileHandleForWriting.write(contentsOf: line)
                        }
                    } catch {
                        stdoutPipe.fileHandleForReading.readabilityHandler = nil
                        stderrPipe.fileHandleForReading.readabilityHandler = nil
                        processGuard.terminateIfRunning()
                        continuation.resume(throwing: SubprocessError.launchFailed(error.localizedDescription))
                        return
                    }

                    let waitResult = done.wait(timeout: .now() + timeout)
                    stdoutPipe.fileHandleForReading.readabilityHandler = nil
                    stderrPipe.fileHandleForReading.readabilityHandler = nil
                    try? stdinPipe.fileHandleForWriting.close()
                    processGuard.terminateIfRunning()
                    process.waitUntilExit()
                    try? stdoutPipe.fileHandleForReading.close()
                    try? stderrPipe.fileHandleForReading.close()

                    lock.lock()
                    let collected = responses
                    lock.unlock()

                    if Task.isCancelled {
                        continuation.resume(throwing: SubprocessError.cancelled)
                    } else if expectedIDs.isSubset(of: collected.keys) {
                        continuation.resume(returning: collected)
                    } else if waitResult == .timedOut {
                        continuation.resume(throwing: SubprocessError.timedOut(timeout))
                    } else {
                        let stderrText = String(data: stderrBuffer.snapshot(), encoding: .utf8) ?? ""
                        continuation.resume(
                            throwing: SubprocessError.nonZeroExit(process.terminationStatus, stderrText)
                        )
                    }
                }
            }
        } onCancel: {
            processGuard.terminateIfRunning()
        }
    }
}
