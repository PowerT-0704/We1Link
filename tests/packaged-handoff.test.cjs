'use strict';

// Exercise the packaged service path, including the actual success-page
// overview parser. Only the NIC table, portal transport and device UI are fake.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { setImmediate: tick } = require('node:timers/promises');
const wired = { index:3, networkId:randomUUID(), type:'wired', label:'LAN', addresses:['192.0.2.3'] };
const wifi = { index:4, networkId:randomUUID(), type:'wireless', label:'WIFI-STU',
  ssid:'WIFI-STU', savedProfile:true, addresses:['192.0.2.4'] };
const mac = row => '02000000000' + row.index;
const account = '20261234@ct';
const peers = [
  { id:'1'.repeat(16), mac:'020000000007', ip:'192.0.2.7', startedAt:'12-17 19:23:07' },
  { id:'2'.repeat(16), mac:'020000000008', ip:'192.0.2.8', startedAt:'12-09 10:06:19' },
];
const session = row => ({ id:String(row.index).repeat(16), mac:mac(row),
  ip:row.addresses[0], startedAt:'12-17 19:23:12' });

// Both device-view and handoff-session capture the OS function at import.
const interfaces = test.mock.method(os,'networkInterfaces',() => ({
  mock:[wired,wifi].map(row => ({ family:'IPv4', internal:false, address:row.addresses[0], mac:mac(row) })),
}));
const { YibinNetwork, YibinService } = require('../electron/yibin.cjs');
const { defaultProfile } = require('../electron/profiles.cjs');
const { SELF_SERVICE_URL } = require('../electron/device-view.cjs');
test.after(() => interfaces.mock.restore());

