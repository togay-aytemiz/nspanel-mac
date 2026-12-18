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
func control(_ command: Recorder) -> String {
    guard AXIsProcessTrusted() else { return "permission" }
    guard NSRunningApplication.runningApplications(withBundleIdentifier: bundle).count == 1 else { return "unavailable" }
    let menu = recorderMenu()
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

func classify(_ labels: Set<String>, mic: Bool?, dictating: Bool) -> Snapshot {
    // Resume takes priority over Stop, which remains enabled while paused.
    if !labels.isDisjoint(with: Recorder.resume.labels) {
        return Snapshot(status: "paused", mic: mic, menu: "paused")
    }
    if !labels.isDisjoint(with: Recorder.pause.labels) || !labels.isDisjoint(with: Recorder.stop.labels) {
        return Snapshot(status: "notetaker", mic: mic, menu: "recording")
    }
    let ready = labels.contains("start notetaker")
    let menu = ready ? "ready" : "unknown"
    if dictating || (ready && mic == true) {
        return Snapshot(status: "dictation", mic: mic, menu: menu)
    }
    return Snapshot(status: ready && mic == false ? "idle" : "unavailable", mic: mic, menu: menu)
}

func status() -> Snapshot {
    guard AXIsProcessTrusted(), !NSRunningApplication.runningApplications(withBundleIdentifier: bundle).isEmpty else {
        return Snapshot(status: "unavailable", mic: nil, menu: "unknown")
    }
    let commands: Set<String> = ["stop dictation", "cancel dictation", "finish dictation"]
    let dictating = items("File").contains { commands.contains(title($0).lowercased()) && pressable($0) }
    let labels = Set(items().filter(pressable).map { title($0).lowercased() })
    return classify(labels, mic: wisprInput(), dictating: dictating)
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
if Array(CommandLine.arguments.dropFirst()) == ["--status"] {
    if let json = try? JSONEncoder().encode(status()) {
        print(String(decoding: json, as: UTF8.self))
    } else {
        print(#"{"status":"unavailable","menu":"unknown"}"#)
    }
} else if CommandLine.arguments.count == 2, let command = Recorder(rawValue: CommandLine.arguments[1]) {
    print(control(command))
} else {
    print(run())
}
