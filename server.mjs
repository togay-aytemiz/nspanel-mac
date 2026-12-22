import { createActivity, localDate } from './activity.mjs'
import { createLive, joinable } from './live.mjs'
import { createServer } from 'node:http'
import { homedir, networkInterfaces } from 'node:os'
import { join, extname } from 'node:path'
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createHash, randomBytes, randomInt } from 'node:crypto'

const fail = (status, message) => { throw Object.assign(new Error(message), { status }) }
const digest = value => createHash('sha256').update(value).digest('hex')

function homeInterface() {
  const all = networkInterfaces()
  return [...(all.en0 || []), ...(all.en1 || [])].find(ip =>
    ip.family === 'IPv4' && !ip.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip.address))
}

function sameSubnet(lan, remote) {
  const mask = lan.netmask.split('.'), local = lan.address.split('.')
  return remote.split('.').every((part, i) => (part & mask[i]) === (local[i] & mask[i]))
}

// Restrict both TCP peers and HTTP Host to prevent forwarded or DNS-rebound admin calls.
function access(req, lan) {
  const { localAddress, localPort, remoteAddress } = req.socket
  const host = req.headers.host
  if (lan && localAddress === lan.address && host === lan.address + ':' + localPort &&
      sameSubnet(lan, remoteAddress)) return 'panel'
  if (localAddress === '127.0.0.1' && remoteAddress === '127.0.0.1' &&
      ['localhost:' + localPort, '127.0.0.1:' + localPort].includes(host)) return 'editor'
  fail(403, 'Bu adresten bağlantıya izin verilmiyor.')
}

function validAction(action, apps) {
  if (['pause','toggle','wispr','away'].includes(action?.type)) return { type:action.type }
  if (action?.type === 'timer' && Number.isInteger(action.seconds) && action.seconds >= 1 && action.seconds <= 86400)
    return { type: 'timer', seconds: action.seconds }
  if (action?.type === 'app') {
    if (!apps.some(app => app.id === action.id)) fail(400, 'Listeden yüklü bir uygulama seç.')
    return { type: 'app', id: action.id }
  }
  if (action?.type === 'url') {
    const url = action.url
    if (typeof url === 'string' && url.length <= 2048 && /^https?:\/\//i.test(url) &&
        !/[\x00-\x20\x7f]/.test(url) && URL.canParse(url)) {
      const parsed = new URL(url)
      if (parsed.hostname && !parsed.username && !parsed.password) return { type: 'url', url }
    }
    fail(400, 'Geçerli bir http veya https adresi gir.')
  }
  fail(400, 'Kısayolun adımlarını kontrol et.')
}

function validate(config, apps) {
  const { slots, wallpaper, dim, labels, clock } = config || {}
  if (!Array.isArray(slots) || slots.length !== 9 || typeof labels !== 'boolean' || typeof clock !== 'boolean' ||
      !Number.isFinite(dim) || dim < 0 || dim > 90) fail(400, 'Panel ayarlarını kontrol et.')
  if (!['dusk','sea','plain','forest'].includes(wallpaper)) {
    if (typeof wallpaper !== 'string' || wallpaper.length > 1228823 ||
        !/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+=*$/.test(wallpaper) ||
        Buffer.byteLength(wallpaper.slice(23), 'base64') > 900 * 1024)
      fail(400, 'Arka plan için en fazla 900 KB boyutunda bir JPEG seç.')
  }
  return { wallpaper, dim, labels, clock, slots: slots.map(slot => {
    if (slot === null) return null
    const { label, icon, color, actions } = slot
    if (typeof label !== 'string' || !label.trim() || label.length > 24 ||
        typeof icon !== 'string' || !/^[a-z0-9_-]{1,50}$/.test(icon) ||
        typeof color !== 'string' || !/^#[a-f0-9]{6}$/i.test(color) ||
        !Array.isArray(actions) || !actions.length || actions.length > 8)
      fail(400, 'Kısayolun adını, simgesini ve adımlarını kontrol et.')
    return { label: label.trim(), icon, color, actions: actions.map(a => validAction(a, apps)) }
  }) }
}

function adjustTimer(timer, command, now) {
  if (command === 'reset') return null
  if (!timer) fail(409, 'Henüz bir geri sayım yok.')
  const { total, end, remaining, kind } = timer
  if (command === 'restart') return { end: now + total, remaining: 0, total, kind }
  if (command === 'pause' && end > now) return { end: 0, remaining: end - now, total, kind }
  if (command === 'resume' && !end && remaining > 0) return { end: now + remaining, remaining: 0, total, kind }
  fail(409, 'Geri sayım durumu değişti.')
}

