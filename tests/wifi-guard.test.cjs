'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { YibinNetwork, YibinService } = require('../electron/yibin.cjs');
const { defaultProfile } = require('../electron/profiles.cjs');
const { CampusError } = require('../electron/transport.cjs');
const { readNetworkPreferences } = require('../electron/campus-network.cjs');
const { createWifiRoaming } = require('../electron/campus-wifi.cjs');

const wired = { index: 3, networkId: randomUUID(), type: 'wired', label: 'LAN', addresses: ['192.0.2.3'] };
const dorm = { index: 4, networkId: randomUUID(), type: 'wireless', label: 'WIFI-STU',
  networkName: 'Windows Alias', ssid: 'WIFI-STU', savedProfile: true, addresses: ['192.0.2.4'] };
const free = { ...dorm, label: 'CDUTYB-WEB', ssid: 'CDUTYB-WEB' };
const profileId = defaultProfile.id;
const record = row => ({ id: randomUUID(), networkId: row.networkId, type: row.type,
  label: row.label, profileId, portal: new URL(defaultProfile.homepage).origin });

function fixture(t, { row = dorm, mode = 'auto', user = '20261234@ct', reconnect = true, wire = false } = {}) {
  const actions = [];
  const driver = { ready: true, wireConnected: wire, rows: wire ? [wired, row] : [row],
    route: async (_, index) => driver.rows.find(a => a.index === index) };
  const service = new YibinService({
    directory: require('node:path').join(require('node:os').tmpdir(), randomUUID()),
    network: new YibinNetwork(driver), platform: 'win32',
    safeStorage: { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s), decryptString: b => b.toString() },
    operation: async (p, action, context) => {
      actions.push(action === 'login' ? context.username : action);
      return { online: action === 'login', portalUrl: p.homepage, message: 'test' };
    },
    confirmDorm: async () => { throw Error('unexpected prompt'); },
  });
  service.persist = () => {};
  service.completeOnboarding({ username: user, password: 'fixture', rememberPassword: true });
  service.saveSettings({ autoConnect: true, autoReconnect: reconnect });
  service.networkPreferences.mode = mode;
  service.networkPreferences.wifiBehavior = 'join';
  t.after(() => service.dispose());
  return { service, driver, actions };
}

test('saved WIFI-STU needs a verified portal, switches to free and back with the same Windows id', async t => {
  const { service, driver, actions } = fixture(t);
  await service.initialize();
  assert.deepEqual(actions, ['status', '20261234@ct']);
  for (const row of [free, dorm]) {
    driver.rows = [row];
    await service.onNetworkChanged();
  }
  assert.deepEqual(actions, ['status', '20261234@ct', 'status', '20261234', 'status', '20261234@ct']);
  assert.equal(service.snapshot().connection.monitoring, true);
  assert.equal(service.snapshot().network.records.length, 2);
  service.forgetNetwork(service.snapshot().network.records.find(r => r.label === free.label).id);
  assert.equal(service.snapshot().network.trusted, true);
});

test('disabling reconnect does not reuse startup consent on first runtime free network', async t => {
  const { service, driver, actions } = fixture(t, { reconnect: false });
  service.networkPreferences.records = [record(dorm)];
  await service.initialize();
  driver.rows = [free];
  await service.onNetworkChanged();
  assert.deepEqual(actions, ['status', '20261234@ct', 'status']);
});

test('student-only identity overrides stored wired/dorm preferences without overwriting them', async t => {
  const { service, actions } = fixture(t, { row: free, user:'20261234', mode:'wired', wire:true });
  service.networkPreferences.wifiPreference = 'dorm';
  await service.initialize();
  assert.deepEqual(actions, ['status', '20261234']);
  assert.equal(service.snapshot().network.freeOnly, true);
  assert.equal(service.snapshot().network.activeMedium, 'wireless');
  assert.deepEqual(service.wifiCandidates(), [free.label]);
  assert.equal(service.networkPreferences.mode, 'wired');
  assert.equal(service.networkPreferences.wifiPreference, 'dorm');
});

test('wireless preference persists, rejects invalid input, limits authentication and association', async t => {
  const { service, actions } = fixture(t);
  service.setWifiPreference('free');
  await service.initialize();
  assert.deepEqual(actions, []);
  assert.deepEqual(service.wifiCandidates(), [free.label]);
  assert.throws(() => service.setWifiPreference('other'));
  assert.equal(readNetworkPreferences(service.networkPreferences, () => true).wifiPreference, 'free');
  assert.equal(readNetworkPreferences({ records: [] }, () => true).wifiPreference, 'prefer-dorm');
});

