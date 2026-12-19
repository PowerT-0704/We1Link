'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter, once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { createGuardJournal } = require('../electron/guard-journal.cjs');

const retention = 48 * 60 * 60 * 1000;
const maxBytes = 4 * 1024 * 1024;
const start = Date.UTC(2026, 11, 18);
const row = (time, code = 'login-limit', medium = 'wired', count = 1) => ({ time, code, medium, count });

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'we1link-guard-journal-'));
  const file = path.join(directory, 'guard-journal.jsonl');
  const marker = path.join(directory, 'guard-journal.disabled');
  const journals = [];
  let time = start;
  t.after(async () => {
    for (const journal of journals) await journal.close();
    fs.rmSync(file, { force: true });
    fs.rmSync(marker, { force: true });
    fs.rmdirSync(directory);
  });
  return {
    file, marker, directory,
    open(options) {
      const journal = createGuardJournal({ directory, now: () => time, ...options });
      journals.push(journal);
      return journal;
    },
    advance(ms) { time += ms; },
    read: () => fs.readFileSync(file, 'utf8').trimEnd().split('\n').map(line => JSON.parse(line)),
  };
}

async function waitFor(condition) {
  const deadline = Date.now() + 3000;
  while (!condition()) {
    assert.ok(Date.now() < deadline, 'timed out waiting for journal I/O');
    await delay(5);
  }
}

test('manual device checks retain only route categories and the final outcome', async t => {
  const f = fixture(t), journal = f.open();
  const codes = ['device-route-virtual','device-route-timeout','device-read-failed','device-list-ready'];
  for (const code of codes) assert.equal(journal.record(code,'wired'),true);
  assert.equal(journal.record('device-route-192.0.2.8','wired'),false);
  await journal.close();
  assert.deepEqual(f.read(),codes.map(code => row(start,code)));
});

test('idle monitoring creates no log and untrusted input never reaches disk', async t => {
  const f = fixture(t), journal = f.open();
  assert.deepEqual(journal.status(), { enabled: true, available: true });
  const secret = 'test-user:test-password@192.0.2.1/?ssid=test-wifi&mac=00:11:22:33:44:55';
  const raw = { toString() { throw new Error('must never stringify'); } };
  for (const bad of ['poll', secret, '__proto__', raw, null, 1]) {
    assert.equal(journal.record(bad), false);
    assert.equal(journal.record('login-success', bad), false);
  }
  for (const count of [-1, 0, 0.5, Infinity, NaN, 2026123456, secret, raw]) {
    assert.equal(journal.record('wire-down', 'wired', count), false);
  }
  await journal.flush();
  assert.deepEqual(fs.readdirSync(f.directory), []);
  assert.equal(journal.record('quiet-enter'), true);
  assert.equal(journal.record('wifi-connected', 'free', 1, secret), true);
  await journal.flush();
  assert.deepEqual(f.read(), [row(start, 'quiet-enter', 'unknown'), row(start, 'wifi-connected', 'free')]);
});

test('a burst of repeated failures is counted by medium in one asynchronous append', async t => {
  const f = fixture(t), journal = f.open({ flushIntervalMs: 15 });
  const writes = t.mock.method(fs.promises, 'appendFile');
  for (let i = 0; i < 50000; i++) journal.record('verify-read-timeout', 'wired');
  journal.record('verify-read-timeout', 'wireless', 3);
  assert.equal(writes.mock.callCount(), 0);
  assert.equal(fs.existsSync(f.file), false);
  await waitFor(() => writes.mock.callCount() > 0);
  await journal.flush();
  assert.equal(writes.mock.callCount(), 1);
  assert.deepEqual(f.read(), [
    row(start, 'verify-read-timeout', 'wired', 50000), row(start, 'verify-read-timeout', 'wireless', 3),
  ]);
});

test('individual login attempts and recovery transitions retain their times within a batch', async t => {
  const f = fixture(t), journal = f.open();
  const expected = [];
  const sequence = [
    [0, 'wire-down'], [500, 'wire-up'], [1000, 'wire-down'], [1300, 'wire-up'],
    [3000, 'login-submit'], [3050, 'login-limit'], [7000, 'login-submit'], [7050, 'login-limit'],
    [15000, 'login-submit'], [15100, 'login-success'], [15110, 'guard-active'],
    [16000, 'quiet-enter'], [17500, 'quiet-exit'], [18200, 'quiet-enter'], [19500, 'quiet-exit'],
  ];
  let elapsed = 0;
  for (const [at, code] of sequence) {
    f.advance(at - elapsed);
    elapsed = at;
    journal.record(code, 'wired');
    if (at !== 7050) expected.push(row(start + at, code, 'wired', code === 'login-limit' ? 2 : 1));
  }
  await journal.flush();
  assert.deepEqual(f.read(), expected);
});

