'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { API_PREFIX, PRESENCE_INTERVAL, PRESENCE_TTL, onlineOrigin } = require('../electron/online-protocol.cjs');
const { OnlineService } = require('../electron/online-service.cjs');

const tick = () => new Promise(resolve => setImmediate(resolve));
const guarded = { connection: { monitoring: true, status: 'connected' }, network: { state: 'remembered', trusted:true } };
const paused = { connection: { monitoring: false } };

function directory(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'we1link-online-test-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  return folder;
}

test('online HTTPS defaults reject credentials, paths and remote HTTP', () => {
  assert.equal(onlineOrigin('https://example.invalid/'), 'https://example.invalid');
  assert.equal(onlineOrigin('http://127.0.0.1:8787', { allowLocalHttp: true }), 'http://127.0.0.1:8787');
  for (const invalid of ['http://127.0.0.1', 'http://example.invalid', 'https://user@example.invalid', 'https://example.invalid/path']) {
    assert.throws(() => onlineOrigin(invalid));
  }
});

test('desktop heartbeats follow guard, sleep and participation and reuse the install marker', async t => {
  const folder = directory(t);
  const jobs = new Map();
  const responses = [];
  let enabled = false;
  const origin = 'https://example.invalid';
  const service = new OnlineService({
    origin, directory: folder, version: '1.5.3', random: () => 0.9999,
    schedule: (callback, delay) => { const key = Symbol(); jobs.set(key, { callback, delay }); return key; },
    cancel: timer => jobs.delete(timer),
    fetchRequest: async (url, init) => {
      responses.push({ url, body: init.body && JSON.parse(init.body), signal: init.signal });
      return Response.json(enabled ? { enabled, count: 1 } : { enabled });
    },
  });
  const run = async () => {
    assert.equal(jobs.size, 1);
    const [key, job] = jobs.entries().next().value;
    jobs.delete(key);
    job.callback();
    for (let attempt = 0; service.heartbeat && attempt < 10; attempt += 1) await tick();
    assert.equal(service.heartbeat, null);
    return job.delay;
  };
  assert.deepEqual(service.settings(), { configured: true, participating: true, reportStatus: 'inactive', lastReportedAt: null });
  service.updateGuard({ connection: { monitoring: true }, network: { state: 'paused' } });
  assert.equal(jobs.size, 0);
  service.updateGuard(guarded);
  assert.equal(service.settings().reportStatus, 'waiting');
  assert.ok(await run() < 3_000);
  assert.equal(responses.length, 1);
  assert.equal(responses[0].body, undefined);
  assert.equal(fs.existsSync(path.join(folder, 'online-installation-id')), false);
  assert.deepEqual(await service.getPresence(), { status: 'disabled' });
  assert.equal(service.settings().reportStatus, 'retrying');
  assert.equal(service.settings().lastReportedAt, null);

  enabled = true;
  assert.deepEqual(await service.getPresence(), { status: 'ready', count: 1 });
  assert.ok(await run() < 3_000);
  const regularDelay = jobs.values().next().value.delay;
  assert.ok(regularDelay >= 120_000 && regularDelay < 135_000);
  const postRequest = responses.find(request => request.body);
  assert.deepEqual(Object.keys(postRequest.body), ['installationId']);
  assert.equal(postRequest.body.installationId, new OnlineService({ origin, directory: folder }).installationId());
  assert.equal(service.settings().reportStatus, 'reported');
  const lastReportedAt = service.settings().lastReportedAt;
  assert.ok(Number.isFinite(Date.parse(lastReportedAt)));
  service.setSuspended(true);
  assert.equal(jobs.size, 0);
  assert.deepEqual(await service.getPresence(), { status: 'unavailable' });
  service.setSuspended(false);
  assert.equal(jobs.size, 1);
  service.updateGuard(paused);
  assert.equal(jobs.size, 0);
  service.updateGuard(guarded);
  assert.equal(jobs.size, 1);
  service.setParticipation(false);
  assert.equal(jobs.size, 0);
  assert.equal(new OnlineService({ origin, directory: folder }).settings().participating, false);
  assert.equal(service.settings().reportStatus, 'inactive');
  assert.equal(service.settings().lastReportedAt, lastReportedAt);
  assert.deepEqual(await service.getPresence(), { status: 'ready', count: 1 });
  assert.equal(responses.filter(request => request.body).length, 1);
  service.setParticipation(true);
  assert.equal(jobs.size, 1);
  service.dispose();
  assert.equal(jobs.size, 0);
});

