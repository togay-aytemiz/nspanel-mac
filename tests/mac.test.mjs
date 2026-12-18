import assert from 'node:assert/strict';
import cp from 'node:child_process';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { listApps, runMac } from '../mac.mjs';

const teams = { id: 'com.microsoft.teams2', name: 'Microsoft Teams', path: '/Applications/Microsoft Teams.app' };
const players = [{ id: 'com.spotify.client' }, { id: 'com.apple.Music' }];

function simulate(t, inventory, results = []) {
  const calls = [];
  t.mock.method(cp, 'execFileSync', () => JSON.stringify(inventory));
  t.mock.method(cp, 'execFile', (path, args, opts, done) => {
    const call = [path, ...args];
    calls.push(call);
    const result = results.shift();
    if (result instanceof Error) done(result);
    else done(null, result ?? '');
    return {stdin:{on(){},end(data){call.input=data}}};
  });
  return calls;
}

test('app selection uses the installed path only, without exposing paths in listApps', async t => {
  const calls = simulate(t, [teams, {...teams, path: '/other.app'}]);
  assert.deepEqual(listApps(), [{id: teams.id, name: teams.name}]);
  assert.match(await runMac({type:'app', id:teams.id, path:'/other.app'}), /Teams/);
  for (const id of ['--args', '../Something.app', 'com.microsoft.teams2; exit', 'toString']) {
    await assert.rejects(runMac({type:'app', id}), /bulunamadı/);
  }
  assert.deepEqual(calls, [['/usr/bin/open', '-a', teams.path]]);
});

test('only absolute HTTP(S) links without credentials can open in the browser', async t => {
  const calls = simulate(t, []);
  for (const url of ['file:///etc/hosts', 'javascript:alert(1)', 'https://', '--args', 'https://a:b@example.org', null, ['https://example.org']]) {
    await assert.rejects(runMac({type:'url', url}), /HTTP/);
  }
  await assert.rejects(runMac({type:'shell'}), /desteklenmiyor/);
  await runMac({type:'url', url:'https://example.org/a b?x=1&y=2'});
  assert.deepEqual(calls, [['/usr/bin/open', '-u', 'https://example.org/a%20b?x=1&y=2']]);
});

test('pause and toggle each send one distinct Now Playing command before any app fallback', async t => {
  const calls = simulate(t, players, ['queued\n', 'queued\n']);
  assert.match(await runMac({type:'pause'}), /Duraklatma komutu/);
  assert.match(await runMac({type:'toggle'}), /Oynat\/duraklat komutu/);
  assert.equal(calls.length, 2);
  assert.match(calls[0].at(-1), /\$\.MRMediaRemoteSendCommand\(1, \$\.NSDictionary\.dictionary\)/);
  assert.match(calls[1].at(-1), /\$\.MRMediaRemoteSendCommand\(2, \$\.NSDictionary\.dictionary\)/);
});

test('toggle never retries on ambiguous delivery', async t => {
  const calls = simulate(t, players, [new Error('timeout')]);
  await assert.rejects(runMac({type:'toggle'}), /medya tuşu/);
  assert.equal(calls.length, 1);
});

test('pause reports unavailable system control and avoids absent players', async t => {
  const calls = simulate(t, [], ['unavailable']);
  await assert.rejects(runMac({type:'pause'}), /Sistem medyasına ulaşılamadı/);
  assert.equal(calls.length, 1);
});

test('each player must be running and playing before pausing', async t => {
  const calls = simulate(t, players, [new Error('no MediaRemote'), 'paused\n', 'idle\n']);
  assert.equal(await runMac({type:'pause'}), 'Spotify duraklatıldı.');
  assert.equal(calls.length, 3);
  calls.slice(1).forEach(([path, arg, script], i) => {
    assert.equal(path, '/usr/bin/osascript');
    assert.equal(arg, '-e');
    assert.ok(script.includes('if application id "' + players[i].id + '" is running then'));
    assert.match(script, /is running then\s+tell application id ".+"\s+if player state is playing then\s+pause\s/);
    assert.doesNotMatch(script, /playpause|activate|launch/i);
  });
});

test('permission failure reports the player and still tries the other one', async t => {
  const calls = simulate(t, players, ['unavailable', new Error('AppleEvent -1743'), 'paused']);
  await assert.rejects(runMac({type:'pause'}), /Spotify.*Otomasyon/);
  assert.equal(calls.length, 3);
});

test('opening failures surface without leaking command lines', async t => {
  simulate(t, [teams], [new Error('private details'), new Error('private details')]);
  await assert.rejects(runMac({type:'app', id:teams.id}), {message:'Microsoft Teams açılamadı.'});
  await assert.rejects(runMac({type:'url', url:'http://example.org'}), {message:'Web sayfası açılamadı.'});
});

