import AppKit
import CryptoKit
import ApplicationServices

// New Outlook for Mac can expose no accounts to AppleScript. Read only the
// sidebar totals, event labels and day geometry, never message or appointment bodies.
let appID = "com.microsoft.Outlook"
func attr<T>(_ el: AXUIElement,_ name: String) -> T? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(el,name as CFString,&value) == .success else { return nil }
    return value as? T
}
func children(_ el: AXUIElement) -> [AXUIElement] { attr(el,"AXChildren") ?? [] }
func role(_ el: AXUIElement) -> String { attr(el,"AXRole") ?? "" }
func desc(_ el: AXUIElement) -> String { attr(el,"AXDescription") ?? "" }
func frame(_ el: AXUIElement) -> CGRect? {
    guard let v:AXValue = attr(el,"AXFrame"), AXValueGetType(v) == .cgRect else {return nil}
    var result = CGRect.zero
    return AXValueGetValue(v,.cgRect,&result) ? result : nil
}
func inbox(_ label:String) -> Int? {
    let text=label.lowercased(with:Locale(identifier:"tr_TR")).replacingOccurrences(of:"ınbox",with:"inbox")
    if ["inbox","gelen kutusu"].contains(text) {return 0}
    guard text.range(of:"^(inbox|gelen kutusu)[;,: (]",options:.regularExpression) != nil,
          text.contains("unread") || text.contains("okunmamış"),
          let r=text.range(of:"[0-9][0-9.,]*",options:.regularExpression) else {return nil}
    return Int(text[r].filter(\.isNumber))
}
func dateOfColumn(_ text:String) -> Date? {
    for id in ["en_US_POSIX","tr_TR"] {
        let df=DateFormatter()
        df.locale=Locale(identifier:id)
        df.timeZone=TimeZone.current
        for format in ["EEE, MMM d, yyyy","EEEE, MMMM d, yyyy","d MMM yyyy EEE","d MMMM yyyy EEEE","EEE, d MMM yyyy"] {
            df.dateFormat=format
            if let day=df.date(from:text){return Calendar.current.startOfDay(for:day)}
        }
    }
    return nil
}
func timeInDay(_ date:Date,_ day:CGRect,_ event:CGRect)->Date?{
    guard day.height>=720, day.height<=12000,event.height>0, event.midX>=day.minX-2,event.midX<=day.maxX+2 else{return nil}
    // Outlook insets a meeting tile by one point at each end. Use the
    // complete scroll document, not the visible viewport or scroll offset.
    let mins = Int(((event.minY-day.minY-1)*1440/day.height).rounded())
    guard mins>=0,mins<1440 else {return nil}
    return Calendar.current.date(bySettingHour:mins/60,minute:mins%60,second:0,of:date)
}
func dockCount()->Int? {
    guard let p=NSRunningApplication.runningApplications(withBundleIdentifier:"com.apple.dock").first else{return nil}
    for list in children(AXUIElementCreateApplication(p.processIdentifier)){
        for el in children(list){
            guard let url:URL=attr(el,"AXURL"),url.lastPathComponent=="Microsoft Outlook.app",
                  Bundle(url:url)?.bundleIdentifier==appID else{continue}
            guard let value:String=attr(el,"AXStatusLabel") else{return nil}
            return Int(value.prefix(while:{$0.isNumber}))
        }
    }
    return nil
}
func milliseconds(_ date: Date) -> Int64 { Int64((date.timeIntervalSince1970 * 1000).rounded()) }
func canceled(_ text:String) -> Bool {
    text.range(of:#"^\s*(cancelled|canceled|[iİı]ptal(?: ed[iİı]ld[iİı])?|declined|redded[iİı]ld[iİı])\s*:"#,
               options:[.regularExpression,.caseInsensitive]) != nil
}

