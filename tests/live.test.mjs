import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createLive,spotifyState,teamsState} from '../live.mjs'
test('Spotify yalnızca izin verilen kapakları taşır, oynatma saniyesini ms yapar',()=>{
 const input={status:'track',title:'A',artist:'B',duration:250000,position:2.5,cover:'https://i.scdn.co/image/ab1234567890',token:'private',playing:true}
 const value=spotifyState(input)
 assert.equal(value.position,2500);assert.equal(value.cover,input.cover)
 assert.equal(value.token,undefined)
 assert.equal(spotifyState({...input,cover:'https://other.invalid/image/ab1234567890'}).cover,null)
 assert.equal(spotifyState({status:'track'}).status,'idle')
})
test('Bildirimler sınırlı, yetki yokken komut yok',()=>{
 const result=teamsState({trusted:true,badge:5,active:true,controls:['mic','run'],content:'secret'})
 assert.equal(result.badge,5);assert.deepEqual(result.controls,['mic']);assert.equal(result.content,undefined)
 assert.equal(teamsState({trusted:false,badge:5,active:true}).active,false)
})
test('Toplantı oturumu değişince komut reddi ve onay gerekliliği',async()=>{
 let now=10000,call={active:false,trusted:true},commands=[]
 const live=createLive({clock:()=>now,runner:async(name,args)=>{
  if(name==='Outlook')return {status:'ok',start:null}
  if(!args.length)return call
  commands.push(args[0]);return {ok:true}
 },readMusic:async()=>({status:'idle'}),readCode:async()=>({state:'idle'})})
 async function poll(dt=2500){now+=dt;live.state();await live.settled();return live.state().teams}
 assert.equal((await poll()).active,false)
 await assert.rejects(live.control({command:'mic'}))
 call={active:true,trusted:true,sharing:false,controls:['mic','camera','share','leave']}
 const {session}=await poll()
 await assert.rejects(live.control({session,command:'foo'}))
 await assert.rejects(live.control({session,command:'leave'}))
 await assert.rejects(live.control({session,command:'stopShare',confirmed:true}))
 await live.control({session,command:'mic'})
 await assert.rejects(live.control({session,command:'mic'}))
 await live.settled()
 await poll()
 await live.control({session,command:'camera'})
 await live.settled()
 call.sharing=true
 await poll()
 await assert.rejects(live.control({session,command:'stopShare'}))
 await live.control({session,command:'stopShare',confirmed:true})
 await live.settled()
 await poll()
 await live.control({session,command:'leave',confirmed:true})
 await live.settled(); call.active=false
 assert.equal((await poll()).controls.length,0)
 assert.equal((await poll()).active,false)
 call.active=true
 assert.notEqual((await poll()).session,session)
 await assert.rejects(live.control({session,command:'leave',confirmed:true}))
 assert.deepEqual(commands,['mic','camera','stopShare','leave'])
})

test('Wispr dikte, Notetaker, duraklatma ve durdurma birbirinden bağımsızdır',async()=>{
 let now=1500000,reading={status:'dictation',mic:true},meta=null
 const live=createLive({clock:()=>now,runner:async(name,args)=>{
  if(name==='Away')return {locked:false}
  if(name!=='Wispr')return {}
  assert.deepEqual(args,['--status'])
  if(!reading)throw Error('timeout')
  return {...reading,private:'never forward'}
 },readMeeting:()=>meta,readMusic:async()=>({}),readCode:async()=>({})})
 async function poll(ms=1200){now+=ms;return (await live.panelState()).wispr}
 assert.deepEqual(await poll(),{status:'dictation',at:now})
 reading={status:'idle',mic:false}
 assert.equal((await poll()).status,'idle')
 reading={status:'notetaker',mic:true}
 meta={started:now-120000,capturing:true}
 assert.deepEqual(await poll(),{status:'notetaker',elapsedMs:121200,at:now})
 reading={status:'paused',mic:false}
 const paused=await poll()
 assert.equal(paused.status,'paused')
 assert.equal((await poll(3000)).elapsedMs,paused.elapsedMs)
 reading={status:'notetaker',mic:true}
 assert.equal((await poll()).elapsedMs,paused.elapsedMs)
 assert.equal((await poll()).elapsedMs,paused.elapsedMs+1200)
 reading={status:'idle',mic:false}
 assert.deepEqual(await poll(),{status:'idle',at:now})
 meta=null;reading={status:'notetaker',mic:true}
 assert.equal((await poll()).elapsedMs,0)
 reading=null
 assert.equal((await poll()).status,'notetaker')
 reading={status:'notetaker',mic:true}
 assert.equal((await poll()).elapsedMs,2400)
 reading=null
 assert.equal((await poll(4100)).status,'unavailable')
 reading={status:'dictation',mic:true};meta={started:now-3000,capturing:true}
 assert.equal((await poll()).status,'notetaker')
 reading={status:'unavailable',mic:false}
 assert.deepEqual(await poll(),{status:'unavailable',at:now})
 reading={status:'dictation',menu:'dictation',mic:true}
 assert.equal((await poll()).status,'dictation')
 reading={status:'dictation',mic:true};meta=null
 assert.equal((await poll()).status,'dictation')
})

