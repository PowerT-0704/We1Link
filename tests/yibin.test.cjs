'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { campusAccount, loginName, accessType } = require('../electron/yibin.cjs');

for (const code of ['cm', 'cu', 'ct']) {
  test('single identity on both networks: ' + code, () => {
    const id = '200000001@' + code;
    assert.deepEqual(campusAccount(id), { student: '200000001', carrier: code });
    assert.equal(loginName(id, 'free'), '200000001');
    for (const access of ['dorm-wifi', 'dorm-wired']) assert.equal(loginName(id.toUpperCase(), access), id);
    assert.throws(() => loginName(id, 'unknown'));
  });
}
test('reject duplicate suffix and missing carrier; free networks need no carrier', () => {
  assert.equal(loginName('200000001', 'free'), '200000001');
  assert.throws(() => loginName('200000001', 'dorm-wifi'), /运营商/);
  assert.throws(() => loginName('200000001@ct@cu', 'free'));
});
test('known network candidates are exact', () => {
  for (const label of ['WIFI-STU', 'B4-201', 'B5-1014-5G']) assert.equal(accessType({ type: 'wireless', label }), 'dorm-wifi');
  for (const label of ['WIFI-STU-old', 'CDUTYB-WEB-guest', 'My Phone']) assert.equal(accessType({ type: 'wireless', label }), 'unknown');
  assert.equal(accessType({ type: 'wireless', label: 'CDUTYB-WEB' }), 'free');
});



const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { YibinService, YibinNetwork } = require('../electron/yibin.cjs');
const { defaultProfile } = require('../electron/profiles.cjs');
const { createWifiRoaming } = require('../electron/campus-wifi.cjs');
const { CampusError } = require('../electron/transport.cjs');
const ethernet = { type: 'wired', label: 'Ethernet', addresses: ['192.0.2.1'], index: 2, networkId: '21111111-1111-4111-8111-111111111111' };
const wireless = { ...ethernet, index: 4, type: 'wireless', label: 'WIFI-STU', networkId: '32222222-2222-4222-8222-222222222222' };

function makeService(t, row, override = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'we1link-test-'));
  const driver = { ready: true, rows: [row], wireConnected: row.type === 'wired', route: async () => driver.rows[0] };
  const logins = [];
  const service = new YibinService({
    directory, network: new YibinNetwork(driver), platform: 'win32',
    safeStorage: { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s), decryptString: b => b.toString() },
    confirmDorm: async () => true,
    operation: async (profile, action, context) => {
      if (action === 'login') logins.push(context.username);
      return { online: action === 'login', portalUrl: profile.homepage, message: 'test' };
    },
    ...override,
  });
  service.completeOnboarding({ username: '20260001@ct', password: 'mock-only', rememberPassword: true });
  service.saveSettings({ autoConnect: true });
  t.after(() => { service.dispose(); fs.rmSync(directory, { recursive: true, force: true }); });
  return { service, driver, logins };
}

for (const row of [ethernet, wireless, { ...wireless, label: 'B1-305-5G' }]) {
  test(row.label + ' requires confirmation and retains full identity after switching to free', async t => {
    const { service, driver, logins } = makeService(t, row);
    await service.initialize();
    assert.equal(logins.length, 0);
    const snapshot = await service.connect({});
    assert.equal(snapshot.network.trusted, true);
    assert.deepEqual(logins, ['20260001@ct']);
    driver.wireConnected = false;
    driver.rows = [{ ...wireless, label: 'CDUTYB-WEB' }];
    await service.onNetworkChanged();
    assert.equal(logins.at(-1), '20260001');
    const free = service.snapshot();
    assert.equal(free.settings.username, '20260001@ct');
    assert.equal(free.network.state, 'remembered');
    assert.equal(free.network.trusted, true);
    assert.equal(free.connection.monitoring, true);
    const records = JSON.parse(fs.readFileSync(service.file, 'utf8')).networkPreferences.records.filter(r => r.type === 'wireless');
    assert.equal(records.length, row.type === 'wireless' ? 2 : 1);
    assert.equal(records.at(-1).label, 'CDUTYB-WEB');
    if (row.type === 'wireless') {
      assert.equal(records[0].id, snapshot.network.records[0].id);
      assert.equal(records[0].label, row.label);
      assert.notEqual(records[0].id, records[1].id);
    }
    assert.ok(!fs.readFileSync(service.file, 'utf8').includes('mock-only'));
    assert.ok(!JSON.stringify(service.snapshot()).includes('mock-only'));
  });
}
test('foreign Wi-Fi, refusal and route mismatch do not submit', async t => {
  const { service, driver, logins } = makeService(t, wireless, { confirmDorm: async () => false });
  await service.connect({});
  driver.rows = [{ ...wireless, label: 'home' }];
  await assert.rejects(service.connect({}), /识别/);
  driver.rows = [wireless]; driver.route = async () => ethernet;
  await assert.rejects(service.connect({}), /识别/);
  assert.equal(logins.length, 0);
});
test('chosen WLAN must be visible and trusted, prefer dorm', async t => {
  const { service, driver } = makeService(t, wireless);
  driver.rows = [];
  service.setWifiBehavior('join');
  const joins = [];
  const index = wireless.index;
  const dorm = { index, ssid: 'WIFI-STU', profile: 'Dorm Profile' };
  driver.wifiState = async () => ({ status: 'ok', interfaces: [{ index, connected: false, ssid: '', busy: false }] });
  driver.wifiScan = async () => ({ status: 'ok', networks: [
    { index, ssid: 'CDUTYB-WEB', profile: 'Free Profile' }, { index, ssid: 'B4-201', profile: 'Unknown Room' }, dorm,
  ] });
  driver.wifiJoin = async (target, expectedSsid) => { joins.push({ target, expectedSsid }); return true; };
  const roaming = createWifiRoaming({ observer: driver, policy: () => service.wifiPolicy(),
    report: (...args) => service.reportWifi(...args) });
  t.after(() => roaming.dispose());
  await roaming.update();
  assert.deepEqual(joins, [{ target: dorm, expectedSsid: '' }]);
  assert.equal(service.snapshot().network.wifi.phase, 'address');
});

