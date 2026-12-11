import SwiftUI
import Core

@main
struct __APP__App: App {
    init() {
        DiagnosticsLog.shared.persist(to: URL.applicationSupportDirectory.appending(path: "diagnostics.log"))
        let args = ProcessInfo.processInfo.arguments.dropFirst().joined(separator: " ")
        DiagnosticsLog.shared.record("app", "launch \(AppInfo.versionString) args=[\(args)]")
        CrashDiagnostics.shared.start()
    }

    var body: some Scene {
        WindowGroup {
            ContentView()
        }
    }
}

/// Small facts the Diagnostics screen and logs need. `nonisolated` so tests and background
/// code can read it even though app types default to the main actor.
nonisolated enum AppInfo {
    static var versionString: String {
        let info = Bundle.main.infoDictionary
        let version = info?["CFBundleShortVersionString"] as? String ?? "?"
        let build = info?["CFBundleVersion"] as? String ?? "?"
        return "\(version) (\(build))"
    }

    /// CI screenshots launch the app with `--demo`: show sample data and skip permission prompts.
    static var isDemo: Bool {
        ProcessInfo.processInfo.arguments.contains("--demo")
    }
}
