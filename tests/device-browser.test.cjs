'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const vm = require('node:vm');
const { bindRoster } = require('../electron/device-binding.cjs');
const { createDeviceManager } = require('../electron/device-management.cjs');
const device = require('../electron/device-view.cjs');
const { defaultProfile } = require('../electron/profiles.cjs');

// No sockets or Electron instance. Drive the actual inspector and browser
// adapter with a synthetic school window and independent, in-memory partitions.
function load(file, dependencies, extra = {}) {
  const path = require.resolve('../electron/' + file);
  const requireHere = createRequire(path);
  const module = { exports:{} };
  vm.runInNewContext(fs.readFileSync(path, 'utf8'), {
    module, URL, URLSearchParams, setTimeout, clearTimeout, ...extra,
    require:key => dependencies[key] ?? requireHere(key),
  }, { filename:path });
  return module.exports;
}

const owner = '900000000003';
const records = [1,2,3].map(n => ({ id:String(n).repeat(16), ip:'192.0.2.' + n, value:'192.0.2.' + n,
  mac:'02000000000' + n, startedAt:'12-17 19:23:0' + n }));
const school = path => new URL(path, device.SELF_SERVICE_URL).href;
const entry = school('module/userself/web/portal_business_detail.jsf?callBack=portal_business_detail&index=3');
const list = school('mock/portal_onlinedevice_list.jsf');
const contract = { endpoint:school('mock/example.jsf'), method:'POST', body:{}, query:{ action:'mock.single' },
  target:{ format:'compound', name:'record', owner, in:'body' } };
const fixture = () => {
  const controller = new AbortController();
  const adapter = { index:3, type:'wired', networkId:'mock', addresses:[records[0].ip] };
  const parent = Object.assign(new EventEmitter(), { isDestroyed:() => false });
  const h = { windows:[], isolated:[], failures:[], questions:[], watches:new Set(), current:true,
    answer:() => 1, route:adapter, own:records[0], rows:records, focus:records[1], permitted:true,
    unchanged:true, admitted:[], macs:[records[0].mac,records[2].mac] };
  const options = h.options = {
    account:owner + '@ct', count:3, parent, current:() => h.current, onFailure:r => h.failures.push(r),
    scope:{ signal:controller.signal, adapter, pinned:true, localAddress:records[0].ip },
    observer:{ ready:true, route:async () => h.route, localMacs:async () => h.macs },
    canManage:r => h.permitted && r.ip !== records[2].ip,
    verifyOfficial:async rows => { h.checked = rows; return h.unchanged; },
    onAdmitted:r => h.admitted.push(r),
  };
  h.abort = () => controller.abort();
  class BrowserWindow extends EventEmitter {
    constructor({ show, webPreferences }) {
      super();
      this.visible = show;
      this.preferences = webPreferences;
      const partition = webPreferences.session;
      const send = (url, resourceType, id) => {
        let allowed;
        partition.before({ url, resourceType, id, method:'GET' }, response => { allowed = !response.cancel; });
        assert.equal(allowed, true);
        partition.complete({ id, statusCode:200, error:'net::OK' });
      };
      let reads = 0;
      this.frame = {
        url:list, reload() { send(list,'subFrame',++reads); return true; },
        async executeJavaScript(code) {
          if (code.includes('activeElement')) return "example('" + h.focus.id + "')";
          if (code.includes('performance.timeOrigin')) return reads;
          if (code.includes('input[type=password]')) return h.password === 'list';
          assert.match(code,/readyState/);
          return true;
        },
      };
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame:{ frames:[this.frame], executeJavaScript:async () => h.password === 'main' },
        navigationHistory:{ clear:() => { this.cleared = true; } },
        getURL:() => this.url, setWindowOpenHandler:fn => { this.popup = fn; },
        executeJavaScriptInIsolatedWorld:async () => {
          if (h.popup) assert.equal(this.popup({ url:entry }).action,'deny');
          else await this.loadURL(entry);
          return true;
        },
      });
      this.loadURL = async url => {
        if (url === entry) {
          this.url = url;
          send(entry,'mainFrame',12);
          send(list,'subFrame',++reads);
        } else {
          assert.equal(url,defaultProfile.homepage);
          this.url = new URL('/eportal/success.jsp',url).href;
          send(new URL('/eportal/InterFace.do?method=getOnlineUserInfo',url).href,'xhr',11);
        }
      };
      h.windows.push(this);
    }
    setParentWindow(value) { this.parent = value; }
    setMenu(value) { this.menu = value; }
    setTitle(value) { this.title = value; }
    show() { this.visible = true; }
    isVisible() { return this.visible; }
    isFocused() { return this.visible; }
    isDestroyed() { return Boolean(this.destroyed); }
    destroy() { this.destroyed = true; this.emit('closed'); }
  }
  const electron = {
    BrowserWindow,
    dialog:{ showMessageBox:async (_window, message) => { h.questions.push(message); return { response:h.answer() }; } },
    session:{ fromPartition(name, { cache }) {
      const p = {
        name, cache, webRequest:{ onBeforeRequest:fn => { p.before = fn; },
          onCompleted:fn => { p.complete = fn; }, onErrorOccurred:fn => { p.error = fn; } },
        setPermissionCheckHandler() {}, setPermissionRequestHandler() {}, on() {}, setProxy() {},
        closeAllConnections() { p.closed = true; }, clearStorageData() { p.cleared = true; },
      };
      h.isolated.push(p);
      return p;
    } },
  };
  const mocks = {
    electron,
    'node:timers/promises':{ setTimeout:async () => {} },
    './device-binding.cjs':{ inspectFrame:async () => bindRoster({ owner, rows:h.inspect?.() ?? h.rows },contract) },
    './device-view.cjs':{ ...device, matchesLocalDevice:(scope,row) => device.matchesLocalDevice(scope,row,
      () => ({ wired:[{ address:h.own.ip, mac:h.own.mac }] })) },
  };
  mocks['./device-inspector.cjs'] = load('device-inspector.cjs', mocks);
  const browser = load('device-browser.cjs', mocks, {
    setInterval:fn => { fn.unref = () => {}; h.watches.add(fn); return fn; },
    clearInterval:fn => h.watches.delete(fn),
  });
  h.read = overrides => browser.readManagedDevices({ ...options, ...overrides });
  h.show = () => browser.openOfficialDevices(options);
  h.click = () => h.windows.at(-1).webContents.emit('before-mouse-event', {}, { type:'mouseUp', button:'left' });
  h.send = (row = records[1], patch = {}) => new Promise(resolve => {
    h.isolated.at(-1).before({ method:'POST', resourceType:'xhr', id:71, frame:h.windows.at(-1).frame,
      url:contract.endpoint + '?action=mock.single', uploadData:[{ bytes:Buffer.from('record=' + owner + ':' + row.ip) }],
      ...patch }, response => resolve(!response.cancel));
  });
  return h;
};

