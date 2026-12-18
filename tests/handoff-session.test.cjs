'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { HandoffSession } = require('../electron/handoff-session.cjs');

const account = '20261234@ct';
const wired = { id:'wire-one', mac:'02:00:00:00:00:01', ip:'192.0.2.1', startedAt:'12-17 19:23:12' };
const wifi = { id:'wifi-one', mac:'02:00:00:00:00:02', ip:'192.0.2.2', startedAt:'12-17 20:07:33' };
const other = { id:'other-pc', mac:'02:00:00:00:00:03', ip:'192.0.2.3', startedAt:'12-17 19:23:07' };
const phone = { id:'phone', mac:'02:00:00:00:00:04', ip:'192.0.2.4', startedAt:'12-09 10:06:19' };

function makeScope(row) {
  const wireless = row === wifi;
  const index = wireless ? 4 : 3;
  return {
    profileId:'school', localAddress:row.ip, signal:new AbortController().signal, pinned:true,
    adapter:{ index, networkId:'10000000-0000-4000-8000-00000000000' + index,
      type:wireless ? 'wireless' : 'wired', addresses:[row.ip], label:wireless ? 'WIFI-STU' : 'LAN',
      ssid:wireless ? 'WIFI-STU' : '', savedProfile:wireless },
  };
}

function fixture(origin = wired) {
  const source = makeScope(origin);
  const target = makeScope(origin === wired ? wifi : wired);
  const rows = [other, origin, phone].map(row => ({ ...row }));
  const phases = [], reads = [], writes = [];
  const provider = {
    verified:{ wired:true, wireless:true },
    mac(scope) { return scope.adapter.type === 'wired' ? wired.mac : wifi.mac; },
    async list(scope) {
      reads.push(scope);
      return { account, complete:true, sessions:rows };
    },
    async releaseOne(scope, id, options) {
      writes.push(id);
      if (scope !== target || id !== origin.id || !options.valid()) return false;
      rows.splice(rows.findIndex(row => row.id === id), 1);
      return true;
    },
  };
  const manager = new HandoffSession(provider);
  const prepare = (extra = {}) => manager.prepare({ account, scope:source, valid:() => true, ...extra });
  const release = (extra = {}) => manager.release({
    account, scope:target, valid:() => true, verifyTarget:async () => false,
    phase:name => phases.push(name), ...extra,
  });
  return { manager, provider, source, target, prepare, release, rows, phases, reads, writes };
}

for (const origin of [wired, wifi]) {
  test('single-session release survives row reordering and protects peers from ' + origin.id, async () => {
    const f = fixture(origin);
    const verified = { wired:origin === wifi, wireless:origin === wired };
    f.provider.verified = verified;
    f.rows[1].mac = origin.mac.replace(/:/g, '').toUpperCase();
    assert.equal(await f.prepare(), true);
    assert.equal(f.manager.identified(), true);
    assert.deepEqual(f.manager.ready(), verified);
    f.rows.reverse();
    const result = await f.release({ verifyTarget:async () => { f.rows.reverse(); return false; } });
    assert.deepEqual(result, { status:'released', matches:1, attempts:1, dispatch:'admitted' });
    assert.deepEqual(f.reads, [f.source, f.target, f.target, f.target]);
    assert.deepEqual(f.writes, [origin.id]);
    assert.deepEqual(f.rows, [other, phone]);
    assert.deepEqual(f.phases, ['verifying', 'releasing', 'confirming']);
    assert.equal(f.manager.identified(), false);
    assert.equal((await f.release()).attempts, 0);
    assert.deepEqual(f.writes, [origin.id]);
  });
}

test('a portal button is still pinned before a write and cannot rearm a spent session', async () => {
  const f = fixture();
  f.provider.uiRowHandles = true;
  assert.equal(await f.prepare(), true);
  f.rows[0].id = 'new-button';
  assert.equal((await f.release()).status, 'manual');
  assert.deepEqual(f.writes, []);
  f.rows[0].id = other.id;
  assert.equal((await f.release()).status, 'released');
  f.rows.push({ ...wired, id:'renumbered' });
  assert.equal(await f.prepare(), false);
  assert.deepEqual(f.writes, [wired.id]);
});