test('an unverified WIFI-STU and a portal mismatch cannot authorize unattended credentials', async t => {
  for (const row of [{ ...dorm, savedProfile: false }, { ...dorm, ssid:'Private' }, dorm]) {
    const { service, actions } = fixture(t, { row });
    if (row === dorm) service.operation = async (_, action) => {
      actions.push(action);
      return { online:false, portalUrl:'http://192.0.2.188/' };
    };
    await service.initialize();
    assert.ok(actions.every(a => a === 'status'));
    assert.equal(service.snapshot().network.records.length, 0);
  }
});

test('wireless guard commits auto only after independent wired verification succeeds', async t => {
  for (const outcome of ['error','online','login']) {
    const { service, driver } = fixture(t, { mode:'wireless' });
    service.networkPreferences.records = [record(dorm),record(wired)];
    await service.initialize();
    const before = service.snapshot();
    assert.equal(before.connection.monitoring, true);
    const wiredCalls = [];
    service.operation = async (profile, action, context) => {
      wiredCalls.push(action);
      if (outcome === 'error') throw new CampusError('simulated','TIMEOUT');
      if (action === 'login') assert.equal(context.username, '20261234@ct');
      return { online:outcome === 'online' || action === 'login', portalUrl:profile.homepage, message:'test' };
    };
    driver.wireConnected = true;
    driver.rows = [wired,dorm];
    await service.onNetworkChanged();
    const after = service.snapshot();
    assert.equal(after.network.mode, outcome === 'error' ? 'wireless' : 'auto');
    assert.equal(after.network.activeMedium, outcome === 'error' ? 'wireless' : 'wired');
    assert.equal(after.connection.monitoring, true);
    if (outcome === 'error') assert.equal(before.portalSessionId, after.portalSessionId);
    assert.deepEqual(wiredCalls, outcome === 'login' ? ['status','login'] : ['status']);
  }
});

test('route recovery waits for DHCP, confirms failure at 20s and authenticates only on the specified adapter', async t => {
  const { service, driver, actions } = fixture(t);
  const route = driver.route;
  let now = Date.UTC(2026, 11, 17, 1);
  service.now = () => now;
  driver.route = async () => null;
  await service.initialize();
  assert.equal(service.wifiPolicy().failed, '');
  now += 20001;
  await service.onNetworkChanged({ routeOnly:true });
  assert.equal(service.wifiPolicy().failed, dorm.label);
  assert.deepEqual(actions, []);
  driver.route = route;
  await service.onNetworkChanged({ routeOnly:true });
  assert.deepEqual(actions, ['status', '20261234@ct']);
  assert.equal(service.snapshot().connection.ip, dorm.addresses[0]);
  assert.equal(service.wifiPolicy().failed, '');
});

test('a timeout on the first saved SSID allows read-before-login on the next eligible network', async t => {
  const { service, driver, actions } = fixture(t);
  const normal = service.operation;
  service.operation = async (...args) => {
    const result = await normal(...args);
    if (args[1] === 'login') throw new CampusError('test', 'TIMEOUT');
    return result;
  };
  await service.initialize();
  service.operation = normal;
  driver.rows = [free];
  await service.onNetworkChanged();
  assert.deepEqual(actions, ['status', '20261234@ct', 'status', '20261234']);
  assert.equal(service.snapshot().connection.monitoring, true);
});

test('a temporary password change invalidates a late wired success without losing Wi-Fi', async t => {
  const { service, driver } = fixture(t, { mode:'wireless' });
  service.networkPreferences.records = [record(wired), record(dorm)];
  await service.initialize();
  const started = Promise.withResolvers();
  const response = Promise.withResolvers();
  service.operation = async (profile, action) => {
    if (action === 'login') {
      started.resolve();
      await response.promise;
    }
    return { online:action === 'login', portalUrl:profile.homepage, message:'test' };
  };
  driver.wireConnected = true;
  driver.rows = [wired,dorm];
  const pending = service.onNetworkChanged();
  await started.promise;
  service.setCredentials({ username:'20261234@ct', password:'temporary-example', rememberPassword:false });
  response.resolve();
  await pending;
  assert.equal(service.snapshot().network.mode, 'wireless');
  assert.equal(service.snapshot().network.activeMedium, 'wireless');
  assert.equal(service.reconnectCredentials().password, 'temporary-example');
});

