'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const vm = require('node:vm');
const { defaultProfile } = require('../electron/profiles.cjs');
const { SELF_SERVICE_URL } = require('../electron/device-view.cjs');

// Exercise the real read filter, request lifecycle and waits without starting
// Electron. The synthetic browser only accepts the two roster navigations.
const source = require.resolve('../electron/device-inspector.cjs');
const load = createRequire(source);
const script = new vm.Script(fs.readFileSync(source, 'utf8'));
const info = new URL('/eportal/InterFace.do?method=getOnlineUserInfo', defaultProfile.homepage).href;
const success = new URL('/eportal/success.jsp', defaultProfile.homepage).href;
const entry = new URL('module/userself/web/portal_business_detail.jsf?callBack=portal_business_detail&index=3', SELF_SERVICE_URL).href;
const list = new URL('mock/portal_onlinedevice_list.jsf', SELF_SERVICE_URL).href;

async function read(change, failure) {
  const events = [], pauses = [];
  const preflight = change.startsWith('bound-');
  const lifecycle = [];
  let retained, direct = false;
  let before, completed, failed, reads = 0, inspections = 0, destroyed = false, extras = 0, visits = 0;
  const controller = new AbortController();
  const adapter = { index:4, type:'wired', networkId:'fixture', addresses:['192.0.2.4'] };
  const scope = { adapter, pinned:true, signal:controller.signal, localAddress:adapter.addresses[0] };
  const observer = { route:async () => change === 'route' ? null :
    change === 'route-mismatch' ? { ...adapter, index:5 } : adapter };
  if (preflight) observer.routeDetail = async (host,index) => {
    if (index === undefined) return { row:null, reason:'virtual' };
    assert.equal(index,adapter.index);
    if (change === 'bound-wrong' || (direct && change === 'bound-changed')) return { row:{ ...adapter,index:8 } };
    return { row:adapter, reason:'ready' };
  };
  const send = (url, resourceType, id) => {
    let allowed = false;
    before({ url, method:'GET', resourceType, id }, reply => { allowed = !reply.cancel; });
    if (!allowed) throw Error('unexpected read');
    const affected = change === 'info' ? url === info : url === list && reads === 2;
    if (failure && affected) {
      const notify = failure.completed ? completed : failed;
      notify({ id, ...failure.event });
    } else if (url !== list || !['pending','late-get','cancelled'].includes(change) || reads > 1) {
      completed({ id, statusCode:url === list && change === 'expired' ? 401 : 200, error:'net::OK' });
    }
  };
  const frame = {
    url:list,
    reload() { send(list, 'subFrame', ++reads); return true; },
    async executeJavaScript(code) {
      const loading = change === 'loading' || (change === 'late-document' && reads === 2 && extras < 2) ||
        (change === 'bound-slow' && reads === 2 && extras < 8);
      const document = { readyState:loading ? 'interactive' : 'complete', querySelectorAll:() => [] };
      return vm.runInNewContext(code, { document, performance:{ timeOrigin:change === 'stale' ? 1 : reads } });
    },
  };
  const isolated = {
    webRequest:{ onCompleted:fn => { completed = fn; }, onErrorOccurred:fn => { failed = fn; },
      onBeforeRequest:fn => { before = fn; } },
    setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, on() {},
    async setProxy({mode}) {
      if (!preflight) return;
      lifecycle.push(mode);
      direct = mode === 'direct';
      if (change === 'bound-abort') controller.abort();
    },
    async resolveProxy(origin) {
      lifecycle.push('verify ' + origin);
      return change === 'bound-stuck' ? 'PROXY 127.0.0.1:1' : 'DIRECT';
    },
    async closeAllConnections() {
      lifecycle.push('drain');
      if (change === 'bound-drain') throw Error('cannot close old connections');
    },
    async clearStorageData() { lifecycle.push('clear'); },
  };
  class BrowserWindow {
    webContents = {
      getURL:() => reads ? entry : success,
      mainFrame:{ frames:[frame] }, setWindowOpenHandler() {}, on() {},
      executeJavaScriptInIsolatedWorld:async () => {
        visits++;
        if (change === 'late-control' && visits === 1) return 'missing';
        if (change === 'ambiguous-control') return false;
        send(entry, 'mainFrame', 11);
        send(list, 'subFrame', ++reads);
        return true;
      },
    };
    loadURL() { send(info, 'xhr', 10); return Promise.resolve(); }
    isDestroyed() { return destroyed; }
    destroy() { destroyed = true; }
  }
  const delay = async ms => {
    pauses.push(ms);
    if (ms !== 200) return;
    extras++;
    if (change === 'late-get' && extras === 2) completed({ id:1, statusCode:200 });
    if (change === 'cancelled') controller.abort();
  };
  const roster = { sessions:[{}], same:() => change !== 'peers', belongsTo:() => change !== 'identity' };
  const dependencies = {
    electron:{ BrowserWindow, session:{ fromPartition:() => isolated } },
    './device-channel.cjs':{ ...load('./device-channel.cjs'), bindViewer:async (session, address, live) => {
      assert.equal(session,isolated);
      assert.equal(address,scope.localAddress);
      assert.ok(live());
      lifecycle.push('bind');
      if (change === 'bound-failed') throw Error('bind failed');
      return () => {
        let blocked;
        before({ url:list, method:'GET', resourceType:'subFrame' }, r => { blocked = r.cancel; });
        lifecycle.push(blocked ? 'disconnect' : 'leak');
      };
    } },
    'node:timers/promises':{ setTimeout:delay },
    './device-binding.cjs':{ inspectFrame:async () => {
      inspections++;
      return change === 'incomplete' && inspections === 2 ? null : roster;
    } },
  };
  const module = { exports:{} };
  script.runInNewContext({ module, URL, URLSearchParams, setTimeout, clearTimeout, require:id => dependencies[id] ?? load(id) });
  const sessions = await module.exports.openDeviceList({ observer, scope, preflight, current:() => !controller.signal.aborted,
    account:'mock', count:1, onFailure:reason => events.push(reason) }, preflight ? context => {
    if (context.window || context.verifyRoute || context.state.enrolling) return false;
    lifecycle.push('retain');
    retained = context;
    return true;
  } : undefined);
  if (retained) {
    controller.abort();
    assert.equal(destroyed,false);
    assert.equal(retained.listFrame(),frame);
    await retained.dispose();
  }
  return { sessions, events, pauses, reads, inspections, destroyed, extras, visits, lifecycle };
}