test('an event storm stays bounded while reserving space for new outcomes', async t => {
  const f = fixture(t), journal = f.open();
  for (let i = 0; i < 50000; i++) journal.record(i % 2 ? 'wire-up' : 'wire-down', 'wired');
  journal.record('login-success', 'wireless');
  await journal.close();
  const rows = f.read();
  assert.ok(rows.length <= 256);
  assert.equal(rows.reduce((n, r) => n + r.count, 0), 50001);
  assert.deepEqual(rows.at(-1), row(start, 'login-success', 'wireless'));
});

test('a stalled append keeps later failures in one bounded batch across timer deadlines', async t => {
  const f = fixture(t), journal = f.open({ flushIntervalMs: 10 });
  const append = fs.promises.appendFile;
  let release;
  const stalled = new Promise(resolve => { release = resolve; });
  const writes = t.mock.method(fs.promises, 'appendFile', async (...args) => {
    await stalled;
    return append(...args);
  });
  try {
    journal.record('wire-up', 'wired');
    await waitFor(() => writes.mock.callCount() === 1);
    for (let i = 0; i < 3; i++) {
      journal.record('portal-failure', 'wired');
      await delay(20);
    }
  } finally { release(); }
  await journal.close();
  assert.equal(writes.mock.callCount(), 2);
  assert.deepEqual(f.read(), [row(start, 'wire-up'), row(start, 'portal-failure', 'wired', 3)]);
});

test('startup removes expired, unknown, future and corrupt data and strips unapproved fields', async t => {
  const f = fixture(t);
  fs.writeFileSync(f.file, [
    JSON.stringify(row(start - retention)), JSON.stringify(row(start - retention + 1)),
    JSON.stringify(row(start + 1)), JSON.stringify(row(start, 'unknown-event')),
    JSON.stringify(row(start, 'login-limit', 'untrusted-wifi')), JSON.stringify(row(start, 'login-limit', 'wired', 0)),
    'null', 'unparseable', JSON.stringify({ ...row(start), raw: 'test-secret' }), '{"time":',
  ].join('\n'));
  const journal = f.open();
  await journal.flush();
  assert.deepEqual(f.read(), [row(start - retention + 1), row(start)]);
  f.advance(1);
  await journal.flush();
  assert.deepEqual(f.read(), [row(start)]);
  journal.record('login-limit', 'wireless');
  f.advance(retention);
  await journal.close();
  assert.equal(fs.existsSync(f.file), false);
});

test('low-frequency cleanup also expires idle data without another record or user action', async t => {
  const f = fixture(t), journal = f.open({ cleanupIntervalMs: 15 });
  journal.record('guard-active');
  await journal.flush();
  assert.equal(fs.existsSync(f.file), true);
  f.advance(retention);
  await waitFor(() => !fs.existsSync(f.file));
  assert.equal(journal.status().available, true);
});

test('clear waits for an in-flight write, discards buffered events and preserves only later events', async t => {
  const f = fixture(t), journal = f.open();
  const append = fs.promises.appendFile;
  let cleared;
  t.mock.method(fs.promises, 'appendFile', async (...args) => {
    if (!cleared) {
      journal.record('login-limit', 'wired');
      cleared = journal.clear();
      journal.record('login-success', 'wireless');
    }
    return append(...args);
  });
  journal.record('wire-down', 'wired');
  await journal.flush();
  assert.ok(cleared);
  await cleared;
  assert.equal(fs.existsSync(f.file), false);
  await journal.flush();
  assert.deepEqual(f.read(), [row(start, 'login-success', 'wireless')]);
  await journal.setEnabled(true);
  await journal.close();
  assert.deepEqual(f.read(), [row(start, 'login-success', 'wireless')]);
});

test('disabling discards queued and pending records and persists through restart and a stale file', async t => {
  const f = fixture(t), journal = f.open();
  journal.record('login-limit');
  const writing = journal.flush();
  journal.record('login-submit');
  const disabling = journal.setEnabled(false);
  assert.equal(journal.record('login-success'), false);
  await Promise.all([writing, disabling, journal.close()]);
  assert.deepEqual(fs.readdirSync(f.directory), ['guard-journal.disabled']);
  fs.writeFileSync(f.file, JSON.stringify(row(start)) + '\n');
  const restarted = f.open();
  assert.deepEqual(restarted.status(), { enabled: false, available: true });
  assert.equal(restarted.record('guard-active'), false);
  await restarted.clear();
  assert.equal(fs.existsSync(f.file), false);
  assert.equal(fs.existsSync(f.marker), true);
  await restarted.setEnabled(true);
  assert.equal(fs.existsSync(f.marker), false);
  restarted.record('release-gone', 'wired');
  await restarted.close();
  assert.deepEqual(f.read(), [row(start, 'release-gone')]);
});

