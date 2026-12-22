import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { request } from 'node:http'
import { createLive } from '../live.mjs'
import { createMasa } from '../server.mjs'

const app = { type:'app', id:'com.microsoft.teams2' }
const example = {
  slots: [
    { label:'Teams', icon:'teams', color:'#5048ff', actions:[{ type:'pause' }, app] },
    { label:'Mola', icon:'timer', color:'#30eeee', actions:[{ type:'timer', seconds:60 }] },
    ...Array(7).fill(null)
  ],
  wallpaper:'dusk', dim:50, clock:true, labels:true
}

// Entire fixture runs on loopback. Distinguish the test panel and editor by Host.
async function fixture(t, {saved,...options} = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'masa-test-'))
  if (saved) writeFileSync(join(directory,'panel.json'),JSON.stringify(saved))
  const calls = []
  let timestamp = 1900000000000
  const server = createMasa({
    directory, initialConfig:example, apps:[{ id:app.id, name:'Teams' }], now:()=>timestamp,
    runMac:async action => {
      calls.push(action)
      if (action.type === 'pause') throw new Error('Otomasyon izni eksik.')
      return 'Teams açıldı.'
    },
    lan:{ address:'127.0.0.1', netmask:'255.0.0.0' },
    ...options
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    rmSync(directory, { recursive:true, force:true })
  })
  const port = server.address().port
  let cookie
  const call = host => (path, body, headers={}) => new Promise((resolve, reject) => {
    const remote = host === '127.0.0.1'
    const req = request({ host:'127.0.0.1', port, path, method:body ? 'POST':'GET', headers:{
      host:host + ':' + port,
      ...(body && { 'content-type':'application/json', origin:'http://' + host + ':' + port }),
      ...(remote && cookie && { cookie }), ...headers, ...(headers.origin === null && { origin:'removed' })
    } }, res => {
      const fresh = res.headers['set-cookie']?.[0]
      if (fresh) cookie = fresh.split(';')[0]
      res.setEncoding('utf8')
      let text = ''
      res.on('data', chunk => text += chunk)
      res.on('end', () => resolve({ status:res.statusCode, data:JSON.parse(text), fresh }))
    })
    if (headers.origin === null) req.removeHeader('origin')
    req.on('error', reject)
    req.end(body && JSON.stringify(body))
  })
  return { directory, calls, tick:ms => timestamp += ms, panel:call('127.0.0.1'), editor:call('localhost') }
}

test('Editör sınırı, Host/Origin ve istek türü', async t => {
  const { editor, panel } = await fixture(t)
  assert.deepEqual((await editor('/api/editor')).data.config, example)
  for (const path of ['/api/editor','/api/status','/api/state']) assert.equal((await panel(path)).status, 401)
  for (const path of ['/','/editor.js','/icons/../editor.js','/wall/%2e%2e/secrets.jpg','/server.mjs'])
    assert.equal((await panel(path)).status, 404)
  assert.equal((await editor('/api/status', null, { host:'other.local' })).status, 403)
  assert.equal((await editor('/api/pin', {}, { origin:'https://other.local' })).status, 403)
  assert.equal((await editor('/api/pin', {}, { 'content-type':'text/plain' })).status, 415)
  assert.equal((await editor('/api/publish', { bad:'a'.repeat(1500000) })).status, 413)
})

