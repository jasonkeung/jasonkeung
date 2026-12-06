// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "UsageBar",
    platforms: [.macOS(.v14)],
    products: [
        .library(name: "UsageBarCore", targets: ["UsageBarCore"]),
        .executable(name: "UsageBar", targets: ["UsageBar"])
    ],
    targets: [
        .target(
            name: "UsageBarCore",
            path: "Sources/UsageBarCore"
        ),
        .executableTarget(
            name: "UsageBar",
            dependencies: ["UsageBarCore"],
            path: "Sources/UsageBar"
        ),
        .testTarget(
            name: "UsageBarCoreTests",
            dependencies: ["UsageBarCore"],
            path: "Tests/UsageBarCoreTests"
        )
    ]
)
