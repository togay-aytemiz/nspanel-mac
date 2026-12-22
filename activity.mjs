import {readFileSync,writeFileSync,renameSync,unlinkSync} from 'node:fs'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'

const idleLimit=120000, maxGap=30000, checkpoint=10000
const blank=()=>({focus:0,meeting:0,rest:0})

function observation(now,info,timer){
  if(info?.locked!==false)return {mode:'idle',locked:true}
  const status=info.wispr?.status
  if(info.teams?.active===true||status==='notetaker')return {mode:'meeting'}
  const idle=info.idleSeconds
  const autoUntil=status==='dictation'?Infinity:
    Number.isFinite(idle)&&idle>=0?now+idleLimit-Math.round(idle*1000):now
  if(timer?.end>now&&['break','focus'].includes(timer.kind)){
    return {mode:timer.kind==='break'?'rest':'focus',end:timer.end,autoUntil}
  }
  return {mode:autoUntil>now?'focus':'idle',autoUntil}
}

// Store one local day's totals only. Never restore a running interval after restart.
function restore(file,day){
  try{
    const data=JSON.parse(readFileSync(file,'utf8'))
    if(data.day===day&&['focus','meeting','rest'].every(k=>Number.isSafeInteger(data[k])&&data[k]>=0)){
      return {focus:data.focus,meeting:data.meeting,rest:data.rest}
    }
  }catch{/* First run or unreadable checkpoint. */}
  return blank()
}

export function createActivity(directory){
  const file=join(directory,'activity.json')
  let day,totals,previous,started,mode,lastSave
  function save(now){
    const temp=file+'.'+randomUUID()+'.tmp'
    try{
      writeFileSync(temp,JSON.stringify({day,...totals}),{mode:0o600,flag:'wx'})
      renameSync(temp,file)
    }catch{
      try{unlinkSync(temp)}catch{}
      // Keep counting in memory if disk is unavailable.
    }
    lastSave=now
  }
  function enter(next,at){
    if(mode!==next){mode=next;started=at}
  }
  function charge(next,from,to){
    if(to<=from)return
    enter(next,from)
    if(next!=='idle')totals[next]+=to-from
  }
  return function sample(now,info,timer){
    // A backward clock correction must not allow the same seconds to count twice.
    if(previous&&now<previous.at)now=previous.at
    const midnight=new Date(now).setHours(0,0,0,0)
    const current=observation(now,info,timer)
    const reset=day!==midnight
    if(reset){
      totals=day===undefined?restore(file,midnight):blank()
      day=midnight
    }
    // A panel refresh and the background heartbeat share the same cursor.
    // Never extrapolate through sleep, an unknown lock state or a clock jump.
    const continuous=previous&&!previous.locked&&!current.locked&&now-previous.at<=maxGap
    if(reset||!continuous)mode=null
    if(continuous){
      let from=Math.max(day,previous.at)
      if(previous.mode==='meeting'){
        charge('meeting',from,now)
      }else{
        // Split at a timer's exact end, then at the two-minute inactivity boundary.
        if(previous.end>from){
          const end=Math.min(now,previous.end)
          charge(previous.mode,from,end)
          from=end
        }
        const until=Math.min(now,previous.autoUntil)
        charge('focus',from,until)
        charge('idle',Math.max(from,until),now)
      }
    }
    enter(current.mode,now)
    if(reset||now-lastSave>=checkpoint||previous?.mode!==mode)save(now)
    previous={at:now,...current}
    return {...totals,mode,elapsed:mode==='idle'?0:now-started}
  }
}
