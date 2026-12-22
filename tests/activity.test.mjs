import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,writeFileSync,statSync,readdirSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createLive} from '../live.mjs'
import {createActivity} from '../activity.mjs'

const noon=+new Date(2026,11,21,12)
const here={locked:false,idleSeconds:0}
const away={locked:false,idleSeconds:300}
const span=(mode,start,end)=>({mode,start:noon+start*1000,end:noon+end*1000})
function setup(t){
  const dir=mkdtempSync(join(tmpdir(),'masa-activity-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return {sample:createActivity(dir),dir}
}

test('Automatic focus switches to rest at four minutes, even between polls',t=>{
  const {sample}=setup(t)
  sample(noon,{...here,idleSeconds:237})
  assert.deepEqual(sample(noon+10000,{...here,idleSeconds:247}),{focus:3000,meeting:0,rest:7000,mode:'rest',elapsed:7000,
    history:[span('focus',0,3),span('rest',3,10)]})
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
  assert.deepEqual(sample(noon+30000,paused,rest),{focus:0,meeting:20000,rest:10000,mode:'rest',elapsed:10000,
    history:[span('meeting',0,20),span('rest',20,30)]})
  const dictation={...away,wispr:{status:'dictation'}}
  assert.equal(sample(noon+40000,dictation).mode,'focus')
  assert.equal(sample(noon+50000,dictation).focus,10000)
})

test('A running timer wins over inactivity and a finished break resumes automatic focus',t=>{
  const {sample}=setup(t)
  sample(noon,away,{kind:'focus',end:noon+5000})
  assert.equal(sample(noon+10000,away,{kind:'focus',end:null,remaining:5000}).focus,5000)
  sample(noon+20000,here,{kind:'break',end:noon+24000})
  assert.deepEqual(sample(noon+30000,here),{focus:11000,meeting:0,rest:19000,mode:'focus',elapsed:6000,
    history:[span('focus',0,5),span('rest',5,24),span('focus',24,30)]})
})

test('No extrapolation on lock, missing console, sleep or restart. Only totals and measured spans persist',t=>{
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
  const history=[span('focus',0,10)]
  assert.deepEqual(JSON.parse(readFileSync(file)),{day:'2026-12-21',focus:10000,meeting:0,rest:0,history})
  const resumed=createActivity(dir)
  assert.deepEqual(resumed(noon+200000,here),{focus:10000,meeting:0,rest:0,mode:'focus',elapsed:0,history})
  assert.deepEqual(resumed(noon+210000,here).history,[...history,span('focus',200,210)])
})

test('Local midnight cuts the previous interval and resets counters',t=>{
  const {sample,dir}=setup(t)
  const midnight=new Date(noon).setHours(24,0,0,0)
  sample(midnight-14000,here)
  sample(midnight-4000,here)
  assert.deepEqual(sample(midnight+6000,here),{focus:6000,meeting:0,rest:0,mode:'focus',elapsed:6000,
    history:[{mode:'focus',start:midnight,end:midnight+6000}]})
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
    {focus:243000,meeting:0,rest:367000,mode:'focus',elapsed:3000,
      history:[span('focus',0,240),span('rest',240,607),span('focus',607,610)]})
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
  assert.deepEqual(day.history,[span('rest',0,5),span('rest',120,125),span('meeting',125,135)])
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
  assert.deepEqual((await poll(600)).day,{meeting:600000,rest:0,focus:0,mode:'rest',elapsed:0,
    history:[span('meeting',0,600)]})
  assert.equal((await poll(610)).day.rest,10000)

  // Unidentified input protects work time without inventing a recording.
  reading={status:'unavailable',mic:true}
  const unknown=await poll(620)
  assert.equal(unknown.wispr.status,'unavailable')
  assert.equal(unknown.day.mode,'focus')
  reading={status:'idle',mic:false}
  assert.deepEqual((await poll(630)).day,{meeting:600000,rest:20000,focus:10000,mode:'rest',elapsed:0,
    history:[span('meeting',0,600),span('rest',600,620),span('focus',620,630)]})
})

test('Active dictation overrides a manual break only while listening',t=>{
  const {sample}=setup(t)
  const timer={kind:'break',end:noon+60000}
  const dictation={...away,wispr:{status:'dictation'}}
  assert.equal(sample(noon,dictation,timer).mode,'focus')
  assert.deepEqual(sample(noon+10000,here,timer),{meeting:0,rest:0,focus:10000,mode:'rest',elapsed:0,
    history:[span('focus',0,10)]})
})

test('Legacy or unusable intervals preserve totals without guessing earlier activity',t=>{
  const {dir}=setup(t)
  const day=new Date(noon).setHours(0,0,0,0)
  for(const history of [undefined,[null],[span('other',-10,0)],[span('focus',-60,0)],
    [span('focus',-8,-3),span('focus',-4,0)],[span('focus',-1,1)],[span('focus',-50000,-49999)]]){
    writeFileSync(join(dir,'activity.json'),JSON.stringify({day,focus:10000,meeting:0,rest:0,history}))
    const resumed=createActivity(dir)
    assert.deepEqual(resumed(noon,here).history,[])
    const first=resumed(noon+10000,here)
    assert.equal(first.focus,20000)
    assert.deepEqual(first.history,[span('focus',0,10)])
  }
})

test('Duplicate polls, clock corrections and later samples do not alter earlier snapshots',t=>{
  const {sample}=setup(t)
  sample(noon,here)
  const first=sample(noon+10000,here)
  assert.deepEqual(sample(noon+10000,here),first)
  assert.deepEqual(sample(noon+5000,here),first)
  const later=sample(noon+15000,here)
  assert.deepEqual(first.history,[span('focus',0,10)])
  assert.deepEqual(later.history,[span('focus',0,15)])
})

test('Rapid transitions bound the history payload without reducing daily totals',t=>{
  const {dir,sample}=setup(t)
  const day=new Date(noon).setHours(0,0,0,0)
  const history=Array.from({length:1024},(_,i)=>span(i%2?'rest':'focus',i-1024,i-1023))
  writeFileSync(join(dir,'activity.json'),JSON.stringify({day,focus:512000,rest:512000,meeting:0,history}))
  sample(noon,here)
  const result=sample(noon+10000,here)
  assert.equal(result.focus,522000)
  assert.equal(result.rest,512000)
  assert.deepEqual(result.history,[...history.slice(1),span('focus',0,10)])
})

const localDay=offset=>+new Date(2026,11,21+offset)
const daily=(day,focus=0,meeting=0,rest=0)=>({day,focus,meeting,rest})

test('Weekly snapshots count only measured days, stay isolated and survive an overnight restart',t=>{
  const {dir,sample}=setup(t)
  const monday=localDay(0),tuesday=localDay(1)
  assert.equal(sample.week(),null)
  sample(noon,here)
  assert.deepEqual(sample.week(),{offset:0,start:monday,days:[],older:false})
  sample(noon+10000,{...here,teams:{active:true}})
  sample(noon+30000,away)
  sample(noon+45000,away)
  const before=sample.week()
  assert.deepEqual(before.days,[daily(monday,10000,20000,15000)])
  const resumed=createActivity(dir)
  assert.deepEqual(resumed(tuesday+3000,here).history,[])
  resumed(tuesday+13000,here)
  const week=resumed.week(0)
  assert.deepEqual(week.days,[...before.days,daily(tuesday,10000)])
  const data=JSON.parse(readFileSync(join(dir,'activity.json')))
  assert.deepEqual(data.archive,[{...before.days[0],day:'2026-12-21'}])
  week.days[0].meeting=0
  week.days[1].focus=0
  assert.deepEqual(resumed.week().days,[...before.days,daily(tuesday,10000)])
  resumed(localDay(2),{locked:true})
  resumed(localDay(3),{locked:null})
  assert.deepEqual(resumed.week().days,[...before.days,daily(tuesday,10000)])
})

test('Sunday to Monday splits live input at midnight, keeping separate weekly totals',t=>{
  const {sample,dir}=setup(t)
  const monday=localDay(0)
  sample(monday-10000,away)
  sample(monday+10000,{...here,idleSeconds:4})
  const thisWeek={offset:0,start:monday,days:[daily(monday,4000,0,6000)],older:true}
  const lastWeek={offset:1,start:localDay(-7),days:[daily(localDay(-1),0,0,10000)],older:false}
  assert.deepEqual(sample.week(),thisWeek)
  assert.deepEqual(sample.week(1),lastWeek)
  const resumed=createActivity(dir)
  resumed(monday+11000,here)
  assert.deepEqual(resumed.week(),thisWeek)
  assert.deepEqual(resumed.week(1),lastWeek)
  resumed(localDay(2),here)
  assert.deepEqual(resumed.week(),thisWeek)
})

test('A live meeting crosses midnight but a locked or missing sample cannot fill gaps',t=>{
  const {sample}=setup(t)
  const call={...here,wispr:{status:'notetaker'}}
  const midnight=localDay(1)
  sample(midnight-3500,call)
  sample(midnight+1500,call)
  assert.deepEqual(sample.week().days,[daily(localDay(0),0,3500),daily(midnight,0,1500)])
  sample(localDay(2)-1000,here)
  sample(localDay(2)+1000,{locked:true})
  sample(localDay(3)+1000,here)
  assert.deepEqual(sample.week().days,[daily(localDay(0),0,3500),daily(midnight,0,1500)])
})

test('Legacy checkpoints migrate, prune to 52 local calendar weeks and drop private fields',t=>{
  const {dir,sample}=setup(t)
  const first=localDay(-51*7),today=localDay(0)
  const prior=daily(localDay(-2),9000)
  const file=join(dir,'activity.json')
  writeFileSync(file,JSON.stringify({...prior,history:[span('focus',0,2)],archive:[
    daily(localDay(-52*7),7000),daily(first,1234),daily(first,1234),{...prior,focus:1000},
    daily(localDay(-1),-10),null,daily(today,4000),daily(localDay(2),8000),
    {...daily(localDay(-3),4000),session:'private',history:[span('focus',0,4)]}
  ]}))
  sample(noon,here)
  assert.deepEqual(sample.week(),{offset:0,start:today,days:[],older:true})
  assert.deepEqual(sample.week(1).days,[daily(localDay(-3),4000),prior])
  assert.deepEqual(sample.week(51),{offset:51,start:first,days:[daily(first,1234)],older:false})
  assert.deepEqual(JSON.parse(readFileSync(file)).archive,[daily('2025-12-29',1234),daily('2026-12-18',4000),daily('2026-12-19',9000)])
  for(const invalid of [-1,52,0.5,'1',null,NaN])assert.throws(()=>sample.week(invalid),RangeError)
  sample(localDay(7),here)
  assert.deepEqual(sample.week(51).days,[])
  assert.deepEqual(JSON.parse(readFileSync(file)).archive,[daily('2026-12-18',4000),daily('2026-12-19',9000)])
})

test('Week boundaries use calendar dates across a daylight saving transition',t=>{
  const {sample}=setup(t)
  const monday=+new Date(2026,2,9)
  const sunday=+new Date(2026,2,8)
  sample(sunday,here)
  sample(sunday+10000,here)
  sample(monday,here)
  assert.deepEqual(sample.week(1),{offset:1,start:+new Date(2026,2,2),days:[daily(sunday,10000)],older:false})
})
