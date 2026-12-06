import Foundation
import DiskArbitration
import AppKit

struct VolumeMetadata {
    let volumeId: String
    let displayName: String
    let fsType: String
    let isExternal: Bool
    let isReadOnly: Bool
    let mountPath: String
    let totalBytes: Int64?
    let volumeURLPath: String
    let relativeRootPath: String

    func toDict() -> [String: Any] {
        var dict: [String: Any] = [
            "volumeId": volumeId,
            "displayName": displayName,
            "fsType": fsType,
            "isExternal": isExternal,
            "isReadOnly": isReadOnly,
            "mountPath": mountPath,
            "volumeURLPath": volumeURLPath,
            "relativeRootPath": relativeRootPath
        ]
        if let totalBytes {
            dict["totalBytes"] = totalBytes
        } else {
            dict["totalBytes"] = NSNull()
        }
        return dict
    }
}

enum DriveWatcher {
    private static var daSession: DASession?
    private static let daQueue = DispatchQueue(label: "com.gphotos.diskarb")
    private static var isWatching = false

    static func resolveVolume(forPath rawPath: String) -> VolumeMetadata? {
        let expanded = (rawPath as NSString).expandingTildeInPath
        let targetURL = URL(fileURLWithPath: expanded).standardizedFileURL
        guard FileManager.default.fileExists(atPath: targetURL.path) else {
            return nil
        }

        let keys: Set<URLResourceKey> = [
            .volumeURLKey,
            .volumeUUIDStringKey,
            .volumeIsInternalKey,
            .volumeIsReadOnlyKey,
            .volumeNameKey,
            .volumeLocalizedFormatDescriptionKey,
            .volumeTotalCapacityKey
        ]

        guard let values = try? targetURL.resourceValues(forKeys: keys),
              let volumeURL = values.volume else {
            return nil
        }

        // Normalize UUID fallback to volume path hash only if filesystem has no UUID (e.g., network share).
        let volumeId = values.volumeUUIDString ?? "path:\(volumeURL.path)"
        let displayName = values.volumeName ?? volumeURL.lastPathComponent
        let isInternal = values.volumeIsInternal ?? true
        let isExternal = !isInternal
        let isReadOnly = values.volumeIsReadOnly ?? false
        let mountPath = volumeURL.path
        let totalBytes = values.volumeTotalCapacity.map { Int64($0) }
        let fsType = normalizeFsType(values.volumeLocalizedFormatDescription, mountPath: mountPath)

        let normMount = mountPath == "/" ? "/" : (mountPath.hasSuffix("/") ? String(mountPath.dropLast()) : mountPath)
        let normTarget = targetURL.path
        let relativeRoot: String
        if normMount == "/" {
            relativeRoot = normTarget.hasPrefix("/") ? String(normTarget.dropFirst()) : normTarget
        } else if normTarget == normMount {
            relativeRoot = ""
        } else if normTarget.hasPrefix(normMount + "/") {
            relativeRoot = String(normTarget.dropFirst(normMount.count + 1))
        } else {
            relativeRoot = normTarget
        }

        return VolumeMetadata(
            volumeId: volumeId,
            displayName: displayName,
            fsType: fsType,
            isExternal: isExternal,
            isReadOnly: isReadOnly,
            mountPath: normMount,
            totalBytes: totalBytes,
            volumeURLPath: normMount,
            relativeRootPath: relativeRoot
        )
    }

    static func listMountedVolumes() -> [[String: Any]] {
        let urls = FileManager.default.mountedVolumeURLs(
            includingResourceValuesForKeys: [.volumeUUIDStringKey, .volumeIsInternalKey, .volumeIsReadOnlyKey, .volumeNameKey],
            options: [.skipHiddenVolumes]
        ) ?? []
        var seen = Set<String>()
        var results: [[String: Any]] = []
        for url in urls {
            if let meta = resolveVolume(forPath: url.path), !seen.contains(meta.volumeId) {
                seen.insert(meta.volumeId)
                results.append(meta.toDict())
            }
        }
        return results
    }

