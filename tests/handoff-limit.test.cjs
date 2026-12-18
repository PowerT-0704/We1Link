'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { defaultProfile } = require('../electron/profiles.cjs');
const { fixture, wired, wifi, usb } = require('./handoff-fixture.cjs');

async function unplug(t, options) {
  const f = fixture(t, options);
  await f.service.initialize();
  assert.equal(f.service.snapshot().connection.monitoring, true);
  await f.attach(wifi);
  await f.advance(0);
  assert.deepEqual(f.posts, [{ medium:'wireless', at:0, ip:wifi.addresses[0] }]);
  return f;
}

function guarded(service, medium) {
  const snapshot = service.snapshot();
  assert.equal(snapshot.network.activeMedium, medium);
  assert.equal(snapshot.connection.status, 'connected');
  assert.equal(snapshot.connection.reconnectPaused, false);
  assert.equal(snapshot.connection.monitoring, true);
  assert.equal(snapshot.deviceLimit, undefined);
}

test('a rejected Wi-Fi handoff and cable return at +43 s restore the old wired session without another POST', async t => {
  const { service, posts, attach, advance } = await unplug(t);
  await advance(43000);
  assert.deepEqual(posts.map(p => p.at), [0,3000,10000,25000]);
  await attach(wired,wifi);
  guarded(service, 'wired');
  await advance(60000);
  assert.deepEqual(posts.map(p => p.medium), ['wireless','wireless','wireless','wireless']);
});

for (const firstWifi of [false,true]) {
  test('handoff waits 3 s before retrying on the verified Wi-Fi interface, first Wi-Fi=' + firstWifi, async t => {
    const { service, portal, reads, posts, now, advance } = await unplug(t, { firstWifi });
    const pending = service.snapshot();
    assert.equal(pending.connection.reconnectPaused, false);
    assert.equal(pending.deviceLimit.medium, 'wireless');
    assert.equal(pending.deviceLimit.attempts, 0);
    assert.equal(pending.deviceLimit.maxAttempts, 5);
    assert.equal(pending.deviceLimit.active, true);
    assert.equal(pending.deviceLimit.retryAt, now() + 3000);
    assert.equal(pending.deviceLimit.phase, 'waiting');
    await advance(1000);
    await service.monitorTick();
    await service.refreshForegroundStatus();
    await service.onNetworkChanged({ routeOnly:true });
    assert.equal(service.wifiPolicy().failed, '');
    await advance(1999);
    assert.equal(posts.length, 1);
    portal.reject = null;
    await advance(1);
    assert.deepEqual(posts[1], { medium:'wireless', at:3000, ip:wifi.addresses[0] });
    assert.ok(reads.some(r => r.medium === 'wireless' && r.at === 3000));
    guarded(service, 'wireless');
    await advance(180000);
    assert.equal(posts.length, 2);
  });
}

test('real Ruijie login over an in-memory transport classifies a handoff limit and retries exactly once', async t => {
  const { service, portal, posts, advance } = await unplug(t, { adapter:true });
  portal.reject = null;
  await advance(30000);
  assert.deepEqual(posts.map(p => p.at), [0,3000]);
  guarded(service, 'wireless');
});

test('handoff diagnostics retain only the allowlisted refusal category and no portal response', async t => {
  const { buildDiagnosticsReport } = require('../electron/diagnostics-export.cjs');
  const { service } = await unplug(t, { adapter:true });
  const snapshot = service.snapshot();
  const rejected = logs => logs.find(row => row.details?.code === 'AUTH_REJECTED').details;
  const report = () => JSON.parse(buildDiagnosticsReport(snapshot, { interfaces:{} })).logs;
  assert.equal(rejected(snapshot.logs).reason, 'device-limit');
  assert.deepEqual(rejected(snapshot.logs).requests, []);
  assert.equal(rejected(report()).reason, 'device-limit');
  assert.doesNotMatch(JSON.stringify(report()), /mock-only|账号已达到同时在线上限|index\.jsp\?mac=fixture/);
  rejected(snapshot.logs).reason = 'unsanitized portal data';
  assert.equal(rejected(report()).reason, undefined);
});

test('3/7/15/30/60 s backoff exhausts the shared budget, retains read-only checks and accepts a valid cable', async t => {
  const { service, portal, posts, reads, attach, advance } = await unplug(t);
  for (const [i, delay] of [3000,7000,15000,30000,60000].entries()) {
    await advance(delay - 1);
    assert.equal(posts.length, 1 + i);
    await advance(1);
    assert.equal(service.snapshot().deviceLimit.attempts, i + 1);
  }
  assert.deepEqual(posts.map(p => p.at), [0,3000,10000,25000,55000,115000]);
  assert.equal(service.snapshot().deviceLimit.phase, 'exhausted');
  assert.equal(service.snapshot().deviceLimit.retryAt, null);
  assert.equal(service.snapshot().connection.reconnectPaused, false);
  reads.length = 0;
  await advance(59999);
  assert.equal(reads.length, 0);
  await advance(1);
  assert.equal(reads.length, 1);
  portal.online.clear();
  await attach(wired,wifi);
  await advance(60000);
  assert.equal(posts.length, 6);
  // The wired foreground reader coalesces repeated checks within one second.
  await advance(1500);
  portal.online.add('wired');
  await service.refreshForegroundStatus();
  guarded(service, 'wired');
  assert.equal(posts.length, 6);
});

test('a browser-authenticated session cancels the Wi-Fi handoff without sending credentials', async t => {
  const { service, portal, posts, advance } = await unplug(t, { firstWifi:true });
  portal.online.add('wireless');
  await advance(30000);
  guarded(service, 'wireless');
  assert.equal(posts.length, 1);
});

test('the Wi-Fi chooser stays on the limited network through temporary loss of association', async t => {
  const { service, posts, attach, advance, portal } = await unplug(t);
  await attach();
  await advance(2000);
  assert.deepEqual(service.wifiPolicy().candidates, ['WIFI-STU']);
  await attach(wifi);
  assert.equal(posts.length, 1);
  portal.reject = null;
  await advance(21000);
  guarded(service, 'wireless');
  assert.equal(posts.length, 2);
  assert.ok(service.wifiPolicy().candidates.includes('CDUTYB-WEB'));
});

