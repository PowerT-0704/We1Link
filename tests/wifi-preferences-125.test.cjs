'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { YibinService, YibinNetwork } = require('../electron/yibin.cjs');
const { defaultProfile } = require('../electron/profiles.cjs');

const student = '20261234';
const carrier = student + '@ct';
const account = username => ({ username, password:'test-only', rememberPassword:true });
const free = { index:4, networkId:randomUUID(), type:'wireless', label:'CDUTYB-WEB', ssid:'CDUTYB-WEB',
  savedProfile:false, addresses:['192.0.2.4'] };
const wired = { index:3, networkId:randomUUID(), type:'wired', label:'Ethernet', addresses:['192.0.2.3'] };

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'we1link-wifi-pref-'));
  const clients = [], calls = [];
  const observer = { ready:true, wireConnected:false, rows:[],
    route:async (_, index) => observer.rows.find(row => row.index === index) };
  function start() {
    const service = new YibinService({
      directory, platform:'win32',
      network:new YibinNetwork(observer, { resolve:async () => ({ address:'192.0.2.1' }) }),
      safeStorage:{ isEncryptionAvailable:() => true, encryptString:s => Buffer.from(s), decryptString:b => b.toString() },
      operation:async (profile, action, context) => {
        calls.push(action === 'login' ? context.username : action);
        return { online:action === 'login' || action === 'status' && observer.wireConnected, portalUrl:profile.homepage };
      },
    });
    clients.push(service);
    return service;
  }
  t.after(() => {
    for (const client of clients) client.dispose();
    fs.rmSync(directory, { recursive:true, force:true });
  });
  return { start, observer, calls };
}