test('UI handles never excuse ambiguous peers, a missing dispatch receipt or stale confirmation', async () => {
  for (const change of ['ip','mac','unknown','blocked','account','reappeared','replaced','clear','same']) {
    const f = fixture();
    f.provider.uiRowHandles = true;
    assert.equal(await f.prepare(), true);
    const list = f.provider.list;
    const write = f.provider.releaseOne;
    f.provider.releaseOne = async (...args) => {
      await write(...args);
      f.rows[0].id = 'redrawn';
      if (change === 'ip') f.rows[1].ip = f.rows[0].ip;
      if (change === 'mac') f.rows[1].mac = f.rows[0].mac;
      return { dispatch:['unknown','blocked'].includes(change) ? change : 'admitted' };
    };
    f.provider.list = async scope => {
      const roster = await list(scope);
      if (f.reads.length === 5) {
        if (change === 'account') roster.account = '20000000@ct';
        if (change === 'reappeared') f.rows.push(wired);
        if (change === 'replaced') f.rows[1].startedAt = '12-17 20:10:21';
        if (change === 'clear') f.manager.clear();
        if (change === 'same') f.rows.reverse();
      }
      return roster;
    };
    assert.equal((await f.release()).status, change === 'same' ? 'released' :
      change === 'clear' ? 'cancelled' : 'uncertain', change);
    assert.deepEqual(f.writes, [wired.id]);
  }
});

test('one stale portal snapshot allows a bounded fresh read without a second write', async () => {
  for (const disappears of [true, false]) {
    const f = fixture();
    f.provider.uiRowHandles = true;
    assert.equal(await f.prepare(), true);
    const list = f.provider.list;
    f.provider.list = async scope => {
      const roster = await list(scope);
      if (f.reads.length === 4 || (!disappears && f.reads.length > 4)) {
        roster.sessions = [other, wired, phone];
      } else if (f.reads.length > 4) f.rows[0].id = 'redrawn';
      return roster;
    };
    assert.equal((await f.release()).status, disappears ? 'released' : 'uncertain');
    assert.equal(f.reads.length, disappears ? 6 : 5);
    assert.deepEqual(f.writes, [wired.id]);
  }
});

test('a read-only provider can identify the local record but never enable a release', async () => {
  const f = fixture();
  delete f.provider.releaseOne;
  delete f.provider.verified;
  assert.equal(await f.prepare(), true);
  assert.equal(f.manager.identified(), true);
  assert.deepEqual(f.manager.ready(), { wired:false, wireless:false });
  assert.equal((await f.release()).status, 'manual');
  assert.deepEqual(f.reads, [f.source]);
  assert.equal(JSON.stringify(f.manager), '{}');
  f.manager.clear();
  assert.equal(f.manager.identified(), false);
  assert.deepEqual(new HandoffSession().ready(), { wired:false, wireless:false });
});

test('an unverified direction, switched account or unrelated target cannot write', async () => {
  for (const change of [
    f => { f.provider.verified.wireless = false; },
    f => { f.target.adapter.ssid = 'CDUTYB-WEB'; },
    f => { f.target.adapter.label = 'B5-1014'; },
    f => { f.target.adapter.index = f.source.adapter.index; },
    f => { f.target.adapter.addresses = ['192.0.2.44']; },
    f => { f.target.profileId = 'another-school'; },
    f => { f.target.pinned = false; },
    f => { f.provider.mac = () => wired.mac; },
    f => { f.target.freeOnly = true; },
  ]) {
    const f = fixture();
    assert.equal(await f.prepare(), true);
    change(f);
    assert.equal((await f.release()).status, 'manual');
    assert.deepEqual(f.writes, []);
  }
  const f = fixture();
  assert.equal(await f.prepare(), true);
  for (const username of ['20261234', '20261234@cm', '20269999@ct', '']) {
    assert.equal((await f.release({ account:username })).status, 'manual');
  }
  assert.deepEqual(f.writes, []);
});