for (const change of ['bound-ready','bound-slow']) {
  test('enrolment releases the source channel before retaining the same page / ' + change,async () => {
    const r = await read(change);
    assert.deepEqual(r.sessions,[{}]);
    assert.deepEqual(r.events,[]);
    assert.equal(r.inspections,2);
    assert.equal(r.reads,2);
    assert.equal(r.extras,change === 'bound-slow' ? 8 : 0);
    assert.deepEqual(r.lifecycle,['bind','disconnect','drain','direct',
      ...[defaultProfile.homepage,SELF_SERVICE_URL].map(u=>'verify '+new URL(u).origin+'/'),'retain','drain','clear']);
  });
}

for (const [change,reason] of Object.entries({
  wrong:'route-mismatch',changed:'route-mismatch',stuck:'route-bind',drain:'route-bind',failed:'route-bind',abort:'cancelled',
})) test('no retained view on a source channel failure / ' + change,async () => {
  const r = await read('bound-'+change);
  assert.equal(r.sessions,null);
  assert.deepEqual(r.events,[reason]);
  assert.ok(!r.lifecycle.includes('retain') && !r.lifecycle.includes('leak'));
  assert.equal(r.reads,['wrong','failed'].includes(change) ? 0 : 2);
  if (change==='wrong') assert.equal(r.lifecycle.length,0);
});

test('ready pages advance early, missing controls get one more check and ambiguous controls never open', async () => {
  const fast = await read('ready');
  assert.deepEqual(fast.pauses,[600,1200,1700]);
  assert.equal(fast.visits,1);
  assert.equal(fast.inspections,2);
  const late = await read('late-control');
  assert.deepEqual(late.pauses,[600,1700,1200,1700]);
  assert.equal(late.visits,2);
  assert.equal(late.reads,2);
  assert.equal(late.inspections,2);
  const ambiguous = await read('ambiguous-control');
  assert.equal(ambiguous.visits,1);
  assert.equal(ambiguous.reads,0);
  assert.deepEqual(ambiguous.events,['incomplete']);
});

for (const change of ['200 + net::OK','late-get','late-document']) {
  test('preflight waits for the same navigation and reads exactly twice / ' + change, async () => {
    const result = await read(change);
    assert.deepEqual(result.sessions, [{}]);
    assert.deepEqual(result.events, []);
    assert.equal(result.reads, 2);
    assert.equal(result.inspections, 2);
    assert.equal(result.extras, change.startsWith('late-') ? 2 : 0);
    assert.ok(result.destroyed);
  });
}

const failures = [
  { completed:true, event:{ statusCode:403, error:'net::OK' }, reason:'expired' },
  { completed:true, event:{ statusCode:500, error:'net::OK' }, reason:'incomplete' },
  { completed:true, event:{ statusCode:200, error:'net::ERR_FAILED' }, reason:'incomplete' },
  { completed:true, event:{ error:'net::OK' }, reason:'incomplete' },
  { completed:false, event:{ error:'net::ERR_CONNECTION_TIMED_OUT' }, reason:'read-timeout' },
  { completed:false, event:{ error:'net::ERR_FAILED' }, reason:'incomplete' },
  { completed:false, event:{ statusCode:200, error:'net::OK' }, reason:'incomplete' },
];
for (const stage of ['info','refresh']) {
  for (const failure of failures) {
    const callback = failure.completed ? 'onCompleted' : 'onErrorOccurred';
    test('preflight rejects ' + stage + ' / ' + callback + ' ' + JSON.stringify(failure.event), async () => {
      const result = await read(stage, failure);
      assert.equal(result.sessions, null);
      assert.deepEqual(result.events, [failure.reason]);
      assert.equal(result.reads, stage === 'info' ? 0 : 2);
      assert.equal(result.inspections, stage === 'info' ? 0 : 1);
      assert.ok(result.destroyed);
    });
  }
}

for (const reason of ['loading','pending','expired','route','route-mismatch','identity','peers','stale','incomplete','cancelled']) {
  test('a preflight failure cannot install a roster / ' + reason, async () => {
    const result = await read(reason);
    assert.equal(result.sessions, null);
    assert.deepEqual(result.events, [reason === 'pending' ? 'read-timeout' : reason === 'stale' ? 'incomplete' : reason]);
    assert.ok(result.reads <= 2 && result.extras <= 5);
    if (['pending','loading','cancelled','expired'].includes(reason)) {
      assert.equal(result.reads, 1);
      assert.equal(result.inspections, 0);
    }
    if (['incomplete','peers','identity'].includes(reason)) assert.equal(result.extras, 0);
  });
}
