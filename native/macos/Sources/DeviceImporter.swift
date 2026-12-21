import Foundation
import ImageCaptureCore

final class DeviceImporter: NSObject, ICDeviceBrowserDelegate, ICCameraDeviceDelegate, ICCameraDeviceDownloadDelegate {
    static let shared = DeviceImporter()

    private let opLock = NSLock()
    private var browser: ICDeviceBrowser?
    private var browserStarted = false
    private var devicesById: [String: ICCameraDevice] = [:]
    private var catalogWaiters: [String: [([String: Any]) -> Void]] = [:]
    private var fileMapByDevice: [String: [String: ICCameraFile]] = [:]
    private var downloadWaiter: ((Error?, String?) -> Void)?
    private var downloadDestDir: URL?
    private var downloadSavedName: String?
    private var eventEmitter: (([String: Any]) -> Void)?

    private override init() {
        super.init()
    }

    func startWatching(emitEvent: @escaping ([String: Any]) -> Void) {
        if Thread.isMainThread {
            self.eventEmitter = emitEvent
            self.ensureBrowserStartedOnMain(waitIfFirstMs: 0)
            return
        }
        DispatchQueue.main.async {
            self.eventEmitter = emitEvent
            self.ensureBrowserStartedOnMain(waitIfFirstMs: 0)
        }
    }

    private func emitDeviceEvent(type: String, cam: ICCameraDevice) {
        let emitter = eventEmitter
        guard let emitter else { return }
        let id = stableDeviceId(cam)
        let count = cam.mediaFiles?.count ?? 0
        var data: [String: Any] = [
            "type": type,
            "deviceId": id,
            "name": cam.name ?? "Apple Device",
            "requiresUnlock": cam.isAccessRestrictedAppleDevice
        ]
        if count > 0 {
            data["itemCount"] = count
        }
        emitter(["event": "device", "data": data])
    }

    private func ensureBrowserStartedOnMain(waitIfFirstMs: Int = 450) {
        var needsInitialWait = false
        let startIfNeeded = {
            if !self.browserStarted {
                let b = ICDeviceBrowser()
                b.delegate = self
                b.browsedDeviceTypeMask = ICDeviceTypeMask(
                    rawValue: ICDeviceTypeMask.camera.rawValue | ICDeviceLocationTypeMask.local.rawValue
                )!
                self.browser = b
                self.browserStarted = true
                b.start()
                needsInitialWait = true
            }
        }
        if Thread.isMainThread {
            startIfNeeded()
        } else {
            let sem = DispatchSemaphore(value: 0)
            DispatchQueue.main.async {
                startIfNeeded()
                sem.signal()
            }
            _ = sem.wait(timeout: .now() + .seconds(5))
        }

        if needsInitialWait && waitIfFirstMs > 0 && !Thread.isMainThread {
            Thread.sleep(forTimeInterval: Double(waitIfFirstMs) / 1000.0)
        }
    }

    private func stableDeviceId(_ dev: ICDevice) -> String {
        if let u = dev.uuidString, !u.isEmpty { return u }
        if let s = dev.serialNumberString, !s.isEmpty { return s }
        if let n = dev.name, !n.isEmpty { return "ic::\(n)" }
        return "ic::\(ObjectIdentifier(dev).hashValue)"
    }

    private func categorizeItem(_ file: ICCameraFile) -> String {
        let name = (file.name ?? "").lowercased()
        let uti = (file.uti ?? "").lowercased()
        if uti.contains("movie") || uti.contains("video") || name.hasSuffix(".mov") || name.hasSuffix(".mp4") || name.hasSuffix(".m4v") || name.hasSuffix(".3gp") {
            return "video"
        }
        if name.contains("screenshot") || name.contains("screen shot") {
            return "screenshot"
        }
        return "photo"
    }

