'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { createDeviceManager, dispatchOne } = require('../electron/device-management.cjs');
const { bindRoster } = require('../electron/device-binding.cjs');
const { WindowsNetworkObserver } = require('../electron/windows-network.cjs');
const owner = '900000007777';
const account = owner + '@ct';
const contract = { endpoint:'https://campus.invalid/test.jsf', method:'POST', body:{}, query:{ action:'mock.single' },
  target:{ format:'compound', name:'record', owner, in:'body' } };
const row = i => ({ id:String(i).repeat(16), ip:'192.0.2.'+i, mac:'02000000000'+i, startedAt:'12-18 12:00:0'+i });
const bind = rows => bindRoster({ owner, rows:rows.map(r=>({ ...r,value:r.ip })) }, contract);

function fixture(t, wireless = false) {
  const controller = new AbortController();
  const adapter = { index:1,type:wireless?'wireless':'wired', label:wireless?'WIFI-STU':'LAN',
    ssid:wireless?'WIFI-STU':'', savedProfile:true, networkId:'fixture',addresses:[row(1).ip] };
  const scope = { adapter,pinned:true,localAddress:row(1).ip,signal:controller.signal };
  const entry = { id:9, username:account, signal:scope.signal };
  const f = { scope, entry, controller, now:0, active:account, macs:[row(1).mac,row(2).mac],
    shown:true, focus:true, sent:[], progress:[], rows:[1,2,3,4,5].map(row), reads:0, closed:0,
    sources:[{address:row(1).ip,mac:row(1).mac}] };
  const observer = { ready:true,rows:[adapter],localMacs:async()=>f.macs,route:async()=>adapter };
  const service = f.service = {
    currentPortalOverview:()=>f.entry,currentAccount:()=>({username:f.active}),portalChanged:()=>false,
    network:{observer,current:scope,usable:()=>true},handoff:{},
    getPortalOverview:async()=>({status:'ready',account,deviceCount:f.rows.length,localAddress:row(1).ip}),
  };
  const hooks = f.hooks = {
    parent:()=>null, foreground:()=>f.focus, visible:()=>f.shown, progress:value=>f.progress.push(value), writable:true,
    interfaces:()=>({ nic:f.sources }), wait:async ms=>f.onWait?.(ms), now:()=>f.now,
    read:async opts=>{
      f.reads++;
      if (f.failure) { opts.onFailure(f.failure);return null; }
      if (opts.count!==f.rows.length) {
        opts.onFailure(opts.canRecheck?.(f.rows,f.rows,opts.count)?'updating':'peers');
        return null;
      }
      const original=bind(f.rows),latest=bind(f.rows);
      return { original,latest,valid:opts.current,dispose:async()=>{f.closed++;f.onClose?.();} };
    },
    dispatch:async (view,target,g)=>{
      assert.ok(g.current());
      assert.ok(view.latest.sessions.includes(target));
      g.admitted();
      f.sent.push(target.ip);
      if (f.onWrite) return f.onWrite(target);
      f.rows=f.rows.filter(r=>r.ip!==target.ip).reverse().map((r,i)=>({...r,id:String(i+1).repeat(16)}));
    },
    official:async opts=>{
      f.official=opts;
      return {valid:opts.current,closed:Promise.resolve(),dispose:async()=>{ f.closed++; }};
    },
  };
  f.manager=createDeviceManager(service,hooks);
  f.list=()=>f.manager.list(9);
  f.prepare=async (list,...indexes)=>f.manager.prepare(list.token,indexes.map(i=>list.devices.find(d=>d.ip===row(i).ip).key));
  f.remove=async (...indexes)=>f.manager.remove(await f.prepare(await f.list(),...indexes));
  t.after(()=>f.manager.cancel());
  return f;
}