async function readBody(req, panelKey) {
  const { origin, host } = req.headers
  // Some WebViews omit Origin or report null. Require a same-origin read
  // and a non-simple header on the LAN in addition to the PIN/session.
  const webview = panelKey && (!origin || origin === 'null') &&
    req.headers['x-masa-panel'] === panelKey &&
    (!req.headers['sec-fetch-site'] || req.headers['sec-fetch-site'] === 'same-origin')
  if (origin !== 'http://' + host && !webview)
    fail(403, 'İstek kaynağı geçersiz. Panel sayfasını kapatıp yeniden aç.')
  if (!/^application\/json(\s*;|$)/i.test(req.headers['content-type'] || '')) fail(415, 'JSON bekleniyor.')
  const chunks = []
  let bytes = 0
  for await (const chunk of req) {
    bytes += chunk.length
    if (bytes > 1400000) fail(413, 'İstek çok büyük.')
    chunks.push(chunk)
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (value && typeof value === 'object' && !Array.isArray(value)) return value
  } catch {}
  fail(400, 'JSON okunamadı.')
}

const fileTypes = { '.html':'text/html', '.js':'text/javascript', '.css':'text/css', '.jpg':'image/jpeg', '.png':'image/png' }
async function asset(path, editor, res) {
  if (path === '/') path = '/index.html'
  if (path === '/panel' || path === '/panel/') path = '/panel.html'
  if (!(editor && ['/index.html','/editor.js','/editor.css'].includes(path)) &&
      !['/panel.html','/panel.js','/panel.css','/shared.js'].includes(path) &&
      !/^\/(icons\/[\w-]+\.png|wall\/[\w-]+\.jpg)$/.test(path))
    fail(404, 'Sayfa bulunamadı.')
  try {
    const bytes = await readFile(new URL('./web' + path, import.meta.url))
    res.setHeader('Content-Type', fileTypes[extname(path)])
    res.end(bytes)
  } catch (err) {
    if (err.code === 'ENOENT') fail(404, 'Dosya bulunamadı.')
    throw err
  }
}