test('toggling a wireless preference on a guarded wired session preserves its handoff origin', async t => {
  const { service, attach, advance, posts } = fixture(t);
  await service.initialize();
  service.setWifiPreference('dorm');
  await attach(wifi);
  await advance(0);
  assert.equal(posts.length, 1);
  assert.equal(service.snapshot().deviceLimit?.phase, 'waiting');
});

test('wired return can consume one early attempt, repeated cable and resume events cannot reset the budget', async t => {
  const { service, portal, posts, attach, advance } = await unplug(t);
  portal.online.clear();
  await attach(wired,wifi);
  assert.equal(posts.length, 2);
  assert.equal(posts[1].ip, wired.addresses[0]);
  await attach(wifi);
  await advance(6999);
  await attach(wired,wifi);
  service.suspendNetwork();
  await service.resumeNetwork();
  assert.deepEqual(posts.map(p => p.at), [0,0]);
  await advance(1);
  assert.deepEqual(posts.map(p => p.at), [0,0,7000]);
  await advance(300000);
  assert.deepEqual(posts.map(p => p.at), [0,0,7000,22000,52000,112000]);
  assert.equal(service.snapshot().deviceLimit.phase, 'exhausted');
});

for (const source of [wired,wifi]) {
  const original = f => source === wired ? f.attach(wired,wifi) : f.attach(wifi);
  const switchLink = f => source === wired ? f.attach(wifi) : f.attach(wired,wifi);

  test('rapid cable flaps with a live ' + source.type + ' session only get one budget until the guard stabilizes', async t => {
    const f = fixture(t, { source });
    await f.service.initialize();
    // The portal still considers the original session online at each bounce.
    for (let i = 0; i < 25; i++) {
      if (i % 2) await original(f);
      else await switchLink(f);
      await f.advance(300);
    }
    await f.advance(300000);
    assert.equal(f.posts.length,6);
    assert.equal(f.posts[0].at,0);
    assert.ok(f.posts.every(p => p.medium !== source.type));
    assert.equal(f.service.snapshot().deviceLimit.phase,'exhausted');

    await original(f);
    await f.advance(35000);
    guarded(f.service,source.type);
    assert.equal(f.posts.length,6);
    const next = f.posts.length;
    await switchLink(f);
    await f.advance(0);
    assert.equal(f.posts.length,next + 1);
    assert.equal(f.service.snapshot().deviceLimit.attempts,0);
    await f.advance(115000);
    assert.deepEqual(f.posts.slice(next).map(p => p.at - f.posts[next].at),[0,3000,10000,25000,55000,115000]);
  });

  test('returning to ' + source.type + ' before the first POST replies cannot launch a burst of stale logins', async t => {
    const f = fixture(t, { source });
    await f.service.initialize();
    for (let i = 0; i < 10; i++) {
      const reply = Promise.withResolvers();
      f.portal.pendingLogin = reply.promise;
      const first = switchLink(f);
      await new Promise(resolve => setImmediate(resolve));
      if (i === 0) assert.equal(f.posts.length,1);
      const back = original(f);
      reply.resolve();
      await Promise.all([first,back]);
      await new Promise(resolve => setImmediate(resolve));
      await f.advance(300);
    }
    assert.deepEqual(f.posts.map(p => p.at),[0]);
    await f.advance(35000);
    guarded(f.service,source.type);
    f.portal.reject = null;
    await switchLink(f);
    await f.advance(0);
    guarded(f.service,source === wired ? 'wireless' : 'wired');
    assert.equal(f.posts.length,2);
  });
}

test('wireless guard keeps its online Wi-Fi while waiting for wired verification, then persists auto', async t => {
  const { service, posts, portal, attach, advance } = fixture(t, { source:wifi, mode:'wireless' });
  await service.initialize();
  await attach(wired,wifi);
  assert.equal(service.snapshot().deviceLimit.medium, 'wired');
  assert.equal(service.snapshot().network.mode, 'wireless');
  assert.equal(service.snapshot().connection.monitoring, true);
  await advance(2999);
  assert.equal(posts.length, 1);
  portal.reject = null;
  await advance(1);
  guarded(service, 'wired');
  assert.equal(service.snapshot().network.mode, 'auto');
  assert.deepEqual(posts.map(p => p.ip), [wired.addresses[0], wired.addresses[0]]);
});

test('a transient portal mismatch does not strand a due handoff after the trusted portal returns', async t => {
  const { service, portal, reads, posts, advance } = await unplug(t);
  portal.url = 'http://192.0.2.11/';
  await advance(35000);
  assert.equal(posts.length, 1);
  assert.equal(service.snapshot().deviceLimit.attempts, 0);
  const blockedReads = reads.length;
  portal.url = defaultProfile.homepage;
  portal.online.add('wireless');
  await advance(60000);
  assert.ok(reads.length > blockedReads, 'the blocked portal must be checked again even after the retry deadline');
  guarded(service, 'wireless');
  assert.equal(posts.length, 1);
});

test('an unknown state or a route through USB cannot authorize the delayed login', async t => {
  for (const issue of ['unknown','route']) {
    const { service, posts, portal, observer, advance } = await unplug(t);
    if (issue === 'route') observer.route = async () => usb;
    else portal.unknown = true;
    portal.reject = null;
    await advance(60000);
    assert.equal(posts.length, 1);
    assert.notEqual(service.snapshot().connection.status, 'connected');
  }
});

test('a manual pause takes priority even after the original cable session returns', async t => {
  const { service, posts, attach, advance } = await unplug(t);
  service.setGuardPaused(true);
  await attach(wired,wifi);
  await advance(90000);
  assert.equal(service.snapshot().deviceLimit, undefined);
  assert.equal(service.snapshot().connection.reconnectPaused, true);
  assert.equal(service.snapshot().connection.monitoring, false);
  assert.equal(posts.length, 1);
});

test('a same-account manual login uses one remaining slot and does not cancel the handoff', async t => {
  const { service, posts, advance } = await unplug(t, { adapter:true });
  await advance(2000);
  await Promise.all([service.connectCurrent(),service.connectCurrent()]);
  await advance(0);
  assert.equal(service.snapshot().deviceLimit.attempts, 1);
  assert.equal(service.snapshot().connection.reconnectPaused, false);
  assert.deepEqual(posts.map(p => p.at), [0,2000]);
  await advance(300000);
  assert.equal(posts.length,6);
  assert.equal(service.snapshot().deviceLimit.phase,'exhausted');
  await service.connectCurrent();
  await advance(5000);
  assert.equal(posts.length,6);
});

