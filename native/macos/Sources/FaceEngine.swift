import Foundation
import Vision
import CoreML
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers

final class FaceEngine {
    private static var loadedModel: MLModel?
    private static var loadedModelPath: String?
    private static let modelLock = NSLock()

    private static func getArcFaceModel(at path: String) throws -> MLModel {
        modelLock.lock()
        defer { modelLock.unlock() }
        if let m = loadedModel, loadedModelPath == path {
            return m
        }
        let cfg = MLModelConfiguration()
        cfg.computeUnits = .all
        let m = try MLModel(contentsOf: URL(fileURLWithPath: path), configuration: cfg)
        loadedModel = m
        loadedModelPath = path
        return m
    }

    static func detectAndEmbed(
        sourcePath: String,
        modelPath: String,
        facesCacheDir: String,
        includePets: Bool,
        sniffedMime: String?
    ) -> [String: Any] {
        guard let cgImage = loadUprightCGImage(path: sourcePath, maxEdge: 2048, sniffedMime: sniffedMime) else {
            return ["faces": [] as [[String: Any]], "pets": [] as [[String: Any]]]
        }
        guard let model = try? getArcFaceModel(at: modelPath) else {
            return ["faces": [] as [[String: Any]], "pets": [] as [[String: Any]], "error": "arcface_model_load_failed"]
        }

        let imgW = Double(cgImage.width)
        let imgH = Double(cgImage.height)

        let rectReq = VNDetectFaceRectanglesRequest()
        if #available(macOS 12.0, *) {
            rectReq.revision = VNDetectFaceRectanglesRequestRevision3
        }
        let handler = VNImageRequestHandler(cgImage: cgImage, orientation: .up, options: [:])
        try? handler.perform([rectReq])
        let baseFaces = rectReq.results ?? []

        var faceResults: [[String: Any]] = []
        if !baseFaces.isEmpty {
            let landmarksReq = VNDetectFaceLandmarksRequest()
            landmarksReq.inputFaceObservations = baseFaces
            let qualityReq = VNDetectFaceCaptureQualityRequest()
            qualityReq.inputFaceObservations = baseFaces
            try? handler.perform([landmarksReq, qualityReq])

            let lResults = landmarksReq.results ?? baseFaces
            let qResults = qualityReq.results ?? baseFaces

            for idx in 0..<baseFaces.count {
                let obs = idx < lResults.count ? lResults[idx] : baseFaces[idx]
                let qObs = idx < qResults.count ? qResults[idx] : baseFaces[idx]
                let quality = Double(qObs.faceCaptureQuality ?? 0.5)
                let box = obs.boundingBox
                let pixW = box.width * imgW
                let pixH = box.height * imgH
                let hasEyes = (obs.landmarks?.leftEye != nil) && (obs.landmarks?.rightEye != nil)
                if min(pixW, pixH) < 30.0 || quality < 0.24 || (!hasEyes && quality < 0.35) {
                    continue
                }

                // Extract 112x112 5-point similarity-aligned RGB chip for ArcFace CoreML inference
                guard let chip112 = renderAlignedFaceChip(cgImage: cgImage, obs: obs, outputSize: 112),
                      let embedding = runArcFace(model: model, chip112: chip112) else {
                    continue
                }

                // Save crisp 240x240 public.jpeg face avatar crop to local SSD cache
                let faceId = UUID().uuidString.lowercased()
                let shard = String(faceId.prefix(2))
                let avatarURL = URL(fileURLWithPath: facesCacheDir)
                    .appendingPathComponent(shard)
                    .appendingPathComponent("\(faceId).jpg")

                guard let avatar240 = renderPaddedSquareCrop(cgImage: cgImage, normBox: box, padScale: 1.55, outputSize: 240),
                      saveJpeg(avatar240, to: avatarURL, quality: 0.86) else {
                    continue
                }

                // Convert Vision bottom-left coords to top-left normalized bbox
                let bboxTopLeft: [String: Double] = [
                    "x": Double(box.origin.x),
                    "y": Double(1.0 - box.origin.y - box.size.height),
                    "w": Double(box.size.width),
                    "h": Double(box.size.height)
                ]

                faceResults.append([
                    "faceId": faceId,
                    "avatarPath": avatarURL.path,
                    "bboxNorm": bboxTopLeft,
                    "qualityScore": quality,
                    "embedding": embedding
                ])
            }
        }