test('free wireless preference does not exclude a confirmed cable for a carrier account', async t => {
  const { service, driver, actions } = fixture(t, { row:free, mode:'wireless' });
  service.networkPreferences.wifiPreference = 'free';
  service.networkPreferences.records = [record(wired), record(free)];
  await service.initialize();
  driver.rows = [wired, free];
  driver.wireConnected = true;
  await service.onNetworkChanged();
  assert.deepEqual(actions, ['status','20261234','status','20261234@ct']);
  assert.equal(service.snapshot().network.mode, 'auto');
  assert.equal(service.snapshot().network.wifiPreference, 'free');
  assert.equal(service.snapshot().connection.ip, wired.addresses[0]);
});

test('cold boot integrates saved-profile selection, actual association, DHCP, portal and guard', async t => {
  for (const alreadyOnline of [true,false]) {
    const { driver, service, actions } = fixture(t);
    driver.rows = [];
    const target = { index:dorm.index, ssid:dorm.ssid, profile:'Saved dorm' };
    let associated = false;
    driver.wifiState = async () => ({ status:'ok', interfaces:[
      { index:dorm.index, connected:associated, busy:false, ssid:associated ? dorm.ssid : '' },
    ] });
    driver.wifiScan = async () => ({ status:'ok', networks:[target] });
    driver.wifiJoin = async (requested, previous) => {
      assert.deepEqual(requested, target);
      assert.equal(previous, '');
      associated = true;
      return true;
    };
    if (alreadyOnline) service.operation = async (profile, action) => {
      actions.push(action);
      return { online:true, portalUrl:profile.homepage, message:'existing' };
    };
    const roaming = createWifiRoaming({ observer:driver, policy:() => service.wifiPolicy(),
      report:(...args) => service.reportWifi(...args) });
    t.after(() => roaming.dispose());
    await service.initialize();
    await roaming.update();
    assert.equal(associated, true);
    assert.equal(service.snapshot().network.wifi.phase, 'address');
    assert.deepEqual(actions, []);
    driver.rows = [dorm];
    await service.onNetworkChanged();
    await roaming.update();
    assert.deepEqual(actions, alreadyOnline ? ['status'] : ['status','20261234@ct']);
    const snapshot = service.snapshot();
    assert.equal(snapshot.connection.monitoring, true);
    assert.equal(snapshot.network.wifi.phase, 'idle');
    assert.ok(snapshot.logs.some(entry => entry.time && entry.message.includes(alreadyOnline ? '已通过校园网认证' : '校园网认证成功')));
    assert.ok(snapshot.logs.every(entry => !entry.message.includes('20261234')));
  }
});

test('unknown status or missing portal on a trusted adapter must not trigger login', async t => {
  for (const result of [{ online:false }, { portalUrl:defaultProfile.homepage }]) {
    const { service, actions } = fixture(t);
    service.networkPreferences.records = [record(dorm)];
    service.operation = async (_, action) => { actions.push(action); return result; };
    await service.initialize();
    assert.deepEqual(actions, ['status']);
    assert.notEqual(service.snapshot().connection.status, 'connected');
  }
});

test('clearing credentials while scanning does not immediately requeue automatic association', async t => {
  const { service, driver } = fixture(t);
  driver.rows = [];
  const scan = Promise.withResolvers();
  const started = Promise.withResolvers();
  let joins = 0;
  driver.wifiState = async () => ({ status:'ok', interfaces:[{ index:4, connected:false, busy:false, ssid:'' }] });
  driver.wifiScan = () => { started.resolve(); return scan.promise; };
  driver.wifiJoin = async () => { joins++; return true; };
  const roaming = createWifiRoaming({ observer:driver, policy:() => service.wifiPolicy(), report:() => {} });
  t.after(() => roaming.dispose());
  const pending = roaming.update();
  await started.promise;
  service.clearCredentials();
  const updated = roaming.update();
  scan.resolve({ status:'ok', networks:[{ index:4, ssid:dorm.ssid, profile:'Dorm' }] });
  await Promise.all([pending,updated]);
  assert.equal(joins, 0);
  service.setCredentials({ username:'20261234@ct', password:'new-example', rememberPassword:true });
  await roaming.update();
  assert.equal(joins, 1);
});
