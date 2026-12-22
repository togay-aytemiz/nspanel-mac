import test from 'node:test'
import {execFileSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'

// Exercise the native decision rules without invoking the CLI or touching a recording.
test('Wispr keeps Start in the menu during a meeting and exposes a dedicated stop button', {skip:process.platform!=='darwin'},()=>{
  const src=readFileSync(new URL('../Wispr.swift',import.meta.url),'utf8')
  const end=src.indexOf('AXUIElementSetMessagingTimeout(')
  assert.ok(end>0)
  const body=src.slice(0,end)+String.raw`
func expect(_ ok: Bool, line: Int = #line) { if !ok {print("failed at line \(line)")} }
let ready: Set<String> = ["start notetaker", "open notetaker"]
for name in ["Stop Notetaker","Stop listening","Notetaker'ı durdur","Dinlemeyi durdur"] {
    expect(meetingStopLabel(name))
}
for name in ["Stop", "Stop recording", "Stop dictation", "Start Notetaker", "Stop Notetaker later", ""] {
    expect(!meetingStopLabel(name))
}
expect(classify(ready, mic:true, dictating:false, stopButton:true).status == "notetaker")
expect(classify(ready, mic:true, dictating:true, stopButton:true).status == "dictation")
expect(classify(ready, mic:true, dictating:true).menu == "dictation")
expect(classify(ready, mic:true, dictating:false).status == "dictation")
expect(classify([], mic:true, dictating:false, stopButton:true).menu == "bar")
expect(classify([], mic:true, dictating:false).mic == true)
expect(classify(ready, mic:false, dictating:false, stopButton:true).status == "idle")
expect(classify(ready, mic:nil, dictating:false, stopButton:true).status == "unavailable")
expect(classify(["resume recording","stop recording"], mic:false, dictating:false).status == "paused")
expect(Recorder.stop.accepts(["stop recording"]))
expect(!Recorder.stop.accepts(["start notetaker","stop recording"]))
print("ok")
`
  assert.equal(execFileSync('/usr/bin/swift',['-'],{input:body,encoding:'utf8'}).trim(),'ok')
})