test('the source and fresh lists must both contain unambiguous, complete identity evidence', async () => {
  for (const mutate of [
    f => { delete f.rows[1].id; },
    f => { delete f.rows[1].startedAt; },
    f => { f.rows[1].startedAt = '--'; },
    f => { f.rows[1].startedAt = '19:23:12'; },
    f => { f.rows[1].id = 'http://example.invalid/login?key=SECRET'; },
    f => { f.rows[1].mac = '000000000000'; },
    f => { f.rows[1].mac = 'ff:ff:ff:ff:ff:ff'; },
    f => { f.rows[1].ip = other.ip; },
    f => { f.rows[0].id = wired.id; },
    f => { f.rows[0].mac = wired.mac; },
    f => { f.rows[0].ip = wired.ip; },
    f => { f.rows.push({ ...wired, id:'another-wire' }); },
    f => { f.rows[2].id = ''; },
    f => { f.provider.list = async () => ({ sessions:f.rows, account:'20261234@cm', complete:true }); },
    f => { f.provider.list = async () => ({ sessions:f.rows, account }); },
    f => { f.provider.list = async () => ({ sessions:f.rows, account, complete:false }); },
    f => { f.provider.list = async () => null; },
  ]) {
    const f = fixture();
    assert.equal(await f.prepare(), true);
    mutate(f);
    assert.equal((await f.release()).status, 'manual');
    assert.equal(await f.prepare(), false);
    assert.equal(f.manager.identified(), false);
    assert.deepEqual(f.writes, []);
  }
});

test('a replacement session or changed protected device between checks prevents dispatch', async () => {
  for (const mutate of [
    rows => { rows[1].startedAt = '12-17 20:01:02'; },
    rows => { rows[1].id = 'new-wire'; },
    rows => { rows[0].ip = '192.0.2.99'; },
    rows => { rows.splice(0, 1); },
    rows => { rows.push(wifi); },
  ]) {
    const f = fixture();
    assert.equal(await f.prepare(), true);
    assert.equal((await f.release({ verifyTarget:async () => { mutate(f.rows); return false; } })).status, 'manual');
    assert.deepEqual(f.writes, []);
  }
});

test('a read retry binds the same target and repeats both checks with the new probe', async () => {
  for (const change of ['signal','account','index','network','ip','mac','peer','original','cancel']) {
    const f = fixture();
    assert.ok(await f.prepare());
    let closes = 0;
    f.provider.close = () => { closes++; };
    const list = f.provider.list;
    f.provider.list = async () => ({ status:'retry', reason:'route' });
    assert.deepEqual(await f.release(),{ status:'retry', reason:'route', matches:0, attempts:0, dispatch:'none' });
    assert.equal(closes,0);
    assert.ok(f.manager.ready().wireless);
    f.provider.list = list;
    f.target.signal = new AbortController().signal;
    if (change === 'index') f.target.adapter.index++;
    if (change === 'network') f.target.adapter.networkId = '10000000-0000-4000-8000-000000000009';
    if (change === 'ip') {
      f.target.localAddress = '192.0.2.9';
      f.target.adapter.addresses = [f.target.localAddress];
    }
    if (change === 'mac') f.provider.mac = () => '020000000009';
    if (change === 'peer') f.rows[0].startedAt = '12-17 20:00:03';
    if (change === 'original') f.rows[1].id = 'replacement';
    if (change === 'cancel') f.manager.clear();
    const result = await f.release(change === 'account' ? { account:'20261234@cm' } : {});
    assert.equal(closes,1);
    assert.equal(f.manager.identified(),false);
    if (change === 'signal') {
      assert.equal(result.status,'released');
      assert.deepEqual(f.reads,[f.source,f.target,f.target,f.target]);
      assert.deepEqual(f.writes,[wired.id]);
      assert.deepEqual(f.rows,[other,phone]);
    } else {
      assert.equal(result.status,'manual');
      assert.equal(result.reason,change === 'peer' ? 'peers' : change === 'cancel' ? 'expired' : 'identity');
      assert.deepEqual(f.writes,[]);
    }
  }
});

test('only explicit read failures can retain the view, without exposing provider details', async () => {
  for (const reply of [null, { status:'retry', reason:'private detail' }, { status:'manual', reason:'private detail' },
    { status:'retry', reason:'route', sessions:[other] }, { status:'retry', reason:'read-timeout', dispatch:'unknown' },
    { status:'manual', reason:'expired' }, Error('private detail')]) {
    const f = fixture();
    assert.ok(await f.prepare());
    let closes = 0;
    f.provider.close = () => { closes++; };
    f.provider.list = async () => {
      if (reply instanceof Error) throw reply;
      return reply;
    };
    const result = await f.release();
    assert.deepEqual(result,{ status:'manual', reason:reply?.reason === 'expired' ? 'expired' : 'incomplete',
      matches:0, attempts:0, dispatch:'none' });
    assert.equal(closes,1);
    assert.equal(f.manager.identified(),false);
    assert.deepEqual(f.writes,[]);
  }
});

