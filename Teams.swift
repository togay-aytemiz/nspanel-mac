import AppKit
import ApplicationServices

// Inspect only the Teams Dock item and meeting toolbar. Never log AX content.
let teamsID = "com.microsoft.teams2"
let commands = ["mic", "camera", "share", "leave"]

func attribute<T>(_ element: AXUIElement, _ key: String) -> T? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, key as CFString, &value) == .success else { return nil }
    return value as? T
}

func children(_ element: AXUIElement, limit: Int, onFailure: () -> Void = {}) -> [AXUIElement] {
    var values: CFArray?
    let status = AXUIElementCopyAttributeValues(element, "AXChildren" as CFString, 0, limit, &values)
    if status == .cannotComplete || status == .invalidUIElement { onFailure() }
    guard status == .success else { return [] }
    return values as? [AXUIElement] ?? []
}

func badgeNumber(_ label: String?) -> Int? {
    let text = (label ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    if text.isEmpty { return 0 }
    let digits = text.prefix(while: { $0.isNumber })
    guard text.count == digits.count || text.dropFirst(digits.count) == "+" else { return nil }
    return Int(digits)
}

func dockBadge() -> Int? {
    guard let dock = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.dock").first else { return nil }
    let root = AXUIElementCreateApplication(dock.processIdentifier)
    for list in children(root, limit: 8) {
        for item in children(list, limit: 256) {
            guard let url: URL = attribute(item, "AXURL"),
                  url.lastPathComponent == "Microsoft Teams.app" || url.lastPathComponent == "Teams.app",
                  Bundle(url: url)?.bundleIdentifier == teamsID else { continue }
            return badgeNumber(attribute(item, "AXStatusLabel"))
        }
    }
    return nil
}

func normalize(_ text: String) -> String {
    text.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: Locale(identifier: "en_US_POSIX"))
        .replacingOccurrences(of: "ı", with: "i")
        .split(whereSeparator: { !$0.isLetter && !$0.isNumber })
        .joined(separator: " ")
}

enum Control: Equatable {
    case mic, camera, share, leave, preview
    init?(_ id: String) {
        if id.hasPrefix("prejoin-") || id.hasPrefix("pre-join-") { self = .preview; return }
        switch id {
        case "microphone-button", "mic-button": self = .mic
        case "video-button", "camera-button": self = .camera
        case "share-button", "share-screen-button", "stop-sharing-button", "stop-share-button": self = .share
        case "hangup-button", "hangup-leave-btn": self = .leave
        case "join-now-button", "toggle-video", "toggle-mute": self = .preview
        default: return nil
        }
    }

    // A label names the *next* action. For example, "Unmute" means muted now.
    func state(_ text: String) -> Bool? {
        let label = normalize(text) + " "
        func starts(_ phrases: String...) -> Bool {
            phrases.contains { label.hasPrefix($0 + " ") }
        }
        switch self {
        case .mic:
            if starts("unmute", "mic off", "microphone off", "sesi ac", "sesini ac", "mikrofonu ac", "mikrofonun sesini ac", "mikrofonumun sesini ac", "mikrofon kapali") { return true }
            if starts("mute", "mic on", "microphone on", "sesi kapat", "sesini kapat", "mikrofonu kapat", "mikrofonun sesini kapat", "mikrofonumun sesini kapat", "mikrofon acik", "sessize al") { return false }
        case .camera:
            if starts("turn camera off", "turn off camera", "turn off your camera", "camera on", "kamerayi kapat", "kamerani kapat", "kamera acik") { return true }
            if starts("turn camera on", "turn on camera", "turn on your camera", "camera off", "kamerayi ac", "kamerani ac", "kamera kapali") { return false }
        case .share:
            if starts("stop sharing", "stop presenting", "stop screen sharing", "paylasimi durdur", "paylasmayi durdur", "ekran paylasimini durdur", "sunumu durdur") { return true }
            if starts("share", "paylas", "icerik paylas", "ekrani paylas", "ekranini paylas") { return false }
        case .leave:
            // Never press an "End for everyone" button.
            if starts("leave", "hang up", "ayril", "toplantidan ayril", "aramadan ayril", "aramayi kapat", "kapat") { return true }
        case .preview: break
        }
        return nil
    }
}

