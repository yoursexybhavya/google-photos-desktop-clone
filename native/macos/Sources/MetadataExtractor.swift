import Foundation
import ImageIO
import AVFoundation
import UniformTypeIdentifiers
import Cxxhash

enum MetadataExtractor {
    private static let partialChunkBytes = 64 * 1024
    private static let rawExtensions: Set<String> = [".dng", ".cr2", ".nef", ".arw", ".raf", ".orf", ".rw2"]
    private static let videoExtensions: Set<String> = [".mp4", ".mov", ".m4v", ".avi", ".mkv", ".webm", ".3gp"]

    static func computePartialHashXxh3(atPath path: String) -> String? {
        guard let handle = FileHandle(forReadingAtPath: path) else { return nil }
        defer { try? handle.close() }

        guard let attrs = try? FileManager.default.attributesOfItem(atPath: path),
              let sizeNum = attrs[.size] as? NSNumber else {
            return nil
        }
        let fileSize = sizeNum.uint64Value

        guard let state = XXH3_createState() else { return nil }
        defer { XXH3_freeState(state) }
        XXH3_128bits_reset(state)

        func updateWithData(_ data: Data) {
            data.withUnsafeBytes { ptr in
                if let base = ptr.baseAddress {
                    XXH3_128bits_update(state, base, ptr.count)
                }
            }
        }

        if fileSize <= UInt64(partialChunkBytes * 3) {
            if let all = try? handle.readToEnd() {
                updateWithData(all)
            }
        } else {
            if let head = try? handle.read(upToCount: partialChunkBytes) {
                updateWithData(head)
            }
            let midOffset = (fileSize / 2) - UInt64(partialChunkBytes / 2)
            try? handle.seek(toOffset: midOffset)
            if let mid = try? handle.read(upToCount: partialChunkBytes) {
                updateWithData(mid)
            }
            let tailOffset = fileSize - UInt64(partialChunkBytes)
            try? handle.seek(toOffset: tailOffset)
            if let tail = try? handle.read(upToCount: partialChunkBytes) {
                updateWithData(tail)
            }
        }

        var leSize = fileSize.littleEndian
        withUnsafeBytes(of: &leSize) { ptr in
            if let base = ptr.baseAddress {
                XXH3_128bits_update(state, base, MemoryLayout<UInt64>.size)
            }
        }

        let digest = XXH3_128bits_digest(state)
        return String(format: "%016llx%016llx", digest.high64, digest.low64)
    }

    static func sniffMime(atPath path: String, ext: String) -> String {
        guard let handle = FileHandle(forReadingAtPath: path),
              let header = try? handle.read(upToCount: 32) else {
            return fallbackMime(forExt: ext)
        }
        try? handle.close()

        let b = [UInt8](header)
        if b.count >= 3 && b[0] == 0xFF && b[1] == 0xD8 && b[2] == 0xFF {
            return "image/jpeg"
        }
        if b.count >= 8 && b[0] == 0x89 && b[1] == 0x50 && b[2] == 0x4E && b[3] == 0x47 {
            return "image/png"
        }
        if b.count >= 4 && b[0] == 0x47 && b[1] == 0x49 && b[2] == 0x46 && b[3] == 0x38 {
            return "image/gif"
        }
        if b.count >= 2 && b[0] == 0x42 && b[1] == 0x4D {
            return "image/bmp"
        }
        if b.count >= 12 && b[0] == 0x52 && b[1] == 0x49 && b[2] == 0x46 && b[3] == 0x46 {
            if b[8] == 0x57 && b[9] == 0x45 && b[10] == 0x42 && b[11] == 0x50 {
                return "image/webp"
            }
            if b[8] == 0x41 && b[9] == 0x56 && b[10] == 0x49 && b[11] == 0x20 {
                return "video/x-msvideo"
            }
        }
        if b.count >= 4 && ((b[0] == 0x49 && b[1] == 0x49 && b[2] == 0x2A && b[3] == 0x00) ||
                            (b[0] == 0x4D && b[1] == 0x4D && b[2] == 0x00 && b[3] == 0x2A)) {
            if rawExtensions.contains(ext) {
                return ext == ".dng" ? "image/x-adobe-dng" : "image/x-raw"
            }
            return "image/tiff"
        }
        if b.count >= 4 && b[0] == 0x1A && b[1] == 0x45 && b[2] == 0xDF && b[3] == 0xA3 {
            return ext == ".webm" ? "video/webm" : "video/x-matroska"
        }
        if b.count >= 12 && b[4] == 0x66 && b[5] == 0x74 && b[6] == 0x79 && b[7] == 0x70 {
            let brand = String(bytes: b[8..<12], encoding: .ascii)?.lowercased() ?? ""
            if ["heic", "heix", "hevc", "hevx", "mif1", "msf1"].contains(brand) {
                return "image/heic"
            }
            if brand.hasPrefix("3gp") || brand.hasPrefix("3g2") {
                return "video/3gpp"
            }
            if brand == "qt  " {
                return "video/quicktime"
            }
            return "video/mp4"
        }
        return fallbackMime(forExt: ext)
    }

