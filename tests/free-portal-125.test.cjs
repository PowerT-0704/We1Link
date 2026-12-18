'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { YibinNetwork, YibinService } = require('../electron/yibin.cjs');
const { defaultProfile } = require('../electron/profiles.cjs');
const { encryptPassword } = require('../electron/ruijie.cjs');
const { createWifiRoaming } = require('../electron/campus-wifi.cjs');
const { clock } = require('./handoff-fixture.cjs');

const address = '192.0.2.37';
const query = 'wlanuserip=' + address + '&wlanacname=fixture&ssid=CDUTYB-WEB';
const page = '<html><form><input id="passwordEncrypt" value="false"></form>' +
  '<script src="http://10.26.30.253:8080/eportal/interface/index_files/pc/login_bch.js?v=1"></script></html>';

function fixture(t, options = {}) {
  const ssid = options.ssid || 'CDUTYB-WEB';
  const row = { type:'wireless', networkId:randomUUID(), index:8, label:ssid, ssid, savedProfile:true, addresses:[address] };
  const driver = { ready:true, wireConnected:false, rows:[row],
    route:async (_, index) => index === row.index ? row : null };
  const state = { online:false, posts:[], probes:0, reads:0 };
  const network = new YibinNetwork(driver, { request:async (url, opts) => {
    assert.equal(opts.localAddress, address);
    const redirect = location => { opts.onResponse({ status:302, location, setCookies:['JSESSIONID=fixture-only; Path=/'] }); return ''; };
    if (url.href === 'http://123.123.123.123/') {
      state.probes++;
      assert.equal(opts.method, 'GET');
      assert.ok(!opts.headers.Cookie && !opts.body);
      return '<script>location.replace("' + new URL('/eportal/index.jsp?' + (options.query ?? query), defaultProfile.homepage).href + '");</script>';
    }
    assert.equal(url.origin, new URL(defaultProfile.homepage).origin);
    if (url.pathname === '/') {
      state.reads++;
      return redirect('/eportal/redirectortosuccess.jsp');
    }
    if (url.pathname === '/eportal/redirectortosuccess.jsp') return redirect(state.online ? '/eportal/success.jsp' : 'http://123.123.123.123/');
    if (url.pathname === '/eportal/index.jsp') return options.page ?? page;
    if (url.pathname === '/eportal/success.jsp') return '<html>ePortal</html>';
    assert.equal(url.searchParams.get('method'), 'login');
    state.posts.push(new URLSearchParams(opts.body));
    if (options.reject) return JSON.stringify({ result:'fail', message:options.reject });
    state.online = true;
    return '{"result":"success"}';
  } });
  const service = new YibinService({
    directory:require('node:path').join(require('node:os').tmpdir(), randomUUID()),
    network, platform:'win32', ...options.timer,
    safeStorage:{ isEncryptionAvailable:()=>true, encryptString:s=>Buffer.from(s), decryptString:b=>b.toString() },
  });
  service.persist = () => {};
  const user = '20261234' + (options.suffix ?? '@ct');
  service.completeOnboarding({ username:user, password:'fixture-secret', rememberPassword:true });
  service.saveSettings({ autoConnect:options.startup !== false, autoReconnect:true });
  t.after(() => service.dispose());
  return { service, state, user };
}

for (const suffix of ['', '@cm','@cu','@ct']) {
  test('verified CDUTYB-WEB login via relay, no mac, keeps saved identity ' + suffix, async t => {
    const { service, state, user } = fixture(t, { suffix });
    await service.initialize();
    assert.equal(state.posts.length, 1);
    const form = state.posts[0];
    assert.equal(form.get('userId'), '20261234');
    assert.equal(form.get('passwordEncrypt'), 'true');
    assert.equal(form.get('password'), encryptPassword('fixture-secret','111111111',defaultProfile.ruijie.publicKey));
    assert.equal(form.get('queryString'), encodeURIComponent(query));
    assert.equal(form.get('service'), '');
    assert.equal(service.currentAccount().username, user);
    assert.equal(service.snapshot().connection.monitoring, true);
    assert.doesNotMatch(JSON.stringify(service.logs), /fixture-secret|fixture-only|192\.0\.2\.37|20261234/);
    await service.monitorTick();
    assert.equal(state.posts.length, 1);
    state.online = false;
    await service.monitorTick();
    assert.equal(state.posts.length, 2);
    assert.equal(service.snapshot().connection.status, 'connected');
  });
}

for (const [name, options] of Object.entries({
  missingController:{ query:query.replace('wlanacname=fixture&','') },
  wrongSource:{ query:query.replace(address,'192.0.2.38') },
  wrongSSID:{ query:query.replace('CDUTYB-WEB','WIFI-STU') },
  duplicate:{ query:query + '&ssid=CDUTYB-WEB' },
  emptyMac:{ query:query + '&mac=' },
  differentPortal:{ page:'<html>ePortal</html>' },
  commentedMarkup:{ page:'<html>ePortal<!--' + page + '--></html>' },
  notAnAttribute:{ page:page.replace(' src=', ' data-src=') },
  foreignScript:{ page:page.replace('10.26.30.253','example.invalid') },
  dorm:{ ssid:'WIFI-STU' },
})) test('no missing-mac exception for ' + name, async t => {
  const { service, state } = fixture(t, options);
  await service.initialize();
  assert.equal(state.posts.length, 0);
  assert.equal(service.snapshot().network.trusted, false);
  assert.equal(service.lastStatusError, 'PORTAL_PARAMETERS');
  if (!options.ssid) assert.equal(service.snapshot().freeParametersMissing, true);
});