struct Button {
    let element: AXUIElement
    let kind: Control
    let state: Bool?
    let enabled: Bool
    var action: String? {
        guard enabled else { return nil }
        switch kind {
        case .mic: return "mic"
        case .camera: return "camera"
        case .share: return state.map { $0 ? "stopShare" : "share" }
        case .leave: return state == true ? "leave" : nil
        case .preview: return nil
        }
    }
}

func readButton(_ el: AXUIElement, role: String) -> Button? {
    guard ["AXButton", "AXCheckBox", "AXPopUpButton", "AXMenuButton", "AXToggleButton"].contains(role) else { return nil }
    let id: String = attribute(el, "AXDOMIdentifier") ?? attribute(el, "AXIdentifier") ?? ""
    guard let kind = Control(id) else { return nil }
    var state: Bool?
    for key in ["AXDescription", "AXTitle", "AXHelp"] {
        guard let label: String = attribute(el, key), let parsed = kind.state(label) else { continue }
        state = parsed
        break
    }
    var actions: CFArray?
    let enabled: Bool = attribute(el, "AXEnabled") ?? false
    let canPress = enabled && AXUIElementCopyActionNames(el, &actions) == .success &&
        (actions as? [String] ?? []).contains("AXPress")
    return Button(element: el, kind: kind, state: state, enabled: canPress)
}

struct Meeting {
    let buttons: [Control: Button]

    init?(_ candidates: [Button]) {
        let groups = Dictionary(grouping: candidates, by: { $0.kind })
        guard groups[.preview] == nil,
              groups[.leave]?.count == 1,
              groups[.mic]?.count == 1,
              groups[.leave]?.first?.action == "leave" else { return nil }
        buttons = groups.compactMapValues { $0.count == 1 ? $0.first : nil }
    }

    var controls: [String] {
        let available = buttons.values.compactMap { $0.action == "stopShare" ? "share" : $0.action }
        return commands.filter(available.contains)
    }

    func press(_ command: String) -> Bool {
        guard let button = buttons.values.first(where: { $0.action == command }) else { return false }
        // Re-read the same handles rather than a focused window or a global
        // keyboard shortcut. The call or share state can change during a scan.
        for kind in Set([Control.leave, .mic, button.kind]) {
            guard let old = buttons[kind],
                  let role: String = attribute(old.element, "AXRole"),
                  let current = readButton(old.element, role: role),
                  current.kind == kind, current.action == old.action, current.state == old.state else { return false }
        }
        return AXUIElementPerformAction(button.element, "AXPress" as CFString) == .success
    }
}

// Teams mirrors its toolbar in a floating call monitor when it loses focus.
// Identify the monitor by its UI element ID, never by the meeting title.
func monitorMarker(_ id: String) -> Bool {
    id == "call-monitor-title-id" || id == "call-monitor-titlebar-recording-indicator-anchor-id"
}

func selectMeeting(_ matches: [(meeting: Meeting, monitor: Bool)],
                   background: Bool = false, command: String? = nil) -> Meeting? {
    if matches.count == 1 { return matches[0].meeting }
    guard matches.count == 2, let primary = matches.first(where: { !$0.monitor })?.meeting,
          let monitor = matches.first(where: { $0.monitor })?.meeting,
          let muted = primary.buttons[.mic]?.state, monitor.buttons[.mic]?.state == muted else { return nil }
    // The floating toolbar can omit camera or sharing. Both windows have
    // a verified Leave button. Reject contradictory states and never combine
    // handles from different windows for a press.
    for kind in [Control.camera, .share] {
        if let a = primary.buttons[kind]?.state, let b = monitor.buttons[kind]?.state, a != b { return nil }
    }
    let preferred = background ? monitor : primary
    let other = background ? primary : monitor
    if let command {
        return preferred.buttons.values.contains { $0.action == command } ? preferred : other
    }
    if preferred.controls.contains("mic") != other.controls.contains("mic") {
        return preferred.controls.contains("mic") ? preferred : other
    }
    return preferred.controls.count >= other.controls.count ? preferred : other
}

