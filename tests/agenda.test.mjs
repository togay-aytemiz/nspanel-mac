import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {dayAgenda} from '../agenda.mjs'
import {calendarState} from '../live.mjs'

const midnight=new Date(2026,11,22).getTime(),hour=3600000,now=midnight+12*hour
const event=(a,b,title='Planlama')=>({start:midnight+a*hour,end:midnight+b*hour,title})
const read=agenda=>dayAgenda({status:'ok',agenda},now)

test('Gün şeridi bugünün tüm kayıtlarını sıralar, yinelenen pencereleri birleştirir',()=>{
  const past=event(10,12,'Etkinlik'),current=event(11,13),first=event(14,15),parallel=event(14,15,'Tasarım')
  const raw=[parallel,first,current,{...current},event(10,12),event(24,25),event(0,24),
    event(-1,13),event(13,13),event(15,14),{...first,end:null},null,{...first,allDay:true},
    event(13,14,'İptal edildi: Günlük'),event(13,14,'Canceled: Daily'),{...event(17,18),cancelled:true}]
  assert.deepEqual(read(raw),[past,current,first,parallel])
  assert.deepEqual(dayAgenda({status:'noWindow',agenda:raw},now),[])
  assert.deepEqual(dayAgenda({status:'ok',meetings:raw},now),[])
  assert.deepEqual(dayAgenda({status:'ok',agenda:read(raw)},midnight+13*hour),[past,event(11,13,'Etkinlik'),first,parallel])
  assert.deepEqual(dayAgenda({status:'ok',agenda:read(raw)},midnight+24*hour),[])
})

test('Biten görüşmenin yalnız saatleri kalır, katılım ve sıradaki etkinlik etkilenmez',()=>{
  const call={...event(10,11),id:'a'.repeat(32),canJoin:true}
  const next=event(13,14)
  const raw={status:'ok',start:next.start,agenda:[call,next,event(8,9,'İptal: Ekip')],meetings:[call]}
  const calendar=calendarState(raw,now)
  assert.deepEqual(calendar.agenda,[event(10,11,'Etkinlik'),next])
  assert.deepEqual(calendar.meetings,[])
  assert.equal(calendar.start,next.start)
})

test('Şerit başlıkları konum, bağlantı, kimlik ve katılım yetkisi içermez',()=>{
  const raw={...event(13,14,'Planlama, Salon'),id:'x',canJoin:true,url:'https://example.org',body:'private'}
  assert.deepEqual(read([raw]),[event(13,14)])
  for(const title of ['URL https://example.org','example.org','msteams:abc','abc@example.org',
                      '192.168.0.2','12345678','',null]){
    assert.deepEqual(read([event(13,14,title)]),[event(13,14,'Etkinlik')])
  }
  assert.deepEqual(read([event(13,14,'Ş'.repeat(80))]),[event(13,14,'Ş'.repeat(64))])
})

// Only the pure label and timing functions are evaluated. No AX entry point runs.
test('Outlook ajandası özel öğeleri ayıklar ve katılım aralığı dışındaki saatli etkinliği gösterir',
  {skip:process.platform!=='darwin'},()=>{
    const src=readFileSync(new URL('../Outlook.swift',import.meta.url),'utf8')
    const end=src.indexOf('func trustedTeams(')
    assert.ok(end>0)
    const body=src.slice(0,end)+String.raw`
func expect(_ ok:Bool,line:Int = #line){if !ok{print("failed at line \(line)")}}
let day = Calendar.current.startOfDay(for:Date(timeIntervalSince1970:1_700_000_000))
let now = day.addingTimeInterval(36000)
let later = now.addingTimeInterval(7200)
func row(_ label:String) -> [String:Any]? {
    agendaEntry(label,start:later,end:later.addingTimeInterval(1800),now:now)
}
expect(!nearStart(later,now:now))
expect(row("Ekip, Microsoft Teams Meeting")?["title"] as? String == "Ekip")
expect(row("Ekip; Salon")?.count == 3)
expect(row("Ekip\nPrivate")?["title"] as? String == "Ekip")
expect(row("İptal edildi: Ekip") == nil)
for label in ["https://example.org", "test@example.org", "test.org", "12345678"] {
    expect(row(label)?["title"] as? String == "Etkinlik")
}
let earlier = now.addingTimeInterval(-1800)
let past = agendaEntry("Ekip, Microsoft Teams Meeting",start:earlier,end:now,now:now)
expect(past?["title"] as? String == "Etkinlik")
expect(past?["start"] as? Int64 == milliseconds(earlier))
expect(past?["end"] as? Int64 == milliseconds(now))
expect(!nearStart(earlier,now:now,end:now))
expect(agendaEntry("İptal: Ekip",start:earlier,end:now,now:now)==nil)
expect(agendaEntry("A",start:day.addingTimeInterval(-3600),end:day,now:now)==nil)
expect(agendaEntry("A",start:later,end:nil,now:now)==nil)
expect(agendaEntry("A",start:day,end:day.addingTimeInterval(86400),now:now)==nil)
print("ok")
`
    assert.equal(execFileSync('/usr/bin/swift',['-'],{input:body,encoding:'utf8'}).trim(),'ok')
  })
