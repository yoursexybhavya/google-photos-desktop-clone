import Foundation
import LocalAuthentication
import CRustCore

private let unimplementedMethods: Set<String> = [
    "scan_volume"
]

private let outputLock = NSLock()
private let e5rtLock = NSLock()
private var coreMlCallCount = 0

private func pruneE5rtCacheIfNeeded(maxBytes: UInt64 = 256 * 1024 * 1024) {
    e5rtLock.lock()
    defer { e5rtLock.unlock() }
    let home = FileManager.default.homeDirectoryForCurrentUser
    let root = home.appendingPathComponent("Library/Caches/gphotos-macos-helper/com.apple.e5rt.e5bundlecache")
    let fm = FileManager.default
    guard fm.fileExists(atPath: root.path) else { return }

    var bundleDirs: [(url: URL, bytes: UInt64, date: Date)] = []
    var total: UInt64 = 0

    func dirSize(_ url: URL) -> UInt64 {
        guard let en = fm.enumerator(at: url, includingPropertiesForKeys: [.fileSizeKey, .isRegularFileKey]) else { return 0 }
        var sum: UInt64 = 0
        for case let f as URL in en {
            if let vals = try? f.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey]),
               vals.isRegularFile == true {
                sum += UInt64(vals.fileSize ?? 0)
            }
        }
        return sum
    }

    if let topEntries = try? fm.contentsOfDirectory(at: root, includingPropertiesForKeys: [.contentModificationDateKey], options: []) {
        for top in topEntries {
            if let subs = try? fm.contentsOfDirectory(at: top, includingPropertiesForKeys: [.contentModificationDateKey], options: []), !subs.isEmpty {
                for sub in subs {
                    let sz = dirSize(sub)
                    let mdate = (try? sub.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
                    total += sz
                    bundleDirs.append((sub, sz, mdate))
                }
            } else {
                let sz = dirSize(top)
                let mdate = (try? top.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
                total += sz
                bundleDirs.append((top, sz, mdate))
            }
        }
    }

    guard total > maxBytes else { return }
    let target = maxBytes / 2
    bundleDirs.sort { $0.date < $1.date }
    var freed: UInt64 = 0
    for item in bundleDirs {
        if total - freed <= target { break }
        if (try? fm.removeItem(at: item.url)) != nil {
            freed += item.bytes
        }
    }
}

private func maybePruneE5rtPeriodically() {
    e5rtLock.lock()
    coreMlCallCount += 1
    let hit = (coreMlCallCount % 25 == 0)
    e5rtLock.unlock()
    if hit {
        DispatchQueue.global(qos: .utility).async {
            pruneE5rtCacheIfNeeded()
        }
    }
}

private func xxh3Hex128(_ string: String) -> String {
    let bytes = Array(string.utf8)
    var out = [CChar](repeating: 0, count: 64)
    let ok = bytes.withUnsafeBytes { ptr -> Bool in
        let base = ptr.bindMemory(to: UInt8.self).baseAddress
        return fotosk_xxh3_128_hex(base, ptr.count, &out, 64)
    }
    return ok ? String(cString: &out) : ""
}

func writeJsonLine(_ payload: [String: Any]) {
    outputLock.lock()
    defer { outputLock.unlock() }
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
        writeJsonLine([
            "id": "",
            "error": ["code": "invalid_params", "message": "Malformed JSON-RPC request line"]
        ])
        return
    }

    let params = req["params"] as? [String: Any] ?? [:]

    switch method {
    case "ping":
        writeJsonLine([
            "id": id,
            "result": [
                "pong": true,
                "xxh3Selfcheck": xxh3Hex128("gphotos")
            ]
        ])
    case "version":
        writeJsonLine([
            "id": id,
            "result": [
                "name": "gphotos-macos-helper",
                "version": "0.1.0",
                "swift": "6.4.2",
                "platform": "darwin",
                "phase": 1
            ]
        ])
    case "resolve_volume":
        guard let targetPath = params["path"] as? String,
              let meta = DriveWatcher.resolveVolume(forPath: targetPath) else {
            writeJsonLine([
                "id": id,
                "error": ["code": "invalid_params", "message": "Path does not exist or volume could not be resolved"]
            ])
            return
        }
        writeJsonLine(["id": id, "result": meta.toDict()])
    case "list_volumes":
        writeJsonLine(["id": id, "result": DriveWatcher.listMountedVolumes()])
    case "watch_volumes":
        DriveWatcher.startWatching { eventPayload in
            writeJsonLine(eventPayload)
        }
        DeviceImporter.shared.startWatching { eventPayload in
            writeJsonLine(eventPayload)
        }
        writeJsonLine(["id": id, "result": ["watching": true]])
    case "watch_devices":
        DeviceImporter.shared.startWatching { eventPayload in
            writeJsonLine(eventPayload)
        }
        writeJsonLine(["id": id, "result": ["watching": true]])
    case "hash_files":
        guard let paths = params["paths"] as? [String] else {
            writeJsonLine(["id": id, "error": ["code": "invalid_params", "message": "Missing paths array"]])
            return
        }
        let hashes: [[String: Any]] = paths.map { p in
            ["path": p, "partialHashXxh3": MetadataExtractor.computePartialHashXxh3(atPath: p) ?? ""]
        }
        writeJsonLine(["id": id, "result": hashes])
    case "extract_metadata":
        if let paths = params["paths"] as? [String] {
            writeJsonLine(["id": id, "result": MetadataExtractor.extractBatch(paths: paths)])
        } else if let path = params["path"] as? String {
            writeJsonLine(["id": id, "result": MetadataExtractor.extractSingle(path: path)])
        } else {
            writeJsonLine(["id": id, "error": ["code": "invalid_params", "message": "Missing path or paths"]])
        }
    case "thumb":
        guard let sourcePath = params["sourcePath"] as? String,
              let outputPath = params["outputPath"] as? String,
              let maxEdgePx = (params["maxEdgePx"] as? NSNumber)?.intValue,
              let quality = (params["quality"] as? NSNumber)?.doubleValue,
              let mediaType = params["mediaType"] as? String else {
            writeJsonLine(["id": id, "error": ["code": "invalid_params", "message": "Missing thumb parameters"]])
            return
        }
        let sniffedMime = params["sniffedMime"] as? String
        guard let res = ThumbGenerator.generate(
            sourcePath: sourcePath,
            outputPath: outputPath,
            maxEdgePx: maxEdgePx,
            quality: quality,
            mediaType: mediaType,
            sniffedMime: sniffedMime
        ) else {
            writeJsonLine(["id": id, "error": ["code": "internal_error", "message": "Failed to generate JPEG thumbnail"]])
            return
        }
        writeJsonLine(["id": id, "result": res])
    case "detect_faces":
        guard let sourcePath = params["sourcePath"] as? String,
              let modelPath = params["modelPath"] as? String,
              let facesCacheDir = params["facesCacheDir"] as? String else {
            writeJsonLine(["id": id, "error": ["code": "invalid_params", "message": "Missing detect_faces parameters"]])
            return
        }
        let includePets = (params["includePets"] as? Bool) ?? false
        let sniffedMime = params["sniffedMime"] as? String
        maybePruneE5rtPeriodically()
        let out = FaceEngine.detectAndEmbed(
            sourcePath: sourcePath,
            modelPath: modelPath,
            facesCacheDir: facesCacheDir,
            includePets: includePets,
            sniffedMime: sniffedMime
        )
        writeJsonLine(["id": id, "result": out])
    case "ocr":
        guard let sourcePath = params["sourcePath"] as? String else {
            writeJsonLine(["id": id, "error": ["code": "invalid_params", "message": "Missing sourcePath"]])
            return
        }
        maybePruneE5rtPeriodically()
        writeJsonLine(["id": id, "result": VisionAiEngine.recognizeText(sourcePath: sourcePath, sniffedMime: params["sniffedMime"] as? String)])
    case "classify":
        guard let sourcePath = params["sourcePath"] as? String else {
            writeJsonLine(["id": id, "error": ["code": "invalid_params", "message": "Missing sourcePath"]])
            return
        }
        maybePruneE5rtPeriodically()
        writeJsonLine(["id": id, "result": VisionAiEngine.classifyImage(sourcePath: sourcePath, sniffedMime: params["sniffedMime"] as? String)])
    case "embed":
        guard let sourcePath = params["sourcePath"] as? String,
              let modelPath = params["modelPath"] as? String else {
            writeJsonLine(["id": id, "error": ["code": "invalid_params", "message": "Missing sourcePath or modelPath"]])
            return
        }
        maybePruneE5rtPeriodically()
        guard let res = VisionAiEngine.embedImage(sourcePath: sourcePath, modelPath: modelPath, sniffedMime: params["sniffedMime"] as? String) else {
            writeJsonLine(["id": id, "error": ["code": "internal_error", "message": "MobileCLIP image embedding failed"]])
            return
        }
        writeJsonLine(["id": id, "result": res])
    case "text_embed":
        guard let text = params["text"] as? String,
              let modelPath = params["modelPath"] as? String,
              let tokenizerPath = params["tokenizerPath"] as? String else {
            writeJsonLine(["id": id, "error": ["code": "invalid_params", "message": "Missing text, modelPath, or tokenizerPath"]])
            return
        }
        guard let res = VisionAiEngine.embedText(text: text, modelPath: modelPath, tokenizerPath: tokenizerPath) else {
            writeJsonLine(["id": id, "error": ["code": "internal_error", "message": "MobileCLIP text embedding failed"]])
            return
        }
        writeJsonLine(["id": id, "result": res])
    case "pixels_differ":
        guard let pathA = params["pathA"] as? String, let pathB = params["pathB"] as? String else {
            writeJsonLine(["id": id, "error": ["code": "invalid_params", "message": "Missing pathA or pathB"]])
            return
        }
        writeJsonLine(["id": id, "result": ["differ": VisionAiEngine.pixelsDiffer(pathA: pathA, pathB: pathB)]])
    case "compose_contact_sheet":
        guard let outPath = params["outPath"] as? String,
              let rawTiles = params["tiles"] as? [[String: Any]] else {
            writeJsonLine(["id": id, "error": ["code": "invalid_params", "message": "Missing outPath or tiles"]])
            return
        }
        let tiles: [(index: Int, path: String)] = rawTiles.compactMap { entry in
            guard let idx = entry["index"] as? Int, let path = entry["path"] as? String else { return nil }
            return (idx, path)
        }
        guard let res = VisionAiEngine.composeContactSheet(tiles: tiles, outPath: outPath) else {
            writeJsonLine(["id": id, "error": ["code": "internal_error", "message": "Failed to compose contact sheet"]])
            return
        }
        writeJsonLine(["id": id, "result": res])
    case "list_connected_devices":
        writeJsonLine(["id": id, "result": ["devices": DeviceImporter.shared.listConnectedDevices()]])
    case "scan_device_media":
        guard let deviceId = params["deviceId"] as? String else {
            writeJsonLine(["id": id, "error": ["code": "invalid_params", "message": "Missing deviceId"]])
            return
        }
        writeJsonLine(["id": id, "result": ["items": DeviceImporter.shared.scanDeviceMedia(deviceId: deviceId)]])
    case "download_device_item":
        guard let deviceId = params["deviceId"] as? String,
              let itemId = params["itemId"] as? String,
              let destDir = params["destDir"] as? String,
              let destFilename = params["destFilename"] as? String else {
            writeJsonLine(["id": id, "error": ["code": "invalid_params", "message": "Missing deviceId, itemId, destDir, or destFilename"]])
            return
        }
        let outcome = DeviceImporter.shared.downloadDeviceItem(
            deviceId: deviceId,
            itemId: itemId,
            destDir: destDir,
            destFilename: destFilename
        )
        if let err = outcome.error {
            writeJsonLine(["id": id, "error": ["code": "device_download_error", "message": err]])
            return
        }
        let saved = outcome.savedPath ?? (destDir as NSString).appendingPathComponent(destFilename)
        let bytesWritten = ((try? FileManager.default.attributesOfItem(atPath: saved)[.size]) as? NSNumber)?.int64Value ?? 0
        writeJsonLine(["id": id, "result": ["savedPath": saved, "bytesWritten": bytesWritten]])
    case "biometric_status":
        let ctx = LAContext()
        var bioErr: NSError?
        let bioOk = ctx.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &bioErr)
        let sysOk = ctx.canEvaluatePolicy(.deviceOwnerAuthentication, error: nil)
        let (bioType, label): (String, String) = {
            if bioOk {
                switch ctx.biometryType {
                case .touchID: return ("touch_id", "Touch ID")
                case .faceID: return ("face_id", "Face ID")
                case .opticID: return ("optic_id", "Optic ID")
                default: return ("biometrics", "Biometrics")
                }
            }
            return sysOk ? ("system_password", "Mac Password") : ("none", "Passcode")
        }()
        writeJsonLine([
            "id": id,
            "result": [
                "available": sysOk || bioOk,
                "biometricsAvailable": bioOk,
                "biometryType": bioType,
                "label": label
            ]
        ])
    case "authenticate_biometrics":
        let reason = (params["reason"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let prompt = (reason?.isEmpty == false ? reason! : "Unlock Hidden & Archive in FOTOSK")
        let ctx = LAContext()
        var canErr: NSError?
        guard ctx.canEvaluatePolicy(.deviceOwnerAuthentication, error: &canErr) else {
            writeJsonLine([
                "id": id,
                "error": ["code": "auth_unavailable", "message": canErr?.localizedDescription ?? "Device authentication unavailable"]
            ])
            return
        }
        let sem = DispatchSemaphore(value: 0)
        var okOut = false
        var msgOut = "Authentication cancelled"
        ctx.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: prompt) { ok, err in
            okOut = ok
            if let err { msgOut = err.localizedDescription }
            sem.signal()
        }
        _ = sem.wait(timeout: .now() + .seconds(90))
        if okOut {
            writeJsonLine(["id": id, "result": ["verified": true, "method": "local_authentication"]])
        } else {
            writeJsonLine(["id": id, "error": ["code": "auth_failed", "message": msgOut]])
        }
    default:
        if unimplementedMethods.contains(method) {
            writeJsonLine([
                "id": id,
                "error": [
                    "code": "not_implemented",
                    "message": "Method '\(method)' is scheduled for a subsequent implementation phase"
                ]
            ])
        } else {
            writeJsonLine([
                "id": id,
                "error": [
                    "code": "method_not_found",
                    "message": "Unknown helper method '\(method)'"
                ]
            ])
        }
    }
}

@main
struct HelperCLI {
    static func main() {
        DispatchQueue.global(qos: .utility).async {
            pruneE5rtCacheIfNeeded()
        }
        let reqQueue = DispatchQueue(label: "com.gphotos.requests", qos: .userInitiated, attributes: .concurrent)
        DispatchQueue(label: "com.gphotos.stdin", qos: .userInitiated).async {
            while let line = readLine(strippingNewline: true) {
                reqQueue.async {
                    handleLine(line)
                }
            }
            exit(0)
        }
        Timer.scheduledTimer(withTimeInterval: 3600, repeats: true) { _ in }
        RunLoop.main.run()
    }
}