func currentMeeting(command: String? = nil) -> (meeting: Meeting?, scan: String) {
    let instances = NSRunningApplication.runningApplications(withBundleIdentifier: teamsID)
    if instances.isEmpty { return (nil, "closed") }
    guard instances.count == 1 else { return (nil, "unknown") }
    let root = AXUIElementCreateApplication(instances[0].processIdentifier)
    guard let windows: [AXUIElement] = attribute(root, "AXWindows"), windows.count <= 10 else { return (nil, "unknown") }
    let deadline = ProcessInfo.processInfo.systemUptime + 0.95
    var found = [(meeting: Meeting, monitor: Bool)]()
    var partial = false
    let skip = Set(["AXStaticText", "AXTextArea", "AXTextField", "AXImage", "AXLink", "AXHeading",
                    "AXOutline", "AXTable", "AXList", "AXRow", "AXMenu", "AXScrollBar", "AXSlider"])
    for window in windows {
        let dialog = attribute(window, "AXSubrole") as String? == "AXSystemDialog"
        var monitor = false
        var queue = [(window, 0)]
        var index = 0
        var candidates = [Button]()
        while index < queue.count {
            if ProcessInfo.processInfo.systemUptime >= deadline { return (nil, "unknown") }
            let (node, depth) = queue[index]
            index += 1
            guard let role: String = attribute(node, "AXRole") else { partial = true; continue }
            if skip.contains(role) { continue }
            if dialog && !monitor && role == "AXGroup" {
                let id: String = attribute(node, "AXDOMIdentifier") ?? attribute(node, "AXIdentifier") ?? ""
                monitor = monitorMarker(id)
            }
            if let button = readButton(node, role: role) {
                candidates.append(button)
                if button.kind == .preview { break }
                continue
            }
            if depth < 28 && queue.count < 1400 && role != "AXButton" {
                for child in children(node, limit: min(90, 1400 - queue.count), onFailure: { partial = true }) {
                    queue.append((child, depth + 1))
                }
            }
        }
        if monitor || candidates.contains(where: { $0.kind == .leave || $0.kind == .mic }) {
            partial = true
        }
        if let meeting = Meeting(candidates) {
            found.append((meeting, monitor))
            if found.count > 2 { return (nil, "unknown") }
        }
    }
    // Only a completed scan without call markers is evidence of a call ending.
    // An inconclusive scan never authorizes a button press.
    if let meeting = selectMeeting(found, background: !instances[0].isActive, command: command) {
        return (meeting, "active")
    }
    return (nil, partial ? "unknown" : "absent")
}

func respond(_ data: [String: Any]) {
    guard let json = try? JSONSerialization.data(withJSONObject: data, options: [.sortedKeys]) else { return }
    FileHandle.standardOutput.write(json)
    print()
}

let args = CommandLine.arguments.dropFirst()
let trusted = AXIsProcessTrusted()
AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), 0.075)
if args.isEmpty {
    let (meeting, scan) = trusted ? currentMeeting() : (nil, "unknown")
    respond(["trusted": trusted, "scan": scan, "badge": (trusted ? dockBadge() : nil) as Any,
             "active": meeting != nil, "muted": meeting?.buttons[.mic]?.state as Any,
             "camera": meeting?.buttons[.camera]?.state as Any,
             "sharing": meeting?.buttons[.share]?.state as Any, "controls": meeting?.controls ?? []])
} else if args.count != 1 || !(commands + ["stopShare"]).contains(args.first ?? "") {
    respond(["ok": false, "error": "Geçersiz Teams işlemi."])
} else if !trusted {
    respond(["ok": false, "error": "Mac’te Erişilebilirlik izni gerekli."])
} else if let meeting = currentMeeting(command: args.first).meeting {
    if meeting.press(args.first!) {
        respond(["ok": true])
    } else {
        respond(["ok": false, "error": "Teams denetimi değişti veya kullanılamıyor."])
    }
} else {
    respond(["ok": false, "error": "Etkin Teams toplantısı doğrulanamadı."])
}
