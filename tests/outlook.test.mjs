import test from 'node:test'
import {execFileSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'

// Test Swift rules in isolation. The live AX entry point and all actions are excluded.
test('Outlook event classification, links, near-start window and ambiguity', {skip:process.platform!=='darwin'},()=>{
  const src=readFileSync(new URL('../Outlook.swift',import.meta.url),'utf8')
  const end=src.indexOf('func descendants(')
  assert.ok(end>0)
  const body=src.slice(0,end)+String.raw`
func expect(_ condition:Bool, line:Int = #line){if !condition {print("failed at line \(line)")}}
let now=Date(timeIntervalSince1970:1_700_000_000)
for delta in [-301,-300,-1,0,1,300,301] {
    expect(nearStart(now.addingTimeInterval(Double(delta)),now:now) == (abs(delta)<=300))
}
expect(teamsTitle("Daily, Microsoft Teams Toplantısı")=="Daily")
expect(teamsTitle("A, B, Microsoft Teams Meeting")=="A, B")
expect(teamsTitle("Daily, Conference Room")==nil)
expect(teamsTitle("Teams new features")==nil)
expect(teamsTitle("İptal edildi: Daily, Microsoft Teams Toplantısı")==nil)
expect(teamsTitle("Cancelled: QA, Microsoft Teams Meeting")==nil)
expect(displayTitle("abc@example.org")=="Teams toplantısı")
expect(displayTitle("https://example.org/example")=="Teams toplantısı")
expect(namedAction("Name:Show event\nTarget:0x0",["Show event"]))
expect(!namedAction("Name:Delete event",["Show event"]))
func urlOK(_ raw:String)->Bool{trustedTeams(URL(string:raw)!)}
expect(urlOK("https://teams.microsoft.com/l/meetup-join/19%3ameeting_example%40thread.v2/0?context=%7B%7D"))
expect(urlOK("https://teams.cloud.microsoft/meet/12345678?p=demo"))
expect(urlOK("https://teams.live.com/meet/12345678"))
for raw in [
    "https://teams.microsoft.com/meeting?url=other",
    "http://teams.microsoft.com/meet/12345678",
    "https://teams.microsoft.com.badhost.org/meet/12345678",
    "https://teams.microsoft.com@badhost.org/meet/12345678",
    "https://teams.microsoft.com/meet/12345678?redirect=https://example.org",
    "https://teams.microsoft.com/meet/12345678/../../test",
    "https://teams.microsoft.com/l/meetup-join/other/0",
    "https://teams.microsoft.com/meet/12345678#other"
] {expect(!urlOK(raw))}
let start=now.addingTimeInterval(-720)
let day=CGRect(x:0,y:0,width:300,height:1440)
let tile=CGRect(x:0,y:601,width:200,height:28)
let end=endTime(start,day:day,event:tile)!
expect(end.timeIntervalSince(start)==1800)
expect(nearStart(start,now:now,end:end))
expect(!nearStart(start,now:end,end:end))
expect(!nearStart(start,now:start.addingTimeInterval(-301),end:end))
expect(!nearStart(start,now:now,end:nil))
let fake=AXUIElementCreateApplication(-1)
func make(_ title:String, _ delay:Double)->Candidate {
    Candidate(label:title+", Microsoft Teams Meeting",title:title,date:now.addingTimeInterval(delay),event:fake,win:fake)
}
let a=make("A",0),b=make("B",0),later=make("A",60)
expect(a.id.count==32 && a.id==make("A",0).id)
expect(a.id != later.id && b.id != a.id)
expect(distinct([a,b,later]).count==3)
expect(distinct([b,a,a]).map{$0.id}==[b.id])
expect(milliseconds(now)==1700000000000)
print("ok")
`
  assert.equal(execFileSync('/usr/bin/swift',['-'],{input:body,encoding:'utf8'}).trim(),'ok')
})