const { isQuiet, defaults, validatePreferences } = require('../electron/preferences.cjs');
test('quiet hours follow the previous evening, not the morning weekday', () => {
  const p = defaults();
  const quiet = t => isQuiet(p.quiet, Date.parse(t + '+08:00'));
  assert.equal(quiet('2026-12-12T23:12'), false);
  assert.equal(quiet('2026-12-12T23:30'), true);
  assert.equal(quiet('2026-12-13T06:29'), true);
  assert.equal(quiet('2026-12-13T06:30'), false);
  assert.equal(quiet('2026-12-13T23:00'), true);
  p.quiet.exceptions['2026-12-12'] = 'weekday';
  assert.equal(quiet('2026-12-12T23:12'), true);
  p.quiet.exceptions['2026-12-12'] = 'off';
  assert.equal(quiet('2026-12-13T01:30'), false);
  p.quiet.exceptions['2026-02-30'] = 'weekend';
  assert.throws(() => validatePreferences(p));
});
test('a night-time physical outage goes straight to energy saving, with quick restoration and manual pause', async t => {
  const { service, logins, driver } = makeService(t, ethernet, { now: () => Date.parse('2026-12-14T00:18+08:00') });
  await service.connect({});
  assert.equal(service.savingPower(), false);
  driver.wireConnected = false; driver.rows = [];
  await service.onNetworkChanged();
  assert.equal(service.snapshot().recovery, 'quiet');
  assert.equal(service.snapshot().network.activeMedium, null);
  assert.equal(logins.length, 1);
  assert.ok(service.monitorDelay() >= 300000);
  driver.wireConnected = true; driver.rows = [ethernet];
  await service.onNetworkChanged();
  assert.equal(service.savingPower(), false);
  assert.equal(service.snapshot().connection.monitoring, true);
  assert.equal(logins.length, 2);
  service.setGuardPaused(true);
  service.suspendNetwork(); await service.resumeNetwork();
  assert.equal(logins.length, 2);
});

const savedDorm = { ...wireless, ssid: 'WIFI-STU', savedProfile: true, addresses: ['192.0.2.4'] };
async function guardedWire(t) {
  const f = makeService(t, ethernet, { now: () => Date.parse('2026-12-14T12:00+08:00') });
  f.driver.route = async (_, index) => f.driver.rows.find(row => row.index === index);
  f.service.setWifiBehavior('join');
  await f.service.connect({});
  assert.equal(f.service.snapshot().connection.monitoring, true);
  return f;
}