for (const wifi of [false,true]) test('first verified roster allows direct batch and protects all local interfaces '+wifi,async t=>{
  const f=fixture(t,wifi);
  const first=await f.list();
  assert.equal(first.canManage,true);
  assert.equal(first.canBatch,true);
  assert.deepEqual(first.devices.map(d=>d.local),[true,true,false,false,false]);
  assert.equal(first.devices[0].mac,'02:00:00:00:00:01');
  assert.deepEqual(first.devices.map(d=>d.localMedium),[wifi?'wireless':'wired',null,null,null,null]);
  assert.deepEqual(Object.keys(first.devices[0]).sort(),['ip','key','local','localMedium','locked','mac','startedAt']);
  assert.ok(first.devices.every(device=>device.locked===false));
  assert.ok(!JSON.stringify(first).includes(account));
  const result=await f.manager.remove(await f.prepare(first,3,5,4));
  assert.deepEqual(result.map(r=>r.status),['removed','removed','removed']);
  assert.deepEqual(f.sent,[3,5,4].map(i=>row(i).ip));
  assert.deepEqual(f.rows.map(r=>r.ip).sort(),[row(1).ip,row(2).ip]);
  assert.deepEqual(f.progress.map(r=>r.length),[1,2,3]);
  assert.equal(f.reads,f.closed);
  f.entry={...f.entry};
  await assert.rejects(f.prepare(first,4));
});

for (const wifi of [false,true]) test('native MAC identifies a disconnected interface without claiming it is active '+wifi,async t=>{
  const f=fixture(t,wifi);
  const active=wifi?'wireless':'wired', other=wifi?'wired':'wireless';
  f.service.network.observer.localInterfaces=async()=>[
    {mac:row(1).mac,type:active},{mac:row(2).mac,type:other},{mac:row(6).mac,type:other},
  ];
  const list=await f.list();
  assert.deepEqual(list.devices.map(d=>d.localMedium),[active,other,null,null,null]);
  assert.deepEqual(list.devices.map(d=>d.local),[true,true,false,false,false]);
  assert.ok(!JSON.stringify(list).includes(row(6).mac));
  await assert.rejects(f.prepare(list,2));
  assert.deepEqual(f.sent,[]);
});
test('a second Wi-Fi adapter can be disconnected while the first Wi-Fi is in use',async t=>{
  const f=fixture(t,true);
  f.service.network.observer.localInterfaces=async()=>f.macs.map(mac=>({mac,type:'wireless'}));
  const list=await f.list();
  assert.deepEqual(list.devices.map(d=>d.localMedium),['wireless','wireless',null,null,null]);
  await assert.rejects(f.prepare(list,2));
});
for (const reason of ['missing-type','ip-only','shared-mac','conflicting-route','reused-ip','ambiguous-ip']) {
  test('uncertain local evidence preserves protection without a label '+reason,async t=>{
    const f=fixture(t);
    const observer=f.service.network.observer;
    const adapters=[{mac:row(1).mac,type:'wired'},{mac:row(2).mac,type:'wireless'}];
    observer.localInterfaces=async()=>reason==='missing-type'?null:adapters;
    if(reason==='ip-only'){
      adapters.pop();
      f.macs.pop();
      observer.rows.push({type:'wireless',addresses:[row(2).ip]});
    }
    if(reason==='shared-mac')adapters.push({mac:row(2).mac,type:'wired'});
    if(reason==='conflicting-route')observer.rows.push({type:'wired',addresses:[row(2).ip]});
    if(reason==='reused-ip')f.sources.push({address:row(2).ip,mac:row(6).mac});
    if(reason==='ambiguous-ip')f.sources.push({address:row(2).ip,mac:row(2).mac},{address:row(2).ip,mac:row(6).mac});
    const list=await f.list();
    assert.equal(list.devices[1].local,true);
    assert.equal(list.devices[1].localMedium,null);
    await assert.rejects(f.prepare(list,2));
    assert.deepEqual(f.sent,[]);
  });
}
test('a native type conflicting with the verified current interface stays generic',async t=>{
  const f=fixture(t);
  f.service.network.observer.localInterfaces=async()=>f.macs.map(mac=>({mac,type:'wireless'}));
  const list=await f.list();
  assert.equal(list.devices[0].local,true);
  assert.equal(list.devices[0].localMedium,null);
  await assert.rejects(f.prepare(list,1));
});
for (const indexes of [[1],[2],[1,3,4],[2,3],[3,3],[]]) test('reject unconfirmed or protected selection '+indexes,async t=>{
  const f=fixture(t);
  await assert.rejects(f.prepare(await f.list(),...indexes));
  assert.equal(f.sent.length,0);
});
for (const change of ['other-account','stale','pinned','expired','local','id','hidden','abort','handoff','inactive','duplicate']) {
  test('confirmation invalidation '+change,async t=>{
    const f=fixture(t);
    const ticket=await f.prepare(await f.list(),3);
    if (change==='other-account') f.active=owner+'@cm';
    if (change==='stale') f.entry={...f.entry};
    if (change==='pinned') f.scope.localAddress=row(4).ip;
    if (change==='expired') f.now=60000;
    if (change==='local') f.macs.push(row(3).mac);
    if (change==='id') f.scope.adapter.networkId='changed';
    if (change==='hidden') f.shown=false;
    if (change==='abort') f.controller.abort();
    if (change==='handoff') f.service.handoff.wait={};
    if (change==='inactive') f.focus=false;
    if (change==='duplicate') f.manager.cancel();
    if (change==='local') assert.equal((await f.manager.remove(ticket))[0].status,'skipped');
    else await assert.rejects(f.manager.remove(ticket));
    assert.deepEqual(f.sent,[]);
  });
}