test('morning handoff at +84s: another refusal after the account action does not pause guarding', async t => {
  const { service, posts, advance } = await unplug(t, { adapter:true });
  await advance(84000);
  assert.equal(posts.length,5);
  await service.connectAccount({ profileId:defaultProfile.id, username:service.settings.username,
    parameters:service.settings.parameters, acceptExisting:true });
  await advance(0);
  const state = service.snapshot();
  assert.equal(state.deviceLimit.phase,'exhausted');
  assert.equal(state.deviceLimit.attempts,5);
  assert.equal(state.connection.reconnectPaused,false);
  assert.deepEqual(posts.map(row => row.at), [0,3000,10000,25000,55000,84000]);
  await service.connectAccount({ profileId:defaultProfile.id, username:service.settings.username, replace:false });
  await advance(180000);
  assert.equal(posts.length,6);
});

test('morning handoff at +84s: the overview account action keeps the last slot and recognizes an existing login', async t => {
  const { service, posts, advance, portal } = await unplug(t,{adapter:true});
  await advance(84000);
  assert.equal(posts.length,5);
  portal.online.add('wireless');
  await service.connectAccount({ profileId:defaultProfile.id,username:service.settings.username,
    parameters:service.settings.parameters,acceptExisting:true });
  await advance(0);
  assert.equal(posts.length,5);
  guarded(service,'wireless');
});

test('a device limit during boot or an ordinary same-medium outage does not enable handoff retries', async t => {
  for (const online of [true,false]) {
    const { service, posts, portal, advance } = fixture(t, { online });
    await service.initialize();
    if (online) {
      portal.online.clear();
      await service.monitorTick();
    }
    assert.equal(service.snapshot().deviceLimit, undefined);
    assert.equal(service.snapshot().connection.reconnectPaused, true);
    await advance(240000);
    assert.equal(posts.length, 1);
  }
});

test('the exhausted budget checks every 300 seconds during quiet hours', async t => {
  const { service, reads, posts, advance } = await unplug(t, { start:Date.parse('2026-12-17T01:00:00+08:00') });
  await advance(115000);
  assert.equal(service.snapshot().deviceLimit.phase, 'exhausted');
  assert.equal(posts.length, 6);
  reads.length = 0;
  await advance(299999);
  assert.equal(reads.length, 0);
  await advance(1);
  assert.equal(reads.length, 1);
  assert.equal(posts.length, 6);
});

test('new credentials, logout, removing trust or disabling reconnect cancel a pending handoff', async t => {
  for (const cancel of [
    s => s.setCredentials({ username:'20261234@ct', password:'new-mock-only' }),
    s => s.setCredentials({ username:'20261235@ct', password:'new-mock-only' }),
    s => s.disconnect(),
    s => s.clearCredentials(),
    s => s.saveSettings({ autoReconnect:false }),
    s => s.forgetNetwork(s.networkPreferences.records.find(r => r.type === 'wireless').id),
  ]) {
    const { service, posts, advance } = await unplug(t);
    await cancel(service);
    assert.equal(service.snapshot().deviceLimit, undefined, String(cancel));
    await advance(240000);
    assert.equal(posts.length, 1, String(cancel));
  }
});

test('a paused guard must not submit if the pending status check finishes after cancellation', async t => {
  const { service, portal, posts, reads, advance } = await unplug(t);
  await advance(2999);
  const read = Promise.withResolvers();
  portal.pending = read.promise;
  const due = advance(1);
  await new Promise(resolve => setImmediate(resolve));
  const checkedAt = reads.at(-1).at;
  service.setGuardPaused(true);
  read.resolve();
  await due;
  await advance(90000);
  assert.equal(checkedAt, 3000);
  assert.equal(service.snapshot().deviceLimit, undefined);
  assert.equal(service.snapshot().connection.reconnectPaused, true);
  assert.equal(posts.length, 1);
});

test('a password or account rejection during retry stops the handoff instead of consuming more attempts', async t => {
  for (const reason of ['credentials','locked','unknown']) {
    const { service, portal, posts, advance } = await unplug(t);
    portal.reject = reason;
    await advance(240000);
    assert.equal(posts.length, 2);
    assert.equal(service.snapshot().deviceLimit, undefined);
    assert.equal(service.snapshot().connection.reconnectPaused, true);
  }
});

test('a wired return in auto mode starts a limited wired retry cycle even with Wi-Fi still associated', async t => {
  const { service, posts, portal, attach, advance } = fixture(t, { source:wifi });
  await service.initialize();
  await attach(wired,wifi);
  assert.equal(service.snapshot().deviceLimit.medium, 'wired');
  portal.reject = null;
  await advance(30000);
  guarded(service, 'wired');
  assert.deepEqual(posts.map(p => p.ip), [wired.addresses[0], wired.addresses[0]]);
});

test('a Wi-Fi to Wi-Fi transition cannot earn cable handoff retries', async t => {
  const { service, portal, posts, attach, advance } = fixture(t, { source:wifi });
  await service.initialize();
  portal.online.clear();
  await attach({ ...wifi, label:'CDUTYB-WEB', ssid:'CDUTYB-WEB' });
  await advance(240000);
  assert.equal(service.snapshot().deviceLimit, undefined);
  assert.equal(posts.length, 1);
});

test('a cable connected while asleep does not replenish an exhausted Wi-Fi budget', async t => {
  const { service, observer, posts, portal, advance } = await unplug(t);
  await advance(115000);
  service.suspendNetwork();
  portal.online.clear();
  observer.rows = [wired,wifi];
  observer.wireConnected = true;
  await service.resumeNetwork();
  assert.equal(posts.length, 6);
  assert.equal(service.snapshot().connection.reconnectPaused, false);
  assert.equal(service.snapshot().deviceLimit.phase, 'exhausted');
});

test('a new Windows network id on the same SSID must not grant a seventh automatic POST', async t => {
  const { service, attach, posts, advance } = await unplug(t);
  await advance(115000);
  await attach({ ...wifi, networkId:randomUUID() });
  await advance(60000);
  assert.equal(posts.length, 6);
  assert.equal(service.snapshot().connection.reconnectPaused, false);
});

