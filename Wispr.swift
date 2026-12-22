import AppKit
import ApplicationServices
import CoreAudio

// Only inspect direct menu items. Never traverse the past notes
// submenu or use the global shortcut that can also join a scheduled meeting.
func attr<T>(_ el: AXUIElement, _ key: String) -> T? {
    var v: CFTypeRef?
    guard AXUIElementCopyAttributeValue(el, key as CFString, &v) == .success else { return nil }
    return v as? T
}
func children(_ e:AXUIElement) -> [AXUIElement] { attr(e, "AXChildren") ?? [] }
func title(_ e:AXUIElement) -> String { attr(e,"AXTitle") ?? "" }
func pressable(_ e:AXUIElement) -> Bool {
    var names:CFArray?
    return attr(e,"AXEnabled") as Bool? == true &&
        AXUIElementCopyActionNames(e,&names) == .success &&
        (names as? [String] ?? []).contains("AXPress")
}
let bundle = "com.electron.wispr-flow"
func items(_ groupName: String = "Notetaker")->[AXUIElement] {
    guard let app=NSRunningApplication.runningApplications(withBundleIdentifier:bundle).first,
          let bar:AXUIElement=attr(AXUIElementCreateApplication(app.processIdentifier),"AXMenuBar"),
          let group=children(bar).first(where:{title($0)==groupName}),
          let menu=children(group).first else { return [] }
    return children(menu)
}
enum Recorder: String, CaseIterable {
    case pause = "--pause", resume = "--resume", stop = "--stop"
    var labels: Set<String> {
        switch self {
        case .pause: return ["pause notetaker", "pause recording"]
        case .resume: return ["resume notetaker", "resume recording"]
        case .stop: return ["stop notetaker", "finish notetaker", "stop recording", "finish recording"]
        }
    }
    var success: String {
        switch self {
        case .pause: return "paused"
        case .resume: return "resumed"
        case .stop: return "stopped"
        }
    }
    func accepts(_ labels: [String]) -> Bool {
        guard !labels.contains("start notetaker"),
              labels.filter(self.labels.contains).count == 1 else { return false }
        let pause = !Recorder.pause.labels.isDisjoint(with: labels)
        let resume = !Recorder.resume.labels.isDisjoint(with: labels)
        return !(pause && resume)
    }
    func verified(_ labels: [String]) -> Bool {
        switch self {
        case .pause: return Recorder.resume.accepts(labels)
        case .resume: return Recorder.pause.accepts(labels)
        case .stop: return labels.contains("start notetaker") && !hasRecorderControls(labels)
        }
    }
}
func hasRecorderControls(_ labels: [String]) -> Bool {
    Recorder.allCases.contains { !$0.labels.isDisjoint(with: labels) }
}
func recording(_ list:[AXUIElement])->Bool {
    hasRecorderControls(list.map { title($0).lowercased() })
}

