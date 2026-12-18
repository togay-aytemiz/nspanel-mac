import AppKit
import ApplicationServices

// New Outlook for Mac can expose no accounts to AppleScript. Read only the
// sidebar totals and day-column geometry, never the message/appointment body.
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
func readOutlook()->[String:Any] {
    guard AXIsProcessTrusted() else{return ["status":"permission"]}
    guard let app=NSRunningApplication.runningApplications(withBundleIdentifier:appID).first else{return ["status":"closed"]}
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
                            if date<cal.startOfDay(for:now){continue}
                            for event in children(day).prefix(64) where role(event)=="AXButton" {
                                guard let rect=frame(event),let time=timeInDay(date,bounds,rect),time>now else{continue}
                                if desc(event).range(of:"^(cancelled|canceled|iptal edildi|iptal):", options:[.regularExpression,.caseInsensitive]) != nil {continue}
                                if start==nil || time<start!{start=time}
                            }
                        }
                    }
                }
            }
        }
    }
    let badge=inboxCounts.first ?? dockCount()
    let ms=today ? start.map{Int64($0.timeIntervalSince1970*1000)} : nil
    return ["status":today ? "ok" : grid ? "otherWeek":"noWindow", "start":ms as Any,"badge":badge as Any,"inbox":!inboxCounts.isEmpty]
}
AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(),0.1)
if let bytes=try? JSONSerialization.data(withJSONObject:readOutlook()) { FileHandle.standardOutput.write(bytes) }