async function fixture(t, source, { mismatch = false, incomplete = false, readyAt = 0, retryReason = 'route',
  preflightFailures = [], incompleteRenewal = false } = {}) {
  const target = source === wired ? wifi : wired;
  const rows = [structuredClone(peers[0]),session(source),structuredClone(peers[1])];
  const observer = {
    ready:true, wireConnected:source === wired, rows:source === wired ? [wired,wifi] : [wifi],
    route:async (_, index) => observer.rows.find(row => index === undefined || row.index === index),
  };
  const requests = [], enrollments = [], writes = [], logins = [], events = [];
  const timers = new Set();
  let active, elapsed = 0;
  const roster = () => ({ account, complete:true, sessions:structuredClone(rows) });
  const deviceHandoff = {
    uiRowHandles:true,
    get verified() { return { wired:active === wifi, wireless:active === wired }; },
    close() { active = undefined; },
    async enroll(scope, options) {
      enrollments.push(scope.adapter.type);
      if (!options.current() || options.account !== account || options.count !== rows.length) return null;
      if (preflightFailures.length) {
        options.onFailure(preflightFailures.shift());
        return null;
      }
      active = scope.adapter.type === 'wired' ? wired : wifi;
      return roster();
    },
    async list(scope, valid) {
      if (!valid() || !active || scope.localAddress !== target.addresses[0]) return null;
      if (elapsed < readyAt) return { status:'retry', reason:retryReason };
      const result = roster();
      if (writes.length) result.sessions.forEach(row => { row.id = 'a' + row.id.slice(1); });
      return result;
    },
    async releaseOne(scope, id, options) {
      if (!options.valid() || active !== source || options.account !== account || scope.localAddress !== target.addresses[0]) {
        return { dispatch:'blocked' };
      }
      assert.deepEqual(options.targetRecord,session(source));
      assert.equal(id,session(source).id);
      writes.push(id);
      rows.splice(1,1);
      return { dispatch:'admitted' };
    },
  };
  const network = new YibinNetwork(observer,{
    resolve:async () => { throw Error('No DNS in simulated handoff'); },
    request:async (url, options) => {
      const row = observer.rows.find(r => r.addresses[0] === options.localAddress);
      assert.ok(row);
      const online = rows.some(r => r.mac === mac(row));
      if (options.method === 'POST') {
        const method = url.searchParams.get('method');
        if (method === 'getOnlineUserInfo') {
          assert.equal(options.captureDiagnostics,false);
          assert.ok(online);
          requests.push(row.type);
          if ((incomplete && requests.length === 1) || (incompleteRenewal && requests.length === 2)) {
            return JSON.stringify({ result:'success' });
          }
          return JSON.stringify({ result:'success', userId:account, userIp:options.localAddress,
            userMac:mismatch ? mac(target) : mac(row), ballInfo:JSON.stringify([{
              id:'onlinedevice', type:'deviceNum', value:String(rows.length),
              url:SELF_SERVICE_URL + 'module/userself/web/portal_business_detail.jsf?callBack=portal_business_detail&index=3',
            }]) });
        }
        logins.push({ method, medium:row.type, elapsed });
        assert.equal(method,'login');
        assert.equal(online,false);
        if (rows.length >= 3) return JSON.stringify({ result:'fail', message:'账号已达到同时在线上限' });
        rows.push(session(row));
        return JSON.stringify({ result:'success' });
      }
      if (url.pathname !== '/') return '<html>fixture</html>';
      options.onResponse({ status:302, location:online
        ? '/eportal/success.jsp?userIndex=fixture' : '/eportal/index.jsp?mac=fixture', setCookies:[] });
      return '';
    },
  });
  const service = new YibinService({
    directory:require('node:path').join(os.tmpdir(),randomUUID()), platform:'win32', packaged:true,
    network, devicePreflight:true, deviceHandoff, networkWait:async () => {},
    now:() => Date.parse('2026-12-17T12:00:00+08:00') + elapsed,
    setTimer(fn, delay) { const timer = { fn, at:elapsed + delay }; timers.add(timer); return timer; },
    clearTimer(timer) { timers.delete(timer); },
    safeStorage:{ isEncryptionAvailable:() => true, encryptString:s => Buffer.from(s), decryptString:b => b.toString() },
  });
  service.persist = () => {};
  t.after(() => service.dispose());
  service.completeOnboarding({ username:account, password:'simulated', rememberPassword:true });
  service.saveSettings({ autoConnect:true, autoReconnect:true, reconnectIntervalSeconds:3 });
  service.networkPreferences.mode = source === wifi ? 'wireless' : 'auto';
  service.networkPreferences.records = [wired,wifi].map(row => ({
    id:randomUUID(), networkId:row.networkId, type:row.type, label:row.label,
    profileId:defaultProfile.id, portal:new URL(defaultProfile.homepage).origin,
  }));
  service.on('handoff-event', e => events.push(e.event));
  const journal = [];
  service.on('guard-event', (code, medium) => journal.push({ code, medium }));
  service.startBrowserSync();
  await service.initialize();
  await tick();
  assert.equal(service.hasProvider,false);
  async function switchLink() {
    observer.wireConnected = target === wired;
    observer.rows = observer.wireConnected ? [wired,wifi] : [wifi];
    await service.onNetworkChanged();
    await advance(0);
  }
  async function advance(ms) {
    const end = elapsed + ms;
    for (let step = 0; ; step++) {
      assert.ok(step < 2000,'unexpected timer loop');
      const next = [...timers].sort((a,b) => a.at - b.at)[0];
      if (!next || next.at > end) break;
      elapsed = next.at;
      timers.delete(next);
      await next.fn();
      await tick();
    }
    elapsed = end;
    await tick();
  }
  return { service, target, switchLink, advance, rows, requests, enrollments, writes, logins, events, journal, hasView:() => !!active };
}

test('manual device change renews the live handoff roster without acting on any terminal',async t=>{
  const f=await fixture(t,wired);
  const service=f.service, entry=service.currentPortalOverview();
  assert.ok(entry && service.handoffSession.identified());
  service.recheckHandoffRoster({...entry});
  assert.deepEqual(f.enrollments,['wired']);
  f.rows[0]={ ...f.rows[0],startedAt:'12-18 08:11:09' };
  service.recheckHandoffRoster(entry);
  assert.equal(service.handoffSession.identified(),false);
  await tick();
  assert.deepEqual(f.enrollments,['wired','wired']);
  assert.deepEqual(service.snapshot().network.handoffCheck,{to:'wireless',state:'ready'});
  assert.deepEqual(f.writes,[]);
  assert.deepEqual(f.logins,[]);
  await f.switchLink();
  assert.equal(f.writes.length,1);
  assert.equal(f.rows[0].startedAt,'12-18 08:11:09');
});