test('Kod süreli ve tek kullanımlık, çevrimiçi bilgisi yalnız panelden, iptal anında', async t => {
  const { panel, editor, tick, directory } = await fixture(t)
  const expired = (await editor('/api/pin', {})).data
  tick(180001)
  assert.equal((await panel('/api/pair', expired)).status, 401)
  const limited = (await editor('/api/pin', {})).data
  for (let i=0; i<5; i++) assert.equal((await panel('/api/pair', { pin:'000000' })).status, i<4 ? 401 : 429)
  assert.equal((await panel('/api/pair', limited)).status, 401)
  const { pin } = (await editor('/api/pin', {})).data
  assert.match(pin, /^\d{6}$/)
  const { fresh, status } = await panel('/api/pair', { pin })
  assert.equal(status, 200)
  assert.match(fresh, /HttpOnly; SameSite=Strict/)
  assert.equal(readFileSync(join(directory, 'panel.json'), 'utf8').includes(fresh.slice(5,69)), false)
  assert.equal((await panel('/api/pair', { pin })).status, 401)
  assert.equal((await panel('/api/editor')).status, 404)
  assert.equal((await panel('/api/publish', { config:example })).status, 404)
  assert.equal((await editor('/api/status')).data.online, true)
  tick(16000)
  await editor('/api/state')
  assert.equal((await editor('/api/status')).data.online, false)
  assert.equal((await panel('/api/state')).status, 200)
  assert.equal((await editor('/api/status')).data.online, true)
  await editor('/api/revoke', {})
  assert.equal((await panel('/api/state')).status, 401)
  assert.equal((await editor('/api/status')).data.paired, false)
})

test('Yayın sürümü, yalnız kayıtlı adımlar, duraklatma hatasında Teams açma, hız sınırı', async t => {
  const { panel, editor, calls } = await fixture(t)
  await panel('/api/pair', (await editor('/api/pin', {})).data)
  const config = { ...example, wallpaper:'forest' }
  const update = await editor('/api/publish', { config })
  assert.equal(update.data.revision, 2)
  const state = (await panel('/api/state?rev=1')).data
  assert.equal(state.config.wallpaper, 'forest')
  assert.equal(state.config.slots[0].actions, undefined)
  assert.equal((await panel('/api/state?rev=2')).data.config, undefined)
  assert.equal((await panel('/api/run', { slot:0, revision:1 })).status, 409)
  assert.equal((await panel('/api/run', { slot:2, revision:2 })).status, 400)
  assert.deepEqual(calls, [])
  const run = await panel('/api/run', { slot:0, revision:2, actions:[{ type:'url', url:'https://example.org' }] })
  assert.deepEqual(calls, example.slots[0].actions)
  assert.deepEqual(run.data, { messages:['Teams açıldı.'], errors:['Otomasyon izni eksik.'] })
  for (let i=0; i<11; i++) await panel('/api/run', { slot:0, revision:2 })
  assert.equal((await panel('/api/run', { slot:0, revision:2 })).status, 429)
})

test('Oynatma kontrolü yayınlanır, eski düzen üzerine yazılamaz', async t => {
  const { editor, calls } = await fixture(t)
  const config = structuredClone(example)
  config.slots[0].actions = [{ type:'toggle' }]
  assert.equal((await editor('/api/publish', { revision:1, config })).status, 200)
  assert.equal((await editor('/api/publish', { revision:1, config:example })).status, 409)
  await editor('/api/run', { revision:2, slot:0 })
  assert.deepEqual(calls, [{ type:'toggle' }])
})

test('Ortak geri sayım duraklatma, devam, bitiş, yeniden başlatma ve sıfırlama', async t => {
  const { editor, panel, tick, calls } = await fixture(t, { dryRun:true })
  await panel('/api/pair', (await editor('/api/pin', {})).data)
  await editor('/api/run', { slot:0, revision:1 })
  assert.deepEqual(calls, [])
  await panel('/api/run', { slot:1, revision:1 })
  const state = (await editor('/api/state')).data
  assert.equal(state.timer.end - state.now, 60000)
  tick(15000)
  const pause = (await editor('/api/timer', { command:'pause' })).data.timer
  assert.deepEqual(pause, { total:60000, remaining:45000, end:0, kind:'focus' })
  tick(600000)
  assert.deepEqual((await panel('/api/state')).data.timer, pause)
  const resume = (await panel('/api/timer', { command:'resume' })).data.timer
  assert.equal(resume.end, state.now + 660000)
  tick(46000)
  assert.equal((await editor('/api/timer', { command:'pause' })).status, 409)
  const restart = (await panel('/api/timer', { command:'restart' })).data.timer
  assert.equal(restart.end, state.now + 721000)
  await editor('/api/timer', { command:'reset' })
  assert.equal((await panel('/api/state')).data.timer, null)
})