test('management bindings stay private and the official page opens independently through the school homepage', async () => {
  const h = fixture();
  const read = await h.read();
  assert.ok(read.valid());
  assert.equal(read.listFrame(),h.windows[0].frame);
  assert.notEqual(read.original,read.latest);
  assert.ok(read.original.same(read.latest));
  assert.equal(h.windows[0].visible,false);
  assert.equal(h.windows[0].preferences.disableDialogs,true);
  assert.equal(await h.send(),false);
  h.popup = true;
  const page = await h.show();
  const w = h.windows.at(-1);
  assert.ok(page.valid() && w.visible && w.cleared);
  assert.equal(w.parent,h.options.parent);
  assert.equal(w.preferences.sandbox,true);
  assert.equal(w.preferences.nodeIntegration,false);
  assert.equal(w.preferences.contextIsolation,true);
  assert.equal(w.preferences.disableDialogs,false);
  assert.equal(w.menu,null);
  assert.equal(w.popup({ url:entry }).action,'deny');
  for (const check of h.watches) await check();
  assert.equal(page.valid(),true);
  assert.ok(h.windows[1].destroyed);
  assert.equal(h.isolated.length,2);
  assert.notEqual(h.isolated[0].name,h.isolated[1].name);
  assert.ok(h.isolated.every(p => !p.cache && !p.name.startsWith('persist:')));
  assert.deepEqual(Object.keys(page).sort(),['closed','dispose','valid']);
  w.destroy();
  await page.closed;
  assert.ok(read.valid() && !page.valid());
  await read.dispose();
  assert.ok(h.isolated.every(p => p.cleared && p.closed));
  assert.equal(h.watches.size,0);
});

