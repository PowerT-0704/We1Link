'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, wired, wifi, usb } = require('./handoff-fixture.cjs');

const start = Date.parse('2026-12-17T23:03:07+08:00');

for (const firstWifi of [false, true]) {
  for (const bounce of [false, true]) {
    test('one in-flight login survives loss of ' + (bounce ? 'the new route' : 'DHCP') +
        ' with a bounded retry, first Wi-Fi=' + firstWifi, async t => {
      const f = fixture(t, { start, firstWifi });
      await f.service.initialize();
      const reply = Promise.withResolvers();
      f.portal.pendingLogin = reply.promise;
      const request = f.attach(wifi);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(f.posts.length, 1);
      if (bounce) await f.attach(wired);
      else await f.attach();
      reply.resolve();
      await request;
      await new Promise(resolve => setImmediate(resolve));
      f.portal.pendingLogin = null;
      f.portal.reject = null;
      for (let i = 0; i < 7; i++) {
        await f.attach(wifi);
        await f.attach();
      }
      await f.attach(wifi);
      await f.advance(2999);
      assert.equal(f.posts.length, 1);
      await f.advance(1);
      assert.deepEqual(f.posts.map(p => p.at), [0, 3000]);
      assert.equal(f.service.snapshot().connection.monitoring, true);
    });
  }
}
async function limited(t) {
  const f = fixture(t, { start });
  await f.service.initialize();
  await f.attach(wifi);
  await f.advance(16000);
  assert.ok(f.service.snapshot().deviceLimit);
  return f;
}

test('no campus link hides the limited handoff, pauses submissions and expires its authority after five minutes', async t => {
  const f = await limited(t);
  const { service } = f;
  const before = [f.posts.length, f.reads.length];
  assert.notEqual(service.snapshot().recovery, 'quiet');
  await f.attach();
  assert.equal(service.snapshot().deviceLimit, undefined);
  assert.equal(service.snapshot().recovery, 'quiet');
  assert.equal(service.wifiPolicy().quiet, true);
  assert.equal(service.limitTimer, null);
  await assert.rejects(service.handoffAction('assist'));
  await f.advance(299999);
  assert.ok(service.handoff.wait);
  await f.advance(1);
  assert.equal(service.handoff.wait, null);
  assert.equal(service.handoff.source, null);
  await f.advance(300000);
  assert.deepEqual([f.posts.length, f.reads.length], before);
  assert.equal(service.snapshot().recovery, 'quiet');
});

for (const target of [wired, wifi]) {
  test('USB-only overnight after exhausted Wi-Fi retries restores ' + target.type + ' authentication once', async t => {
    const f = await limited(t);
    await f.advance(120000);
    assert.equal(f.service.snapshot().deviceLimit.phase, 'exhausted');
    const before = f.posts.length;
    f.portal.online.clear();
    await f.attach();
    await f.advance(8 * 3600000);
    assert.equal(f.posts.length, before);
    f.portal.reject = null;
    await f.attach(target);
    assert.equal(f.posts.length, before + 1);
    assert.equal(f.posts.at(-1).ip, target.addresses[0]);
    const s = f.service.snapshot();
    assert.equal(s.deviceLimit, undefined);
    assert.equal(s.connection.status, 'connected');
    assert.equal(s.connection.monitoring, true);
    assert.equal(s.network.activeMedium, target.type);
    assert.notEqual(s.recovery, 'quiet');
  });
}

test('short loss and duplicate address events do not refresh the shared budget', async t => {
  const f = await limited(t);
  const before = f.posts.length;
  await f.attach();
  await f.advance(299999);
  await f.attach(wifi);
  await f.attach(wifi);
  assert.equal(f.posts.length, before + 1);
  assert.equal(f.service.snapshot().deviceLimit.attempts, before);
  await f.advance(120000);
  assert.equal(f.posts.length, 6);
  assert.equal(f.service.snapshot().deviceLimit.phase, 'exhausted');
});

test('sleep and an unknown adapter state do not count as observed downtime', async t => {
  const f = await limited(t);
  await f.advance(120000);
  const before = f.posts.length;
  await f.attach();
  await f.advance(60000);
  f.service.suspendNetwork();
  await f.advance(3600000);
  f.observer.ready = false;
  f.observer.wireConnected = null;
  await f.service.resumeNetwork();
  await f.advance(600000);
  f.observer.ready = true;
  await f.attach(wifi);
  assert.equal(f.posts.length, before);
  assert.equal(f.service.snapshot().deviceLimit.phase, 'exhausted');
});

