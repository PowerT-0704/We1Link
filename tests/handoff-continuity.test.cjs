'use strict';

// Exercise the real service, Ruijie response parser and request policy together.
// The roster is the only source of simulated connectivity. Neither the device
// form nor the portal requester has a transport capable of opening a socket.
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { setImmediate: tick } = require('node:timers/promises');
const { YibinNetwork, YibinService } = require('../electron/yibin.cjs');
const { defaultProfile } = require('../electron/profiles.cjs');
const { admission } = require('../electron/device-request.cjs');
const { bindRoster } = require('../electron/device-binding.cjs');

const wired = { index:3, networkId:randomUUID(), type:'wired', label:'LAN', addresses:['192.0.2.3'] };
const wifi = { index:4, networkId:randomUUID(), type:'wireless', label:'WIFI-STU',
  ssid:'WIFI-STU', savedProfile:true, addresses:['192.0.2.4'] };
const usb = { index:5, networkId:randomUUID(), type:'wired', label:'USB', addresses:['192.0.2.5'] };
const mac = row => '02000000000' + row.index;
const account = '20261234@ct';
const peers = [
  { id:'1111111111111111', mac:'020000000007', ip:'192.0.2.7', startedAt:'12-17 19:23:07' },
  { id:'3333333333333333', mac:'020000000008', ip:'192.0.2.8', startedAt:'12-09 10:06:19' },
];

function clock() {
  const timers = new Set();
  let elapsed = 0;
  return {
    now:() => Date.parse('2026-12-17T12:00:00+08:00') + elapsed,
    elapsed:() => elapsed,
    setTimer(fn, delay) {
      const handle = { fn, at:elapsed + delay };
      timers.add(handle);
      return handle;
    },
    clearTimer(handle) { timers.delete(handle); },
    async advance(ms) {
      const end = elapsed + ms;
      for (let step = 0; ; step++) {
        assert.ok(step < 500, 'unexpected timer loop');
        const next = [...timers].sort((a,b) => a.at - b.at)[0];
        if (!next || next.at > end) break;
        timers.delete(next);
        elapsed = next.at;
        await next.fn();
        await tick();
      }
      elapsed = end;
    },
  };
}