test('Mac kilitliyken yalnız kilit bilgisi döner, kilit açıldığında veriler yeniden okunur',async()=>{
 let now=1000,locked=true
 const calls=[]
 const live=createLive({clock:()=>now,runner:async(name,args)=>{
   calls.push([name,args])
   if(name==='Away')return {locked,private:'never forward'}
   if(name==='Teams')return {trusted:true,active:true,controls:['mic'],badge:3}
   if(name==='Wispr')return {status:'idle'}
   return {status:'ok',badge:2}
 },readMusic:async()=>{calls.push(['music']);return {status:'track',title:'private'}},
 readCode:async()=>{calls.push(['code']);return {state:'working'}}})
 const [first,second]=await Promise.all([live.panelState(),live.panelState()])
 assert.deepEqual(first,{locked:true})
 assert.deepEqual(second,first)
 await live.panelState()
 live.state()
 assert.deepEqual(calls,[['Away',['--status']]])
 locked=false;now+=1100
 assert.equal((await live.panelState()).locked,false)
 await live.settled()
 const unlocked=await live.panelState()
 assert.equal(unlocked.spotify.title,'private')
 assert.equal(unlocked.teams.active,true)
 const session=unlocked.teams.session
 locked=true;now+=1100
 assert.deepEqual(await live.panelState(),{locked:true})
 await assert.rejects(live.control({session,command:'mic'}))
 locked=false;now+=1100
 await live.panelState();await live.settled()
 assert.notEqual((await live.panelState()).teams.session,session)
 assert.equal(calls.filter(([name])=>name==='music').length,2)
})

test('Kilit durumu okunamazsa null döner, eski medya sonucu yeni oturuma taşınmaz',async()=>{
 let now=0,probe={locked:false},finish
 const live=createLive({clock:()=>now,runner:async name=>{
   if(name!=='Away')return {}
   if(!probe)throw Error('timeout')
   return probe
 },readCode:()=>({}),readMusic:()=>new Promise(resolve=>{finish=resolve})})
 await live.panelState()
 const stale=finish
 now+=1100;probe=null
 assert.deepEqual(await live.panelState(),{locked:null})
 now+=1100;probe={locked:'false'}
 assert.deepEqual(await live.panelState(),{locked:null})
 now+=1100;probe={locked:false}
 await live.panelState()
 finish({status:'idle'})
 await live.settled()
 stale({status:'track',title:'private'})
 await new Promise(resolve=>setImmediate(resolve))
 assert.deepEqual((await live.panelState()).spotify,{status:'idle'})
})

test('Bitiş saati yoksa takvim yalnız ±5 dk içindeki başlık ve kimlikleri taşır, bağlantılar iletilmez',async()=>{
  let now=1700000000000
  const id='abc01234'.repeat(4)
  const input={id,title:'Ekip https://example.org/page',start:now-300000,canJoin:true,url:'private'}
  const calendar={status:'ok',badge:3,start:now+3600000,meetings:[
    input, {...input,id:'invalid'}, {...input,id:'0'.repeat(32),start:now+300001},
    {...input,id:'1'.repeat(32),start:now-300001}
  ]}
  const calls=[]
  const live=createLive({clock:()=>now,runner:async(name,args)=>{
    if(name==='Away')return {locked:false}
    if(name==='Outlook'){
      if(args.length){calls.push(args);return {status:'ok',mode:'teams',url:'private'}}
      return calendar
    }
    return {}
  },readMusic:async()=>({}),readCode:async()=>({})})
  await live.panelState();await live.settled()
  const result=(await live.panelState()).calendar
  assert.equal(result.start,calendar.start)
  assert.equal(result.badge,3)
  assert.deepEqual(result.meetings,[{id,title:'Ekip',start:input.start,canJoin:true}])
  assert.equal(await live.join('123456'),'none')
  assert.equal(await live.join(id),'teams')
  assert.deepEqual(calls,[['--join',id]])
  now+=2
  assert.deepEqual(live.state().calendar.meetings,[])
  await live.settled()
  assert.deepEqual(live.state().calendar.meetings.map(m=>m.id),['0'.repeat(32)])
})