test('changing the current password while a due status read is pending invalidates the pending login', async t => {
  const { service, portal, posts, reads, advance } = await unplug(t);
  await advance(2999);
  const read = Promise.withResolvers();
  portal.pending = read.promise;
  const due = advance(1);
  await new Promise(resolve => setImmediate(resolve));
  const checkedAt = reads.at(-1).at;
  service.setCredentials({ username:'20261234@ct', password:'changed-mock-only' });
  read.resolve();
  await due;
  assert.equal(checkedAt, 3000);
  assert.equal(service.snapshot().deviceLimit, undefined);
  assert.equal(service.snapshot().connection.reconnectPaused, false);
  assert.equal(posts.length, 1);
});

test('a rejection from a previously submitted retry cannot pause the new credential after a password change', async t => {
  const { service, portal, posts, advance } = await unplug(t);
  await advance(2999);
  const login = Promise.withResolvers();
  portal.pendingLogin = login.promise;
  const due = advance(1);
  await new Promise(resolve => setImmediate(resolve));
  service.setCredentials({ username:'20261234@ct', password:'changed-mock-only' });
  login.resolve();
  await due;
  assert.equal(posts.length, 2);
  assert.equal(service.snapshot().deviceLimit, undefined);
  assert.equal(service.snapshot().connection.reconnectPaused, false);
});

test('wireless guard accepts an already authenticated reinserted cable immediately after exhausting its budget', async t => {
  for (const delayedAddress of [false,true]) {
    const { service, observer, posts, portal, attach, advance } = fixture(t, { source:wifi, mode:'wireless' });
    await service.initialize();
    await attach(wired,wifi);
    await advance(115000);
    assert.equal(posts.length, 6);
    await attach(wifi);
    portal.online.add('wired');
    if (delayedAddress) {
      observer.wireConnected = true;
      await service.onNetworkChanged();
      await advance(3000);
      assert.equal(service.snapshot().network.mode, 'wireless');
    }
    await attach(wired,wifi);
    guarded(service, 'wired');
    assert.equal(service.snapshot().network.mode, 'auto');
    assert.equal(posts.length, 6);
  }
});

// Synthetic school provider. There is deliberately no real disconnect URL.
function school(source) {
  const mac = scope => scope.adapter.type === 'wired' ? '020000000003' : '020000000004';
  const own = { id:'unique-session', mac:mac({adapter:source}), ip:source.addresses[0], startedAt:'12-17 19:23:12' };
  const protectedRows = [
    { id:'other-pc', mac:'020000000007', ip:'192.0.2.7', startedAt:'12-17 19:23:07' },
    { id:'other-mobile', mac:'020000000008', ip:'192.0.2.8', startedAt:'12-09 10:06:19' },
  ];
  const rows = [protectedRows[0],own,protectedRows[1]];
  const calls = [];
  const provider = {
    mac, verified:{ wired:true, wireless:true },
    async list() {
      return { account:'20261234@ct', complete:true, sessions:structuredClone(rows.reverse()) };
    },
    async releaseOne(scope, id, { valid }) {
      assert.equal(valid(), true);
      calls.push(id);
      assert.equal(id, own.id);
      rows.splice(rows.indexOf(own), 1);
      provider.after?.();
      return true;
    },
  };
  return { provider, rows, calls, own };
}

async function preverified(t, source, options = {}) {
  const roster = school(source);
  const f = fixture(t, { source, handoffProvider:roster.provider, ...options });
  await f.service.initialize();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.service.snapshot().network.handoffIdentified, true);
  roster.provider.after = () => { f.portal.online.delete(source.type); f.portal.reject = null; };
  return { ...f, ...roster };
}

// Windows can publish a usable, saved WIFI-STU under a transient NLM id,
// then assign the remembered id without changing the radio, SSID or IPv4.
async function provisionalWifi(t, options = {}) {
  const f = await preverified(t, wired, options);
  const events = [];
  f.service.on('guard-event', code => events.push(code));
  const provisional = { ...wifi, networkId:randomUUID() };
  f.provider.list = async () => ({ complete:false });
  await f.attach(provisional);
  await f.advance(0);
  assert.deepEqual(f.posts.map(p => p.at), [0]);
  assert.ok(events.includes('login-limit'));
  assert.ok(events.includes('verify-incomplete'));
  assert.equal(f.calls.length, 0);
  return { ...f, provisional };
}

test('WIFI-STU changes to its remembered Windows id at 344 ms and retries at the original deadline', async t => {
  const f = await provisionalWifi(t, { adapter:true });
  const deadline = f.service.snapshot().deviceLimit.retryAt;
  await f.advance(344);
  await f.attach({ ...wifi, networkName:'WIFI-STU' });
  await f.advance(0);
  assert.ok(f.reads.some(read => read.medium === 'wireless' && read.at === 344));
  assert.equal(f.service.snapshot().deviceLimit?.retryAt, deadline);
  await f.advance(2655);
  assert.equal(f.posts.length, 1);
  f.portal.reject = null;
  await f.advance(1);
  assert.deepEqual(f.posts.map(p => p.at), [0,3000]);
  guarded(f.service, 'wireless');
  await f.advance(60000);
  assert.equal(f.calls.length, 0);
  assert.equal(f.posts.length, 2);
});

test('manual connect after WIFI-STU identity settles uses one retry and coalesces clicks', async t => {
  const f = await provisionalWifi(t);
  await f.advance(344);
  await f.attach(wifi);
  await f.advance(0);
  f.portal.reject = null;
  await Promise.all([f.service.connectCurrent(), f.service.connectCurrent()]);
  await f.advance(0);
  assert.deepEqual(f.posts.map(p => p.at), [0,344]);
  guarded(f.service, 'wireless');
  await f.advance(15000);
  assert.equal(f.calls.length, 0);
  assert.equal(f.posts.length, 2);
});