        var petResults: [[String: Any]] = []
        if includePets {
            let animalReq = VNRecognizeAnimalsRequest()
            try? handler.perform([animalReq])
            for animal in animalReq.results ?? [] {
                let topLabel = animal.labels.first?.identifier ?? "Pet"
                let faceId = UUID().uuidString.lowercased()
                let shard = String(faceId.prefix(2))
                let avatarURL = URL(fileURLWithPath: facesCacheDir)
                    .appendingPathComponent(shard)
                    .appendingPathComponent("\(faceId).jpg")
                let box = animal.boundingBox
                if let crop = renderPaddedSquareCrop(cgImage: cgImage, normBox: box, padScale: 1.25, outputSize: 160),
                   saveJpeg(crop, to: avatarURL, quality: 0.85) {
                    petResults.append([
                        "faceId": faceId,
                        "avatarPath": avatarURL.path,
                        "label": topLabel,
                        "confidence": Double(animal.confidence),
                        "bboxNorm": [
                            "x": Double(box.origin.x),
                            "y": Double(1.0 - box.origin.y - box.size.height),
                            "w": Double(box.size.width),
                            "h": Double(box.size.height)
                        ]
                    ])
                }
            }
        }

        return ["faces": faceResults, "pets": petResults]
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
        let thumbOpts: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: maxEdge,
            kCGImageSourceShouldCacheImmediately: true
        ]
        return CGImageSourceCreateThumbnailAtIndex(src, 0, thumbOpts as CFDictionary)
    }

    private static func renderAlignedFaceChip(cgImage: CGImage, obs: VNFaceObservation, outputSize: Int) -> CGImage? {
        let w = CGFloat(cgImage.width)
        let h = CGFloat(cgImage.height)
        let box = obs.boundingBox
        let rect = CGRect(x: box.origin.x * w, y: box.origin.y * h, width: box.size.width * w, height: box.size.height * h)
        let outSz = CGFloat(outputSize)

        guard let ctx = CGContext(
            data: nil,
            width: outputSize,
            height: outputSize,
            bitsPerComponent: 8,
            bytesPerRow: outputSize * 4,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else {
            return nil
        }
        ctx.interpolationQuality = .high

        // Fit 4-DOF similarity transform to InsightFace buffalo_l 5-point canonical template (bottom-left CG Y = 112 - topDownY)
        if let landmarks = obs.landmarks,
           let lEye = landmarks.leftEye, !lEye.normalizedPoints.isEmpty,
           let rEye = landmarks.rightEye, !rEye.normalizedPoints.isEmpty {
            let toImg: (CGPoint) -> CGPoint = { pt in
                CGPoint(x: rect.origin.x + pt.x * rect.width, y: rect.origin.y + pt.y * rect.height)
            }
            let pLE = toImg(averagePoint(lEye.normalizedPoints))
            let pRE = toImg(averagePoint(rEye.normalizedPoints))

            var srcPts: [CGPoint] = [pLE, pRE]
            var dstPts: [CGPoint] = [
                CGPoint(x: 38.2946, y: 112.0 - 51.6963),
                CGPoint(x: 73.5318, y: 112.0 - 51.5014)
            ]

            if let nose = landmarks.noseCrest ?? landmarks.nose, !nose.normalizedPoints.isEmpty {
                let rawNose = nose.normalizedPoints.last ?? averagePoint(nose.normalizedPoints)
                srcPts.append(toImg(rawNose))
                dstPts.append(CGPoint(x: 56.0252, y: 112.0 - 71.7366))
            }
            if let lips = landmarks.outerLips, lips.normalizedPoints.count >= 2 {
                let ptsImg = lips.normalizedPoints.map(toImg)
                // Order mouth corners consistently relative to the left->right eye axis
                let ex = pRE.x - pLE.x
                let ey = pRE.y - pLE.y
                let sorted = ptsImg.sorted { ($0.x * ex + $0.y * ey) < ($1.x * ex + $1.y * ey) }
                if let pML = sorted.first, let pMR = sorted.last {
                    srcPts.append(pML)
                    dstPts.append(CGPoint(x: 41.5493, y: 112.0 - 92.3655))
                    srcPts.append(pMR)
                    dstPts.append(CGPoint(x: 70.7299, y: 112.0 - 92.2041))
                }
            }

            if let affine = fitSimilarityTransform(src: srcPts, dst: dstPts, scaleToOutput: outSz / 112.0) {
                ctx.concatenate(affine)
                ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: w, height: h))
                return ctx.makeImage()
            }
        }

        // Fallback when facial landmarks are absent (strong profile)
        let side = max(rect.width, rect.height) * 1.18
        let scale = outSz / max(1, side)
        ctx.translateBy(x: outSz / 2, y: outSz / 2)
        ctx.scaleBy(x: scale, y: scale)
        ctx.translateBy(x: -rect.midX, y: -rect.midY)
        ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: w, height: h))
        return ctx.makeImage()
    }

    private static func fitSimilarityTransform(src: [CGPoint], dst: [CGPoint], scaleToOutput: CGFloat) -> CGAffineTransform? {
        let count = src.count
        guard count >= 2, count == dst.count else { return nil }
        var smx: CGFloat = 0, smy: CGFloat = 0, dmx: CGFloat = 0, dmy: CGFloat = 0
        for i in 0..<count {
            smx += src[i].x; smy += src[i].y
            dmx += dst[i].x * scaleToOutput; dmy += dst[i].y * scaleToOutput
        }
        let n = CGFloat(count)
        smx /= n; smy /= n; dmx /= n; dmy /= n

        var denom: CGFloat = 0, aNum: CGFloat = 0, bNum: CGFloat = 0
        for i in 0..<count {
            let sx = src[i].x - smx
            let sy = src[i].y - smy
            let dx = dst[i].x * scaleToOutput - dmx
            let dy = dst[i].y * scaleToOutput - dmy
            denom += sx * sx + sy * sy
            aNum += sx * dx + sy * dy
            bNum += sx * dy - sy * dx
        }
        guard denom > 1e-6 else { return nil }
        let a = aNum / denom
        let b = bNum / denom
        let tx = dmx - (a * smx - b * smy)
        let ty = dmy - (b * smx + a * smy)
        return CGAffineTransform(a: a, b: b, c: -b, d: a, tx: tx, ty: ty)
    }

    private static func averagePoint(_ pts: [CGPoint]) -> CGPoint {
        var sx: CGFloat = 0
        var sy: CGFloat = 0
        for p in pts { sx += p.x; sy += p.y }
        let n = CGFloat(max(1, pts.count))
        return CGPoint(x: sx / n, y: sy / n)
    }

    private static func renderPaddedSquareCrop(cgImage: CGImage, normBox: CGRect, padScale: CGFloat, outputSize: Int) -> CGImage? {
        let w = CGFloat(cgImage.width)
        let h = CGFloat(cgImage.height)
        let rawSide = max(normBox.width * w, normBox.height * h) * padScale
        let side = min(rawSide, min(w, h))
        var cx = (normBox.origin.x + normBox.size.width * 0.5) * w
        var cy = (normBox.origin.y + normBox.size.height * 0.5) * h
        let half = side * 0.5
        if w >= side {
            cx = min(max(cx, half), w - half)
        }
        if h >= side {
            cy = min(max(cy, half), h - half)
        }

        guard let ctx = CGContext(
            data: nil,
            width: outputSize,
            height: outputSize,
            bitsPerComponent: 8,
            bytesPerRow: outputSize * 4,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue
        ) else {
            return nil
        }
        ctx.interpolationQuality = .high
        ctx.setFillColor(red: 0.08, green: 0.09, blue: 0.12, alpha: 1.0)
        ctx.fill(CGRect(x: 0, y: 0, width: outputSize, height: outputSize))
        let scale = CGFloat(outputSize) / max(1, side)
        ctx.translateBy(x: CGFloat(outputSize) / 2, y: CGFloat(outputSize) / 2)
        ctx.scaleBy(x: scale, y: scale)
        ctx.translateBy(x: -cx, y: -cy)
        ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: w, height: h))
        return ctx.makeImage()
    }

    private static func saveJpeg(_ cgImage: CGImage, to url: URL, quality: Double) -> Bool {
        let dir = url.deletingLastPathComponent()
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        guard let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else {
            return false
        }
        CGImageDestinationAddImage(dest, cgImage, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
        return CGImageDestinationFinalize(dest)
    }

    private static func runArcFace(model: MLModel, chip112: CGImage) -> [Double]? {
        let sz = 112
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
        ctx.draw(chip112, in: CGRect(x: 0, y: 0, width: sz, height: sz))

        guard let inputArray = try? MLMultiArray(shape: [1, 3, 112, 112], dataType: .float32) else {
            return nil
        }
        let ptr = inputArray.dataPointer.bindMemory(to: Float32.self, capacity: 3 * sz * sz)
        let plane = sz * sz
        for i in 0..<plane {
            let base = i * 4
            ptr[i] = (Float32(rgba[base]) - 127.5) / 128.0
            ptr[plane + i] = (Float32(rgba[base + 1]) - 127.5) / 128.0
            ptr[plane * 2 + i] = (Float32(rgba[base + 2]) - 127.5) / 128.0
        }

        let inputName = model.modelDescription.inputDescriptionsByName.keys.first ?? "input_1"
        guard let provider = try? MLDictionaryFeatureProvider(dictionary: [inputName: inputArray]),
              let output = try? model.prediction(from: provider) else {
            return nil
        }

        let outName = output.featureNames.first(where: { output.featureValue(for: $0)?.multiArrayValue != nil })
        guard let outName, let outArr = output.featureValue(for: outName)?.multiArrayValue else {
            return nil
        }

        let count = outArr.count
        var vec = [Double](repeating: 0, count: count)
        var normSq = 0.0
        for i in 0..<count {
            let v = outArr[i].doubleValue
            vec[i] = v
            normSq += v * v
        }
        let norm = sqrt(normSq)
        guard norm > 1e-8 else { return nil }
        for i in 0..<count { vec[i] /= norm }
        return vec
    }
}
