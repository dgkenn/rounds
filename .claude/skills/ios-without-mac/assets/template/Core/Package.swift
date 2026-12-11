// swift-tools-version: 6.0
// Platform-independent logic shared by the iPhone and watch apps.
// Builds and tests on Linux (`tools/ci.sh core-test`, CI "core" job): Foundation only, no UIKit/SwiftUI/HealthKit.
import PackageDescription

let package = Package(
    name: "Core",
    platforms: [.iOS(.v17), .watchOS(.v10), .macOS(.v14)],
    products: [
        .library(name: "Core", targets: ["Core"]),
    ],
    targets: [
        .target(name: "Core"),
        .testTarget(name: "CoreTests", dependencies: ["Core"]),
    ]
)
