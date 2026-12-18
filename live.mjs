import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { codexStatus } from './codex-status.mjs'

const execute=promisify(execFile)
const commands=['mic','camera','share','stopShare','leave']
const noCall={trusted:false,active:false,controls:[],badge:null,muted:null,camera:null,sharing:null}
const flag=v=>typeof v==='boolean'?v:null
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
 const player=Application('com.spotify.client')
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
export function createLive({bundle=process.env.MASA_NATIVE,runner,clock=Date.now,readMusic=readSpotify,readCode=codexStatus,readMeeting=meetingTiming}={}){
  const native=runner||async function(name,args=[]){
    if(!bundle)throw Error('Masa Paneli kurulu değil.')
    const file=name==='Host'?'MacOS/MasaPaneli':'Helpers/'+name
    const path=['Outlook','Wispr','Away'].includes(name)?fileURLToPath(new URL('./'+name,import.meta.url)):join(bundle,'Contents',file)
    const {stdout}=await execute(path,args,{timeout:['Wispr','Away'].includes(name)?950:args.includes('--request')?90000:4500})
    return JSON.parse(stdout)
  }
  const blank=()=>({teams:{...noCall},spotify:{status:'idle'},calendar:{status:'loading',start:null},
    codex:{state:'idle',count:0,at:null}})
  let snapshot=blank()
  const next={},pending={}
  let epoch=0,lastSeen=0,inAction=false,lastAction=-Infinity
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
    const info=teamsState(await native('Teams',[]))
    if(source!==snapshot)return
    const prior=snapshot.teams
    if(info.active){
      if(!prior.active)epoch=randomUUID()
      lastSeen=clock()
      info.session=epoch
    }else if(info.trusted&&prior.active&&clock()-lastSeen<4500){
      return {...prior,controls:[]}
    }
    return info
  }
  function refresh(){
    if(snapshot.locked===true||snapshot.locked===null)return
    if(!inAction)update('teams',1250,readTeams,{...noCall})
    update('codex',1700,readCode,{state:'unavailable',count:0,at:null})
    update('calendar',6000,()=>native('Outlook',[]),{status:'error',start:null})
    update('spotify',3300,readMusic,{status:'error'})
  }
  function state(){
    if(snapshot.locked===true||snapshot.locked===null)checkLock()
    else refresh()
    return {...snapshot}
  }
  let sessionStart=null
  async function readWispr(){
    const source=snapshot
    const raw=await native('Wispr',['--status'])
    if(source!==snapshot)return
    const at=clock()
    let status=raw.status
    if(status==='idle'||!['dictation','notetaker','paused'].includes(status)){
      sessionStart=null
      return {status:status==='idle'?'idle':'unavailable',at}
    }
    let meta
    try{meta=readMeeting(at)}catch{/* Wispr versions without local timing metadata */}
    if(status==='dictation'&&raw.mic&&meta?.capturing)status='notetaker'
    if(status==='dictation'){sessionStart=null;return {status,at}}
    const last=snapshot.wispr
    const same=last?.elapsedMs!=null && (!meta || !sessionStart || meta.started===sessionStart)
    let elapsedMs=0
    if(same)elapsedMs=last.elapsedMs+(last.status==='paused'?0:Math.max(0,at-last.at))
    else if(meta)elapsedMs=at-meta.started
    if(Number.isFinite(raw.elapsedMs)&&raw.elapsedMs>=0)elapsedMs=raw.elapsedMs
    sessionStart=meta?.started??(same?sessionStart:null)
    return {status,at,elapsedMs}
  }
  function checkLock(){
    update('locked',450,async()=>{
      let locked=null
      try{locked=flag((await native('Away',['--status']))?.locked)}catch{/* unknown */}
      if(locked!==false && snapshot.locked!==locked){
        // Forget prior data and detach unfinished reads. Their old promises
        // must not repopulate the panel on the other side of a lock.
        for(const key of Object.keys(pending))if(key!=='locked')delete pending[key]
        for(const key of Object.keys(next))if(key!=='locked')delete next[key]
        snapshot={...blank(),locked}
        sessionStart=null
        lastSeen=0
      }
      return locked
    },null)
    return pending.locked
  }
  async function panelState(){
    await checkLock()
    if(snapshot.locked!==false)return {locked:snapshot.locked}
    refresh()
    update('wispr',700,readWispr,{status:'unavailable',at:clock()})
    await pending.wispr
    if(pending.locked)await pending.locked
    return snapshot.locked===false?{...snapshot}:{locked:snapshot.locked}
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
    if(!info.active||!session||session!==info.session||clock()-lastSeen>6500)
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
      return {ok:true}
    }finally{
      inAction=false;next.teams=0
      refresh()
    }
  }
  return {state,panelState,control,authorize,settled:()=>Promise.all(Object.values(pending))}
}