// Outlook labels timed events as "Subject, Microsoft Teams Meeting" in AX.
// Discard location and invitation data before publishing anything to the panel.
func teamsTitle(_ label:String) -> String? {
    guard !canceled(label),
          let separator = label.range(of:#"[,;\n]\s*(?:Microsoft\s+)?Teams\s+(?:Meeting|Toplantısı|Toplantisi)\s*$"#,
                                      options:[.regularExpression,.caseInsensitive]) else {return nil}
    let title=label[..<separator.lowerBound].trimmingCharacters(in:.whitespacesAndNewlines)
    return title.isEmpty ? nil : title
}
func displayTitle(_ title:String) -> String {
    if title.range(of:#"(?i)https?://|msteams:|www\.|@|\n|\r|\.com/|\d{8,}"#,options:.regularExpression) != nil {
        return "Teams toplantısı"
    }
    return String(title.prefix(100))
}
// A day-strip entry is display-only. Keep just the subject before Outlook's
// location separator and never attach event handles, IDs or invitation links.
func agendaEntry(_ label:String, start:Date, end:Date?, now:Date) -> [String:Any]? {
    guard let end, start < end, end.timeIntervalSince(start) < 86400,
          Calendar.current.isDate(start,inSameDayAs:now), !canceled(label) else {return nil}
    let subject=label.prefix { !$0.isNewline && $0 != "," && $0 != ";" }.trimmingCharacters(in:.whitespacesAndNewlines)
    let privateText = #"(?i)://|msteams:|mailto:|tel:|data:|www\.|@|[/\\]|\p{C}|\d{8,}|\.[\p{L}]{2,}|\d+\.\d+\.\d+\.\d+"#
    let unsafe=end <= now || subject.isEmpty || subject.range(of:privateText,options:.regularExpression) != nil
    return ["start":milliseconds(start),"end":milliseconds(end),
            "title":unsafe ? "Etkinlik" : String(subject.prefix(64))]
}
func meetingID(_ label:String,_ date:Date) -> String {
    let data=Data("\(milliseconds(date))\n\(label)".utf8)
    return SHA256.hash(data:data).prefix(16).map{String(format:"%02x",$0)}.joined()
}
func endTime(_ start: Date, day: CGRect, event: CGRect) -> Date? {
    guard day.height>=720, day.height<=12000, event.height>0, event.maxY<=day.maxY+2 else{return nil}
    let minutes=((event.height+2)*1440/day.height).rounded()
    guard minutes>=1, minutes<=1440 else{return nil}
    return start.addingTimeInterval(minutes*60)
}
func nearStart(_ date:Date, now:Date, end:Date?=nil) -> Bool {
    guard date.timeIntervalSince(now)<=300 else{return false}
    if let end {return end>date && now<end}
    return date.timeIntervalSince(now) >= -300
}

