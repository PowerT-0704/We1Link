'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { WindowsNetworkObserver } = require('../electron/windows-network.cjs');

// A pipe fixture only. No native process, network adapter or user profiles.
const encode = value => Buffer.from(value).toString('base64');
const id = '12345678-0000-4222-8333-000000000000';
const wifi = (name, ssid, saved = '0') =>
  [id, '4', 'wireless', encode(name), '192.0.2.4', encode(ssid), saved].join(',');
const wire = [id, '9', 'wired', encode('Ethernet'), '192.0.2.9', '', '0'].join(',');
const target = { index: 4, ssid: 'WIFI-STU', profile: '宿舍,偏好;1' };
const visible = [target.index, encode(target.ssid), encode(target.profile)].join(',');

function fixture(t, rows = '', cable = '0') {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() });
  const commands = [];
  child.stdin.on('data', data => commands.push(data.toString().replace(/\n$/, '').split('\t')));
  const observer = new WindowsNetworkObserver('unused', () => child);
  observer.start();
  t.after(() => { observer.stop(); child.stdout.end(); });
  const send = (...fields) => child.stdout.write(fields.join('\t') + '\r\n');
  const reply = (status, payload = '') => send(...commands.at(-1).slice(0, 2), status, payload);
  send('W', '3', '1');
  send('S', rows, cable);
  return { observer, child, commands, send, reply };
}

test('local type evidence covers every protected address, including disconnected and shared adapters', async t => {
  const { observer, commands, send } = fixture(t);
  const macs = ['020000000001', '02000000000A', '02000000000B', '02000000000C'];
  const answer = [macs.join(','), 'wired,wireless,wireless,both'];
  assert.deepEqual(commands, []);
  let changes = 0;
  observer.on('change', () => changes++);
  const inventory = observer.localInterfaces();
  const legacy = observer.localMacs();
  assert.deepEqual(commands, [['M', '1'], ['M', '2']]);
  send('M', '2', ...answer);
  send('R', '1', wire);
  send('M', '1', ...answer);
  const rows = await inventory;
  assert.deepEqual(rows, [
    { mac:'020000000001', type:'wired' },
    { mac:'02000000000a', type:'wireless' },
    { mac:'02000000000b', type:'wireless' },
    { mac:'02000000000c', type:'wired' },
    { mac:'02000000000c', type:'wireless' },
  ]);
  assert.deepEqual([...new Set(rows.map(row => row.mac))], await legacy);
  assert.equal(changes, 0);
  assert.deepEqual(observer.rows, []);
  assert.equal(JSON.stringify(observer).includes('02000000000'), false);
});

test('old and malformed inventory replies never supply partial or guessed type evidence', async t => {
  const { observer, commands, send, child } = fixture(t, wire, '1');
  const mac = '020000000001';
  for (const fields of [[mac], [mac,''], [mac,'wifi'], [mac,'wired','unexpected'],
    [mac + ',020000000002','wired'], [mac,'wired,wireless'], [mac + ',invalid','wired,wireless'],
    [Array(257).fill(mac).join(','), Array(257).fill('wired').join(',')]]) {
    const inventory = observer.localInterfaces();
    send(...commands.at(-1), ...fields);
    assert.equal(await inventory, null);
  }
  const legacy = observer.localMacs();
  send(...commands.at(-1), mac);
  assert.deepEqual(await legacy, [mac]);
  const interrupted = observer.localInterfaces();
  child.emit('exit', 1);
  send(...commands.at(-1), mac, 'wired');
  assert.equal(await interrupted, null);
  assert.equal(await observer.localInterfaces(), null);
});

test('only a typed native failure can identify a virtual default and legacy callers still fail closed', async t => {
  const { observer, reply } = fixture(t,wire,'1');
  const direct = observer.route('192.0.2.1');
  reply('','virtual');
  assert.equal(await direct,null);
  for (const reason of ['virtual','mismatch','unknown']) {
    const pending = observer.routeDetail('192.0.2.1');
    reply('',reason);
    assert.deepEqual(await pending,{ row:null, reason:reason === 'unknown' ? 'missing' : reason });
  }
  const malformed = observer.routeDetail('192.0.2.1');
  reply('invalid','virtual');
  assert.equal((await malformed).reason,'missing');
});

