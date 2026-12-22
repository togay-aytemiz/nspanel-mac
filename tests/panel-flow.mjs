// Optional Playwright test. All native actions and calendar data are simulated.
import {chromium} from 'playwright'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {once} from 'node:events'
import {join} from 'node:path'
import {createMasa} from '../server.mjs'
import {defaults} from '../defaults.mjs'
import {tmpdir} from 'node:os'
const apps=['com.microsoft.teams2','com.spotify.client','md.obsidian','com.openai.codex','com.microsoft.Outlook'].map(id=>({id}))
const directory=mkdtempSync(join(tmpdir(),'masa-flow-'))
const initialConfig=defaults(apps)
let now=Date.UTC(2026,11,18,6,39)
const minute=60000
const future=now+21*minute
const info={locked:false,teams:{badge:3},calendar:{status:'ok',start:future,meetings:[],badge:2},wispr:{status:'idle'},codex:{counts:{ready:1,busy:2},quota:{remaining:74,resetsAt:now+86400000}}}
info.day={focus:135*minute,meeting:90*minute,rest:20*minute,mode:'focus',elapsed:0}
info.day.history=[{start:now-50*minute,end:now-20*minute,mode:'focus'},
 {start:now-20*minute,end:now-5*minute,mode:'meeting'},{start:now-5*minute,end:now,mode:'rest'}]
info.calendar.agenda=[{title:'Etkinlik',start:now-30*minute,end:now-10*minute},{title:'Ürün toplantısı',start:future,end:future+30*minute},
 {title:'Tasarım ekibi',start:future+90*minute,end:future+135*minute}]
