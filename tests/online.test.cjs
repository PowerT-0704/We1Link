'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { onlineOrigin } = require('../electron/online-protocol.cjs');
const { OnlineService } = require('../electron/online-service.cjs');

const tick = () => new Promise(resolve => setImmediate(resolve));
const guarded = { connection: { monitoring: true }, network: { state: 'remembered' } };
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
    origin, directory: folder, version: '1.1.0', random: () => 0.9999,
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
    origin: 'https://example.invalid', directory: folder, version: '1.1.0', random: () => 0,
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
    origin: 'https://example.invalid', directory: folder, version: '1.1.0', random: () => 0,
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
