'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createWifiRoaming } = require('../electron/campus-wifi.cjs');

const free = 'CDUTYB-WEB';
const dorm = 'WIFI-STU';
const room = 'B4-201';
const index = 7;
const network = (ssid, profile = 'saved-' + ssid) => ({ index, ssid, profile });
const waiting = () => {
  let release;
  const promise = new Promise(resolve => { release = resolve; });
  return { promise, release };
};

function fixture(t, changes = {}) {
  const policy = { enabled:true, candidates:[dorm, room, free], preferDorm:true, generation:1, quiet:false, active:'', failed:'', ...changes };
  let time = 0;
  const timers = new Set();
  const scans = [];
  const joins = [];
  const reports = [];
  const observer = {
    rows: [], state:'ok', scan:'ok', ssid:'', busy:false, visible:[network(room), network(free), network(dorm)], attempts:0,
    async wifiState() {
      this.attempts++;
      return { status:this.state, interfaces:[{ index, ssid:this.ssid, connected:Boolean(this.ssid), busy:this.busy }] };
    },
    async wifiScan() {
      scans.push(time);
      return { status:this.scan, networks:this.visible };
    },
    async wifiJoin(target, expectedSsid) {
      joins.push({ target, expectedSsid });
      if (this.ssid !== expectedSsid || this.reject?.includes(target.ssid)) return false;
      connect(target.ssid, false);
      return true;
    },
  };
  function connect(ssid, address = true) {
    observer.ssid = ssid;
    observer.rows = ssid && address ? [{ type:'wireless', index, label:ssid, addresses:['192.0.2.7'] }] : [];
  }
  const roaming = createWifiRoaming({
    observer, policy:() => ({ ...policy }), now:() => time,
    setTimer(fn, delay) { const timer = { fn, at:time + delay }; timers.add(timer); return timer; },
    clearTimer(timer) { timers.delete(timer); },
    report(phase, target, reason) { reports.push({ phase, target, reason }); },
  });
  async function advance(ms) {
    const end = time + ms;
    for (let steps = 0; ; steps++) {
      assert.ok(steps < 500, 'timer loop');
      assert.ok(timers.size <= 1, 'more than one timer');
      const next = [...timers][0];
      if (!next || next.at > end) break;
      time = next.at;
      timers.delete(next);
      await next.fn();
    }
    time = end;
  }
  t.after(() => { roaming.dispose(); assert.equal(timers.size, 0); });
  return { roaming, observer, connect, advance, policy, scans, joins, reports, timers, targets:() => joins.map(entry => entry.target.ssid) };
}

test('selection follows campus preference, the actual saved profile and adapter, not scan order', async t => {
  const f = fixture(t);
  f.observer.visible = [network(free), network(dorm + '-guest'), network(dorm, ''), { ...network(dorm), index:9 }, network(dorm, '学校 Wi-Fi 2')];
  await f.roaming.update();
  assert.deepEqual(f.joins, [{ target:network(dorm, '学校 Wi-Fi 2'), expectedSsid:'' }]);
  assert.equal(f.reports.at(-1).phase, 'address');
  f.connect(dorm);
  f.policy.active = dorm;
  await f.roaming.update();
  await f.advance(90_000);
  assert.deepEqual(f.targets(), [dorm]);
  assert.equal(f.scans.length, 1);
  assert.equal(f.reports.at(-1).phase, 'idle');
  assert.ok(!JSON.stringify(f.reports).includes('学校 Wi-Fi 2'));
});

const openFree = { index, ssid:free, discovery:true };

test('open discovery is limited to the exact free SSID and ranks below saved campus profiles', async t => {
  for (const [visible, expected] of [
    [[openFree], openFree],
    [[openFree, network(free)], network(free)],
    [[openFree, network(dorm)], network(dorm)],
    [[openFree, network(room)], network(room)],
    [[{ ...openFree, ssid:dorm }, { ...openFree, ssid:room }, { ...openFree, ssid:free + '-guest' }], null],
    [[network(free, ''), { ...openFree, profile:'fake' }, { ...openFree, index:9 }], null],
  ]) {
    const f = fixture(t);
    f.observer.visible = visible;
    await f.roaming.update();
    assert.deepEqual(f.joins, expected ? [{ target:expected, expectedSsid:'' }] : []);
    if (expected === openFree) {
      assert.match(f.reports.find(report => report.phase === 'connecting').reason, /临时连接/);
      f.connect(free);
      f.policy.active = free;
      await f.roaming.update();
      await f.advance(60_000);
      assert.deepEqual(f.targets(), [free]);
    }
  }
});