test('wireless label is the exact connected SSID on this adapter, never an NLM alias', t => {
  const { observer, send, commands } = fixture(t, wifi('WIFI-STU 2', 'WIFI-STU', '1'));
  assert.deepEqual(observer.rows, [{ networkId: id, index: 4, type: 'wireless', label: 'WIFI-STU',
    networkName: 'WIFI-STU 2', ssid: 'WIFI-STU', savedProfile: true, addresses: ['192.0.2.4'] }]);
  send('S', wifi('WIFI-STU', 'My Phone'), '0');
  assert.equal(observer.rows[0].label, 'My Phone');
  assert.equal(observer.rows[0].savedProfile, false);
  for (const row of [wifi('WIFI-STU', ''), wifi('WIFI-STU', 'a'.repeat(33)),
    wifi('WIFI-STU', 'WIFI-STU\0'), wifi('CDUTYB-WEB', '').split(',').slice(0, 5).join(',')]) {
    send('S', row, '0');
    assert.deepEqual(observer.rows, []);
  }
  send('S', wire, '1');
  assert.equal(observer.rows[0].label, 'Ethernet');
  assert.equal(observer.rows[0].ssid, '');
  assert.equal(observer.rows[0].savedProfile, false);
  assert.deepEqual(commands, [], 'Passive snapshots must never initiate a scan');
});

test('passive permission changes reach the UI and clear when the observer recovers', t => {
  const { observer, send } = fixture(t);
  let events = 0;
  observer.on('change', () => events++);
  for (const value of ['denied', 'unavailable', null]) {
    send('S', '', '0', value ?? '');
    assert.equal(observer.wifiIssue, value);
  }
  assert.equal(events, 3);
});

test('pre-DHCP state preserves association and busy status even with no SSID or IPv4', async t => {
  const { observer, commands, reply } = fixture(t);
  const state = observer.wifiState();
  assert.equal(commands[0][0], 'A');
  reply('ok', '4,,1,0;5,,0,1;6,' + encode('My Phone') + ',1,0;7,,0,0');
  assert.deepEqual(await state, { status: 'ok', interfaces: [
    { index: 4, ssid: '', connected: true, busy: false },
    { index: 5, ssid: '', connected: false, busy: true },
    { index: 6, ssid: 'My Phone', connected: true, busy: false },
    { index: 7, ssid: '', connected: false, busy: false },
  ] });
  assert.deepEqual(observer.rows, []);
  for (const invalid of ['4,,1,0;4,,0,0', '4,,2,0', '4,YQ==,0,0', '0,,0,0', '']) {
    const pending = observer.wifiState();
    reply('ok', invalid);
    assert.deepEqual(await pending, { status: 'unavailable', interfaces: [] });
  }
});

test('only a fresh, exact visible profile may replace the expected campus SSID', async t => {
  const { observer, commands, reply } = fixture(t);
  assert.equal(await observer.wifiJoin(target), false);
  const scan = observer.wifiScan();
  assert.equal(commands[0][0], 'V');
  reply('ok', visible);
  const result = await scan;
  assert.deepEqual(result, { status: 'ok', networks: [target] });
  result.networks[0].profile = 'unrelated';
  assert.equal(await observer.wifiJoin(result.networks[0]), false);
  assert.equal(await observer.wifiJoin({ ...target, index: 9 }), false);
  assert.equal(await observer.wifiJoin({ ...target, ssid: 'CDUTYB-WEB' }), false);
  assert.equal(await observer.wifiJoin(target, 'My Phone'), false);
  assert.equal(await observer.wifiJoin(target, 'WIFI-STU'), false);
  assert.equal(commands.length, 1);
  const join = observer.wifiJoin(target, 'CDUTYB-WEB');
  assert.deepEqual(commands.at(-1), ['J', '2', '4', encode(target.ssid), encode(target.profile), encode('CDUTYB-WEB'), '0']);
  reply('ok');
  assert.equal(await join, true);
  observer.wifiCandidates.expires = 0;
  assert.equal(await observer.wifiJoin(target), false);
  assert.equal(commands.length, 2);
});

test('one persistent profile covering two SSIDs still selects the requested network explicitly', async t => {
  const { observer, commands, reply, send } = fixture(t, wifi('Campus 2', 'CDUTYB-WEB', 'open'));
  const free = { ...target, ssid: 'CDUTYB-WEB' };
  const scan = observer.wifiScan();
  reply('ok', [free.index, encode(free.ssid), encode(free.profile)].join(',') + ';' + visible);
  assert.deepEqual((await scan).networks, [free, target]);
  const joined = observer.wifiJoin(target, free.ssid);
  assert.deepEqual(commands.at(-1).slice(2), ['4', encode(target.ssid), encode(target.profile), encode(free.ssid), '0']);
  reply('ok');
  assert.equal(await joined, true);
  assert.equal(observer.rows[0].savedProfile, false, 'Join acknowledgement alone must not confer trust');
  send('S', wifi('Campus 2', 'WIFI-STU', '1'), '0');
  assert.equal(observer.rows[0].savedProfile, true);
  send('S', wifi('Campus 2', 'WIFI-STU', '0'), '0');
  assert.equal(observer.rows[0].ssid, 'WIFI-STU');
  assert.equal(observer.rows[0].savedProfile, false, 'An unavailable profile proof still allows manual verification');
});