const calls=[]
const live={state:()=>info,panelState:()=>{info.wispr.at=now;return info},join:id=>{calls.push(id);return 'teams'}}
const server=createMasa({directory,apps,initialConfig,live,now:()=>now,runMac:async action=>{
 calls.push(action.type)
 if(action.type==='wispr')info.wispr={status:'notetaker',at:now,elapsedMs:192000}
 if(action.type==='recorder')info.wispr.status={pause:'paused',resume:'notetaker',stop:'idle'}[action.command]
 if(action.type==='restoreAudio')return 'restored'
 return action.type==='wispr'?{message:'ok',canRestore:true}:'ok'
}})
server.listen(0,'127.0.0.1');await once(server,'listening')
const browser=await chromium.launch({channel:'chrome'})
try{
  const p=await browser.newPage({viewport:{width:480,height:480},timezoneId:'Europe/Istanbul',isMobile:true,hasTouch:true,reducedMotion:'reduce'})
  const origin='http://127.0.0.1:'+server.address().port
  const errs=[],posts=[]
  p.on('pageerror',e=>{errs.push(e.message);console.error(e.message)})
  await p.route('**/*',r=>{
   if(new URL(r.request().url()).origin!==origin)return r.abort()
   if(r.request().method()==='POST')posts.push(r.request().url().slice(origin.length))
   return r.continue()
  })
  p.setDefaultTimeout(3500)
  const show=s=>p.locator(s).waitFor()
  const tap=s=>p.locator(s).tap()
  const sync=async()=>{await p.evaluate(()=>sync(true)); await p.waitForTimeout(80)}
  const read=async()=>await(await fetch(origin+'/api/state')).json()
  const focus='#keys [data-icon=timer]',wispr='#keys [data-icon=wispr]'
  await p.goto(origin+'/')
  await p.locator('summary').click()
  await p.fill('#playlist','https://open.spotify.com/playlist/'+'a'.repeat(22))
  await p.click('#musicForm button')
  await p.getByText('Liste kaydedildi.').waitFor()
  await p.fill('#playlist','')
  await p.click('#musicForm button')
  await p.getByText('Odak müziği kapalı.').waitFor()
  await p.goto(origin+'/panel')
  await show(focus)
  assert.deepEqual(await p.locator('#keys button').evaluateAll(list=>list.map(b=>b.dataset.icon)),
    ['teams','outlook','codex','wispr','timer','away'])
  assert.equal(await p.locator('#dayTitle').innerText(),'Ürün toplantısı')
  assert.equal(await p.locator('#dayCount').innerText(),'2')
  assert.equal(await p.locator('#focusTotal').innerText(),'2s 15d')
  assert.equal(await p.locator('#rings').innerText(),'2')
  assert.equal(await p.locator('#rail i.past').count(),1)
  assert.equal(await p.locator('#rail i.next').count(),1)
  assert.equal(await p.locator('#rail b:not(.elapsed)').count(),3)
  assert.equal(await p.locator('#hours .past').innerText(),'09')
  const laps=await p.evaluate(()=>{
    const meter=document.querySelector('#focusRing'),track=document.querySelector('#rings .tracks circle')
    return [0,60,180,240,300,480,540].map(m=>{
      drawRing(meter,track,m*60000)
      const [arc,length]=meter.getAttribute('stroke-dasharray').split(' ').map(Number)
      return [meter.style.visibility==='hidden'?0:Math.round(100*arc/length),Number(track.getAttribute('stroke-opacity'))]
    })
  })
  assert.deepEqual(laps,[[0,.18],[25,.18],[75,.18],[100,.18],[25,.52],[100,.52],[25,.52]])
  // Scheduled events alone do not extend the workday.
  const line=await p.evaluate(()=>{
    const at=(h,m=0)=>+new Date(2026,11,18,h,m)
    const rows=[[7,8],[8,10],[13,14],[18,20],[20,21]].map(([a,b])=>({start:at(a),end:at(b)}))
    const points=[at(8,59),at(9),at(14),at(19),at(19,1)].map(time=>{
      drawDayLine(time,rows)
      const marker=document.querySelector('#rail em')
      return marker.hidden?null:marker.style.left
    })
    const blocks=Array.from(document.querySelectorAll('#rail i'),el=>[el.style.left,el.style.width])
    const labels=Array.from(document.querySelectorAll('#hours span'),el=>el.textContent)
    return {points,blocks,labels}
  })
  assert.deepEqual(line.points,[null,'0%','50%','100%',null])
  assert.deepEqual(line.blocks,[['0%','10%'],['40%','10%'],['90%','10%']])
  assert.deepEqual(line.labels,['09','11','13','15','17','19'])
  for(const size of [320,480]){
    await p.setViewportSize({width:size,height:size})
    const overtime=await p.evaluate(()=>{
      const at=(h,m=0)=>+new Date(2026,11,18,h,m)
      const work={start:at(18,50),end:at(19),mode:'focus'}
      const history=[work],ends=[]
      for(let h=19;h<=23;h++){
        const now=at(h,15)
        history.push({start:at(h),end:now,mode:h%2?'focus':'meeting'})
        drawDayLine(now,[{start:at(19),end:at(19,30)}],history)
        const labels=Array.from(document.querySelectorAll('#hours span'))
        const boxes=labels.map(el=>el.getBoundingClientRect())
        if(boxes.some((r,i)=>i&&boxes[i-1].right>=r.left))throw Error('Overlapping hours')
        if(document.querySelector('#rail em').hidden)throw Error('Missing current time')
        ends.push(labels[labels.length-1].textContent)
      }
      hourlyBreakdown(at(23,15),history)
      const final=Array.from(document.querySelectorAll('#hourRows tr:last-child>*'),el=>el.textContent)
      const rest={start:at(19),end:at(21),mode:'rest'}
      drawDayLine(at(21),[],[work,rest])
      const noWork=document.querySelector('#hours span:last-child').textContent
      drawDayLine(at(21),[],[history[1],{...rest,start:at(19,15)}])
      const retained=document.querySelector('#hours span:last-child').textContent
      drawDayLine(at(24),[],history)
      return {ends,final,noWork,retained,reset:document.querySelector('#hours span:last-child').textContent}
    })
    assert.deepEqual(overtime,{ends:['20','21','22','23','24'],final:['23–24','15 dk','—','—'],noWork:'19',retained:'20',reset:'19'})
  }
  await sync()
  for(const size of [320,480]){
    await p.setViewportSize({width:size,height:size})
    assert.ok(await p.evaluate(()=>{
      const hours=Array.from(document.querySelectorAll('#hours span'),el=>el.getBoundingClientRect())
      return hours.every((r,i)=>r.width>0&&(!i||hours[i-1].right<r.left))
    }),'hours must stay apart')
  }
  for(const size of [320,480]){
    await p.setViewportSize({width:size,height:size})
    assert.ok(await p.evaluate(()=>{
      const now=Date.now()+offset
      drawDayLine(now,[],[{start:now-10000,end:now,mode:'focus'}])
      const box=document.querySelector('#rail b.focus').getBoundingClientRect()
      const rail=document.querySelector('#rail').getBoundingClientRect()
      const line=document.querySelector('#rail em'),marker=line.getBoundingClientRect()
      return getComputedStyle(line).backgroundColor==='rgb(255, 64, 72)'&&
        marker.top<=rail.top&&marker.bottom>=rail.bottom&&
        marker.bottom<document.querySelector('#hours').getBoundingClientRect().top&&
        box.height>=4&&marker.left-box.left>=3
    }),'The red clock marker spans both rows and leaves short intervals visible')
  }
  await sync()
  await tap('#rings');await show('#today')
  assert.equal(await p.locator('#agenda>div').count(),2)
  await tap('#hourView');await show('#hourly')
  assert.deepEqual(await p.locator('#hourRows tr>*').allTextContents(),['09–10','19 dk','15 dk','5 dk'])
  assert.equal(await p.locator('#todayRings .focus').getAttribute('stroke-dasharray'),await p.locator('#focusRing').getAttribute('stroke-dasharray'))
  assert.ok(await p.evaluate(()=>{
    const at=(h,m=0)=>+new Date(2026,11,18,h,m)
    hourlyBreakdown(at(11),[{start:at(9,45),end:at(10,20),mode:'meeting'}])
    drawDayLine(at(11),[{start:at(10),end:at(12)},{start:at(13),end:at(14)}])
    return document.querySelector('#rail .current')&&document.querySelector('#rail .next')&&
      Array.from(document.querySelectorAll('#hourRows tr td:nth-child(3)'),e=>e.textContent).join()==='15 dk,20 dk'
  }))
  const weeks=async route=>{
    const response=await route.fetch()
    const state=await response.json()
    const offset=Number(new URL(route.request().url()).searchParams.get('week'))
    state.week=offset===1?{offset,start:'2026-12-07',today:'2026-12-18',older:false,days:[]}:
      {offset,start:'2026-12-14',today:'2026-12-18',older:true,days:[
        {day:'2026-12-14',focus:480*minute,meeting:0,rest:30*minute},
        {day:'2026-12-18',focus:135*minute,meeting:90*minute,rest:20*minute}
      ]}
    await route.fulfill({response,json:state})
  }
  await p.route('**/api/state*week=*',weeks)
  await tap('#weekView');await show('#weekTable')
  assert.deepEqual(await p.locator('#weekRows tr:first-child td').allTextContents(),['10s 15d','1s 30d','50 dk'])
  assert.equal(await p.locator('#weekRows tr[aria-current=date] th').innerText(),'Cum 18')
  assert.equal(await p.locator('#weekRows .missing').count(),5)
  for(const size of [320,480]){
    await p.setViewportSize({width:size,height:size})
    assert.ok(await p.evaluate(()=>document.querySelector('#sheetTitle').getBoundingClientRect().top>=0&&
      document.querySelector('#weekRows').getBoundingClientRect().bottom<=innerHeight))
  }
  await tap('#olderWeek');await show('#weekEmpty')
  assert.ok(await p.locator('#olderWeek').isDisabled())
  await tap('#newerWeek');await show('#weekTable')
  assert.ok(await p.locator('#newerWeek').isDisabled())
  await tap('#programView');await show('#agenda')
  await p.unroute('**/api/state*week=*',weeks)
  await tap('#closeSheet')
  for(const icon of ['timer','away']){
   const image=p.locator('#keys [data-icon='+icon+'] img')
   await image.evaluate(img=>img.decode())
   assert.ok(await image.isVisible())
  }
  assert.equal(await p.locator(focus+' span').textContent(),'Odak / Mola')
  await tap(focus);await show('#durations')
  assert.equal(await p.locator('#focusTimes button').count(),4)
  assert.equal(await p.locator('#restTimes button').count(),3)
  await tap('#focusTimes button:nth-child(2)');await show(focus+'.timed')
  assert.ok(await p.locator(focus+' img').isHidden())
  assert.ok(await p.locator(focus+' .miniDial').isVisible())
  assert.equal((await read()).timer.total,25*minute)
  await tap(wispr);await show('#dayStrip[data-mode=notetaker]')
  assert.ok(await p.locator('#sheet').isHidden())
  await tap('#dayBody');await show('#recording')
  assert.equal(await p.locator('#sheetTitle').innerText(),'Toplantı notu')
  assert.equal((await read()).timer.pausedBy,'wispr')
  await tap('#holdNote');await show('#sheet.paused')
  await tap('#holdNote');await show('#sheet:not(.paused) #recording')
  await tap('#closeSheet');await tap(wispr);await show('#recording')
  assert.equal(calls.filter(x=>x==='wispr').length,1)
  info.wispr.canPause=false
  await sync()
  assert.ok(await p.locator('#holdNote').isHidden())
  await tap('#stopNote');await show('#afterNote')
  await tap('#restore')
  await p.waitForFunction(()=>document.querySelector('#sheet').hidden)
  assert.ok((await read()).timer.end>now)
  assert.equal(calls.at(-1),'restoreAudio')
  await p.evaluate(()=>dismissToast())
  await p.waitForTimeout(280)
  // Reopening the combined menu never starts a new timer by itself.
  const prev=posts.length
  await tap(focus);await show('#durations')
  assert.equal(posts.length,prev)
  await tap('#focusTimes button:last-child')
  await p.waitForTimeout(260)
  assert.equal((await read()).timer.total,60*minute)
  await tap(focus);await show('#durations')
  await tap('#restTimes button:nth-child(2)')
  await p.waitForTimeout(260)
  assert.equal((await read()).timer.total,10*minute)
  assert.equal((await read()).timer.kind,'break')
  assert.ok(await p.locator(focus+' .miniDial').isVisible())
  await tap(focus);await tap('#currentTimer');await show('#timer')
  assert.equal(await p.locator('#mode').textContent(),'Mola')
  await tap('#reset');await show('#deck')
  now=future-5*minute
  const a={title:'Ürün toplantısı',start:future,canJoin:true,id:'a'.repeat(32)}
  const b={title:'Tasarım değerlendirmesi',start:future,canJoin:false,id:'b'.repeat(32)}
  info.calendar.meetings=[a];await sync()
  await show('#upcoming')
  await tap('#upcoming');await p.waitForTimeout(280)
  assert.deepEqual(calls.slice(-2),['quiet',a.id])
  const inProgress={...a,start:now-12*minute,end:now+minute}
  info.calendar.meetings=[inProgress];await sync()
  await show('#upcoming')
  assert.equal(await p.locator('#joinText').innerText(),'Katıl')
  assert.ok((await p.locator('#meetingWhen').innerText()).includes('Başladı'))
  info.calendar.meetings=[{...inProgress,end:now}];await sync()
  assert.ok(await p.locator('#upcoming').isHidden())
  info.calendar.meetings=[a,b];await sync()
  await tap('#upcoming');await show('#meetingList')
  await tap('#meetingList button:nth-child(2)');await p.waitForTimeout(220)
  assert.deepEqual(calls.slice(-2),['quiet',b.id])
  info.wispr.status='dictation';await sync();await show('#dayStrip[data-mode=dictation]')
  const n=posts.length;await tap(wispr);await p.waitForTimeout(100);assert.equal(posts.length,n)
  info.wispr.status='notetaker';await sync();await tap(wispr);await show('#recording')
  // A recording already in progress must yield to the Teams remote.
  const meeting={active:true,session:'test-call',muted:true,camera:false,sharing:false,
   controls:['mic','camera','share','leave']}
  info.teams=meeting;await sync();await show('#meeting')
  assert.ok(await p.locator('#sheet').isHidden())
  assert.equal(await p.locator('.call-grid button:enabled').count(),4)
  // Starting Wispr from Teams must leave the remote usable.
  info.wispr.status='idle';await sync()
  await p.waitForTimeout(700)
  await tap('#callWispr')
  await show('#callWispr[data-mode=notetaker]')
  assert.ok(await p.locator('#sheet').isHidden(),'Wispr must not cover Teams')
  const topmost=()=>p.locator('.call-grid button').evaluateAll(buttons=>buttons.every(b=>{
   const box=b.getBoundingClientRect()
   return b.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2))
  }))
  assert.ok(await topmost())
  await tap('#leave');await show('#confirmCall')
  // A dropped response cannot dismiss the remote or leave a destructive confirmation live.
  const dropState=r=>r.abort()
  await p.route('**/api/state*',dropState)
  await sync()
  assert.ok(await p.locator('#meeting').isVisible(),'one network failure dismissed Teams')
  assert.ok(await p.locator('#confirmCall').isHidden())
  assert.ok(await p.locator('#mic').isDisabled())
  await p.unroute('**/api/state*',dropState)
  await sync()
  assert.ok(await p.locator('#mic').isEnabled())
  await p.evaluate(()=>dismissToast())
  await tap('#leave');await show('#confirmCall')
  await tap('#confirmCancel')
  await tap('#callWispr');await show('#recording')
  await tap('#closeSheet');await sync()
  assert.ok(await topmost())
  await tap('#toKeys');await show('#backCall')
  await p.route('**/api/state*',dropState)
  await sync()
  await p.unroute('**/api/state*',dropState)
  await sync()
  assert.ok(await p.locator('#backCall').isVisible(),'lost manual view choice')
  assert.ok(await p.locator('#meeting').isHidden())
  await p.evaluate(()=>dismissToast())
  await tap('#backCall');await show('#meeting')
  assert.ok(await topmost())
  assert.ok(!posts.includes('/api/meeting'))
  // A request that never resolves must also disable the controls.
  const waiting=[]
  const holdState=r=>{waiting.push(r)}
  await p.route('**/api/state*',holdState)
  await p.evaluate(()=>{sync(true)})
  await p.waitForTimeout(4350)
  assert.ok(await p.locator('#meeting').isVisible())
  assert.ok(await p.locator('#mic').isDisabled(),'stalled network left controls active')
  await p.unroute('**/api/state*',holdState)
  for(const r of waiting)await r.abort()
  await sync()
  assert.ok(await p.locator('#mic').isEnabled())
  // Replacing the Teams toolbar must neither close the remote nor repeat a tap.
  const sent=[]
  live.control=async({command,session})=>{
   sent.push([command,session])
   if(command==='mic')info.teams.muted=!info.teams.muted
   return {ok:true}
  }
  info.teams={...meeting,controls:[]};await sync()
  assert.ok(await p.locator('#meeting').isVisible())
  assert.ok(await p.locator('#mic').isDisabled())
  info.teams.controls=['mic','leave'];await sync()
  await p.waitForTimeout(700)
  await tap('#mic');await show('#mic.on:enabled')
  assert.equal(await p.locator('#mic small').innerText(),'Açık')
  assert.deepEqual(sent,[['mic',meeting.session]])
  assert.ok(await topmost())
  info.teams={active:false};await sync();await show('#deck')
  info.locked=true;await sync();await show('#lockClock')
  assert.equal(await p.locator('button:visible').count(),0)
  info.locked=false;info.wispr.status='idle';await sync()
  for(const size of [320,480,600]){
   await p.setViewportSize({width:size,height:size})
   await sync()
   const ok=await p.evaluate(()=>Array.from(document.querySelectorAll('#deck header,#keys button,#joinText')).every(x=>x.scrollWidth<=x.clientWidth+1))
   assert.ok(ok,'overflow at '+size)
  }
  // Simulate a WebView that lacks motion queries and alpha-hex color support.
  await p.emulateMedia({reducedMotion:'no-preference'})
  await p.route('**/panel.css*',async route=>{
   const response=await route.fetch()
   await route.fulfill({response,body:(await response.text()).replaceAll('prefers-reduced-motion','unknown-motion')
     .replace(/#[0-9a-f]{8}\b/gi,'unsupported-color')})
  })
  info.wispr={status:'notetaker',elapsedMs:120000}
  await p.goto(origin+'/panel')
  await show('#dayWave')
  const stripColor=()=>p.locator('#dayStrip').evaluate(el=>getComputedStyle(el).backgroundColor)
  assert.equal(await stripColor(),'rgb(0, 0, 0)')
  const bars=selector=>p.locator(selector+' i').evaluateAll(list=>list.map(i=>i.getBoundingClientRect().height))
  const stripWave=await bars('#dayWave')
  await p.waitForTimeout(320)
  assert.notDeepEqual(await bars('#dayWave'),stripWave)
  await tap('#dayBody');await show('#recording')
  const wave=await bars('#wave')
  await p.waitForTimeout(320)
  assert.notDeepEqual(await bars('#wave'),wave,'note wave should move on legacy WebViews')
  info.wispr.status='paused';await sync()
  assert.equal(await stripColor(),'rgb(0, 0, 0)')
  assert.equal(await p.locator('#rail').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(72, 73, 90)')
  const flat=await bars('#wave')
  await p.waitForTimeout(250)
  assert.deepEqual(await bars('#wave'),flat)

  info.wispr.status='notetaker';info.teams=meeting;await sync();await show('#callWave')
  const mini=await bars('#callWave')
  await p.waitForTimeout(320)
  assert.notDeepEqual(await bars('#callWave'),mini)
  assert.ok(await topmost())
  info.locked=true;await sync();await show('#lockClock')
  assert.ok(await p.locator('#callWave').isHidden())
  assert.deepEqual(errs,[])
  console.log('Dokunmatik panel akışları geçti.')
}finally{await browser.close();server.close();rmSync(directory,{recursive:true,force:true})}
