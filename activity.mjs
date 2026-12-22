import {readFileSync,writeFileSync,renameSync,unlinkSync} from 'node:fs'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'

const idleLimit=4*60*1000, maxGap=30000, checkpoint=10000
const historyLimit=1024, weeks=52
const modes=['focus','meeting','rest']
const blank=()=>({focus:0,meeting:0,rest:0,history:[]})

function observation(now,info,timer){
  if(info?.locked!==false)return {mode:'idle',locked:true}
  const status=info.wispr?.status
  if(info.teams?.active===true||status==='notetaker')return {mode:'meeting'}
  if(status==='dictation'||info.wispr?.listening===true)return {mode:'focus',autoUntil:Infinity}
  const idle=info.idleSeconds
  const autoUntil=Number.isFinite(idle)&&idle>=0?now+idleLimit-Math.round(idle*1000):null
  if(timer?.end>now&&['break','focus'].includes(timer.kind)){
    return {mode:timer.kind==='break'?'rest':'focus',end:timer.end,autoUntil}
  }
  return {mode:autoUntil===null?'idle':autoUntil>now?'focus':'rest',autoUntil}
}

// Older checkpoints have only totals. Never invent timestamps for those minutes.
function restoreHistory(data,now){
  if(!Array.isArray(data.history))return []
  const history=[],remaining={focus:data.focus,meeting:data.meeting,rest:data.rest}
  let cursor=data.day
  for(const span of data.history.slice(-historyLimit)){
    const {start,end,mode}=span||{}
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||!modes.includes(mode)||
       start<cursor||end<=start||end>now||end-start>remaining[mode])return []
    remaining[mode]-=end-start
    history.push({start,end,mode})
    cursor=end
  }
  return history
}

// Calendar weeks start on the Mac's local Monday, including across DST changes.
function weekStart(day,offset){
  const date=new Date(day)
  date.setDate(date.getDate()-(date.getDay()+6)%7-7*offset)
  return date.setHours(0,0,0,0)
}

// Persist calendar dates, so a change of time zone cannot invalidate the whole archive.
export function localDate(ms){
  const d=new Date(ms)
  return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-')
}
function storedDay(row){
  return {...row,day:localDate(row.day)}
}
function summary(day,{focus,meeting,rest}){
  return {day,focus,meeting,rest}
}

function measured(row){
  return modes.some(k=>row[k]>0)
}

function restore(file,day,now){
  const archive=new Map()
  let totals=blank()
  try{
    const data=JSON.parse(readFileSync(file,'utf8'))
    const first=weekStart(day,weeks-1)
    // A restart on a new date must archive the last checkpoint too.
    const rows=Array.isArray(data.archive)?data.archive:[]
    for(const saved of [...rows,data]){
      if(!saved)continue
      // Legacy versions stored epoch milliseconds at local midnight.
      const row=typeof saved.day==='string'?{...saved,day:Date.parse(saved.day+'T00:00:00')}:saved
      if(typeof saved.day==='string'&&localDate(row.day)!==saved.day)continue
      if(!Number.isSafeInteger(row.day)||row.day<first||row.day>day||
         new Date(row.day).setHours(0,0,0,0)!==row.day||
         !modes.every(k=>Number.isSafeInteger(row[k])&&row[k]>=0))continue
      if(row.day===day){
        if(saved===data)totals={focus:row.focus,meeting:row.meeting,rest:row.rest,history:restoreHistory(row,now)}
      }else if(measured(row)){
        archive.set(row.day,summary(row.day,row))
      }
    }
  }catch{/* First run or unreadable checkpoint. */}
  return {totals,archive:[...archive.values()].sort((a,b)=>a.day-b.day)}
}

export function createActivity(directory){
  const file=join(directory,'activity.json')
  let day,totals,archive,previous,started,mode,lastSave
  function save(now){
    const temp=file+'.'+randomUUID()+'.tmp'
    try{
      writeFileSync(temp,JSON.stringify({day:localDate(day),...totals,archive:archive.length?archive.map(storedDay):undefined}),{mode:0o600,flag:'wx'})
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
    if(next==='idle')return
    totals[next]+=to-from
    // Keep the same boundaries as the totals, never bridging a missing sample.
    const history=totals.history,last=history.at(-1)
    if(last?.mode===next&&last.end===from)last.end=to
    else{
      history.push({start:from,end:to,mode:next})
      if(history.length>historyLimit)history.shift()
    }
  }
  function accrue(from,to,current){
    if(previous.mode==='meeting'){
      charge('meeting',from,to)
      return
    }
    if(previous.end>from){
      const end=Math.min(to,previous.end)
      charge(previous.mode,from,end)
      from=end
    }
    if(previous.autoUntil===null){
      charge('idle',from,to)
      return
    }
    // Split at the inactivity threshold and any observed return to input.
    const until=Math.min(to,previous.autoUntil)
    const input=Number.isFinite(current.autoUntil)?current.autoUntil-idleLimit:null
    const resume=input!==null&&input>previous.at?Math.min(input,to):to
    charge('focus',from,until)
    charge('rest',Math.max(from,until),resume)
    charge('focus',Math.max(from,until,resume),to)
  }
  function sample(now,info,timer){
    // A backward clock correction must not allow the same seconds to count twice.
    if(previous&&now<previous.at)now=previous.at
    const midnight=new Date(now).setHours(0,0,0,0)
    const current=observation(now,info,timer)
    const reset=day!==midnight
    // Never extrapolate through sleep, an unknown lock state or a clock jump.
    const continuous=previous&&!previous.locked&&!current.locked&&now-previous.at<=maxGap
    if(reset){
      if(day===undefined){
        const restored=restore(file,midnight,now)
        totals=restored.totals
        archive=restored.archive
      }else{
        if(continuous)accrue(previous.at,midnight,current)
        if(measured(totals))archive.push(summary(day,totals))
        const first=weekStart(midnight,weeks-1)
        archive=archive.filter(row=>row.day>=first)
        totals=blank()
      }
      day=midnight
    }
    if(reset||!continuous)mode=null
    if(continuous)accrue(Math.max(day,previous.at),now,current)
    enter(current.mode,now)
    if(reset||now-lastSave>=checkpoint||previous?.mode!==mode)save(now)
    previous={at:now,...current}
    return {...totals,history:totals.history.map(span=>({...span})),mode,elapsed:mode==='idle'?0:now-started}
  }
  sample.week=(offset=0)=>{
    if(!Number.isInteger(offset)||offset<0||offset>=weeks)throw new RangeError('Invalid week offset')
    if(day===undefined)return null
    const start=weekStart(day,offset),end=weekStart(day,offset-1)
    const days=archive.filter(row=>row.day>=start&&row.day<end).map(row=>({...row}))
    if(offset===0&&measured(totals))days.push(summary(day,totals))
    return {offset,start,days,older:archive.some(row=>row.day<start)}
  }
  return sample
}
