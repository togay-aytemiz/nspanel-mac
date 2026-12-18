import { DatabaseSync } from 'node:sqlite'
import { constants, open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'

const minute = 60000
const activeFor = 15 * minute
const showResultFor = 5 * minute
const quotaFor = 24 * 60 * minute
const overlap = 16 * 1024
const emptyCounts = () => ({ busy:0, ready:0, waiting:0, interrupted:0 })
const empty = state => ({ state, count:0, at:null, counts:emptyCounts() })

function recent(home, now) {
  const db = new DatabaseSync(join(home, 'state_5.sqlite'), { readOnly:true })
  try {
    return db.prepare(`
      SELECT rollout_path AS path, updated_at_ms AS updated FROM threads
      WHERE archived = 0 AND attached_thread_parent_id IS NULL
        AND source IN ('cli','vscode','{"custom":"atlas"}','{"custom":"chatgpt"}')
        AND (thread_source IS NULL OR thread_source = 'user')
        AND agent_path IS NULL AND updated_at_ms >= ?
      ORDER BY updated_at_ms DESC LIMIT 32
    `).all(now - quotaFor - 1000)
  } finally { db.close() }
}

// Match only the fixed header at the start of each JSONL record. Never parse
// message bodies, tool arguments or outputs, and never store them in the cache.
const header = /^\{"timestamp":"([0-9TZ:.+-]+)",(?:"ordinal":\d+,)?"type":"event_msg","payload":\{"type":"(\w+)"/gm
const markers = new Map([
  ['task_started','busy'], ['task_complete','ready'], ['turn_aborted','interrupted'],
  ['exec_approval_request','waiting'], ['apply_patch_approval_request','waiting'],
  ['request_permissions','waiting']
])
const activity = new Set(['item_completed','token_count','exec_command_begin','patch_apply_begin'])

// Only called for an exact event_msg / token_count header. Retain just the
// observation timestamp and the two numbers needed for the weekly indicator.
function weekly(chunk, index, at) {
  const end = chunk.indexOf('\n',index)
  const length = (end < 0 ? chunk.length : end) - index
  if (length > overlap) return
  try {
    const { rate_limits:limits } = JSON.parse(chunk.slice(index,index+length)).payload
    if (limits?.limit_id !== 'codex') return
    for (const period of [limits.primary, limits.secondary]) {
      if (period?.window_minutes !== 10080) continue
      const used = period.used_percent, resetsAt = period.resets_at * 1000
      if (!Number.isFinite(used) || used < 0 || used > 100 ||
          !Number.isSafeInteger(period.resets_at) || resetsAt <= at || resetsAt > at + 7*quotaFor + minute) continue
      return { at, remaining:Number((100-used).toFixed(2)), resetsAt }
    }
  } catch { /* A record may still be in the process of being written. */ }
}

async function readStatus(path, old, now) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const { ino, size, mtimeMs } = await file.stat()
    if (old?.ino === ino && old.size === size && old.mtimeMs === mtimeMs) return old
    const appended = old?.ino === ino && size > old.size
    // Walk backwards to the latest boundary. A live turn may have many MB
    // of output. On subsequent polls only scan additions and a header overlap.
    const floor = Math.max(0, size - 4*1024*1024, appended ? old.size - overlap : 0)
    const buffer = Buffer.allocUnsafe(128*1024 + overlap)
    let marker, pulse = 0, quota
    for (let end = size; end > floor && (!marker || !quota);) {
      const start = Math.max(floor, end - 128*1024)
      const { bytesRead } = await file.read(buffer, 0, Math.min(size, end + overlap) - start, start)
      const chunk = buffer.toString('latin1', 0, bytesRead)
      const readEvents = !marker
      for (const match of chunk.matchAll(header)) {
        if (start && !match.index) continue
        const at = Date.parse(match[1]), type = match[2]
        if (!Number.isFinite(at)) continue
        if (type === 'token_count' && at <= now + minute && at > now - quotaFor && (!quota || at >= quota.at))
          quota = weekly(chunk, match.index, at) ?? quota
        if (!readEvents) continue
        if (markers.has(type)) marker = { state:markers.get(type), at }
        else if (activity.has(type)) pulse = Math.max(pulse, at)
      }
      end = start
    }
    if (appended) {
      marker ??= old.marker
      pulse = Math.max(pulse, old.pulse)
      if (old.quota && (!quota || old.quota.at > quota.at)) quota = old.quota
    }
    if (pulse && (!marker || (marker.state === 'waiting' && pulse > marker.at)))
      marker = { state:'busy', at:pulse }
    return { ino, size, mtimeMs, marker, pulse, quota }
  } finally { await file.close() }
}

function summarize(entries, now) {
  const active = [], results = []
  for (const { marker, pulse } of entries) {
    if (!marker || marker.at > now + minute) continue
    if (marker.state === 'busy' || marker.state === 'waiting') {
      if (now - Math.max(marker.at, pulse) < activeFor) active.push(marker)
    } else if (now - marker.at < showResultFor) results.push(marker)
  }
  const latest = (a,b) => b.at - a.at
  const current = active.sort(latest).find(m => m.state === 'waiting') || active[0] || results.sort(latest)[0]
  if (!current) return empty('idle')
  // Each session contributes one current marker, independent of the primary badge.
  const counts = emptyCounts()
  for (const marker of [...active, ...results]) counts[marker.state]++
  return { state:current.state, count:active.length, at:current.at, counts }
}

export function statusReader(home, clock = Date.now) {
  const prefix = resolve(home, 'sessions') + sep
  let cache = new Map(), pending, polled = -Infinity, expires = Infinity
  async function sample(now) {
    try {
      const rows = recent(home, now)
      const next = new Map(), active = []
      let quota, hasRecent = false
      expires = Infinity
      for (const { path, updated } of rows) {
        const recentThread = updated >= now - activeFor - 1000
        if (recentThread) hasRecent = true
        // Older files only help on startup or when the active threads lack quota.
        if (!recentThread && quota && updated + 1000 < quota.at) break
        if (!resolve(path).startsWith(prefix) || !path.endsWith('.jsonl')) continue
        try {
          const info = await readStatus(path, cache.get(path), now)
          next.set(path,info)
          if (recentThread) active.push(info)
          if (info.quota && (!quota || info.quota.at > quota.at)) quota = info.quota
        }
        catch { /* The thread may have been archived between the two reads. */ }
      }
      cache = next
      if (hasRecent && !active.length) return empty('unavailable')
      const status = summarize(active, now)
      if (quota && now < quota.at + quotaFor && now < quota.resetsAt) {
        expires = Math.min(quota.at + quotaFor, quota.resetsAt)
        status.quota = { remaining:quota.remaining, resetsAt:quota.resetsAt }
      }
      return status
    } catch { return empty('unavailable') }
  }
  return async function codexStatus() {
    const now = clock()
    if (!pending || now < polled || now - polled >= 2500 || now >= expires) {
      polled = now
      pending = sample(now)
    }
    return pending
  }
}

export const codexStatus = statusReader(join(homedir(), '.codex'))