for (const mode of ['hot', 'cold', 'replug']) {
  test('packaged service reconnects after one verified release: ' + mode, async t => {
    const f = await fixture(t,mode === 'replug' ? wifi : wired);
    const observer = f.service.network.observer;
    if (mode === 'replug') f.service.networkPreferences.mode = 'auto';
    if (mode === 'cold') observer.rows = [wired];
    await f.service.onNetworkChanged();
    await f.advance(3000);
    if (mode === 'cold') {
      observer.wireConnected = false;
      observer.rows = [];
      await f.service.onNetworkChanged();
      await f.advance(3000);
    }
    await f.switchLink();
    const target = mode === 'replug' ? 'wired' : 'wireless';
    assert.deepEqual(f.logins.map(entry => entry.medium), [target, target]);
    assert.deepEqual(f.writes, [session(mode === 'replug' ? wifi : wired).id]);
    const events = f.journal.map(entry => entry.code);
    const first = events.indexOf('login-submit');
    const release = events.indexOf('release-released');
    assert.ok(first >= 0 && first < release && release < events.lastIndexOf('login-submit'));
    assert.deepEqual(f.rows,[...peers,session(f.target)]);
  });
}

for (const networkName of ['正在识别...', 'Identifying…', '未识别的网络']) {
  test('packaged cold WIFI-STU waits for NLM and keeps the preflight for the confirmed target: ' + networkName, async t => {
    const f = await fixture(t,wired);
    const observer = f.service.network.observer;
    let polls = 0;
    observer.refresh = () => { polls++; };
    observer.wireConnected = false;
    observer.rows = [];
    await f.service.onNetworkChanged();
    await f.advance(2795);
    observer.rows = [{ ...wifi, networkId:randomUUID(), networkName }];
    await f.service.onNetworkChanged();
    await f.advance(3204);
    assert.equal(f.service.snapshot().dormReadiness, 'identifying');
    assert.equal(f.logins.length, 0);
    assert.equal(f.writes.length, 0);
    assert.equal(f.hasView(), true);
    assert.equal(polls, 2);
    observer.rows = [{ ...wifi, networkName:'WIFI-STU' }];
    await f.service.onNetworkChanged();
    await f.advance(0);
    assert.deepEqual(f.logins.map(r => r.elapsed), [5999,5999]);
    assert.deepEqual(f.writes, [session(wired).id]);
    assert.deepEqual(f.rows, [...peers,session(wifi)]);
    assert.equal(f.service.snapshot().dormReadiness, undefined);
    assert.equal(f.service.snapshot().connection.status, 'connected');
    await f.advance(31000);
    assert.equal(polls, 2);
    assert.equal(f.logins.length, 2);
  });
}

test('identification times out after 30 seconds without posting, a late event revives the guard', async t => {
  const f = await fixture(t,wired);
  const observer = f.service.network.observer;
  let polls = 0;
  observer.refresh = () => { polls++; };
  observer.wireConnected = false;
  observer.rows = [{ ...wifi, networkName:'正在识别...' }];
  await f.service.onNetworkChanged();
  await f.advance(120000);
  assert.equal(f.service.snapshot().dormReadiness, 'unconfirmed');
  assert.equal(polls, 5);
  assert.equal(f.logins.length, 0);
  assert.equal(f.writes.length, 0);
  await f.service.connect({});
  assert.equal(polls, 6);
  assert.equal(f.logins.length, 0);
  f.rows.splice(1,1);
  observer.rows = [{ ...wifi, networkName:'WIFI-STU 2' }];
  await f.service.onNetworkChanged();
  await f.advance(0);
  assert.equal(f.service.snapshot().connection.status, 'connected');
  assert.equal(f.logins.length, 1);
  assert.equal(f.writes.length, 0);
});

test('a second recognition event after limit and incomplete list retains only the login budget', async t => {
  const f = await fixture(t,wired);
  const s = f.service;
  const observer = s.network.observer;
  observer.wireConnected = false;
  observer.rows = [{ ...wifi, networkId:randomUUID(), networkName:'WIFI-STU 2' }];
  s.deviceHandoff.list = async () => ({ status:'manual',reason:'incomplete' });
  await s.onNetworkChanged();
  await f.advance(0);
  assert.ok(f.journal.some(e => e.code === 'verify-incomplete'));
  const deadline = s.snapshot().deviceLimit.retryAt;
  await f.advance(344);
  observer.rows = [wifi];
  await s.onNetworkChanged();
  assert.equal(s.snapshot().deviceLimit.retryAt,deadline);
  assert.equal(f.hasView(),false);
  f.rows.splice(1,1);
  await f.advance(2656);
  assert.deepEqual(f.logins.map(r => r.elapsed), [0,3000]);
  assert.equal(s.snapshot().connection.status, 'connected');
  assert.equal(f.writes.length,0);
  for (const code of ['handoff-suspended','wifi-rechecking','wifi-rebound','handoff-resumed','handoff-scheduled','handoff-tick']) {
    assert.ok(f.journal.some(e => e.code === code),code);
  }
});

