'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, record, wired, wifi } = require('./handoff-fixture.cjs');
const { CampusError } = require('../electron/transport.cjs');

const start = Date.parse('2026-12-17T23:03:07+08:00');
const free = { ...wifi, label:'CDUTYB-WEB', ssid:'CDUTYB-WEB' };

// Exercise real discovery on a pinned, in-memory transport. Only the GET
// redirect loses its parameters. The fixture records every submitted POST.
function campus(t, options = {}) {
  const f = fixture(t, { start, adapter:true, ...options });
  const original = f.service.network.request;
  const checks = [];
  f.service.network.request = async (url, opts) => {
    if (url.pathname === '/' && (f.observer.rows.includes(free) ||
        (f.testWired && opts.localAddress === wired.addresses[0]))) {
      checks.push(f.now());
      if (f.failure === 'TIMEOUT') throw new CampusError('timeout', 'TIMEOUT');
      if (f.failure === 'unknown') return '<html>unrecognized</html>';
      if (f.failure === 'missing' || (f.failure === 'preflight' && checks.length % 2 === 0)) {
        opts.onResponse({ status:302, location:'/eportal/index.jsp', setCookies:[] });
        return '';
      }
    }
    return original(url, opts);
  };
  f.checks = checks;
  return f;
}

test('duplicate Windows route notifications cannot wake a quiet startup, a changed network can', async t => {
  const f = campus(t, { source:free, online:false });
  f.service.networkPreferences.records.push(record(free));
  f.failure = 'missing';
  await f.service.initialize();
  await f.advance(10000);
  assert.equal(f.service.snapshot().quietReason, 'free-parameters');
  const before = f.checks.length;
  for (let i = 0; i < 8; i++) {
    await f.advance(3000);
    await f.service.onNetworkChanged({ routeOnly:true });
  }
  assert.equal(f.checks.length, before);
  f.portal.reject = null;
  await f.attach(wired);
  assert.equal(f.posts.length, 1);
  assert.equal(f.posts[0].ip, wired.addresses[0]);
  assert.equal(f.service.snapshot().connection.status, 'connected');
  assert.equal(f.service.snapshot().quietReason, undefined);
});

test('an early second status observation replaces a pending fast timer with the quiet interval', async t => {
  const f = campus(t, { source:free });
  f.service.networkPreferences.records.push(record(free));
  await f.service.initialize();
  f.failure = 'missing';
  await f.service.monitorTick();
  await f.service.refreshForegroundStatus();
  assert.equal(f.service.snapshot().quietReason, 'free-parameters');
  const before = f.checks.length;
  await f.advance(299999);
  assert.equal(f.checks.length, before);
  await f.advance(1);
  assert.equal(f.checks.length, before + 1);
});

test('daytime and disabled quiet hours preserve ordinary free network recovery', async t => {
  for (const enabled of [true, false]) {
    const f = campus(t, { start:enabled ? start - 3600000 : start });
    f.service.preferences.value.quiet.enabled = enabled;
    await f.service.initialize();
    f.failure = 'missing';
    await f.attach(free);
    await f.advance(10000);
    assert.ok(f.checks.length >= 2);
    assert.notEqual(f.service.snapshot().recovery, 'quiet');
    assert.equal(f.service.snapshot().quietReason, undefined);
    assert.equal(f.posts.length, 0);
  }
});

for (const remembered of [false, true]) {
  test('two consecutive free portal failures throttle one check to five minutes, remembered=' + remembered, async t => {
    const f = campus(t);
    if (remembered) f.service.networkPreferences.records.push(record(free));
    await f.service.initialize();
    f.failure = 'missing';
    await f.attach(free);
    assert.equal(f.service.lastStatusError, 'PORTAL_PARAMETERS');
    assert.notEqual(f.service.snapshot().recovery, 'quiet');
    await f.advance(10000);
    assert.equal(f.checks.length, 2);
    assert.equal(f.service.snapshot().recovery, 'quiet');
    assert.equal(f.service.snapshot().quietReason, 'free-parameters');
    assert.equal(f.service.wifiPolicy().quiet, true);
    assert.equal(f.service.monitorDelay(), 300000);
    await f.advance(299999 - (f.now() - f.checks[1]));
    assert.equal(f.checks.length, 2);
    await f.advance(1);
    assert.equal(f.checks.length, 3);
    assert.equal(f.posts.length, 0);
    f.failure = null;
    f.portal.reject = null;
    await f.advance(300000);
    assert.equal(f.posts.length, 1);
    assert.equal(f.service.snapshot().connection.monitoring, true);
    assert.equal(f.service.snapshot().quietReason, undefined);
    assert.equal(f.service.monitorDelay(), 3000);
  });
}

