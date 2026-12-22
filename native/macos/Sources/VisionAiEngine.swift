import Foundation
import Vision
import CoreML
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers
import CRustCore

enum VisionAiEngine {
    private static var visionModel: MLModel?
    private static var textModel: MLModel?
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
        guard let model = try? loadModel(at: modelPath, isText: true),
              let inputArr = try? MLMultiArray(shape: [1, 77], dataType: .int32) else {
            return nil
        }

        let ptr = inputArr.dataPointer.bindMemory(to: Int32.self, capacity: 77)
        let written = tokenizerPath.withCString { tokC in
            text.withCString { txtC in
                fotosk_clip_tokenize(tokC, txtC, ptr, 77)
            }
        }
        guard written == 77 else { return nil }

        let inputName = model.modelDescription.inputDescriptionsByName.keys.first ?? "tokens"
        guard let provider = try? MLDictionaryFeatureProvider(dictionary: [inputName: inputArr]),
              let output = try? model.prediction(from: provider),
              let vec = extractNormalizedVector(from: output) else {
            return nil
        }
        return ["embedding": vec]
    }

    /// Delegates 256x256 luma pixel difference guard to Rust (`fotosk_pixels_differ`).
    static func pixelsDiffer(pathA: String, pathB: String) -> Bool {
        return pathA.withCString { ca in
            pathB.withCString { cb in
                fotosk_pixels_differ(ca, cb)
            }
        }
    }

    /// Delegates 6x5 numbered contact-sheet composition to parallel Rust (`fotosk_compose_contact_sheet`).
    static func composeContactSheet(tiles: [(index: Int, path: String)], outPath: String) -> [String: Any]? {
        let payload = tiles.map { ["index": $0.index, "path": $0.path] as [String: Any] }
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let jsonStr = String(data: data, encoding: .utf8) else {
            return nil
        }
        let count = jsonStr.withCString { jPtr in
            outPath.withCString { oPtr in
                fotosk_compose_contact_sheet(jPtr, oPtr)
            }
        }
        guard count >= 0 else { return nil }
        return ["outPath": outPath, "width": 1380, "height": 1150, "tileCount": Int(count)]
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
