import XCTest
@testable import __APP__

final class AppTests: XCTestCase {
    func testVersionStringHasBuildNumber() {
        XCTAssertTrue(AppInfo.versionString.contains("("))
    }
}
