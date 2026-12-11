import SwiftUI
import Core

@main
struct __APP__WatchApp: App {
    init() {
        DiagnosticsLog.shared.persist(to: URL.applicationSupportDirectory.appending(path: "diagnostics.log"))
        DiagnosticsLog.shared.record("watch", "launch")
    }

    var body: some Scene {
        WindowGroup {
            WatchContentView()
        }
    }
}

struct WatchContentView: View {
    @State private var heartRate = 120
    private let zones = HeartRateZones(maxHeartRate: 190, restingHeartRate: 60)

    var body: some View {
        VStack(spacing: 6) {
            Text("\(heartRate) bpm")
                .font(.title2)
            Text("Zone \(zones.zone(for: Double(heartRate)))")
                .foregroundStyle(.secondary)
            HStack {
                Button("−") { heartRate = max(40, heartRate - 5) }
                Button("+") { heartRate = min(210, heartRate + 5) }
            }
        }
    }
}