    private static func fallbackMime(forExt ext: String) -> String {
        switch ext.lowercased() {
        case ".jpg", ".jpeg": return "image/jpeg"
        case ".png": return "image/png"
        case ".heic", ".heif": return "image/heic"
        case ".dng": return "image/x-adobe-dng"
        case ".cr2", ".nef", ".arw", ".raf", ".orf", ".rw2": return "image/x-raw"
        case ".gif": return "image/gif"
        case ".webp": return "image/webp"
        case ".bmp": return "image/bmp"
        case ".tif", ".tiff": return "image/tiff"
        case ".mov": return "video/quicktime"
        case ".3gp": return "video/3gpp"
        case ".mkv": return "video/x-matroska"
        case ".webm": return "video/webm"
        case ".avi": return "video/x-msvideo"
        default: return "video/mp4"
        }
    }

    private static func utiHint(forMime mime: String) -> String? {
        switch mime {
        case "image/jpeg": return UTType.jpeg.identifier
        case "image/png": return UTType.png.identifier
        case "image/heic": return UTType.heic.identifier
        case "image/gif": return UTType.gif.identifier
        case "image/tiff": return UTType.tiff.identifier
        case "image/webp": return UTType.webP.identifier
        case "image/bmp": return UTType.bmp.identifier
        case "image/x-adobe-dng": return "com.adobe.raw-image"
        default: return nil
        }
    }

    static func extractBatch(paths: [String]) -> [[String: Any]] {
        return paths.map { extractSingle(path: $0) }
    }

    static func extractSingle(path: String) -> [String: Any] {
        let url = URL(fileURLWithPath: path)
        let ext = "." + url.pathExtension.lowercased()
        let partialHash = computePartialHashXxh3(atPath: path) ?? ""
        let mime = sniffMime(atPath: path, ext: ext)

        let mediaType: String
        if mime.hasPrefix("video/") || videoExtensions.contains(ext) {
            mediaType = "video"
        } else if mime == "image/gif" {
            mediaType = "gif"
        } else if rawExtensions.contains(ext) {
            mediaType = "raw"
        } else {
            mediaType = "photo"
        }

        var result: [String: Any] = [
            "path": path,
            "partialHashXxh3": partialHash,
            "sniffedMime": mime,
            "mediaType": mediaType,
            "width": 0,
            "height": 0,
            "exifOrientation": 1,
            "durationMs": NSNull(),
            "rawDates": [:] as [String: Any],
            "gpsLat": NSNull(),
            "gpsLon": NSNull(),
            "gpsAltM": NSNull(),
            "geoSource": NSNull(),
            "cameraMake": NSNull(),
            "cameraModel": NSNull(),
            "exifJson": NSNull(),
            "contentIdentifier": NSNull()
        ]

        if mediaType == "video" {
            extractVideoMetadata(url: url, into: &result)
        } else {
            extractImageMetadata(url: url, mime: mime, into: &result)
        }
        return result
    }

