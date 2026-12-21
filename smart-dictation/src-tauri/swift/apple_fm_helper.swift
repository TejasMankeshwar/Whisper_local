import Foundation

#if canImport(FoundationModels)
import FoundationModels
#endif

struct CheckResponse: Codable {
    let available: Bool
    let reason: String?
}

struct CleanRequest: Codable {
    let instructions: String
    let text: String
}

struct CleanResponse: Codable {
    let ok: Bool
    let text: String?
    let error: String?
}

func emitJSON<T: Codable>(_ value: T) {
    let encoder = JSONEncoder()
    if let data = try? encoder.encode(value),
       let text = String(data: data, encoding: .utf8) {
        print(text)
    }
}

func checkAvailability() -> CheckResponse {
    #if canImport(FoundationModels)
    if #available(macOS 26.0, *) {
        switch SystemLanguageModel.default.availability {
        case .available:
            return CheckResponse(available: true, reason: nil)
        case .unavailable(let reason):
            return CheckResponse(available: false, reason: "Unavailable: \(reason)")
        @unknown default:
            return CheckResponse(available: false, reason: "Unknown availability state")
        }
    } else {
        return CheckResponse(available: false, reason: "Requires macOS 26 or later")
    }
    #else
    return CheckResponse(available: false, reason: "Built without FoundationModels SDK")
    #endif
}

@main
struct AppleFMHelper {
    static func main() async {
        let args = CommandLine.arguments
        if args.contains("--check") {
            let status = checkAvailability()
            emitJSON(status)
            exit(status.available ? 0 : 2)
        }

        let inputData = FileHandle.standardInput.readDataToEndOfFile()
        guard let req = try? JSONDecoder().decode(CleanRequest.self, from: inputData) else {
            emitJSON(CleanResponse(ok: false, text: nil, error: "Invalid JSON request on stdin"))
            exit(1)
        }

        #if canImport(FoundationModels)
        if #available(macOS 26.0, *) {
            let availability = SystemLanguageModel.default.availability
            guard case .available = availability else {
                emitJSON(CleanResponse(ok: false, text: nil, error: "Apple Foundation Model unavailable: \(availability)"))
                exit(2)
            }
            do {
                let session = LanguageModelSession(instructions: req.instructions)
                let response = try await session.respond(to: req.text)
                emitJSON(CleanResponse(ok: true, text: response.content, error: nil))
                return
            } catch {
                emitJSON(CleanResponse(ok: false, text: nil, error: error.localizedDescription))
                exit(1)
            }
        } else {
            emitJSON(CleanResponse(ok: false, text: nil, error: "Requires macOS 26 or later"))
            exit(2)
        }
        #else
        emitJSON(CleanResponse(ok: false, text: nil, error: "Built without FoundationModels SDK"))
        exit(2)
        #endif
    }
}