test('unsafe free names block saved and discovery joins, without invalidating a saved dorm', async t => {
  const unsafe = { index, ssid:free, issue:'unsafe' };
  const f = fixture(t);
  f.observer.visible = [openFree, network(free), unsafe];
  await f.roaming.update();
  assert.deepEqual(f.targets(), []);
  assert.match(f.reports.at(-1).reason, /安全类型异常/);
  f.observer.visible.push(network(dorm));
  await f.advance(30_000);
  assert.deepEqual(f.targets(), [dorm]);
  const blocked = fixture(t);
  blocked.observer.state = 'unsafe';
  await blocked.roaming.update();
  assert.deepEqual(blocked.scans, []);
  assert.match(blocked.reports.at(-1).reason, /安全类型异常/);
});

test('only a visible unusable candidate or a rejected join asks for manual help', async t => {
  const f = fixture(t, { candidates:[free], preferDorm:false });
  f.observer.visible = [network(dorm)];
  await f.roaming.update();
  assert.match(f.reports.at(-1).reason, /暂未发现 CDUTYB-WEB/);
  assert.doesNotMatch(f.reports.at(-1).reason, /手动/);
  f.observer.visible = [openFree];
  f.observer.reject = [free];
  await f.advance(30_000);
  assert.match(f.reports.at(-1).reason, /手动连接一次 CDUTYB-WEB/);
  await f.advance(299_999);
  assert.deepEqual(f.targets(), [free]);
  f.observer.reject = [];
  await f.advance(1);
  assert.deepEqual(f.targets(), [free, free]);
  const dormOnly = fixture(t, { candidates:[dorm], preferDorm:false });
  dormOnly.observer.visible = [openFree, { index, ssid:dorm, issue:'manual' }];
  await dormOnly.roaming.update();
  assert.deepEqual(dormOnly.targets(), []);
  assert.match(dormOnly.reports.at(-1).reason, /手动连接一次并保存宿舍/);
});

test('a private hotspot or disabling active join during open discovery supersedes the scan', async t => {
  for (const hotspot of [true, false]) {
    const f = fixture(t, { candidates:[free], preferDorm:false });
    f.observer.wifiScan = async () => {
      if (hotspot) f.connect('private', false);
      else f.policy.enabled = false;
      return { status:'ok', networks:[openFree] };
    };
    await f.roaming.update();
    assert.deepEqual(f.targets(), []);
  }
});

test('a working free connection is kept until the same saved dorm is visible again after five seconds', async t => {
  const f = fixture(t, { active:free });
  f.connect(free);
  await f.roaming.update();
  await f.advance(4999);
  assert.deepEqual(f.targets(), []);
  await f.advance(1);
  assert.deepEqual(f.scans, [0, 5000]);
  assert.deepEqual(f.joins, [{ target:network(dorm), expectedSsid:free }]);
});

test('a newly selected saved profile gets a fresh confirmation period', async t => {
  const f = fixture(t, { active:free });
  f.connect(free);
  await f.roaming.update();
  f.observer.visible = [network(dorm, 'replacement')];
  await f.advance(5_000);
  assert.deepEqual(f.targets(), []);
  await f.advance(5_000);
  assert.deepEqual(f.joins, [{ target:network(dorm, 'replacement'), expectedSsid:free }]);
});

test('a vanished target or disabled preference never displaces working free Wi-Fi', async t => {
  const f = fixture(t, { active:free });
  f.connect(free);
  await f.roaming.update();
  f.observer.visible = [network(free)];
  await f.advance(5000);
  assert.deepEqual(f.targets(), []);
  f.observer.visible = [network(dorm)];
  f.policy.preferDorm = false;
  f.policy.generation++;
  await f.roaming.update(true);
  await f.advance(60_000);
  assert.deepEqual(f.targets(), []);
});

test('a forced campus mode can change networks only when its saved target is available', async t => {
  for (const [source, target] of [[dorm,free], [free,dorm], [room,free]]) {
    const f = fixture(t, { active:source, candidates:[target], preferDorm:false });
    f.connect(source);
    await f.roaming.update();
    await f.advance(5_000);
    assert.deepEqual(f.joins, [{ target:network(target), expectedSsid:source }]);
  }
});

