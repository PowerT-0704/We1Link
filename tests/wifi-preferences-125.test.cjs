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
  function start(version = '1.3.0') {
    const service = new YibinService({
      directory, version, platform:'win32',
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
  assert.equal(service.snapshot().network.wifiBehavior, 'join');
  assert.equal(service.snapshot().network.smartHandoff, true);
  assert.equal(service.wifiPolicy().enabled, true);
  service.setWifiBehavior('authenticate');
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

test('both account types start with Wi-Fi enabled without authorizing startup authentication', async t => {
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
  assert.equal(restored.setCredentials(account(carrier)).network.wifiBehavior, 'join');
  assert.equal(restored.snapshot().settings.autoConnect, false);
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
  assert.equal(service.snapshot().network.wifiBehavior, 'join');
  assert.equal(service.wifiPolicy().enabled, false);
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
  service.setWifiBehavior('authenticate');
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

for (const behavior of [undefined, 'authenticate', 'join']) {
  for (const secondary of [false, true]) {
    test('legacy shared switch ' + behavior + ' migrates both account types, secondary=' + secondary, t => {
      const { start } = fixture(t);
      const first = start();
      first.setCredentials(account(student));
      if (secondary) first.setCredentials(account(carrier));
      // The previous release omitted the entire block when all values were defaults.
      const legacy = JSON.parse(fs.readFileSync(first.file, 'utf8'));
      if (behavior === undefined) delete legacy.networkPreferences;
      else legacy.networkPreferences = { mode:'auto', wifiBehavior:behavior, records:[] };
      const original = JSON.stringify(legacy);
      fs.writeFileSync(first.file, original);
      const client = start();
      assert.equal(fs.readFileSync(first.file, 'utf8'), original);
      if (secondary) client.setStartupAccount(student);
      assert.equal(client.snapshot().network.wifiBehavior, 'join');
      client.setWifiBehavior('authenticate');
      const reloaded = start();
      assert.equal(reloaded.snapshot().network.wifiBehavior, 'authenticate');
      assert.equal(reloaded.setCredentials(account(carrier)).network.wifiBehavior, 'join');
    });
  }
}

for (const disabled of ['wifi', 'handoff', 'both']) {
  test('v1.2.9 opt-outs reset once and later releases retain disabled ' + disabled, t => {
    const { start, calls } = fixture(t);
    const first = start();
    first.setCredentials(account(student));
    first.setCredentials(account(carrier));
    const legacy = JSON.parse(fs.readFileSync(first.file, 'utf8'));
    const record = { id:randomUUID(), networkId:wired.networkId, type:wired.type, label:wired.label,
      profileId:defaultProfile.id, portal:new URL(defaultProfile.homepage).origin };
    legacy.networkPreferences = { mode:'auto', wifiPreference:'dorm', records:[record],
      wifiBehavior:'authenticate', studentWifiBehavior:'authenticate', smartHandoff:false };
    legacy.settings.autoReconnect = false;
    const original = JSON.stringify(legacy);
    fs.writeFileSync(first.file, original);

    const client = start();
    assert.equal(fs.readFileSync(first.file, 'utf8'), original);
    assert.equal(client.snapshot().network.wifiBehavior, 'join');
    assert.equal(client.snapshot().network.smartHandoff, true);
    assert.equal(client.wifiPolicy().enabled, true);
    if (disabled !== 'handoff') client.setWifiBehavior('authenticate');
    if (disabled !== 'wifi') client.setSmartHandoff(false);

    const saved = JSON.parse(fs.readFileSync(first.file, 'utf8'));
    assert.deepEqual(saved.settings, legacy.settings);
    assert.deepEqual(saved.credential, legacy.credential);
    assert.deepEqual(saved.savedAccounts, legacy.savedAccounts);
    assert.deepEqual(saved.networkPreferences.records, [record]);
    assert.equal(saved.networkPreferences.wifiPreference, 'dorm');
    for (const version of ['1.3.0', '1.3.1']) {
      const restored = start(version);
      assert.equal(restored.snapshot().network.wifiBehavior, disabled === 'handoff' ? 'join' : 'authenticate');
      assert.equal(restored.snapshot().network.smartHandoff, disabled === 'wifi');
      assert.equal(restored.setStartupAccount(student).network.wifiBehavior, 'join');
      restored.setStartupAccount(carrier);
    }
    assert.deepEqual(calls, []);
  });
}

test('a failed first save leaves legacy data intact and a successful retry remembers the opt-out', t => {
  const { start } = fixture(t);
  const first = start();
  first.setCredentials(account(carrier));
  const legacy = JSON.parse(fs.readFileSync(first.file, 'utf8'));
  legacy.networkPreferences = { mode:'wired', records:[], wifiBehavior:'authenticate', smartHandoff:false };
  const original = JSON.stringify(legacy);
  fs.writeFileSync(first.file, original);
  const client = start();
  assert.equal(client.snapshot().network.mode, 'wired');
  assert.equal(client.wifiPolicy().enabled, false);
  const persist = client.persist;
  client.persist = () => { throw Error('write failed'); };
  assert.throws(() => client.setSmartHandoff(false), /write failed/);
  assert.equal(client.snapshot().network.smartHandoff, true);
  assert.equal(fs.readFileSync(first.file, 'utf8'), original);
  client.persist = persist;
  client.setSmartHandoff(false);
  assert.equal(start().snapshot().network.smartHandoff, false);
});
