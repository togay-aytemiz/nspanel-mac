import cp from 'node:child_process';
import { fileURLToPath } from 'node:url';

// One read-only Foundation scan also works with binary property lists.
const inventory = String.raw`
ObjC.import("Foundation")
const fm = $.NSFileManager.defaultManager
const apps = []
function include(path, name) {
  const info = $.NSDictionary.dictionaryWithContentsOfFile(path + "/Contents/Info.plist")
  if (!info || info.isNil()) return
  const get = key => ObjC.unwrap(info.objectForKey(key))
  if (!["APPL", "FNDR"].includes(get("CFBundlePackageType")) || get("LSBackgroundOnly") || get("LSUIElement")) return
  const id = get("CFBundleIdentifier")
  if (id) apps.push({id, name, path})
}
const home = ObjC.unwrap($.NSHomeDirectory())
for (const dir of ["/Applications", "/System/Applications", "/System/Applications/Utilities",
                    "/Applications/Utilities", home + "/Applications"]) {
  const files = ObjC.deepUnwrap(fm.contentsOfDirectoryAtPathError(dir, null)) || []
  for (const file of files) {
    if (/^[^.].*\.app$/i.test(file)) include(dir + "/" + file, file.slice(0, -4))
  }
}
include("/System/Library/CoreServices/Finder.app", "Finder")
JSON.stringify(apps)
`;

function installed() {
  try {
    const rows = JSON.parse(cp.execFileSync('/usr/bin/osascript',
      ['-l', 'JavaScript', '-e', inventory], { encoding: 'utf8', timeout: 5000 }));
    const apps = new Map();
    for (const app of rows) if (!apps.has(app.id)) apps.set(app.id, app);
    return apps;
  } catch {
    throw new Error('Mac uygulamaları listelenemedi.');
  }
}

export function listApps() {
  return [...installed().values()].map(({id, name}) => ({id, name}))
    .sort((a, b) => a.name.localeCompare(b.name, 'tr'));
}

