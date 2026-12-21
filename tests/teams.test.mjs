import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {readFileSync} from 'node:fs'

test('Teams keeps microphone access during a background toolbar change', {skip:process.platform!=='darwin'},()=>{
  const src=readFileSync(new URL('../Teams.swift',import.meta.url),'utf8')
  const end=src.indexOf('func currentMeeting(')
  assert.ok(end>0)
  const body=src.slice(0,end)+String.raw`
let stub=AXUIElementCreateSystemWide()
func button(_ kind:Control, _ state:Bool) -> Button {
    Button(element:stub,kind:kind,state:state,enabled:true)
}
let buttons=[button(.mic,true),button(.camera,false),button(.share,false),button(.leave,true)]
let main=Meeting(buttons)!
let monitor=Meeting(buttons)!
let different=Meeting([button(.mic,false)]+Array(buttons.dropFirst()))!
func expect(_ ok: Bool, line: Int = #line) { if !ok {print("failed at line \(line)")} }
expect(monitorMarker("call-monitor-title-id"))
expect(monitorMarker("call-monitor-titlebar-recording-indicator-anchor-id"))
expect(!monitorMarker("call-duration-custom") && !monitorMarker("call-monitor-other"))
expect(selectMeeting([])==nil)
expect(selectMeeting([(main,false)])?.controls == commands)
expect(selectMeeting([(main,false),(monitor,true)])?.controls == commands)
expect(selectMeeting([(monitor,true),(main,false)])?.controls == commands)
// The monitor can omit video / sharing while another app has focus.
let compact=Meeting([button(.mic,true),button(.leave,true)])!
expect(selectMeeting([(main,false),(compact,true)])?.controls == commands)
expect(selectMeeting([(compact,false),(monitor,true)])?.controls == commands)
expect(selectMeeting([(compact,false),(compact,true)])?.controls == ["mic","leave"])
let pair=[(main,false),(compact,true)]
expect(selectMeeting(pair,background:true)?.controls == commands)
expect(selectMeeting(pair,background:true,command:"mic")?.controls == ["mic","leave"])
expect(selectMeeting(pair,background:false,command:"mic")?.controls == commands)
expect(selectMeeting(pair,background:true,command:"camera")?.controls == commands)
expect(selectMeeting([(compact,true)],background:true)?.controls == ["mic","leave"])
let cameraChanged=Meeting([button(.mic,true),button(.camera,true),button(.leave,true)])!
expect(selectMeeting([(main,false),(cameraChanged,true)],background:true,command:"mic")==nil)
expect(selectMeeting([(main,false),(main,false)])==nil)
expect(selectMeeting([(monitor,true),(monitor,true)])==nil)
expect(selectMeeting([(main,false),(different,true)])==nil)
expect(selectMeeting([(main,false),(monitor,true),(main,false)])==nil)
expect(Meeting(buttons+[button(.preview,true)])==nil)
expect(Meeting(buttons+[button(.mic,true)])==nil)
expect(Meeting([button(.mic,true),button(.leave,false)])==nil)
print("ok")
`
  assert.equal(execFileSync('/usr/bin/swift',['-'],{input:body,encoding:'utf8'}).trim(),'ok')
})
