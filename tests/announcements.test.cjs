'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { Announcements } = require('../electron/announcements.cjs');
const { OnlineService } = require('../electron/online-service.cjs');

function fixture(t, { foreground = true, notify = true, random = () => 0 } = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'campuslink-announcements-'));
  const timers = new Map();
  const alerts = [];
  const services = [];
  let now = 1_000;
  let items = [];
  let fetches = 0;
  const notice = { id: randomUUID(), revision: 1, startsAt: 0, endsAt: 10_000, audience: 'all', network: 'all', title: '维护公告', text: '正文' };
  const make = (fetchNotices = () => items) => {
    const service = new Announcements({ directory, now: () => now, random, fetchNotices: () => fetchNotices(++fetches),
      onChange: () => {}, onActivate: () => service.setWindowState(true, true),
      notify: notify ? (item, open) => {
        const alert = { item, open, closed: false };
        alerts.push(alert);
        return () => { alert.closed = true; };
      } : undefined,
      schedule: (callback, delay) => { const handle = {}; timers.set(handle, { callback, delay }); return handle; },
      cancel: handle => timers.delete(handle),
    });
    service.setWindowState(true, foreground);
    services.push(service);
    return service;
  };
  t.after(() => {
    for (const service of services) service.dispose();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const poll = async service => {
    const { callback, delay } = timers.get(service.timer);
    now += delay;
    callback();
    await service.request;
  };
  return { make, notice, alerts, timers, directory, poll, now: () => now, setNow: value => { now = value; }, setItems: value => { items = value; }, fetches: () => fetches };
}

test('first sight fixes the channel, activation and revision deduplication survive focus changes', async t => {
  const f = fixture(t);
  const service = f.make();
  service.importHistory({});
  f.setItems([f.notice]);
  await service.refresh();
  assert.equal(service.snapshot().pending, f.notice);
  assert.deepEqual(service.snapshot().notices, []);
  assert.deepEqual(f.alerts, []);
  service.setWindowState(true, false);
  assert.equal(service.snapshot().pending, null);
  assert.equal(f.alerts.length, 0);
  await service.refresh();
  assert.equal(f.alerts.length, 0);
  const revised = { ...f.notice, revision: 2 };
  f.setItems([revised]);
  await service.refresh();
  service.setWindowState(false, false);
  assert.equal(service.snapshot().pending, null);
  assert.equal(f.alerts.length, 1);
  f.alerts[0].open();
  assert.equal(service.snapshot().requested, revised);
  service.acknowledge(revised.id, revised.revision);
  assert.deepEqual(service.snapshot().notices, [revised]);
  assert.equal(f.alerts[0].closed, true);
  service.setWindowState(false, false);
  f.setItems([{ ...f.notice, revision: 3 }]);
  await service.refresh();
  assert.equal(f.alerts.length, 2);
  assert.deepEqual(service.snapshot().notices, []);
  const reopened = f.make();
  reopened.setWindowState(false, false);
  await reopened.refresh();
  assert.equal(f.alerts.length, 2);
  f.setItems([]);
  await service.refresh();
  assert.equal(f.alerts[1].closed, true);
});

test('migration, scope and expiry remain effective when the app resumes and native notifications are unavailable', async t => {
  const f = fixture(t, { foreground: false, notify: false });
  const service = f.make();
  const specific = { ...f.notice, audience: 'yibin', network: 'wired' };
  f.setItems([specific]);
  service.setWindowState(false, false);
  await service.refresh();
  service.importHistory({ [specific.id]: { revision: specific.revision, expiresAt: specific.endsAt } });
  service.setWindowState(true, false);
  assert.deepEqual(service.snapshot().notices, []);
  service.setScope({ settings: { profileId: 'builtin-cdut-yibin-ruijie' }, network: { wireConnected: true } });
  assert.deepEqual(service.snapshot().notices, [specific]);
  f.setItems([{ ...specific, revision: 2 }]);
  service.suspend();
  await service.refresh();
  assert.equal(f.fetches(), 1);
  await service.resume();
  assert.equal(f.fetches(), 2);
  assert.equal(service.snapshot().pending, null);
  service.setWindowState(true, true);
  assert.equal(service.snapshot().pending.revision, 2);
  assert.equal(f.timers.get(service.timer).delay, 10_000);
  f.setNow(specific.endsAt);
  assert.equal(service.snapshot().pending, null);
});

test('foreground changes join the running request or check once when the ten-second poll is due', async t => {
  const f = fixture(t);
  const service = f.make();
  const startup = service.refresh();
  assert.equal(service.refreshIfStale(), startup);
  await startup;
  const [timer] = f.timers.keys();
  for (let i = 0; i < 30; i++) await service.refreshIfStale();
  f.setNow(10_999);
  await service.refreshIfStale();
  assert.equal(f.fetches(), 1);
  assert.ok(f.timers.has(timer));
  f.setNow(11_000);
  await service.refreshIfStale();
  assert.equal(f.fetches(), 2);
  service.suspend();
  await service.resume();
  assert.equal(f.fetches(), 3);
  assert.equal(f.timers.size, 1);
});

test('one staggered start survives a simultaneous focus, then polling uses request start times in the tray', async t => {
  const f = fixture(t, { random: () => 0.75 });
  const starts = [];
  const service = f.make(() => {
    starts.push(f.now());
    f.setNow(f.now() + 3_700);
    return [];
  });
  service.start();
  service.start();
  await service.refreshIfStale();
  assert.equal(f.fetches(), 0);
  assert.equal(f.timers.size, 1);
  assert.equal(f.timers.get(service.timer).delay, 750);
  await f.poll(service);
  service.setWindowState(true, false);
  await f.poll(service);
  service.setWindowState(false, false);
  await f.poll(service);
  assert.deepEqual(starts, [1_750, 11_750, 21_750]);
  assert.equal(f.timers.size, 1);
  service.dispose();
  assert.equal(f.timers.size, 0);
});

test('a sleeping or closed process cannot replay a delayed pre-sleep response or catch up old polls', async t => {
  const f = fixture(t, { foreground: false });
  let finish;
  const service = f.make(i => i === 1 ? new Promise(resolve => { finish = resolve; }) : []);
  service.importHistory({});
  const initial = service.refresh();
  await Promise.resolve();
  service.suspend();
  f.setNow(600_000);
  const resumed = service.resume();
  assert.equal(initial, resumed);
  assert.equal(service.refreshIfStale(), initial);
  assert.equal(f.fetches(), 1);
  finish([{ ...f.notice, endsAt: 900_000 }]);
  await resumed;
  assert.equal(f.fetches(), 2);
  assert.deepEqual(f.alerts, []);
  assert.equal(f.timers.size, 1);
  assert.equal(f.timers.get(service.timer).delay, 10_000);
  service.suspend();
  assert.equal(f.timers.size, 0);
  service.dispose();
  await service.resume();
  assert.equal(f.fetches(), 2);
});

test('failed reads back off, do not replay cached notices, and recover to normal cadence', async t => {
  const f = fixture(t, { foreground: false });
  const service = f.make(i => {
    if (i > 1 && i < 8) throw new Error('offline');
    return [{ ...f.notice, endsAt: 9_000_000 }];
  });
  service.importHistory({});
  await service.refresh();
  for (const wait of [20_000, 40_000, 80_000, 160_000, 300_000, 300_000]) {
    await f.poll(service);
    assert.equal(f.timers.get(service.timer).delay, wait);
    const before = f.fetches();
    await service.refreshIfStale();
    assert.equal(f.fetches(), before);
    assert.deepEqual(service.snapshot().unreadIds, [f.notice.id]);
    assert.equal(f.alerts.length, 1);
  }
  await f.poll(service);
  assert.equal(f.timers.get(service.timer).delay, 10_000);
  assert.equal(f.alerts.length, 1);
});

test('429 respects the server deadline through focus and wake without issuing repeated requests', async t => {
  const f = fixture(t);
  let calls = 0;
  const online = new OnlineService({ directory: f.directory, origin: 'https://example.invalid', now: f.now,
    fetchRequest: async () => ++calls === 1 ? new Response(null, { status: 429, headers: { 'Retry-After': '600' } }) :
      Response.json({ items: [] }),
  });
  t.after(() => online.dispose());
  const service = f.make(() => online.announcements());
  await service.refresh();
  assert.equal(f.timers.get(service.timer).delay, 600_000);
  service.suspend();
  f.setNow(100_000);
  await service.resume();
  await service.refreshIfStale();
  assert.equal(f.timers.size, 1);
  assert.equal(f.timers.get(service.timer).delay, 501_000);
  assert.equal(f.fetches(), 1);
  await f.poll(service);
  assert.equal(calls, 2);
  assert.equal(f.timers.get(service.timer).delay, 10_000);
});

test('wake checks once after an offline failure and does not replay missed intervals', async t => {
  const f = fixture(t);
  const service = f.make(i => {
    if (i === 1) throw new Error('offline');
    return [];
  });
  await service.refresh();
  service.suspend();
  f.setNow(4_000);
  await service.resume();
  await service.resume();
  assert.equal(f.fetches(), 2);
  assert.equal(f.timers.size, 1);
  assert.equal(f.timers.get(service.timer).delay, 10_000);
});

test('reconnecting in the tray expedites an offline retry but never supersedes the server deadline', async t => {
  const f = fixture(t, { foreground:false });
  const service = f.make(i => {
    if (i === 1) throw new Error('offline');
    if (i === 2) throw Object.assign(new Error('busy'), { retryAt:84000 });
    return [];
  });
  await service.refresh();
  f.setNow(4000);
  service.networkRestored();
  assert.equal(f.timers.get(service.timer).delay, 1);
  await f.poll(service);
  service.networkRestored();
  assert.equal(f.timers.get(service.timer).delay, 79999);
  await f.poll(service);
  service.networkRestored();
  assert.equal(f.fetches(), 3);
  assert.equal(f.timers.get(service.timer).delay, 10000);
});
