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
    let freeBytes: Int64?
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
        if let freeBytes {
            dict["freeBytes"] = freeBytes
        } else {
            dict["freeBytes"] = NSNull()
        }
        return dict
    }
}

enum DriveWatcher {
    private static var daSession: DASession?
    private static let daQueue = DispatchQueue(label: "com.gphotos.diskarb")
    private static var isWatching = false
    private static var pollTimer: DispatchSourceTimer?
    private static var lastKnownMountsByPath: [String: VolumeMetadata] = [:]

    private static func resolveDiskArbitrationIdentity(mountPath: String) -> (volumeId: String?, isExternal: Bool?, displayName: String?) {
        var st = statfs()
        guard statfs(mountPath, &st) == 0 else {
            return (nil, nil, nil)
        }
        let bsdFrom = withUnsafePointer(to: &st.f_mntfromname) {
            $0.withMemoryRebound(to: CChar.self, capacity: Int(MAXPATHLEN)) {
                String(cString: $0)
            }
        }
        guard bsdFrom.hasPrefix("/dev/"),
              let session = DASessionCreate(kCFAllocatorDefault),
              let disk = DADiskCreateFromBSDName(kCFAllocatorDefault, session, bsdFrom),
              let desc = DADiskCopyDescription(disk) as? [String: Any] else {
            return (nil, nil, nil)
        }
        let volUuidRef = desc[kDADiskDescriptionVolumeUUIDKey as String]
        let mediaUuidRef = desc[kDADiskDescriptionMediaUUIDKey as String]
        let volUuid = volUuidRef.flatMap { CFUUIDCreateString(nil, ($0 as! CFUUID)) as String? }
        let mediaUuid = mediaUuidRef.flatMap { CFUUIDCreateString(nil, ($0 as! CFUUID)) as String? }
        let isInternal = desc[kDADiskDescriptionDeviceInternalKey as String] as? Bool
        let volName = desc[kDADiskDescriptionVolumeNameKey as String] as? String
        return (volUuid ?? mediaUuid, isInternal.map { !$0 }, volName)
    }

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
            .volumeTotalCapacityKey,
            .volumeAvailableCapacityKey,
            .volumeAvailableCapacityForImportantUsageKey
        ]

        guard let values = try? targetURL.resourceValues(forKeys: keys),
              let volumeURL = values.volume else {
            return nil
        }

        let mountPath = volumeURL.path
        let normMount = mountPath == "/" ? "/" : (mountPath.hasSuffix("/") ? String(mountPath.dropLast()) : mountPath)

        // Resolve hardware/partition-backed Volume UUID via DiskArbitration first so Mounty/macFUSE mounts
        // preserve the real persistent NTFS/exFAT UUID instead of synthetic transient FUSE UUIDs.
        let daInfo = resolveDiskArbitrationIdentity(mountPath: normMount)
        let volumeId = daInfo.volumeId ?? values.volumeUUIDString ?? "path:\(normMount)"
        let displayName = daInfo.displayName ?? values.volumeName ?? volumeURL.lastPathComponent
        let isExternal = daInfo.isExternal ?? !(values.volumeIsInternal ?? true)
        let isReadOnly = values.volumeIsReadOnly ?? false
        let totalBytes = values.volumeTotalCapacity.map { Int64($0) }
        var freeBytes: Int64? = values.volumeAvailableCapacity.map { Int64($0) }
        if freeBytes == nil, let imp = values.volumeAvailableCapacityForImportantUsage {
            freeBytes = Int64(imp)
        }
        if freeBytes == nil {
            var st = statfs()
            if statfs(normMount, &st) == 0 {
                freeBytes = Int64(st.f_bavail) * Int64(st.f_bsize)
            }
        }
        let fsType = normalizeFsType(values.volumeLocalizedFormatDescription, mountPath: normMount)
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
            freeBytes: freeBytes,
            volumeURLPath: normMount,
            relativeRootPath: relativeRoot
        )
    }

    private static let ignoredVirtualFsTypes: Set<String> = ["nullfs", "devicefs", "autofs", "devfs", "fdesc", "mtmfs"]

    private static func isExternalUserStorage(_ meta: VolumeMetadata) -> Bool {
        guard meta.isExternal else { return false }
        let mp = meta.mountPath
        if mp == "/" || mp.hasPrefix("/System/Volumes") || mp.hasPrefix("/var/") || mp.hasPrefix("/private/var/") || mp.contains("/CoreDevice/DeviceFS") {
            return false
        }
        if ignoredVirtualFsTypes.contains(meta.fsType.lowercased()) {
            return false
        }
        return true
    }

    private static func collectExternalVolumes() -> [VolumeMetadata] {
        let urls = FileManager.default.mountedVolumeURLs(
            includingResourceValuesForKeys: [.volumeUUIDStringKey, .volumeIsInternalKey, .volumeIsReadOnlyKey, .volumeNameKey],
            options: [.skipHiddenVolumes]
        ) ?? []
        var candidatePaths = urls.map { $0.path }
        let mountyRoot = (NSHomeDirectory() as NSString).appendingPathComponent(".mounty")
        if let mountyItems = try? FileManager.default.contentsOfDirectory(atPath: mountyRoot) {
            for item in mountyItems where !item.hasPrefix(".") {
                let p = (mountyRoot as NSString).appendingPathComponent(item)
                var isDir: ObjCBool = false
                if FileManager.default.fileExists(atPath: p, isDirectory: &isDir), isDir.boolValue {
                    candidatePaths.append(p)
                }
            }
        }
        var seen = Set<String>()
        var results: [VolumeMetadata] = []
        for path in candidatePaths {
            if let meta = resolveVolume(forPath: path), isExternalUserStorage(meta), !seen.contains(meta.volumeId) {
                seen.insert(meta.volumeId)
                results.append(meta)
            }
        }
        return results
    }

    static func listMountedVolumes() -> [[String: Any]] {
        collectExternalVolumes().map { $0.toDict() }
    }

    private static func reconcileMountSnapshot(emit: ([String: Any]) -> Void) {
        let current = collectExternalVolumes()
        var currentByPath: [String: VolumeMetadata] = [:]
        for vol in current {
            currentByPath[vol.mountPath] = vol
        }

        // Detect unmounted paths or volumeId replacements first
        for (oldPath, oldVol) in lastKnownMountsByPath {
            if let cur = currentByPath[oldPath], cur.volumeId == oldVol.volumeId {
                continue
            }
            // Also check if same volumeId moved mountPath (e.g., /Volumes/Photos -> ~/.mounty/Photos)
            if current.contains(where: { $0.volumeId == oldVol.volumeId }) {
                continue
            }
            emit([
                "event": "volume",
                "data": [
                    "type": "unmounted",
                    "volumeId": oldVol.volumeId,
                    "mountPath": oldVol.mountPath,
                    "displayName": oldVol.displayName
                ]
            ])
        }

        // Detect newly mounted or changed (mountPath / readOnly) external volumes
        let oldById = Dictionary(uniqueKeysWithValues: lastKnownMountsByPath.values.map { ($0.volumeId, $0) })
        for vol in current {
            let prev = oldById[vol.volumeId]
            if prev == nil || prev?.mountPath != vol.mountPath || prev?.isReadOnly != vol.isReadOnly {
                var payload = vol.toDict()
                payload["type"] = "mounted"
                emit(["event": "volume", "data": payload])
            }
        }

        lastKnownMountsByPath = currentByPath
    }

    static func startWatching(emitEvent: @escaping ([String: Any]) -> Void) {
        daQueue.async {
            if isWatching { return }
            isWatching = true

            // Seed initial snapshot so subsequent diffs only report real changes
            for vol in collectExternalVolumes() {
                lastKnownMountsByPath[vol.mountPath] = vol
            }

            if let session = DASessionCreate(kCFAllocatorDefault) {
                daSession = session
                DASessionSetDispatchQueue(session, daQueue)

                let box = Unmanaged.passRetained(CallbackBox(emitEvent: emitEvent)).toOpaque()

                DARegisterDiskAppearedCallback(session, nil, { _, context in
                    guard let context else { return }
                    let box = Unmanaged<CallbackBox>.fromOpaque(context).takeUnretainedValue()
                    DriveWatcher.reconcileMountSnapshot(emit: box.emitEvent)
                }, box)

                DARegisterDiskDescriptionChangedCallback(session, nil, nil, { _, _, context in
                    guard let context else { return }
                    let box = Unmanaged<CallbackBox>.fromOpaque(context).takeUnretainedValue()
                    DriveWatcher.reconcileMountSnapshot(emit: box.emitEvent)
                }, box)

                DARegisterDiskDisappearedCallback(session, nil, { _, context in
                    guard let context else { return }
                    let box = Unmanaged<CallbackBox>.fromOpaque(context).takeUnretainedValue()
                    DriveWatcher.reconcileMountSnapshot(emit: box.emitEvent)
                }, box)
            }

            let center = NSWorkspace.shared.notificationCenter
            center.addObserver(forName: NSWorkspace.didMountNotification, object: nil, queue: nil) { _ in
                daQueue.async { reconcileMountSnapshot(emit: emitEvent) }
            }
            center.addObserver(forName: NSWorkspace.didUnmountNotification, object: nil, queue: nil) { _ in
                daQueue.async { reconcileMountSnapshot(emit: emitEvent) }
            }

            // Catch Mounty (~/.mounty/*) macFUSE remounts and read-only <-> RW transitions in real time
            let timer = DispatchSource.makeTimerSource(queue: daQueue)
            timer.schedule(deadline: .now() + .seconds(2), repeating: .seconds(2))
            timer.setEventHandler {
                reconcileMountSnapshot(emit: emitEvent)
            }
            timer.resume()
            pollTimer = timer
        }
    }

    private static func isSystemMountPath(_ mp: String) -> Bool {
        mp == "/" || mp.hasPrefix("/System/Volumes") || mp.hasPrefix("/var/") || mp.hasPrefix("/private/var/") || mp.contains("/CoreDevice/DeviceFS")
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
