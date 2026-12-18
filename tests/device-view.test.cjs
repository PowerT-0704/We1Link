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

const { inspectDeviceEntry, SELF_SERVICE_URL } = require('../electron/device-view.cjs');
const scope = { pinned:true, localAddress:'192.0.2.9', adapter:{ addresses:['192.0.2.9'] } };
const entry = SELF_SERVICE_URL + 'module/userself/web/portal_business_detail.jsf?callBack=portal_business_detail&index=3';
const device = { entry, mac:'020000000009', ip:scope.localAddress };
const interfaces = () => ({ test:[{ address:device.ip, mac:'02:00:00:00:00:09' }] });

test('a school device entry is a bound read, never a release or a link in the result', async () => {
  let calls = 0;
  const network = {
    usable:()=>true, sourceRoute:async()=>({localAddress:scope.localAddress}),
    async request(url, options) {
      calls++;
      assert.equal(url.href,entry);
      assert.equal(options.method,'GET');
      assert.equal(options.captureDiagnostics,false);
      assert.equal(options.localAddress,scope.localAddress);
      options.onResponse({status:200});
      return '<iframe></iframe>';
    },
  };
  const result = await inspectDeviceEntry(network,scope,device,()=>true,interfaces);
  assert.deepEqual(result,{adapterMatched:true,entryReached:true,loginRequired:false,listedAddress:false});
  assert.equal(calls,1);
});

test('foreign links, ambiguous identities, route loss and a changed account cannot open the entry', async () => {
  let requests = 0;
  const network = { usable:()=>true, sourceRoute:async()=>({localAddress:scope.localAddress}),
    request:()=>{ requests++; throw Error('must not send'); } };
  for (const record of [{...device,entry:entry.replace('10.26.30.254','192.0.2.88')},
    {...device,entry:entry + '&index=99'}, {...device,entry:entry + '&action=disconnect'},
    {...device,mac:'020000000008'}, {...device,ip:'192.0.2.4'}]) {
    await inspectDeviceEntry(network,scope,record,()=>true,interfaces);
  }
  await inspectDeviceEntry(network,scope,device,()=>false,interfaces);
  await inspectDeviceEntry(network,scope,device,()=>true,()=>({a:interfaces().test,b:interfaces().test}));
  network.sourceRoute=async()=>({localAddress:'192.0.2.11'});
  await inspectDeviceEntry(network,scope,device,()=>true,interfaces);
  assert.equal(requests,0);
});
