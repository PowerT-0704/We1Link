'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const os = require('node:os');
// The production modules capture the OS function when loaded.
const interfaces = test.mock.method(os, 'networkInterfaces', () => ({}));
test.after(() => interfaces.mock.restore());
const { bindRoster } = require('../electron/device-binding.cjs');
const { SELF_SERVICE_URL } = require('../electron/device-view.cjs');
const { HandoffSession } = require('../electron/handoff-session.cjs');
const { createDeviceHandoff } = require('../electron/device-handoff.cjs');

// No Electron instance or transport. Exercise the packaged provider with a
// synthetic page, using the real roster binding and admission gate.
const owner = '900000000003';
const account = owner + '@ct';
const contract = { endpoint:'https://campus.invalid/test.jsf', method:'POST', body:{}, query:{ action:'mock.single' },
  target:{ format:'compound', name:'record', owner, in:'body' } };
const list = new URL('mock/web/portal_onlinedevice_list.jsf', SELF_SERVICE_URL).href;
const record = n => ({ id:String(n).repeat(16), ip:'192.0.2.' + n, mac:'02000000000' + n, startedAt:'12-17 19:23:0' + n });
function endpoint(type) {
  const wired = type === 'wired';
  const index = wired ? 1 : 2;
  const row = record(index);
  const adapter = { index, type, addresses:[row.ip], networkId:'10000000-0000-4000-8000-00000000000' + index,
    label:wired ? 'LAN' : 'WIFI-STU', ssid:wired ? '' : 'WIFI-STU', savedProfile:true };
  return { adapter, profileId:'campus', pinned:true, localAddress:row.ip, signal:new AbortController().signal };
}

