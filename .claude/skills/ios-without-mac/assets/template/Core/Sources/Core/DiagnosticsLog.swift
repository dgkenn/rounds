import Foundation

/// Thread-safe ring buffer of recent events that the app shows on its Diagnostics screen and lets the
/// user copy or share. In a no-Mac workflow there's no device console, so this log is how you see
/// what happened on a real iPhone or watch: record every state change you can't test in the simulator.
/// Call `persist(to:)` once at launch so events survive crashes and relaunches.
public final class DiagnosticsLog: @unchecked Sendable {
    public static let shared = DiagnosticsLog()

    private let lock = NSLock()
    private var lines: [String] = []
    private let capacity: Int
    private var fileURL: URL?

    public init(capacity: Int = 2_000) {
        self.capacity = max(1, capacity)
    }

    /// Also append every event to `url`, and load the previous run's last events now.
    public func persist(to url: URL) {
        lock.lock()
        defer { lock.unlock() }
        fileURL = url
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        if let data = try? Data(contentsOf: url), let text = String(data: data, encoding: .utf8) {
            let previous = text.split(separator: "\n", omittingEmptySubsequences: true).map(String.init)
            lines = Array((previous + lines).suffix(capacity))
            if previous.count > capacity {  // keep the file from growing without bound
                try? (lines.joined(separator: "\n") + "\n").write(to: url, atomically: true, encoding: .utf8)
            }
        } else {
            FileManager.default.createFile(atPath: url.path, contents: nil)
        }
    }

    /// Records one event, e.g. `DiagnosticsLog.shared.record("ble", "state=poweredOn")`.
    public func record(_ category: String, _ message: String, date: Date = Date()) {
        let line = "\(Self.timestamp(date)) [\(category)] \(message.replacingOccurrences(of: "\n", with: " ⏎ "))"
        lock.lock()
        defer { lock.unlock() }
        lines.append(line)
        if lines.count > capacity {
            lines.removeFirst(lines.count - capacity)
        }
        if let url = fileURL {
            Self.append(line + "\n", to: url)
        }
    }

    /// Oldest first.
    public func snapshot() -> [String] {
        lock.lock()
        defer { lock.unlock() }
        return lines
    }

    public func clear() {
        lock.lock()
        defer { lock.unlock() }
        lines.removeAll()
        if let url = fileURL {
            try? Data().write(to: url)
        }
    }

    /// Plain-text export for pasting into a chat: header, then one event per line.
    public func export(header: String) -> String {
        let body = snapshot().joined(separator: "\n")
        return header.isEmpty ? body : header + "\n---\n" + body
    }

    static func timestamp(_ date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.string(from: date)
    }

    private static func append(_ text: String, to url: URL) {
        guard let data = text.data(using: .utf8), let handle = try? FileHandle(forWritingTo: url) else { return }
        defer { try? handle.close() }
        _ = try? handle.seekToEnd()
        try? handle.write(contentsOf: data)
    }
}