test('renewal can defer a missing route only for the unchanged live original', async () => {
  for (const change of ['none','count','account','mac','ip','index','late-mac','late-clear','failed','ready']) {
    const f = fixture();
    assert.ok(await f.prepare());
    const renewal = { count:3 };
    if (change === 'account') renewal.account = '20261234@cm';
    if (change === 'count') renewal.count = 4;
    if (change === 'mac') f.provider.mac = () => other.mac;
    if (change === 'index') f.source.adapter.index++;
    if (change === 'ip') {
      f.source.localAddress = '192.0.2.9';
      f.source.adapter.addresses = [f.source.localAddress];
    }
    let checks = 0;
    f.provider.deferRefresh = async () => {
      checks++;
      if (change === 'late-mac') f.provider.mac = () => other.mac;
      if (change === 'late-clear') f.manager.clear();
      if (change === 'failed') throw Error('unknown');
      return change !== 'ready';
    };
    if (change !== 'ready') f.provider.list = async () => null;
    assert.equal(await f.prepare(renewal),change === 'ready');
    assert.equal(checks,['count','account','mac','index','ip'].includes(change) ? 0 : 1);
    assert.equal(f.manager.identified(),change === 'none' || change === 'ready');
    assert.deepEqual(f.writes,[]);
  }
});

test('preparation reports one allowlisted failure and never installs an incomplete provider', async () => {
  for (const reason of ['loading','read-timeout','route','route-mismatch','identity','expired','peers','cancelled',
    'incomplete','private provider detail','throw','contradiction','repeat']) {
    const f = fixture();
    const events = [];
    f.provider.enroll = async (_, { onFailure }) => {
      if (reason === 'throw') throw Error('private provider detail');
      if (reason === 'contradiction') {
        onFailure('loading');
        return { account, complete:true, sessions:f.rows };
      }
      if (reason === 'repeat') {
        onFailure('loading');
        onFailure('route');
      } else onFailure(reason);
      return null;
    };
    assert.equal(await f.prepare({ onFailure:value => events.push(value) }), false);
    assert.deepEqual(events, [['private provider detail','throw','contradiction','repeat'].includes(reason) ? 'incomplete' : reason]);
    assert.equal(f.manager.identified(), false);
    assert.equal((await f.release()).attempts, 0);
    assert.deepEqual(f.writes, []);
  }
});

test('only a fresh valid source can report a temporary preparation failure', async () => {
  const f = fixture();
  const events = [];
  const options = { onFailure:reason => events.push(reason) };
  assert.equal(await f.prepare(options), true);
  assert.deepEqual(events, []);
  f.provider.deferRefresh = async () => true;
  assert.equal(await f.prepare({ ...options, count:3 }), false);
  assert.deepEqual(events, ['route']);
  assert.equal(f.manager.identified(), true);
  f.provider.enroll = async (_, { onFailure }) => {
    onFailure('loading');
    f.manager.clear();
    return null;
  };
  assert.equal(await f.prepare(options), false);
  assert.deepEqual(events, ['route','cancelled']);
  assert.equal(f.manager.identified(), false);
  assert.deepEqual(f.writes, []);
});

test('target status timeout before dispatch requires a new full roster check and preserves peer protection', async () => {
  for (const changed of [false,true]) {
    const f = fixture();
    assert.ok(await f.prepare());
    const timeout = async () => { throw Object.assign(new Error(), { code:'TIMEOUT' }); };
    assert.deepEqual(await f.release({ verifyTarget:timeout }),
      { status:'retry', matches:1, attempts:0, dispatch:'none', reason:'read-timeout' });
    assert.equal(f.writes.length,0);
    if (changed) f.rows[0].startedAt = '12-17 19:24:00';
    const next = await f.release();
    assert.equal(next.status,changed ? 'manual' : 'released');
    assert.deepEqual(f.writes,changed ? [] : [wired.id]);
    assert.equal(f.reads.length,changed ? 3 : 5);
  }
});

