'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const { setImmediate: tick } = require('node:timers/promises');

test('preview identifies once, never enables a writer, and discards an obsolete read or mismatched account', async t => {
  const ip = '192.0.2.3', mac = '020000000003', account = '900000000001@ct';
  t.mock.method(os, 'networkInterfaces', () => ({ mock:[{ family:'IPv4', internal:false, address:ip, mac }] }));
  const { YibinService } = require('../electron/yibin.cjs');
  const { HandoffSession } = require('../electron/handoff-session.cjs');
  const { SELF_SERVICE_URL } = require('../electron/device-view.cjs');
  const entry = SELF_SERVICE_URL + 'module/userself/web/portal_business_detail.jsf?callBack=portal_business_detail&index=3';
  const record = { id:'a'.repeat(16), ip, mac, startedAt:'12-17 19:23:12' };
  const device = { account, ip, mac, count:1, entry };
  const adapter = { type:'wired', index:3, networkId:'10000000-0000-4000-8000-000000000003',
    label:'LAN', addresses:[ip] };
  const scope = { profileId:'school', localAddress:ip, pinned:true, record:{}, adapter, signal:new AbortController().signal };
  let entryState = { signal:scope.signal }, reads = 0, updates = 0;
  const events = [];
  let elapsed = 0;
  const service = {
    now:()=>elapsed, savingPower:()=>false,
    devicePreflight:true, monitoring:()=>true, networkPreferences:{ smartHandoff:true, mode:'auto' },
    connection:{ status:'connected' }, network:{ usable:()=>true, policy:()=>({}) }, currentAccount:()=>({ username:account }),
    currentPortalOverview:()=>entryState, getPortalOverview:async()=>{}, portalChanged:()=>false,
    handoff:{ source:'wired' }, handoffSession:new HandoffSession(), log(){}, publish(){ updates++; },
    handoffEvent:(...args)=>events.push(args),
    deviceReader:async ({ current })=>{ reads++; await tick(); return current() ? [record] : null; },
  };
  const prepare = () => YibinService.prototype.prepareHandoff.call(service,scope);
  const inspect = d => YibinService.prototype.inspectDevice.call(service,scope,d);
  prepare();
  inspect({ ...device, account:'900000000001@cm' });
  assert.equal(reads,0);
  inspect(device);
  inspect(device);
  await tick();
  await tick();
  assert.equal(reads,1);
  assert.equal(updates,1);
  assert.ok(service.handoffSession.identified());
  assert.deepEqual(service.handoffSession.ready(), { wired:false, wireless:false });
  assert.deepEqual(events,[['portal-match','wired',{ adapterMatched:true }]]);
  elapsed = 30 * 60000 - 1;
  prepare();
  inspect(device);
  assert.equal(reads,1);
  elapsed++;
  prepare();
  inspect(device);
  await tick();
  await tick();
  assert.equal(reads,2);
  assert.equal(updates,2);
  assert.deepEqual(service.handoffSession.ready(), { wired:false, wireless:false });
  scope.signal = new AbortController().signal;
  entryState = { signal:scope.signal };
  prepare();
  assert.equal(service.handoffSession.identified(),false);
  inspect(device);
  entryState = { signal:scope.signal };
  await tick();
  await tick();
  assert.equal(reads,3);
  assert.equal(updates,2);
  assert.equal(service.handoffSession.identified(),false);
});
