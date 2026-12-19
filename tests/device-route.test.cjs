'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { checkRoutes, sameRoute } = require('../electron/device-inspector.cjs');
const { bindViewer } = require('../electron/device-channel.cjs');
const { defaultProfile } = require('../electron/profiles.cjs');

const row = { index:4, networkId:'campus', type:'wired', addresses:['192.0.2.4'] };
const scope = { adapter:row, localAddress:row.addresses[0], pinned:true };
const ready = { row, reason:'ready' };
const virtual = { row:null, reason:'virtual' };
const start = { stage:'start', viewer:true, initial:true, retry:true };
const yes = () => true;
const physical = (extra = {}) => ({ row:{...row,...extra}, reason:'ready' });

test('a virtual default is not a route; only a viewer with both pinned destinations may select binding', async () => {
  const hosts = new Set(), pins = [];
  const observer = {
    route:async () => null,
    routeDetail:async (host,index) => {
      if (index === undefined) { hosts.add(host); return virtual; }
      pins.push([host,index]);
      return ready;
    },
  };
  assert.equal(await sameRoute(observer,scope,yes),false);
  assert.equal(await checkRoutes(observer,scope,yes,start),'bind');
  assert.equal(hosts.size,2);
  assert.deepEqual(pins,Array.from(hosts, host => [host,4]));
  assert.equal(await checkRoutes(observer,scope,yes,{ viewer:true, bound:true }),'ready');
  assert.equal(await checkRoutes(observer,scope,yes,{ viewer:true }),'mismatch');
  assert.equal(await checkRoutes(observer,{ ...scope, pinned:false },yes,start),'mismatch');
});

for (const [label,bad] of Object.entries({
  'wrong physical adapter':physical({ index:6 }),
  'unrelated IPv4':physical({ addresses:['192.0.2.19'] }),
  'changed network':physical({ networkId:'other' }),
  'ambiguous source':physical({ addresses:['192.0.2.4','192.0.2.5'] }),
  'stale snapshot':{ row:null, reason:'stale' },
  'known mismatch':{ row:null, reason:'mismatch' },
})) test('a virtual portal route cannot conceal ' + label, async () => {
  for (const index of [2,4]) {
    let calls = 0;
    const observer = { routeDetail:async (_,pin) => ++calls === index ? bad : pin ? ready : virtual };
    assert.equal(await checkRoutes(observer,scope,yes,start),'mismatch');
    assert.equal(calls,index);
  }
});

test('WIFI-STU requires a current saved profile even after the controller confirms the name', async () => {
  const wifi = { ...row,type:'wireless',ssid:'WIFI-STU',savedProfile:true };
  const observer = {routeDetail:async (_,pin) => pin ? physical({...wifi, savedProfile:false}) : virtual};
  assert.equal(await checkRoutes(observer,{...scope,adapter:wifi},yes,start),'mismatch');
  observer.routeDetail = async (_,pin) => pin ? physical(wifi) : virtual;
  assert.equal(await checkRoutes(observer,{...scope,adapter:wifi},yes,start),'bind');
});

test('a transient route timeout is read once more, never used as virtual evidence', async () => {
  const events = [];
  let calls = 0;
  const observer = { routeDetail:async () => ++calls === 2 ? {row:null,reason:'timeout'} : ready };
  assert.equal(await checkRoutes(observer,scope,yes,{...start,report:e=>events.push(e)}),'ready');
  assert.equal(calls,3);
  assert.equal(events[0].entry,'devices');
  assert.equal(events[0].reason,'timeout');
  assert.deepEqual(Object.keys(events[0]).sort(),['entry','ms','pinned','reason','stage']);
  const unavailable = {routeDetail:async () => {calls++;return {row:null,reason:'busy'};}};
  assert.equal(await checkRoutes(unavailable,scope,yes,start),'missing');
  assert.equal(calls,5);
  assert.equal(await checkRoutes(unavailable,scope,yes,{viewer:true,bound:true}),'missing');
  assert.equal(calls,6);
});

test('a cancelled session cannot finish even one native check', async () => {
  let active = true;
  const observer = {routeDetail:async () => {active=false;return virtual;}};
  assert.equal(await checkRoutes(observer,scope,()=>active,start),'mismatch');
});

// No connection to a campus host. Only rejected requests reach the loopback listener.
test('viewer uses a temporary loopback port, rejects missing or stale permissions and frees the listener', async t => {
  let headers, rules, active = true;
  const isolated = {
    webRequest:{onBeforeSendHeaders:fn=>{headers=fn;},onBeforeRequest(){}},
    setProxy:async options=>{rules=options;},resolveProxy:async ()=>'PROXY '+rules.proxyRules,
  };
  const close = await bindViewer(isolated,'127.0.0.1',()=>active);
  t.after(close);
  const [host,port] = rules.proxyRules.split(':');
  assert.equal(host,'127.0.0.1');
  const url = defaultProfile.homepage;
  const permit = (url,method='GET') => {
    let result;
    headers({method,url,id:5,requestHeaders:{}},r=>{result=r;});
    return result;
  };
  const attempt = async (path,proof) => {
    const req = http.get({ host,port,path,agent:false,headers:{...proof,Host:new URL(path).host} });
    const [res] = await once(req,'response');
    res.resume();
    return res.statusCode;
  };
  assert.equal(await attempt(url,{}),403);
  for (const invalid of ['http://example.invalid/',url.replace('http:','https:'),url.replace('://','://user@')])
    assert.equal(permit(invalid).cancel,true);
  assert.equal(permit(url,'CONNECT').cancel,true);
  assert.equal(permit(url,'POST').cancel,undefined);
  assert.equal(permit(url,'POST').cancel,true);
  const proof=permit(url).requestHeaders;
  assert.equal(await attempt(url+'other',proof),403);
  assert.equal(await attempt(url,proof),403);
  active = false;
  assert.equal(permit(url).cancel,true);
  close();
  assert.equal(headers,null);
  await assert.rejects(attempt(url,{}),{code:'ECONNREFUSED'});
});
