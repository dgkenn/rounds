import Foundation
import MetricKit
import Core

/// Receives crash and hang diagnostics that iOS collected during earlier runs (delivered at a later
/// launch) and writes them into the DiagnosticsLog, so they show up on the Diagnostics screen and can be
/// copied into a chat. Complements TestFlight crash feedback (`tools/ci.sh asc crashes`).
nonisolated final class CrashDiagnostics: NSObject, MXMetricManagerSubscriber, @unchecked Sendable {
    static let shared = CrashDiagnostics()

    func start() {
        MXMetricManager.shared.add(self)
    }

    func didReceive(_ payloads: [MXDiagnosticPayload]) {
        for payload in payloads {
            for crash in payload.crashDiagnostics ?? [] {
                DiagnosticsLog.shared.record("crash", String(decoding: crash.jsonRepresentation(), as: UTF8.self))
            }
            for hang in payload.hangDiagnostics ?? [] {
                DiagnosticsLog.shared.record("hang", String(decoding: hang.jsonRepresentation(), as: UTF8.self))
            }
        }
    }
}