test('Tanımsız eylem, yüklenmemiş uygulama, geçersiz URL ve süre reddediliyor', async t => {
  const { editor } = await fixture(t)
  for (const action of [{ type:'shell' }, { type:'app', id:'fake' }, { type:'timer', seconds:86401 },
    { type:'url', url:'file:///test' }, { type:'url', url:'https://a:b@example.org/' }]) {
    const config = structuredClone(example)
    config.slots[0].actions = [action]
    assert.equal((await editor('/api/publish', { config })).status, 400)
  }
  assert.deepEqual((await editor('/api/editor')).data.config, example)
})

test('Panel WebView kaynak başlığını atladığında veya null yolladığında sayfa anahtarı doğrulanır', async t => {
  const { editor, panel, calls } = await fixture(t)
  const { pin } = (await editor('/api/pin', {})).data
  const { key } = (await panel('/api/panel-key')).data
  assert.equal((await panel('/api/pair',{pin},{origin:null})).status,403)
  assert.equal((await panel('/api/pair',{pin},{origin:'null','x-masa-panel':'wrong'})).status,403)
  assert.equal(typeof key,'string')
  const proof = { 'x-masa-panel':key }
  assert.equal((await panel('/api/pair',{pin},{...proof,origin:'https://another.invalid'})).status,403)
  assert.equal((await editor('/api/pin',{},{...proof,origin:null})).status,403)
  assert.equal((await panel('/api/run',{slot:0,revision:1},{...proof,origin:null})).status,401)
  assert.equal((await panel('/api/pair',{pin},{...proof,origin:'null'})).status,200)
  assert.equal((await panel('/api/run',{slot:0,revision:1},{...proof,origin:null})).status,200)
  assert.deepEqual(calls, example.slots[0].actions)
  assert.equal((await panel('/api/run',{slot:0,revision:1},{origin:'null'})).status,403)
  assert.equal((await panel('/api/run',{slot:0,revision:1},{...proof,origin:'null','sec-fetch-site':'cross-site'})).status,403)
  assert.equal((await panel('/api/run',{slot:1,revision:1},{...proof,origin:null})).status,200)
  assert.equal((await panel('/api/timer',{command:'pause'},{...proof,origin:'null'})).status,200)
})

test('Wi-Fi sonradan gelince LAN adresi ve panel yetkisi yeniden değerlendirilir', async t=>{
  let network
  const {panel,editor}=await fixture(t,{lan:()=>network})
  assert.equal((await editor('/api/status')).data.panelUrl,'')
  network={address:'127.0.0.1',netmask:'255.0.0.0'}
  assert.match((await editor('/api/status')).data.panelUrl,/^http:\/\/127\.0\.0\.1:\d+\/panel$/)
  assert.equal((await panel('/api/state')).status,401)
  network=undefined
  assert.equal((await editor('/api/status')).data.panelUrl,'')
})

test('Toplantı verileri ve denetim eşleme gerektirir, izin istemi yalnızca Mac’te',async t=>{
 let change=0
 const live={state:()=>({teams:{trusted:true,badge:7},codex:{state:'busy'},calendar:{status:'ok'},spotify:{status:'idle'}}),
 control:async()=>{change++;return {ok:true}},authorize:async()=>{change++}}
 const {panel,editor}=await fixture(t,{live})
 assert.equal((await panel('/api/meeting',{command:'mic'})).status,401)
 assert.equal((await panel('/api/state')).status,401)
 assert.equal(change,0)
 await panel('/api/pair',(await editor('/api/pin',{})).data)
 assert.equal((await panel('/api/authorize',{kind:'teams'})).status,404)
 assert.equal((await panel('/api/state?rev=1')).data.live.teams.badge,7)
 assert.equal((await panel('/api/meeting',{command:'mic'})).status,200)
 assert.equal(change,1)
 await editor('/api/revoke',{})
 assert.equal((await panel('/api/meeting',{command:'mic'})).status,401)
})