test('close drains the last batch once, stops both timers and rejects further activity', async t => {
  const f = fixture(t), journal = f.open({ flushIntervalMs: 10, cleanupIntervalMs: 10 });
  journal.record('handoff-expired', 'wired');
  await Promise.all([journal.close(), journal.close()]);
  assert.equal(journal.record('wire-up'), false);
  await journal.clear();
  await journal.setEnabled(false);
  f.advance(retention);
  await delay(35);
  assert.deepEqual(f.read(), [row(start, 'handoff-expired')]);
});

test('rotation never exceeds 4 MiB and an oversized foreign file is discarded before reading', async t => {
  const f = fixture(t);
  const line = JSON.stringify(row(start)) + '\n';
  fs.writeFileSync(f.file, line.repeat(Math.floor(maxBytes / line.length)));
  const journal = f.open();
  journal.record('wire-up', 'wired');
  journal.record('address-ready', 'wired');
  await journal.close();
  assert.ok(fs.statSync(f.file).size <= maxBytes);
  const rows = f.read();
  assert.ok(rows.length > 2);
  assert.deepEqual(rows.slice(-2), [row(start, 'wire-up'), row(start, 'address-ready')]);
  fs.truncateSync(f.file, maxBytes + 1);
  const reads = t.mock.method(fs.promises, 'readFile');
  const restarted = f.open();
  await restarted.flush();
  assert.equal(reads.mock.callCount(), 0);
  assert.equal(fs.existsSync(f.file), false);
});

test('I/O failures resolve as unavailable and explicit clearing can recover without replay', async t => {
  const f = fixture(t), journal = f.open();
  journal.record('quiet-exit');
  const fail = async () => { throw new Error('simulated disk error'); };
  const writes = t.mock.method(fs.promises, 'appendFile', fail);
  assert.deepEqual(await journal.flush(), { enabled: true, available: false });
  assert.equal(journal.record('login-limit'), false);
  writes.mock.restore();
  assert.deepEqual(await journal.clear(), { enabled: true, available: true });
  journal.record('guard-paused');
  await journal.close();
  assert.deepEqual(f.read(), [row(start, 'guard-paused', 'unknown')]);
  const reads = t.mock.method(fs.promises, 'readFile', fail);
  const restarted = f.open();
  assert.equal((await restarted.flush()).available, false);
  reads.mock.restore();
  assert.deepEqual(await restarted.setEnabled(false), { enabled: false, available: true });
  assert.equal(fs.existsSync(f.file), false);
});

// Keep Electron before app readiness. Exercise the real handlers, trust boundary,
// preload surface and exit listener without starting a window or network service.
function desktop(f) {
  const handlers = new Map();
  const journal = f.open();
  const service = { appInfo: { needsOnboarding: false }, disposals: 0, dispose() { this.disposals++; } };
  const app = Object.assign(new EventEmitter(), {
    setName() {}, setPath() {}, getPath: () => f.directory, requestSingleInstanceLock: () => true,
    whenReady: () => new Promise(() => {}),
    quit() {
      let blocked = false;
      app.emit('before-quit', { preventDefault() { blocked = true; } });
      if (!blocked) app.emit('quit');
      return !blocked;
    },
  });
  const electron = { app, ipcMain: { handle: (name, fn) => handlers.set(name, fn), on() {} } };
  const folder = path.resolve(__dirname, '../electron');
  const context = vm.createContext({
    __dirname: folder, process: { env: {} }, URL, setTimeout, clearTimeout,
    require(name) {
      if (name === 'electron') return electron;
      if (name.startsWith('node:')) return require(name);
      if (name === './windows-identity.cjs') return { setIdentity() {} };
      return {};
    },
  });
  vm.runInContext(fs.readFileSync(path.join(folder, 'main.cjs'), 'utf8'), context);
  const senderFrame = { url: vm.runInContext('indexUrl', context) };
  const sender = { mainFrame: senderFrame };
  const event = { senderFrame, sender };
  const initialize = vm.runInContext('(j, s, w) => { guardJournal = j; service = s; win = w; registerIpc(); }', context);
  initialize(journal, service, { webContents: sender, isDestroyed: () => false });
  let api;
  vm.runInNewContext(fs.readFileSync(path.join(folder, 'preload.cjs'), 'utf8'), {
    require: () => ({
      contextBridge: { exposeInMainWorld(name, value) { if (name === 'campus') api = value; } },
      ipcRenderer: { invoke: (name, ...args) => handlers.get(name)(event, ...args) },
    }),
  });
  return { app, api, service, journal, senderFrame, tray: context.trayGuardText };
}

