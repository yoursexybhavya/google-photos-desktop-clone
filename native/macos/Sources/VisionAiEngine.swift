import Foundation
import Vision
import CoreML
import CoreGraphics
import CoreText
import ImageIO
import UniformTypeIdentifiers

enum VisionAiEngine {
    private static var visionModel: MLModel?
    private static var textModel: MLModel?
    private static var cachedTokenizer: ClipTokenizer?
    private static let lock = NSLock()

    private static func loadModel(at path: String, isText: Bool) throws -> MLModel {
        lock.lock()
        defer { lock.unlock() }
        if isText, let m = textModel { return m }
        if !isText, let m = visionModel { return m }

        let cfg = MLModelConfiguration()
        cfg.computeUnits = .all
        let m = try MLModel(contentsOf: URL(fileURLWithPath: path), configuration: cfg)
        if isText { textModel = m } else { visionModel = m }
        return m
    }

    private static func getTokenizer(at path: String) throws -> ClipTokenizer {
        lock.lock()
        defer { lock.unlock() }
        if let t = cachedTokenizer { return t }
        let t = try ClipTokenizer(path: path)
        cachedTokenizer = t
        return t
    }

    static func recognizeText(sourcePath: String, sniffedMime: String?) -> [String: Any] {
        guard let cgImage = loadUprightCGImage(path: sourcePath, maxEdge: 1600, sniffedMime: sniffedMime) else {
            return ["ocrText": ""]
        }
        let req = VNRecognizeTextRequest()
        req.recognitionLevel = .accurate
        req.usesLanguageCorrection = true
        let handler = VNImageRequestHandler(cgImage: cgImage, orientation: .up, options: [:])
        try? handler.perform([req])

        let lines = (req.results ?? []).compactMap { $0.topCandidates(1).first?.string }
        return ["ocrText": lines.joined(separator: "\n")]
    }

