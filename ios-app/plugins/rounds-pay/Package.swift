// swift-tools-version: 5.9
import PackageDescription

// Apple Pay in the Rounds app (Sources/RoundsPayPlugin). Picked up by `npx cap sync ios` like any Capacitor plugin:
// ios-app/package.json installs this folder as "rounds-pay", and the CLI adds it to CapApp-SPM.
// Square's SDK needs iOS 17.1; the app's deployment target is 17.1 (this manifest can only say 17).
let package = Package(
    name: "RoundsPay",
    platforms: [.iOS(.v17)],
    products: [
        .library(name: "RoundsPay", targets: ["RoundsPayPlugin"])
    ],
    dependencies: [
        .package(name: "capacitor-ios", path: "../../ios/App/CapApp-SPM/symlinks/capacitor-ios"),
        // Pinned: a new SDK version is a reviewed change, not a silent update.
        .package(url: "https://github.com/square/in-app-payments-ios", exact: "1.7.0")
    ],
    targets: [
        .target(
            name: "RoundsPayPlugin",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor-ios"),
                .product(name: "SquareInAppPaymentsSDK", package: "in-app-payments-ios")
            ],
            path: "ios/Sources/RoundsPayPlugin")
    ]
)
