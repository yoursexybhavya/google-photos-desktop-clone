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
            name: "CRustCore",
            path: "Sources/CRustCore",
            publicHeadersPath: "include"
        ),
        .executableTarget(
            name: "HelperMain",
            dependencies: ["CRustCore"],
            path: "Sources",
            exclude: ["CRustCore"],
            sources: [
                "HelperMain.swift",
                "DriveWatcher.swift",
                "MetadataExtractor.swift",
                "ThumbGenerator.swift",
                "FaceEngine.swift",
                "VisionAiEngine.swift",
                "DeviceImporter.swift"
            ],
            swiftSettings: [.swiftLanguageMode(.v5)],
            linkerSettings: [
                .unsafeFlags(["-L../rust/target/release", "-lfotosk_ffi"])
            ]
        )
    ]
)