function execute(program, args, timeout = 8000, input) {
  return new Promise((resolve, reject) => {
    const child = cp.execFile(program, args, { timeout }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
    if (input !== undefined) {
      child.stdin.on('error', reject);
      child.stdin.end(input);
    }
  });
}

// Target macOS Now Playing, including a browser tab that has claimed the
// media session. MediaRemote is private and confirms queuing, not playback.
async function requestMedia(toggle, timeout) {
  const script = `
    ObjC.import("Foundation")
    const framework = $.NSBundle.bundleWithPath("/System/Library/PrivateFrameworks/MediaRemote.framework")
    if (!framework.load) throw Error("MediaRemote")
    ObjC.bindFunction("MRMediaRemoteSendCommand", ["bool", ["int", "id"]])
    // JXA maps null to NSNull. MediaRemote requires an options dictionary.
    const queued = $.MRMediaRemoteSendCommand(${toggle ? 2 : 1}, $.NSDictionary.dictionary)
    if (queued) $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.15))
    queued ? "queued" : "unavailable"
  `;
  try {
    const result = await execute('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script], timeout);
    return result.trim() === 'queued';
  } catch {
    // Some macOS versions may not expose MediaRemote. Never retry a toggle,
    // which could undo the first request or resume a paused player.
  }
  return false;
}

async function media(toggle) {
  audioEpoch++;
  resumePoint = null;
  if (await requestMedia(toggle)) {
    return toggle ? 'Oynat/duraklat komutu gönderildi.' : 'Duraklatma komutu gönderildi.';
  }
  if (toggle) throw new Error('Mac’in medya tuşu komutu gönderilemedi.');
  return pauseMusicApps();
}

// A browser may own Now Playing while a separate player is also audible.
// Only contact already-running players and never toggle playback.
const audioHelper = fileURLToPath(new URL('./Away', import.meta.url));
const wisprHelper = fileURLToPath(new URL('./Wispr', import.meta.url));
const players = ['com.spotify.client', 'com.apple.Music', 'com.apple.TV'];
const playerLookup = `
  ObjC.import("AppKit")
  function instance(id) {
    const instances = $.NSRunningApplication.runningApplicationsWithBundleIdentifier(id)
    // JXA can return the string "0". Never address a closed app by bundle ID.
    return Number(instances.count) === 1 ? instances.objectAtIndex(0) : null
  }
  function point(app, player) {
    try {
      const started = Number(app.launchDate.timeIntervalSince1970)
      const track = player.currentTrack.id()
      const position = player.playerPosition()
      if (started > 0 && track && Number.isFinite(position) && position >= 0)
        return {started,track,position}
    } catch (_) {}
    return null
  }
`;
const pauseOtherPlayers = remember => playerLookup + `
  let ok = true, count = 0, resume = null
  for (const id of ${JSON.stringify(players)}) {
    try {
      const app = instance(id)
      if (!app) continue
      const pid = Number(app.processIdentifier)
      if (!(pid > 0)) continue
      const player = Application(pid)
      if (!player.running() || player.playerState() !== "playing") continue
      const before = ${remember} && id !== "com.apple.TV" && point(app,player)
      if (!player.running() || player.playerState() !== "playing") continue
      player.pause()
      count++
      if (before) {
        for (let i=0; i<4 && player.playerState()==="playing"; i++) $.NSThread.sleepForTimeInterval(0.05)
        const after = point(app,player)
        if (after && player.playerState() === "paused" && after.track === before.track &&
            Math.abs(after.position-before.position) < 2)
          resume = {id,pid,started:after.started,track:after.track,position:after.position}
      }
    } catch (_) { ok = false }
  }
  JSON.stringify({ok,resume:count===1 && ok ? resume : null})
`;

// Single-use, process-local proof of an observed playing → paused transition.
// Do not persist or pass track identifiers on the command line.
let resumePoint = null;
let audioEpoch = 0;
async function quiet(remember = true) {
  const epoch = ++audioEpoch;
  if (!remember) resumePoint = null;
  const output = await execute(audioHelper, ['--audio'], 900).then(result => result.trim(), () => 'unknown');
  if (output === 'idle') return 'idle';
  resumePoint = null;
  if (output !== 'active') return 'unknown';
  // Address known players first so that a system pause can't race their state check.
  const result = await execute('/usr/bin/osascript', ['-l', 'JavaScript', '-e', pauseOtherPlayers(remember)], 1800)
    .then(JSON.parse).catch(() => null);
  const queued = await requestMedia(false, 1400);
  if (remember && epoch === audioEpoch && result?.ok && result.resume) {
    resumePoint = {at:Date.now(),data:result.resume};
  }
  return queued && result?.ok === true ? 'paused' : 'unknown';
}

const resumePlayer = playerLookup + `
  function restore() {
    const input = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile
    const saved = JSON.parse(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(input,$.NSUTF8StringEncoding)))
    if (!["com.spotify.client","com.apple.Music"].includes(saved.id)) return "unavailable"
    const app = instance(saved.id)
    if (!app || Number(app.processIdentifier) !== saved.pid) return "unavailable"
    const player = Application(saved.pid)
    if (!player.running() || player.playerState() !== "paused") return "unavailable"
    const now = point(app,player)
    if (!now || now.started !== saved.started || now.track !== saved.track ||
        Math.abs(now.position-saved.position) > 0.25 || player.playerState() !== "paused") return "unavailable"
    player.play()
    for (let i=0; i<5; i++) {
      $.NSThread.sleepForTimeInterval(0.1)
      if (player.playerState() === "playing" && player.currentTrack.id() === saved.track) return "restored"
    }
    return "unknown"
  }
  restore()
`;

async function restoreAudio() {
  const saved = resumePoint;
  resumePoint = null;
  audioEpoch++;
  if (!saved || Date.now() - saved.at > 6 * 3600000) return 'unavailable';
  try {
    const result = await execute('/usr/bin/osascript', ['-l', 'JavaScript', '-e', resumePlayer],
      2200, JSON.stringify(saved.data));
    return ['restored','unavailable'].includes(result.trim()) ? result.trim() : 'unknown';
  } catch { return 'unknown'; }
}

async function stepAway() {
  const mediaOK = await quiet(false) !== 'unknown';
  const lock = await execute(audioHelper, ['--lock'], 5000).then(result => result.trim(), () => 'unverified');
  if (lock === 'permission') throw new Error('Mac kilitlenemedi. Masa Paneli için Erişilebilirlik iznini kontrol et.');
  if (lock !== 'locked') throw new Error('Ekran kilidi doğrulanamadı. Ayrılmadan önce Mac’i kontrol et.');
  try {
    await execute('/usr/bin/pmset', ['displaysleepnow'], 3000);
  } catch {
    throw new Error('Mac kilitlendi. Ekran karartılamadı.');
  }
  if (!mediaOK) throw new Error('Mac kilitlendi. Bazı medya uygulamaları çalmaya devam edebilir.');
  return 'Mac kilitlendi.';
}

async function pauseMusicApps() {
  const apps = installed();
  const paused = [];
  const errors = [];
  // Only these two fixed identifiers ever enter AppleScript. Don't compile
  // against an absent player or send commands to a stopped player.
  for (const id of ['com.spotify.client', 'com.apple.Music']) {
    if (!apps.has(id)) continue;
    const name = id === 'com.apple.Music' ? 'Apple Music' : 'Spotify';
    const script = `
      if application id "${id}" is running then
        tell application id "${id}"
          if player state is playing then
            pause
            return "paused"
          end if
        end tell
      end if
      return "idle"
    `;
    try {
      const stdout = await execute('/usr/bin/osascript', ['-e', script]);
      if (stdout.trim() === 'paused') paused.push(name);
    } catch (err) {
      errors.push(/-1743|-1744/.test(err.stderr || err.message) || err.killed
        ? `${name} için Mac’te Gizlilik ve Güvenlik → Otomasyon iznini kontrol et.`
        : `${name} duraklatılamadı.`);
    }
  }
  if (errors.length) throw new Error(errors.join(' '));
  if (!paused.length) throw new Error('Sistem medyasına ulaşılamadı. Spotify ve Apple Music’te çalan müzik yok.');
  return paused.join(' ve ') + ' duraklatıldı.';
}

let lastWispr = -Infinity;
async function startNotetaker() {
  if (performance.now() - lastWispr < 5000) return 'Wispr isteği zaten gönderildi.';
  lastWispr = performance.now();
  resumePoint = null;
  await quiet();
  try {
    await execute('/usr/bin/open', ['-b', 'com.electron.wispr-flow']);
  } catch {
    throw new Error('Wispr Flow açılamadı. Mac’te kurulu olduğunu kontrol et.');
  }
  let state;
  try {
    state = (await execute(wisprHelper, ['--start'])).trim();
  } catch {
    throw new Error('Wispr açıldı. Kayıt durumunu Mac’te kontrol et.');
  }
  switch (state) {
    case 'started': return 'Wispr not almaya başladı.';
    case 'active': return 'Wispr’da zaten bir kayıt var.';
    case 'sent': return 'Başlatma komutu gönderildi. Wispr’ı kontrol et.';
    case 'permission': throw new Error('Wispr açıldı. Masa Paneli için Erişilebilirlik iznini kontrol et.');
    case 'opened': return 'Notetaker açıldı. Başlat’a dokun.';
    default: throw new Error('Wispr açıldı. Kayıt durumunu Mac’te kontrol et.');
  }
}

async function recorder(command) {
  if (!['pause','resume','stop'].includes(command)) throw new Error('Geçersiz kayıt işlemi.');
  const result = await execute(wisprHelper, ['--' + command], 3500).then(s => s.trim(), () => 'unverified');
  const [expected, message] = {
    pause: ['paused','Not kaydı duraklatıldı.'],
    resume: ['resumed','Not kaydı devam ediyor.'],
    stop: ['stopped','Not kaydı durduruldu.']
  }[command];
  if (result === expected) return message;
  if (result === 'permission') throw new Error('Masa Paneli için Erişilebilirlik iznini kontrol et.');
  if (result === 'unavailable') throw new Error('Wispr Notetaker’da bu kayıt kontrolü kullanılamıyor.');
  throw new Error('Kayıt durumu doğrulanamadı. Wispr’ı kontrol et.');
}

export async function runMac(action) {
  switch (action?.type) {
    case 'focusMusic': {
      if (!/^[A-Za-z0-9]{22}$/.test(action.playlist)) throw Error('Spotify listesi geçersiz.');
      // Only an explicitly configured playlist in an existing Spotify process.
      const script = playerLookup + `
        function music(){
          const app = instance("com.spotify.client")
          if (!app) return "closed"
          const pid = Number(app.processIdentifier)
          if (!(pid > 0)) return "closed"
          const player = Application(pid)
          if (!player.running()) return "closed"
          player.playTrack("spotify:playlist:${action.playlist}")
          return "sent"
        }
        music()
      `;
      try {
        const result = await execute('/usr/bin/osascript', ['-l','JavaScript','-e',script], 1800);
        return result.trim();
      } catch { throw Error('Odak başladı. Spotify listesini kontrol et.'); }
    }
    case 'away': return stepAway();
    case 'quiet': return quiet(action.remember !== false);
    case 'restoreAudio': return restoreAudio();
    case 'recorder': return recorder(action.command);
    case 'wispr':
      try {
        const message = await startNotetaker();
        return {message, canRestore:!!resumePoint};
      }
      catch (error) {
        if (resumePoint && Date.now() - resumePoint.at <= 6 * 3600000) error.canReturn = true;
        throw error;
      }
    case 'app': {
      const app = installed().get(action.id);
      if (!app) throw new Error('Uygulama bu Mac’te bulunamadı.');
      try {
        await execute('/usr/bin/open', ['-a', app.path]);
        return `${app.name} açıldı.`;
      } catch {
        throw new Error(`${app.name} açılamadı.`);
      }
    }
    case 'pause':
      return media(false);
    case 'toggle':
      return media(true);
    case 'url': {
      let url;
      if (typeof action.url === 'string' && /^https?:\/\//i.test(action.url)) {
        url = URL.parse(action.url);
      }
      if (!url || url.username || url.password) {
        throw new Error('Geçerli bir HTTP veya HTTPS adresi gir.');
      }
      try {
        await execute('/usr/bin/open', ['-u', url.href]);
        return `${url.hostname} açıldı.`;
      } catch {
        throw new Error('Web sayfası açılamadı.');
      }
    }
    default:
      throw new Error('Bu işlem desteklenmiyor.');
  }
}