for (const change of ['timeout','reused','peer','new','partial','stopped','unavailable']) {
  test('stop after uncertain admission, never repeat or affect next row '+change,async t=>{
    const f=fixture(t);
    await f.remove(3);
    const ticket=await f.prepare(await f.list(),4,5);
    f.onWrite=target=>{
      if(change==='timeout')throw Error('mock timeout');
      if(change==='stopped')return f.manager.cancel();
      if(change==='unavailable')f.failure='read-timeout';
      if(change==='partial')return;
      f.rows=f.rows.filter(r=>r.ip!==target.ip);
      if(change==='reused')f.rows.push({...row(4),startedAt:'12-18 12:02:01'});
      if(change==='peer')f.rows[0].mac=row(6).mac;
      if(change==='new')f.rows.push(row(6));
    };
    const results=await f.manager.remove(ticket);
    assert.deepEqual(results.map(r=>r.status),['pending','skipped']);
    await assert.rejects(f.manager.remove(ticket));
    if(change==='partial'){
      const fresh=await f.list();
      assert.ok(fresh.canManage && fresh.canBatch);
      assert.deepEqual(fresh.devices.filter(d=>d.locked).map(d=>d.ip),[row(4).ip]);
      await assert.rejects(f.prepare(fresh,4,5));
    }
    assert.deepEqual(f.sent,[row(3).ip,row(4).ip]);
  });
}
test('a delayed count allows one read-only recheck without repeating the write',async t=>{
  const f=fixture(t);
  const waits=[];
  f.manager=createDeviceManager(f.service,{...f.hooks,wait:async ms=>{
    waits.push(ms);
    f.rows=f.rows.filter(r=>r.ip!==row(3).ip);
  }});
  f.onWrite=()=>{};
  assert.equal((await f.remove(3))[0].status,'removed');
  assert.deepEqual(waits,[1200]);
  assert.deepEqual(f.sent,[row(3).ip]);
  assert.equal(f.reads,5);
  assert.equal((await f.list()).canBatch,true);
});
test('an uncertain middle result stops the batch and only a fresh selection can submit again',async t=>{
  const f=fixture(t), first=await f.list();
  const proofs=[];
  f.service.recheckHandoffRoster=entry=>proofs.push(entry);
  const ticket=await f.prepare(first,3,4,5);
  f.onWrite=target=>{
    if(target.ip===row(3).ip)f.rows=f.rows.filter(r=>r.ip!==target.ip);
  };
  assert.deepEqual((await f.manager.remove(ticket)).map(r=>r.status),['removed','pending','skipped']);
  assert.deepEqual(f.sent,[row(3).ip,row(4).ip]);
  assert.deepEqual(proofs,[f.entry]);
  await assert.rejects(f.manager.remove(ticket));
  const fresh=await f.list();
  assert.notEqual(first.token,fresh.token);
  assert.ok(!fresh.devices.some(d=>first.devices.some(old=>old.key===d.key)));
  assert.deepEqual(fresh.devices.filter(d=>d.locked).map(d=>d.ip),[row(4).ip]);
  await assert.rejects(f.prepare(fresh,4));
  f.onWrite=null;
  assert.equal((await f.remove(5))[0].status,'removed');
  assert.deepEqual(proofs,[f.entry,f.entry]);
  assert.deepEqual(f.sent,[3,4,5].map(i=>row(i).ip));
});
for (const stage of ['dispatch','cleanup','stale-overview','pending-overview','loading','read-timeout','incomplete']) {
  test('read back admitted removal despite '+stage+' without replay',async t=>{
    const f=fixture(t);
    const waits=[];
    f.onWait=ms=>{waits.push(ms);f.failure=null;};
    const fresh=f.service.getPortalOverview;
    f.onWrite=target=>{
      f.rows=f.rows.filter(r=>r.ip!==target.ip);
      if(stage==='dispatch')throw Error('transport already admitted');
      if(stage==='cleanup')f.onClose=()=>{f.onClose=null;throw Error('window closing');};
      if(stage==='stale-overview')f.service.getPortalOverview=async()=>{
        f.service.getPortalOverview=fresh;
        return {...await fresh(),deviceCount:f.rows.length+1};
      };
      if(stage==='pending-overview'){
        f.entry.pending=new Promise(resolve=>setImmediate(()=>{f.entry.pending=null;resolve();}));
        f.service.getPortalOverview=()=>f.entry.pending || fresh();
      }
      if(['loading','read-timeout','incomplete'].includes(stage))f.failure=stage;
    };
    assert.equal((await f.remove(3))[0].status,'removed');
    assert.deepEqual(waits,['dispatch','cleanup','pending-overview'].includes(stage)?[]:[1200]);
    assert.deepEqual(f.sent,[row(3).ip]);
  });
}
for(const reason of ['expired','identity','peers','route','route-mismatch','cancelled']){
  test('stop on '+reason+' after admission without retrying the conflicted view',async t=>{
    const f=fixture(t);
    f.onWrite=()=>{f.failure=reason;};
    assert.deepEqual((await f.remove(3,4)).map(r=>r.status),['pending','skipped']);
    assert.equal(f.reads,4);
    assert.deepEqual(f.sent,[row(3).ip]);
  });
}
test('a changed peer combined with stale count must not be treated as delayed removal',async t=>{
  const f=fixture(t);
  const old=await f.service.getPortalOverview();
  f.onWrite=target=>{
    f.rows=f.rows.filter(r=>r.ip!==target.ip);
    f.rows.find(r=>r.ip===row(5).ip).startedAt='12-18 17:00:09';
    f.service.getPortalOverview=async()=>old;
  };
  assert.deepEqual((await f.remove(3,4)).map(r=>r.status),['pending','skipped']);
  assert.equal(f.reads,4);
  assert.deepEqual(f.sent,[row(3).ip]);
});
test('stop during the one delayed recheck, without touching the next device',async t=>{
  const f=fixture(t);
  f.onWrite=()=>{};
  f.onWait=()=>f.manager.cancel();
  assert.deepEqual((await f.remove(3,4)).map(r=>r.status),['pending','skipped']);
  assert.equal(f.reads,4);
  assert.deepEqual(f.sent,[row(3).ip]);
});
test('no authority from a disappeared row, address reuse or new arrivals',async t=>{
  const f=fixture(t);
  const ticket=await f.prepare(await f.list(),3);
  f.rows.splice(2,1);
  assert.equal((await f.manager.remove(ticket))[0].status,'offline');
  assert.ok((await f.list()).canBatch);
  const second=await f.prepare(await f.list(),4);
  f.rows.find(r=>r.ip===row(4).ip).startedAt='12-18 15:33:19';
  assert.equal((await f.manager.remove(second))[0].status,'skipped');
  const third=await f.prepare(await f.list(),5);
  f.rows.push(row(6));
  assert.equal((await f.manager.remove(third))[0].status,'skipped');
  assert.deepEqual(f.sent,[]);
});
test('explicit list and official window are isolated and respect revocation',async t=>{
  const f=fixture(t);
  const list=await f.list();
  await f.manager.open(9);
  assert.equal(f.official.current(),false);
  assert.equal(f.official.canManage(row(3)),false);
  assert.equal(f.closed,2);
  await assert.rejects(f.prepare(list,3));
  f.macs=null;
  assert.equal((await f.list()).canManage,false);
  await assert.rejects(f.remove(3));
  assert.equal(f.sent.length,0);
});
test('retry only an incomplete overview once, fail closed on ownership or school login',async t=>{
  const f=fixture(t);
  let n=0;
  const original=f.service.getPortalOverview;
  f.service.getPortalOverview=()=>n++===0?null:original();
  assert.equal((await f.list()).devices.length,5);
  assert.equal(n,2);
  f.failure='expired';
  await assert.rejects(f.list(),/授权已失效/);
  f.service.getPortalOverview=async()=>({status:'ready',account:owner+'@cu'});
  await assert.rejects(f.list(),/当前账号/);
  assert.equal(f.reads,2);
});
test('repeated clicks while rechecking cannot race confirmation',async t=>{
  const f=fixture(t),list=await f.list();
  const checking=f.prepare(list,3);
  await assert.rejects(f.prepare(list,4));
  const id=await checking;
  const run=f.manager.remove(id);
  await assert.rejects(f.manager.remove(id));
  await run;
  assert.deepEqual(f.sent,[row(3).ip]);
});
test('standalone local inventory accepts only a matching native reply, fails closed on stop',async()=>{
  const child=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stdin:new PassThrough()});
  const observer=new WindowsNetworkObserver('test',()=>child);
  assert.equal(await observer.localMacs(),null);
  observer.start();
  child.stdout.write('W\t3\t1\nS\t\t1\n');
  const request=observer.localMacs();
  child.stdout.write('R\t1\tinvalid\nM\t1\t020000000001,02000000000A\n');
  assert.deepEqual(await request,['020000000001','02000000000a']);
  const malformed=observer.localMacs();
  child.stdout.write('M\t2\tinvalid\n');
  assert.equal(await malformed,null);
  const pending=observer.localMacs();
  observer.stop();
  assert.equal(await pending,null);
});

