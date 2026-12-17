'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { Announcements } = require('../electron/announcements.cjs');

function fixture(t, { foreground = true, notify = true } = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'campuslink-announcements-'));
  const timers = new Map();
  const alerts = [];
  const services = [];
  let now = 1_000;
  let items = [];
  let fetches = 0;
  const notice = { id: randomUUID(), revision: 1, startsAt: 0, endsAt: 10_000, audience: 'all', network: 'all', title: '维护公告', text: '正文' };
  const make = () => {
    const service = new Announcements({ directory, now: () => now, fetchNotices: async () => { fetches++; return items; },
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
  return { make, notice, alerts, timers, setNow: value => { now = value; }, setItems: value => { items = value; }, fetches: () => fetches };
}

test('visible unfocused windows can display announcements alongside a single system notification per revision', async t => {
  const f = fixture(t);
  const service = f.make();
  service.importHistory({});
  f.setItems([f.notice]);
  await service.refresh();
  assert.equal(service.snapshot().pending, f.notice);
  assert.deepEqual(service.snapshot().notices, []);
  assert.deepEqual(f.alerts, []);
  service.setWindowState(true, false);
  assert.equal(service.snapshot().pending, f.notice);
  assert.equal(f.alerts.length, 1);
  await service.refresh();
  service.setWindowState(false, false);
  assert.equal(service.snapshot().pending, null);
  assert.equal(f.alerts.length, 1);
  f.alerts[0].open();
  assert.equal(service.snapshot().requested, f.notice);
  service.acknowledge(f.notice.id, f.notice.revision);
  assert.deepEqual(service.snapshot().notices, [f.notice]);
  assert.equal(f.alerts[0].closed, true);
  service.setWindowState(false, false);
  f.setItems([{ ...f.notice, revision: 2 }]);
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
  assert.equal(service.snapshot().pending.revision, 2);
  assert.ok([...f.timers.values()].some(timer => timer.delay === 300_000));
  f.setNow(specific.endsAt);
  assert.equal(service.snapshot().pending, null);
});

test('foreground changes coalesce with startup and never postpone the five-minute background check', async t => {
  const f = fixture(t);
  const service = f.make();
  const startup = service.refresh();
  assert.equal(service.refreshIfStale(), startup);
  await startup;
  const [timer] = f.timers.keys();
  for (let i = 0; i < 30; i++) await service.refreshIfStale();
  f.setNow(20_999);
  await service.refreshIfStale();
  assert.equal(f.fetches(), 1);
  assert.ok(f.timers.has(timer));
  f.setNow(21_000);
  await service.refreshIfStale();
  assert.equal(f.fetches(), 2);
  service.suspend();
  await service.resume();
  assert.equal(f.fetches(), 3);
  assert.equal(f.timers.size, 1);
});
