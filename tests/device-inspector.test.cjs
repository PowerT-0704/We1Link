'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { defaultProfile } = require('../electron/profiles.cjs');
const { SELF_SERVICE_URL } = require('../electron/device-view.cjs');
const { allowRead, sameRoute } = require('../electron/device-inspector.cjs');
const { bindRoster } = require('../electron/device-binding.cjs');
const { uploadText } = require('../electron/device-request.cjs');

const devices = new URL(SELF_SERVICE_URL);
const entry = new URL('module/userself/web/portal_business_detail.jsf?callBack=portal_business_detail&index=3', devices).href;
const list = new URL('mock/web/portal_onlinedevice_list.jsf', devices).href;
const api = new URL('/eportal/InterFace.do?method=getOnlineUserInfo', defaultProfile.homepage).href;
const raw = text => [{ type:'rawData', bytes:Buffer.from(text) }];

test('device preview loads just one official entry and one refresh, never any management POST', () => {
  const state = { reads:0, limit:1 };
  const allow = (url, resourceType, method = 'GET') => allowRead({ url, resourceType, method }, state);
  assert.equal(allow(entry,'mainFrame'),false);
  state.open = true;
  assert.equal(allow(list,'subFrame'),false);
  assert.equal(allow(entry,'mainFrame'),true);
  assert.equal(allow(entry,'mainFrame'),false);
  assert.equal(allow(list + '?action=single','subFrame'),false);
  assert.equal(allow(list,'subFrame'),true);
  assert.equal(allow(list,'subFrame'),false);
  state.limit = 2;
  assert.equal(allow(list,'subFrame'),true);
  assert.equal(allow(list,'subFrame'),false);
  for (const kind of ['xhr','mainFrame','subFrame','script','image']) {
    assert.equal(allow(list,kind,'POST'),false);
    assert.equal(allow(list + '?action=single',kind,'POST'),false);
    assert.equal(allow('https://campus.invalid/mock.js',kind),false);
    assert.equal(allow(new URL('mock.js?method=write',devices).href,kind),false);
  }
  assert.equal(allow(new URL('login.jsf',devices).href,'mainFrame'),false);
  assert.equal(state.login,true);
  assert.equal(allow(api,'xhr'),false);
});

test('status read restricts operation, URL and field names even on the portal origin', () => {
  const req = { resourceType:'xhr', url:api, method:'POST', uploadData:raw('userIndex=fixture') };
  assert.equal(allowRead(req,{}),true);
  for (const override of [
    { url:api + '&method=other' }, { url:api + '&action=x' }, { url:api.replace('getOnlineUserInfo','login') },
    { uploadData:raw('userIndex=x&%6dethod=other') }, { uploadData:raw('userIndex=x&userIndex=x') },
    { uploadData:raw('password=mock') }, { uploadData:[...raw('ok'), ...raw('ok')] },
    { resourceType:'subFrame' }, { method:'PUT' },
  ]) assert.equal(allowRead({ ...req, ...override },{}),false);
});

test('both native browser routes require the very same unambiguous physical source', async () => {
  const ip = '192.0.2.17';
  const adapter = { index:3, type:'wired', networkId:'example', addresses:[ip] };
  const scope = { adapter, localAddress:ip };
  const observer = { route:async () => adapter };
  assert.ok(await sameRoute(observer,scope,()=>true));
  for (const patch of [{ index:4 },{ networkId:'other' },{ type:'wireless' },
    { addresses:[ip,'192.0.2.18'] },{ addresses:[] }]) {
    observer.route = async name => name === devices.hostname ? { ...adapter, ...patch } : adapter;
    assert.equal(await sameRoute(observer,scope,()=>true),false);
  }
  let current = true;
  observer.route = async () => { current = false; return adapter; };
  assert.equal(await sameRoute(observer,scope,()=>current),false);
});

test('Chromium rawData accepts exactly one plain byte buffer, without file or opaque references', () => {
  assert.equal(uploadText(raw('fixture')),'fixture');
  assert.equal(uploadText([{ bytes:Buffer.from('fixture') }]),'fixture');
  for (const value of [null, [], raw('longer'), [...raw('a'),...raw('b')], [{ type:'file', bytes:Buffer.alloc(0) }],
    [{ type:'rawData', bytes:Buffer.alloc(0), file:'private' }], [{ bytes:Buffer.from([0xc0,0xaf]) }],
    [{ type:'rawData', bytes:new Uint8Array(2) }]]) assert.equal(uploadText(value,3),null);
});

const owner = '900000000001';
const account = owner + '@ct';
const contract = { endpoint:'https://campus.invalid/mock.jsf', method:'POST', query:{ action:'mock.single' },
  body:{}, target:{ format:'compound', name:'record', in:'body', owner } };
const roster = () => [1,2,3].map(i => ({ id:String(i).repeat(16), ip:'192.0.2.' + i, mac:'02000000000' + i,
  startedAt:'12-17 19:23:1' + i, value:'192.0.2.' + i }));
const bind = rows => bindRoster({ owner, rows },contract);

test('row lookup, visible IP, MAC, start time and two complete lists are indispensable', () => {
  const original = bind(roster()), fresh = bind(roster().reverse());
  const target = original.sessions[1];
  assert.ok(fresh.same(original));
  assert.ok(fresh.belongsTo(account));
  for (const invalid of [owner, '900000000002@ct', owner + '@invalid', '', null]) assert.equal(fresh.belongsTo(invalid),false);
  const review = { original, account, valid:()=>true };
  for (const patch of [{ ip:'192.0.2.3' }, { mac:'020000000003' }, { id:original.sessions[2].id },
    { startedAt:'12-17 19:23:08' }]) assert.equal(fresh.arm({ ...target,...patch },review),null);
  for (const patch of [{ original:fresh },{ original:null },{ account:owner },{ valid:()=>false }]) {
    assert.equal(fresh.arm(target,{ ...review,...patch }),null);
  }
  const wrong = roster();
  wrong[1].value = '192.0.2.47';
  assert.equal(bind(wrong),null);
  const reordered = roster();
  [reordered[0].value,reordered[1].value] = [reordered[1].value,reordered[0].value];
  assert.equal(bind(reordered),null);
  const changed = roster();
  changed[0].startedAt = '12-17 19:23:07';
  assert.equal(bind(changed).arm(target,review),null);
});

test('a valid mock click is still rejected on a different frame, an old handle, a peer or a replay', async () => {
  const original = bind(roster()), fresh = bind(roster());
  const target = original.sessions[1];
  const frame = {};
  const event = { method:'POST', frame, resourceType:'xhr', url:contract.endpoint + '?action=mock.single',
    uploadData:raw('record=' + owner + ':' + target.ip) };
  for (const patch of [{ frame:{} },{ resourceType:'subFrame' },{ redirected:true },
    { url:event.url + '&extra=1' }, { uploadData:raw('record=' + owner + ':' + target.id) },
    { uploadData:raw('record=' + owner + ':192.0.2.3') }, { uploadData:raw('record=' + account + ':' + target.ip) }]) {
    const gate = fresh.arm(target,{ original,account,valid:()=>true });
    assert.equal(gate.intercept({ ...event,...patch },frame).allowed,false);
    assert.equal((await gate.result).dispatch,'blocked');
    assert.equal(gate.intercept(event,frame).reason,'closed');
  }
});