for(const change of ['ok','wrong-target','wrong-frame','different-route','different-page']) {
  test('official single control keeps one-use transport gate '+change,async()=>{
    const f={observer:{ route:async()=>({index:change==='different-route'?2:1,networkId:'A',type:'wired',addresses:[row(1).ip]}) },
      scope:{adapter:{index:1,type:'wired',networkId:'A'},localAddress:row(1).ip},account,current:()=>true,admitted:()=>sent++};
    const rows=[row(1),row(3)];
    let callback,completed,sent=0;
    const frame={executeJavaScript:async()=>{
      const details={id:17,method:'POST',resourceType:'xhr',frame:change==='wrong-frame'?{}:frame,
        url:contract.endpoint+'?action=mock.single',uploadData:[{bytes:Buffer.from('record='+owner+'%3A'+row(change==='wrong-target'?1:3).ip)}]};
      callback(details,decision=>{if(!decision.cancel)completed({id:17});});
      callback(details,decision=>assert.ok(decision.cancel));
      return true;
    }};
    const view={ listFrame:()=>frame,valid:()=>true,original:bind(rows),latest:bind(rows),
      isolated:{webRequest:{onBeforeRequest:fn=>{callback=fn;},onCompleted:fn=>{completed=fn;},onErrorOccurred:()=>{}}}};
    const result=await dispatchOne(view,rows[1],f,async()=>bind(change==='different-page'?[row(1),row(4)]:rows));
    assert.equal(result,change==='ok');
    assert.equal(sent,change==='ok'?1:0);
  });
}