// Never redirect a missing meeting control to a global dictation shortcut,
// a submenu, a confirmation dialog, or a different command.
func recorderMenu() -> [(label: String, item: AXUIElement)] {
    items().compactMap { item in
        guard attr(item, "AXRole") as String? == "AXMenuItem",
              pressable(item), children(item).isEmpty else { return nil }
        return (title(item).lowercased(), item)
    }
}
// Flow 1.6 keeps Start Notetaker in the menu during capture. Its floating
// bar and active note expose different accessible names for the same action.
func meetingStopLabel(_ name: String) -> Bool {
    ["Stop Notetaker", "Stop listening", "Notetaker'ı durdur", "Dinlemeyi durdur"]
        .contains(name.replacingOccurrences(of: "’", with: "'"))
}
func meetingStopButton(_ node: AXUIElement) -> Bool {
    guard attr(node,"AXRole") as String? == "AXButton",
          attr(node,"AXHidden") as Bool? != true else { return false }
    return (meetingStopLabel(attr(node,"AXDescription") ?? "") || meetingStopLabel(title(node))) && pressable(node)
}
func stopButton(timeout: TimeInterval = 0.75) -> AXUIElement? {
    let apps = NSRunningApplication.runningApplications(withBundleIdentifier: bundle)
    guard apps.count == 1 else { return nil }
    let root = AXUIElementCreateApplication(apps[0].processIdentifier)
    let windows: [AXUIElement] = attr(root,"AXWindows") ?? []
    // Prefer the floating bar. Skip note text, links, tables and menus.
    func width(_ w: AXUIElement) -> CGFloat {
        var size = CGSize.zero
        if let v: AXValue = attr(w,"AXSize") { AXValueGetValue(v,.cgSize,&size) }
        return size.width
    }
    let containers: Set<String> = ["AXWindow","AXGroup","AXWebArea","AXScrollArea","AXSplitGroup","AXTabGroup","AXToolbar","AXUnknown"]
    let deadline = ProcessInfo.processInfo.systemUptime + timeout
    var remaining = 550
    func find(_ node: AXUIElement, depth: Int) -> AXUIElement? {
        guard depth < 32, remaining > 0, ProcessInfo.processInfo.systemUptime < deadline else { return nil }
        remaining -= 1
        let role: String = attr(node,"AXRole") ?? ""
        if role == "AXButton" { return meetingStopButton(node) ? node : nil }
        guard containers.contains(role) else { return nil }
        for child in children(node).prefix(60) {
            if let match = find(child, depth:depth+1) { return match }
        }
        return nil
    }
    for window in windows.sorted(by:{width($0) < width($1)}) {
        if let button = find(window, depth:0) { return button }
    }
    return nil
}
func explicitDictation() -> Bool {
    let commands: Set<String> = ["stop dictation", "cancel dictation", "finish dictation"]
    return items("File").contains { commands.contains(title($0).lowercased()) && pressable($0) }
}
func stopFromWindow() -> String {
    guard let button = stopButton(), wisprInput() == true, !explicitDictation(),
          meetingStopButton(button) else { return "unavailable" }
    guard AXUIElementPerformAction(button,kAXPressAction as CFString) == .success else { return "unverified" }
    // The menu is static. Require the input to actually close after pressing.
    for _ in 0..<16 {
        Thread.sleep(forTimeInterval:0.12)
        if wisprInput() == false && !meetingStopButton(button) { return "stopped" }
    }
    return "unverified"
}
func control(_ command: Recorder) -> String {
    guard AXIsProcessTrusted() else { return "permission" }
    guard NSRunningApplication.runningApplications(withBundleIdentifier: bundle).count == 1 else { return "unavailable" }
    let menu = recorderMenu()
    if command == .stop && !hasRecorderControls(menu.map(\.label)) {
        return stopFromWindow()
    }
    guard command.accepts(menu.map(\.label)),
          let entry = menu.first(where: { command.labels.contains($0.label) }) else { return "unavailable" }
    let current = recorderMenu()
    guard command.accepts(current.map(\.label)),
          current.contains(where: { $0.label == entry.label && CFEqual($0.item, entry.item) }),
          title(entry.item).lowercased() == entry.label, pressable(entry.item) else { return "unavailable" }
    guard AXUIElementPerformAction(entry.item, kAXPressAction as CFString) == .success else { return "unverified" }
    for _ in 0..<10 {
        Thread.sleep(forTimeInterval: 0.12)
        if command.verified(recorderMenu().map(\.label)) { return command.success }
    }
    return "unverified"
}

// Electron uses several HAL clients. Check their input flags only, without
// starting an audio session, opening the microphone, or reading audio data.
func wisprInput() -> Bool? {
    guard #available(macOS 14.2, *) else { return nil }
    let ids: Set<String> = [bundle, bundle + ".helper", bundle + ".accessibility-mac-app"]
    let system = AudioObjectID(kAudioObjectSystemObject)
    var key = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyProcessObjectList,
                                        mScope: kAudioObjectPropertyScopeGlobal,
                                        mElement: kAudioObjectPropertyElementMain)
    var size: UInt32 = 0
    guard AudioObjectGetPropertyDataSize(system, &key, 0, nil, &size) == noErr else { return nil }
    let stride = MemoryLayout<AudioObjectID>.stride
    if size == 0 { return false }
    var processes = [AudioObjectID](repeating: 0, count: Int(size) / stride)
    guard AudioObjectGetPropertyData(system, &key, 0, nil, &size, &processes) == noErr else { return nil }
    var result: Bool? = false
    for process in processes.prefix(Int(size) / stride) {
        var ref: Unmanaged<CFString>?
        key.mSelector = kAudioProcessPropertyBundleID
        var length = UInt32(MemoryLayout.size(ofValue: ref))
        guard AudioObjectGetPropertyData(process, &key, 0, nil, &length, &ref) == noErr,
              let id = ref?.takeRetainedValue(), ids.contains(id as String) else { continue }
        var input: UInt32 = 0
        key.mSelector = kAudioProcessPropertyIsRunningInput
        length = UInt32(MemoryLayout.size(ofValue: input))
        guard AudioObjectGetPropertyData(process, &key, 0, nil, &length, &input) == noErr else {
            result = nil
            continue
        }
        if input != 0 { return true }
    }
    return result
}

