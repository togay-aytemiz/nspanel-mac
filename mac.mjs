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

function execute(program, args, timeout = 8000) {
  return new Promise((resolve, reject) => {
    cp.execFile(program, args, { timeout }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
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
  if (await requestMedia(toggle)) {
    return toggle ? 'Oynat/duraklat komutu gönderildi.' : 'Duraklatma komutu gönderildi.';
  }
  if (toggle) throw new Error('Mac’in medya tuşu komutu gönderilemedi.');
  return pauseMusicApps();
}

// A browser may own Now Playing while a separate player is also audible.
// Only contact already-running players and never toggle playback.
const pauseOtherPlayers = `
  ObjC.import("AppKit")
  let ok = true
  for (const id of ["com.spotify.client", "com.apple.Music", "com.apple.TV"]) {
    const instances = $.NSRunningApplication.runningApplicationsWithBundleIdentifier(id)
    // JXA can return the string "0". Never address a closed app by bundle ID.
    if (!(Number(instances.count) > 0)) continue
    try {
      const pid = Number(instances.objectAtIndex(0).processIdentifier)
      if (!(pid > 0)) continue
      const player = Application(pid)
      if (player.running() && player.playerState() === "playing") player.pause()
    } catch (_) { ok = false }
  }
  ok ? "ok" : "partial"
`;

async function pauseBeforeLock(helper) {
  const output = await execute(helper, ['--audio'], 900).then(result => result.trim(), () => 'unknown');
  if (output !== 'active') return output === 'idle';
  // Bound both attempts so a stalled player cannot prevent locking.
  const [queued, players] = await Promise.all([
    requestMedia(false, 2200),
    execute('/usr/bin/osascript', ['-l', 'JavaScript', '-e', pauseOtherPlayers], 2200)
      .then(result => result.trim() === 'ok', () => false)
  ]);
  return queued && players;
}

async function stepAway() {
  const helper = fileURLToPath(new URL('./Away', import.meta.url));
  const mediaOK = await pauseBeforeLock(helper);
  const lock = await execute(helper, ['--lock'], 5000).then(result => result.trim(), () => 'unverified');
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
  try {
    await execute('/usr/bin/open', ['-b', 'com.electron.wispr-flow']);
  } catch {
    throw new Error('Wispr Flow açılamadı. Mac’te kurulu olduğunu kontrol et.');
  }
  let state;
  try {
    state = (await execute(fileURLToPath(new URL('./Wispr', import.meta.url)), ['--start'])).trim();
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

export async function runMac(action) {
  switch (action?.type) {
    case 'away': return stepAway();
    case 'wispr': return startNotetaker();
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
