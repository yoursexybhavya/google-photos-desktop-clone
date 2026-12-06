import Foundation
import Cxxhash

private let unimplementedMethods: Set<String> = [
    "watch_volumes",
    "scan_volume",
    "extract_metadata",
    "thumb",
    "detect_faces",
    "ocr",
    "classify",
    "embed",
    "text_embed"
]

private func xxh3Hex128(_ string: String) -> String {
    let bytes = Array(string.utf8)
    let hash = bytes.withUnsafeBytes { ptr in
        XXH3_128bits(ptr.baseAddress, ptr.count)
    }
    return String(format: "%016llx%016llx", hash.high64, hash.low64)
}

private func writeResponse(_ payload: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: payload, options: []),
          let line = String(data: data, encoding: .utf8) else {
        return
    }
    print(line)
    fflush(stdout)
}

private func handleLine(_ line: String) {
    let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { return }

    guard let data = trimmed.data(using: .utf8),
          let req = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let id = req["id"] as? String,
          let method = req["method"] as? String else {
        writeResponse([
            "id": "",
            "error": ["code": "invalid_params", "message": "Malformed JSON-RPC request line"]
        ])
        return
    }

    switch method {
    case "ping":
        writeResponse([
            "id": id,
            "result": [
                "pong": true,
                "xxh3Selfcheck": xxh3Hex128("gphotos")
            ]
        ])
    case "version":
        writeResponse([
            "id": id,
            "result": [
                "name": "gphotos-macos-helper",
                "version": "0.1.0",
                "swift": "6.4.2",
                "platform": "darwin",
                "phase": 0
            ]
        ])
    default:
        if unimplementedMethods.contains(method) {
            writeResponse([
                "id": id,
                "error": [
                    "code": "not_implemented",
                    "message": "Method '\(method)' is scheduled for a subsequent implementation phase"
                ]
            ])
        } else {
            writeResponse([
                "id": id,
                "error": [
                    "code": "method_not_found",
                    "message": "Unknown helper method '\(method)'"
                ]
            ])
        }
    }
}

while let line = readLine(strippingNewline: true) {
    handleLine(line)
}