test('Kitle yalnızca eşleşmiş panelin kayıtlı sabit eylemini çalıştırır',async t=>{
  const {panel,editor,calls}=await fixture(t)
  const {defaults}=await import('../defaults.mjs')
  const config=structuredClone(example)
  config.slots[2]=defaults([]).slots[2]
  assert.equal(config.slots[2].icon,'away')
  assert.equal(config.slots[2].label,'Kitle')
  config.slots[2].actions[0].args=['ignored']
  assert.equal((await editor('/api/publish',{config,revision:1})).status,200)
  const press={slot:2,revision:2,actions:[{type:'toggle'}]}
  assert.equal((await panel('/api/run',press)).status,401)
  await panel('/api/pair',(await editor('/api/pin',{})).data)
  assert.equal((await panel('/api/run',{...press,revision:1})).status,409)
  assert.equal((await panel('/api/run',press)).status,200)
  assert.deepEqual(calls,[{type:'away'}])
})

const at = 1900000000000
const minute = 60000
const meetingId = 'b'.repeat(32)
async function desk(t,options={}) {
  const config=structuredClone(example)
  const tile=(icon,action)=>({label:icon,icon,color:'#ffffff',actions:[action]})
  config.slots[1]=tile('timer',{type:'timer',seconds:1500})
  config.slots[2]=tile('cup',{type:'timer',seconds:300})
  config.slots[3]=tile('wispr',{type:'wispr'})
  config.slots[4]=tile('timer',{type:'timer',seconds:1500})
  config.slots[4].actions.push(app)
  const info={locked:false,teams:{},codex:{},spotify:{},calendar:{status:'ok',start:null,meetings:[]},wispr:{status:'idle'}}
  const actions=[]
  const {panel,editor,tick}=await fixture(t,{
    initialConfig:config,
    live:{state:()=>info,join:async id=>{actions.push({type:'join',id});return 'outlook'}},
    runMac:async action=>{
      actions.push(action)
      return action.type==='wispr'?{message:'started',canRestore:true}:action.type==='restoreAudio'?'restored':'ok'
    },...options
  })
  for(const path of ['join','recorder','return']) assert.equal((await panel('/api/'+path,{})).status,401)
  await panel('/api/pair',(await editor('/api/pin',{})).data)
  const state=async()=>(await panel('/api/state')).data
  const run=(slot,minutes)=>panel('/api/run',{revision:1,slot,minutes})
  return {panel,editor,tick,run,state,info,actions}
}

test('Standart odak toplantıdan 5 dakika önce biter, açık seçim ve molalar tam sürer',async t=>{
  const {run,state,info,actions}=await desk(t)
  for(const [until,duration] of [[15,10],[5,25],[4,25],[31,25],[30,25],[null,25]]){
    info.calendar.start=until?at+until*minute:null
    assert.equal((await run(1)).status,200)
    assert.deepEqual((await state()).timer,{total:duration*minute,end:at+duration*minute,remaining:0,kind:'focus'})
  }
  info.calendar.start=at+8*minute
  for(const [slot,minutes] of [[1,5],[2,25],[1,'25'],[0,25],[4,25],[1,null]]) {
    assert.equal((await run(slot,minutes)).status,400)
  }
  for(const m of [15,25,45,60]){
    assert.equal((await run(1,m)).status,200)
    assert.equal((await state()).timer.total,m*minute)
  }
  assert.deepEqual(actions,[])
})

