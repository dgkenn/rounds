import SwiftUI
import Core

struct ContentView: View {
    @State private var currentHeartRate = 140.0
    private let zones = HeartRateZones(maxHeartRate: 190, restingHeartRate: 60)

    var body: some View {
        NavigationStack {
            Form {
                Section("Heart-rate zone") {
                    LabeledContent("Current", value: "\(Int(currentHeartRate)) bpm")
                    Slider(value: $currentHeartRate, in: 40...210, step: 1)
                    LabeledContent("Zone", value: "\(zones.zone(for: currentHeartRate))")
                }
                Section {
                    NavigationLink("Diagnostics") {
                        DiagnosticsView()
                    }
                }
            }
            .navigationTitle("__DISPLAY_NAME__")
        }
    }
}