test('a read timeout after any dispatch decision never becomes a retry', async () => {
  for (const dispatch of ['admitted','blocked','unknown']) {
    const f = fixture();
    assert.ok(await f.prepare());
    f.provider.releaseOne = async (_, id) => {
      f.writes.push(id);
      f.provider.list = async () => ({ status:'retry', reason:'read-timeout' });
      return { dispatch };
    };
    assert.deepEqual(await f.release(),{ status:'uncertain', dispatch, attempts:1, matches:1 });
    assert.equal((await f.release()).attempts,0);
    assert.deepEqual(f.writes,[wired.id]);
  }
});

test('a conflicting entry for an offline target cannot authorize releasing the source', async () => {
  for (const conflict of [wifi, { ...phone, ip:wifi.ip }, { ...phone, mac:wifi.mac }]) {
    const f = fixture();
    f.rows[2] = conflict;
    assert.equal(await f.prepare(), true);
    assert.equal((await f.release()).status, 'manual');
    assert.deepEqual(f.writes, []);
  }
});

test('a changing MAC or a stale in-flight preparation cannot retain proof', async () => {
  const f = fixture();
  const stale = f.prepare();
  f.provider.list = async () => null;
  assert.equal(await f.prepare(), false);
  assert.equal(await stale, false);
  assert.equal(f.manager.identified(), false);
  const g = fixture();
  const preparing = g.prepare();
  g.provider.mac = () => other.mac;
  assert.equal(await preparing, false);
  assert.equal(g.manager.identified(), false);
  const h = fixture();
  assert.equal(await h.prepare(), true);
  const result = await h.release({ verifyTarget:async () => { h.provider.mac = () => other.mac; return false; } });
  assert.equal(result.status, 'cancelled');
  assert.deepEqual(h.writes, []);
});

test('final route approval must follow the second roster and still belong to this handoff', async () => {
  for (const verdict of [false, undefined, 'true', 'error', 'changed', true]) {
    const f = fixture();
    assert.equal(await f.prepare(), true);
    let atRead;
    const result = await f.release({ verifyRoute:async () => {
      atRead = f.reads.length;
      if (verdict === 'error') throw Error('route unavailable');
      if (verdict === 'changed') {
        f.manager.clear();
        return true;
      }
      return verdict;
    } });
    assert.equal(atRead, 3);
    assert.equal(result.status, verdict === true ? 'released' : verdict === 'changed' ? 'cancelled' : 'manual');
    assert.deepEqual(f.writes, verdict === true ? [wired.id] : []);
    assert.equal(f.phases.includes('releasing'), verdict === true);
  }
});

test('natural release at either check needs no write, as does an already-online or unknown target', async () => {
  for (const early of [true, false]) {
    const f = fixture();
    assert.equal(await f.prepare(), true);
    if (early) f.rows.splice(1, 1);
    const result = await f.release({ verifyTarget:async () => { f.rows.splice(1, 1); return false; } });
    assert.equal(result.status, 'gone');
    assert.deepEqual(f.writes, []);
    assert.equal(f.manager.identified(), false);
  }
  for (const online of [true, null, undefined, 0]) {
    const f = fixture();
    assert.equal(await f.prepare(), true);
    assert.equal((await f.release({ verifyTarget:async () => online })).status, online === true ? 'online' : 'manual');
    assert.deepEqual(f.writes, []);
  }
});

test('timeout, lost acknowledgement or peer change cannot permit another release', async () => {
  for (const outcome of ['timeout', 'gone', 'peer-changed', 'stale-reply', 'reread-failed']) {
    const f = fixture();
    assert.equal(await f.prepare(), true);
    let stillAllowed;
    f.provider.releaseOne = async (_, id, { valid }) => {
      stillAllowed = valid;
      f.writes.push(id);
      if (outcome === 'gone' || outcome === 'peer-changed') f.rows.splice(1, 1);
      if (outcome === 'peer-changed') f.rows[0].id = 'replacement-computer';
      if (outcome === 'reread-failed') f.provider.list = async () => { throw Error('network unavailable'); };
      if (outcome === 'timeout' || outcome === 'gone') throw Error('private provider detail');
      return true;
    };
    const result = await f.release();
    assert.equal(stillAllowed(), false);
    assert.equal(result.status, outcome === 'gone' ? 'gone' : 'uncertain');
    assert.equal(result.attempts, 1);
    assert.equal((await f.release()).attempts, 0);
    f.manager.clear();
    f.rows.splice(0, f.rows.length, other, wired, phone);
    assert.equal(await f.prepare(), false);
    assert.equal((await f.release()).attempts, 0);
    assert.deepEqual(f.writes, [wired.id]);
    assert.doesNotMatch(JSON.stringify(result), /private|wire-one|192\.0\.2|20261234/);
  }
});