for (const edit of [false,true]) {
  test('a first-visit saved WIFI-STU id needs fresh portal proof, changed account=' + edit, async t => {
    const f = await provisionalWifi(t, { firstWifi:true });
    await f.advance(344);
    if (edit) f.service.setCredentials({ username:'20261235@ct', password:'new-mock-only' });
    f.portal.reject = null;
    await f.attach(wifi);
    await f.advance(2655);
    assert.equal(f.posts.length, 1);
    await f.advance(1);
    if (edit) {
      await f.advance(60000);
      assert.equal(f.posts.length, 1);
    } else {
      assert.ok(f.reads.some(row => row.medium === 'wireless' && row.at >= 344));
      assert.deepEqual(f.posts.map(p => p.at), [0,3000]);
      guarded(f.service, 'wireless');
    }
    assert.equal(f.calls.length, 0);
  });
}

test('WIFI-STU changes id during roster verification, revokes the old release and keeps login recovery', async t => {
  const f = await preverified(t, wired);
  const list = f.provider.list;
  let changed = false;
  f.provider.list = async () => {
    if (!changed) {
      changed = true;
      await f.attach(wifi);
    }
    return list();
  };
  await f.attach({ ...wifi, networkId:randomUUID(), networkName:'WIFI-STU 2' });
  await f.advance(0);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(changed, true);
  assert.equal(f.service.snapshot().network.handoffReady.wireless, false);
  assert.equal(f.calls.length, 0);
  f.portal.reject = null;
  await f.advance(3000);
  assert.deepEqual(f.posts.map(p => p.at), [0,3000]);
  assert.equal(f.calls.length, 0);
  guarded(f.service, 'wireless');
});

test('a settled WIFI-STU id cannot reset a partially spent or exhausted login budget', async t => {
  const f = await provisionalWifi(t);
  await f.advance(3344);
  assert.deepEqual(f.posts.map(p => p.at), [0,3000]);
  await f.attach(wifi);
  await f.advance(0);
  assert.equal(f.service.snapshot().deviceLimit?.attempts, 1);
  await f.advance(115000);
  assert.deepEqual(f.posts.map(p => p.at), [0,3000,10000,25000,55000,115000]);
  assert.equal(f.service.snapshot().deviceLimit.phase, 'exhausted');
  await f.attach(f.provisional);
  await f.attach(wifi);
  await f.service.connectCurrent();
  await f.advance(300000);
  assert.equal(f.posts.length, 6);
  assert.equal(f.calls.length, 0);
});

for (const wake of ['route','click']) {
  test('late WIFI-STU recovery by ' + wake + ' after the fast window keeps the remaining retries', async t => {
    const f = await provisionalWifi(t);
    await f.advance(3344);
    const route = f.observer.route;
    f.observer.route = async () => null;
    await f.attach(wifi);
    await f.advance(31000);
    assert.deepEqual(f.posts.map(p => p.at), [0,3000]);
    assert.equal(f.service.handoff.wait?.attempts, 1);
    f.observer.route = route;
    if (wake === 'route') await f.service.onNetworkChanged({ routeOnly:true });
    else {
      await f.service.connectCurrent();
      // A manual check may publish the click before its status read finishes.
      await new Promise(resolve => setImmediate(resolve));
    }
    await f.advance(0);
    assert.equal(f.posts.length, 3);
    assert.equal(f.service.handoff.wait?.attempts, 2);
    await f.advance(300000);
    assert.equal(f.posts.length, 6);
    assert.equal(f.calls.length, 0);
  });
}

test('an already authenticated settled WIFI-STU needs no extra login or release', async t => {
  const f = await provisionalWifi(t);
  await f.advance(344);
  f.portal.online.add('wireless');
  await f.attach(wifi);
  await f.advance(36000);
  guarded(f.service, 'wireless');
  assert.equal(f.posts.length, 1);
  assert.equal(f.calls.length, 0);
});

test('WIFI-STU id recovery cannot authorize credentials on a changed adapter, address, profile or portal', async t => {
  for (const issue of ['adapter','address','ambiguous','unsaved','profile-lost','private','unknown','foreign','route']) {
    const f = await provisionalWifi(t);
    await f.advance(344);
    const next = { ...wifi };
    if (issue === 'adapter') next.index++;
    if (issue === 'address') next.addresses = ['192.0.2.44'];
    if (issue === 'ambiguous') next.addresses = [...wifi.addresses, '192.0.2.44'];
    if (issue === 'unsaved') { next.networkId = randomUUID(); next.savedProfile = false; }
    if (issue === 'profile-lost') next.savedProfile = false;
    if (issue === 'private') next.ssid = next.label = 'WIFI-STU-guest';
    if (issue === 'unknown') f.portal.unknown = true;
    if (issue === 'foreign') f.portal.url = 'http://192.0.2.199/';
    if (issue === 'route') f.observer.route = async () => usb;
    f.portal.reject = null;
    await f.attach(next);
    await f.advance(60000);
    assert.equal(f.posts.length, 1, issue);
    assert.equal(f.calls.length, 0, issue);
    assert.equal(f.service.handoff.wait?.attempts, 0, issue);
  }
});

test('WIFI-STU id changes never replay an uncertain release or restart login attempts', async t => {
  const f = await preverified(t, wired);
  f.provider.releaseOne = async (_, id) => { f.calls.push(id); return { dispatch:'unknown' }; };
  await f.attach({ ...wifi, networkId:randomUUID() });
  await f.advance(0);
  assert.equal(f.service.snapshot().deviceLimit.phase, 'uncertain');
  await f.advance(344);
  await f.attach(wifi);
  await f.service.connectCurrent();
  await f.advance(180000);
  assert.deepEqual(f.calls, ['unique-session']);
  assert.equal(f.posts.length, 1);
});

test('230s static handoff schedules five deadline reads and a passive check, focus never polls', async t => {
  const f = await unplug(t);
  f.reads.length = 0;
  for (let i=0; i<230; i++) {
    await f.service.refreshOnFocus(() => true);
    await f.service.monitorTick();
    await f.advance(1000);
  }
  assert.deepEqual(f.reads.map(row => row.at), [3000,10000,25000,55000,115000,175000]);
  assert.equal(f.posts.length, 6);
});

