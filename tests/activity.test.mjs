import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,statSync,readdirSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createLive} from '../live.mjs'
import {createActivity} from '../activity.mjs'

const noon=+new Date(2026,11,21,12)
const here={locked:false,idleSeconds:0}
const away={locked:false,idleSeconds:300}
function setup(t){
  const dir=mkdtempSync(join(tmpdir(),'masa-activity-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return {sample:createActivity(dir),dir}
}

test('Automatic focus switches to rest at four minutes, even between polls',t=>{
  const {sample}=setup(t)
  sample(noon,{...here,idleSeconds:237})
  assert.deepEqual(sample(noon+10000,{...here,idleSeconds:247}),{focus:3000,meeting:0,rest:7000,mode:'rest',elapsed:7000})
  for(const idleSeconds of [undefined,-1,null,Infinity,NaN]){
    assert.equal(sample(noon+11000,{locked:false,idleSeconds}).mode,'idle')
  }
  assert.equal(sample(noon+20000,here).rest,8000)
  assert.equal(sample(noon+25000,here).focus,8000)
  assert.equal(sample(noon+23000,here).focus,8000)
  assert.equal(sample(noon+25000,here).elapsed,5000)
  assert.equal(sample(noon+30000,here).focus,13000)
})

test('A call and simultaneous notes share one total. Active calls outrank timers',t=>{
  const {sample}=setup(t)
  const call={...here,teams:{active:true},wispr:{status:'notetaker'}}
  const notes={...away,wispr:{status:'notetaker'}}
  const paused={...away,wispr:{status:'paused'}}
  const rest={kind:'break',end:noon+25000}
  assert.equal(sample(noon,call,rest).mode,'meeting')
  assert.equal(sample(noon+10000,notes,rest).elapsed,10000)
  assert.equal(sample(noon+20000,paused,rest).mode,'rest')
  assert.deepEqual(sample(noon+30000,paused,rest),{focus:0,meeting:20000,rest:10000,mode:'rest',elapsed:10000})
  const dictation={...away,wispr:{status:'dictation'}}
  assert.equal(sample(noon+40000,dictation).mode,'focus')
  assert.equal(sample(noon+50000,dictation).focus,10000)
})

test('A running timer wins over inactivity and a finished break resumes automatic focus',t=>{
  const {sample}=setup(t)
  sample(noon,away,{kind:'focus',end:noon+5000})
  assert.equal(sample(noon+10000,away,{kind:'focus',end:null,remaining:5000}).focus,5000)
  sample(noon+20000,here,{kind:'break',end:noon+24000})
  assert.deepEqual(sample(noon+30000,here),{focus:11000,meeting:0,rest:19000,mode:'focus',elapsed:6000})
})

test('No extrapolation on lock, missing console, sleep or restart. Only day totals persist',t=>{
  const {sample,dir}=setup(t)
  const privateData={...here,teams:{active:false,session:'example'},wispr:{status:'idle'}}
  sample(noon,privateData)
  sample(noon+10000,privateData)
  for(const locked of [null,true]){
    assert.equal(sample(noon+12000,{locked,teams:{active:true}}).mode,'idle')
  }
  assert.equal(sample(noon+18000,here).elapsed,0)
  assert.equal(sample(noon+180000,here).focus,10000)
  const file=join(dir,'activity.json')
  assert.deepEqual(readdirSync(dir),['activity.json'])
  assert.equal(statSync(file).mode&0o777,0o600)
  assert.deepEqual(JSON.parse(readFileSync(file)),{day:new Date(noon).setHours(0,0,0,0),focus:10000,meeting:0,rest:0})
  assert.deepEqual(createActivity(dir)(noon+200000,here),{focus:10000,meeting:0,rest:0,mode:'focus',elapsed:0})
})

test('Local midnight cuts the previous interval and resets counters',t=>{
  const {sample,dir}=setup(t)
  const midnight=new Date(noon).setHours(24,0,0,0)
  sample(midnight-14000,here)
  sample(midnight-4000,here)
  assert.deepEqual(sample(midnight+6000,here),{focus:6000,meeting:0,rest:0,mode:'focus',elapsed:6000})
  assert.equal(createActivity(dir)(midnight+10000,here).focus,6000)
})


test('Ten minutes without input splits into four focus and six rest, then input resumes focus',t=>{
  const {sample}=setup(t)
  for(let seconds=0;seconds<=600;seconds+=10){
    const day=sample(noon+seconds*1000,{locked:false,idleSeconds:seconds})
    assert.equal(day.mode,seconds<240?'focus':'rest')
    assert.equal(day.focus,Math.min(seconds,240)*1000)
    assert.equal(day.rest,Math.max(0,seconds-240)*1000)
  }
  // The first observation after returning arrives three seconds after input.
  assert.deepEqual(sample(noon+610000,{...here,idleSeconds:3}),
    {focus:243000,meeting:0,rest:367000,mode:'focus',elapsed:3000})
})

test('Automatic breaks exclude lock and sleep and cannot overlap an active meeting',t=>{
  const {sample}=setup(t)
  sample(noon,away)
  assert.equal(sample(noon+5000,away).rest,5000)
  sample(noon+6000,{locked:true})
  sample(noon+12000,away)
  sample(noon+120000,away)
  sample(noon+125000,{...away,teams:{active:true}})
  const day=sample(noon+135000,here)
  assert.equal(day.rest,10000)
  assert.equal(day.meeting,10000)
})

test('Ten hands-free minutes of Wispr notes without Teams never become a break',async t=>{
  const {sample}=setup(t)
  let now=noon,reading={status:'unavailable',mic:true},meta={started:noon,capturing:true}
  const live=createLive({clock:()=>now,readMeeting:()=>meta,runner:async name=>{
    if(name==='Away')return {locked:false,idleSeconds:(now-noon)/1000}
    if(name==='Teams')return {trusted:true,active:false}
    if(name==='Wispr')return reading
  }})
  t.after(live.startActivity(sample,()=>null))
  async function poll(seconds){
    now=noon+seconds*1000
    return live.panelState(true)
  }
  for(let s=0;s<600;s+=10){
    const {day,wispr}=await poll(s)
    assert.equal(day.mode,'meeting')
    assert.equal(wispr.canPause,false)
    if(s===300){
      meta=null
      reading={status:'notetaker',mic:true,menu:'bar'}
    }
  }
  reading={status:'unavailable',mic:false}
  assert.deepEqual((await poll(600)).day,{meeting:600000,rest:0,focus:0,mode:'rest',elapsed:0})
  assert.equal((await poll(610)).day.rest,10000)

  // Unidentified input protects work time without inventing a recording.
  reading={status:'unavailable',mic:true}
  const unknown=await poll(620)
  assert.equal(unknown.wispr.status,'unavailable')
  assert.equal(unknown.day.mode,'focus')
  reading={status:'idle',mic:false}
  assert.deepEqual((await poll(630)).day,{meeting:600000,rest:20000,focus:10000,mode:'rest',elapsed:0})
})

test('Active dictation overrides a manual break only while listening',t=>{
  const {sample}=setup(t)
  const timer={kind:'break',end:noon+60000}
  const dictation={...away,wispr:{status:'dictation'}}
  assert.equal(sample(noon,dictation,timer).mode,'focus')
  assert.deepEqual(sample(noon+10000,here,timer),{meeting:0,rest:0,focus:10000,mode:'rest',elapsed:0})
})
