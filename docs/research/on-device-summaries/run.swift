// Puts the made-up emails in src/evals/retelling.json through Apple's on-device model.
// Needs a Mac with Apple Intelligence on. From this folder:
//   swiftc -O run.swift -o /tmp/ondevice && /tmp/ondevice prompt.txt /tmp/out.json ../../../src/evals/retelling.json
import Foundation
import FoundationModels
struct Mail: Codable { let id, sender, subject, body: String }
let mails = try! JSONDecoder().decode([Mail].self, from: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[3])))
let rules = try! String(contentsOfFile: CommandLine.arguments[1], encoding: .utf8)
let model = SystemLanguageModel(guardrails: .permissiveContentTransformations)
var out: [[String: String]] = []
for m in mails {
  let session = LanguageModelSession(model: model, instructions: rules)
  let t = Date()
  var text = ""
  do {
    let r = try await session.respond(to: "From: \(m.sender)\nSubject: \(m.subject)\nEmail:\n<<<\n\(m.body)\n>>>\n\nWhat does \(m.sender) say or want? One sentence.", options: GenerationOptions(sampling: .greedy, maximumResponseTokens: 80))
    text = r.content
  } catch { text = "ERROR \(error)".prefix(160).description }
  let ms = Int(Date().timeIntervalSince(t) * 1000)
  print("\(m.id) [\(ms)ms] \(text)")
  out.append(["id": m.id, "text": text])
}
try! JSONEncoder().encode(out).write(to: URL(fileURLWithPath: CommandLine.arguments[2]))