async function fixture(t, source, { location = 'body', conflict = false, rejectWired = false,
  uiRowHandles = false, peerChange, automatic = false } = {}) {
  const target = source === wired ? wifi : wired;
  const time = clock();
  const original = { id:'2222222222222222', mac:mac(source), ip:source.addresses[0], startedAt:'12-17 19:23:12' };
  const rows = [structuredClone(peers[0]),original,structuredClone(peers[1])];
  const decisions = [], logins = [], reads = [], phases = [], writes = [], reviews = [];
  const connect = row => rows.push({ id:'4444444444444444', mac:mac(row), ip:row.addresses[0], startedAt:'12-17 19:24:00' });
  const field = location === 'compound'
    ? { in:'body', name:'record', format:'compound', owner:account.split('@')[0] }
    : { in:location, name:'record' };
  const contract = { endpoint:'https://campus.invalid/mock.jsf', method:'POST',
    target:field, query:{ action:'single' }, body:{} };
  const read = () => bindRoster({ owner:field.owner, rows:rows.map(row => ({ ...row, value:row.ip })) }, contract);
  const enrolled = location === 'compound' ? read() : null;
  const handoffProvider = {
    verified:{ wired:true, wireless:true },
    uiRowHandles,
    mac:scope => mac(scope.adapter),
    async list() {
      // Rotate rather than reversing so the source changes position every read.
      rows.push(rows.shift());
      const sessions = structuredClone(rows);
      if (uiRowHandles && writes.length && sessions.length === peers.length) {
        // The UI renumbers buttons after removal. Do not mutate the underlying
        // sessions when rendering the two independent verification responses.
        reviews.push({ reads:reads.length, logins:logins.length });
        for (const row of sessions) row.id = row.id.replace(/^./, 'a');
        if (reviews.length === 2) {
          if (peerChange) Object.assign(sessions[0],peerChange);
          if (automatic) connect(target);
        }
      }
      return { account, complete:true, sessions };
    },
    async releaseOne(scope, id, { valid, targetRecord, account:originalAccount }) {
      const current = location === 'compound' ? read() : null;
      const gate = location === 'compound'
        ? current.arm(targetRecord, { original:enrolled, account:originalAccount, valid })
        : admission({ contract, ownId:original.id, peerIds:peers.map(row => row.id), valid, ...time });
      const query = new URLSearchParams({ action:'single' });
      const body = new URLSearchParams();
      (location === 'query' ? query : body).append('record', location === 'compound' ? field.owner + ':' + original.ip : id);
      if (conflict) query.append('record', peers[0].id);
      const request = { url:contract.endpoint + '?' + query, method:'POST', body:body.toString(), frameMatches:true };
      const frame = {};
      const { allowed } = location === 'compound' ? gate.intercept({
        frame, resourceType:'xhr', method:request.method, url:request.url, uploadData:[{ bytes:Buffer.from(request.body) }],
      }, frame) : gate.decide(request);
      assert.deepEqual(gate.decide(request),{ allowed:false, reason:'closed' });
      const result = await gate.result;
      assert.equal(result.dispatch,allowed ? 'admitted' : 'blocked');
      decisions.push({ id, target:scope.localAddress, allowed });
      if (!allowed) return result;
      assert.ok(valid());
      const index = rows.findIndex(row => row.id === id);
      assert.ok(index !== -1 && id === original.id);
      rows.splice(index,1);
      writes.push({ id, at:time.elapsed() });
      return result;
    },
  };
  const observer = {
    ready:true, wireConnected:source === wired, rows:source === wired ? [wired,wifi] : [wifi],
    route:async (_, index) => index === undefined ? usb : observer.rows.find(row => row.index === index),
  };
  const network = new YibinNetwork(observer, {
    resolve:async () => { throw Error('No DNS in the handoff simulation'); },
    request:async (url, options) => {
      const row = observer.rows.find(r => r.addresses[0] === options.localAddress);
      assert.ok(row, 'portal call must be bound to the active campus adapter');
      const online = rows.some(session => session.mac === mac(row));
      if (options.method === 'POST') {
        const method = url.searchParams.get('method');
        logins.push({ method, medium:row.type, at:time.elapsed() });
        if (method !== 'login' || online) throw Error('Unexpected operation or duplicate login');
        if (rows.length >= 3 || (rejectWired && row === wired)) {
          return JSON.stringify({ result:'fail', message:'账号已达到同时在线上限' });
        }
        connect(row);
        return JSON.stringify({ result:'success' });
      }
      if (url.pathname !== '/') return '<html>fixture</html>';
      reads.push({ at:time.elapsed(), medium:row.type, online });
      options.onResponse({ status:302, location:online
        ? '/eportal/success.jsp?userIndex=fixture' : '/eportal/index.jsp?mac=fixture', setCookies:[] });
      return '';
    },
  });
  const service = new YibinService({
    directory:require('node:path').join(require('node:os').tmpdir(),randomUUID()),
    network, platform:'win32', handoffProvider, ...time, networkWait:async () => {},
    safeStorage:{ isEncryptionAvailable:() => true, encryptString:s => Buffer.from(s), decryptString:b => b.toString() },
  });
  service.persist = () => {};
  t.after(() => service.dispose());
  service.completeOnboarding({ username:account, password:'mock-only', rememberPassword:true });
  service.saveSettings({ autoConnect:true, autoReconnect:true, reconnectIntervalSeconds:3 });
  service.networkPreferences.mode = source === wifi ? 'wireless' : 'auto';
  service.networkPreferences.records = [wired,wifi].map(row => ({
    id:randomUUID(), networkId:row.networkId, type:row.type, label:row.label,
    profileId:defaultProfile.id, portal:new URL(defaultProfile.homepage).origin,
  }));
  service.on('handoff-event', e => phases.push(e.event));
  service.startBrowserSync();
  await service.initialize();
  await tick();
  assert.equal(service.snapshot().network.handoffReady[target.type],true);
  observer.wireConnected = target === wired;
  observer.rows = observer.wireConnected ? [wired,wifi] : [wifi];
  await service.onNetworkChanged();
  await time.advance(0);
  assert.deepEqual(logins[0], { method:'login', medium:target.type, at:0 });
  return { service, original, target, rows, decisions, writes, logins, reads, phases, reviews, ...time };
}

function peersIntact(f) {
  assert.equal(f.rows.length,3);
  for (const peer of peers) assert.deepEqual(f.rows.find(r => r.id === peer.id),peer);
}

async function guardedForFiveMinutes(f, current) {
  const check = () => {
    const snapshot = f.service.snapshot();
    assert.equal(snapshot.network.activeMedium,current.type);
    assert.equal(snapshot.connection.status,'connected');
    assert.equal(snapshot.connection.monitoring,true);
    assert.equal(snapshot.connection.reconnectPaused,false);
    assert.equal(snapshot.deviceLimit,undefined);
    assert.ok(f.rows.some(r => r.id !== f.original.id && r.ip === current.addresses[0] && r.mac === mac(current)));
    peersIntact(f);
  };
  check();
  const before = f.reads.length;
  await f.advance(300000);
  check();
  const checks = f.reads.slice(before);
  assert.ok(checks.length >= 90, 'expect periodic 3 s guard reads');
  assert.ok(checks.every(r => r.medium === current.type && r.online));
  assert.doesNotMatch(JSON.stringify(f.service.snapshot()), /2222222222222222|020000000007|campus\.invalid|mock-only/);
}