test('Mola 5, 10, 15 dk olabilir ve tüm sayaç komutlarında tür korunur',async t=>{
  const {run,state,info,panel}=await desk(t)
  info.calendar.start=at+7*minute
  for(const m of [undefined,5,10,15]){
    assert.equal((await run(2,m)).status,200)
    assert.equal((await state()).timer.total,(m??5)*minute)
    assert.equal((await state()).timer.kind,'break')
  }
  for(const command of ['pause','resume','restart']){
    const response=await panel('/api/timer',{command})
    assert.equal(response.data.timer.kind,'break')
  }
})

test('Önceki sürümde kaydedilmiş 5 dk mola, diğer süreler odak olarak açılır',async t=>{
  for(const total of [300000,1500000]){
    const timer={end:at+total,total,remaining:0}
    const {editor}=await fixture(t,{saved:{revision:9,config:example,timer}})
    const data=(await editor('/api/state')).data
    assert.deepEqual(data.timer,{...timer,kind:total===300000?'break':'focus'})
    assert.equal(data.revision,9)
  }
})

test('Wispr öncesi sayaç durur, kayıt ve dikte süresince geri dönülemez, sonra tek kez sürdürülür',async t=>{
  const {run,state,info,panel,tick,actions}=await desk(t)
  await run(1)
  tick(4*minute)
  await run(3)
  const paused=(await state()).timer
  assert.deepEqual(paused,{kind:'focus',total:25*minute,remaining:21*minute,end:0,pausedBy:'wispr'})
  for(const status of ['notetaker','paused','dictation','unavailable']){
    info.wispr.status=status
    assert.equal((await state()).canReturn,true)
    assert.equal((await panel('/api/return',{})).status,409)
    assert.deepEqual((await state()).timer,paused)
  }
  tick(7*minute)
  info.wispr.status='idle'
  assert.match((await panel('/api/return',{})).data.message,/Odak.*Müzik/)
  const returned=await state()
  assert.equal(returned.timer.end,at+32*minute)
  assert.equal(returned.timer.pausedBy,undefined)
  assert.equal(returned.canReturn,false)
  assert.equal((await panel('/api/return',{})).status,409)
  assert.deepEqual(actions,[{type:'wispr'},{type:'restoreAudio'}])
})

test('Wispr elle durdurulmuş sayacı veya molayı değiştirmez',async t=>{
  const {run,state,panel}=await desk(t)
  await run(1)
  await panel('/api/timer',{command:'pause'})
  const manual=(await state()).timer
  await run(3)
  await panel('/api/return',{})
  assert.deepEqual((await state()).timer,manual)
  await run(2,15)
  const lunch=(await state()).timer
  await run(3)
  assert.deepEqual((await state()).timer,lunch)
  await panel('/api/return',{})
  assert.deepEqual((await state()).timer,lunch)
})

test('Wispr açılmazsa özgün sayaç geri gelir ve geçersiz medya başlatılmaz',async t=>{
  const {run,state,panel}=await desk(t,{runMac:async()=>{throw Error('Wispr açılamadı.')}})
  await run(1)
  const before=(await state()).timer
  assert.deepEqual((await run(3)).data.errors,['Wispr açılamadı.'])
  assert.deepEqual((await state()).timer,before)
  assert.equal((await state()).canReturn,false)
  assert.equal((await panel('/api/return',{})).status,409)
})