for (const change of ['lag','during-reload','peer-change']) {
  test('management reopens a fresh isolated form only for a known transition / '+change,async t=>{
    const h=fixture(), { scope, observer, account }=h.options;
    observer.rows=[scope.adapter];
    const entry={ id:1, signal:scope.signal, username:account };
    const sent=[], waits=[];
    const service={
      currentPortalOverview:()=>entry, currentAccount:()=>entry, portalChanged:()=>false,
      network:{ current:scope, observer, usable:()=>true },
      getPortalOverview:async()=>({status:'ready', account, localAddress:scope.localAddress,
        deviceCount:sent.length&&!waits.length?3:h.rows.length}),
    };
    const manager=createDeviceManager(service,{
      read:h.read, visible:()=>true, foreground:()=>true, parent:()=>null, writable:true, progress:()=>{},
      interfaces:()=>({ wired:[{address:h.own.ip,mac:h.own.mac}] }), wait:async ms=>waits.push(ms),
      dispatch:async (_view,target,gate)=>{
        gate.admitted();
        sent.push(target.ip);
        const before=h.rows;
        h.rows=h.rows.filter(r=>r.ip!==target.ip);
        if(change==='during-reload') h.inspect=()=>{ h.inspect=null;return before; };
        if(change==='peer-change') h.rows=[h.own,{ ...h.rows[1],startedAt:'12-18 11:11:11' }];
      },
    });
    t.after(()=>manager.cancel());
    const initial=await manager.list(1);
    const result=await manager.remove(await manager.prepare(initial.token,[initial.devices[1].key]));
    const conflict=change==='peer-change';
    assert.equal(result[0].status,conflict?'pending':'removed');
    assert.deepEqual(sent,[records[1].ip]);
    assert.deepEqual(waits,conflict?[]:[1200]);
    assert.equal(h.isolated.length,conflict?4:5);
    assert.ok(h.isolated.every(p=>p.closed&&p.cleared));
  });
}

for (const reason of ['account','route','count','wrong mac','unavailable','free']) {
  test('failed verification never exposes a window / ' + reason, async () => {
    const h = fixture();
    if (reason === 'account') h.options.account = '900000000004@cm';
    if (reason === 'route') h.route = { ...h.route, index:8 };
    if (reason === 'count') h.options.count++;
    if (reason === 'wrong mac') h.own = { ...h.own, mac:records[1].mac };
    if (reason === 'unavailable') h.options.observer.ready = false;
    if (reason === 'free') h.options.account = owner;
    assert.equal(await h.show(),null);
    assert.ok(h.windows.every(w => w.destroyed && !w.visible));
    assert.equal(h.failures.length,1);
  });
}

for (const reason of ['logout','route','abort','expired','login','parent','frame','main','list']) {
  test('official window closes on invalidation / ' + reason, async () => {
    const h = fixture(), page = await h.show();
    if (reason === 'logout') h.current = false;
    if (reason === 'route') h.route = null;
    if (reason === 'abort') h.abort();
    if (reason === 'expired') h.isolated[0].complete({ statusCode:403 });
    if (reason === 'login') assert.equal(await h.send(undefined,{ url:school('login.jsf'), method:'GET', resourceType:'subFrame' }),false);
    if (reason === 'parent') h.options.parent.emit('closed');
    if (reason === 'frame') h.windows[0].frame.detached = true;
    h.password = reason;
    for (const check of h.watches) await check();
    assert.equal(page.valid(),false);
    await page.closed;
    assert.ok(h.isolated[0].cleared);
    assert.equal(h.watches.size,0);
  });
}

test('page scripts, other origins and frames, local and protected sessions cannot prompt for a write', async () => {
  const h = fixture(), page = await h.show();
  assert.equal(await h.send(),false);
  for (const patch of [{ url:'https://example.invalid/other' },{ frame:{} },{ redirected:true },{ method:'PUT' }]) {
    h.click();
    assert.equal(await h.send(undefined,patch),false);
  }
  for (const row of [records[0],records[2]]) {
    h.focus = row;
    h.click();
    assert.equal(await h.send(row),false);
  }
  h.click();
  assert.equal(await h.send(records[1]),false);
  assert.equal(h.questions.length,0);
  await page.dispose();
});

for (const change of ['cancel','account','route','protected','stale','different contract','server changed','new local','none']) {
  test('the school page requires a gesture, a fresh verified binding and one confirmation / ' + change, async () => {
    const h = fixture(), page = await h.show();
    h.answer = () => {
      if (change === 'account') h.current = false;
      if (change === 'route') h.route = null;
      if (change === 'protected') h.permitted = false;
      if (change === 'stale') h.rows = records.map(r => ({ ...r, startedAt:'12-17 19:23:55' }));
      if (change === 'server changed') h.unchanged = false;
      if (change === 'new local') h.macs.push(records[1].mac);
      return change === 'cancel' ? 0 : 1;
    };
    h.click();
    const accepted = await h.send(undefined,change === 'different contract' ? { url:school('mock/unbind.jsf') } : {});
    assert.equal(accepted,change === 'none');
    assert.equal(h.questions.length,1);
    assert.equal(h.questions[0].defaultId,0);
    assert.equal(h.admitted.length,accepted ? 1 : 0);
    if (change === 'cancel') assert.ok(page.valid() && !h.checked);
    if (change === 'server changed' || accepted) assert.deepEqual(h.checked.map(row => row.ip),records.map(row => row.ip));
    assert.equal(await h.send(),false);
    if (accepted) {
      h.click();
      assert.equal(await h.send(),false);
      h.isolated[0].complete({ id:71, statusCode:200 });
      await page.closed;
    } else await page.dispose();
  });
}
