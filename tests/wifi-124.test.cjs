'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createWifiRoaming } = require('../electron/campus-wifi.cjs');
const { clock } = require('./handoff-fixture.cjs');

const target = { index:4, ssid:'WIFI-STU', profile:'saved-dorm' };

async function unplug(t, issue, quiet = true) {
  const time = clock(0);
  const scans = [], states = [], joins = [];
  const observer = {
    rows:[], wireConnected:true, issue, ssid:'',
    async wifiState() {
      states.push(time.now());
      const status = ['unavailable','disabled','denied'].includes(this.issue) ? this.issue : 'ok';
      return { status, interfaces:[{ index:4, connected:Boolean(this.ssid), ssid:this.ssid, busy:false }] };
    },
    async wifiScan() {
      scans.push(time.now());
      if (this.issue === 'burst' && scans.length === 1) void roaming.update(true);
      return { status:this.issue === 'scan' ? 'unavailable' : 'ok', networks:['empty','burst'].includes(this.issue) ? [] : [target] };
    },
    async wifiJoin(candidate, expected) {
      joins.push(time.now());
      assert.deepEqual(candidate, target);
      assert.equal(expected, '');
      if (this.issue === 'reject') return false;
      this.ssid = candidate.ssid;
      return true;
    },
  };
  const policy = { candidates:[target.ssid], active:'', failed:'', generation:1, quiet };
  const roaming = createWifiRoaming({ observer, ...time, report:() => {},
    policy:() => ({ ...policy, enabled:!observer.wireConnected }) });
  t.after(() => roaming.dispose());
  await roaming.update();
  observer.wireConnected = false;
  await roaming.update();
  return { ...time, observer, policy, roaming, scans, states, joins };
}

for (const issue of ['empty', 'unavailable', 'scan', 'reject']) {
  test('cable loss and ' + issue + ' allow one fresh confirmation after five seconds', async t => {
    const f = await unplug(t, issue);
    const before = issue === 'reject' ? [0] : [];
    assert.deepEqual(f.joins, before);
    f.observer.issue = null;
    await f.advance(4999);
    await f.roaming.update(true);
    assert.deepEqual(f.joins, before);
    await f.advance(1);
    assert.deepEqual(f.joins, [...before, 5000]);
    assert.equal(f.scans.at(-1), 5000);
  });
}

for (const quiet of [true, false]) {
  test('continued empty scans resume the configured cadence after a single confirmation, quiet=' + quiet, async t => {
    const f = await unplug(t, 'empty', quiet);
    const interval = quiet ? 300000 : 30000;
    await f.advance(5000 + interval * 2);
    assert.deepEqual(f.scans, [0, 5000, 5000 + interval, 5000 + 2 * interval]);
    assert.deepEqual(f.joins, []);
  });
}

test('two rejected associations restore the ordinary candidate cooldown', async t => {
  const f = await unplug(t, 'reject');
  await f.advance(304999);
  assert.deepEqual(f.joins, [0, 5000]);
  await f.advance(1);
  assert.deepEqual(f.joins, [0, 5000, 305000]);
});

test('a second update arriving during the scan cannot consume the delayed confirmation immediately', async t => {
  const f = await unplug(t, 'burst');
  await f.advance(4999);
  assert.deepEqual(f.scans, [0]);
  await f.advance(1);
  assert.deepEqual(f.scans, [0, 5000]);
});

test('radio or permission restrictions prevent fast rechecks even after cable loss', async t => {
  for (const issue of ['disabled', 'denied']) {
    const f = await unplug(t, issue);
    await f.advance(299999);
    assert.deepEqual(f.states, [0]);
    assert.deepEqual(f.scans, []);
    assert.deepEqual(f.joins, []);
  }
});

test('a hotspot association during the delay wins before DHCP', async t => {
  const f = await unplug(t, 'empty');
  f.observer.issue = null;
  f.observer.ssid = 'private';
  await f.advance(300000);
  assert.deepEqual(f.scans, [0]);
  assert.deepEqual(f.joins, []);
});

test('cable return cancels a pending confirmation', async t => {
  const f = await unplug(t, 'empty');
  f.observer.issue = null;
  f.observer.wireConnected = true;
  await f.roaming.update();
  await f.advance(300000);
  assert.deepEqual(f.scans, [0]);
  assert.deepEqual(f.joins, []);
});