test('desktop backs off after an outage and aborts an in-flight heartbeat on opt-out', async t => {
  const folder = directory(t);
  let job;
  let delay;
  let offline = true;
  let activeRequest;
  const service = new OnlineService({
    origin: 'https://example.invalid', directory: folder, version: '1.5.3', random: () => 0,
    schedule: (callback, ms) => { job = callback; delay = ms; return 1; },
    cancel: () => { job = null; },
    fetchRequest: async (_url, init) => {
      if (offline) throw new Error('offline');
      if (!init.body) return Response.json({ enabled: true, count: 0 });
      activeRequest = init.signal;
      return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }));
    },
  });
  service.updateGuard(guarded);
  job();
  await tick();
  assert.equal(delay, 120_000);
  job();
  await tick();
  assert.equal(delay, 240_000);
  offline = false;
  job();
  await tick();
  assert.equal(activeRequest.aborted, false);
  service.setParticipation(false);
  await tick();
  assert.equal(activeRequest.aborted, true);
  assert.equal(service.timer, null);
});

test('a recovered read shortcuts first-report backoff once while a failing report continues to back off', async t => {
  const folder = directory(t);
  let scheduled;
  let readable = false;
  let postCount = 0;
  const online = new OnlineService({
    origin: 'https://example.invalid', directory: folder, version: '1.5.3', random: () => 0,
    schedule: (callback, delay) => { scheduled = { callback, delay }; return scheduled; },
    cancel: () => { scheduled = undefined; },
    fetchRequest: async (_url, { method }) => {
      if (method === 'POST') {
        postCount++;
        return new Response(null, { status: 503 });
      }
      if (!readable) throw new Error('offline');
      return Response.json({ enabled: true, count: 1 });
    },
  });
  t.after(() => online.dispose());
  const fire = async () => {
    scheduled.callback();
    for (let attempt = 0; online.heartbeat && attempt < 10; attempt++) await tick();
    assert.equal(online.heartbeat, null);
  };

  online.updateGuard(guarded);
  for (let attempt = 0; attempt < 4; attempt++) await fire();
  assert.equal(scheduled.delay, 480_000);
  assert.equal(online.settings().reportStatus, 'retrying');
  readable = true;
  await online.getPresence();
  assert.equal(scheduled.delay, 0);
  await fire();
  assert.equal(postCount, 1);
  assert.equal(scheduled.delay, 480_000);
  await online.getPresence();
  await online.getPresence();
  assert.equal(postCount, 1);
  assert.equal(scheduled.delay, 480_000);
});

test('a new campus session refreshes presence even if a previous request is still pending', async t => {
  const online = new OnlineService({ origin: 'https://example.invalid', directory: directory(t), version: '1.0.1' });
  t.after(() => online.dispose());
  const reads = [];
  online.request = () => new Promise(resolve => reads.push(resolve));
  online.updateGuard({ ...paused, portalSessionId: 1 });
  const old = online.getPresence();
  assert.equal(online.getPresence(), old);
  online.updateGuard({ ...paused, portalSessionId: 2 });
  const fresh = online.getPresence();
  assert.equal(reads.length, 2);
  reads[1]({ enabled: true, count: 26 });
  assert.deepEqual(await fresh, { status: 'ready', count: 26 });
  reads[0]({ enabled: false });
  assert.deepEqual(await old, { status: 'unavailable' });
  assert.equal(online.remoteEnabled, true);
});