test('free network without automatic consent offers manual login only', async t => {
  const { service, state } = fixture(t, { startup:false });
  let last;
  service.on('snapshot', value => { last = value; });
  await service.initialize();
  assert.equal(state.posts.length, 0);
  assert.equal(last?.freeNeedsLogin, true);
  assert.equal(service.snapshot().freeNeedsLogin, true);
  await service.connectCurrent();
  assert.equal(state.posts.length, 1);
  assert.equal(service.snapshot().freeNeedsLogin, false);
});

test('a second address on the same free adapter cannot reuse the first landing query', async t => {
  const { service, state } = fixture(t);
  const { network } = service;
  const row = network.observer.rows[0];
  row.addresses = [address,'192.0.2.38'];
  const scope = await network.open(defaultProfile, {}, service.networkPreferences);
  network.observer.route = async () => ({ ...row, addresses:['192.0.2.38'] });
  await assert.rejects(network.sourceRoute(scope, defaultProfile.homepage), { code:'NETWORK_CHANGED' });
  await network.confirmOnline(scope, defaultProfile.homepage);
  assert.ok(!network.proof);
  assert.equal(state.posts.length, 0);
});

test('a password rejection on free Wi-Fi pauses without suggesting a carrier', async t => {
  const { service, state } = fixture(t, { reject:'密码错误' });
  await service.initialize();
  assert.equal(state.posts.length, 1);
  assert.equal(service.snapshot().connection.reconnectPaused, true);
  assert.doesNotMatch(service.snapshot().connection.message, /运营商/);
});

test('new student, unsaved open network, DHCP, 30 minutes of guard, cable ignored and no repeat on Wi-Fi recovery', async t => {
  const timer = clock(Date.parse('2026-12-18T09:00:00+08:00'));
  const { service, state } = fixture(t, { suffix:'', timer });
  const observer = service.network.observer;
  const free = { ...observer.rows[0], savedProfile:false };
  const cable = { type:'wired', index:3, label:'LAN', networkId:randomUUID(), addresses:['192.0.2.9'] };
  observer.rows = [cable];
  observer.wireConnected = true;
  let associated = false, joins = 0;
  const target = { ssid:free.ssid, index:free.index, discovery:true };
  observer.wifiState = async () => ({ status:'ok', interfaces:[{ index:free.index, connected:associated,
    ssid:associated ? free.ssid : '', busy:false }] });
  observer.wifiScan = async () => ({ status:'ok', networks:[target] });
  observer.wifiJoin = async (choice, previous) => {
    assert.deepEqual(choice, target);
    assert.equal(previous, '');
    joins++;
    associated = true;
    return true;
  };
  const roam = createWifiRoaming({ observer, policy:() => service.wifiPolicy(), ...timer,
    report:(...args) => service.reportWifi(...args) });
  t.after(() => roam.dispose());
  await service.initialize();
  await roam.update();
  assert.equal(joins, 1);
  assert.equal(state.posts.length, 0);
  assert.equal(service.snapshot().network.wifi.phase, 'address');
  observer.rows = [cable,free];
  await service.onNetworkChanged();
  await roam.update();
  assert.equal(service.snapshot().connection.monitoring, true);
  const before = state.reads;
  await timer.advance(30 * 60000);
  assert.equal(state.reads - before, 180);
  assert.equal(state.posts.length, 1);
  associated = false;
  observer.rows = [cable];
  await service.onNetworkChanged();
  await roam.update();
  assert.equal(joins, 2);
  observer.rows = [cable,free];
  await service.onNetworkChanged();
  await roam.update();
  assert.equal(state.posts.length, 1);
  assert.equal(service.snapshot().connection.monitoring, true);
  assert.equal(service.snapshot().network.access, 'free');
  assert.equal(service.snapshot().deviceLimit?.active, undefined);
});

test('free guard survives overnight missing parameters, resumes without a stale session or device release', async t => {
  const timer = clock(Date.parse('2026-12-17T23:15:00+08:00'));
  const options = { timer };
  const { service, state } = fixture(t, options);
  await service.initialize();
  assert.equal(state.posts.length, 1);
  state.online = false;
  options.query = 'ssid=CDUTYB-WEB';
  await timer.advance(20000);
  assert.equal(service.snapshot().quietReason, 'free-parameters');
  const before = state.reads;
  await timer.advance(6 * 60 * 60000);
  assert.equal(state.reads - before, 72);
  assert.equal(state.posts.length, 1);
  service.suspendNetwork();
  await timer.advance(60 * 60000);
  assert.equal(state.reads - before, 72);
  options.query = query;
  await service.resumeNetwork();
  assert.equal(service.snapshot().connection.monitoring, true);
  assert.equal(state.posts.length, 2);
  assert.equal(service.snapshot().quietReason, undefined);
});