    private static func extractImageMetadata(url: URL, mime: String, into result: inout [String: Any]) {
        var options: [CFString: Any] = [kCGImageSourceShouldCache: false]
        if let hint = utiHint(forMime: mime) {
            options[kCGImageSourceTypeIdentifierHint] = hint
        }
        var src = CGImageSourceCreateWithURL(url as CFURL, options as CFDictionary)
        var props = src.flatMap { CGImageSourceCopyPropertiesAtIndex($0, 0, nil) as? [CFString: Any] }

        // Retry without hint if hinted decode failed
        if props == nil {
            src = CGImageSourceCreateWithURL(url as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary)
            props = src.flatMap { CGImageSourceCopyPropertiesAtIndex($0, 0, nil) as? [CFString: Any] }
        }

        guard let props else { return }

        var width = (props[kCGImagePropertyPixelWidth] as? NSNumber)?.intValue ?? 0
        var height = (props[kCGImagePropertyPixelHeight] as? NSNumber)?.intValue ?? 0
        let tiff = props[kCGImagePropertyTIFFDictionary] as? [CFString: Any]
        let exif = props[kCGImagePropertyExifDictionary] as? [CFString: Any]
        let gps = props[kCGImagePropertyGPSDictionary] as? [CFString: Any]
        let makerApple = props[kCGImagePropertyMakerAppleDictionary] as? [String: Any]

        let orientation = (props[kCGImagePropertyOrientation] as? NSNumber)?.intValue
            ?? (tiff?[kCGImagePropertyTIFFOrientation] as? NSNumber)?.intValue
            ?? 1

        if (5...8).contains(orientation), width > 0, height > 0 {
            swap(&width, &height)
        }

        result["width"] = width
        result["height"] = height
        result["exifOrientation"] = orientation

        var rawDates: [String: Any] = [:]
        if let dto = exif?[kCGImagePropertyExifDateTimeOriginal] as? String { rawDates["dateTimeOriginal"] = dto }
        if let oto = exif?["OffsetTimeOriginal" as CFString] as? String { rawDates["offsetTimeOriginal"] = oto }
        if let dtd = exif?[kCGImagePropertyExifDateTimeDigitized] as? String { rawDates["dateTimeDigitized"] = dtd }
        if let otd = exif?["OffsetTimeDigitized" as CFString] as? String { rawDates["offsetTimeDigitized"] = otd }
        if let mod = tiff?[kCGImagePropertyTIFFDateTime] as? String { rawDates["modifyDate"] = mod }
        result["rawDates"] = rawDates

        if let make = (tiff?[kCGImagePropertyTIFFMake] as? String)?.trimmingCharacters(in: .whitespaces), !make.isEmpty {
            result["cameraMake"] = make
        }
        if let model = (tiff?[kCGImagePropertyTIFFModel] as? String)?.trimmingCharacters(in: .whitespaces), !model.isEmpty {
            result["cameraModel"] = model
        }

        if let gps,
           let latVal = (gps[kCGImagePropertyGPSLatitude] as? NSNumber)?.doubleValue,
           let lonVal = (gps[kCGImagePropertyGPSLongitude] as? NSNumber)?.doubleValue {
            let latRef = (gps[kCGImagePropertyGPSLatitudeRef] as? String) ?? "N"
            let lonRef = (gps[kCGImagePropertyGPSLongitudeRef] as? String) ?? "E"
            let lat = latRef.uppercased() == "S" ? -abs(latVal) : abs(latVal)
            let lon = lonRef.uppercased() == "W" ? -abs(lonVal) : abs(lonVal)
            if abs(lat) <= 90.0 && abs(lon) <= 180.0 && !(lat == 0.0 && lon == 0.0) {
                result["gpsLat"] = lat
                result["gpsLon"] = lon
                result["geoSource"] = "exif"
                if let altVal = (gps[kCGImagePropertyGPSAltitude] as? NSNumber)?.doubleValue {
                    let altRef = (gps[kCGImagePropertyGPSAltitudeRef] as? NSNumber)?.intValue ?? 0
                    result["gpsAltM"] = altRef == 1 ? -abs(altVal) : abs(altVal)
                }
            }
        }

        // Apple Live Photo Content Identifier tag ("17" in kCGImagePropertyMakerAppleDictionary)
        if let contentId = makerApple?["17"] as? String, !contentId.isEmpty {
            result["contentIdentifier"] = contentId
        }

        var exifDetails: [String: Any] = [:]
        if let lens = exif?[kCGImagePropertyExifLensModel] as? String { exifDetails["lensModel"] = lens }
        if let isoArr = exif?[kCGImagePropertyExifISOSpeedRatings] as? [NSNumber], let first = isoArr.first {
            exifDetails["iso"] = first.intValue
        }
        if let fnum = (exif?[kCGImagePropertyExifFNumber] as? NSNumber)?.doubleValue { exifDetails["fNumber"] = fnum }
        if let exp = (exif?[kCGImagePropertyExifExposureTime] as? NSNumber)?.doubleValue { exifDetails["exposureTime"] = exp }
        if let focal = (exif?[kCGImagePropertyExifFocalLength] as? NSNumber)?.doubleValue { exifDetails["focalLength"] = focal }
        if let flash = (exif?[kCGImagePropertyExifFlash] as? NSNumber)?.intValue { exifDetails["flash"] = flash }
        if let profile = props[kCGImagePropertyProfileName] as? String { exifDetails["colorSpace"] = profile }
        if !exifDetails.isEmpty,
           let json = try? JSONSerialization.data(withJSONObject: exifDetails),
           let jsonStr = String(data: json, encoding: .utf8) {
            result["exifJson"] = jsonStr
        }
    }

