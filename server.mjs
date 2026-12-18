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
  const { total, end, remaining } = timer
  if (command === 'restart') return { end: now + total, remaining: 0, total }
  if (command === 'pause' && end > now) return { end: 0, remaining: end - now, total }
  if (command === 'resume' && !end && remaining > 0) return { end: now + remaining, remaining: 0, total }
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

  // Migrate only the original Calendar shortcut. Keep user-defined actions and pairing.
  if(apps.some(a=>a.id==='com.microsoft.Outlook') && state.config.slots.some(slot=>
    slot?.icon==='calendar' && slot.actions.length===1 && slot.actions[0].id==='com.apple.iCal')){
    const slots=state.config.slots.map(slot=>slot?.icon==='calendar'&&slot.actions.length===1&&slot.actions[0].id==='com.apple.iCal'?
      {label:'Outlook',icon:'outlook',color:'#448dff',actions:[{type:'app',id:'com.microsoft.Outlook'}]}:slot)
    save({config:{...state.config,slots},revision:state.revision+1})
  }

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
  async function run({ slot, revision }) {
    if (revision !== state.revision) fail(409, 'Panel değişti. Güncel kısayola tekrar dokun.')
    const shortcut = Number.isInteger(slot) && state.config.slots[slot]
    if (!shortcut) fail(400, 'Bu konumda kısayol yok.')
    runs = runs.filter(time => now() - time < 10000)
    if (busy || runs.length >= 12) fail(429, 'Biraz bekleyip tekrar dene.')
    busy = true
    runs.push(now())
    const messages = [], errors = []
    try {
      for (const action of shortcut.actions) {
        try {
          if (action.type === 'timer') {
            const total = action.seconds * 1000
            save({ timer:{ end:now() + total, remaining:0, total } })
            messages.push('Geri sayım başladı.')
          } else if (dryRun) messages.push('Deneme modu · ' + action.type)
          else messages.push(await runMac(action))
        } catch (err) {
          errors.push(action.type === 'timer' ? 'Geri sayım kaydedilemedi.' : err.message)
        }
      }
      return { messages, errors }
    } finally { busy = false }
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
    if(post && path==='/api/meeting' && live && !dryRun){
      try {return await live.control(body)}
      catch(e){fail(409,e.code?'Teams’e ulaşılamadı. Toplantıyı kontrol et.':e.message)}
    }
    if (post && path === '/api/run') return run(body)
    if (post && path === '/api/timer') {
      save({ timer:adjustTimer(state.timer, body.command, now()) })
      return { timer:state.timer }
    }
    if (!post && path === '/api/state') {
      const info=live?.panelState?await live.panelState():live?.state()
      const { revision, timer, config } = state
      const response = { revision, timer, now:now(), live:info }
      if (new URL(req.url, 'http://localhost').searchParams.get('rev') !== String(revision))
        response.config = { ...config, slots:config.slots.map(slot => slot && ({
          label:slot.label, icon:slot.icon, color:slot.color
        })) }
      return response
    }
    fail(404, 'İşlem bulunamadı.')
  }

  return createServer({ requestTimeout:15000, headersTimeout:10000 }, async (req, res) => {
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
  const live = process.env.MASA_NATIVE && process.env.MASA_DRY !== '1' ? (await import('./live.mjs')).createLive() : undefined
  const server = createMasa({ directory, apps, runMac, live, initialConfig:defaults(apps), dryRun:process.env.MASA_DRY === '1' })
  server.listen(port, '0.0.0.0', () => console.log('Masa · http://127.0.0.1:' + server.address().port + '/'))
}
