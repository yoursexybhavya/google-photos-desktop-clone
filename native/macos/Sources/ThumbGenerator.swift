import Foundation
import ImageIO
import AVFoundation
import CoreGraphics
import UniformTypeIdentifiers

enum ThumbGenerator {
    static func generate(
        sourcePath: String,
        outputPath: String,
        maxEdgePx: Int,
        quality: Double,
        mediaType: String,
        sniffedMime: String?
    ) -> [String: Any]? {
        let srcURL = URL(fileURLWithPath: sourcePath)
        let outURL = URL(fileURLWithPath: outputPath)
        let outDir = outURL.deletingLastPathComponent()

        guard FileManager.default.fileExists(atPath: sourcePath) else { return nil }
        try? FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)

        let cgImage: CGImage?
        if mediaType == "video" {
            cgImage = renderVideoPoster(url: srcURL, maxEdgePx: maxEdgePx)
        } else {
            cgImage = renderImageThumbnail(url: srcURL, maxEdgePx: maxEdgePx, sniffedMime: sniffedMime)
        }

        guard let cgImage else { return nil }

        let tempURL = outDir.appendingPathComponent(".\(UUID().uuidString).tmp.jpg")
        guard let dest = CGImageDestinationCreateWithURL(tempURL as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else {
            return nil
        }
        let destProps: [CFString: Any] = [
            kCGImageDestinationLossyCompressionQuality: max(0.1, min(1.0, quality))
        ]
        CGImageDestinationAddImage(dest, cgImage, destProps as CFDictionary)
        guard CGImageDestinationFinalize(dest) else {
            try? FileManager.default.removeItem(at: tempURL)
            return nil
        }

        try? FileManager.default.removeItem(at: outURL)
        do {
            try FileManager.default.moveItem(at: tempURL, to: outURL)
        } catch {
            try? FileManager.default.removeItem(at: tempURL)
            return nil
        }

        let attrs = try? FileManager.default.attributesOfItem(atPath: outputPath)
        let bytesWritten = (attrs?[.size] as? NSNumber)?.intValue ?? 0
        let phash = computeDctPhash64(cgImage)

        return [
            "outputPath": outputPath,
            "width": cgImage.width,
            "height": cgImage.height,
            "bytesWritten": bytesWritten,
            "phash64": String(phash)
        ]
    }

    private static func utiHint(forMime mime: String?) -> String? {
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

    private static func renderImageThumbnail(url: URL, maxEdgePx: Int, sniffedMime: String?) -> CGImage? {
        var sourceOpts: [CFString: Any] = [kCGImageSourceShouldCache: false]
        if let hint = utiHint(forMime: sniffedMime) {
            sourceOpts[kCGImageSourceTypeIdentifierHint] = hint
        }
        var src = CGImageSourceCreateWithURL(url as CFURL, sourceOpts as CFDictionary)
        if src == nil {
            src = CGImageSourceCreateWithURL(url as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary)
        }
        guard let src else { return nil }

        let thumbOpts: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: maxEdgePx,
            kCGImageSourceShouldCacheImmediately: true
        ]
        if let thumb = CGImageSourceCreateThumbnailAtIndex(src, 0, thumbOpts as CFDictionary) {
            return thumb
        }

        // Fallback when source image metadata lacks thumbnail transform support
        return CGImageSourceCreateImageAtIndex(src, 0, nil)
    }