    private static func extractVideoMetadata(url: URL, into result: inout [String: Any]) {
        let asset = AVURLAsset(url: url, options: [AVURLAssetPreferPreciseDurationAndTimingKey: false])
        let sem = DispatchSemaphore(value: 0)

        var width = 0
        var height = 0
        var durationMs: Int?
        var creationDateStr: String?
        var iso6709: String?
        var make: String?
        var model: String?
        var contentId: String?

        Task {
            do {
                let dur = try await asset.load(.duration)
                if dur.isNumeric && dur.seconds.isFinite && dur.seconds > 0 {
                    durationMs = Int((dur.seconds * 1000.0).rounded())
                }
                let tracks = try await asset.loadTracks(withMediaType: .video)
                if let first = tracks.first {
                    let natural = try await first.load(.naturalSize)
                    let transform = try await first.load(.preferredTransform)
                    let transformed = CGRect(origin: .zero, size: natural).applying(transform)
                    width = Int(abs(transformed.width).rounded())
                    height = Int(abs(transformed.height).rounded())
                }
                if let cd = try await asset.load(.creationDate),
                   let str = try? await cd.load(.stringValue) {
                    creationDateStr = str
                }
                let metadata = try await asset.load(.metadata)
                for item in metadata {
                    let key = item.commonKey?.rawValue ?? (item.identifier?.rawValue ?? "")
                    let val = try? await item.load(.stringValue)
                    guard let val else { continue }
                    if key.contains("location.ISO6709") || item.commonKey == .commonKeyLocation {
                        iso6709 = val
                    } else if item.commonKey == .commonKeyMake || key.hasSuffix("make") {
                        make = val
                    } else if item.commonKey == .commonKeyModel || key.hasSuffix("model") {
                        model = val
                    } else if key.contains("content.identifier") {
                        contentId = val
                    } else if creationDateStr == nil && item.commonKey == .commonKeyCreationDate {
                        creationDateStr = val
                    }
                }
            } catch {
                // Fall back to ffprobe below if AVFoundation cannot inspect container
            }
            sem.signal()
        }
        _ = sem.wait(timeout: .now() + .seconds(8))

        // Fallback to ffprobe when AVAsset misses dimensions or duration (e.g. .3gp / legacy .mov)
        if width == 0 || height == 0 || durationMs == nil {
            if let probe = runFfprobe(path: url.path) {
                if width == 0, let pw = probe["width"] as? Int { width = pw }
                if height == 0, let ph = probe["height"] as? Int { height = ph }
                if durationMs == nil, let pd = probe["durationMs"] as? Int { durationMs = pd }
                if creationDateStr == nil, let pc = probe["creationDate"] as? String { creationDateStr = pc }
            }
        }

        result["width"] = width
        result["height"] = height
        if let durationMs { result["durationMs"] = durationMs }
        if let creationDateStr {
            result["rawDates"] = ["quicktimeCreationDate": creationDateStr]
        }
        if let make { result["cameraMake"] = make }
        if let model { result["cameraModel"] = model }
        if let contentId { result["contentIdentifier"] = contentId }

        if let iso6709, let coords = parseISO6709(iso6709) {
            result["gpsLat"] = coords.lat
            result["gpsLon"] = coords.lon
            if let alt = coords.alt { result["gpsAltM"] = alt }
            result["geoSource"] = "quicktime"
        }
    }