test('Kayıt komutu için görünüm tahminine değil Wispr menüsünün yeni durumuna bakılır',async()=>{
  let locked=false
  const live=createLive({clock:()=>1000,runner:async name=>{
    if(name==='Away')return {locked}
    if(name==='Wispr')return {status:'dictation',mic:true}
    return {}
  },readMeeting:()=>({capturing:true,started:500}),readMusic:async()=>({}),readCode:async()=>({})})
  assert.equal((await live.panelState()).wispr.status,'notetaker')
  assert.equal((await live.forAction('wispr')).wispr.status,'dictation')
  locked=true
  assert.deepEqual(await live.forAction('wispr'),{locked:true})
  assert.equal(await live.join('a'.repeat(32)),'locked')
})

test('Kilitliyken eylem okunmaz. Açıldıktan sonra güncel Outlook seçimi denetlenir',async()=>{
  let locked=true,reads=0
  const live=createLive({runner:async(name,args)=>{
    if(name==='Away')return {locked}
    if(name==='Outlook'){reads++;return {status:'ok',meetings:[]}}
    throw Error('beklenmeyen çağrı')
  }})
  assert.deepEqual(await live.forAction('calendar'),{locked:true})
  assert.equal(reads,0)
  locked=false
  assert.deepEqual((await live.forAction('calendar')).calendar.meetings,[])
  assert.equal(reads,1)
})

test('Teams yardımcısı servis dizininden okunur, Outlook katılım işleviyle karışmaz',async t=>{
  const {mkdtempSync,mkdirSync,writeFileSync,rmSync}=await import('node:fs')
  const {tmpdir}=await import('node:os')
  const {join}=await import('node:path')
  const bundle=mkdtempSync(join(tmpdir(),'Masa Paneli-'))
  t.after(()=>rmSync(bundle,{recursive:true,force:true}))
  const helpers=join(bundle,'app')
  mkdirSync(helpers,{recursive:true})
  writeFileSync(join(helpers,'Teams'),`#!/bin/sh
if [ "$#" -eq 0 ]; then
  echo '{"trusted":true,"active":true,"controls":["mic","camera","share","leave"]}'
elif [ "$1" = mic ]; then
  echo '{"ok":true}'
fi
`,{mode:0o700})
  const live=createLive({bundle,helpers,readMusic:async()=>({}),readCode:async()=>({})})
  live.state()
  await live.settled()
  const {teams}=live.state()
  assert.equal(teams.trusted,true)
  assert.equal(teams.active,true)
  assert.deepEqual(teams.controls,['mic','camera','share','leave'])
  assert.deepEqual(await live.control({session:teams.session,command:'mic'}),{ok:true})
  await live.settled()
})

test('Teams pencere değişiminde tek kopma kumandayı kapatmaz, eski komutlar çalışmaz',async()=>{
  let now=10000,available=true,actions=0,missingOnce=false
  const live=createLive({clock:()=>now,runner:async(name,args)=>{
    if(name!=='Teams')return {}
    if(args.length){actions++;return {ok:true}}
    if(missingOnce){missingOnce=false;return {trusted:true,active:false}}
    if(!available)throw Error('Teams read timed out')
    return {trusted:true,active:true,controls:['mic','leave'],muted:true}
  },readMusic:async()=>({}),readCode:async()=>({})})
  async function poll(ms=1600){
    now+=ms;live.state();await live.settled();return live.state().teams
  }
  const {session}=await poll()
  missingOnce=true
  const swapped=await poll()
  assert.equal(swapped.session,session)
  assert.ok(swapped.controls.includes('mic'))
  available=false
  const gap=await poll()
  assert.equal(gap.session,session)
  assert.deepEqual(gap.controls,[])
  await assert.rejects(live.control({command:'mic',session}))
  available=true
  const restored=await poll()
  assert.equal(restored.session,session)
  assert.ok(restored.controls.includes('mic'))
  available=false
  assert.equal((await poll(5000)).session,session)
  assert.equal((await poll(15000)).active,false)
  assert.equal(actions,0)
})

test('Outlook takvimi yoksa iki okumadan sonra bir kere hazırlar ve sürmekte olan toplantıyı verir',async()=>{
  let now=1800000000000
  const start=now-12*60000, end=now+8*60000
  const calls=[]
  const live=createLive({clock:()=>now,readMusic:async()=>({}),readCode:async()=>({}),
    runner:async(name,args)=>{
      if(name==='Away')return {locked:false}
      if(name==='Teams')return {trusted:true,active:false}
      if(name!=='Outlook')return {}
      calls.push(args)
      if(args[0]!=='--prepare')return {status:'noWindow',canPrepare:true,meetings:[]}
      return {status:'ok',meetings:[{id:'a'.repeat(32),start,end,title:'Planlama',canJoin:true}]}
    }})
  async function poll(){await live.panelState();await live.settled();return live.state().calendar}
  assert.equal((await poll()).status,'noWindow')
  now+=7000
  const result=await poll()
  assert.equal(result.status,'ok')
  assert.equal(result.meetings[0].end,end)
  now=end
  assert.equal(live.state().calendar.meetings.length,0)
  await live.settled()
  assert.deepEqual(calls,[[],[],['--prepare'],[]])
})

