import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,statSync,readdirSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createActivity} from '../activity.mjs'

const noon=+new Date(2026,11,21,12)
const here={locked:false,idleSeconds:0}
const away={locked:false,idleSeconds:150}
function setup(t){
  const dir=mkdtempSync(join(tmpdir(),'masa-activity-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return {sample:createActivity(dir),dir}
}

test('Physical input counts up to the two-minute boundary, even between polls',t=>{
  const {sample}=setup(t)
  sample(noon,{...here,idleSeconds:117})
  assert.deepEqual(sample(noon+10000,away),{focus:3000,meeting:0,rest:0,mode:'idle',elapsed:0})
  for(const idleSeconds of [undefined,-1,null,120,NaN]){
    assert.equal(sample(noon+11000,{locked:false,idleSeconds}).mode,'idle')
  }
  sample(noon+20000,here)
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
  assert.deepEqual(sample(noon+30000,paused,rest),{focus:0,meeting:20000,rest:5000,mode:'idle',elapsed:0})
  const dictation={...away,wispr:{status:'dictation'}}
  assert.equal(sample(noon+40000,dictation).mode,'focus')
  assert.equal(sample(noon+50000,dictation).focus,10000)
})

test('A running timer wins over inactivity and a finished break resumes automatic focus',t=>{
  const {sample}=setup(t)
  sample(noon,away,{kind:'focus',end:noon+5000})
  assert.equal(sample(noon+10000,away,{kind:'focus',end:null,remaining:5000}).focus,5000)
  sample(noon+20000,here,{kind:'break',end:noon+24000})
  assert.deepEqual(sample(noon+30000,here),{focus:11000,meeting:0,rest:4000,mode:'focus',elapsed:6000})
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