function foregroundClient(t, respond) {
  let now = Date.UTC(2026, 11, 16, 10);
  const calls = [];
  const online = new OnlineService({
    directory: directory(t), version: '1.2.0', origin: 'https://example.invalid', requireConsent: true, now: () => now,
    fetchRequest: async (url, init) => {
      calls.push([new URL(url).pathname, init.method]);
      return respond(calls.length, now);
    },
  });
  online.updateGuard({ ...paused, portalSessionId: 3 });
  t.after(() => online.dispose());
  return { online, calls, advance: ms => { now += ms; } };
}

test('a renderer restores the same aggregate without a new read for twenty seconds and refreshes silently', async t => {
  const { online, calls, advance } = foregroundClient(t, n => Response.json({ enabled: true, count: n - 1 }));
  assert.equal(online.presenceSnapshot(), null);
  const first = await online.foregroundPresence();
  assert.equal(first.status, 'ready');
  assert.equal(first.count, 0);
  assert.equal(first.sessionId, 3);
  assert.equal(first.refreshAt - first.updatedAt, 20_000);
  for (let i = 0; i < 30; i++) assert.deepEqual(await online.foregroundPresence(), first);
  advance(19_999);
  assert.deepEqual(online.presenceSnapshot(), first);
  assert.equal(calls.length, 1);
  advance(1);
  const next = Promise.all(Array.from({ length: 30 }, () => online.foregroundPresence()));
  assert.equal(online.presenceSnapshot().count, 0);
  assert.ok((await next).every(value => value.count === 1 && !value.stale));
  assert.equal(calls.length, 2);
  assert.ok(calls.every(([, method]) => method === 'GET'));
  assert.equal(fs.existsSync(path.join(online.directory, 'online-installation-id')), false);
});

test('restored cache is scoped to a single campus session and expires after the heartbeat window even when idle', async t => {
  const { online, calls, advance } = foregroundClient(t, n => {
    if (n === 3) throw Error('offline after idle');
    return Response.json({ enabled: true, count: n });
  });
  const initial = await online.foregroundPresence();
  online.updateGuard({ ...paused, portalSessionId: 3 });
  assert.deepEqual(online.presenceSnapshot(), initial);
  online.updateGuard({ ...paused, portalSessionId: 4 });
  assert.equal(online.presenceSnapshot(), null);
  const second = await online.foregroundPresence();
  assert.equal(second.sessionId, 4);
  assert.equal(second.count, 2);
  advance(PRESENCE_TTL - 1);
  assert.equal(online.presenceSnapshot().count, 2);
  advance(1);
  assert.equal(online.presenceSnapshot(), null);
  advance(86_400_000);
  assert.equal(online.presenceSnapshot(), null);
  const unavailable = await online.foregroundPresence();
  assert.equal(unavailable.status, 'unavailable');
  assert.equal(unavailable.count, undefined);
  assert.equal(calls.length, 3);
});

test('brief outages retain the actual update time, failures lasting a minute expire, recovery and disable are immediate', async t => {
  let mode = 'ready';
  const { online, calls, advance } = foregroundClient(t, () => {
    if (mode === 'offline') throw Error('offline');
    return Response.json(mode === 'ready' ? { enabled: true, count: 27 } : { enabled: false });
  });
  const first = await online.foregroundPresence();
  advance(20_000);
  mode = 'offline';
  const stale = await online.foregroundPresence();
  assert.equal(stale.count, first.count);
  assert.equal(stale.updatedAt, first.updatedAt);
  assert.equal(stale.stale, true);
  assert.equal(stale.refreshAt - first.updatedAt, 22_000);
  for (let i = 0; i < 20; i++) await online.foregroundPresence();
  assert.equal(calls.length, 2);
  for (const interval of [2_000, 20_000, 20_000, 17_999]) {
    advance(interval);
    assert.equal((await online.foregroundPresence()).count, 27);
  }
  advance(1);
  const expired = await online.foregroundPresence();
  assert.equal(expired.status, 'unavailable');
  assert.equal(expired.count, undefined);
  mode = 'ready';
  advance(2_000);
  assert.equal((await online.foregroundPresence()).stale, false);
  mode = 'disabled';
  advance(20_000);
  const disabled = await online.foregroundPresence();
  assert.equal(disabled.status, 'disabled');
  assert.equal(disabled.count, undefined);
});