test('Notu bitir sabit Start menüsünde yalnız doğrulanan Wispr düğmesini kullanır',async t=>{
  let visible=true
  const live=createLive({clock:()=>at,readMusic:async()=>({}),readCode:async()=>({}),
    readMeeting:()=>({started:at-30000,capturing:true}),
    runner:async(name,args)=>{
      if(name==='Away')return {locked:false}
      if(name!=='Wispr')return {}
      if(visible&&args[0]==='--controls')return {status:'notetaker',menu:'bar',mic:true}
      return {status:'dictation',menu:'ready',mic:true}
    }})
  const {state,panel,actions}=await desk(t,{live})
  const stop=()=>panel('/api/recorder',{command:'stop'})
  const display=(await state()).live.wispr
  assert.equal(display.status,'notetaker')
  assert.equal(display.canPause,false)
  const result=await stop()
  assert.equal(result.status,200,JSON.stringify(result.data))
  assert.equal((await panel('/api/recorder',{command:'pause'})).status,409)
  visible=false
  assert.equal((await stop()).status,409)
  assert.deepEqual(actions,[{type:'recorder',command:'stop'}])
})

test('Sadece Notetaker durumuna uygun komut geçer, dikteye komut iletilmez',async t=>{
  const {info,panel,actions}=await desk(t)
  const control=command=>panel('/api/recorder',{command})
  assert.equal((await control('arbitrary')).status,400)
  for(const status of ['idle','dictation','unavailable']){
    info.wispr.status=status
    for(const command of ['pause','resume','stop'])assert.equal((await control(command)).status,409)
  }
  info.wispr.status='notetaker'
  assert.equal((await control('resume')).status,409)
  assert.equal((await control('pause')).status,200)
  info.wispr.status='paused'
  assert.equal((await control('pause')).status,409)
  assert.equal((await control('resume')).status,200)
  assert.equal((await control('stop')).status,200)
  assert.deepEqual(actions,['pause','resume','stop'].map(command=>({type:'recorder',command})))
})

test('Toplantı yalnız 5 dk önce ve sonrasında doğrulanır, ses öncelikle durur',async t=>{
  const {info,actions,panel,tick}=await desk(t)
  const join=id=>panel('/api/join',{id,url:'https://example.org'})
  info.calendar.meetings=[{id:meetingId,title:'Toplantı',start:at+300001,canJoin:false}]
  assert.equal((await join('bad')).status,400)
  assert.equal((await join('a'.repeat(32))).status,409)
  assert.equal((await join(meetingId)).status,409)
  assert.deepEqual(actions,[])
  tick(1)
  assert.match((await join(meetingId)).data.message,/Outlook/)
  tick(600001)
  assert.equal((await join(meetingId)).status,409)
  assert.deepEqual(actions,[{type:'quiet',remember:false},{type:'join',id:meetingId}])
})

test('Kilitli veya belirsiz oturumda panel komut gönderemez',async t=>{
  const {info,run,panel,actions}=await desk(t)
  for(const locked of [true,null]){
    info.locked=locked
    assert.equal((await run(3)).status,423)
    for(const route of ['join','return','recorder','timer','meeting'])assert.equal((await panel('/api/'+route,{})).status,423)
  }
  assert.deepEqual(actions,[])
})

test('Deneme modunda kayıt, toplantı ve ses eylemleri yürütülmez',async t=>{
  const {run,panel,actions}=await desk(t,{dryRun:true})
  assert.equal((await run(3)).status,200)
  for(const route of ['join','return','recorder','meeting'])assert.equal((await panel('/api/'+route,{})).status,404)
  assert.deepEqual(actions,[])
})

test('Outlook doğrudan açamadığında Teams açılır, medya iadesi uydurulmaz',async t=>{
  const calls=[]
  const info={locked:false,teams:{},codex:{},spotify:{},calendar:{status:'ok',meetings:[
    {id:meetingId,start:at,title:'Toplantı',canJoin:false}]}}
  const {panel,state}=await desk(t,{live:{state:()=>info,join:async()=> 'none'},
    runMac:async action=>{calls.push(action);return 'unknown'}})
  const result=await panel('/api/join',{id:meetingId})
  assert.match(result.data.message,/Teams açıldı/)
  assert.deepEqual(calls,[{type:'quiet',remember:false},app])
  assert.equal((await state()).canReturn,false)
})