test('a pending check is scoped to the current source and disappears on cancellation', async t => {
  const f = await fixture(t,wired);
  const get = () => f.service.snapshot().network.handoffCheck;
  assert.deepEqual(get(),{ to:'wireless',state:'ready' });
  f.service.setSmartHandoff(false);
  assert.equal(get(),undefined);
  f.service.setSmartHandoff(true);
  assert.deepEqual(get(),{ to:'wireless',state:'checking' });
  f.service.setSmartHandoff(false);
  await tick();
  assert.equal(get(),undefined);
  assert.equal(f.hasView(),false);
  assert.equal(f.writes.length,0);
});

test('cancelled and stale proofs do not suggest manual release on other networks', async t => {
  const cancelled = await fixture(t,wired,{preflightFailures:['cancelled']});
  assert.equal(cancelled.service.snapshot().network.handoffCheck,undefined);
  for (const preflightFailures of [[],['expired']]) {
    const f = await fixture(t,wired,{preflightFailures});
    const { service } = f;
    const get = () => service.snapshot().network.handoffCheck;
    assert.ok(get());
    const original = service.preflight;
    for (const fields of [{ account:'20261234@cm' },{ index:5 },{ address:'192.0.2.81' },
      { signal:new AbortController().signal },{ adapter:'changed' }]) {
      service.preflight = { ...original,...fields };
      assert.equal(get(),undefined);
    }
    service.preflight = original;
    service.suspendNetwork();
    assert.equal(get(),undefined);
  }
});

test('without a wired proof, repeated limit replies retain the explanation and never release a device', async t => {
  const f = await fixture(t,wired,{preflightFailures:['incomplete']});
  await f.switchLink();
  for (const elapsed of [0,3000,7000,15000,30000,60000]) {
    await f.advance(elapsed);
    assert.match(f.service.snapshot().deviceLimit.reason,/原会话未核实，未自动下线/);
    assert.equal(f.writes.length,0);
  }
  assert.equal(f.logins.length,6);
  assert.equal(f.service.snapshot().deviceLimit.phase,'exhausted');
});

test('rechecking the wired preflight on a later guard observation recovers only temporary reads', async t => {
  const f = await fixture(t,wired,{preflightFailures:['loading','route']});
  assert.equal(f.hasView(),false);
  assert.deepEqual(f.service.snapshot().network.handoffCheck,{ to:'wireless',state:'retrying' });
  await f.advance(8999);
  assert.equal(f.enrollments.length,1);
  await f.advance(1);
  assert.equal(f.enrollments.length,2);
  assert.deepEqual(f.service.snapshot().network.handoffCheck,{ to:'wireless',state:'retrying' });
  await f.advance(30000);
  assert.equal(f.enrollments.length,3);
  assert.deepEqual(f.service.snapshot().network.handoffCheck,{ to:'wireless',state:'ready' });
  assert.equal(f.hasView(),true);
  assert.equal(f.logins.length,0);
  assert.equal(f.writes.length,0);
  assert.equal(f.journal.filter(e => e.code === 'preflight-retry').length,2);
  await f.switchLink();
  assert.deepEqual(f.writes,[session(wired).id]);
  assert.deepEqual(f.rows,[...peers,session(wifi)]);
});

test('one delayed overview read recovers a missing device card during renewal', async t => {
  const f = await fixture(t,wired,{incompleteRenewal:true});
  await f.advance(31*60000);
  assert.equal(f.requests.length,3);
  assert.equal(f.enrollments.length,2);
  assert.equal(f.journal.filter(e => e.code==='preflight-ok').length,2);
  assert.equal(f.journal.filter(e => e.code==='preflight-failed').length,0);
  assert.equal(f.writes.length+f.logins.length,0);
});

test('repeated preflight timeouts are bounded and revoked proofs never get short retries', async t => {
  for (const reason of ['read-timeout','expired','identity','peers','route-mismatch','route-bind','incomplete']) {
    const f = await fixture(t,wired,{preflightFailures:Array(4).fill(reason)});
    await f.advance(300000);
    assert.equal(f.enrollments.length,reason === 'read-timeout' ? 3 : 1,reason);
    assert.deepEqual(f.service.snapshot().network.handoffCheck,{ to:'wireless',state:'failed' },reason);
    assert.equal(f.hasView(),false);
    assert.ok(f.journal.some(e => e.code === 'preflight-' + reason),reason);
    assert.equal(f.logins.length,0);
    assert.equal(f.writes.length,0);
  }
});