    func listConnectedDevices() -> [[String: Any]] {
        opLock.lock()
        defer { opLock.unlock() }
        ensureBrowserStartedOnMain(waitIfFirstMs: 450)

        var snapshot: [[String: Any]] = []
        var candidates: [ICCameraDevice] = []
        let prepSem = DispatchSemaphore(value: 0)
        DispatchQueue.main.async {
            candidates = self.devicesById.values
                .filter { cam in
                    let t = (cam.transportType ?? "").lowercased()
                    return !t.contains("massstorage")
                }
                .sorted { ($0.name ?? "") < ($1.name ?? "") }
            for cam in candidates where !cam.hasOpenSession {
                cam.delegate = self
                cam.requestOpenSession()
            }
            prepSem.signal()
        }
        _ = prepSem.wait(timeout: .now() + .seconds(5))

        if !candidates.isEmpty {
            Thread.sleep(forTimeInterval: 0.45)
        }

        let sem = DispatchSemaphore(value: 0)
        DispatchQueue.main.async {
            snapshot = candidates.map { cam in
                let id = self.stableDeviceId(cam)
                let transport = (cam.transportType ?? "").lowercased().contains("usb") ? "usb" : (cam.transportType ?? "local")
                let count = cam.mediaFiles?.count ?? 0
                let lockedHint = cam.isAccessRestrictedAppleDevice
                    ? "Unlock your iPhone/iPad and tap Trust This Computer"
                    : (count == 0 ? "Click Scan & Preview Copy to load camera roll" : nil)
                return [
                    "deviceId": id,
                    "name": cam.name ?? "Apple Device",
                    "kind": "ios_usb",
                    "transport": transport,
                    "requiresUnlock": cam.isAccessRestrictedAppleDevice,
                    "isRestricted": cam.isAccessRestrictedAppleDevice,
                    "itemCount": count > 0 ? count : NSNull(),
                    "mountPath": NSNull(),
                    "hint": lockedHint as Any
                ]
            }
            sem.signal()
        }
        _ = sem.wait(timeout: .now() + .seconds(5))
        return snapshot
    }

    func scanDeviceMedia(deviceId: String) -> [[String: Any]] {
        opLock.lock()
        defer { opLock.unlock() }
        ensureBrowserStartedOnMain(waitIfFirstMs: 450)

        var camOpt: ICCameraDevice?
        let findSem = DispatchSemaphore(value: 0)
        DispatchQueue.main.async {
            camOpt = self.devicesById[deviceId]
            findSem.signal()
        }
        _ = findSem.wait(timeout: .now() + .seconds(5))
        guard let cam = camOpt else {
            return []
        }

        let catalogSem = DispatchSemaphore(value: 0)
        var result: [[String: Any]] = []
        let iso = ISO8601DateFormatter()

        DispatchQueue.main.async {
            if let existing = cam.mediaFiles, !existing.isEmpty, !cam.isAccessRestrictedAppleDevice {
                result = self.buildItemsPayload(deviceId: deviceId, cam: cam, iso: iso)
                catalogSem.signal()
                return
            }

            let list = self.catalogWaiters[deviceId] ?? []
            self.catalogWaiters[deviceId] = list + [{ payload in
                result = payload["items"] as? [[String: Any]] ?? []
                catalogSem.signal()
            }]
            cam.delegate = self
            cam.requestOpenSession()
        }

        let waitRes = catalogSem.wait(timeout: .now() + .seconds(20))
        if waitRes == .timedOut {
            let fallbackSem = DispatchSemaphore(value: 0)
            DispatchQueue.main.async {
                self.catalogWaiters.removeValue(forKey: deviceId)
                result = self.buildItemsPayload(deviceId: deviceId, cam: cam, iso: iso)
                fallbackSem.signal()
            }
            _ = fallbackSem.wait(timeout: .now() + .seconds(5))
        }
        return result
    }

    private func buildItemsPayload(deviceId: String, cam: ICCameraDevice, iso: ISO8601DateFormatter) -> [[String: Any]] {
        let files = (cam.mediaFiles ?? []).compactMap { $0 as? ICCameraFile }
        var map: [String: ICCameraFile] = [:]
        var out: [[String: Any]] = []
        for (idx, f) in files.enumerated() {
            let name = f.name ?? "ITEM_\(idx)"
            let tsKey = f.creationDate.map { String(Int($0.timeIntervalSince1970)) } ?? "0"
            let itemId = "\(idx)::\(name)::\(f.fileSize)::\(tsKey)"
            map[itemId] = f
            out.append([
                "itemId": itemId,
                "deviceId": deviceId,
                "filename": name,
                "relPath": NSNull(),
                "uti": f.uti ?? "",
                "category": categorizeItem(f),
                "byteSize": f.fileSize,
                "creationDateIso": f.creationDate.map { iso.string(from: $0) } as Any
            ])
        }
        fileMapByDevice[deviceId] = map
        return out
    }

