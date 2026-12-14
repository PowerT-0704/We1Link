'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { openOnlineDevices } = require('../electron/device-view.cjs');

test('viewing devices opens the official browser entry without forwarding portal credentials', async () => {
  const scope = { signal: new AbortController().signal };
  const calls = [];
  const service = {
    currentPortalOverview: () => ({ id: 7 }),
    network: { current: scope, async sourceRoute(value) { assert.equal(value, scope); } },
  };
  await openOnlineDevices(service, 7, url => calls.push(url));
  assert.deepEqual(calls, ['http://10.26.30.254:8080/selfservice/']);
  await assert.rejects(openOnlineDevices(service, 8, () => assert.fail('opened stale session')), /会话已变化/);
  service.network.sourceRoute = async () => { service.network.current = null; };
  await assert.rejects(openOnlineDevices(service, 7, () => assert.fail('opened after network change')), /会话已变化/);
});