func trustedTeams(_ url:URL) -> Bool {
    guard let parts=URLComponents(url:url,resolvingAgainstBaseURL:false),
          parts.scheme?.lowercased()=="https", parts.port==nil, parts.user==nil, parts.password==nil,
          let host=parts.host?.lowercased(),
          ["teams.microsoft.com","teams.live.com","teams.cloud.microsoft"].contains(host) else{return false}
    let path=parts.percentEncodedPath
    guard parts.fragment == nil,
          (parts.queryItems ?? []).allSatisfy({ ["p","context","anon","deeplinkid"].contains($0.name.lowercased()) })
    else{return false}
    if path.range(of:#"^/meet/[0-9]{6,25}/?$"#,options:.regularExpression) != nil{return true}
    return host != "teams.live.com" &&
        path.range(of:#"(?i)^/l/meetup-join/19(?::|%3a)meeting_[a-z0-9_=-]+(?:%3d)*(?:@|%40)thread\.v2/[0-9]+/?$"#,options:.regularExpression) != nil
}
func actions(_ element:AXUIElement) -> [String] {
    var names:CFArray?
    AXUIElementCopyActionNames(element,&names)
    return names as? [String] ?? []
}
func namedAction(_ action:String,_ verbs:[String]) -> Bool {
    let name=action.components(separatedBy:"\n").first ?? ""
    return verbs.contains { name == $0 || name == "Name:" + $0 }
}
func uiTitle(_ node:AXUIElement)->String {
    let title:String=attr(node,"AXTitle") ?? ""
    return title.isEmpty ? desc(node) : title
}
enum Route {
    case link(URL)
    case button(AXUIElement,String)
    func open() -> Bool {
        switch self {
        case let .link(url): return NSWorkspace.shared.open(url)
        case let .button(node,action):
            return AXUIElementPerformAction(node,action as CFString) == .success
        }
    }
}
// The caller scopes these controls to a single validated event or its new popover.
// Never traverse AXLinkedUIElements (other events), browser content or message text.
func joinRoute(_ controls:[AXUIElement]) -> Route? {
    for node in controls where ["AXLink","AXButton"].contains(role(node)) {
        if let url:URL=attr(node,"AXURL") {
            if trustedTeams(url) { return .link(url) }
            continue
        }
        if role(node) != "AXButton" {continue}
        let verbs=["Join Teams Meeting","Join Microsoft Teams Meeting","Teams toplantısına katıl","Microsoft Teams toplantısına katıl"]
        let names=actions(node)
        if let action=names.first(where:{namedAction($0,verbs)}){return .button(node,action)}
        if verbs.contains(where:{$0.caseInsensitiveCompare(uiTitle(node)) == .orderedSame}),
           names.contains("AXPress") {return .button(node,"AXPress")}
    }
    return nil
}
func eventAction(_ nodes:[AXUIElement])->(AXUIElement,String)? {
    // AXCustomActions on the inner button expose "Show event" / "Open event".
    var target:(AXUIElement,String)?
    for verbs in [["Show event","Etkinliği göster"],["Open event","Etkinliği aç"]] {
        for node in nodes where role(node)=="AXButton" {
            if let name=actions(node).first(where:{namedAction($0,verbs)}) {target=(node,name);break}
        }
        if target != nil {break}
    }
    return target
}
struct Candidate {
    let label:String, title:String, date:Date
    let event:AXUIElement, win:AXUIElement
    var end:Date? = nil
    var id:String {meetingID(label,date)}
    var json:[String:Any] {
        let nodes=[event]+children(event)
        var result:[String:Any]=["id":id,"start":milliseconds(date),"title":displayTitle(title),
                                "canJoin":joinRoute(nodes) != nil || eventAction(nodes) != nil]
        if let end { result["end"]=milliseconds(end) }
        return result
    }
}
func distinct(_ candidates:[Candidate]) -> [Candidate] {
    // Identical subjects at the same start minute cannot safely be disambiguated.
    Dictionary(grouping:candidates,by:{$0.id}).values.compactMap{$0.count==1 ? $0.first : nil}
        .sorted{($0.date,$0.id)<($1.date,$1.id)}
}
func descendants(_ node:AXUIElement, _ depth:Int)->[AXUIElement] {
    if depth==0 || !["AXPopover","AXGroup","AXWindow","AXSheet","AXSplitGroup"].contains(role(node)) {return []}
    let sub=Array(children(node).prefix(36))
    return sub+sub.flatMap{descendants($0,depth-1)}
}
func reply(_ status:String,_ mode:String="none")->[String:Any] {["status":status,"mode":mode]}
func openMeeting(_ item:Candidate,app:NSRunningApplication,root:AXUIElement)->[String:Any] {
    let event=item.event,win=item.win
    guard desc(event)==item.label,nearStart(item.date,now:Date(),end:item.end) else{return reply("unavailable")}
    let nodes=[event]+children(event)
    if let route=joinRoute(nodes) {return route.open() ? reply("ok","teams") : reply("error")}
    let target=eventAction(nodes)
    guard let (node,name)=target else{return reply("unavailable")}
    if (attr(win,"AXMinimized") as Bool?)==true {
        guard AXUIElementSetAttributeValue(win,"AXMinimized" as CFString,kCFBooleanFalse) == .success else{return reply("error")}
    }
    _=app.activate(options:[])
    _=AXUIElementPerformAction(win,"AXRaise" as CFString)
    func cards()->[AXUIElement] {
        let windows:[AXUIElement]=attr(root,"AXWindows") ?? []
        var result=[AXUIElement]()
        for card in children(win)+children(event)+windows where role(card)=="AXPopover" {
            guard let owner:AXUIElement=attr(card,"AXParent"),
                  CFEqual(owner,win) || CFEqual(owner,event) else{continue}
            if !result.contains(where:{CFEqual($0,card)}) {result.append(card)}
        }
        return result
    }
    let old=cards()
    guard desc(event)==item.label, AXUIElementPerformAction(node,name as CFString) == .success else{return reply("error")}
    // Only a newly attached popover with this exact subject is eligible.
    // If Outlook doesn't expose a trustworthy route, leave the selected card open.
    for _ in 0..<6 {
        Thread.sleep(forTimeInterval:0.10)
        let fresh=cards().filter{card in !old.contains{CFEqual($0,card)}}
        guard fresh.count==1 else{continue}
        let fields=descendants(fresh[0],4)
        let match=fields.contains{ el in
            guard role(el)=="AXStaticText" else{return false}
            return uiTitle(el)==item.title || (attr(el,"AXValue") as String?)==item.title
        }
        if match,let route=joinRoute(fields) {return route.open() ? reply("ok","teams") : reply("ok","outlook")}
    }
    return reply("ok","outlook")
}
// Only recover a missing calendar in a running, background Outlook. Leave
// the user's existing windows, selected week and mail view alone.
func isCalendarWindow(_ window: AXUIElement) -> Bool {
    children(window).contains { attr($0,"AXIdentifier") as String? == "cal_grid_header_today" }
}
func prepareCalendar() {
    guard AXIsProcessTrusted(), let app=NSRunningApplication.runningApplications(withBundleIdentifier:appID).first,
          !app.isActive, !app.isHidden else {return}
    let root=AXUIElementCreateApplication(app.processIdentifier)
    func windows()->[AXUIElement] {attr(root,"AXWindows") ?? []}
    func main(_ w:AXUIElement)->Bool {attr(w,"AXIdentifier") as String? == "OutlookWindow"}
    func waitFor(_ condition:()->Bool){
        for _ in 0..<18 {
            if condition(){return}
            Thread.sleep(forTimeInterval:0.06)
        }
    }
    guard let prior:[AXUIElement]=attr(root,"AXWindows"), !prior.contains(where:isCalendarWindow) else{return}
    func created() -> AXUIElement? {
        windows().first { w in main(w) && !prior.contains(where:{CFEqual($0,w)}) && isCalendarWindow(w) }
    }
    func navigation(_ window:AXUIElement)->(AXUIElement,AXUIElement)? {
        for bar in children(window) {
            if let button=children(bar).first(where:{role($0)=="AXButton" && ["Calendar","Takvim"].contains(attr($0,"AXHelp") ?? "")}) {
                return (bar,button)
            }
        }
        return nil
    }
    if prior.isEmpty {
        let reopen=Process()
        reopen.executableURL=URL(fileURLWithPath:"/usr/bin/open")
        reopen.arguments=["-g","-b",appID]
        do {try reopen.run()} catch {return}
        waitFor {
            guard let window=windows().first(where:main) else{return false}
            return isCalendarWindow(window) || navigation(window) != nil
        }
    }
    defer {
        if !app.isActive, let window=created() {
            _=AXUIElementSetAttributeValue(window,"AXMinimized" as CFString,kCFBooleanTrue)
        }
    }
    let current=windows()
    guard !app.isActive, !app.isHidden, !current.contains(where:isCalendarWindow),
          let mail=current.first(where:main), let (bar,calendar)=navigation(mail) else{return}
    if prior.isEmpty {
        // Only switch the view of a window just created by this helper.
        guard current.count==1,actions(calendar).contains("AXPress") else{return}
        _=AXUIElementPerformAction(calendar,"AXPress" as CFString)
    } else {
        // Outlook attaches the contextual menu to the navigation bar.
        func menu()->AXUIElement? {children(bar).first{role($0)=="AXMenu"}}
        guard menu()==nil,actions(calendar).contains("AXShowMenu") else{return}
        _=AXUIElementPerformAction(calendar,"AXShowMenu" as CFString)
        waitFor {menu() != nil}
        guard let popup=menu() else{return}
        let choices=children(popup).filter {
            role($0)=="AXMenuItem" && ["Open in New Window","Open in a New Window","Yeni Pencerede Aç"].contains(uiTitle($0))
        }
        guard choices.count==1, let open=choices.first, attr(open,"AXEnabled") as Bool? == true,
              AXUIElementPerformAction(open,"AXPress" as CFString) == .success else {
            _=AXUIElementPerformAction(popup,"AXCancel" as CFString)
            return
        }
    }
    waitFor {created() != nil}
}
func readOutlook(join:String?=nil)->[String:Any] {
    func absent(_ status:String)->[String:Any] {
        join==nil ? ["status":status,"meetings":[],"agenda":[]] : reply(status)
    }
    var candidates=[Candidate]()
    var agenda=[[String:Any]]()
    guard AXIsProcessTrusted() else{return absent("permission")}
    guard let app=NSRunningApplication.runningApplications(withBundleIdentifier:appID).first else{return absent("closed")}
    let root=AXUIElementCreateApplication(app.processIdentifier)
    let wins:[AXUIElement]=attr(root,"AXWindows") ?? []
    let now=Date(),cal=Calendar.current
    var inboxCounts=[Int](),start:Date?
    var today=false,grid=false
    for win in wins.prefix(8) {
        guard attr(win,"AXIdentifier") as String? == "OutlookWindow" else{continue}
        let top=children(win)
        let isCalendar=isCalendarWindow(win)
        for pane in top where role(pane)=="AXSplitGroup" {
            let panels=children(pane)
            if !isCalendar {
                guard let sidebar=panels.first, role(sidebar)=="AXScrollArea",
                      let outline=children(sidebar).first, role(outline)=="AXOutline" else{continue}
                for row in children(outline).prefix(100) where role(row)=="AXRow" {
                    if let cell=children(row).first,let n=inbox(desc(cell)){inboxCounts.append(n)}
                }
                continue
            }
            for group in panels where role(group)=="AXSplitGroup" {
                for page in children(group) where role(page)=="AXGroup" {
                    for scroll in children(page) where attr(scroll,"AXIdentifier") as String? == "GridHourlyView" {
                        guard let doc=children(scroll).first else{continue}
                        for day in children(doc).prefix(14) where role(day)=="AXGroup" {
                            guard let date=dateOfColumn(desc(day)),let bounds=frame(day) else{continue}
                            grid=true
                            let isToday=cal.isDate(date,inSameDayAs:now)
                            if isToday{today=true}
                            if date<cal.startOfDay(for:now.addingTimeInterval(-300)){continue}
                            for event in children(day).prefix(64) where role(event)=="AXButton" {
                                guard let rect=frame(event),let time=timeInDay(date,bounds,rect) else{continue}
                                let end=endTime(time,day:bounds,event:rect)
                                let canJoin=nearStart(time,now:now,end:end)
                                // Keep today's elapsed slots only for the read-only day strip.
                                if time<=now && !canJoin && (join != nil || !isToday || end == nil){continue}
                                let label=desc(event)
                                if canceled(label){continue}
                                if join==nil, isToday, let entry=agendaEntry(label,start:time,end:end,now:now) {
                                    agenda.append(entry)
                                }
                                if time>now && (start==nil || time<start!){start=time}
                                if canJoin,let title=teamsTitle(label) {
                                    candidates.append(Candidate(label:label,title:title,date:time,event:event,win:win,end:end))
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    let unique=today ? distinct(candidates) : []
    if let id=join {
        guard let item=unique.first(where:{$0.id==id}) else{return reply("unavailable")}
        return openMeeting(item,app:app,root:root)
    }
    let badge=inboxCounts.first ?? dockCount()
    let ms=today ? start.map{Int64($0.timeIntervalSince1970*1000)} : nil
    return ["status":today ? "ok" : grid ? "otherWeek":"noWindow",
            "canPrepare":!grid && !app.isActive && !app.isHidden && !wins.contains(where:isCalendarWindow),
            "start":ms as Any,"badge":badge as Any,"inbox":!inboxCounts.isEmpty,
            "agenda":agenda,"meetings":unique.map{$0.json}]
}
AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(),0.1)
let args=Array(CommandLine.arguments.dropFirst())
let output:[String:Any]
if args.isEmpty {output=readOutlook()}
else if Array(args)==["--prepare"] {
    prepareCalendar()
    output=readOutlook()
}
else if args.count==2,args[0]=="--join",args[1].range(of:"^[0-9a-f]{32}$",options:.regularExpression) != nil {
    output=readOutlook(join:args[1])
} else {output=reply("unavailable")}
if let bytes=try? JSONSerialization.data(withJSONObject:output) { FileHandle.standardOutput.write(bytes) }