    func downloadDeviceItem(deviceId: String, itemId: String, destDir: String, destFilename: String) -> (savedPath: String?, error: String?) {
        opLock.lock()
        defer { opLock.unlock() }
        ensureBrowserStartedOnMain(waitIfFirstMs: 200)

        let dlSem = DispatchSemaphore(value: 0)
        var outPath: String?
        var outErr: String?
        let dirURL = URL(fileURLWithPath: destDir)
        try? FileManager.default.createDirectory(at: dirURL, withIntermediateDirectories: true)

        DispatchQueue.main.async {
            guard let cam = self.devicesById[deviceId],
                  let file = self.fileMapByDevice[deviceId]?[itemId] else {
                outErr = "Device or item not found (rescan device and unlock phone)"
                dlSem.signal()
                return
            }
            if cam.isAccessRestrictedAppleDevice {
                outErr = "Device locked; unlock iPhone and tap Trust This Computer"
                dlSem.signal()
                return
            }

            self.downloadDestDir = dirURL
            self.downloadSavedName = destFilename
            self.downloadWaiter = { err, saved in
                outPath = saved
                outErr = err?.localizedDescription
                dlSem.signal()
            }

            let opts: [ICDownloadOption: Any] = [
                .downloadsDirectoryURL: dirURL,
                .saveAsFilename: destFilename,
                .overwrite: true,
                .deleteAfterSuccessfulDownload: false
            ]
            cam.requestDownloadFile(
                file,
                options: opts,
                downloadDelegate: self,
                didDownloadSelector: #selector(self.didDownloadFile(_:error:options:contextInfo:)),
                contextInfo: nil
            )
        }

        if dlSem.wait(timeout: .now() + .seconds(120)) == .timedOut {
            DispatchQueue.main.async {
                self.downloadWaiter = nil
            }
            return (nil, "Timed out downloading item from device")
        }
        return (outPath, outErr)
    }

    // MARK: - ICDeviceBrowserDelegate
    func deviceBrowser(_ browser: ICDeviceBrowser, didAdd device: ICDevice, moreComing: Bool) {
        guard let cam = device as? ICCameraDevice else { return }
        let t = (cam.transportType ?? "").lowercased()
        guard !t.contains("massstorage") else { return }
        let id = stableDeviceId(cam)
        devicesById[id] = cam
        cam.delegate = self
        if !cam.hasOpenSession {
            cam.requestOpenSession()
        }
        emitDeviceEvent(type: "added", cam: cam)
    }

    func deviceBrowser(_ browser: ICDeviceBrowser, didRemove device: ICDevice, moreGoing: Bool) {
        guard let cam = device as? ICCameraDevice else { return }
        let id = stableDeviceId(cam)
        devicesById.removeValue(forKey: id)
        fileMapByDevice.removeValue(forKey: id)
        if let waiters = catalogWaiters.removeValue(forKey: id) {
            for cb in waiters { cb(["items": []]) }
        }
        emitDeviceEvent(type: "removed", cam: cam)
    }

    // MARK: - ICCameraDeviceDelegate
    func didRemove(_ device: ICDevice) {}
    func device(_ device: ICDevice, didOpenSessionWithError error: Error?) {}
    func device(_ device: ICDevice, didCloseSessionWithError error: Error?) {}
    func cameraDevice(_ camera: ICCameraDevice, didAdd items: [ICCameraItem]) {}
    func cameraDevice(_ camera: ICCameraDevice, didRemove items: [ICCameraItem]) {}
    func cameraDevice(_ camera: ICCameraDevice, didRenameItems items: [ICCameraItem]) {}
    func cameraDevice(_ camera: ICCameraDevice, didReceiveThumbnail thumbnail: CGImage?, for item: ICCameraItem, error: Error?) {}
    func cameraDevice(_ camera: ICCameraDevice, didReceiveMetadata metadata: [AnyHashable: Any]?, for item: ICCameraItem, error: Error?) {}
    func cameraDeviceDidChangeCapability(_ camera: ICCameraDevice) {}
    func cameraDevice(_ camera: ICCameraDevice, didReceivePTPEvent eventData: Data) {}
    func cameraDeviceDidRemoveAccessRestriction(_ device: ICDevice) {
        if let cam = device as? ICCameraDevice {
            emitDeviceEvent(type: "unlocked", cam: cam)
        }
    }
    func cameraDeviceDidEnableAccessRestriction(_ device: ICDevice) {}

    func deviceDidBecomeReady(withCompleteContentCatalog device: ICCameraDevice) {
        let id = stableDeviceId(device)
        let iso = ISO8601DateFormatter()
        let items = buildItemsPayload(deviceId: id, cam: device, iso: iso)
        if let waiters = catalogWaiters.removeValue(forKey: id) {
            for cb in waiters { cb(["items": items]) }
        }
        emitDeviceEvent(type: "ready", cam: device)
    }

    @objc func didDownloadFile(_ file: ICCameraFile, error: Error?, options: [String: Any], contextInfo: UnsafeMutableRawPointer?) {
        let savedPath = downloadDestDir?.appendingPathComponent(downloadSavedName ?? (file.name ?? "file")).path
        let cb = downloadWaiter
        downloadWaiter = nil
        cb?(error, error == nil ? savedPath : nil)
    }
}