async function exercise(t, direction, change) {
  const source = endpoint(direction);
  const target = endpoint(direction === 'wired' ? 'wireless' : 'wired');
  const own = record(source.adapter.index);
  const rows = [record(3), own, record(4)];
  const snapshot = () => bindRoster({ owner, rows:rows.map(r => ({ ...r, value:r.ip })) }, contract);
  const original = snapshot();
  let pending = change === 'management-late' ? 3 : 0;
  const management = new URL(list).hostname;
  const observer = { ready:true, wireConnected:target.adapter.type === 'wired', rows:[target.adapter],
    route:async host => {
      if (host === management && pending) { pending--; return null; }
      if (host === management && writes && change === 'route-after-write') return null;
      return change === 'route' ? source.adapter : target.adapter;
    } };
  if (observer.wireConnected && change !== 'lost-wifi') observer.rows.push(source.adapter);
  const nic = row => ({ family:'IPv4', internal:false, address:row.ip, mac:row.mac });
  interfaces.mock.mockImplementation(() => ({ wired:[nic(record(1))], wireless:[nic(record(2))] }));
  let handler, completed, failed, disposed = 0, refreshes = 0, clicks = 0, writes = 0, loading = false;
  const finish = (id, statusCode = 200) => completed({ id, statusCode, error:'net::OK' });
  const state = { reads:2, limit:2, open:true, entry:true };
  const send = request => {
    let allowed = false;
    handler(request, result => { allowed = !result.cancel; });
    return allowed;
  };
  const frame = {
    url:list,
    reload() {
      refreshes++;
      if (change === 'peer' && refreshes === 2) rows[0].startedAt = '12-17 20:00:03';
      if (change === 'late-route-and-peer' && refreshes === 1) {
        rows[0].startedAt = '12-17 20:00:03';
        pending = 1;
      }
      if (refreshes === 2 && ['slow-list','login-redirect','settled-list','expired-list'].includes(change)) loading = true;
      if (writes && change === 'slow-confirmation') loading = true;
      const id = 80 + refreshes;
      const allowed = send({ id, url:list, method:'GET', resourceType:'subFrame' });
      if (refreshes === 1 && ['pending-get','settled-get','pending-expired'].includes(change)) return allowed;
      if (refreshes === 1 && change === 'timeout-get') failed({ id, error:'net::ERR_TIMED_OUT' });
      else if (change === 'unknown-error') failed({ id, error:'net::ERR_FAILED' });
      else if (change === 'error-callback-200') failed({ id, statusCode:200, error:'net::OK' });
      else if ((change === 'server-error' && refreshes === 2) || (change === 'confirmation-error' && writes)) finish(id, 500);
      else finish(id, change === 'unauthorized' ? 401 : 200);
      return allowed;
    },
    async executeJavaScript(code) {
      if (code.includes('performance.timeOrigin')) {
        const password = change === 'password' && refreshes;
        const document = { readyState:loading ? 'loading' : 'complete',
          querySelectorAll:() => password ? [{ getClientRects:() => [{}] }] : [] };
        const stale = change === 'stale' || (refreshes === 1 && ['pending-get','timeout-get'].includes(change));
        const performance = { timeOrigin:stale ? 1 : 1 + refreshes };
        return vm.runInNewContext(code, { document, performance }, { timeout:1000 });
      }
      const buttons = rows.map(row => ({
        tagName:'INPUT', type:'button', value:'下线', isConnected:true,
        getClientRects:() => [{}], getAttribute:() => "disconnect('" + row.id + "')",
        click() {
          clicks++;
          assert.equal(row.ip, own.ip);
          const ip = change === 'misdirect' ? rows[0].ip : row.ip;
          const event = { frame, id:17, method:'POST', resourceType:'xhr', url:contract.endpoint + '?action=mock.single',
            uploadData:[{ bytes:Buffer.from('record=' + owner + ':' + ip) }] };
          if (send(event)) {
            writes++;
            rows.splice(rows.indexOf(row),1);
            rows.reverse();
            for (const r of rows) r.id = 'a' + r.id;
            finish(17);
          }
          assert.equal(send(event),false);
        },
      }));
      buttons.forEach((button,i) => {
        const r = rows[i];
        button.parentElement = { contains:b => b === button,
          textContent:[r.ip,r.mac,r.startedAt].join(' ') };
      });
      if (change === 'extra-row') buttons.push(buttons[0]);
      if (change === 'redraw') buttons[0].parentElement.textContent = 'unknown';
      const document = { querySelectorAll:s => s === 'input[type=password]' ? [] : buttons };
      return vm.runInNewContext(code, { document }, { timeout:1000 });
    },
  };
  const provider = createDeviceHandoff(observer, {
    open:async (options, retain) => {
      assert.equal(options.preflight,true);
      const ok = retain({ original, listFrame:() => state.limit === state.reads ? frame : null, state,
        isolated:{ webRequest:{ onBeforeRequest:cb => { handler = cb; },
          onCompleted:cb => { completed = cb; }, onErrorOccurred:cb => { failed = cb; } } }, dispose:async () => { disposed++; } });
      return ok ? original.sessions : null;
    },
    inspect:async () => snapshot(), delay:async ms => {
      if (ms !== 200) return;
      if (change === 'settled-list') loading = false;
      if (change === 'settled-get') finish(81);
      if (change === 'pending-expired') finish(81, 403);
      if (change === 'expired-list') send({ url:new URL('login.jsf',SELF_SERVICE_URL).href, method:'GET', resourceType:'subFrame' });
    },
  });
  const manager = new HandoffSession(provider);
  const valid = () => true;
  assert.ok(await manager.prepare({ account, scope:source, valid, count:3 }));
  assert.equal(manager.ready()[target.adapter.type],true);
  assert.equal(send({ url:list, method:'GET', resourceType:'subFrame' }), false);
  const job = { account, scope:target, valid, verifyTarget:async () => change === 'online', verifyRoute:async () => true };
  if (change==='renewal-virtual' || change==='renewal-mismatch') {
    const sourceLive={...observer};
    Object.assign(observer,{ wireConnected:source.adapter.type==='wired', rows:[source.adapter], route:async()=>null,
      routeDetail:async (_,index) => index===undefined ? {row:null,reason:'virtual'} :
        {row:change==='renewal-mismatch' ? target.adapter : source.adapter,reason:'ready'} });
    assert.equal(await provider.deferRefresh(source,valid),false);
    delete observer.routeDetail;
    Object.assign(observer,sourceLive);
  }
  if (change==='target-virtual') {
    observer.route=async()=>null;
    observer.routeDetail=async (_,index)=>index===undefined ? {row:null,reason:'virtual'} : {row:target.adapter,reason:'ready'};
    assert.deepEqual(await manager.release(job),{status:'retry',reason:'route',matches:0,attempts:0,dispatch:'none'});
    assert.equal(refreshes+clicks+writes,0);
    manager.clear();
    return;
  }
  if (change === 'renewal-route') {
    const switched = { ...observer };
    Object.assign(observer,{ wireConnected:source.adapter.type === 'wired', rows:[source.adapter],
      route:async host => host === management ? null : source.adapter });
    assert.equal(await manager.prepare({ account, scope:source, valid, count:3 }),false);
    assert.equal(disposed + clicks + refreshes + writes,0);
    assert.ok(manager.ready()[target.adapter.type]);
    Object.assign(observer,switched);
  } else if (change === 'management-late') {
    for (let check = 0; check < 3; check++) {
      assert.deepEqual(await manager.release(job),{ status:'retry', reason:'route', attempts:0, matches:0, dispatch:'none' });
      assert.equal(disposed + writes + clicks + refreshes,0);
      assert.ok(manager.ready()[target.adapter.type]);
      assert.equal(send({ url:list, method:'GET', resourceType:'subFrame' }),false);
    }
  } else if (['pending-get','timeout-get'].includes(change)) {
    const retry = { status:'retry', reason:'read-timeout', matches:0, attempts:0, dispatch:'none' };
    assert.deepEqual(await manager.release(job),retry);
    if (change === 'pending-get') {
      assert.deepEqual(await manager.release(job),retry);
      completed({ id:81, statusCode:200 });
    }
    assert.equal(refreshes,1);
    assert.equal(disposed + writes + clicks,0);
  } else if (change === 'slow-list' || change === 'login-redirect') {
    assert.deepEqual(await manager.release(job),{ status:'retry', reason:'read-timeout', attempts:0, matches:1, dispatch:'none' });
    assert.equal(disposed + writes + clicks,0);
    assert.equal(refreshes,2);
    assert.equal(send({ url:list, method:'POST', resourceType:'xhr' }),false);
    if (change === 'login-redirect') {
      const url = new URL('login.jsf',SELF_SERVICE_URL).href;
      assert.equal(send({ url, method:'GET', resourceType:'subFrame' }),false);
    }
    loading = false;
  }
  const outcome = await manager.release(job);
  assert.equal((await manager.release(job)).attempts,0);
  assert.equal(disposed,1);
  const released = !change || ['management-late','slow-list','renewal-route','renewal-virtual','renewal-mismatch','pending-get','timeout-get',
    'settled-list','settled-get'].includes(change);
  const uncertain = ['route-after-write','slow-confirmation','confirmation-error'].includes(change);
  assert.equal(writes,released || uncertain ? 1 : 0);
  assert.equal(clicks,writes || change === 'misdirect' ? 1 : 0);
  if (released) {
    assert.equal(outcome.status,'released');
    assert.equal(refreshes,change === 'slow-list' ? 6 : ['pending-get','timeout-get'].includes(change) ? 5 : 4);
    assert.deepEqual(rows.map(r => r.ip).sort(), [record(3).ip, record(4).ip]);
  } else if (uncertain) {
    assert.equal(outcome.status,'uncertain');
    assert.equal(outcome.dispatch,'admitted');
  } else {
    assert.notEqual(outcome.status,'released');
    assert.notEqual(outcome.status,'retry');
    if (['password','login-redirect','unauthorized','pending-expired','expired-list'].includes(change)) assert.equal(outcome.reason,'expired');
    if (['unknown-error','error-callback-200','server-error'].includes(change)) assert.equal(outcome.reason,'incomplete');
    if (change === 'server-error') assert.equal(refreshes,2);
    if (change === 'route') assert.equal(outcome.reason,'route');
    if (change === 'peer') assert.equal(outcome.reason,'peers');
  }
}

for (const source of ['wired','wireless']) {
  for (const change of [null,'route','peer','misdirect','online','extra-row','redraw','stale',
    'management-late','slow-list','login-redirect','password','route-after-write','slow-confirmation','late-route-and-peer',
    'renewal-route','pending-get','timeout-get','unknown-error','error-callback-200','unauthorized','server-error','confirmation-error',
    'settled-get','settled-list','pending-expired','expired-list','renewal-virtual','renewal-mismatch','target-virtual']) {
    test('packaged device provider from ' + source + ' / ' + (change || 'only original, 200 + net::OK'), t => exercise(t, source, change));
  }
}
test('lost local Wi-Fi cannot be released on wired return', t => exercise(t, 'wireless', 'lost-wifi'));