    static func classifyImage(sourcePath: String, sniffedMime: String?) -> [String: Any] {
        guard let cgImage = loadUprightCGImage(path: sourcePath, maxEdge: 1024, sniffedMime: sniffedMime) else {
            return ["labels": [] as [[String: Any]], "isDocument": false, "docType": NSNull()]
        }
        let req = VNClassifyImageRequest()
        let handler = VNImageRequestHandler(cgImage: cgImage, orientation: .up, options: [:])
        try? handler.perform([req])

        let labels: [[String: Any]] = (req.results ?? [])
            .filter { $0.confidence >= 0.18 }
            .prefix(12)
            .map { ["label": $0.identifier, "confidence": Double($0.confidence)] }

        let receiptKeys: Set<String> = ["receipt", "invoice", "tax_form", "bank_statement"]
        let screenshotKeys: Set<String> = ["screenshot", "screen_capture"]
        let documentKeys: Set<String> = ["document", "printed_page", "handwriting", "newspaper", "form", "boarding_pass", "id_card"]
        let suppressKeys: Set<String> = [
            "people", "person", "human", "adult", "child", "baby", "toddler", "teenager", "portrait", "selfie", "crowd",
            "outdoor", "landscape", "mountain", "beach", "ocean", "sea", "sky", "tree", "forest", "grass", "plant",
            "flower", "garden", "park", "street", "road",
            "animal", "dog", "cat", "bird", "pet", "wildlife",
            "clothing", "apparel", "textile", "fabric", "shirt", "jacket", "dress", "sari", "jeans", "footwear", "shoes",
            "furniture", "cabinet", "bed", "bedroom", "sofa", "curtain", "pillow",
            "cake", "birthday_cake", "food", "dessert", "celebration"
        ]

        var hasReceipt = false
        var screenshotScore: Float = 0
        var documentScore: Float = 0
        var printedPageScore: Float = 0
        var hasSuppress = false

        for obs in req.results ?? [] {
            let lower = obs.identifier.lowercased()
            if obs.confidence >= 0.25 {
                if receiptKeys.contains(lower) {
                    hasReceipt = true
                } else if screenshotKeys.contains(lower) {
                    screenshotScore = max(screenshotScore, obs.confidence)
                } else if documentKeys.contains(lower) {
                    documentScore = max(documentScore, obs.confidence)
                    if lower == "printed_page" || lower == "handwriting" || lower == "form" {
                        printedPageScore = max(printedPageScore, obs.confidence)
                    }
                }
            }
            if obs.confidence >= 0.20 && suppressKeys.contains(lower) {
                hasSuppress = true
            }
        }

        let hasScreenshot = screenshotScore >= 0.25
        let hasDocumentLabel = documentScore >= 0.25
        let documentBeatsScreenshot = hasDocumentLabel && documentScore > screenshotScore && (
            printedPageScore >= 0.30 || (documentScore - screenshotScore) >= 0.08 || screenshotScore < 0.35
        )

        var isDocument = false
        var docType: String?
        if hasReceipt {
            isDocument = true
            docType = "receipt"
        } else if hasScreenshot && !documentBeatsScreenshot {
            isDocument = false
            docType = "screenshot"
        } else if hasDocumentLabel {
            isDocument = true
            docType = "document"
        }

        if isDocument {
            let faceReq = VNDetectFaceRectanglesRequest()
            let faceHandler = VNImageRequestHandler(cgImage: cgImage, orientation: .up, options: [:])
            try? faceHandler.perform([faceReq])
            let hasFaces = !(faceReq.results ?? []).isEmpty

            if hasSuppress || hasFaces {
                let textReq = VNRecognizeTextRequest()
                textReq.recognitionLevel = .accurate
                textReq.usesLanguageCorrection = true
                let textHandler = VNImageRequestHandler(cgImage: cgImage, orientation: .up, options: [:])
                try? textHandler.perform([textReq])
                let ocrText = (textReq.results ?? [])
                    .compactMap { $0.topCandidates(1).first?.string }
                    .joined(separator: "\n")
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                let lowerOcr = ocrText.lowercased()
                let docCuePattern = #"\b(receipt|invoice|subtotal|total|tax|amount|bill|statement|form|newspaper|boarding\s+pass|balance\s+due|qty)\b"#
                let hasExplicitOcrCue = lowerOcr.range(of: docCuePattern, options: .regularExpression) != nil
                let confirmed = ocrText.count >= 30 && (docType == "receipt" || hasExplicitOcrCue)
                if !confirmed {
                    isDocument = false
                    docType = nil
                }
            }
        }

        return [
            "labels": labels,
            "isDocument": isDocument,
            "docType": docType ?? NSNull()
        ]
    }

    static func embedImage(sourcePath: String, modelPath: String, sniffedMime: String?) -> [String: Any]? {
        guard let cgImage = loadUprightCGImage(path: sourcePath, maxEdge: 512, sniffedMime: sniffedMime),
              let model = try? loadModel(at: modelPath, isText: false) else {
            return nil
        }

        let sz = 256
        var rgba = [UInt8](repeating: 0, count: sz * sz * 4)
        guard let ctx = CGContext(
            data: &rgba,
            width: sz,
            height: sz,
            bitsPerComponent: 8,
            bytesPerRow: sz * 4,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue
        ) else {
            return nil
        }
        ctx.interpolationQuality = .high
        let iw = CGFloat(cgImage.width)
        let ih = CGFloat(cgImage.height)
        let fSz = CGFloat(sz)
        let scale = max(fSz / max(1.0, iw), fSz / max(1.0, ih))
        let dw = iw * scale
        let dh = ih * scale
        let dx = (fSz - dw) * 0.5
        let dy = (fSz - dh) * 0.5
        ctx.draw(cgImage, in: CGRect(x: dx, y: dy, width: dw, height: dh))

        guard let inputArr = try? MLMultiArray(shape: [1, 3, 256, 256], dataType: .float32) else {
            return nil
        }
        let ptr = inputArr.dataPointer.bindMemory(to: Float32.self, capacity: 3 * sz * sz)
        let plane = sz * sz
        for i in 0..<plane {
            let base = i * 4
            ptr[i] = Float32(rgba[base]) / 255.0
            ptr[plane + i] = Float32(rgba[base + 1]) / 255.0
            ptr[plane * 2 + i] = Float32(rgba[base + 2]) / 255.0
        }

        let inputName = model.modelDescription.inputDescriptionsByName.keys.first ?? "image"
        guard let provider = try? MLDictionaryFeatureProvider(dictionary: [inputName: inputArr]),
              let output = try? model.prediction(from: provider),
              let vec = extractNormalizedVector(from: output) else {
            return nil
        }
        return ["embedding": vec]
    }

