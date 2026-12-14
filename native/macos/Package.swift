// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "GooglePhotosHelper",
    platforms: [.macOS(.v15)],
    products: [
        .executable(name: "gphotos-macos-helper", targets: ["HelperMain"])
    ],
    targets: [
        .target(
            name: "Cxxhash",
            path: "Sources/Cxxhash",
            publicHeadersPath: "include"
        ),
        .executableTarget(
            name: "HelperMain",
            dependencies: ["Cxxhash"],
            path: "Sources",
            exclude: ["Cxxhash"],
            sources: ["HelperMain.swift", "DriveWatcher.swift", "MetadataExtractor.swift", "ThumbGenerator.swift", "FaceEngine.swift", "VisionAiEngine.swift", "DeviceImporter.swift"],
            swiftSettings: [.swiftLanguageMode(.v5)]
        )
    ]
)
