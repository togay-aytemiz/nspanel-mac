import AppKit
import ApplicationServices

// Keep a stable user-facing identity for macOS Privacy settings.
// The helper can run only the local panel, never a command supplied over HTTP.
let local = FileManager.default.homeDirectoryForCurrentUser
let root = local.appendingPathComponent("Library/Application Support/MasaPaneli/app")
if CommandLine.arguments.dropFirst().first == "--access" {
    let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String:true] as CFDictionary
    print(AXIsProcessTrustedWithOptions(opts) ? "true" : "false")
    exit(0)
}
if CommandLine.arguments.dropFirst().first != root.appendingPathComponent("server.mjs").path {
    NSWorkspace.shared.open(URL(string:"http://127.0.0.1:47831/")!)
    exit(0)
}
let node = Process()
node.executableURL = local.appendingPathComponent(".nvm/versions/node/v24.15.0/bin/node")
node.arguments = [root.appendingPathComponent("server.mjs").path]
node.currentDirectoryURL = root
var env=ProcessInfo.processInfo.environment
env["MASA_NATIVE"] = Bundle.main.bundleURL.path
node.environment=env
do {
    try node.run()
    node.waitUntilExit()
    exit(node.terminationStatus)
} catch {
    fputs("Masa servisi başlatılamadı.\n", stderr)
    exit(1)
}