for (const source of [wired,wifi]) for (const location of ['body','query','compound']) {
  test('full roster from ' + source.type + ' releases the ' + location + ' target once and resumes for 5 minutes', async t => {
    const f = await fixture(t,source,{ location });
    await guardedForFiveMinutes(f,f.target);
    assert.equal(f.service.snapshot().network.mode,'auto');
    assert.deepEqual(f.decisions,[{ id:f.original.id, target:f.target.addresses[0], allowed:true }]);
    assert.deepEqual(f.writes,[{ id:f.original.id, at:0 }]);
    const login = { method:'login', medium:f.target.type, at:0 };
    assert.deepEqual(f.logins,[login,login]);
    assert.deepEqual(f.phases.filter(s => ['limit','released','recovered'].includes(s)),['limit','released','recovered']);
  });
}

for (const source of [wired,wifi]) {
  for (const automatic of [false,true]) {
    test('renumbered buttons from ' + source.type + ' require two peer checks then ' +
      (automatic ? 'reuse a new session' : 'immediately authenticate'), async t => {
      const f = await fixture(t,source,{ location:'compound', uiRowHandles:true, automatic });
      assert.deepEqual(f.reviews.map(r => r.logins),[1,1]);
      assert.deepEqual(f.reads[f.reviews[1].reads],{ medium:f.target.type, online:automatic, at:0 });
      await guardedForFiveMinutes(f,f.target);
      const login = { method:'login', medium:f.target.type, at:0 };
      assert.deepEqual(f.logins,automatic ? [login] : [login,login]);
      assert.deepEqual(f.writes,[{ id:f.original.id, at:0 }]);
      assert.equal(f.decisions.length,1);
      assert.deepEqual(f.phases.filter(s => ['limit','released','recovered'].includes(s)),['limit','released','recovered']);
    });
  }

  test('a peer changing on the second review from ' + source.type + ' stops all further writes', async t => {
    for (const peerChange of [{ ip:'192.0.2.9' },{ mac:'020000000009' },{ startedAt:'12-17 19:23:15' }]) {
      const f = await fixture(t,source,{ location:'compound', uiRowHandles:true, peerChange });
      assert.equal(f.reviews.length,2);
      assert.equal(f.service.snapshot().deviceLimit.phase,'uncertain');
      await f.advance(230000);
      assert.equal(f.logins.length,1);
      assert.equal(f.decisions.length,1);
      assert.deepEqual(f.writes,[{ id:f.original.id, at:0 }]);
      assert.deepEqual(f.rows.slice().sort((a,b) => a.ip.localeCompare(b.ip)),peers);
    }
  });
}

test('a second wired refusal restores the original Wi-Fi adapter under the same budget', async t => {
  const f = await fixture(t,wifi,{ rejectWired:true, location:'compound' });
  await guardedForFiveMinutes(f,wifi);
  assert.deepEqual(f.logins.map(p => p.medium),['wired','wired','wireless']);
  assert.deepEqual(f.writes,[{ id:f.original.id, at:0 }]);
  assert.equal(f.decisions.length,1);
  assert.equal(f.phases.filter(s => s === 'rollback').length,1);
});

for (const source of [wired,wifi]) {
  test('conflicting targets from ' + source.type + ' preserve peers, guard and remaining login budget', async t => {
    const f = await fixture(t,source,{ conflict:true, location:'compound' });
    const state = f.service.snapshot();
    assert.equal(state.deviceLimit.phase,'waiting');
    assert.equal(state.connection.monitoring,true);
    assert.equal(state.network.activeMedium,'wireless');
    assert.equal(f.phases.filter(s => s === 'blocked').length,1);
    assert.ok(!f.phases.includes('uncertain'));
    await f.advance(230000);
    assert.deepEqual(f.decisions,[{ id:f.original.id, target:f.target.addresses[0], allowed:false }]);
    assert.deepEqual(f.writes,[]);
    assert.deepEqual(f.logins.map(p => p.at),[0,3000,10000,25000,55000,115000]);
    assert.ok(f.logins.every(p => p.medium === f.target.type && p.method === 'login'));
    assert.equal(f.service.snapshot().deviceLimit.phase,'exhausted');
    assert.ok(f.rows.includes(f.original));
    peersIntact(f);
  });
}