test('wireless mode enables association atomically, auto keeps it and an explicit opt-out persists', async t => {
  const { start, calls } = fixture(t);
  const service = start();
  service.setCredentials(account(carrier));
  assert.equal(service.snapshot().network.wifiBehavior, 'authenticate');
  const persist = service.persist.bind(service);
  let writes = 0;
  service.persist = data => { writes++; persist(data); };
  const wireless = service.setNetworkMode('wireless');
  assert.equal(writes, 1);
  assert.equal(wireless.network.wifiBehavior, 'join');
  assert.equal(wireless.settings.autoConnect, false);
  assert.equal(service.wifiPolicy().enabled, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(service.setNetworkMode('auto').network.wifiBehavior, 'join');
  await new Promise(resolve => setImmediate(resolve));
  service.setNetworkMode('wireless');
  await new Promise(resolve => setImmediate(resolve));
  service.setWifiBehavior('authenticate');
  const restored = start();
  assert.equal(restored.snapshot().network.mode, 'wireless');
  assert.equal(restored.snapshot().network.wifiBehavior, 'authenticate');
  assert.equal(restored.wifiPolicy().enabled, false);
  assert.equal(restored.setNetworkMode('auto').network.wifiBehavior, 'authenticate');
  assert.deepEqual(calls, []);
});

test('a verified wired return saves auto without changing wireless opt-in', async t => {
  const { start, observer } = fixture(t);
  const service = start();
  service.prepareWelcome(false);
  service.finishWelcome({ ...account(carrier), privacyAcknowledged:true, participate:true, networkMode:'wireless' });
  assert.equal(service.snapshot().network.wifiBehavior, 'join');
  observer.wireConnected = true;
  observer.rows = [wired];
  await service.onNetworkChanged();
  const saved = start().snapshot();
  assert.equal(saved.network.mode, 'auto');
  assert.equal(saved.network.wifiBehavior, 'join');
  assert.equal(saved.settings.autoConnect, false);
});

test('new student onboarding enables free Wi-Fi without authorizing startup authentication or changing carrier defaults', async t => {
  const { start, observer, calls } = fixture(t);
  const service = start();
  service.prepareWelcome(false);
  service.finishWelcome({ ...account(student), privacyAcknowledged:true, participate:true, networkMode:'auto' });
  assert.equal(service.snapshot().network.wifiBehavior, 'join');
  assert.equal(service.wifiPolicy().enabled, true);
  assert.deepEqual(service.wifiCandidates(), [free.ssid]);
  observer.rows = [free];
  await service.initialize();
  assert.equal(service.snapshot().settings.autoConnect, false);
  assert.ok(calls.every(action => action === 'status'));
  const restored = start();
  assert.equal(restored.snapshot().network.wifiBehavior, 'join');
  assert.equal(restored.setCredentials(account(carrier)).network.wifiBehavior, 'authenticate');
});

test('an added student overrides wired-only for free Wi-Fi while preserving mode and independent switches', t => {
  const { start, observer } = fixture(t);
  const service = start();
  service.completeOnboarding({ ...account(carrier), networkMode:'wired' });
  observer.wireConnected = true;
  observer.rows = [wired, free];
  const first = service.setCredentials(account(student));
  assert.equal(first.network.mode, 'wired');
  assert.equal(first.network.wifiBehavior, 'join');
  assert.deepEqual(service.campusLinks(), [free]);
  assert.equal(service.wifiPolicy().enabled, true);
  assert.throws(() => service.setWifiBehavior('bad'), /模式无效/);
  service.setWifiBehavior('authenticate');
  service.setStartupAccount(carrier);
  assert.equal(service.snapshot().network.wifiBehavior, 'authenticate');
  assert.equal(service.wifiPolicy().enabled, false);
  service.setWifiBehavior('join');
  const restored = start();
  assert.equal(restored.snapshot().network.wifiBehavior, 'join');
  assert.equal(restored.setStartupAccount(student).network.wifiBehavior, 'authenticate');
  assert.equal(restored.setCredentials(account('20261235')).network.wifiBehavior, 'authenticate');
  assert.equal(restored.setStartupAccount(carrier).network.wifiBehavior, 'join');
});

test('a selected secondary student uses the student switch while the startup account remains a carrier', async t => {
  const { start, observer, calls } = fixture(t);
  const service = start();
  service.setCredentials(account(carrier));
  observer.rows = [free];
  const selected = await service.connectAccount({ ...account(student), profileId:defaultProfile.id });
  assert.equal(selected.settings.username, carrier);
  assert.equal(selected.selectedAccount.username, student);
  assert.equal(selected.network.wifiBehavior, 'join');
  assert.deepEqual(calls, [student]);
  service.setWifiBehavior('authenticate');
  service.setWifiBehavior('join');
  const restored = start();
  assert.equal(restored.snapshot().network.wifiBehavior, 'authenticate');
  assert.equal(restored.setStartupAccount(student).network.wifiBehavior, 'join');
});

for (const behavior of ['authenticate', 'join']) {
  for (const secondary of [false, true]) {
    test('legacy student inherits ' + behavior + ', secondary=' + secondary, t => {
      const { start } = fixture(t);
      const first = start();
      first.setCredentials(account(student));
      if (secondary) first.setCredentials(account(carrier));
      // The previous release omitted the entire block when all values were defaults.
      const legacy = JSON.parse(fs.readFileSync(first.file, 'utf8'));
      if (behavior === 'authenticate') delete legacy.networkPreferences;
      else legacy.networkPreferences = { mode:'auto', wifiBehavior:behavior, records:[] };
      const original = JSON.stringify(legacy);
      fs.writeFileSync(first.file, original);
      const client = start();
      assert.equal(fs.readFileSync(first.file, 'utf8'), original);
      if (secondary) client.setStartupAccount(student);
      assert.equal(client.snapshot().network.wifiBehavior, behavior);
      client.setWifiBehavior(behavior === 'join' ? 'authenticate' : 'join');
      const reloaded = start();
      assert.notEqual(reloaded.snapshot().network.wifiBehavior, behavior);
      assert.equal(reloaded.setCredentials(account(carrier)).network.wifiBehavior, behavior);
    });
  }
}