test('guard journal IPC only exposes controls and status to the trusted onboarded frame', async t => {
  const f = fixture(t), { api, journal, senderFrame, service } = desktop(f);
  assert.deepEqual(Object.keys(api).filter(name => /guardJournal/i.test(name)).sort(),
    ['clearGuardJournal', 'getGuardJournal', 'setGuardJournalEnabled']);
  assert.deepEqual(await api.getGuardJournal(), { enabled: true, available: true });
  await assert.rejects(api.setGuardJournalEnabled('false'), /开关无效/);
  service.appInfo.needsOnboarding = true;
  await assert.rejects(api.clearGuardJournal(), /首次引导/);
  service.appInfo.needsOnboarding = false;
  journal.record('login-limit');
  await journal.flush();
  assert.deepEqual(await api.clearGuardJournal(), { enabled: true, available: true });
  assert.equal(fs.existsSync(f.file), false);
  assert.deepEqual(await api.setGuardJournalEnabled(false), { enabled: false, available: true });
  senderFrame.url = 'https://invalid.example/';
  await assert.rejects(api.setGuardJournalEnabled(true), /不受信任/);
  await assert.rejects(api.getGuardJournal(), /不受信任/);
  assert.equal(journal.record('login-limit'), false);
});

test('repeated exit signals wait for one final write and release services only once', async t => {
  const f = fixture(t), { app, service, journal } = desktop(f);
  journal.record('guard-paused', 'wireless');
  const finished = once(app, 'quit');
  assert.equal(app.quit(), false);
  assert.equal(app.quit(), false);
  await finished;
  assert.equal(service.disposals, 1);
  assert.deepEqual(f.read(), [row(start, 'guard-paused', 'wireless')]);
});

test('tray distinguishes incomplete free portal parameters from a physical outage', t => {
  const { tray } = desktop(fixture(t));
  const snapshot = { settings: { autoReconnect: true, reconnectIntervalSeconds: 30 }, connection: {}, recovery: 'quiet' };
  assert.equal(tray(snapshot), '夜间节能中 · 每 5 分钟检查');
  snapshot.quietReason = 'free-parameters';
  assert.equal(tray(snapshot), '夜间节能中 · 免费校园网认证参数暂不完整 · 每 5 分钟复核');
  snapshot.settings.reconnectIntervalSeconds = 3600;
  assert.equal(tray(snapshot), '夜间节能中 · 免费校园网认证参数暂不完整 · 每 3600 秒复核');
  snapshot.connection.reconnectPaused = true;
  assert.equal(tray(snapshot), '守护已暂停，请查看活动日志');
});

test('tray shows offline WIFI-STU, verification, manual handling and retained wireless accurately', t => {
  const { tray } = desktop(fixture(t));
  const snapshot = { settings:{ autoReconnect:true }, network:{ access:'dorm-wifi', label:'WIFI-STU', activeMedium:'wireless' },
    connection:{ status:'idle', checkedAt:'2026-12-18T08:00:00.000Z', monitoring:true } };
  assert.match(tray(snapshot), /WIFI-STU，尚未通过校园网认证/);
  const deviceLimit = { active:true, medium:'wireless', phase:'waiting', retryAt:Date.now()+60000, attempts:1, maxAttempts:5, canAssist:true };
  assert.match(tray({ ...snapshot, deviceLimit }), /设备数受限.*重试无线 2\/5.*手动处理/);
  assert.match(tray({ ...snapshot, deviceLimit:{ ...deviceLimit, phase:'manual' } }), /重试已暂停/);
  for (const [dormReadiness, message] of [['identifying',/Windows 正在识别/], ['rechecking',/正在重新核验/], ['unconfirmed',/未能核验/]]) {
    const result = tray({ ...snapshot, deviceLimit, dormReadiness });
    assert.match(result, message);
    assert.doesNotMatch(result, /重试无线|守护中/);
  }
  assert.match(tray({ ...snapshot, connection:{ ...snapshot.connection, status:'connected' },
    deviceLimit:{ ...deviceLimit, medium:'wired' } }), /无线守护中.*重试有线/);
});