export function createMasa({ directory, apps, live, initialConfig, runMac, dryRun = false, lan = homeInterface, now = Date.now }) {
  mkdirSync(directory, { recursive:true, mode:0o700 })
  const file = join(directory, 'panel.json')
  let state
  function save(changes) {
    const next = { ...state, ...changes }
    writeFileSync(file + '.tmp', JSON.stringify(next), { mode:0o600 })
    renameSync(file + '.tmp', file)
    state = next
  }
  if (existsSync(file)) state = JSON.parse(readFileSync(file, 'utf8'))
  else save({ config:validate(initialConfig, apps), revision:1, timer:null, session:null })
  if (state.timer && !state.timer.kind) {
    state.timer.kind = state.timer.total === 300000 ? 'break' : 'focus'
  }

  // Migrate only the original Calendar shortcut. Keep user-defined actions and pairing.
  if(apps.some(a=>a.id==='com.microsoft.Outlook') && state.config.slots.some(slot=>
    slot?.icon==='calendar' && slot.actions.length===1 && slot.actions[0].id==='com.apple.iCal')){
    const slots=state.config.slots.map(slot=>slot?.icon==='calendar'&&slot.actions.length===1&&slot.actions[0].id==='com.apple.iCal'?
      {label:'Outlook',icon:'outlook',color:'#448dff',actions:[{type:'app',id:'com.microsoft.Outlook'}]}:slot)
    save({config:{...state.config,slots},revision:state.revision+1})
  }

  const activity=!dryRun&&live?.startActivity ? createActivity(directory) : null
  const panelKey = randomBytes(32).toString('hex')
  let pin = null, expires = 0, attempts = 0, lastSeen = 0, busy = false, runs = []
  function clearPin() { pin = null; expires = 0; attempts = 0 }
  function pair(input, res) {
    if (!pin || expires <= now()) fail(401, 'Mac’ten yeni bir eşleştirme kodu al.')
    if (input !== pin) {
      if (++attempts >= 5) {
        clearPin()
        fail(429, 'Deneme hakkın bitti. Mac’ten yeni bir kod al.')
      }
      fail(401, 'Kod eşleşmedi. Tekrar dene.')
    }
    const key = randomBytes(32).toString('hex')
    save({ session:digest(key) })
    clearPin()
    lastSeen = now()
    res.setHeader('Set-Cookie', 'masa=' + key + '; HttpOnly; SameSite=Strict; Path=/api/; Max-Age=31536000')
    return { ok:true }
  }
  let audioPending = false
  const canReturn = () => audioPending || state.timer?.pausedBy === 'wispr'
  async function protectedAction(kind, execute) {
    runs = runs.filter(time => now() - time < 10000)
    if (busy || runs.length >= 12) fail(429, 'Biraz bekleyip tekrar dene.')
    busy = true
    try {
      let info
      if (live && !dryRun) {
        info = live.forAction ? await live.forAction(kind) :
          live.panelState ? await live.panelState() : live.state()
        if (!info || info.locked === true || info.locked === null) fail(423, 'Önce Mac’in kilidini aç.')
      }
      const value = await execute(info)
      runs.push(now())
      return value
    } finally { busy = false }
  }
  async function startWispr() {
    const at = now(), previous = state.timer
    let paused
    if (previous?.kind === 'focus' && previous.end > at) {
      paused = { ...adjustTimer(previous,'pause',at), pausedBy:'wispr' }
      save({timer:paused})
    }
    try {
      const result = await runMac({type:'wispr'})
      audioPending = result.canRestore === true
      return result.message
    } catch (err) {
      if (err.canReturn === true) audioPending = true
      if (paused && state.timer === paused) save({ timer:previous })
      throw err
    }
  }
  async function run({ slot, revision, minutes }, info) {
    if (revision !== state.revision) fail(409, 'Panel değişti. Güncel kısayola tekrar dokun.')
    const shortcut = Number.isInteger(slot) && state.config.slots[slot]
    if (!shortcut) fail(400, 'Bu konumda kısayol yok.')
    const standard = shortcut.actions.length === 1 && shortcut.actions[0].type === 'timer' &&
      ['timer','cup'].includes(shortcut.icon)
    const isBreak = shortcut.icon === 'cup'
    if (minutes !== undefined && (!standard || !(isBreak ? [5,10,15] : [15,25,45,60]).includes(minutes)))
      fail(400, 'Bu kısayol için geçerli bir süre seç.')
    const messages = [], errors = []
    for (const action of shortcut.actions) {
      try {
        if (action.type === 'timer') {
          const kind = (standard ? isBreak : action.seconds === 300) ? 'break' : 'focus'
          const at = now(), until = info?.calendar?.start - at
          let total = minutes === undefined ? action.seconds * 1000 : minutes * 60000
          if (standard && kind === 'focus' && minutes === undefined && until > 300000 && until <= 1800000)
            total = Math.min(total, until - 300000)
          save({ timer:{ end:at + total, remaining:0, total, kind } })
          messages.push('Geri sayım başladı.')
          if (standard && kind === 'focus' && state.playlist && !dryRun && !info?.teams?.active &&
              !['dictation','notetaker','paused'].includes(info?.wispr?.status)) {
            try { await runMac({type:'focusMusic',playlist:state.playlist}) }
            catch { errors.push('Odak başladı. Spotify listesi başlatılamadı.') }
          }
        } else if (dryRun) messages.push('Deneme modu · ' + action.type)
        else if (action.type === 'wispr') messages.push(await startWispr())
        else messages.push(await runMac(action))
      } catch (err) {
        errors.push(action.type === 'timer' ? 'Geri sayım kaydedilemedi.' : err.message)
      }
    }
    return { messages, errors }
  }
  async function recorder(command, info) {
    const status = info?.wispr?.status
    if (!['pause','resume','stop'].includes(command)) fail(400,'Geçersiz kayıt işlemi.')
    if (command === 'stop' && status === 'dictation')
      fail(409,'Wispr’da toplantı notunu açıp tekrar dene.')
    if (command !== 'stop' && info?.wispr?.canPause === false)
      fail(409,'Bu kayıtta duraklatma kullanılamıyor.')
    if (!['notetaker','paused'].includes(status) ||
        (command === 'pause' && status !== 'notetaker') || (command === 'resume' && status !== 'paused'))
      fail(409,'Wispr kaydının durumunu kontrol et.')
    try { return {message:await runMac({type:'recorder',command})} }
    catch (err) { fail(409,err.code?'Wispr’a ulaşılamadı.':err.message) }
  }
  async function restore(info) {
    if (!canReturn()) fail(409,'Devam edilecek bir oturum yok.')
    if (info?.wispr?.status !== 'idle') fail(409,'Önce Wispr kaydının bittiğini kontrol et.')
    const focus = state.timer?.pausedBy === 'wispr'
    if (focus) save({timer:adjustTimer(state.timer,'resume',now())})
    let music = 'unavailable'
    if (audioPending) {
      audioPending = false
      try { music = await runMac({type:'restoreAudio'}) }
      catch { music = 'unknown' }
    }
    const text = []
    if (focus) text.push('Odak sayacı devam ediyor.')
    if (music === 'restored') text.push('Müzik devam ediyor.')
    if (music === 'unknown') text.push('Müziği Mac’ten kontrol et.')
    return {message:text.join(' ') || 'Devam ettirilecek müzik yok.'}
  }
  async function joinMeeting(id, info) {
    if (typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id)) fail(400,'Toplantı seç.')
    const meeting = info?.calendar?.meetings?.find(m=>m.id===id && joinable(m,now()))
    if (!meeting) fail(409,'Toplantı artık listede görünmüyor.')
    let quiet
    audioPending = false
    try { quiet = await runMac({type:'quiet',remember:false}) } catch { quiet = 'unknown' }
    const mode = await live.join?.(id)
    if (mode === 'locked') fail(423,'Önce Mac’in kilidini aç.')
    let message
    if (mode === 'teams') message = 'Teams katılım ekranı açıldı.'
    else if (mode === 'outlook') message = 'Toplantı Outlook’ta açıldı.'
    else {
      try { await runMac({type:'app',id:'com.microsoft.teams2'}) }
      catch { fail(409,'Toplantı açılamadı. Teams’i kontrol et.') }
      message = 'Teams açıldı. Toplantıyı Teams’ten seç.'
    }
    if (quiet === 'unknown') message += ' Müziği Mac’ten kontrol et.'
    return {message}
  }

  async function api(path, req, res, editor, activeLan) {
    const post = req.method === 'POST'
    if (!post && !editor && path === '/api/panel-key') {
      res.setHeader('Cross-Origin-Resource-Policy','same-origin')
      return { key:panelKey }
    }
    const body = post ? await readBody(req, editor ? null : panelKey) : null
    if (post && path === '/api/pair') return pair(body.pin, res)
    if (editor) {
      if (pin && expires <= now()) clearPin()
      if (!post && ['/api/editor','/api/status'].includes(path)) {
        const panelUrl = activeLan ? 'http://' + activeLan.address + ':' + req.socket.localPort + '/panel' : ''
        const paired = !!state.session, online = paired && now() - lastSeen < 15000
        const stats=live?.state()
        const access=stats?{teams:stats.teams.trusted,calendar:stats.calendar.status,
          spotify:stats.spotify.status,codex:stats.codex.state}:null
        return { panelUrl, paired, online, pin, expires, revision:state.revision, access,
          ...(path === '/api/editor' ? { apps, config:state.config } : {}) }
      }
      if (path === '/api/focus-music') {
        if (post) {
          if (typeof body.playlist!=='string') fail(400,'Liste bağlantısını kontrol et.')
          const value=body.playlist.trim()
          const match=/^(?:spotify:playlist:|https:\/\/open\.spotify\.com\/(?:intl-[a-z]+\/)?playlist\/)([A-Za-z0-9]{22})(?:\?[^\s]*)?$/.exec(value)
          if (value && !match) fail(400,'Spotify çalma listesi bağlantısını kontrol et.')
          save({playlist:match?.[1]||null})
        }
        return {playlist:state.playlist?'https://open.spotify.com/playlist/'+state.playlist:''}
      }
      if (post && path === '/api/authorize' && live){
        if(!['teams','spotify'].includes(body.kind))fail(400,'Geçersiz izin.')
        await live.authorize(body.kind)
        return {ok:true}
      }
      if (post && path === '/api/pin') {
        pin = String(randomInt(100000, 1000000))
        expires = now() + 180000
        attempts = 0
        return { pin, expires }
      }
      if (post && path === '/api/revoke') {
        save({ session:null })
        clearPin()
        lastSeen = 0
        return { ok:true }
      }
      if (post && path === '/api/publish') {
        if (body.revision !== undefined && body.revision !== state.revision)
          fail(409, 'Panel başka bir pencerede değişti. Güncel düzeni almak için sayfayı yenile.')
        save({ config:validate(body.config, apps), revision:state.revision + 1 })
        return { revision:state.revision }
      }
    } else {
      const key = /(?:^|;\s*)masa=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1]
      if (!key || digest(key) !== state.session) fail(401, 'Paneli Mac ile eşleştir.')
      lastSeen = now()
    }
    if(post && live && !dryRun){
      if(path==='/api/meeting')return protectedAction('teams',async()=>{
        try {return await live.control(body)}
        catch(e){fail(409,e.code?'Teams’e ulaşılamadı. Toplantıyı kontrol et.':e.message)}
      })
      if(path==='/api/join')return protectedAction('calendar',info=>joinMeeting(body.id,info))
      if(path==='/api/recorder')return protectedAction('wispr',info=>recorder(body.command,info))
      if(path==='/api/return')return protectedAction('wispr',restore)
    }
    if (post && path === '/api/run') {
      const choice=state.config.slots[body.slot]
      const kind=choice?.icon==='timer'?'calendar':choice?.icon==='wispr'?'wispr':'run'
      return protectedAction(kind,info=>{
        if(kind==='wispr'&&info?.wispr?.status==='dictation') fail(409,'Önce dikteyi bitir.')
        if(kind==='wispr'&&['notetaker','paused'].includes(info?.wispr?.status))
          return {messages:['Wispr’da zaten bir kayıt var.'],errors:[]}
        return run(body,info)
      })
    }
    if (post && path === '/api/timer') return protectedAction('timer',()=>{
      save({ timer:adjustTimer(state.timer, body.command, now()) })
      return { timer:state.timer }
    })
    if (!post && path === '/api/state') {
      const info=live?.panelState?await live.panelState():live?.state()
      const { revision, timer, config } = state
      const response = { revision, timer, now:now(), live:info,
        canReturn:info?.locked !== true && info?.locked !== null && canReturn() }
      const params=new URL(req.url,'http://localhost').searchParams
      if(params.has('week')&&activity&&info?.locked===false){
        const week=params.get('week')
        if(!/^(?:[0-9]|[1-4][0-9]|5[01])$/.test(week))fail(400,'Hafta seçimi geçersiz.')
        const stats=activity.week(Number(week))
        if(stats)response.week={...stats,start:localDate(stats.start),today:localDate(response.now),
          days:stats.days.map(row=>({...row,day:localDate(row.day)}))}
      }
      if (params.get('rev') !== String(revision))
        response.config = { ...config, slots:config.slots.map(slot => slot && ({
          label:slot.label, icon:slot.icon, color:slot.color
        })) }
      return response
    }
    fail(404, 'İşlem bulunamadı.')
  }

  const server=createServer({ requestTimeout:15000, headersTimeout:10000 }, async (req, res) => {
    res.setHeader('Content-Type','application/json; charset=utf-8')
    res.setHeader('Cache-Control','no-store')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Referrer-Policy','same-origin')
    res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://i.scdn.co https://i.spotifycdn.com https://*.spotifycdn.com; frame-ancestors 'self'; object-src 'none'; base-uri 'none'; form-action 'self'")
    try {
      const activeLan = typeof lan === 'function' ? lan() : lan
      const editor = access(req, activeLan) === 'editor'
      const path = req.url.split('?')[0]
      if (req.method !== 'GET' && req.method !== 'POST') fail(405, 'Yöntem desteklenmiyor.')
      if (path.startsWith('/api/')) res.end(JSON.stringify(await api(path, req, res, editor, activeLan)))
      else if (req.method === 'GET') await asset(path, editor, res)
      else fail(404, 'İşlem bulunamadı.')
    } catch (err) {
      res.statusCode = err.status || 500
      res.end(JSON.stringify({ error:err.status ? err.message : 'İşlem tamamlanamadı.' }))
    }
  })
  if(activity){
    server.on('listening',()=>{
      const stop=live.startActivity(activity,()=>state.timer)
      server.once('close',stop)
    })
  }
  return server
}

if (import.meta.main) {
  // Process() creates a second process group. Stop its listener if launchd
  // unloads the responsible macOS app during an update or logout.
  if(process.env.MASA_NATIVE){
    const parent=process.ppid
    setInterval(()=>{if(process.ppid!==parent||process.ppid===1)process.exit(0)},500).unref()
  }
  const { defaults } = await import('./defaults.mjs')
  const { listApps, runMac } = await import('./mac.mjs')
  const directory = process.env.MASA_DATA || join(homedir(), 'Library', 'Application Support', 'MasaPaneli')
  const port = Number(process.env.MASA_PORT || 47831)
  const apps = listApps()
  const live = process.env.MASA_NATIVE && process.env.MASA_DRY !== '1' ? createLive() : undefined
  const server = createMasa({ directory, apps, runMac, live, initialConfig:defaults(apps), dryRun:process.env.MASA_DRY === '1' })
  server.listen(port, '0.0.0.0', () => console.log('Masa · http://127.0.0.1:' + server.address().port + '/'))
}