test('manual confirmation at 74s retains the budget, uses a fresh read and prevents duplicate continuation', async t => {
  const f = await unplug(t);
  await f.service.handoffAction('assist');
  assert.equal(f.service.snapshot().deviceLimit.phase,'manual');
  const opened = [];
  await f.service.handoffAction('devices', url => opened.push(url));
  assert.deepEqual(opened,['http://10.26.30.254:8080/selfservice/']);
  f.reads.length = 0;
  await f.advance(74000);
  assert.equal(f.posts.length,1);
  assert.equal(f.reads.length,0);
  f.portal.reject = null;
  await f.service.handoffAction('continue');
  await assert.rejects(f.service.handoffAction('continue'));
  await f.advance(0);
  guarded(f.service,'wireless');
  assert.deepEqual(f.posts.map(p => p.at),[0,74000]);
  assert.equal(f.reads[0].at,74000);
});

test('manual continuation can bring forward the last retry but cannot create another', async t => {
  const f = await unplug(t);
  await f.advance(55000);
  assert.equal(f.service.snapshot().deviceLimit.attempts,4);
  await f.service.handoffAction('assist');
  await f.advance(74000);
  assert.equal(f.posts.length,5);
  await f.service.handoffAction('continue');
  await f.advance(0);
  assert.equal(f.service.snapshot().deviceLimit.phase,'exhausted');
  await assert.rejects(f.service.handoffAction('assist'));
  await f.advance(300000);
  assert.deepEqual(f.posts.map(p => p.at),[0,3000,10000,25000,55000,129000]);
});

test('manual timeout and cancel resume the unspent portion, never refill the budget', async t => {
  for (const cancel of [true,false]) {
    const f = await unplug(t);
    await f.advance(6000);
    await f.service.handoffAction('assist');
    if (cancel) await f.service.handoffAction('cancel');
    else await f.advance(120000);
    await f.advance(3999);
    assert.equal(f.posts.length,2);
    await f.advance(1);
    assert.equal(f.posts.length,3);
    await f.advance(180000);
    assert.equal(f.posts.length,6);
    await assert.rejects(f.service.handoffAction('assist'));
  }
});

test('releasing is never required after a browser login or on loss of authorization', async t => {
  for (const cancel of [true,false]) {
    const f = await unplug(t);
    await f.service.handoffAction('assist');
    if (cancel) {
      f.service.setGuardPaused(true);
      await assert.rejects(f.service.handoffAction('continue'));
    } else {
      f.portal.online.add('wireless');
      await f.service.handoffAction('continue');
    }
    await f.advance(50000);
    assert.equal(f.posts.length,1);
    if (!cancel) guarded(f.service,'wireless');
  }
});

test('busy operation merges the due check once immediately after completion', async t => {
  const f = await unplug(t);
  f.service.busy = true;
  await f.advance(7000);
  assert.equal(f.posts.length,1);
  f.service.busy = false;
  f.portal.reject = null;
  f.service.resumeNetworkCheck();
  f.service.resumeNetworkCheck();
  await f.advance(0);
  assert.deepEqual(f.posts.map(p => p.at),[0,7000]);
  guarded(f.service,'wireless');
});

for (const mode of ['auto','wireless']) {
  test('successful verified Wi-Fi release and immediate wired return in ' + mode, async t => {
    const f = await preverified(t,wifi,{mode});
    assert.equal(f.service.snapshot().network.handoffReady.wired,true);
    await f.attach(wired,wifi);
    assert.equal(f.service.snapshot().network.activeMedium,'wireless');
    await f.advance(0);
    assert.deepEqual(f.calls,['unique-session']);
    assert.deepEqual(f.posts.map(p => p.medium),['wired','wired']);
    guarded(f.service,'wired');
    assert.equal(f.service.snapshot().network.mode,'auto');
    await f.advance(310000);
    guarded(f.service,'wired');
    assert.equal(f.calls.length,1);
    assert.equal(f.posts.length,2);
  });

  test('failed wired return restores the original wireless interface from the same budget in ' + mode, async t => {
    const f = await preverified(t,wifi,{mode});
    const operation = f.service.operation;
    f.service.operation = async (p, action, context) => {
      f.portal.reject = f.posts.length < 2 ? 'device-limit' : null;
      return operation(p,action,context);
    };
    await f.attach(wired,wifi);
    await f.advance(1000);
    assert.deepEqual(f.calls,['unique-session']);
    assert.deepEqual(f.posts.map(p => p.medium),['wired','wired','wireless']);
    guarded(f.service,'wireless');
    await f.advance(300000);
    assert.equal(f.posts.length,3);
  });
}

test('one verified wired release without delay, then one immediate Wi-Fi retry', async t => {
  const f = await preverified(t,wired);
  assert.equal(f.calls.length,0);
  await f.attach(wifi);
  await f.advance(0);
  assert.deepEqual(f.calls,['unique-session']);
  assert.deepEqual(f.posts.map(p => p.at),[0,0]);
  guarded(f.service, 'wireless');
  assert.doesNotMatch(JSON.stringify(f.service.snapshot()),/unique-session|020000000007|other-mobile/);
  await f.advance(310000);
  guarded(f.service, 'wireless');
  assert.equal(f.calls.length,1);
  assert.equal(f.posts.length,2);
});

