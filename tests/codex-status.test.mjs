import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { statusReader } from '../codex-status.mjs'

const start = Date.UTC(2026, 11, 18, 10)
const zero = { busy:0, ready:0, waiting:0, interrupted:0 }
const idle = { state:'idle', count:0, at:null, counts:zero }

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(),'masa-codex-'))
  mkdirSync(join(home,'sessions'))
  const db = new DatabaseSync(join(home, 'state_5.sqlite'))
  t.after(() => { db.close(); rmSync(home,{recursive:true,force:true}) })
  db.exec(`CREATE TABLE threads (
    rollout_path TEXT PRIMARY KEY, archived INTEGER, attached_thread_parent_id TEXT,
    source TEXT, thread_source TEXT, agent_path TEXT, updated_at_ms INTEGER)`)
  let now = start
  function event(id, type, extra = {}) {
    const file = join(home, 'sessions', id+'.jsonl')
    db.prepare('INSERT OR REPLACE INTO threads VALUES(?,?,?,?,?,?,?)')
      .run(file, extra.archived ?? 0, extra.parent ?? null, extra.source ?? 'vscode',
        extra.kind ?? 'user', extra.agent ?? null, now)
    if (extra.missing) return
    appendFileSync(file,JSON.stringify({ timestamp:new Date(extra.at ?? now).toISOString(),
      ordinal:3, type:extra.envelope ?? 'event_msg', payload:{ type, text:'private'.repeat(extra.size ?? 1),
        rate_limits:extra.limits } })+'\n')
  }
  return { event, poll:statusReader(home,()=>now), advance:(ms=3000)=>now+=ms, home }
}

test('Yalnız kullanıcı işlerini sayar, sonucun içeriğini ve oturum kimliğini döndürmez',async t=>{
  const { event, poll, advance } = fixture(t)
  event(1,'task_started',{ archived:1 })
  event(2,'task_started',{ source:'{"subagent":{}}' })
  event(3,'task_started',{ parent:'parent' })
  event(4,'task_started',{ kind:'automation' })
  event(5,'task_started',{ agent:'helper' })
  assert.deepEqual(await poll(),idle)
  const at=advance()
  event(6,'task_started')
  event(7,'task_started',{ source:'cli' })
  event(7,'task_complete',{ envelope:'response_item' })
  assert.deepEqual(await poll(),{state:'busy',count:2,at,counts:{...zero,busy:2}})
  advance()
  event(6,'task_complete')
  assert.deepEqual(await poll(),{state:'busy',count:1,at,counts:{...zero,busy:1,ready:1}})
  const interrupted=advance()
  event(7,'turn_aborted')
  assert.deepEqual(await poll(),{state:'interrupted',count:0,at:interrupted,
    counts:{...zero,ready:1,interrupted:1}})
  advance(301000)
  assert.deepEqual(await poll(),idle)
})

test('Büyük çıktı sonrasında bitişi algılar, artımlı değişikliği okur',async t=>{
  const { event, poll, advance } = fixture(t)
  event(1,'task_started')
  event(1,'item_completed',{size:300000})
  assert.deepEqual(await poll(),{state:'busy',count:1,at:start,counts:{...zero,busy:1}})
  const at=advance()
  event(1,'task_complete',{size:100000})
  assert.deepEqual(await poll(),{state:'ready',count:0,at,counts:{...zero,ready:1}})
  advance(301000)
  assert.deepEqual(await poll(),idle)
})

test('Bekleme için açık olay gerekir, sonraki eylem beklemeyi sonlandırır',async t=>{
  const { event, poll, advance } = fixture(t)
  event(1,'task_started')
  event(1,'thread_settings_applied')
  assert.equal((await poll()).state,'busy')
  const at=advance()
  event(1,'exec_approval_request')
  assert.deepEqual(await poll(),{state:'waiting',count:1,at,counts:{...zero,waiting:1}})
  advance()
  event(1,'exec_command_begin')
  assert.equal((await poll()).state,'busy')
})

test('Dosya güncel görünse bile eski işe çalışıyor demez',async t=>{
  const { event, poll, advance } = fixture(t)
  event(1,'task_started',{at:start-3600000})
  assert.deepEqual(await poll(),idle)
  advance()
  event(1,'item_completed')
  assert.equal((await poll()).state,'busy')
  advance(901000)
  assert.deepEqual(await poll(),idle)
})

test('Eksik veriyi ve bulunamayan veritabanını değiştirmez',async t=>{
  const { event, poll, home } = fixture(t)
  event(1,'task_started',{ missing:true })
  assert.deepEqual(await poll(),{state:'unavailable',count:0,at:null,counts:zero})
  const other = join(home,'missing')
  mkdirSync(other)
  const unavailable = statusReader(other)
  assert.deepEqual(await unavailable(),{state:'unavailable',count:0,at:null,counts:zero})
  writeFileSync(join(other,'state_5.sqlite'),'no data',{flag:'wx'})
})