    static func startWatching(emitEvent: @escaping ([String: Any]) -> Void) {
        daQueue.async {
            if isWatching { return }
            isWatching = true

            if let session = DASessionCreate(kCFAllocatorDefault) {
                daSession = session
                DASessionSetDispatchQueue(session, daQueue)

                let box = Unmanaged.passRetained(CallbackBox(emitEvent: emitEvent)).toOpaque()

                DARegisterDiskAppearedCallback(session, nil, { disk, context in
                    guard let context else { return }
                    let box = Unmanaged<CallbackBox>.fromOpaque(context).takeUnretainedValue()
                    DriveWatcher.handleDiskCallback(disk: disk, eventType: "mounted", emit: box.emitEvent)
                }, box)

                DARegisterDiskDisappearedCallback(session, nil, { disk, context in
                    guard let context else { return }
                    let box = Unmanaged<CallbackBox>.fromOpaque(context).takeUnretainedValue()
                    DriveWatcher.handleDiskCallback(disk: disk, eventType: "unmounted", emit: box.emitEvent)
                }, box)
            }

            let center = NSWorkspace.shared.notificationCenter
            center.addObserver(forName: NSWorkspace.didMountNotification, object: nil, queue: nil) { note in
                guard let url = note.userInfo?[NSWorkspace.volumeURLUserInfoKey] as? URL,
                      let meta = resolveVolume(forPath: url.path) else { return }
                var payload = meta.toDict()
                payload["type"] = "mounted"
                emitEvent(["event": "volume", "data": payload])
            }
            center.addObserver(forName: NSWorkspace.didUnmountNotification, object: nil, queue: nil) { note in
                guard let url = note.userInfo?[NSWorkspace.volumeURLUserInfoKey] as? URL else { return }
                let uuid = (note.userInfo?["NSWorkspaceVolumeUUIDStringKey"] as? String) ?? ""
                emitEvent([
                    "event": "volume",
                    "data": [
                        "type": "unmounted",
                        "volumeId": uuid,
                        "mountPath": url.path,
                        "displayName": url.lastPathComponent
                    ]
                ])
            }
        }
    }

    private static func handleDiskCallback(disk: DADisk, eventType: String, emit: ([String: Any]) -> Void) {
        guard let desc = DADiskCopyDescription(disk) as? [String: Any],
              let volURL = desc[kDADiskDescriptionVolumePathKey as String] as? URL else {
            return
        }
        if eventType == "mounted", let meta = resolveVolume(forPath: volURL.path) {
            var payload = meta.toDict()
            payload["type"] = "mounted"
            emit(["event": "volume", "data": payload])
        } else if eventType == "unmounted" {
            let uuidRef = desc[kDADiskDescriptionVolumeUUIDKey as String]
            let volumeId = uuidRef.flatMap { CFUUIDCreateString(nil, ($0 as! CFUUID)) as String? } ?? ""
            let name = (desc[kDADiskDescriptionVolumeNameKey as String] as? String) ?? volURL.lastPathComponent
            emit([
                "event": "volume",
                "data": [
                    "type": "unmounted",
                    "volumeId": volumeId,
                    "mountPath": volURL.path,
                    "displayName": name
                ]
            ])
        }
    }

    private static func normalizeFsType(_ desc: String?, mountPath: String) -> String {
        if let lower = desc?.lowercased() {
            if lower.contains("apfs") { return "apfs" }
            if lower.contains("ntfs") || lower.contains("windows nt") { return "ntfs" }
            if lower.contains("exfat") { return "exfat" }
            if lower.contains("ms-dos") || lower.contains("fat") { return "fat32" }
        }
        var stat = statfs()
        if statfs(mountPath, &stat) == 0 {
            let raw = withUnsafePointer(to: &stat.f_fstypename) {
                $0.withMemoryRebound(to: CChar.self, capacity: Int(MFSTYPENAMELEN)) {
                    String(cString: $0)
                }
            }.lowercased()
            if !raw.isEmpty { return raw }
        }
        return "unknown"
    }

    private final class CallbackBox {
        let emitEvent: ([String: Any]) -> Void
        init(emitEvent: @escaping ([String: Any]) -> Void) {
            self.emitEvent = emitEvent
        }
    }
}