test('75 minutes on a remembered free network with no parameters keep just one five-minute timer', async t => {
  const f = campus(t);
  f.service.networkPreferences.records.push(record(free));
  const events = [];
  f.service.on('guard-event', (code,medium) => events.push({code,medium}));
  await f.service.initialize();
  f.failure = 'missing';
  await f.attach(free);
  await f.advance(75 * 60000);
  assert.equal(f.checks.length,16);
  assert.equal(f.posts.length,0);
  assert.ok(f.checks.slice(2).every((at,i) => at - f.checks[i + 1] === 300000));
  assert.equal(events.filter(e => e.code === 'quiet-enter' && e.medium === 'free').length,1);
  assert.equal(events.filter(e => e.code === 'quiet-exit').length,0);
  assert.equal(events.filter(e => e.code === 'portal-parameters').length,16);
  assert.equal(f.service.snapshot().quietReason,'free-parameters');
  await f.attach(wired);
  assert.equal(f.service.snapshot().connection.monitoring,true);
  assert.equal(events.filter(e => e.code === 'quiet-exit').length,1);
});

test('a timeout breaks the missing-parameter streak, a usable page retains manual sign-in', async t => {
  const f = campus(t, { source:free, online:false });
  f.service.saveSettings({ autoConnect:false, autoReconnect:false });
  f.failure = 'missing';
  await f.service.initialize();
  for (const failure of ['TIMEOUT', 'missing', 'missing', null]) {
    f.failure = failure;
    await f.service.refreshForegroundStatus();
    const s = f.service.snapshot();
    const quiet = f.checks.length === 4;
    assert.equal(s.recovery === 'quiet', quiet);
    assert.equal(s.quietReason, quiet ? 'free-parameters' : undefined);
  }
  assert.equal(f.service.snapshot().connection.status, 'idle');
  assert.equal(f.service.network.current.portalVerified, true);
  assert.equal(f.posts.length, 0);
});

test('missing parameters during login discovery never count as dispatched login failures', async t => {
  const f = campus(t, { source:free });
  f.service.networkPreferences.records.push(record(free));
  await f.service.initialize();
  f.checks.length = 0;
  f.failure = 'preflight';
  f.portal.online.clear();
  for (let i = 0; i < 3; i++) await f.service.monitorTick();
  assert.equal(f.checks.length, 6);
  assert.equal(f.posts.length, 0);
  assert.equal(f.service.loginFailures, 0);
  assert.equal(f.service.snapshot().connection.reconnectPaused, false);
  assert.equal(f.service.snapshot().quietReason, 'free-parameters');
  assert.equal(f.service.monitorDelay(), 300000);
  f.failure = null;
  f.portal.reject = null;
  await f.service.monitorTick();
  assert.equal(f.posts.length, 1);
  assert.equal(f.service.snapshot().connection.status, 'connected');
  assert.equal(f.service.snapshot().quietReason, undefined);
});

test('a retained wireless guard retries wired discovery without charging missing parameters as login failures', async t => {
  const f = campus(t, { source:wifi });
  await f.service.initialize();
  f.testWired = true;
  f.failure = 'preflight';
  await f.attach(wired, wifi);
  await f.advance(60000);
  assert.equal(f.checks.length, 6);
  assert.equal(f.posts.length, 0);
  assert.equal(f.service.wiredFailures, 0);
  assert.equal(f.service.snapshot().network.activeMedium, 'wireless');
  f.failure = null;
  f.portal.reject = null;
  await f.advance(30000);
  assert.equal(f.posts.length, 1);
  assert.equal(f.service.snapshot().network.activeMedium, 'wired');
});

async function exhausted(t) {
  const f = campus(t);
  await f.service.initialize();
  await f.attach(wifi);
  await f.advance(115000);
  assert.equal(f.service.snapshot().deviceLimit.phase, 'exhausted');
  assert.equal(f.posts.length, 6);
  f.portal.online.clear();
  f.failure = 'missing';
  await f.attach(free);
  assert.equal(f.service.handoff.wait.suspended, true);
  return f;
}