test('a manually associated room does not become a roam target or get displaced in a compatible mode', async t => {
  for (const candidates of [[dorm], [dorm,free]]) {
    const f = fixture(t, { candidates });
    f.connect(room);
    await f.roaming.update();
    await f.advance(60_000);
    assert.deepEqual(f.targets(), []);
    assert.equal(f.scans.length, 0);
    f.connect('');
    f.observer.visible = [network(room)];
    await f.roaming.update();
    assert.deepEqual(f.targets(), []);
    assert.equal(f.scans.length, 1);
  }
});

test('association failure tries lower-priority saved networks and observes the five-minute cooldown', async t => {
  const f = fixture(t);
  f.observer.reject = [dorm,room];
  await f.roaming.update();
  assert.deepEqual(f.targets(), [dorm, room, free]);
  f.connect(free);
  f.policy.active = free;
  await f.roaming.update();
  f.observer.reject = [];
  await f.advance(299_999);
  assert.deepEqual(f.targets(), [dorm, room, free]);
  await f.advance(5_001);
  assert.deepEqual(f.targets(), [dorm, room, free, dorm]);
});

test('an association we initiated with no IPv4 times out, then tries a fallback', async t => {
  const f = fixture(t, { candidates:[dorm,free] });
  await f.roaming.update();
  await f.advance(19_999);
  assert.deepEqual(f.targets(), [dorm]);
  await f.advance(1);
  assert.deepEqual(f.targets(), [dorm,free]);
  assert.equal(f.joins[1].expectedSsid, dorm);
});

test('late IP observer rows during a roam do not erase our DHCP deadline', async t => {
  const f = fixture(t, { active:free });
  f.connect(free);
  const stale = f.observer.rows;
  await f.roaming.update();
  await f.advance(5000);
  f.observer.rows = stale;
  await f.roaming.update(true);
  await f.advance(2000);
  f.observer.rows = [];
  await f.roaming.update();
  await f.advance(17_999);
  assert.deepEqual(f.targets(), [dorm]);
  await f.advance(1);
  assert.deepEqual(f.targets(), [dorm, room]);
});

test('stale active SSID after disconnect cannot undo a failed association cooldown', async t => {
  const f = fixture(t, { active:dorm });
  const join = f.observer.wifiJoin.bind(f.observer);
  f.observer.reject = [dorm];
  f.observer.wifiJoin = (...args) => {
    if (f.joins.length > 3) throw new Error('association loop');
    return join(...args);
  };
  await f.roaming.update();
  assert.deepEqual(f.targets(), [dorm, room]);
});

test('an explicit portal failure after DHCP falls back once without immediately retrying the failed network', async t => {
  const f = fixture(t);
  await f.roaming.update();
  f.connect(dorm);
  await f.roaming.update();
  assert.deepEqual(f.targets(), [dorm]);
  f.policy.failed = dorm;
  await f.roaming.update();
  assert.deepEqual(f.targets(), [dorm, room]);
  assert.equal(f.joins[1].expectedSsid, dorm);
  f.connect(room);
  f.policy.failed = '';
  f.policy.active = room;
  await f.roaming.update();
  await f.advance(300_000);
  assert.deepEqual(f.targets(), [dorm, room]);
});

test('private, unidentified, busy and externally associated addressless Wi-Fi are never replaced', async t => {
  for (const kind of ['private','hidden','busy','no-ip','stale-row']) {
    const f = fixture(t);
    f.connect(kind === 'no-ip' ? free : 'private-fixture', kind === 'stale-row');
    if (kind === 'hidden') f.observer.wifiState = async () => ({ status:'ok', interfaces:[{ index, connected:true, ssid:'', busy:false }] });
    if (kind === 'busy') { f.connect(''); f.observer.busy = true; }
    if (kind === 'stale-row') f.observer.ssid = '';
    await f.roaming.update();
    await f.advance(60_000);
    assert.deepEqual(f.targets(), []);
    assert.equal(f.scans.length, 0);
    assert.ok(!JSON.stringify(f.reports).includes('private-fixture'));
  }
});

test('a personal hotspot that joined during scanning wins even before DHCP', async t => {
  const f = fixture(t);
  f.observer.wifiScan = async () => {
    f.connect('private-fixture', false);
    return { status:'ok', networks:[network(dorm)] };
  };
  await f.roaming.update();
  assert.deepEqual(f.targets(), []);
});