    static func embedText(text: String, modelPath: String, tokenizerPath: String) -> [String: Any]? {
        guard let tokenizer = try? getTokenizer(at: tokenizerPath),
              let model = try? loadModel(at: modelPath, isText: true),
              let inputArr = try? MLMultiArray(shape: [1, 77], dataType: .int32) else {
            return nil
        }

        let tokenIds = tokenizer.encode(text)
        let ptr = inputArr.dataPointer.bindMemory(to: Int32.self, capacity: 77)
        for i in 0..<77 {
            ptr[i] = i < tokenIds.count ? tokenIds[i] : 0
        }

        let inputName = model.modelDescription.inputDescriptionsByName.keys.first ?? "tokens"
        guard let provider = try? MLDictionaryFeatureProvider(dictionary: [inputName: inputArr]),
              let output = try? model.prediction(from: provider),
              let vec = extractNormalizedVector(from: output) else {
            return nil
        }
        return ["embedding": vec]
    }

    /// Ports claude-photo-sorter/scripts/dupes.py pixels_differ() 256x256 grayscale diff (>0.4% pixels differing by >40 luma).
    static func pixelsDiffer(pathA: String, pathB: String) -> Bool {
        guard let a = renderGray256(path: pathA), let b = renderGray256(path: pathB) else {
            return true
        }
        let diffCount = {
            var count = 0
            for i in 0..<(256 * 256) {
                if abs(Int(a[i]) - Int(b[i])) > 40 {
                    count += 1
                }
            }
            return count
        }()
        return Double(diffCount) / Double(256 * 256) > 0.004
    }

    /// Composes a 6x5 (1380x1150) numbered JPEG contact sheet matching claude-photo-sorter tiles.
    static func composeContactSheet(tiles: [(index: Int, path: String)], outPath: String) -> [String: Any]? {
        let cols = 6
        let rows = 5
        let cellSize = 230
        let width = cols * cellSize
        let height = rows * cellSize

        guard let ctx = CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: width * 4,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue
        ) else {
            return nil
        }

        ctx.setFillColor(CGColor(red: 0.09, green: 0.10, blue: 0.12, alpha: 1.0))
        ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
        ctx.interpolationQuality = .medium

        let font = CTFontCreateWithName("Helvetica-Bold" as CFString, 16, nil)
        let pad = 6
        let inner = cellSize - pad * 2
        var rendered = 0