test('suspend, disposal and a campus session change discard slow reads without replacing a newer aggregate', async t => {
  const pending = [];
  const { online, advance } = foregroundClient(t, () => new Promise(resolve => pending.push(resolve)));
  const old = online.foregroundPresence();
  online.updateGuard({ ...paused, portalSessionId: 4 });
  const fresh = online.foregroundPresence();
  pending[1](Response.json({ enabled: true, count: 12 }));
  assert.equal((await fresh).sessionId, 4);
  pending[0](Response.json({ enabled: false }));
  assert.equal(await old, null);
  assert.equal(online.presenceSnapshot().count, 12);
  advance(20_000);
  const beforeSleep = online.foregroundPresence();
  online.setSuspended(true);
  pending[2](Response.json({ enabled: false }));
  assert.equal(await beforeSleep, null);
  assert.equal(await online.foregroundPresence(), null);
  online.setSuspended(false);
  const beforeExit = online.foregroundPresence();
  online.dispose();
  pending[3](Response.json({ enabled: false }));
  assert.equal(await beforeExit, null);
  assert.equal(online.presenceSnapshot().count, 12);
});

test('an old heartbeat completing after a session switch cannot disable the new session or mark it as reported', async t => {
  let complete;
  const { online } = foregroundClient(t, n => n === 2
    ? new Promise(resolve => { complete = resolve; })
    : Response.json({ enabled: true, count: n }));
  await online.foregroundPresence();
  online.applyParticipation(true);
  online.updateGuard({ ...guarded, portalSessionId: 3 });
  online.clearReportTimer();
  const reporting = online.report();
  const previous = online.heartbeat;
  online.updateGuard({ ...guarded, portalSessionId: 4 });
  assert.equal(previous.signal.aborted, true);
  assert.equal((await online.foregroundPresence()).count, 3);
  complete(Response.json({ enabled: false }));
  await reporting;
  assert.equal(online.remoteEnabled, true);
  assert.equal(online.settings().lastReportedAt, null);
  assert.equal(online.presenceSnapshot().count, 3);
});

test('Retry-After covers foreground retries and probes but is independent of heartbeats and announcement reads', async t => {
  const { online, calls, advance } = foregroundClient(t, (n, now) => {
    if (n === 2) return new Response(null, { status: 429, headers: { 'Retry-After': '90' } });
    if (n === 3) return Response.json({ items: [] });
    if (n === 5) return new Response(null, { status: 429, headers: { 'Retry-After': new Date(now + 40_000).toUTCString() } });
    return Response.json({ enabled: true, count: n });
  });
  await online.foregroundPresence();
  advance(20_000);
  assert.equal((await online.foregroundPresence()).stale, true);
  advance(2_000);
  await online.getPresence();
  assert.equal(calls.length, 2);
  assert.deepEqual(await online.announcements(), []);
  online.applyParticipation(true);
  online.updateGuard({ ...guarded, portalSessionId: 3 });
  await online.report();
  online.applyParticipation(false);
  assert.deepEqual(calls[3], [API_PREFIX + '/presence', 'POST']);
  advance(58_000);
  // The POST supplied a newer authoritative aggregate without bypassing the GET cooldown.
  assert.equal((await online.foregroundPresence()).count, 4);
  assert.equal(calls.length, 4);
  advance(30_000);
  await online.foregroundPresence();
  advance(39_999);
  await online.foregroundPresence();
  assert.equal(calls.length, 5);
  advance(1);
  assert.equal((await online.foregroundPresence()).count, 6);
});

