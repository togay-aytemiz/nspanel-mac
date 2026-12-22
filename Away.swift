import AppKit
import ApplicationServices
import CoreAudio

// Inspect Finder's Apple menu only. Never post key events or rely on menu order.
func attribute<T>(_ element: AXUIElement, _ name: String) -> T? {
    var result: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, name as CFString, &result) == .success else { return nil }
    return result as? T
}

func children(_ element: AXUIElement) -> [AXUIElement] {
    attribute(element, "AXChildren") ?? []
}

func matchesLock(_ id: String?, _ title: String?, _ key: String?, _ modifiers: Int?) -> Bool {
    // AX uses bit 2 for Control; Command is implicit. Reject any alternate action.
    id == "_lockScreenRequested:" &&
    ["Lock Screen", "Ekranı Kilitle", "Kilit Ekranı"].contains(title ?? "") &&
    key?.uppercased() == "Q" && modifiers == 4
}

func isLockItem(_ item: AXUIElement) -> Bool {
    guard attribute(item, "AXIdentifier") as String? == "_lockScreenRequested:",
          attribute(item, "AXRole") as String? == "AXMenuItem",
          attribute(item, "AXEnabled") as Bool? == true,
          matchesLock(attribute(item, "AXIdentifier"), attribute(item, "AXTitle"),
                      attribute(item, "AXMenuItemCmdChar"), attribute(item, "AXMenuItemCmdModifiers"))
    else { return false }
    var actions: CFArray?
    return AXUIElementCopyActionNames(item, &actions) == .success &&
        (actions as? [String] ?? []).contains("AXPress")
}

func lockItem() -> AXUIElement? {
    guard let finder = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.finder").first,
          let bar: AXUIElement = attribute(AXUIElementCreateApplication(finder.processIdentifier), "AXMenuBar"),
          let apple = children(bar).first,
          ["Apple", "Elma", ""].contains(attribute(apple, "AXTitle") ?? ""),
          let menu = children(apple).first else { return nil }
    let matches = children(menu).filter(isLockItem)
    return matches.count == 1 ? matches.first : nil
}

func session() -> [String: Any]? {
    CGSessionCopyCurrentDictionary() as? [String: Any]
}

func isLocked(_ state: [String: Any]?) -> Bool {
    state?["CGSSessionScreenIsLocked"] as? Bool == true
}

func status(_ state: [String: Any]?) -> String {
    if isLocked(state) { return #"{"locked":true}"# }
    // macOS normally omits the lock flag when the console is unlocked.
    guard let state, state["kCGSSessionOnConsoleKey"] as? Bool == true,
          state["CGSSessionScreenIsLocked"] == nil || state["CGSSessionScreenIsLocked"] is Bool
    else { return #"{"locked":null}"# }
    // kCGAnyInputEventType is a C macro. Read only time since hardware input,
    // without installing an event tap or inspecting any individual event.
    guard let anyInput = CGEventType(rawValue: UInt32.max) else { return #"{"locked":false}"# }
    let idle = CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: anyInput)
    guard idle.isFinite, idle >= 0 else { return #"{"locked":false}"# }
    return #"{"locked":false,"idleSeconds":\#(idle)}"#
}

func run(_ arguments: [String]) -> String {
    if arguments == ["--status"] { return status(session()) }
    if arguments == ["--audio"] {
        // Inspect output streams only. Never record audio or contact a player.
        guard #available(macOS 15.0, *),
              let processes = try? AudioHardwareSystem.shared.processes else { return "unknown" }
        let active = processes.contains { process in
            guard (try? process.isRunningOutput) == true,
                  let id = try? process.bundleID, !id.isEmpty else { return false }
            // System alerts and key sounds aren't media players.
            return id != "systemsoundserverd" && id != "com.apple.systemsoundserverd"
        }
        return active ? "active" : "idle"
    }
    guard arguments == ["--check"] || arguments == ["--lock"] else { return "unavailable" }
    let state = session()
    if isLocked(state) { return "locked" }
    guard state?["kCGSSessionOnConsoleKey"] as? Bool == true else { return "unavailable" }
    guard AXIsProcessTrusted() else { return "permission" }
    AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), 0.25)
    guard let item = lockItem() else { return "unavailable" }
    guard arguments == ["--lock"] else { return "ready" }
    guard isLockItem(item) else { return "unavailable" }
    // Only the session flag counts as confirmation, including if AX times out.
    let result = AXUIElementPerformAction(item, kAXPressAction as CFString)
    let deadline = ProcessInfo.processInfo.systemUptime + 2
    repeat {
        if isLocked(session()) { return "locked" }
        Thread.sleep(forTimeInterval: 0.08)
    } while ProcessInfo.processInfo.systemUptime < deadline
    return result == .apiDisabled ? "permission" : "unverified"
}

print(run(Array(CommandLine.arguments.dropFirst())))