test('Ses doğrulanamazsa odak sürer, müziğin başladığı iddia edilmez',async t=>{
  for(const audio of ['unavailable','unknown']){
    const {run,state,panel}=await desk(t,{runMac:async action=>action.type==='restoreAudio'?audio:{message:'started',canRestore:true}})
    await run(1)
    await run(3)
    const result=await panel('/api/return',{})
    assert.match(result.data.message,/Odak sayacı/)
    assert.doesNotMatch(result.data.message,/Müzik devam/)
    assert.equal((await state()).canReturn,false)
  }
})

test('Odak listesi yalnız Mac’ten ayarlanır ve panelden seçilemez',async t=>{
 const {state,panel,editor,actions,run}=await desk(t)
 const id='x'.repeat(22)
 assert.equal((await panel('/api/focus-music',{playlist:'spotify:playlist:'+id})).status,404)
 assert.equal((await panel('/api/focus-music')).status,404)
 assert.ok(!JSON.stringify(await state()).includes(id))
 const path='/api/focus-music'
 assert.equal((await editor(path,{playlist:'https://example.org/playlist/'+id})).status,400)
 const url='https://open.spotify.com/playlist/'+id
 assert.deepEqual((await editor(path,{playlist:url+'?si=ignored'})).data,{playlist:url})
 await run(2)
 await panel('/api/run',{slot:1,revision:1,playlist:'malicious'})
 assert.deepEqual(actions,[{type:'focusMusic',playlist:id}])
 assert.ok(!JSON.stringify(await state()).includes(id))
 await editor(path,{playlist:''})
 await run(1)
 assert.equal(actions.length,1)
})

test('Dikte ve mevcut Notetaker sırasında panel ikinci kaydı tetiklemez',async t=>{
 const {run,info,actions,state}=await desk(t)
 await run(1)
 info.wispr.status='dictation'
 assert.equal((await run(3)).status,409)
 for (const status of ['notetaker','paused']){
  info.wispr.status=status
  assert.equal((await run(3)).status,200)
 }
 assert.deepEqual(actions,[])
 assert.ok((await state()).timer.end)
})

test('Katıl, başladıktan beş dakika sonra da geçerli ve tam bitişte kapanır',async t=>{
  const {info,panel,tick,actions}=await desk(t)
  info.calendar.meetings=[{id:meetingId,title:'Ekip',start:at-900000,end:at+300000,canJoin:true}]
  const join=()=>panel('/api/join',{id:meetingId})
  assert.equal((await join()).status,200)
  tick(300000)
  assert.equal((await join()).status,409)
  assert.equal(actions.filter(x=>x.type==='join').length,1)
})

test('Haftalık özet sadece istenince, yetkili ve kilidi açık oturumda döner',async t=>{
  let now=+new Date(2026,11,22,12),locked=false
  const live=createLive({clock:()=>now,readMusic:async()=>({}),readCode:async()=>({}),runner:async name=>
    name==='Away'?{locked,idleSeconds:0}:{}})
  const {panel,editor}=await fixture(t,{live,now:()=>now})
  const url='/api/state?week=0'
  assert.equal((await panel(url)).status,401)
  await panel('/api/pair',(await editor('/api/pin',{})).data)
  assert.equal((await panel('/api/state')).data.week,undefined)
  now+=10000
  const {data}=await panel(url)
  assert.equal(data.week.start,'2026-12-21')
  assert.equal(data.week.today,'2026-12-22')
  assert.deepEqual(data.week.days,[{day:'2026-12-22',focus:10000,meeting:0,rest:0}])
  assert.deepEqual((await panel('/api/state?week=1')).data.week.days,[])
  for(const bad of ['-1','52','1.2','null',''])assert.equal((await panel('/api/state?week='+bad)).status,400)
  for(locked of [true,null]){
    now+=10000
    assert.equal((await panel(url)).data.week,undefined)
  }
})