const freeSsid = 'CDUTYB-WEB';
const discovered = { index:4, ssid:freeSsid, discovery:true };
const open = '4,' + encode(freeSsid) + ',,open';

test('only a fresh explicit open discovery can request a profile-free join', async t => {
  const { observer, commands, reply } = fixture(t);
  for (const payload of [open.replace('open', ''), open.replace(',,', ',YQ==,'),
    '4,' + encode('CDUTYB-WEB-guest') + ',,open', '4,' + encode('WIFI-STU') + ',,open',
    '4,' + encode('B1-201') + ',,open', open + ',extra', '4,' + encode(freeSsid) + ',']) {
    const scan = observer.wifiScan();
    reply('ok', payload);
    assert.equal((await scan).status, 'unavailable');
    assert.equal(await observer.wifiJoin(discovered), false);
  }
  const scan = observer.wifiScan();
  reply('ok', open);
  assert.deepEqual((await scan).networks, [discovered]);
  for (const change of [{ index:6 }, { ssid:'WIFI-STU' }, { profile:'' }, { discovery:undefined }]) {
    assert.equal(await observer.wifiJoin({ ...discovered, ...change }), false);
  }
  assert.equal(await observer.wifiJoin(discovered, 'My Phone'), false);
  const join = observer.wifiJoin(discovered);
  assert.deepEqual(commands.at(-1).slice(2), ['4', encode(freeSsid), '', '', '0', 'open']);
  reply('ok');
  assert.equal(await join, true);
  assert.deepEqual(observer.rows, []);
  observer.wifiCandidates.expires = 0;
  assert.equal(await observer.wifiJoin(discovered), false);
});

test('manual and unsafe hints cannot authorize discovery or downgrade a saved free profile', async t => {
  const { observer, commands, reply, send } = fixture(t);
  const saved = { index:4, ssid:freeSsid, profile:'free-campus' };
  const savedRow = '4,' + encode(freeSsid) + ',' + encode(saved.profile);
  for (const payload of [open.replace('open', 'manual'), open + ';' + open.replace('open', 'unsafe'),
    savedRow + ';' + open.replace('open', 'unsafe'), open + ';' + savedRow]) {
    const scan = observer.wifiScan();
    reply('ok', payload);
    assert.equal((await scan).status, 'ok');
    assert.equal(await observer.wifiJoin(discovered), false);
    if (payload.includes('unsafe')) assert.equal(await observer.wifiJoin(saved), false);
    assert.equal(commands.at(-1)[0], 'V');
  }
  const join = observer.wifiJoin(saved);
  assert.deepEqual(commands.at(-1).slice(2), ['4', encode(freeSsid), encode(saved.profile), '', '0']);
  send('S', '', '0', 'unsafe');
  reply('ok');
  assert.equal(await join, false);
  assert.equal(observer.wifiIssue, 'unsafe');
  const state = observer.wifiState();
  reply('unsafe');
  assert.deepEqual(await state, { status:'unsafe', interfaces:[] });
});

test('the free SSID needs current open security proof on snapshots and every pinned route', async t => {
  const free = wifi('Campus 2', freeSsid, 'open');
  const { observer, reply, send } = fixture(t, free);
  assert.equal(observer.rows[0].ssid, freeSsid);
  assert.equal(observer.rows[0].savedProfile, false);
  const valid = observer.route('192.0.2.1', 4);
  reply(free);
  assert.equal((await valid).ssid, freeSsid);
  for (const entry of [wifi('Campus 2', freeSsid), wifi('Campus 2', freeSsid, '1'), wifi('Campus', 'WIFI-STU', 'open')]) {
    send('S', free, '0');
    const route = observer.route('192.0.2.1', 4);
    reply(entry);
    assert.equal(await route, null);
    send('S', entry, '0');
    assert.deepEqual(observer.rows, []);
  }
  send('S', free, '0');
  const stale = observer.route('192.0.2.1', 4);
  send('S', '', '0', 'unsafe');
  reply(free);
  assert.equal(await stale, null);
});