struct Snapshot: Encodable {
    let status: String
    let mic: Bool?
    let menu: String
}

func classify(_ labels: Set<String>, mic: Bool?, dictating: Bool, stopButton: Bool = false) -> Snapshot {
    // Resume takes priority over Stop, which remains enabled while paused.
    if !labels.isDisjoint(with: Recorder.resume.labels) {
        return Snapshot(status: "paused", mic: mic, menu: "paused")
    }
    if !labels.isDisjoint(with: Recorder.pause.labels) || !labels.isDisjoint(with: Recorder.stop.labels) {
        return Snapshot(status: "notetaker", mic: mic, menu: "recording")
    }
    if stopButton && mic == true && !dictating {
        return Snapshot(status: "notetaker", mic: mic, menu: "bar")
    }
    let ready = labels.contains("start notetaker")
    let menu = ready ? "ready" : "unknown"
    if dictating || (ready && mic == true) {
        return Snapshot(status: "dictation", mic: mic, menu: dictating ? "dictation" : menu)
    }
    return Snapshot(status: ready && mic == false ? "idle" : "unavailable", mic: mic, menu: menu)
}

func status(controls: Bool) -> Snapshot {
    guard !NSRunningApplication.runningApplications(withBundleIdentifier: bundle).isEmpty else {
        return Snapshot(status: "unavailable", mic: nil, menu: "unknown")
    }
    guard AXIsProcessTrusted() else {
        return Snapshot(status: "unavailable", mic: controls ? nil : wisprInput(), menu: "unknown")
    }
    let dictating = explicitDictation()
    let labels = Set(items().filter(pressable).map { title($0).lowercased() })
    let mic = wisprInput()
    // Some versions expose the recording only on the floating bar. Bound routine scans.
    let button = mic == true && !dictating && !hasRecorderControls(Array(labels))
        && stopButton(timeout: controls ? 0.75 : 0.20) != nil
    return classify(labels, mic:mic, dictating:dictating, stopButton:button)
}

func run()->String {
    let start=Array(CommandLine.arguments.dropFirst())==["--start"]
    guard AXIsProcessTrusted() else {return "permission"}
    var list=items()
    if start && list.isEmpty {
        for _ in 0..<40 {
            Thread.sleep(forTimeInterval:0.12)
            list=items()
            if !list.isEmpty {break}
        }
    }
    if recording(list) {return "active"}
    if let item=list.first(where:{title($0)=="Start Notetaker"}),pressable(item) {
        if !start {return "ready"}
        guard title(item)=="Start Notetaker",!recording(items()),
              AXUIElementPerformAction(item,kAXPressAction as CFString) == .success else{return "check"}
        for _ in 0..<8 {
            Thread.sleep(forTimeInterval:0.15)
            if recording(items()){return "started"}
        }
        return "sent"
    }
    if start,let item=list.first(where:{title($0)=="Open Notetaker"}),pressable(item),
       AXUIElementPerformAction(item,kAXPressAction as CFString) == .success {return "opened"}
    return "unavailable"
}
AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(),0.2)
let args = Array(CommandLine.arguments.dropFirst())
if args == ["--status"] || args == ["--controls"] {
    if let json = try? JSONEncoder().encode(status(controls:args == ["--controls"])) {
        print(String(decoding: json, as: UTF8.self))
    } else {
        print(#"{"status":"unavailable","menu":"unknown"}"#)
    }
} else if CommandLine.arguments.count == 2, let command = Recorder(rawValue: CommandLine.arguments[1]) {
    print(control(command))
} else {
    print(run())
}