        for (slot, tile) in tiles.prefix(cols * rows).enumerated() {
            let col = slot % cols
            let row = slot / cols
            let cellX = col * cellSize
            // CoreGraphics origin is bottom-left; top row sits at highest y
            let cellY = height - (row + 1) * cellSize
            let targetRect = CGRect(x: cellX + pad, y: cellY + pad, width: inner, height: inner)

            if let img = loadUprightCGImage(path: tile.path, maxEdge: inner * 2, sniffedMime: nil) {
                let iw = CGFloat(img.width)
                let ih = CGFloat(img.height)
                let scale = min(targetRect.width / iw, targetRect.height / ih)
                let dw = iw * scale
                let dh = ih * scale
                let dx = targetRect.minX + (targetRect.width - dw) * 0.5
                let dy = targetRect.minY + (targetRect.height - dh) * 0.5
                ctx.draw(img, in: CGRect(x: dx, y: dy, width: dw, height: dh))
                rendered += 1
            } else {
                ctx.setFillColor(CGColor(red: 0.22, green: 0.24, blue: 0.28, alpha: 1.0))
                ctx.fill(targetRect)
            }

            // Crisp dark badge with tile index at top-left of cell
            let badgeRect = CGRect(x: cellX + 8, y: cellY + cellSize - 32, width: 34, height: 22)
            ctx.setFillColor(CGColor(red: 0.0, green: 0.0, blue: 0.0, alpha: 0.78))
            ctx.fill(badgeRect)

            let attr = CFAttributedStringCreate(
                kCFAllocatorDefault,
                "\(tile.index)" as CFString,
                [
                    kCTFontAttributeName: font,
                    kCTForegroundColorAttributeName: CGColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 1.0)
                ] as CFDictionary
            )!
            let line = CTLineCreateWithAttributedString(attr)
            ctx.textMatrix = .identity
            ctx.textPosition = CGPoint(x: badgeRect.minX + 6, y: badgeRect.minY + 5)
            CTLineDraw(line, ctx)
        }

        guard let outImage = ctx.makeImage() else { return nil }
        let outUrl = URL(fileURLWithPath: outPath)
        try? FileManager.default.createDirectory(at: outUrl.deletingLastPathComponent(), withIntermediateDirectories: true)
        guard let dest = CGImageDestinationCreateWithURL(outUrl as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else {
            return nil
        }
        CGImageDestinationAddImage(dest, outImage, [kCGImageDestinationLossyCompressionQuality: 0.85] as CFDictionary)
        guard CGImageDestinationFinalize(dest) else { return nil }
        return ["outPath": outPath, "width": width, "height": height, "tileCount": rendered]
    }

    private static func renderGray256(path: String) -> [UInt8]? {
        guard let img = loadUprightCGImage(path: path, maxEdge: 256, sniffedMime: nil) else { return nil }
        var buf = [UInt8](repeating: 0, count: 256 * 256)
        guard let ctx = CGContext(
            data: &buf,
            width: 256,
            height: 256,
            bitsPerComponent: 8,
            bytesPerRow: 256,
            space: CGColorSpaceCreateDeviceGray(),
            bitmapInfo: CGImageAlphaInfo.none.rawValue
        ) else {
            return nil
        }
        ctx.interpolationQuality = .low
        ctx.draw(img, in: CGRect(x: 0, y: 0, width: 256, height: 256))
        return buf
    }

    private static func extractNormalizedVector(from output: MLFeatureProvider) -> [Double]? {
        let outName = output.featureNames.first(where: { output.featureValue(for: $0)?.multiArrayValue != nil })
        guard let outName, let arr = output.featureValue(for: outName)?.multiArrayValue else { return nil }
        var vec = [Double](repeating: 0, count: arr.count)
        var normSq = 0.0
        for i in 0..<arr.count {
            let v = arr[i].doubleValue
            vec[i] = v
            normSq += v * v
        }
        let norm = sqrt(normSq)
        guard norm > 1e-8 else { return nil }
        for i in 0..<vec.count { vec[i] /= norm }
        return vec
    }

    private static func loadUprightCGImage(path: String, maxEdge: Int, sniffedMime: String?) -> CGImage? {
        let url = URL(fileURLWithPath: path)
        var opts: [CFString: Any] = [kCGImageSourceShouldCache: false]
        if sniffedMime == "image/jpeg" { opts[kCGImageSourceTypeIdentifierHint] = UTType.jpeg.identifier }
        else if sniffedMime == "image/heic" { opts[kCGImageSourceTypeIdentifierHint] = UTType.heic.identifier }
        else if sniffedMime == "image/png" { opts[kCGImageSourceTypeIdentifierHint] = UTType.png.identifier }

        let src = CGImageSourceCreateWithURL(url as CFURL, opts as CFDictionary)
            ?? CGImageSourceCreateWithURL(url as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary)
        guard let src else { return nil }
        return CGImageSourceCreateThumbnailAtIndex(src, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: maxEdge,
            kCGImageSourceShouldCacheImmediately: true
        ] as CFDictionary)
    }
}