test('Wi-Fi activity does not block pinned routes, and wrong adapter or unrelated replies cannot succeed', async t => {
  const wireless = wifi('WIFI-STU 2', 'WIFI-STU', '1');
  const { observer, commands, reply, send } = fixture(t, wire + ';' + wireless, '1');
  const scan = observer.wifiScan();
  const [kind, request] = commands.at(-1);
  assert.deepEqual(await observer.wifiState(), { status: 'busy', interfaces: [] });
  const route = observer.route('192.0.2.1', 4);
  assert.deepEqual(commands.at(-1), ['R', '2', '192.0.2.1', '4']);
  send('R', '2', wireless);
  assert.equal((await route).ssid, 'WIFI-STU');
  send(kind, request, 'ok', visible);
  await scan;
  const join = observer.wifiJoin(target);
  const command = commands.at(-1);
  assert.equal(command.at(-1), '1');
  send('V', command[1], 'ok', visible);
  send('J', request, 'ok');
  assert.deepEqual(await observer.wifiScan(), { status: 'busy', networks: [] });
  const mismatched = observer.route('192.0.2.1', 4);
  reply(wire);
  assert.equal(await mismatched, null);
  const ethernet = observer.route('192.0.2.1', 9);
  reply(wire);
  assert.equal((await ethernet).type, 'wired');
  send('J', command[1], 'unavailable');
  assert.equal(await join, false);
});

test('scan failure, private lookalikes and cable changes cannot authorize an association', async t => {
  const { observer, send, reply } = fixture(t);
  for (const status of ['denied', 'disabled', 'busy', 'unavailable']) {
    const scan = observer.wifiScan();
    reply(status, visible);
    assert.deepEqual(await scan, { status, networks: [] });
  }
  for (const payload of ['4,' + encode('WIFI-STU-other') + ',YQ==', '4,' + encode('WIFI-STU') + ',', '4,!@,YQ==']) {
    const scan = observer.wifiScan();
    reply('ok', payload);
    assert.equal((await scan).status, 'unavailable');
  }
  const interrupted = observer.wifiScan();
  send('L', '1');
  reply('ok', visible);
  assert.equal((await interrupted).status, 'unavailable');
  const scan = observer.wifiScan();
  reply('ok', visible);
  await scan;
  send('S', '', '0');
  assert.equal(await observer.wifiJoin(target), false);
});

test('an unpinned reply cannot override Ethernet and a stale adapter cannot authorize a route', async t => {
  const wireless = wifi('WIFI-STU 2', 'WIFI-STU', '1');
  const { observer, send, reply } = fixture(t, wire + ';' + wireless, '1');
  const unpinned = observer.route('192.0.2.1');
  reply(wireless);
  assert.equal(await unpinned, null);
  for (const changed of [wifi('WIFI-STU 2', 'WIFI-STU', '0'), wifi('WIFI-STU', 'private'),
    wireless.replace('192.0.2.4', '192.0.2.42')]) {
    const pending = observer.route('192.0.2.1', 4);
    reply(changed);
    assert.equal(await pending, null);
  }
  const pending = observer.route('192.0.2.1', 4);
  send('D', '4');
  reply(wireless);
  assert.equal(await pending, null);
});

test('a timed-out request does not leave roaming busy or accept an out-of-order association', async t => {
  const { observer, send, reply } = fixture(t);
  const timeout = await observer.requestWifi('V', 1);
  assert.equal(timeout.status, 'unavailable');
  const state = observer.wifiState();
  send('V', '1', 'ok', visible);
  reply('ok', '4,,0,0');
  assert.equal((await state).status, 'ok');
  assert.equal(await observer.wifiJoin(target), false);
});

test('observer exit cancels work and rejects late data', async t => {
  const { observer, child, send, reply } = fixture(t);
  const scan = observer.wifiScan();
  reply('ok', visible);
  await scan;
  const join = observer.wifiJoin(target);
  const route = observer.route('192.0.2.1', 4);
  child.emit('exit', 1);
  assert.equal(await join, false);
  assert.equal(await route, null);
  send('S', wifi('WIFI-STU', 'WIFI-STU', '1'), '0');
  assert.equal(observer.ready, false);
  assert.deepEqual(await observer.wifiState(), { status: 'unavailable', interfaces: [] });
  assert.equal(await observer.wifiJoin(target), false);
});