test('Üç çalışan, iki hazır ve bir onay bekleyen iş aynı anda sayılır',async t=>{
  const { event, poll, advance } = fixture(t)
  for (let id=1; id<=6; id++) event(id,'task_started')
  const at=advance()
  event(4,'task_complete')
  event(5,'task_complete')
  event(6,'apply_patch_approval_request')
  assert.deepEqual(await poll(),{state:'waiting',count:4,at,
    counts:{busy:3,ready:2,waiting:1,interrupted:0}})
  advance()
  event(6,'turn_aborted')
  event(5,'task_started')
  event(5,'task_started')
  assert.deepEqual((await poll()).counts,{busy:4,ready:1,waiting:0,interrupted:1})
})

test('Sonuçlar 5 dakika, aktif ve onay bekleyen işler 15 dakika sayılır',async t=>{
  const { event, poll, advance } = fixture(t)
  event(1,'task_started')
  event(2,'task_complete')
  event(3,'exec_approval_request')
  event(4,'turn_aborted')
  assert.deepEqual((await poll()).counts,{busy:1,ready:1,waiting:1,interrupted:1})
  advance(300000)
  assert.deepEqual((await poll()).counts,{busy:1,ready:0,waiting:1,interrupted:0})
  advance(600000)
  assert.deepEqual(await poll(),idle)
})

const hour = 3600000
const reset = start + 5*24*hour
const period = used => ({used_percent:used,window_minutes:10080,resets_at:reset/1000})
const limits = used => ({limit_id:'codex',primary:period(used)})

test('Açılışta eski ama geçerli haftalık kota bulunur, %0 kalan kaybolmaz',async t=>{
  const { event, advance, home } = fixture(t)
  event(1,'token_count',{limits:{ limit_id:'codex', primary:{...period(2),window_minutes:300},
    secondary:period(100), private:'omitted' }})
  event(1,'task_complete',{size:30000})
  advance(2*hour)
  const poll=statusReader(home,()=>start+2*hour)
  assert.deepEqual(await poll(),{...idle,quota:{remaining:0,resetsAt:reset}})
})

test('En yeni geçerli gözlemi seçer ve dosyaya eklenen kotayı izler',async t=>{
  const { event, advance, poll }=fixture(t)
  event(1,'token_count',{limits:limits(47)})
  event(2,'token_count',{at:start-5000,limits:limits(70)})
  assert.deepEqual((await poll()).quota,{remaining:53,resetsAt:reset})
  advance()
  event(2,'token_count',{limits:limits(75)})
  assert.deepEqual((await poll()).quota,{remaining:25,resetsAt:reset})
  advance()
  event(2,'token_count',{limits:limits(77)})
  event(2,'token_count',{limits:limits(101)})
  event(2,'token_count',{limits:limits(null)})
  event(2,'token_count',{limits:{...limits(86),limit_id:'other'}})
  event(2,'token_count',{limits:{limit_id:'codex',primary:{...period(90),window_minutes:300}}})
  event(2,'item_completed',{limits:limits(95)})
  event(2,'token_count',{envelope:'response_item',limits:limits(99)})
  assert.deepEqual((await poll()).quota,{remaining:23,resetsAt:reset})
})

test('Sıfırlama anında kota kalkar, sonraki dönemin ölçümüyle gelir, 24 saatte eskir',async t=>{
  const { event, advance, poll }=fixture(t)
  const resetsAt = start+1000
  event(1,'token_count',{limits:{limit_id:'codex',primary:{...period(100),resets_at:resetsAt/1000}}})
  assert.deepEqual((await poll()).quota,{remaining:0,resetsAt})
  advance(1000)
  assert.equal('quota' in await poll(),false)
  advance()
  event(1,'token_count',{limits:limits(0)})
  assert.deepEqual((await poll()).quota,{remaining:100,resetsAt:reset})
  advance(24*hour)
  assert.deepEqual(await poll(),idle)
})

test('Bozuk, eksik veya başka penceredeki veri haftalık kotaya dönüşmez',async t=>{
  const { event, poll }=fixture(t)
  for(const entry of [{...period(12),window_minutes:300},{...period(12),resets_at:null},
    {...period(12),resets_at:reset},period(-1),period('100'),period(null)]) {
    event(1,'token_count',{limits:{limit_id:'codex',primary:entry}})
  }
  event(1,'token_count',{limits:null})
  event(1,'task_complete')
  assert.deepEqual(await poll(),{state:'ready',count:0,at:start,counts:{...zero,ready:1}})
})