test('an ambiguous second WLAN, missing state or observer error never leaks private details', async t => {
  for (const problem of ['ambiguous', 'error', 'invalid-state']) {
    const f = fixture(t);
    f.observer.wifiState = async () => {
      if (problem === 'error') throw new Error('private-fixture');
      if (problem === 'invalid-state') return { status:'ok', interfaces:[] };
      return { status:'ok', interfaces:[
        { index, connected:true, ssid:free, busy:false },
        { index:9, connected:true, ssid:'private-fixture', busy:false },
      ] };
    };
    await f.roaming.update();
    assert.equal(f.reports.at(-1).phase, 'blocked');
    assert.equal(f.scans.length, 0);
    assert.deepEqual(f.targets(), []);
    assert.ok(!JSON.stringify(f.reports).includes('private-fixture'));
  }
});

test('an expired result during the last WLAN check must be scanned again before joining', async t => {
  const f = fixture(t);
  const entered = waiting();
  const state = waiting();
  const inspect = f.observer.wifiState.bind(f.observer);
  f.observer.wifiState = async () => {
    if (f.observer.attempts === 1) { entered.release(); await state.promise; }
    return inspect();
  };
  const first = f.roaming.update();
  await entered.promise;
  await f.advance(30_001);
  state.release();
  await first;
  assert.deepEqual(f.targets(), []);
  f.observer.visible = [network(room)];
  await f.advance(5000);
  assert.deepEqual(f.targets(), [room]);
  assert.deepEqual(f.scans, [0, 35_001]);
});

test('repeated updates coalesce and ordinary scanning slows down at night', async t => {
  for (const quiet of [false,true]) {
    const f = fixture(t, { quiet });
    f.observer.visible = [];
    await Promise.all(Array.from({ length:50 }, () => f.roaming.update(true)));
    for (let i = 0; i < 10; i++) await f.roaming.update();
    const period = quiet ? 300_000 : 30_000;
    for (let i = 0; i < 5; i++) {
      await f.advance(period / 6);
      await f.roaming.update(true);
    }
    await f.advance(period / 6 - 1);
    assert.deepEqual(f.scans, [0]);
    await f.advance(1);
    assert.deepEqual(f.scans, [0,period]);
  }
});

test('an explicit permission recovery resumes a blocked observer immediately', async t => {
  const f = fixture(t);
  f.observer.wifiIssue = 'denied';
  f.observer.state = 'denied';
  await f.roaming.update();
  f.observer.wifiIssue = null;
  f.observer.state = 'ok';
  await f.roaming.update();
  assert.deepEqual(f.targets(), [dorm]);
});

test('a pending association cannot trigger a fallback after pause', async t => {
  const f = fixture(t);
  const entered = waiting();
  const result = waiting();
  f.observer.wifiJoin = (target, expectedSsid) => {
    f.joins.push({ target, expectedSsid });
    entered.release();
    return result.promise;
  };
  const first = f.roaming.update();
  await entered.promise;
  f.policy.enabled = false;
  f.policy.generation++;
  f.roaming.update();
  result.release(false);
  await first;
  await f.advance(300_000);
  assert.deepEqual(f.targets(), [dorm]);
  assert.equal(f.reports.at(-1).phase, 'idle');
});

test('permissions and a disabled radio stop repeated attempts until the policy is explicitly re-enabled', async t => {
  for (const source of ['state', 'scan']) {
    const f = fixture(t);
    f.observer[source] = source === 'state' ? 'disabled' : 'denied';
    await f.roaming.update();
    assert.equal(f.reports.at(-1).phase, 'blocked');
    await f.advance(120_000);
    assert.equal(f.observer.attempts, 1);
    assert.deepEqual(f.targets(), []);
    f.observer[source] = 'ok';
    f.policy.generation++;
    await f.roaming.update(true);
    assert.deepEqual(f.targets(), [dorm]);
  }
});

test('pause, suspend or a generation change during a pending scan prevent stale joins', async t => {
  for (const mode of ['pause','dispose','different-preference']) {
    const f = fixture(t);
    const entered = waiting();
    const scan = waiting();
    f.observer.wifiScan = () => { entered.release(); return scan.promise; };
    const running = f.roaming.update();
    await entered.promise;
    if (mode === 'dispose') f.roaming.dispose();
    else {
      f.policy.generation++;
      if (mode === 'pause') f.policy.enabled = false;
      else f.policy.candidates = [free];
      f.roaming.update();
    }
    scan.release({ status:'ok', networks:[network(dorm)] });
    await running;
    assert.deepEqual(f.targets(), []);
    if (mode !== 'different-preference') assert.equal(f.timers.size, 0);
  }
});