for (const source of [wired,wifi]) {
  test('confirmed ' + source.type + ' release consumes a retry and cannot be replayed on further refusals', async t => {
    const f = await preverified(t,source);
    f.provider.after = () => f.portal.online.clear();
    if (source === wired) await f.attach(wifi);
    else await f.attach(wired,wifi);
    await f.advance(300000);
    assert.deepEqual(f.calls,['unique-session']);
    assert.deepEqual(f.rows.map(r => r.id).sort(),['other-mobile','other-pc']);
    assert.equal(f.service.snapshot().deviceLimit.phase,'exhausted');
    assert.equal(f.service.snapshot().deviceLimit.attempts,5);
    if (source === wired) {
      assert.deepEqual(f.posts.map(p => p.at),[0,0,7000,22000,52000,112000]);
      assert.ok(f.posts.every(p => p.medium === 'wireless'));
    } else {
      assert.deepEqual(f.posts.map(p => p.at),[0,0,0,15000,45000,105000]);
      assert.deepEqual(f.posts.map(p => p.medium),['wired','wired','wireless','wireless','wireless','wireless']);
    }
  });

  test('a locally blocked ' + source.type + ' release keeps the same login budget and the source session', async t => {
    const f = await preverified(t,source,{adapter:true});
    const events = [];
    f.service.on('handoff-event', event => events.push(event));
    f.provider.releaseOne = async (_, id) => {
      f.calls.push(id);
      return { dispatch:'blocked', details:'private provider response' };
    };
    if (source === wired) await f.attach(wifi);
    else await f.attach(wired,wifi);
    await f.advance(0);
    const before = f.service.snapshot();
    assert.equal(before.deviceLimit.phase,'waiting');
    assert.equal(before.deviceLimit.canAssist,true);
    assert.equal(before.deviceLimit.retryAt,f.now()+3000);
    assert.match(before.deviceLimit.reason,/未发送/);
    assert.equal(before.connection.reconnectPaused,false);
    assert.equal(before.network.handoffIdentified,false);
    if (source === wifi) {
      assert.equal(before.connection.status,'connected');
      assert.equal(before.connection.monitoring,true);
      assert.equal(before.network.activeMedium,'wireless');
    }
    const blocked = events.find(e => e.event === 'blocked');
    assert.equal(blocked.dispatch,'blocked');
    assert.equal(blocked.releaseAttempts,1);
    assert.equal(blocked.admitted,0);
    assert.doesNotMatch(JSON.stringify([events,before.logs]),/private provider response|unique-session/);
    await f.advance(2999);
    assert.equal(f.posts.length,1);
    await f.advance(300000);
    assert.deepEqual(f.posts.map(p => p.at),[0,3000,10000,25000,55000,115000]);
    assert.deepEqual(f.calls,['unique-session']);
    assert.equal(f.rows.length,3);
    if (source === wired) {
      await f.attach(wired,wifi);
      guarded(f.service,'wired');
      assert.equal(f.posts.length,6);
    } else {
      assert.equal(f.service.snapshot().connection.monitoring,true);
      assert.equal(f.service.snapshot().connection.status,'connected');
    }
  });
}

test('a changed peer stops the handoff without clearing Wi-Fi after a locally blocked release', async t => {
  const f = await preverified(t,wifi);
  f.provider.releaseOne = async (_, id) => {
    f.calls.push(id);
    f.rows.find(row => row !== f.own).id = 'changed-peer';
    return { dispatch:'blocked' };
  };
  await f.attach(wired,wifi);
  await f.advance(300000);
  const state = f.service.snapshot();
  assert.equal(state.deviceLimit.phase,'uncertain');
  assert.match(state.deviceLimit.reason,/未发送/);
  assert.equal(state.connection.status,'connected');
  assert.equal(state.network.activeMedium,'wireless');
  assert.equal(f.calls.length,1);
  assert.equal(f.posts.length,1);
});

test('a release with admitted transport but no roster confirmation never triggers another write', async t => {
  const f = await preverified(t,wired);
  f.provider.releaseOne = async (_, id) => { f.calls.push(id); return { dispatch:'admitted' }; };
  const events = [];
  f.service.on('handoff-event', event => events.push(event));
  await f.attach(wifi);
  await f.advance(310000);
  const result = events.find(e => e.event === 'uncertain');
  assert.equal(result.admitted,1);
  assert.equal(f.service.snapshot().deviceLimit.phase,'uncertain');
  assert.equal(f.calls.length,1);
  assert.equal(f.posts.length,1);
});

test('unverified direction, disabled option, changed records or natural release never cause a write', async t => {
  for (const issue of ['unknown','disabled','changed','gone','online']) {
    const f = await preverified(t,wired);
    if (issue === 'unknown') f.provider.verified.wireless = false;
    if (issue === 'disabled') f.service.setSmartHandoff(false);
    if (issue === 'changed') f.own.startedAt = '12-17 19:23:07';
    if (issue === 'gone') f.rows.splice(f.rows.indexOf(f.own),1);
    if (issue === 'online') f.portal.online.add('wireless');
    await f.attach(wifi);
    await f.advance(0);
    assert.equal(f.calls.length,0,issue);
    assert.equal(f.posts.length, issue === 'online' ? 0 : issue === 'gone' ? 2 : 1,issue);
  }
});

test('a stalled release revokes dispatch at 12 seconds and late completion cannot resume attempts', async t => {
  const f = await preverified(t, wired);
  const decisions = [];
  f.service.on('handoff-event', event => { if (event.dispatch) decisions.push(event); });
  let complete, permitted, entered;
  const dispatched = new Promise(resolve => { entered = resolve; });
  f.provider.releaseOne = async (scope, id, { valid }) => {
    permitted = valid;
    entered();
    return new Promise(resolve => { complete = resolve; });
  };
  await f.attach(wifi);
  const pending = f.advance(0);
  await dispatched;
  assert.equal(permitted(), true);
  await f.advance(12000);
  await pending;
  assert.equal(f.service.busy, false);
  assert.equal(permitted(), false);
  assert.equal(f.service.snapshot().deviceLimit.phase, 'uncertain');
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].dispatch, 'unknown');
  assert.equal(decisions[0].releaseAttempts, 1);
  assert.equal(decisions[0].admitted, null);
  complete(true);
  await f.advance(300000);
  assert.equal(f.posts.length, 1);
  assert.equal(decisions.length, 1);
});

test('a timed-out release with no proof stops all submissions, including on resume', async t => {
  const f = await preverified(t,wired);
  f.provider.releaseOne = async () => { f.calls.push('once'); throw Error('mock timeout'); };
  await f.attach(wifi);
  await f.advance(0);
  assert.equal(f.service.snapshot().deviceLimit.phase,'uncertain');
  f.service.suspendNetwork();
  await f.service.resumeNetwork();
  await f.advance(300000);
  assert.equal(f.calls.length,1);
  assert.equal(f.posts.length,1);
});

test('expiry of an uncertain handoff cannot reauthorize a write to the same wired session', async t => {
  const f = await preverified(t,wired);
  f.provider.releaseOne = async (_, id) => { f.calls.push(id); return { dispatch:'unknown' }; };
  await f.attach(wifi);
  await f.advance(0);
  assert.equal(f.service.snapshot().deviceLimit.phase,'uncertain');
  assert.deepEqual(f.calls,['unique-session']);
  await f.attach();
  await f.advance(300000);
  assert.equal(f.service.handoff.wait,null);
  assert.equal(f.posts.length,1);
  // The old session is still listed and active. Its one-shot proof is spent.
  await f.attach(wired);
  await new Promise(resolve => setImmediate(resolve));
  guarded(f.service,'wired');
  assert.equal(f.service.snapshot().network.handoffReady.wireless,false);
  await f.attach(wifi);
  await f.advance(115000);
  assert.equal(f.service.snapshot().deviceLimit.phase,'exhausted');
  assert.equal(f.posts.length,7);
  assert.deepEqual(f.calls,['unique-session']);
  assert.ok(f.rows.includes(f.own));
  assert.equal(f.rows.length,3);
});