test('both scopes require a verified campus login, only the original scope needs a running guard', async t => {
  const { online, calls } = foregroundClient(t, () => Response.json({ enabled: true, count: 5 }));
  const active = { ...guarded, portalSessionId: 3 };
  const guardOff = { ...active, connection: { status:'connected', monitoring:false, reconnectPaused:true } };
  online.updateGuard(active);
  assert.equal(online.canReport(), false);
  online.applyParticipation(true);
  assert.equal(online.settings().presenceScope, 'guard');
  assert.equal(online.canReport(), true);
  online.updateGuard(guardOff);
  assert.equal(online.canReport(), false);
  online.applyParticipation(true, 'authenticated');
  assert.equal(online.canReport(), true);
  online.setSuspended(true);
  assert.equal(online.canReport(), false);
  online.setSuspended(false);
  assert.equal(online.canReport(), true);
  for (const scope of ['guard', 'authenticated']) {
    online.applyParticipation(true, scope);
    for (const change of [
      { connection:{ monitoring:true, status:'idle' } }, { connection:{ monitoring:true, status:'error' } },
      { connection:{ ...active.connection, awaitingConfirmation:true } }, { portalSessionId:undefined },
      { network:undefined }, { network:{ ...active.network, trusted:false } },
      { network:{ ...active.network, forgotten:true } }, { network:{ ...active.network, state:'candidate' } },
    ]) {
      online.updateGuard({ ...active, ...change });
      assert.equal(online.canReport(), false);
      assert.equal(online.timer, null);
      await online.report();
    }
  }
  assert.equal(calls.length, 0);
  assert.equal(fs.existsSync(path.join(online.directory, 'online-installation-id')), false);
  assert.equal((await online.foregroundPresence()).count, 5);
  assert.deepEqual(calls, [[API_PREFIX + '/presence', 'GET']]);
  assert.equal(fs.existsSync(path.join(online.directory, 'online-installation-id')), false);
});

test('a successful first GET during verification defers the POST without a failure or a two-minute delay', async t => {
  for (const outcome of ['resume', 'withdraw', 'switch', 'offline', 'failed-read']) {
    let finishRead;
    const { online, calls } = foregroundClient(t, n => n === 1
      ? new Promise(resolve => { finishRead = resolve; })
      : Response.json({ enabled:true, count:1 }));
    online.schedule = (callback, delay) => ({ callback, delay });
    online.cancel = () => {};
    const active = { ...guarded, portalSessionId:3 };
    online.applyParticipation(true, 'authenticated');
    online.updateGuard(active);
    online.timer.callback();
    online.updateGuard({ ...active, connection:{ ...active.connection, status:'checking' } });
    if (outcome === 'withdraw') online.applyParticipation(false);
    if (outcome === 'switch') online.updateGuard({ ...active, portalSessionId:4 });
    if (outcome === 'offline') online.updateGuard({ ...active, connection:{ ...active.connection, status:'idle' } });
    finishRead(outcome === 'failed-read' ? new Response(null, { status:503 }) : Response.json({ enabled:true, count:0 }));
    await tick();
    assert.equal(online.heartbeat, null);
    assert.equal(calls.length, 1);
    assert.equal(fs.existsSync(path.join(online.directory, 'online-installation-id')), false);
    if (outcome === 'failed-read') {
      assert.equal(online.failed, 1);
      assert.ok(online.timer.delay >= PRESENCE_INTERVAL);
      continue;
    }
    assert.equal(online.failed, 0);
    if (outcome === 'switch') {
      assert.equal(online.presenceSnapshot(), null);
      assert.ok(online.timer.delay < 3_000);
      continue;
    }
    assert.equal(online.timer, null);
    if (outcome !== 'resume') continue;
    online.updateGuard(active);
    assert.equal(online.settings().reportStatus, 'waiting');
    assert.ok(online.timer.delay < 3_000);
    online.timer.callback();
    await tick();
    assert.deepEqual(calls.map(([,method]) => method), ['GET','POST']);
    assert.equal(online.settings().reportStatus, 'reported');
    assert.ok(online.timer.delay >= PRESENCE_INTERVAL);
  }
});