for (const source of [wired,wifi]) {
  for (const readyAt of [850,4000,20000]) {
    test(source.type + ' handoff waits for the device route for ' + readyAt + ' ms without a second write', async t => {
      const f = await fixture(t,source,{readyAt});
      await f.switchLink();
      await f.advance(readyAt - 1);
      assert.equal(f.writes.length,0);
      assert.equal(f.logins.length,1);
      await f.advance(1);
      await f.service.onNetworkChanged({routeOnly:true});
      await f.advance(200);
      assert.deepEqual(f.writes,[session(source).id]);
      assert.equal(f.logins.length,2);
      assert.deepEqual(f.rows,[...peers,session(f.target)]);
      assert.equal(f.service.snapshot().connection.monitoring,true);
    });
  }
  test(source.type + ' temporary read failure can recover on a timer alone', async t => {
    const f = await fixture(t,source,{readyAt:4000,retryReason:'read-timeout'});
    await f.switchLink();
    await f.advance(7000);
    assert.equal(f.writes.length,1);
    assert.equal(f.logins.length,2);
    assert.equal(f.service.snapshot().connection.monitoring,true);
  });
  test(source.type + ' does not hold the credential retry budget forever on a missing management route', async t => {
    const f = await fixture(t,source,{readyAt:Infinity});
    await f.switchLink();
    await f.advance(29000);
    assert.equal(f.logins.length,1);
    await f.advance(145000);
    assert.equal(f.logins.length,6);
    assert.equal(f.writes.length,0);
    assert.equal(f.hasView(),false);
    assert.equal(f.service.snapshot().deviceLimit.phase,'exhausted');
  });
  test(source.type + ' maintains a single preflight every 30 minutes while guarded', async t => {
    const f = await fixture(t,source);
    await f.advance(77*60000);
    assert.equal(f.enrollments.length,3);
    assert.equal(f.requests.length,3);
    assert.equal(f.writes.length,0);
    assert.equal(f.logins.length,0);
    assert.equal(f.journal.filter(e => e.code === 'guard-active').length,1);
    assert.equal(f.journal.filter(e => e.code === 'preflight-ok').length,3);
    assert.equal(f.journal.length,6, 'only the initial portal, session, guard and three preflights are recorded');
    await f.switchLink();
    assert.equal(f.writes.length,1);
    assert.deepEqual(f.rows,[...peers,session(f.target)]);
  });
  test('packaged ' + source.type + ' preflight verifies the portal, releases once and immediately guards the target', async t => {
    const f = await fixture(t,source,{ incomplete:true });
    assert.deepEqual(f.requests,[source.type,source.type]);
    assert.deepEqual(f.enrollments,[source.type]);
    assert.ok(f.service.snapshot().network.handoffReady[f.target.type]);
    assert.deepEqual(f.service.snapshot().network.handoffCheck,{ to:f.target.type,state:'ready' });
    await f.switchLink();
    const login = { method:'login', medium:f.target.type, elapsed:0 };
    assert.deepEqual(f.logins,[login,login]);
    assert.deepEqual(f.writes,[session(source).id]);
    assert.deepEqual(f.rows,[...peers,session(f.target)]);
    assert.deepEqual(f.events.filter(e => ['limit','released','recovered'].includes(e)),['limit','released','recovered']);
    const ordered = f.journal.filter(e => /^(login-|release-|guard-active)/.test(e.code));
    assert.deepEqual(ordered.map(e => e.code), ['login-existing','guard-active','login-submit','login-limit',
      'release-start','release-released','login-submit','login-success','guard-active']);
    assert.ok(ordered.slice(2).every(e => e.medium === f.target.type));
    const snapshot = f.service.snapshot();
    assert.equal(snapshot.network.activeMedium,f.target.type);
    assert.equal(snapshot.connection.monitoring,true);
    assert.equal(snapshot.connection.status,'connected');
    assert.equal(snapshot.deviceLimit,undefined);
    assert.deepEqual(f.enrollments,[source.type,f.target.type]);
    assert.ok(snapshot.network.handoffReady[source.type]);
    assert.deepEqual(snapshot.network.handoffCheck,{ to:source.type,state:'ready' });
  });

  test('packaged ' + source.type + ' rejects a mismatched success-page MAC before opening the device UI', async t => {
    const f = await fixture(t,source,{ mismatch:true });
    assert.ok(f.events.includes('portal-incomplete'));
    assert.deepEqual(f.service.snapshot().network.handoffCheck,{ to:f.target.type,state:'failed' });
    await f.switchLink();
    assert.equal(f.service.snapshot().network.handoffCheck,undefined);
    assert.deepEqual(f.enrollments,[]);
    assert.deepEqual(f.writes,[]);
    assert.equal(f.logins.length,1);
    assert.equal(f.service.snapshot().deviceLimit.phase,'waiting');
  });
}