test('a dispatch decision alone cannot prove release or authorize a second click', async () => {
  for (const [reply, dispatch, status] of [
    [{ dispatch:'blocked' }, 'blocked', 'blocked'],
    [{ dispatch:'admitted' }, 'admitted', 'uncertain'],
    [{ dispatch:'unknown' }, 'unknown', 'uncertain'],
    [{ dispatch:'invalid private payload' }, 'unknown', 'uncertain'],
    [false, 'unknown', 'uncertain'],
    [true, 'admitted', 'uncertain'],
  ]) {
    const f = fixture();
    assert.equal(await f.prepare(), true);
    let valid;
    f.provider.releaseOne = async (_, id, options) => {
      valid = options.valid;
      assert.ok(valid());
      f.writes.push(id);
      return reply;
    };
    const outcome = await f.release();
    assert.deepEqual(outcome, { status, dispatch, matches:1, attempts:1 });
    assert.equal(valid(), false);
    assert.equal((await f.release()).dispatch, 'none');
    assert.equal(await f.prepare(), false);
    assert.deepEqual(f.writes, [wired.id]);
    assert.deepEqual(f.rows, [other, wired, phone]);
  }
});

test('a fresh roster determines whether an admitted operation freed the slot', async () => {
  for (const dispatch of ['blocked','admitted','unknown']) {
    const f = fixture();
    assert.equal(await f.prepare(), true);
    f.provider.releaseOne = async () => {
      f.rows.splice(1, 1);
      return { dispatch };
    };
    const outcome = await f.release();
    assert.equal(outcome.status, dispatch === 'admitted' ? 'released' : 'gone');
    assert.equal(outcome.dispatch, dispatch);
    assert.equal(f.reads.length, 4);
    assert.deepEqual(f.rows, [other, phone]);
  }
});

test('a local refusal does not hide a changed protected session in the final roster', async () => {
  const f = fixture();
  assert.equal(await f.prepare(), true);
  f.provider.releaseOne = async () => {
    f.rows[0] = { ...f.rows[0], id:'replacement-computer' };
    return { dispatch:'blocked' };
  };
  assert.deepEqual(await f.release(), { status:'uncertain', dispatch:'blocked', matches:1, attempts:1 });
  assert.equal((await f.release()).attempts, 0);
});

test('clearing before a late list, losing authorization or changing interface cancels the release', async () => {
  const pending = fixture();
  const prepared = pending.prepare();
  pending.manager.clear();
  assert.equal(await prepared, false);
  assert.equal(pending.manager.identified(), false);
  for (const reason of ['clear', 'pause', 'address', 'provider']) {
    const f = fixture();
    assert.equal(await f.prepare(), true);
    let permitted = true;
    const result = await f.release({ valid:() => permitted, phase:phase => {
      if (phase !== 'releasing') return;
      if (reason === 'clear') f.manager.clear();
      if (reason === 'pause') permitted = false;
      if (reason === 'address') f.target.localAddress = '192.0.2.55';
      if (reason === 'provider') f.provider.verified.wireless = false;
    } });
    assert.equal(result.status, 'cancelled');
    assert.equal(result.dispatch, 'none');
    assert.deepEqual(f.writes, []);
  }
});

test('overlapping requests and a late accepted write cannot re-arm the old handoff', async () => {
  const f = fixture();
  assert.equal(await f.prepare(), true);
  let allow, entered;
  const started = new Promise(resolve => { entered = resolve; });
  const pending = new Promise(resolve => { allow = resolve; });
  f.provider.releaseOne = async (_, id) => {
    f.writes.push(id);
    entered();
    await pending;
    return true;
  };
  const first = f.release();
  await started;
  assert.equal((await f.release()).status, 'cancelled');
  assert.equal(await f.prepare(), false);
  f.manager.clear();
  allow();
  assert.equal((await first).status, 'cancelled');
  assert.deepEqual(f.writes, [wired.id]);
  assert.equal(await f.prepare(), false);
});
