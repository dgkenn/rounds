import XCTest
@testable import Core

final class HeartRateZonesTests: XCTestCase {
    private let zones = HeartRateZones(maxHeartRate: 190, restingHeartRate: 60)

    func testZoneBoundaries() {
        XCTAssertEqual(zones.zone(for: 60), 0)
        XCTAssertEqual(zones.zone(for: 125), 1)    // exactly 50 % of reserve
        XCTAssertEqual(zones.zone(for: 150), 2)
        XCTAssertEqual(zones.zone(for: 190), 5)
    }

    func testDegenerateReserveIsZoneZero() {
        let flat = HeartRateZones(maxHeartRate: 60, restingHeartRate: 60)
        XCTAssertEqual(flat.zone(for: 120), 0)
    }
}

final class DiagnosticsLogTests: XCTestCase {
    func testRingBufferKeepsNewest() {
        let log = DiagnosticsLog(capacity: 3)
        for i in 1...5 { log.record("t", "event \(i)") }
        let lines = log.snapshot()
        XCTAssertEqual(lines.count, 3)
        XCTAssertTrue(lines[0].hasSuffix("event 3"))
        XCTAssertTrue(lines[2].hasSuffix("event 5"))
    }

    func testExportIncludesHeader() {
        let log = DiagnosticsLog(capacity: 10)
        log.record("app", "hello")
        let text = log.export(header: "MyApp 1.0 (1)")
        XCTAssertTrue(text.hasPrefix("MyApp 1.0 (1)\n---\n"))
        XCTAssertTrue(text.contains("[app] hello"))
    }
}

final class DiagnosticsPersistenceTests: XCTestCase {
    func testEventsSurviveRelaunch() throws {
        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString)
            .appendingPathComponent("diagnostics.log")
        defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }

        let firstRun = DiagnosticsLog(capacity: 5)
        firstRun.persist(to: url)
        firstRun.record("app", "before crash")

        let secondRun = DiagnosticsLog(capacity: 5)
        secondRun.persist(to: url)
        secondRun.record("app", "after relaunch")

        let lines = secondRun.snapshot()
        XCTAssertEqual(lines.count, 2)
        XCTAssertTrue(lines[0].hasSuffix("before crash"))
        XCTAssertTrue(lines[1].hasSuffix("after relaunch"))
    }
}