    private static func parseISO6709(_ value: String) -> (lat: Double, lon: Double, alt: Double?)? {
        let pattern = #"^([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)?"#
        guard let regex = try? NSRegularExpression(pattern: pattern),
              let match = regex.firstMatch(in: value, range: NSRange(value.startIndex..., in: value)),
              let latRange = Range(match.range(at: 1), in: value),
              let lonRange = Range(match.range(at: 2), in: value),
              let lat = Double(value[latRange]),
              let lon = Double(value[lonRange]),
              abs(lat) <= 90.0, abs(lon) <= 180.0,
              !(lat == 0.0 && lon == 0.0) else {
            return nil
        }
        var alt: Double?
        if match.range(at: 3).location != NSNotFound,
           let altRange = Range(match.range(at: 3), in: value) {
            alt = Double(value[altRange])
        }
        return (lat, lon, alt)
    }

    private static func runFfprobe(path: String) -> [String: Any]? {
        let ffprobePaths = ["/opt/homebrew/bin/ffprobe", "/usr/local/bin/ffprobe"]
        guard let bin = ffprobePaths.first(where: { FileManager.default.fileExists(atPath: $0) }) else {
            return nil
        }
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: bin)
        proc.arguments = ["-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", path]
        let pipe = Pipe()
        proc.standardOutput = pipe
        proc.standardError = FileHandle.nullDevice
        guard (try? proc.run()) != nil else { return nil }
        let killTimer = DispatchSource.makeTimerSource(queue: DispatchQueue.global(qos: .utility))
        killTimer.schedule(deadline: .now() + .seconds(10))
        killTimer.setEventHandler {
            if proc.isRunning { proc.terminate() }
        }
        killTimer.resume()
        let out = pipe.fileHandleForReading.readDataToEndOfFile()
        proc.waitUntilExit()
        killTimer.cancel()
        guard let json = try? JSONSerialization.jsonObject(with: out) as? [String: Any] else { return nil }

        var info: [String: Any] = [:]
        if let streams = json["streams"] as? [[String: Any]] {
            if let v = streams.first(where: { ($0["codec_type"] as? String) == "video" }) {
                if let w = v["width"] as? Int { info["width"] = w }
                if let h = v["height"] as? Int { info["height"] = h }
            }
        }
        if let fmt = json["format"] as? [String: Any] {
            if let durStr = fmt["duration"] as? String, let sec = Double(durStr), sec > 0 {
                info["durationMs"] = Int((sec * 1000.0).rounded())
            }
            if let tags = fmt["tags"] as? [String: Any], let ct = tags["creation_time"] as? String {
                info["creationDate"] = ct
            }
        }
        return info
    }
}