test('manual verification on a live session preserves its next heartbeat and cannot report during the check', async t => {
  const { online, calls } = foregroundClient(t, () => Response.json({ enabled: true, count: 1 }));
  const active = { ...guarded, portalSessionId:3 };
  const checking = { ...active, connection:{ ...active.connection, status:'checking' } };
  online.applyParticipation(true, 'authenticated');
  online.updateGuard(active);
  online.clearReportTimer();
  await online.report();
  const heartbeat = online.timer;
  assert.ok(heartbeat);
  for (let i = 0; i < 10; i++) {
    online.updateGuard(checking);
    assert.equal(online.canReport(), false);
    await online.report();
    online.updateGuard(active);
    assert.equal(online.settings().reportStatus, 'reported');
    assert.equal(online.timer, heartbeat);
  }
  assert.deepEqual(calls.map(([, method]) => method), ['GET', 'POST']);
  online.updateGuard({ ...checking, portalSessionId:4 });
  assert.equal(online.canReport(), false);
  assert.equal(online.timer, null);
});

test('authoritative heartbeat count replaces the cached GET and a delayed read cannot undo it', async t => {
  let finishRead;
  const pushed = [];
  const { online, advance, calls } = foregroundClient(t, n => n === 2
    ? new Promise(resolve => { finishRead = resolve; })
    : Response.json({ enabled:true, count:n === 1 ? 3 : 11 }));
  online.onPresence = sample => pushed.push(sample);
  const first = await online.foregroundPresence();
  advance(20_000);
  const pending = online.foregroundPresence();
  online.applyParticipation(true, 'authenticated');
  online.updateGuard({ ...guarded, portalSessionId:3, connection:{status:'connected', monitoring:false} });
  await online.report();
  assert.equal(pushed.length, 1);
  assert.equal(pushed[0].count, 11);
  assert.equal(pushed[0].sessionId, 3);
  assert.ok(pushed[0].revision > first.revision);
  assert.equal(online.settings().reportStatus, 'reported');
  finishRead(Response.json({enabled:false}));
  assert.deepEqual(await pending, pushed[0]);
  assert.deepEqual(await online.foregroundPresence(), pushed[0]);
  assert.deepEqual(calls.map(([,method]) => method), ['GET','GET','POST']);
  online.updateGuard({ ...guarded, portalSessionId:4 });
  assert.equal(online.settings().reportStatus, 'waiting');
  assert.ok(online.settings().lastReportedAt);
  assert.equal(online.presenceSnapshot(), null);
});

test('a disabled remote service neither creates an installation ID nor keeps a stale count when a POST disables reporting', async t => {
  const { online, calls } = foregroundClient(t, n => Response.json(n === 1 || n === 4 ? { enabled:false } : { enabled:true, count:n }));
  const events = [];
  online.onPresence = value => events.push(value);
  online.applyParticipation(true, 'authenticated');
  online.updateGuard({ ...guarded, portalSessionId:3 });
  await online.report();
  assert.equal(online.settings().reportStatus, 'disabled');
  assert.equal(fs.existsSync(path.join(online.directory, 'online-installation-id')), false);
  await online.report();
  assert.equal(online.settings().reportStatus, 'reported');
  assert.equal(events[0].count, 3);
  await online.report();
  assert.equal(online.settings().reportStatus, 'disabled');
  assert.equal(events[1].status, 'disabled');
  assert.equal((await online.foregroundPresence()).count, undefined);
  assert.deepEqual(calls.map(([, method]) => method), ['GET','GET','POST','POST']);
});

test('a delayed POST after withdrawal or a narrower scope cannot mark the device as reported', async t => {
  for (const withdraw of [true, false]) {
    let finish;
    const { online } = foregroundClient(t, n => n === 1 ? Response.json({ enabled:true, count:5 })
      : new Promise(resolve => { finish = resolve; }));
    const pushed = [];
    online.onPresence = sample => pushed.push(sample);
    online.applyParticipation(true, 'authenticated');
    online.updateGuard({ ...guarded, portalSessionId:3, connection:{status:'connected', monitoring:false} });
    const initial = await online.foregroundPresence();
    const report = online.report();
    const active = online.heartbeat;
    online.applyParticipation(!withdraw, withdraw ? 'authenticated' : 'guard');
    assert.equal(active.signal.aborted, true);
    finish(Response.json({ enabled:true, count:6 }));
    await report;
    assert.deepEqual(online.presenceSnapshot(), initial);
    assert.equal(online.settings().reportStatus, 'inactive');
    assert.equal(online.timer, null);
    assert.deepEqual(pushed, []);
  }
});