test('a different wireless network cannot replenish an exhausted budget during a brief loss', async t => {
  const f = await exhausted(t);
  await f.advance(10000);
  assert.equal(f.service.snapshot().quietReason, 'free-parameters');
  f.failure = null;
  await f.advance(289999);
  await f.attach(wifi);
  await f.advance(300000);
  assert.equal(f.service.snapshot().deviceLimit.phase, 'exhausted');
  assert.equal(f.posts.length, 6);
});

test('repeated route notifications leave suspended-task checks read-only and at low frequency', async t => {
  const f = await exhausted(t);
  await f.advance(10000);
  for (let i = 0; i < 8; i++) {
    await f.advance(3000);
    await f.service.onNetworkChanged({ routeOnly:true });
  }
  assert.equal(f.checks.length, 2);
  assert.equal(f.posts.length, 6);
  assert.equal(f.service.handoff.wait.attempts, 5);
});

test('an unrecognizable portal cannot freeze a suspended task or replay a previous release', async t => {
  let releases = 0;
  const handoffProvider = {
    verified:{ wireless:true },
    mac:scope => '02000000000' + scope.adapter.index,
    async list() {
      return { complete:true, account:'20261234@ct', sessions:[
        { id:'fixture', mac:'020000000003', ip:wired.addresses[0], startedAt:'12-17 19:23:12' },
      ] };
    },
    async releaseOne() { releases++; return { dispatch:'unknown' }; },
  };
  const f = campus(t, { handoffProvider });
  await f.service.initialize();
  await f.advance(0);
  await f.attach(wifi);
  await f.advance(0);
  assert.equal(releases, 1);
  assert.equal(f.service.snapshot().deviceLimit.phase, 'uncertain');
  f.failure = 'unknown';
  await f.attach(free);
  await f.advance(310000);
  assert.equal(f.service.handoff.wait, null);
  assert.equal(f.posts.length, 1);
  await f.attach(wired);
  await f.advance(0);
  await f.attach(wifi);
  await f.advance(10000);
  assert.equal(releases, 1);
});

test('a reachable free login page on a suspended task never authorizes another POST', async t => {
  const f = await exhausted(t);
  f.failure = null;
  await f.advance(610000);
  assert.equal(f.service.snapshot().recovery, 'idle');
  assert.equal(f.service.handoff.wait.attempts, 5);
  assert.ok(f.checks.length >= 3 && f.checks.length <= 4);
  assert.equal(f.posts.length, 6);
});

test('stale handoff on unusable free Wi-Fi expires only on fresh evidence, then recovers after eight hours', async t => {
  const f = await exhausted(t);
  const begin = f.now();
  await f.advance(10000);
  assert.equal(f.checks.length, 2);
  assert.equal(f.service.snapshot().quietReason, 'free-parameters');
  await f.advance(299999 - (f.now() - f.checks[1]));
  assert.ok(f.service.handoff.wait);
  await f.advance(1);
  assert.equal(f.service.handoff.wait, null);
  assert.equal(f.service.handoff.source, null);
  assert.equal(f.checks.length, 3);
  await f.advance(8 * 3600000 - (f.now() - begin));
  assert.equal(f.posts.length, 6);
  const wake = Date.parse('2026-12-18T06:30:00+08:00');
  const night = f.checks.filter(at => at < wake);
  assert.equal(night.length, 1 + Math.ceil((wake - night[1]) / 300000));
  assert.ok(night.slice(2).every((at, i) => at === night[i + 1] + 300000));
  assert.ok(f.checks.at(-1) - f.checks.at(-2) < 300000);
  f.portal.reject = null;
  await f.attach(wired);
  assert.equal(f.posts.length, 7);
  assert.equal(f.posts.at(-1).ip, wired.addresses[0]);
  assert.equal(f.service.snapshot().connection.monitoring, true);
  assert.equal(f.service.snapshot().quietReason, undefined);
});

test('a cable event without a subsequent Windows address snapshot triggers a local refresh', async t => {
  const f = campus(t, { source:wifi });
  let refreshes = 0;
  let changed;
  f.observer.refresh = () => {
    refreshes++;
    changed = f.attach(wired, wifi);
  };
  await f.service.initialize();
  f.portal.reject = null;
  f.observer.wireConnected = true;
  await f.service.onNetworkChanged();
  await f.advance(29999);
  assert.equal(refreshes, 0);
  assert.equal(f.posts.length, 0);
  await f.advance(270001);
  await changed;
  assert.equal(refreshes, 1);
  assert.equal(f.posts.length, 1);
  assert.equal(f.posts[0].ip, wired.addresses[0]);
  assert.equal(f.service.startupRefreshTimer, null);
});