private final class ClipTokenizer {
    let sotTokenId: Int32
    let eotTokenId: Int32
    let contextLength: Int
    let byteEncoder: [UInt8: String]
    let encoder: [String: Int32]
    let bpeRanks: [String: Int]
    let tokenRegex: NSRegularExpression

    init(path: String) throws {
        let data = try Data(contentsOf: URL(fileURLWithPath: path))
        let json = try JSONSerialization.jsonObject(with: data) as? [String: Any] ?? [:]
        sotTokenId = Int32((json["sotTokenId"] as? NSNumber)?.intValue ?? 49406)
        eotTokenId = Int32((json["eotTokenId"] as? NSNumber)?.intValue ?? 49407)
        contextLength = (json["contextLength"] as? NSNumber)?.intValue ?? 77

        var bMap: [UInt8: String] = [:]
        if let rawByteMap = json["byteEncoder"] as? [String: String] {
            for (k, v) in rawByteMap {
                if let byte = UInt8(k) { bMap[byte] = v }
            }
        }
        byteEncoder = bMap

        var encMap: [String: Int32] = [:]
        if let rawEnc = json["encoder"] as? [String: NSNumber] {
            for (k, v) in rawEnc { encMap[k] = v.int32Value }
        }
        encoder = encMap

        var ranks: [String: Int] = [:]
        if let merges = json["merges"] as? [[String]] {
            for (idx, pair) in merges.enumerated() where pair.count == 2 {
                ranks["\(pair[0])\u{0000}\(pair[1])"] = idx
            }
        }
        bpeRanks = ranks
        tokenRegex = try NSRegularExpression(
            pattern: "'s|'t|'re|'ve|'m|'ll|'d|[\\p{L}]+|[\\p{N}]|[^\\s\\p{L}\\p{N}]+",
            options: [.caseInsensitive]
        )
    }

    func encode(_ text: String) -> [Int32] {
        let clean = text.trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
            .lowercased()
        var bpeTokens: [Int32] = [sotTokenId]
        let nsRange = NSRange(clean.startIndex..<clean.endIndex, in: clean)

        for match in tokenRegex.matches(in: clean, range: nsRange) {
            guard let r = Range(match.range, in: clean) else { continue }
            let wordBytes = Array(String(clean[r]).utf8)
            let mapped = wordBytes.compactMap { byteEncoder[$0] }.joined()
            for piece in bpe(mapped) {
                if let tokId = encoder[piece] {
                    bpeTokens.append(tokId)
                }
            }
        }

        if bpeTokens.count >= contextLength - 1 {
            bpeTokens = Array(bpeTokens.prefix(contextLength - 1))
        }
        bpeTokens.append(eotTokenId)
        while bpeTokens.count < contextLength {
            bpeTokens.append(0)
        }
        return bpeTokens
    }

    private func bpe(_ token: String) -> [String] {
        if token.isEmpty { return [] }
        var word = token.map { String($0) }
        word[word.count - 1] = word[word.count - 1] + "</w>"
        if word.count == 1 { return word }

        while word.count > 1 {
            var bestIdx = -1
            var bestRank = Int.max
            for i in 0..<(word.count - 1) {
                let key = "\(word[i])\u{0000}\(word[i + 1])"
                if let r = bpeRanks[key], r < bestRank {
                    bestRank = r
                    bestIdx = i
                }
            }
            if bestIdx == -1 { break }
            let merged = word[bestIdx] + word[bestIdx + 1]
            word.replaceSubrange(bestIdx...(bestIdx + 1), with: [merged])
        }
        return word
    }
}