test('only a physical disconnect selects ready WIFI-STU immediately, coalescing link, deletion and route events', async t => {
  const { driver, service, logins } = await guardedWire(t);
  driver.rows = [ethernet, savedDorm];
  await service.monitorTick();
  assert.equal(service.snapshot().network.activeMedium, 'wired');
  assert.equal(service.shouldJoinCampusWifi(), false);
  assert.equal(logins.length, 2, 'ordinary offline status is reauthenticated on Ethernet');

  // Windows reports the physical change before removing the old IP row.
  driver.wireConnected = false;
  const link = service.onNetworkChanged();
  driver.rows = [savedDorm];
  await Promise.all([link, service.onNetworkChanged(), service.onNetworkChanged({ routeOnly:true })]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(service.snapshot().network.activeMedium, 'wireless');
  assert.equal(service.snapshot().connection.monitoring, true);
  assert.equal(logins.length, 3, 'exactly one Wi-Fi submission, without advancing the clock');
});

test('auto mode blocks Wi-Fi during unknown link state or wired DHCP, then waits for a pinned wireless route', async t => {
  const { driver, service, logins } = await guardedWire(t);
  driver.rows = [savedDorm];
  for (const state of [null, true]) {
    driver.wireConnected = state;
    await service.onNetworkChanged();
    assert.equal(service.shouldJoinCampusWifi(), false);
    assert.equal(service.snapshot().network.activeMedium, null);
    assert.equal(logins.length, 1);
  }
  driver.wireConnected = false;
  driver.rows = [];
  await service.onNetworkChanged();
  assert.equal(service.shouldJoinCampusWifi(), true, 'finding saved networks starts without a grace period');
  assert.equal(logins.length, 1);
  driver.rows = [{ ...savedDorm, addresses: ['169.254.2.4'] }];
  await service.onNetworkChanged();
  assert.equal(service.snapshot().network.activeMedium, null);
  assert.equal(logins.length, 1, 'a link-local address is not a DHCP lease');
  driver.rows = [savedDorm];
  const route = driver.route;
  driver.route = async () => null;
  await service.onNetworkChanged();
  assert.equal(logins.length, 1, 'an address alone does not prove the route');
  driver.route = route;
  await service.onNetworkChanged({ routeOnly:true });
  assert.equal(service.snapshot().network.activeMedium, 'wireless');
  assert.equal(logins.length, 2);
});

test('replugging before the Wi-Fi status response cancels the pending automatic login', async t => {
  const { driver, service, logins } = await guardedWire(t);
  const original = service.operation;
  let resume;
  const gate = new Promise(resolve => { resume = resolve; });
  let checking = false;
  service.operation = async (profile, action, context) => {
    if (action === 'status') {
      checking = true;
      await gate;
    }
    return original(profile, action, context);
  };
  driver.wireConnected = false;
  driver.rows = [savedDorm];
  const reading = service.onNetworkChanged();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(checking, true, 'Wi-Fi status is already in flight');
  driver.wireConnected = true;
  await service.onNetworkChanged();
  resume();
  await reading;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(service.snapshot().network.activeMedium, null);
  assert.equal(service.snapshot().recovery, 'waiting-address');
  assert.equal(logins.length, 1);
  driver.rows = [ethernet, savedDorm];
  await service.onNetworkChanged();
  assert.equal(service.snapshot().network.activeMedium, 'wired');
  assert.equal(logins.length, 2, 'only the restored wired route can submit');
});

test('server limits inhibit repeated login attempts', async t => {
  let calls = 0;
  const { service } = makeService(t, wireless, { operation: async () => {
    calls++; throw new CampusError('已达上限', 'AUTH_REJECTED');
  } });
  await service.connect({});
  assert.equal(service.reconnectPaused, true);
  await service.onNetworkChanged();
  assert.equal(calls, 1);
});

test('manual device reads remain fresh while the school notice is ingested once per 30 minutes', async t => {
  let now = Date.now();
  const { service } = makeService(t, ethernet, { now: () => now });
  await service.connect({});
  const seen = [];
  let requests = 0;
  service.on('school-announcement', raw => seen.push(raw));
  service.network.request = async (url, opts) => {
    if (url.pathname === '/') {
      opts.onResponse({ status: 302, location: '/eportal/success.jsp?userIndex=synthetic-session', setCookies: [] });
      return '';
    }
    if (url.pathname === '/eportal/success.jsp') return '<html>模拟已上线</html>';
    return JSON.stringify({ result: 'success', userName: 'Test', ballInfo: [{ displayName: '在线设备', value: ++requests }], announcement: '<p>校园网维护</p>' });
  };
  const id = service.snapshot().portalSessionId;
  assert.ok(id);
  const read = () => service.getPortalOverview(id, true);
  assert.equal((await read()).name, 'Test');
  assert.doesNotMatch(JSON.stringify(await read()), /校园网维护|synthetic/);
  assert.equal(requests, 2);
  assert.equal((await service.getPortalOverview(id, false)).deviceCount, 2);
  assert.equal(requests, 2);
  assert.equal(seen.length, 1);
  service.portalOverview = null;
  const nextId = service.snapshot().portalSessionId;
  assert.notEqual(nextId, id);
  assert.equal(await read(), null);
  assert.equal((await service.getPortalOverview(nextId, false)).deviceCount, 3);
  assert.equal(seen.length, 1);
  now += 1800000;
  await service.getPortalOverview(nextId, true);
  assert.equal(seen.length, 2);
});
test('saving two accounts, switching default and clearing all stored credentials', t => {
  const { service } = makeService(t, ethernet);
  service.setCredentials({ username: '20260002@cm', password: 'local-only', rememberPassword: true });
  assert.equal(service.snapshot().savedAccounts.length, 2);
  service.setStartupAccount('20260001@ct');
  assert.equal(service.settings.username, '20260001@ct');
  service.clearCredentials();
  assert.equal(service.snapshot().savedAccounts.filter(a => a.encrypted).length, 0);
  assert.doesNotMatch(fs.readFileSync(service.file, 'utf8'), /"encrypted"/);
});
for (const rememberPassword of [true, false]) {
  test('a password update for a selected account survives logout and re-login, saved=' + rememberPassword, async t => {
    const passwords = [];
    const { service } = makeService(t, ethernet, { operation: async (profile, action, context) => {
      if (action === 'login') passwords.push(context.password);
      return { online:action === 'login', portalUrl:profile.homepage, message:'test' };
    } });
    const username = service.settings.username;
    const home = { profileId:defaultProfile.id, username, acceptExisting:true };
    await service.connectAccount(home);
    const changed = service.setCredentials({ username, password:'updated-mock', rememberPassword });
    assert.equal(changed.selectedAccount.credentialStatus.storage, rememberPassword ? 'encrypted' : 'session');
    assert.equal(service.reconnectCredentials().password, 'updated-mock');
    assert.equal(JSON.stringify(changed).includes('updated-mock'), false);
    await service.disconnect();
    await service.connectCurrent();
    await service.disconnect();
    await service.connectAccount(home);
    assert.deepEqual(passwords, ['mock-only', 'updated-mock', 'updated-mock']);
    assert.equal(service.snapshot().selectedAccount.credentialStatus.storage, rememberPassword ? 'encrypted' : 'session');
    if (!rememberPassword) assert.equal(JSON.parse(fs.readFileSync(service.file, 'utf8')).credential, null);
  });
}

test('a pending tray route check preserves a new appearance and session-only choice', async t => {
  const { service, driver } = makeService(t, ethernet);
  const username = service.settings.username;
  driver.route = async () => {
    driver.route = async () => ethernet;
    service.setAppearance('glass');
    service.setCredentials({ username, password:'session-mock', rememberPassword:false });
    return ethernet;
  };
  const snapshot = await service.connectCurrent();
  assert.equal(snapshot.connection.status, 'connected');
  assert.equal(snapshot.settings.appearance, 'glass');
  assert.equal(snapshot.settings.rememberPassword, false);
  assert.equal(snapshot.settings.autoConnect, false);
  assert.equal(service.session.password, 'session-mock');
  assert.equal(JSON.parse(fs.readFileSync(service.file, 'utf8')).credential, null);
});

test('a pending tray route check stops when the account changes', async t => {
  const { service, driver, logins } = makeService(t, ethernet);
  driver.route = async () => {
    service.setCredentials({ username:'20260002@cm', password:'secondary-mock', rememberPassword:true });
    return ethernet;
  };
  await assert.rejects(service.connectCurrent(), /账号已变化/);
  assert.equal(service.settings.username, '20260002@cm');
  assert.deepEqual(logins, []);
});

test('an in-flight account login cannot overwrite a newer session-only password', async t => {
  const { service } = makeService(t, ethernet, { operation: async (profile, action) => {
    if (action === 'login') service.setCredentials({ username:service.settings.username, password:'new-mock', rememberPassword:false });
    return { online:action === 'login', portalUrl:profile.homepage, message:'test' };
  } });
  const snapshot = await service.connectAccount({ profileId:defaultProfile.id, username:service.settings.username, password:'initial-mock', rememberPassword:true });
  assert.equal(service.session.password, 'new-mock');
  assert.equal(service.reconnectCredentials().password, 'new-mock');
  assert.equal(service.selectedAccount.password, 'new-mock');
  assert.equal(snapshot.selectedAccount.credentialStatus.storage, 'session');
  assert.equal(JSON.parse(fs.readFileSync(service.file, 'utf8')).credential, null);
});

test('editing the default credentials leaves the selected secondary account intact', async t => {
  const { service } = makeService(t, ethernet);
  const username = service.settings.username;
  await service.connectAccount({ profileId:defaultProfile.id, username:'20260002@cu', password:'secondary-mock', rememberPassword:true });
  service.setCredentials({ username, password:'new-primary-mock', rememberPassword:false });
  assert.equal(service.selectedAccount.password, 'secondary-mock');
  assert.equal(service.reconnectCredentials().password, 'secondary-mock');
  assert.equal(service.snapshot().selectedAccount.credentialStatus.storage, 'encrypted');
  assert.equal(service.snapshot().savedAccounts.some(item => item.encrypted), true);
  const cleared = service.clearCredentials();
  assert.equal(cleared.savedAccounts.some(item => item.encrypted), false);
  assert.equal(cleared.selectedAccount, null);
  assert.equal(service.reconnectCredentials(), null);
});

test('three consecutive failed automatic login submissions pause even if status checks work', async t => {
  const { service } = makeService(t, ethernet);
  await service.connect({});
  let attempts = 0;
  service.operation = async (profile, action) => {
    if (action === 'login') {
      attempts++;
      throw new CampusError('offline', 'NETWORK_ERROR');
    }
    return { online: false, portalUrl: profile.homepage, message: 'test' };
  };
  for (let i = 0; i < 5; i++) await service.runNetworkCheck({ recovery: true });
  assert.equal(attempts, 3);
  assert.equal(service.reconnectPaused, true);
});
test('stale wireless scope is invalid immediately after Windows changes the network label', async t => {
  const { service, driver } = makeService(t, wireless);
  await service.connect({});
  driver.rows = [{ ...wireless, label: 'personal-hotspot' }];
  assert.equal(service.network.usable(service.network.current), false);
});
test('a reused wireless ID needs a new route and a fresh confirmation for the second dorm name', async t => {
  const confirmations = [];
  const { service, driver, logins } = makeService(t, wireless, {
    confirmDorm: async row => { confirmations.push(row.label); return true; },
  });
  await service.initialize();
  const original = await service.connect({});
  const renamed = { ...wireless, label: 'B4-201' };
  driver.rows = [renamed];
  driver.route = async () => wireless;
  assert.equal(await service.network.open(defaultProfile, {}, service.networkPreferences), null);
  driver.route = async () => renamed;
  await service.onNetworkChanged();
  assert.equal(service.snapshot().network.trusted, false);
  assert.deepEqual(service.snapshot().network.records, original.network.records);
  assert.deepEqual(logins, ['20260001@ct']);
  const renewed = await service.connect({});
  assert.deepEqual(confirmations, ['WIFI-STU', renamed.label]);
  assert.equal(renewed.network.trusted, true);
  assert.deepEqual(renewed.network.records[0], original.network.records[0]);
  assert.equal(renewed.network.records.length, 2);
  assert.equal(renewed.network.records[1].label, renamed.label);
  assert.notEqual(renewed.network.records[1].id, original.network.records[0].id);
});
test('a wireless rename cannot inherit a stored portal on a different port', async t => {
  const { service, driver } = makeService(t, wireless);
  await service.initialize();
  await service.connect({});
  const previous = service.networkPreferences.records[0];
  const other = new URL(defaultProfile.homepage);
  other.port = '8181';
  previous.portal = other.origin;
  driver.rows = [{ ...wireless, label: 'B4-201' }];
  service.operation = async profile => ({ online: true, portalUrl: profile.homepage, message: 'browser' });
  await service.onNetworkChanged();
  const snapshot = service.snapshot();
  assert.equal(snapshot.network.trusted, false);
  assert.equal(snapshot.network.records[0].label, wireless.label);
  assert.equal(service.networkPreferences.records[0].portal, other.origin);
  assert.equal(snapshot.logs.filter(entry => entry.message === '已核实认证入口并自动记住当前校园网。').length, 1);
});
test('browser authentication never supplies the locally saved identity as the active account', async t => {
  const { service } = makeService(t, ethernet, {
    operation: async profile => ({ online: true, portalUrl: profile.homepage, message: 'browser' }),
  });
  await service.initialize();
  const snapshot = await service.checkStatus();
  assert.equal(snapshot.connection.status, 'connected');
  assert.equal(snapshot.settings.username, '20260001@ct');
  assert.equal(snapshot.sessionUsername, undefined);
  assert.ok(snapshot.portalSessionId);
});

test('portal retry confirms only unambiguous campus identities and rejects stale sessions', async t => {
  const { service } = makeService(t, ethernet);
  await service.connect({});
  const id = service.snapshot().portalSessionId;
  assert.equal(service.snapshot().sessionUsername, '20260001@ct');
  let response;
  service.network.request = async (url, opts) => {
    if (!response) throw new Error('temporary failure');
    if (url.pathname === '/') {
      opts.onResponse({ status: 302, location: '/eportal/success.jsp?userIndex=synthetic-session', setCookies: [] });
      return '';
    }
    if (url.pathname === '/eportal/success.jsp') return '<html>模拟已上线</html>';
    return JSON.stringify({ result: 'success', userName: '测试', ...response });
  };
  const read = () => service.getPortalOverview(id, true);
  assert.equal((await read()).status, 'unavailable');
  response = { userId: '20261234@CU', userAccount: '20261234@cu' };
  assert.equal((await read()).account, '20261234@cu');
  response = { account: '20261234@ct', userId: '20261238' };
  assert.equal((await read()).account, undefined);
  response = { userId: '20261234@other', account: 'bad', userIndex: '20260001@ct' };
  assert.deepEqual(await read(), { status: 'ready', name: '测试', deviceCount: null, localAddress: ethernet.addresses[0] });
  assert.equal(await service.getPortalOverview(id + 1, true), null);
});

test('a saved guard interval replaces one timer, survives unrelated changes and respects pause', async t => {
  const timers = new Set();
  const { service } = makeService(t, ethernet, {
    setTimer(fn, delay) { const timer = { fn, delay }; timers.add(timer); return timer; },
    clearTimer(timer) { timers.delete(timer); },
  });
  await service.connect({});
  const initial = service.monitorTimer;
  assert.equal(initial.delay, 10000);
  service.saveSettings({ reconnectIntervalSeconds: 3 });
  const scheduled = service.monitorTimer;
  assert.equal(scheduled.delay, 3000);
  assert.deepEqual([...timers], [scheduled]);
  await initial.fn();
  assert.equal(service.monitorTimer, scheduled);
  service.savePreferences({ ...service.preferences.value, theme: 'dark' });
  assert.equal(service.monitorTimer, scheduled);
  service.setGuardPaused(true);
  service.saveSettings({ reconnectIntervalSeconds: 3600 });
  assert.equal(timers.size, 0);
  assert.equal(service.snapshot().connection.reconnectPaused, true);
});

test('a periodic check clears a stale session when only the route disappears and resumes on return', async t => {
  const { service, driver, logins } = makeService(t, ethernet);
  await service.connect({});
  assert.equal(service.snapshot().connection.status, 'connected');
  const route = driver.route;
  driver.route = async () => null;
  await service.monitorTick();
  const offline = service.snapshot();
  assert.notEqual(offline.connection.status, 'connected');
  assert.equal(offline.connection.canDisconnect, false);
  assert.equal(offline.portalSessionId, undefined);
  assert.equal(offline.connection.monitoring, false);
  assert.equal(logins.length, 1);
  driver.route = route;
  await service.onNetworkChanged({ routeOnly: true });
  assert.equal(logins.length, 2);
  assert.equal(service.snapshot().connection.monitoring, true);
});

test('manual refresh on a lost route stops showing an active session without submitting credentials', async t => {
  const { service, driver, logins } = makeService(t, ethernet);
  await service.connect({});
  driver.route = async () => null;
  await assert.rejects(service.checkStatus(), { code: 'NETWORK_ROUTE_UNAVAILABLE' });
  const state = service.snapshot().connection;
  assert.equal(state.canDisconnect, false);
  assert.equal(state.recoveryPhase, undefined);
  assert.equal(service.monitorTimer, null);
  assert.equal(logins.length, 1);
});

test('a night-time status timeout is not proof of disconnection and must not trigger a login or quiet mode', async t => {
  const { service, logins } = makeService(t, ethernet, { now: () => Date.parse('2026-12-14T00:30+08:00') });
  await service.connect({});
  service.operation = async () => { throw Object.assign(new Error('timeout'), { code: 'TIMEOUT' }); };
  await service.monitorTick();
  assert.equal(service.snapshot().connection.awaitingConfirmation, true);
  assert.equal(service.savingPower(), false);
  assert.ok(service.monitorDelay() < 300000);
  assert.equal(logins.length, 1);
});


// Seed a trusted network using the normal save path, then create a fresh process-equivalent service.
async function bootFixture(t, options = {}) {
  const { service: previous, driver } = makeService(t, ethernet);
  await previous.connect({});
  previous.dispose();
  const delays = [];
  const service = new YibinService({
    directory: previous.directory, safeStorage: previous.safeStorage, platform: 'win32', packaged: true,
    network: new YibinNetwork(driver, { resolve: async () => { throw new Error('offline test: no external DNS'); } }),
    networkWait: async delay => { delays.push(delay); },
    ...options,
  });
  t.after(() => service.dispose());
  return { service, driver, delays };
}

function mockBootPortal(service, badReads) {
  const requests = [];
  let online = false;
  service.network.request = async (url, opts) => {
    requests.push([url.origin, opts.method, url.pathname]);
    const redirect = location => {
      opts.onResponse({ status: 302, location, setCookies: [] });
      return '';
    };
    if (url.pathname === '/') return redirect('/eportal/redirectortosuccess.jsp');
    if (url.pathname === '/eportal/redirectortosuccess.jsp') {
      if (badReads-- > 0) return redirect('http://outside.invalid/landing');
      return redirect(online ? '/eportal/success.jsp?userIndex=mock' : '/eportal/index.jsp?mac=mock');
    }
    if (url.pathname === '/eportal/InterFace.do' && opts.method === 'POST') {
      online = true;
      return JSON.stringify({ result: 'success' });
    }
    return '<html>mock</html>';
  };
  return requests;
}

test('cold boot with two 302 redirects rechecks the known portal before a single login', async t => {
  const { service, delays } = await bootFixture(t);
  service.saveSettings({ autoReconnect: false });
  const requests = mockBootPortal(service, 3);
  await service.initialize();
  assert.deepEqual(delays, [1000, 3000, 6000]);
  assert.equal(service.snapshot().connection.status, 'connected');
  assert.equal(requests.filter(([, method]) => method === 'POST').length, 1);
  assert.ok(requests.every(([origin]) => origin === new URL(defaultProfile.homepage).origin));
  assert.equal(service.monitorTimer, null);
});

test('an unrecognized boot redirect never receives a request, persists blocked and cannot cause repeated logins', async t => {
  const { service, delays } = await bootFixture(t);
  const requests = mockBootPortal(service, Infinity);
  await service.initialize();
  await service.onNetworkChanged({ routeOnly: true });
  assert.deepEqual(delays, [1000, 3000, 6000]);
  assert.ok(requests.every(([origin, method]) => origin === new URL(defaultProfile.homepage).origin && method === 'GET'));
  assert.equal(requests.length, 8);
  assert.equal(service.snapshot().network.trusted, false);
  assert.equal(service.monitorTimer, null);
});

test('pausing a boot recheck cancels all later requests', async t => {
  const { service } = await bootFixture(t);
  service.networkWait = async () => service.setGuardPaused(true);
  const requests = mockBootPortal(service, 1);
  await service.initialize();
  assert.equal(requests.length, 2);
  assert.equal(service.snapshot().connection.reconnectPaused, true);
  assert.equal(service.monitorTimer, null);
});

test('boot login timeout schedules a fresh status read instead of losing startup or submitting twice', async t => {
  const calls = [];
  const { service } = await bootFixture(t, {
    operation: async (profile, action) => {
      calls.push(action);
      if (action === 'login') throw new CampusError('timeout', 'TIMEOUT');
      return { online: calls.length > 1, portalUrl: profile.homepage, message: 'test' };
    },
  });
  await service.initialize();
  assert.ok(service.monitorTimer);
  await service.monitorTick();
  assert.deepEqual(calls, ['status', 'login', 'status']);
  assert.equal(service.snapshot().connection.status, 'connected');
});

test('boot waits for DHCP, then retries a late route even if Windows sends no second event', async t => {
  const { service, driver, delays } = await bootFixture(t);
  driver.ready = false;
  driver.rows = [];
  const requests = mockBootPortal(service, 0);
  await service.initialize();
  assert.equal(requests.length, 0);
  driver.ready = true;
  driver.rows = [ethernet];
  let misses = 2;
  driver.route = async () => misses-- > 0 ? null : ethernet;
  await service.onNetworkChanged();
  assert.deepEqual(delays, [1000, 3000]);
  assert.equal(service.snapshot().connection.status, 'connected');
  assert.equal(requests.filter(([, method]) => method === 'POST').length, 1);
});

test('boot route retry does not follow an adapter switch or reuse the previous network record', async t => {
  const { service, driver } = await bootFixture(t);
  const requests = mockBootPortal(service, 0);
  driver.route = async () => null;
  service.networkWait = async () => {
    driver.rows = [{ ...wireless, label: 'personal-hotspot' }];
    driver.wireConnected = false;
    driver.route = async () => driver.rows[0];
  };
  await service.initialize();
  assert.equal(requests.length, 0);
  assert.equal(service.snapshot().connection.monitoring, false);
});

test('boot respects disabled auto-connect even on a trusted wire with stored credentials', async t => {
  const { service, delays } = await bootFixture(t);
  service.saveSettings({ autoConnect: false });
  const requests = mockBootPortal(service, 0);
  await service.initialize();
  await service.onNetworkChanged({ routeOnly: true });
  assert.equal(service.snapshot().connection.status, 'idle');
  assert.deepEqual(delays, []);
  assert.ok(requests.every(([, method]) => method === 'GET'));
});

test('a redirect from the portal root remains blocked immediately, without trusting its target', async t => {
  const { service, delays } = await bootFixture(t);
  const requests = [];
  service.network.request = async (url, opts) => {
    requests.push(url.href);
    opts.onResponse({ status: 302, location: 'http://outside.invalid/', setCookies: [] });
    return '';
  };
  await service.initialize();
  assert.deepEqual(delays, []);
  assert.deepEqual(requests, [defaultProfile.homepage]);
  assert.equal(service.snapshot().network.trusted, false);
});

test('automatic startup retries stop after three failed logins and never resume after a rejection', async t => {
  for (const [code, expected] of [['TIMEOUT', 3], ['AUTH_REJECTED', 1]]) {
    let attempts = 0;
    const { service } = await bootFixture(t, {
      operation: async (profile, action) => {
        if (action === 'login') { attempts++; throw new CampusError('failed', code); }
        return { online: false, portalUrl: profile.homepage, message: 'test' };
      },
    });
    await service.initialize();
    for (let i = 0; i < 4; i++) await service.monitorTick();
    assert.equal(attempts, expected);
    assert.equal(service.snapshot().connection.reconnectPaused, true);
    assert.equal(service.monitorTimer, null);
  }
});

test('manual confirmation after a blocked boot only restores guarding on the proven original portal', async t => {
  const { service } = await bootFixture(t, { confirmDorm: async () => true });
  mockBootPortal(service, Infinity);
  await service.initialize();
  assert.equal(service.snapshot().network.trusted, false);
  mockBootPortal(service, 0);
  const online = await service.connect({});
  assert.equal(online.connection.status, 'connected');
  assert.equal(online.network.trusted, true);
  assert.equal(online.connection.monitoring, true);
});

async function pendingBoot(t) {
  const timers = new Set();
  const { service, driver } = await bootFixture(t, {
    setTimer(fn, delay) { const timer = { fn, delay }; timers.add(timer); return timer; },
    clearTimer(timer) { timers.delete(timer); },
  });
  const requests = mockBootPortal(service, 0);
  driver.ready = false;
  driver.rows = [];
  driver.wireConnected = null;
  const elapsed = [];
  let refreshed;
  const advance = async () => {
    assert.equal(timers.size, 1);
    const [next] = timers;
    timers.delete(next);
    elapsed.push(next.delay);
    next.fn();
    await refreshed;
  };
  driver.refresh = () => {
    if (elapsed.length === 3) {
      driver.ready = true;
      driver.wireConnected = true;
    }
    if (elapsed.length === 5) driver.rows = [ethernet];
    refreshed = service.onNetworkChanged();
  };
  return { service, driver, requests, timers, advance, elapsed };
}

test('cold boot recovers when Windows misses both the link event and the later IPv4 event', async t => {
  const { service, requests, timers, advance, elapsed } = await pendingBoot(t);
  await service.initialize();
  for (let i = 0; i < 4; i++) await advance();
  assert.equal(requests.length, 0);
  await advance();
  assert.deepEqual(elapsed, [2000, 4000, 8000, 16000, 30000]);
  assert.equal(requests.filter(([, method]) => method === 'POST').length, 1);
  assert.equal(service.snapshot().connection.monitoring, true);
  assert.deepEqual([...timers], [service.monitorTimer]);
});

test('boot rescans are finite, stop on pause or shutdown and do not send credentials without a network', async t => {
  for (const mode of ['expired', 'paused', 'disposed', 'disabled']) {
    const { service, driver, timers, requests, advance } = await pendingBoot(t);
    let scans = 0;
    driver.refresh = () => { scans++; };
    if (mode === 'disabled') service.saveSettings({ autoConnect: false });
    await service.initialize();
    if (mode === 'paused') service.setGuardPaused(true);
    if (mode === 'disposed') service.dispose();
    for (let i = 0; i < 7 && timers.size; i++) await advance();
    assert.equal(scans, mode === 'expired' ? 6 : 0);
    assert.equal(timers.size, 0);
    assert.equal(requests.length, 0);
  }
});


// Reproduce the two 302s in the field report without making any real network request.
for (const viaProbe of [false, true]) {
  test('portal fallback via ' + (viaProbe ? 'pinned discovery probe' : 'known read-only relay') + ' returns only to the school origin', async t => {
    const { service, driver } = await bootFixture(t);
    let online = false;
    const traffic = [];
    const school = new URL(defaultProfile.homepage).origin;
    const relay = 'http://123.123.123.123/';
    const probe = defaultProfile.portalDiscovery.url;
    const redirect = viaProbe ? 'http://outside.invalid/private?token=mock-private' : relay;
    const login = school + '/eportal/index.jsp?mac=ab1234567890&ssid=mock-private';
    const routes = [];
    driver.route = async (address, index) => {
      routes.push(index);
      return index === ethernet.index ? ethernet : { ...ethernet, index: 99, label: 'RNDIS' };
    };
    service.network.resolve = async () => ({ address: '192.0.2.75' });
    service.network.request = async (url, opts) => {
      traffic.push({ url: url.href, method: opts.method, local: opts.localAddress, cookie: opts.headers.Cookie, body: opts.body });
      const to = location => {
        opts.onResponse({ status: 302, location, setCookies: ['JSESSIONID=mock-private; Path=/'] });
        return '';
      };
      if (url.href === probe) return to(login);
      if (url.href === relay) return '<script>location.replace("' + login + '");</script>';
      if (url.pathname === '/') return to('/eportal/redirectortosuccess.jsp');
      if (url.pathname === '/eportal/redirectortosuccess.jsp') return to(online ? '/eportal/success.jsp?userIndex=mock-private' : redirect);
      if (opts.method === 'POST') { online = true; return JSON.stringify({ result: 'success' }); }
      return '<html>ePortal</html>';
    };
    await service.initialize();
    assert.equal(service.snapshot().connection.status, 'connected', JSON.stringify(service.logs));
    assert.ok(routes.every(index => index === ethernet.index));
    assert.ok(traffic.every(item => item.local === ethernet.addresses[0]));
    const external = traffic.filter(item => !item.url.startsWith(school + '/'));
    assert.ok(external.length > 0);
    assert.ok(external.every(item => item.url === (viaProbe ? probe : relay) && item.method === 'GET' && !item.cookie && !item.body));
    const posts = traffic.filter(item => item.method === 'POST');
    assert.equal(posts.length, 1);
    assert.equal(new URL(posts[0].url).origin, school);
    const trace = JSON.stringify(service.logs);
    assert.match(trace, /PORTAL_CONFIRMED/);
    assert.doesNotMatch(trace, /mock-private|ab1234567890|mock-only|20260001/);
    online = false;
    await service.monitorTick();
    assert.equal(traffic.filter(item => item.method === 'POST').length, 2);
    assert.equal(service.snapshot().connection.status, 'connected');
  });
}

test('a hostile relay cannot set a new portal, request a logout or receive a password', async t => {
  const { service } = await bootFixture(t);
  const requests = [];
  service.network.request = async (url, opts) => {
    requests.push([url.href, opts.method]);
    const location = url.hostname === '123.123.123.123' ? 'http://other.invalid/eportal/index.jsp?mac=ab1234567890'
      : url.pathname === '/' ? '/eportal/redirectortosuccess.jsp' : 'http://123.123.123.123/';
    opts.onResponse({ status: 302, location, setCookies: [] });
    return '';
  };
  await service.initialize();
  assert.equal(service.snapshot().network.trusted, false);
  assert.ok(requests.some(([url]) => url === 'http://123.123.123.123/'));
  assert.ok(requests.every(([url, method]) => method === 'GET' && !url.includes('other.invalid')));
  assert.match(JSON.stringify(service.logs), /已拦截/);
  assert.doesNotMatch(JSON.stringify(service.logs), /ab1234567890/);
});

function browserFixture(t, row = ethernet, start = '2026-12-14T12:00+08:00') {
  let authenticated = false;
  let now = Date.parse(start);
  const actions = [];
  const timers = new Set();
  const { service, driver } = makeService(t, row, {
    now: () => now,
    setTimer(fn, delay) { const timer = { fn, delay }; timers.add(timer); return timer; },
    clearTimer(timer) { timers.delete(timer); },
    operation: async (profile, action) => {
      actions.push(action);
      if (action === 'login') authenticated = true;
      if (action === 'logout') authenticated = false;
      return { online: authenticated, portalUrl: profile.homepage, message: 'test' };
    },
  });
  service.saveSettings({ autoConnect: false, reconnectIntervalSeconds: 3 });
  service.startBrowserSync();
  const advance = async () => {
    assert.equal(timers.size, 1, 'only one active timer');
    const [timer] = timers;
    timers.delete(timer);
    now += timer.delay;
    await timer.fn();
  };
  return { service, driver, actions, timers, advance, setOnline(value) { authenticated = value; } };
}

for (const row of [ethernet, wireless, { ...wireless, label: 'CDUTYB-WEB' }]) {
  test('browser login enrolls ' + row.label + ' and guard recovers browser logout once', async t => {
    const { service, actions, advance, setOnline, timers } = browserFixture(t, row);
    await service.initialize();
    assert.equal(service.snapshot().network.trusted, false);
    setOnline(true);
    await advance();
    const online = service.snapshot();
    assert.equal(online.connection.status, 'connected');
    assert.equal(online.network.trusted, true);
    assert.equal(online.sessionUsername, undefined);
    assert.equal(online.connection.monitoring, true);
    assert.equal(online.network.canRemember, false);
    assert.equal(actions.includes('login'), false);
    assert.equal([...timers][0].delay, 3000);
    setOnline(false);
    await advance();
    assert.deepEqual(actions.slice(-2), ['status', 'login']);
    assert.equal(service.snapshot().connection.status, 'connected');
    assert.notEqual(service.snapshot().portalSessionId, online.portalSessionId);
    await advance();
    assert.equal(actions.filter(x => x === 'login').length, 1);
    assert.equal(service.snapshot().network.records.length, 1);
    assert.equal(service.logs.filter(item => item.message === '已重新连接校园网。').length, 1);
  });
}

test('night-time browser observation honours quiet hours and resumes normal checks after wake time', async t => {
  const { service, timers, actions, advance } = browserFixture(t, ethernet, '2026-12-14T06:26+08:00');
  service.saveSettings({ autoReconnect:false });
  await service.initialize();
  assert.equal(service.network.current.portalVerified, true);
  assert.equal(service.savingPower(), true, 'passive checks retain their quiet interval');
  assert.equal(service.snapshot().recovery, 'idle', 'a reachable portal must leave manual sign-in accessible');
  assert.equal(timers.size, 1);
  assert.equal([...timers][0].delay, 300000);
  await advance();
  assert.deepEqual(actions, ['status', 'status']);
  assert.equal(timers.size, 1);
  assert.equal([...timers][0].delay, 3000);
});

test('guard off still observes and remembers browser sessions without initiating authentication', async t => {
  const { service, actions, advance, setOnline } = browserFixture(t);
  service.saveSettings({ autoReconnect: false });
  setOnline(true);
  await service.initialize();
  assert.equal(service.snapshot().network.trusted, true);
  assert.equal(service.snapshot().connection.monitoring, false);
  setOnline(false);
  await advance();
  assert.equal(service.snapshot().connection.status, 'idle');
  setOnline(true);
  await advance();
  assert.equal(service.snapshot().connection.status, 'connected');
  assert.ok(actions.every(action => action === 'status'));
});

test('client logout and pause keep status synchronized without logging back in', async t => {
  for (const pause of [false, true]) {
    const { service, advance, actions, setOnline } = browserFixture(t);
    setOnline(true);
    await service.initialize();
    if (pause) service.setGuardPaused(true);
    else await service.disconnect();
    setOnline(false);
    await advance();
    assert.equal(service.snapshot().connection.status, 'idle');
    setOnline(true);
    await advance();
    assert.equal(service.snapshot().connection.status, 'connected');
    assert.equal(service.snapshot().connection.reconnectPaused, true);
    assert.equal(service.snapshot().connection.monitoring, false);
    assert.equal(actions.includes('login'), false);
  }
});

test('explicitly removed campus stays unremembered through browser reads and guard ticks', async t => {
  const { service, actions, advance, setOnline } = browserFixture(t);
  setOnline(true);
  await service.initialize();
  const [record] = service.snapshot().network.records;
  service.forgetNetwork(record.id);
  await service.checkStatus();
  await advance();
  assert.equal(service.snapshot().network.records.length, 0);
  setOnline(false);
  await advance();
  assert.equal(actions.includes('login'), false);
});

test('three second guard and a foreground check do not issue concurrent login requests', async t => {
  const { service, advance, actions, setOnline } = browserFixture(t);
  setOnline(true);
  await service.initialize();
  setOnline(false);
  let resume;
  const gate = new Promise(resolve => { resume = resolve; });
  const original = service.operation;
  service.operation = async (...args) => { await gate; return original(...args); };
  const tick = advance();
  await new Promise(resolve => setImmediate(resolve));
  await service.refreshForegroundStatus();
  await service.monitorTick();
  resume();
  await tick;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(actions.filter(action => action === 'login').length, 1);
});

test('a blocked boot self-recovers after the original portal returns without a foreground click', async t => {
  let now = Date.parse('2026-12-13T10:00:00+08:00');
  const timers = new Set();
  const { service } = await bootFixture(t, {
    now: () => now,
    setTimer(fn, delay) { const timer = { fn, delay }; timers.add(timer); return timer; },
    clearTimer(timer) { timers.delete(timer); },
  });
  service.startBrowserSync();
  const blocked = mockBootPortal(service, Infinity);
  await service.initialize();
  assert.equal(service.snapshot().network.trusted, false);
  assert.equal(service.snapshot().connection.canDisconnect, false);
  assert.equal(blocked.some(([, method]) => method === 'POST'), false);
  const traffic = mockBootPortal(service, 0);
  for (let i = 0; i < 3 && service.connection.status !== 'connected'; i++) {
    const timer = service.browserTimer || service.monitorTimer;
    assert.ok(timer && timers.delete(timer), 'a read-only retry or regular monitor must still be scheduled');
    now += timer.delay;
    await timer.fn();
  }
  assert.equal(service.snapshot().network.trusted, true);
  assert.equal(service.snapshot().connection.status, 'connected');
  assert.equal(traffic.filter(([, method]) => method === 'POST').length, 1);
});