test('a transient loss of the pinned portal route during verification keeps the same handoff', async t => {
  const f = await fixture(t,wired,{ readyAt:3000 });
  await f.switchLink();
  const observer = f.service.network.observer;
  const route = observer.route;
  observer.route = async () => null;
  await f.advance(850);
  assert.equal(f.service.snapshot().deviceLimit.phase,'verifying');
  assert.equal(f.hasView(),true);
  assert.equal(f.logins.length,1);
  assert.deepEqual(f.writes,[]);
  observer.route = route;
  await f.advance(2150);
  assert.deepEqual(f.writes,[session(wired).id]);
  assert.equal(f.logins.length,2);
  assert.deepEqual(f.rows,[...peers,session(wifi)]);
  assert.equal(f.service.snapshot().deviceLimit,undefined);
});

test('disabling smart handoff ends the pending verification immediately without a fresh login budget', async t => {
  const f = await fixture(t,wired,{ readyAt:Infinity });
  await f.switchLink();
  await f.advance(15500);
  assert.equal(f.service.snapshot().deviceLimit.phase,'verifying');
  f.service.setSmartHandoff(false);
  assert.equal(f.hasView(),false);
  assert.notEqual(f.service.snapshot().deviceLimit.phase,'verifying');
  await f.advance(13000);
  assert.equal(f.service.snapshot().deviceLimit.phase,'waiting');
  assert.ok(f.service.snapshot().deviceLimit.canAssist);
  await f.advance(150000);
  assert.equal(f.logins.length,6);
  assert.deepEqual(f.writes,[]);
  assert.deepEqual(f.rows,[peers[0],session(wired),peers[1]]);
  assert.equal(f.service.snapshot().deviceLimit.phase,'exhausted');
});

test('a route event during an active list read cannot force a second immediate verification', async t => {
  const f = await fixture(t,wired,{ readyAt:3000 });
  await f.switchLink();
  const provider = f.service.deviceHandoff;
  const list = provider.list;
  let reads = 0, resume;
  const pending = new Promise(resolve => { resume = resolve; });
  provider.list = async (...args) => {
    if (++reads === 1) await pending;
    return list(...args);
  };
  const check = f.advance(850);
  await tick();
  try {
    assert.equal(reads,1);
    await f.service.onNetworkChanged({ routeOnly:true });
    await f.advance(0);
  } finally {
    resume();
    await check;
  }
  await f.advance(0);
  assert.equal(reads,1);
  assert.deepEqual(f.writes,[]);
  assert.equal(f.logins.length,1);
  await f.advance(2150);
  assert.deepEqual(f.writes,[session(wired).id]);
  assert.deepEqual(f.rows,[...peers,session(wifi)]);
});

test('disabling packaged handoff revokes the old proof, re-enabling must re-read the portal', async t => {
  const f = await fixture(t,wired);
  assert.ok(f.service.snapshot().network.handoffReady.wireless);
  f.service.setSmartHandoff(false);
  assert.equal(f.hasView(),false);
  assert.equal(f.service.snapshot().network.handoffReady.wireless,false);
  f.service.setSmartHandoff(true);
  await tick();
  assert.deepEqual(f.requests,['wired','wired']);
  assert.deepEqual(f.enrollments,['wired','wired']);
  assert.equal(f.hasView(),true);
  assert.ok(f.service.snapshot().network.handoffReady.wireless);
  f.service.setSmartHandoff(false);
  await f.switchLink();
  assert.deepEqual(f.writes,[]);
  assert.deepEqual(f.rows,[peers[0],session(wired),peers[1]]);
  assert.equal(f.service.snapshot().deviceLimit.phase,'waiting');
});
