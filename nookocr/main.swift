import Foundation
import Vision
import AppKit

// nookocr <image-path>
// 从图片中识别文字，按行输出到 stdout。支持中英文。
// 额外把识别到的 URL 以 "NOOKURL\t<url>" 形式单独输出，便于调用方提取。

guard CommandLine.arguments.count >= 2 else {
    FileHandle.standardError.write("usage: nookocr <image-path>\n".data(using: .utf8)!)
    exit(2)
}

let path = CommandLine.arguments[1]
guard let image = NSImage(contentsOfFile: path),
      let cgImage = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
    FileHandle.standardError.write("cannot load image: \(path)\n".data(using: .utf8)!)
    exit(3)
}

let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.usesLanguageCorrection = true
request.recognitionLanguages = ["zh-Hans", "en-US"]

let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
do {
    try handler.perform([request])
} catch {
    FileHandle.standardError.write("OCR failed: \(error)\n".data(using: .utf8)!)
    exit(4)
}

var lines: [String] = []
if let observations = request.results {
    // Vision 返回顺序不保证，按纵坐标从上到下、横坐标从左到右排序
    let sorted = observations.sorted { a, b in
        let ay = a.boundingBox.origin.y, by = b.boundingBox.origin.y
        if abs(ay - by) > 0.008 { return ay > by }
        return a.boundingBox.origin.x < b.boundingBox.origin.x
    }
    for obs in sorted {
        if let candidate = obs.topCandidates(1).first {
            lines.append(candidate.string)
            // 输出归一化坐标（Vision 坐标系原点在左下）：NOOKTXT\tx\ty\tw\th\ttext
            let b = obs.boundingBox
            let esc = candidate.string.replacingOccurrences(of: "\t", with: " ")
            print(String(format: "NOOKTXT\t%.4f\t%.4f\t%.4f\t%.4f\t%@", b.origin.x, b.origin.y, b.width, b.height, esc))
        }
    }
}

let text = lines.joined(separator: "\n")
print(text)

// 提取 URL：匹配 http(s):// 开头的串，去掉尾部标点
let pattern = #"https?://[^\s<>"'）)、，,。；;]+"#
if let regex = try? NSRegularExpression(pattern: pattern, options: []) {
    let ns = text as NSString
    let matches = regex.matches(in: text, options: [], range: NSRange(location: 0, length: ns.length))
    for m in matches {
        var url = ns.substring(with: m.range)
        while url.hasSuffix(".") || url.hasSuffix(")") || url.hasSuffix("，") { url.removeLast() }
        print("NOOKURL\t\(url)")
    }
}