    private static func renderVideoPoster(url: URL, maxEdgePx: Int) -> CGImage? {
        let asset = AVURLAsset(url: url)
        let gen = AVAssetImageGenerator(asset: asset)
        gen.appliesPreferredTrackTransform = true
        gen.maximumSize = CGSize(width: maxEdgePx, height: maxEdgePx)
        gen.requestedTimeToleranceBefore = CMTime(seconds: 1.0, preferredTimescale: 600)
        gen.requestedTimeToleranceAfter = CMTime(seconds: 1.0, preferredTimescale: 600)

        let targetTime = CMTime(seconds: 0.1, preferredTimescale: 600)
        var asyncImage: CGImage?
        let sem = DispatchSemaphore(value: 0)
        gen.generateCGImageAsynchronously(for: targetTime) { cgImg, _, _ in
            asyncImage = cgImg
            sem.signal()
        }
        sem.wait()
        if let asyncImage {
            return asyncImage
        }

        // Fallback to ffmpeg frame grab for .3gp and legacy codecs AVAssetImageGenerator skips
        let ffmpegPaths = ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"]
        guard let bin = ffmpegPaths.first(where: { FileManager.default.fileExists(atPath: $0) }) else {
            return nil
        }
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: bin)
        proc.arguments = [
            "-v", "error",
            "-ss", "0.1",
            "-i", url.path,
            "-frames:v", "1",
            "-vf", "scale='if(gt(iw,ih),min(\(maxEdgePx),iw),-2)':'if(gt(iw,ih),-2,min(\(maxEdgePx),ih))'",
            "-f", "image2pipe",
            "-vcodec", "mjpeg",
            "-"
        ]
        let pipe = Pipe()
        proc.standardOutput = pipe
        proc.standardError = FileHandle.nullDevice
        guard (try? proc.run()) != nil else { return nil }
        let jpegData = pipe.fileHandleForReading.readDataToEndOfFile()
        proc.waitUntilExit()
        guard !jpegData.isEmpty,
              let dataSrc = CGImageSourceCreateWithData(jpegData as CFData, nil) else {
            return nil
        }
        return CGImageSourceCreateImageAtIndex(dataSrc, 0, nil)
    }

    /// Computes a standard 64-bit 8x8 DCT perceptual hash over a 32x32 grayscale sample.
    static func computeDctPhash64(_ image: CGImage) -> Int64 {
        let size = 32
        var pixels = [UInt8](repeating: 0, count: size * size)
        guard let ctx = CGContext(
            data: &pixels,
            width: size,
            height: size,
            bitsPerComponent: 8,
            bytesPerRow: size,
            space: CGColorSpaceCreateDeviceGray(),
            bitmapInfo: CGImageAlphaInfo.none.rawValue
        ) else {
            return 0
        }
        ctx.interpolationQuality = .low
        ctx.draw(image, in: CGRect(x: 0, y: 0, width: size, height: size))

        // Row-wise then column-wise 1D DCT restricted to low-frequency 8x8 block
        var intermediate = [Double](repeating: 0, count: 8 * size)
        let n = Double(size)
        for u in 0..<8 {
            let cu = u == 0 ? sqrt(1.0 / n) : sqrt(2.0 / n)
            for y in 0..<size {
                var sum = 0.0
                let rowOffset = y * size
                for x in 0..<size {
                    sum += Double(pixels[rowOffset + x]) * cos((Double.pi * (2.0 * Double(x) + 1.0) * Double(u)) / (2.0 * n))
                }
                intermediate[y * 8 + u] = cu * sum
            }
        }

        var dctVals = [Double](repeating: 0, count: 64)
        for v in 0..<8 {
            let cv = v == 0 ? sqrt(1.0 / n) : sqrt(2.0 / n)
            for u in 0..<8 {
                var sum = 0.0
                for y in 0..<size {
                    sum += intermediate[y * 8 + u] * cos((Double.pi * (2.0 * Double(y) + 1.0) * Double(v)) / (2.0 * n))
                }
                dctVals[v * 8 + u] = cv * sum
            }
        }

        let ac = Array(dctVals.dropFirst())
        let sorted = ac.sorted()
        let median = (sorted[30] + sorted[31]) * 0.5

        var bits: UInt64 = 0
        for i in 0..<64 {
            if i > 0 && dctVals[i] > median {
                bits |= (1 << UInt64(i))
            }
        }
        return Int64(bitPattern: bits)
    }
}