test('smart option defaults on, explicit opt-out survives storage and invalid input is rejected', async t => {
  const { readNetworkPreferences } = require('../electron/campus-network.cjs');
  const f = fixture(t);
  assert.equal(readNetworkPreferences({ records:[] }, () => true).smartHandoff,true);
  assert.equal(f.service.snapshot().network.smartHandoff,true);
  assert.throws(() => f.service.setSmartHandoff('true'));
  f.service.setSmartHandoff(false);
  assert.equal(readNetworkPreferences(f.service.networkPreferences, () => true).smartHandoff,false);
});

test('address or route changes during the final roster read prevent any release in both directions', async t => {
  for (const source of [wired,wifi]) for (const issue of ['route','ip','pause']) {
    const f = await preverified(t, source);
    const target = source === wired ? wifi : wired;
    const list = f.provider.list;
    let checks = 0;
    f.provider.list = async () => {
      if (++checks === 2) {
        if (issue === 'pause') f.service.setGuardPaused(true);
        else if (issue === 'ip') {
          f.observer.rows = f.observer.rows.map(r => r === target ? {...r,addresses:['192.0.2.88']} : r);
          await f.service.onNetworkChanged();
        } else f.observer.route = async () => usb;
      }
      return list();
    };
    if (source === wired) await f.attach(wifi);
    else await f.attach(wired,wifi);
    await f.advance(0);
    assert.equal(checks,2);
    assert.equal(f.calls.length,0,issue);
    assert.equal(f.posts.length,1,issue);
  }
});

test('changing association or boot preferences preserves the remaining scheduled retry', async t => {
  for (const edit of [s => s.setWifiBehavior('authenticate'),s => s.saveSettings({autoConnect:false})]) {
    const f = await unplug(t);
    await f.advance(5100);
    edit(f.service);
    assert.equal(f.service.snapshot().deviceLimit.attempts,1);
    f.portal.online.add('wireless');
    await f.advance(4900);
    guarded(f.service,'wireless');
    assert.equal(f.posts.length,2);
  }
});

test('editing a password during a wait leaves passive browser detection but never submits the new password', async t => {
  const f = await unplug(t);
  f.service.setCredentials({username:'20261234@ct',password:'replacement'});
  await f.advance(30000);
  assert.equal(f.posts.length,1);
  f.portal.online.add('wireless');
  await f.advance(15000);
  guarded(f.service,'wireless');
  assert.equal(f.posts.length,1);
});

test('unplugging during a declined wired probe keeps the original Wi-Fi monitored', async t => {
  const f = fixture(t,{source:wifi});
  await f.service.initialize();
  await f.attach(wired,wifi);
  await f.attach(wifi);
  f.reads.length = 0;
  await f.advance(6000);
  assert.ok(f.reads.some(row=>row.medium === 'wireless'));
  assert.equal(f.posts.length,1);
  assert.equal(f.service.snapshot().network.activeMedium,'wireless');
  f.portal.online.add('wired');
  await f.attach(wired,wifi);
  guarded(f.service,'wired');
});

test('unplugging after a wired refusal restores an expired original Wi-Fi session even at night', async t => {
  for (const mode of ['auto','wireless']) {
    const f = fixture(t, { source:wifi, mode, start:Date.parse('2026-12-17T23:03:07+08:00') });
    await f.service.initialize();
    await f.attach(wired,wifi);
    assert.equal(f.service.snapshot().deviceLimit.medium,'wired');
    f.reads.length = 0;
    f.portal.online.clear();
    f.portal.reject = null;
    await f.attach(wifi);
    await f.advance(3000);
    guarded(f.service,'wireless');
    assert.equal(f.service.snapshot().network.mode,mode);
    assert.deepEqual(f.posts.map(p => p.ip),[wired.addresses[0],wifi.addresses[0]]);
    assert.ok(f.reads.some(r => r.medium === 'wireless' && r.at <= f.posts[1].at));
    await f.advance(300000);
    assert.equal(f.posts.length,2);
  }
});

test('a hard rejection after releasing Wi-Fi stops all submissions and clears stale online state', async t => {
  const f = await preverified(t,wifi);
  f.provider.after = () => { f.portal.reject = 'locked'; f.portal.online.clear(); };
  await f.attach(wired,wifi);
  await f.advance(100000);
  assert.equal(f.service.snapshot().connection.reconnectPaused,true);
  assert.notEqual(f.service.snapshot().connection.status,'connected');
  assert.equal(f.posts.length,2);
  assert.equal(f.calls.length,1);
});

test('hardware still present does not imply that the old Wi-Fi session is online', async t => {
  const f = fixture(t,{source:wifi});
  await f.service.initialize();
  await f.attach(wired,wifi);
  f.portal.online.clear();
  await f.advance(175000);
  assert.notEqual(f.service.snapshot().connection.status,'connected');
  assert.equal(f.posts.length,6);
  assert.ok(f.posts.every(p=>p.medium==='wired'));
  assert.equal(f.service.snapshot().deviceLimit.phase,'exhausted');
});

test('same-target preference edits cannot start a seventh login or clear an uncertain operation', async t => {
  for (const change of [s=>s.setWifiPreference('dorm'),s=>s.setNetworkMode('wireless')]) {
    const f = await unplug(t);
    await f.advance(115000);
    change(f.service);
    await new Promise(resolve=>setImmediate(resolve));
    await f.advance(120000);
    assert.equal(f.posts.length,6);
    assert.equal(f.service.snapshot().deviceLimit.phase,'exhausted');
    const g = await preverified(t,wired);
    g.provider.releaseOne = async () => false;
    await g.attach(wifi);
    await g.advance(0);
    change(g.service);
    await new Promise(resolve=>setImmediate(resolve));
    await g.advance(120000);
    assert.equal(g.posts.length,1);
    assert.equal(g.service.snapshot().deviceLimit.phase,'uncertain');
  }
});
