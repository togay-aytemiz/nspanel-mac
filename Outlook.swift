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
func meetingID(_ label:String,_ date:Date) -> String {
    let data=Data("\(milliseconds(date))\n\(label)".utf8)
    return SHA256.hash(data:data).prefix(16).map{String(format:"%02x",$0)}.joined()
}
func nearStart(_ date:Date, now:Date) -> Bool { abs(date.timeIntervalSince(now))<=300 }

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
struct Candidate {
    let label:String, title:String, date:Date
    let event:AXUIElement, win:AXUIElement
    var id:String {meetingID(label,date)}
    var json:[String:Any] {
        ["id":id,"start":milliseconds(date),"title":displayTitle(title),
         "canJoin":joinRoute([event]+children(event)) != nil]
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
    guard desc(event)==item.label,nearStart(item.date,now:Date()) else{return reply("unavailable")}
    let nodes=[event]+children(event)
    if let route=joinRoute(nodes) {return route.open() ? reply("ok","teams") : reply("error")}
    // AXCustomActions on the inner button expose "Show event" / "Open event".
    var target:(AXUIElement,String)?
    for verbs in [["Show event","Etkinliği göster"],["Open event","Etkinliği aç"]] {
        for node in nodes where role(node)=="AXButton" {
            if let name=actions(node).first(where:{namedAction($0,verbs)}) {target=(node,name);break}
        }
        if target != nil {break}
    }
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
func readOutlook(join:String?=nil)->[String:Any] {
    func absent(_ status:String)->[String:Any] {
        join==nil ? ["status":status,"meetings":[]] : reply(status)
    }
    var candidates=[Candidate]()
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
        let isCalendar=top.contains{attr($0,"AXIdentifier") as String? == "cal_grid_header_today"}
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
                            if cal.isDate(date,inSameDayAs:now){today=true}
                            if date<cal.startOfDay(for:now.addingTimeInterval(-300)){continue}
                            for event in children(day).prefix(64) where role(event)=="AXButton" {
                                guard let rect=frame(event),let time=timeInDay(date,bounds,rect),time >= now.addingTimeInterval(-300) else{continue}
                                let label=desc(event)
                                if canceled(label){continue}
                                if time>now && (start==nil || time<start!){start=time}
                                if nearStart(time,now:now),let title=teamsTitle(label) {
                                    candidates.append(Candidate(label:label,title:title,date:time,event:event,win:win))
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
    return ["status":today ? "ok" : grid ? "otherWeek":"noWindow", "start":ms as Any,"badge":badge as Any,"inbox":!inboxCounts.isEmpty,"meetings":unique.map{$0.json}]
}
AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(),0.1)
let args=Array(CommandLine.arguments.dropFirst())
let output:[String:Any]
if args.isEmpty {output=readOutlook()}
else if args.count==2,args[0]=="--join",args[1].range(of:"^[0-9a-f]{32}$",options:.regularExpression) != nil {
    output=readOutlook(join:args[1])
} else {output=reply("unavailable")}
if let bytes=try? JSONSerialization.data(withJSONObject:output) { FileHandle.standardOutput.write(bytes) }
