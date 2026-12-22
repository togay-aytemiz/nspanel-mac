import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { dayAgenda } from './agenda.mjs'
import { codexStatus } from './codex-status.mjs'

const execute=promisify(execFile)
const commands=['mic','camera','share','stopShare','leave']
const noCall={trusted:false,active:false,controls:[],badge:null,muted:null,camera:null,sharing:null}
const flag=v=>typeof v==='boolean'?v:null
export function joinable(item,now){
  if(!Number.isSafeInteger(item?.start)||item.start>now+300000)return false
  if(item.end==null)return item.start>=now-300000
  return Number.isSafeInteger(item.end)&&item.end>item.start&&item.end-item.start<=86400000&&now<item.end
}
// The panel receives opaque meeting IDs, never Outlook objects or join URLs.
export function calendarState(raw,now){
  const status=['ok','permission','closed','otherWeek','noWindow','loading'].includes(raw?.status)?raw.status:'error'
  const meetings=status==='ok'&&Array.isArray(raw.meetings)?raw.meetings.filter(item=>
    typeof item?.id==='string'&&/^[0-9a-f]{32}$/.test(item.id)&&
    joinable(item,now)
  ).map(({id,start,end,title,canJoin})=>({id,start,...(end==null?{}:{end}),canJoin:canJoin===true,
    title:typeof title==='string'?title.replace(/https?:\/\/\S+/gi,'').trim().slice(0,120)||'Toplantı':'Toplantı'})):[]
  return {status,meetings,agenda:dayAgenda(raw,now),start:status==='ok'&&Number.isSafeInteger(raw.start)?raw.start:null,
    badge:Number.isInteger(raw?.badge)&&raw.badge>0?raw.badge:null,inbox:raw?.inbox===true}
}
export function teamsState(raw){
  if (!raw?.trusted) return {...noCall}
  const active=raw.active===true
  return {trusted:true,active,badge:Number.isInteger(raw.badge)&&raw.badge>0?raw.badge:null,
    controls:active&&Array.isArray(raw.controls)?raw.controls.filter(x=>commands.includes(x)):[],
    muted:active?flag(raw.muted):null,camera:active?flag(raw.camera):null,sharing:active?flag(raw.sharing):null}
}
export function spotifyState(data){
  if(data?.status!=='track')return {status:['closed','idle','denied','error'].includes(data?.status)?data.status:'error'}
  if(!data.title&&!data.duration&&!data.cover)return {status:'idle'}
  const cover=/^https:\/\/(?:i\.scdn\.co|i\.spotifycdn\.com|image-cdn[^.]*\.spotifycdn\.com)\/image\/[a-zA-Z0-9_-]{8,160}$/.test(data.cover)?data.cover:null
  const duration=Math.max(0,Math.round(Number(data.duration)||0))
  const position=Math.max(0,Math.min(duration,Math.round((Number(data.position)||0)*1000)))
  return {status:'track',cover,title:String(data.title||'Spotify').slice(0,90),
    artist:String(data.artist||'').slice(0,80),playing:data.playing===true,duration,position,at:Date.now()}
}
const spotifyScript=`
function run(){
 ObjC.import('AppKit')
 const instances=$.NSRunningApplication.runningApplicationsWithBundleIdentifier('com.spotify.client')
 if(Number(instances.count)!==1)return JSON.stringify({status:'closed'})
 const player=Application(Number(instances.objectAtIndex(0).processIdentifier))
 if(!player.running())return JSON.stringify({status:'closed'})
 try{
   const state=player.playerState()
   if(state==='stopped')return JSON.stringify({status:'idle'})
   // Spotify rejects an 'exists' Apple Event on currentTrack (-1700).
   const track=player.currentTrack
   const get=f=>{try{return f()}catch(e){return null}}
   return JSON.stringify({status:'track',playing:state==='playing',
     title:get(()=>track.name()),artist:get(()=>track.artist()),
     cover:get(()=>track.artworkUrl()),duration:get(()=>track.duration()),position:get(()=>player.playerPosition())})
 }catch(e){return JSON.stringify({status:Number(e.errorNumber)===-1743?'denied':'error'})}
}`
async function readSpotify(){
  const {stdout}=await execute('/usr/bin/osascript',['-l','JavaScript','-e',spotifyScript],{timeout:30000})
  return spotifyState(JSON.parse(stdout))
}
// Only consult timing metadata while Wispr reports input or an open recorder.
// An old unfinished meeting must never turn the microphone indicator on.
function meetingTiming(now){
  const file=join(homedir(),'Library','Application Support','Wispr Flow','flow.sqlite')
  const db=new DatabaseSync(file,{readOnly:true,timeout:50})
  try{
    const row=db.prepare(`SELECT createdAt,
      (serverRecordingLive=1 OR (json_valid(liveCapturedMs) AND
        json_extract(liveCapturedMs,'$.complete') IS NOT 1 AND
        json_extract(liveCapturedMs,'$.mic')>0)) AS capturing
      FROM Meetings WHERE endedAt IS NULL AND finalized=0 AND isDeleted=0 AND isTourDemo=0
      ORDER BY createdAt DESC LIMIT 1`).get()
    if(!row)return null
    const started=Date.parse(row.createdAt)
    if(started<=now && now-started<12*3600000)return {started,capturing:!!row.capturing}
  }finally{db.close()}
}
export function createLive({bundle=process.env.MASA_NATIVE,helpers=fileURLToPath(new URL('./',import.meta.url)),runner,clock=Date.now,readMusic=readSpotify,readCode=codexStatus,readMeeting=meetingTiming}={}){
  const native=runner||async function(name,args=[]){
    if(!bundle)throw Error('Masa Paneli kurulu değil.')
    const path=name==='Host'?join(bundle,'Contents','MacOS','MasaPaneli'):join(helpers,name)
    const {stdout}=await execute(path,args,{timeout:args[0]==='--controls'?1800:['Wispr','Away'].includes(name)?950:args.includes('--request')?90000:4500})
    return JSON.parse(stdout)
  }
  const blank=()=>({teams:{...noCall},spotify:{status:'idle'},calendar:{status:'loading',start:null,meetings:[]},
    codex:{state:'idle',count:0,at:null}})
  let snapshot=blank()
  const next={},pending={}
  let lastSeen=0,absentScans=0,leftSession=null,inAction=false,lastAction=-Infinity
  function update(key,interval,read,fallback){
    if(pending[key]||clock()<(next[key]||0))return
    const job=Promise.resolve().then(read).catch(()=>fallback).then(value=>{
      if(pending[key]!==job)return
      snapshot[key]=value
      next[key]=clock()+interval
      delete pending[key]
    })
    pending[key]=job
  }
  async function readTeams(){
    const source=snapshot
    const prior=source.teams
    async function read(){
      try{return await native('Teams',[])}catch{return null}
    }
    const waiting=()=>prior.active&&leftSession!==prior.session&&clock()-lastSeen<20000
    let raw=await read()
    if(source!==snapshot)return
    // A retry within the same poll is never a second vote for ending a call.
    if(waiting()&&!raw?.active&&raw?.scan!=='closed'&&raw?.trusted!==false){
      await new Promise(resolve=>setTimeout(resolve,150))
      if(source!==snapshot)return
      raw=await read()
      if(source!==snapshot)return
    }
    const info=teamsState(raw)
    if(info.active){
      // The old toolbar may still be visible immediately after a successful Leave.
      if(prior.active&&prior.session===leftSession&&clock()-lastAction<4500)return {...prior,controls:[]}
      info.session=waiting()?prior.session:randomUUID()
      lastSeen=clock()
      absentScans=0
      leftSession=null
    }else if(waiting()&&raw?.scan!=='closed'&&raw?.trusted!==false){
      // An AX timeout, partial toolbar or conflicting windows cannot confirm an end.
      absentScans=raw?.scan==='absent'&&raw.trusted?absentScans+1:0
      if(absentScans<3||clock()-lastSeen<4500){
        return {...prior,controls:[],muted:null,camera:null,sharing:null}
      }
    }
    return info
  }
  let prepareAfter=0
  async function readCalendar(){
    const source=snapshot
    const raw=await native('Outlook',[])
    // Retry a missing view only after consecutive reads on an unlocked Mac.
    // Never launch a closed Outlook or change a previously chosen week.
    if(raw.status==='noWindow'&&raw.canPrepare===true&&source.calendar.status==='noWindow'&&clock()>=prepareAfter){
      await pending.teams
      if(source!==snapshot||source.locked!==false||source.teams.active||inAction)return calendarState(raw,clock())
      prepareAfter=clock()+300000
      try{return calendarState(await native('Outlook',['--prepare']),clock())}catch{}
    }
    return calendarState(raw,clock())
  }
  function refresh(background=false){
    if(snapshot.locked===true||snapshot.locked===null)return
    if(!inAction)update('teams',1250,readTeams,{...noCall})
    if(background)return
    update('codex',1700,readCode,{state:'unavailable',count:0,at:null})
    update('calendar',6000,readCalendar,
      {status:'error',start:null,meetings:[]})
    update('spotify',3300,readMusic,{status:'error'})
  }
  function state(){
    if(snapshot.locked===true||snapshot.locked===null)checkLock()
    else refresh()
    return {...snapshot,calendar:calendarState(snapshot.calendar,clock())}
  }
  let sessionStart=null
  async function readWispr(){
    const source=snapshot
    let raw
    try{raw=await native('Wispr',['--status'])}catch{/* A missed observation is not a stop. */}
    if(source!==snapshot)return
    const at=clock()
    const last=source.wispr
    let status=raw?.status
    const listening=raw?.mic===true
    let meta
    if(listening||status==='notetaker'||status==='paused'){
      try{meta=readMeeting(at)}catch{/* Wispr versions without local timing metadata */}
    }
    // A live input can corroborate timing data even if the menu is unreadable.
    const uncertain=status==='unavailable'||(status==='dictation'&&raw.menu!=='dictation')
    if(uncertain&&listening&&meta?.capturing)status='notetaker'
    if(!['dictation','notetaker','paused'].includes(status)){
      const recent=last&&at>=last.at&&at-last.at<4000
      if(recent&&status!=='idle'&&raw?.mic!==false){
        if(last.status==='notetaker'||(!listening&&last.status==='paused'))return last
      }
      sessionStart=null
      return {status:status==='idle'?'idle':'unavailable',at,...(listening?{listening:true}:{})}
    }
    if(status==='dictation'){sessionStart=null;return {status,at}}
    const same=last?.elapsedMs!=null && (!meta || !sessionStart || meta.started===sessionStart)
    let elapsedMs=0
    if(same)elapsedMs=last.elapsedMs+(last.status==='paused'?0:Math.max(0,at-last.at))
    else if(meta)elapsedMs=at-meta.started
    if(Number.isFinite(raw.elapsedMs)&&raw.elapsedMs>=0)elapsedMs=raw.elapsedMs
    sessionStart=meta?.started??(same?sessionStart:null)
    const stopOnly=status==='notetaker'&&(raw.status!=='notetaker'||raw.menu==='bar')
    return {status,at,elapsedMs,...(stopOnly?{canPause:false}:{})}
  }
  let idleSeconds=null, collect=null, lastSample=-Infinity
  function checkLock(){
    update('locked',450,async()=>{
      let locked=null
      idleSeconds=null
      try{
        const probe=await native('Away',['--status'])
        locked=flag(probe?.locked)
        if(locked===false&&Number.isFinite(probe.idleSeconds))idleSeconds=probe.idleSeconds
      }catch{/* unknown */}
      if(locked!==false && snapshot.locked!==locked){
        // Forget prior data and detach unfinished reads. Their old promises
        // must not repopulate the panel on the other side of a lock.
        for(const key of Object.keys(pending))if(key!=='locked')delete pending[key]
        for(const key of Object.keys(next))if(key!=='locked')delete next[key]
        snapshot={...blank(),locked}
        sessionStart=null
        lastSeen=0;absentScans=0;leftSession=null
      }
      return locked
    },null)
    return pending.locked
  }
  // The panel and the background sampler share one timeline, even with two browsers.
  function startActivity(sample,getTimer){
    collect=()=>sample(clock(),{locked:snapshot.locked,idleSeconds,
      teams:snapshot.teams,wispr:snapshot.wispr},getTimer())
    const interval=setInterval(()=>{
      if(clock()-lastSample>=8000)panelState(true).catch(()=>{})
    },10000)
    interval.unref()
    return ()=>{clearInterval(interval);collect=null}
  }
  async function panelState(background=false){
    await checkLock()
    if(snapshot.locked===false){
      refresh(background)
      update('wispr',700,readWispr,{status:'unavailable',at:clock()})
      await pending.wispr
      if(background)await pending.teams
      if(pending.locked)await pending.locked
    }
    let day
    if(collect){
      lastSample=clock()
      try{day=collect()}catch{/* The remote must still work if stats cannot be saved. */}
    }
    if(snapshot.locked!==false)return {locked:snapshot.locked}
    return {...snapshot,day,calendar:calendarState(snapshot.calendar,clock())}
  }
  // Recheck the console and relevant controls for a press. Display-only
  // inference from microphone/SQLite data never authorizes recorder actions.
  async function forAction(kind){
    next.locked=0
    await checkLock()
    if(snapshot.locked!==false)return {locked:snapshot.locked}
    const source=snapshot
    let wispr,calendar
    if(kind==='wispr'){
      let raw
      try{raw=await native('Wispr',['--controls'])}catch{}
      wispr={status:raw?.status||'unavailable',...(raw?.menu==='bar'?{canPause:false}:{})}
      next.wispr=0
    }
    if(kind==='calendar'){
      try{calendar=calendarState(await native('Outlook',[]),clock())}
      catch{calendar=calendarState(null,clock())}
    }
    if(kind==='wispr'||kind==='calendar')await checkLock()
    if(source!==snapshot||snapshot.locked!==false)return {locked:true}
    return {locked:false,teams:snapshot.teams,wispr:wispr||snapshot.wispr,calendar:calendar||calendarState(snapshot.calendar,clock())}
  }
  async function joinMeeting(id){
    if(typeof id!=='string'||!/^[0-9a-f]{32}$/.test(id))return 'none'
    await checkLock()
    if(snapshot.locked!==false)return 'locked'
    try{
      const result=await native('Outlook',['--join',id])
      return result?.status==='ok'&&['teams','outlook'].includes(result.mode)?result.mode:'none'
    }catch{return 'none'}
    finally{next.calendar=0}
  }
  async function authorize(kind){
    if(kind==='teams'){
      const trusted=await native('Host',['--access'])
      if(!trusted)await execute('/usr/bin/open',['x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'])
    }else if(kind==='spotify'){
      await execute('/usr/bin/open',['x-apple.systempreferences:com.apple.preference.security?Privacy_Automation'])
    }else throw Error('Bilinmeyen izin.')
    next[kind]=0;refresh()
  }
  async function control({command,session,confirmed}){
    if(!commands.includes(command))throw Error('Bu toplantı işlemi tanımlı değil.')
    const info=snapshot.teams
    if(!info.active||!session||session===leftSession||session!==info.session||clock()-lastSeen>6500)
      throw Error('Toplantı durumu değişti. Tekrar kontrol et.')
    if(inAction||clock()-lastAction<800)throw Error('Biraz bekleyip tekrar dene.')
    if(!info.controls.includes(command==='stopShare'?'share':command))
      throw Error('Teams’te bu düğmeye ulaşılamıyor.')
    if(['leave','stopShare'].includes(command)&&confirmed!==true)throw Error('Önce işlemi onayla.')
    if((command==='share'&&info.sharing===true)||(command==='stopShare'&&info.sharing!==true))
      throw Error('Paylaşım durumu değişti.')
    inAction=true;lastAction=clock()
    try{
      const result=await native('Teams',[command])
      if(!result.ok)throw Error(result.error||'Teams işlemi uygulanamadı.')
      if(command==='leave')leftSession=session
      return {ok:true}
    }finally{
      inAction=false;next.teams=0
      refresh()
    }
  }
  return {state,panelState,startActivity,forAction,join:joinMeeting,control,authorize,settled:()=>Promise.all(Object.values(pending))}
}