test('Takvim hazırlığı kilit, görüşme, uygun olmayan görünüm ve yeniden deneme aralığını gözetir',async()=>{
  let now=1800000000000,attempts=0,locked=true,active=false,canPrepare=true,status='noWindow'
  const live=createLive({clock:()=>now,readMusic:async()=>({}),readCode:async()=>({}),
    runner:async(name,args)=>{
      if(name==='Away')return {locked}
      if(name==='Teams')return {trusted:true,active,scan:active?'active':'absent'}
      if(name!=='Outlook')return {}
      if(args[0]==='--prepare')attempts++
      return {status,canPrepare,meetings:[]}
    }})
  async function poll(){now+=7000;await live.panelState();await live.settled()}
  await poll();await poll()
  locked=false
  for(status of ['closed','otherWeek','noWindow']){
    canPrepare=false
    await poll();await poll()
  }
  canPrepare=true;active=true
  await poll();await poll()
  assert.equal(attempts,0)
  active=false
  await poll();await poll();await poll()
  assert.equal(attempts,1)
  now+=300000
  await poll()
  assert.equal(attempts,2)
})

test('Teams eksik tarama ve art arda iki boş okumada açık kalır, gerçek bitişte kapanır',async()=>{
  let now=100000,scan='active',actions=0
  const live=createLive({clock:()=>now,readMusic:async()=>({}),readCode:async()=>({}),
    runner:async(name,args)=>{
      if(name==='Away')return {locked:false}
      if(name!=='Teams')return {}
      if(args.length){actions++;return {ok:true}}
      if(scan==='timeout')throw Error('timeout')
      return {trusted:true,active:scan==='active',scan,controls:['mic','leave'],muted:true}
    }})
  async function poll(next,delta=2400){
    now+=delta;scan=next
    await live.panelState();await live.settled()
    return live.state().teams
  }
  const {session}=await poll('active')
  for(const status of ['absent','absent','unknown','timeout','unknown']){
    const gap=await poll(status)
    assert.equal(gap.session,session)
    assert.equal(gap.active,true)
    assert.deepEqual(gap.controls,[])
    await assert.rejects(live.control({session,command:'mic'}))
  }
  assert.equal(actions,0)
  const restored=await poll('active')
  assert.equal(restored.session,session)
  assert.ok(restored.controls.includes('mic'))
  assert.equal((await poll('absent',6000)).session,session)
  assert.equal((await poll('absent')).session,session)
  assert.equal((await poll('absent')).active,false)
  const fresh=await poll('active')
  assert.notEqual(fresh.session,session)
  assert.notEqual((await poll('active',21000)).session,fresh.session)
  await assert.rejects(live.control({session:fresh.session,command:'mic'}))
  assert.equal((await poll('closed')).active,false)
  assert.equal((await poll('unknown')).active,false)
})

test('Gün şeridi arka planda da sayar, iki istemci süreyi çoğaltmaz, boşta kalma süresi panelde yoktur',async t=>{
  const {createActivity}=await import('../activity.mjs')
  const {mkdtempSync,rmSync}=await import('node:fs')
  const {tmpdir}=await import('node:os')
  const {join}=await import('node:path')
  const dir=mkdtempSync(join(tmpdir(),'masa-day-'))
  let now=+new Date(2026,11,22,12),locked=false,active=false,status='idle'
  const live=createLive({clock:()=>now,readCode:async()=>({}),readMusic:async()=>({}),readMeeting:()=>null,
    runner:async name=>{
      if(name==='Away')return {locked,idleSeconds:5}
      if(name==='Wispr')return {status}
      if(name==='Teams')return {active,trusted:true}
      if(name==='Outlook')return {status:'ok',agenda:[{start:now+1000,end:now+5000,title:'Ekip',url:'private'}]}
      return {}
    }})
  const stop=live.startActivity(createActivity(dir),()=>null)
  t.after(()=>{stop();rmSync(dir,{recursive:true,force:true})})
  await live.panelState(true)
  now+=10000
  const [one,two]=await Promise.all([live.panelState(),live.panelState()])
  assert.equal(one.day.focus,10000)
  assert.deepEqual(two.day,one.day)
  assert.ok(!('idleSeconds' in one))
  await live.settled()
  assert.deepEqual(live.state().calendar.agenda,[{start:now+1000,end:now+5000,title:'Ekip'}])
  now+=2000;active=true;status='notetaker'
  await live.panelState(true)
  now+=10000
  assert.equal((await live.panelState(true)).day.meeting,10000)
  locked=true;now+=2000
  assert.deepEqual(await live.panelState(),{locked:true})
})