test('an explicit guard pause during the outage survives overnight recovery', async t => {
  const f = await limited(t);
  await f.attach();
  await f.service.setGuardPaused(true);
  const before = f.posts.length;
  await f.advance(8 * 3600000);
  f.portal.reject = null;
  await f.attach(wifi);
  assert.equal(f.posts.length, before);
  assert.equal(f.service.snapshot().recovery, 'paused');
  assert.equal(f.service.snapshot().deviceLimit, undefined);
});

for (const reason of ['silent portal', 'USB route']) {
  test(reason + ' with a stale Wi-Fi address needs repeated evidence and recovers without a new link event', async t => {
    const f = fixture(t, { start });
    await f.service.initialize();
    await f.attach(wifi);
    const route = f.observer.route;
    if (reason === 'silent portal') f.portal.unknown = true;
    else f.observer.route = async () => usb;
    await f.advance(3000);
    assert.notEqual(f.service.snapshot().recovery, 'quiet');
    assert.equal(f.service.snapshot().deviceLimit.attempts, 0);
    await f.advance(5000);
    assert.equal(f.service.snapshot().recovery, 'quiet');
    assert.equal(f.service.snapshot().deviceLimit, undefined);
    await f.advance(299999);
    assert.ok(f.service.handoff.wait);
    await f.advance(1);
    assert.equal(f.service.handoff.wait, null);
    assert.equal(f.posts.length, 1);
    f.observer.route = route;
    f.portal.unknown = false;
    f.portal.reject = null;
    await f.advance(300000);
    assert.equal(f.posts.length, 2);
    assert.ok(f.posts.every(p => p.ip === wifi.addresses[0]));
    assert.equal(f.service.snapshot().connection.monitoring, true);
  });
}

test('an armed guard reconciles a missed Windows event locally, without polling the portal on USB', async t => {
  const f = fixture(t, { start });
  let refreshes = 0;
  let changed;
  f.observer.refresh = () => {
    if (++refreshes === 2) changed = f.attach(wired);
  };
  await f.service.initialize();
  const reads = f.reads.length;
  await f.attach();
  f.portal.online.clear();
  f.portal.reject = null;
  await f.advance(599999);
  assert.equal(refreshes, 1);
  assert.equal(f.reads.length, reads);
  assert.equal(f.posts.length, 0);
  await f.advance(1);
  await changed;
  assert.equal(refreshes, 2);
  assert.equal(f.posts.length, 1);
  assert.equal(f.service.snapshot().connection.monitoring, true);
  assert.equal(f.service.startupRefreshTimer, null);
});

test('authentication dispatch and power transition logs omit network data', async t => {
  const f = fixture(t, { start, adapter:true });
  await f.service.initialize();
  await f.attach(wifi);
  await f.attach();
  f.portal.reject = null;
  await f.advance(300000);
  await f.attach(wifi);
  const messages = f.service.logs.map(item => item.message);
  assert.equal(messages.filter(message => message.includes('发出校园网认证请求')).length, f.posts.length);
  assert.equal(messages.filter(message => message.includes('进入夜间节能')).length, 1);
  assert.equal(messages.filter(message => message.includes('退出夜间节能')).length, 1);
  assert.doesNotMatch(messages.join(' '), /mock-only|20261234|192\.0\.2|mac=|userIndex=|interface\.do/i);
});

for (const mode of ['auto', 'wireless']) {
  for (const stale of [true, false]) {
    test('exhausted wired return recovers after loss of the original wireless guard, mode=' + mode + ', stale DHCP=' + stale, async t => {
      const f = fixture(t, { source:wifi, start, mode });
      await f.service.initialize();
      await f.attach(wired, wifi);
      await f.advance(120000);
      assert.equal(f.posts.length, 6);
      f.portal.online.clear();
      f.portal.unknown = true;
      if (stale) await f.attach(wired);
      else await f.attach();
      await f.advance(700000);
      assert.equal(f.service.snapshot().recovery, 'quiet');
      assert.equal(f.service.handoff.wait, null);
      assert.equal(f.posts.length, 6);
      f.portal.unknown = false;
      f.portal.reject = null;
      if (stale) await f.advance(300000);
      else await f.attach(wired);
      assert.equal(f.posts.length, 7);
      assert.equal(f.posts.at(-1).ip, wired.addresses[0]);
      assert.equal(f.service.snapshot().connection.monitoring, true);
      assert.equal(f.service.snapshot().network.mode, 'auto');
    });
  }
}