test('Wispr opens the fixed app, starts only Notetaker and ignores double taps',async t=>{
  const calls=simulate(t,[],['active',new Error('not permitted'),new Error('timeout'),'','sent\n'])
  assert.match((await runMac({type:'wispr',id:'ignore'})).message,/komutu gönderildi/)
  assert.match((await runMac({type:'wispr'})).message,/zaten/)
  assert.equal(calls.length,5)
  assert.equal(calls[0][1],'--audio')
  assert.match(calls[1].at(-1),/NSRunningApplication/)
  assert.match(calls[2].at(-1),/MRMediaRemoteSendCommand\(1,/)
  assert.deepEqual(calls[3],['/usr/bin/open','-b','com.electron.wispr-flow'])
  assert.match(calls[4][0],/\/Wispr$/)
  assert.equal(calls[4][1],'--start')
})

test('Away skips all player commands when the Mac has no active output',async t=>{
  const calls=simulate(t,players,['idle','locked',''])
  assert.equal(await runMac({type:'away'}),'Mac kilitlendi.')
  assert.deepEqual(calls.map(([path,arg])=>[path.split('/').pop(),arg]),[
    ['Away','--audio'],['Away','--lock'],['pmset','displaysleepnow']
  ])
})

// Run the actual JXA loop with the string counts returned by the macOS bridge.
// Constructing Application by bundle ID can start an otherwise closed player.
test('Away skips closed players, addresses open PIDs and only pauses playing media',async t=>{
  const calls=simulate(t,players,['active','{"ok":true}','queued','locked',''])
  assert.equal(await runMac({type:'away'}),'Mac kilitlendi.')
  const script=calls.find(call=>call.at(-1).includes('NSRunningApplication'))?.at(-1)
  assert.ok(script)
  const opened=[], paused=[]
  const pids=new Map()
  const context={
    ObjC:{import(){}},
    $:{NSRunningApplication:{runningApplicationsWithBundleIdentifier(id){
      return {count:pids.has(id)?'1':'0',objectAtIndex:()=>({processIdentifier:pids.get(id)})}
    }}},
    Application(pid){
      opened.push(pid)
      return {running:()=>true,playerState:()=>pid===42?'playing':'paused',pause:()=>paused.push(pid)}
    }
  }
  runInNewContext(script,context)
  assert.deepEqual(opened,[])
  pids.set('com.spotify.client',42)
  pids.set('com.apple.Music',43)
  runInNewContext(script,{...context})
  assert.deepEqual(opened,[42,43])
  assert.deepEqual(paused,[42])
})

test('Away pauses media without toggling, locks, then sleeps only the display',async t=>{
  const calls=simulate(t,[],['active','{"ok":true}','queued','locked',''])
  assert.equal(await runMac({type:'away',args:['ignored']}),'Mac kilitlendi.')
  assert.equal(calls.shift()[1],'--audio')
  assert.match(calls[0].at(-1),/playerState\(\) !== "playing"\) continue\s+player.pause\(\)/)
  assert.doesNotMatch(calls[0].at(-1),/toggle|playpause|\.play\(/i)
  assert.match(calls[1].at(-1),/MRMediaRemoteSendCommand\(1,/)
  assert.equal(calls.length,4)
  assert.match(calls[2][0],/\/Away$/)
  assert.deepEqual(calls[2].slice(1),['--lock'])
  assert.deepEqual(calls.at(-1),['/usr/bin/pmset','displaysleepnow'])
})

test('Away still locks and sleeps the display if media cannot be reached',async t=>{
  const calls=simulate(t,[],['active',new Error('timeout'),new Error('denied'),'locked',''])
  await assert.rejects(runMac({type:'away'}),/Mac kilitlendi.*medya/)
  assert.deepEqual(calls.at(-1),['/usr/bin/pmset','displaysleepnow'])
})

test('Away never darkens an unconfirmed lock and reports permissions separately',async t=>{
  const calls=simulate(t,[],['idle','unverified','idle','permission','idle',new Error('private')])
  for (const re of [/kilidi doğrulanamadı/,/Erişilebilirlik/,/kilidi doğrulanamadı/]) {
    await assert.rejects(runMac({type:'away'}),re)
  }
  assert.equal(calls.length,6)
  assert.ok(calls.every(([path])=>path!=='/usr/bin/pmset'))
})

test('Away distinguishes display failure from lock failure',async t=>{
  simulate(t,[],['idle','locked',new Error('failed')])
  await assert.rejects(runMac({type:'away'}),/Mac kilitlendi. Ekran karartılamadı/)
})

test('Away skips media on unknown output state and still locks and sleeps',async t=>{
  const calls=simulate(t,[],[new Error('timeout'),'locked',''])
  await assert.rejects(runMac({type:'away'}),/Mac kilitlendi.*medya/)
  assert.deepEqual(calls.map(c=>c[1]),['--audio','--lock','displaysleepnow'])
})

test('Quiet does nothing when there is no known output, and never toggles',async t=>{
  const calls=simulate(t,[],['idle',new Error('timeout'),'active','{"ok":true,"resume":null}','queued'])
  for(const expected of ['idle','unknown','paused'])assert.equal(await runMac({type:'quiet'}),expected)
  assert.equal(await runMac({type:'restoreAudio'}),'unavailable')
  assert.equal(calls.length,5)
  assert.equal(calls.filter(c=>c[1]==='--audio').length,3)
  assert.match(calls.at(-1).at(-1),/MRMediaRemoteSendCommand\(1,/)
  assert.doesNotMatch(JSON.stringify(calls),/MRMediaRemoteSendCommand\(2,|\.play\(|--lock|--start|\/open/)
})

test('Only one explicitly requested resume for a verified, unchanged paused track',async t=>{
  const saved={id:'com.spotify.client',pid:42,started:1000,track:'private-id',position:8}
  const calls=simulate(t,[],['active',JSON.stringify({ok:true,resume:saved}),'queued','idle','restored'])
  assert.equal(await runMac({type:'quiet'}),'paused')
  assert.equal(await runMac({type:'quiet'}),'idle')
  assert.equal(calls.length,4)
  assert.equal(await runMac({type:'restoreAudio'}),'restored')
  assert.equal(await runMac({type:'restoreAudio'}),'unavailable')
  assert.equal(calls.length,5)
  assert.deepEqual(JSON.parse(calls[4].input),saved)
  const pauseScript=calls[1].at(-1), restoreScript=calls[4].at(-1)
  assert.doesNotMatch(restoreScript,/private-id|MRMediaRemoteSendCommand|toggle|playpause|\.launch\(/i)
  let state, pauses=0, plays=0, opened=[]
  function context(options={}) {
    const now={...saved,...options}
    state=options.state || 'playing'
    return {
      ObjC:{import(){},unwrap:value=>value},
      $:{
        NSFileHandle:{fileHandleWithStandardInput:{readDataToEndOfFile:calls[4].input}},
        NSString:{alloc:{initWithDataEncoding:value=>value}},
        NSThread:{sleepForTimeInterval(){}},
        NSRunningApplication:{runningApplicationsWithBundleIdentifier(id){
          return {count:id===now.id?'1':'0',objectAtIndex:()=>({
            processIdentifier:now.pid, launchDate:{timeIntervalSince1970:now.started}
          })}
        }}
      },
      Application(pid){
        opened.push(pid)
        return {running:()=>true,playerState:()=>state,playerPosition:()=>now.position,
          currentTrack:{id:()=>now.track},pause(){state='paused';pauses++},play(){state='playing';plays++}}
      }
    }
  }
  assert.deepEqual(JSON.parse(runInNewContext(pauseScript,context())),{ok:true,resume:saved})
  assert.equal(JSON.parse(runInNewContext(pauseScript,context({state:'paused'}))).resume,null)
  assert.equal(pauses,1)
  assert.equal(plays,0)
  for(const changes of [{id:'closed'},{pid:123},{started:999},{track:'changed'},{position:12},{state:'playing'},{state:'stopped'}]) {
    assert.equal(runInNewContext(restoreScript,context({state:'paused',...changes})),'unavailable')
  }
  assert.equal(plays,0)
  assert.equal(runInNewContext(restoreScript,context({state:'paused'})),'restored')
  assert.ok(opened.every(pid=>pid===42))
  assert.equal(plays,1)
})

test('Recorder only uses the three approved controls and requires confirmation',async t=>{
  const calls=simulate(t,[],['paused','resumed','stopped','permission','unavailable','sent',new Error('private')])
  for(const command of ['start','--pause','delete',null,['stop'],'constructor']){
    await assert.rejects(runMac({type:'recorder',command}),/Geçersiz/)
  }
  assert.equal(calls.length,0)
  for(const command of ['pause','resume','stop']){
    assert.match(await runMac({type:'recorder',command}),/^Not kaydı/)
    assert.match(calls.at(-1)[0],/\/Wispr$/)
    assert.deepEqual(calls.at(-1).slice(1),['--'+command])
  }
  for(const error of [/Erişilebilirlik/,/kullanılamıyor/,/doğrulanamadı/,/doğrulanamadı/]){
    await assert.rejects(runMac({type:'recorder',command:'pause'}),error)
  }
  assert.equal(calls.length,7)
  assert.ok(calls.every(c=>c[0].endsWith('/Wispr')))
})

test('Focus music requires a configured playlist and never starts a closed Spotify process',async t=>{
 const calls=simulate(t,[],['closed'])
 const playlist='x'.repeat(22)
 await assert.rejects(runMac({type:'focusMusic',playlist:'x"'}))
 assert.equal(await runMac({type:'focusMusic',playlist}),'closed')
 assert.equal(calls.length,1)
 const script=calls[0].at(-1)
 let opened=0
 const context={ObjC:{import(){}},$:{NSRunningApplication:{runningApplicationsWithBundleIdentifier:()=>({count:'0'})}},Application(){opened++}}
 assert.equal(runInNewContext(script,context),'closed')
 assert.equal(opened,0)
})
