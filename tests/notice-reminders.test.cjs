'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { NoticeReminders } = require('../electron/notice-reminders.cjs');
const { toastOptions } = require('../electron/notice-windows.cjs');
const { Announcements } = require('../electron/announcements.cjs');
const { SchoolNotices } = require('../electron/school-notices.cjs');

const news = () => ({ id:randomUUID(), revision:1, title:'服务更新', text:'示例正文', audience:'all',
  network:'all', startsAt:100, endsAt:Date.now()+600000 });
const campus = n => ({ fingerprint:String(n).repeat(64), title:'校方示例 ' + n });

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(),'we1link-news-'));
  const sent = [], centers = [];
  let activated = 0, enabled = true;
  t.after(() => {
    for (const c of centers) c.dispose();
    fs.rmSync(directory, { recursive:true, force:true });
  });
  function make() {
    const center = new NoticeReminders({
      directory, enabled: () => enabled,
      notify(batch, done, click) {
        const item = { batch, done, click, closed:false };
        sent.push(item);
        return () => { item.closed = true; };
      },
      onChange: () => {}, onActivate: () => { activated++; center.setForeground(true); },
    });
    centers.push(center);
    return center;
  }
  return { directory, sent, make, activated: () => activated, set(value) {
    enabled = value;
    for (const center of centers) center.preferencesChanged();
  } };
}

test('background school and developer batches notify independently, click prioritizes origin', t => {
  const f = fixture(t);
  const c = f.make();
  c.update('school', [campus(1),campus(2),campus(3)]);
  const a = news(), b = news();
  c.update('developer', [a,b]);
  assert.equal(c.snapshot().pending,null);
  assert.equal(c.snapshot().unreadCount,5);
  assert.deepEqual(f.sent.map(s=>s.batch.titles.length),[3,2]);
  assert.deepEqual(JSON.parse(fs.readFileSync(c.file)).notified,[]);
  for (const sent of f.sent) sent.done(true);
  assert.equal(c.snapshot().pending,null);
  c.setForeground(true);
  assert.equal(c.snapshot().pending.source,'school');
  f.sent[1].click();
  assert.equal(c.snapshot().pending.source,'developer');
  c.update('developer', [b]);
  assert.equal(c.snapshot().pending.total,2);
  assert.deepEqual(c.snapshot().pending.keys,[b.id+':1']);
  assert.equal(c.snapshot().unreadCount,4);
  c.update('developer', []);
  assert.equal(f.sent[1].closed,true);
  assert.equal(c.snapshot().pending.source,'school');
  assert.equal(f.sent.length,2);
});

test('foreground notices only use the reader, even after blur, scope changes and restart', t => {
  const f = fixture(t), c = f.make();
  const a = news(), b = news();
  c.setForeground(true);
  c.update('developer',[a,b]);
  c.update('school',[campus(1)]);
  assert.deepEqual(c.snapshot().pending.keys,[a.id+':1',b.id+':1']);
  assert.equal(c.snapshot().unreadCount,3);
  assert.equal(f.sent.length,0);
  c.setForeground(false);
  c.update('developer',[]);
  c.update('developer',[a,b]);
  c.dispose();
  const restored = f.make();
  restored.update('school',[campus(1)]);
  restored.update('developer',[a,b]);
  assert.equal(f.sent.length,0);
  restored.setForeground(true);
  assert.equal(restored.snapshot().pending.source,'school');
  restored.update('school',[]);
  assert.deepEqual(restored.snapshot().pending.keys,[a.id+':1',b.id+':1']);
});

test('main-process polling discovers a tray update before restore and reports the next focused edit in-app only', async t => {
  const f = fixture(t), c = f.make();
  let now = Date.now();
  const timers = new Map();
  const item = news();
  let items = [item];
  const service = new Announcements({
    directory:f.directory, now:()=>now, random:()=>0.5, preference:()=>'system',
    schedule:(callback,delay)=>{ timers.set(callback,delay); return callback; }, cancel:key=>timers.delete(key),
    fetchNotices:async()=>items,
    onChange:(_,list)=>{ if (list) c.update('developer',list,notice=>!service.knownUpdate(notice)); },
  });
  t.after(()=>service.dispose());
  const poll = async delay => {
    assert.equal(timers.get(service.timer),delay);
    now += delay;
    service.timer();
    await service.request;
  };
  service.start();
  await poll(500);
  assert.deepEqual(c.snapshot(),{ unreadCount:0, pending:null });
  items = [{ ...item, revision:2 }];
  await poll(10_000);
  assert.equal(f.sent.length,1);
  assert.equal(f.activated(),0);
  assert.deepEqual(c.snapshot(),{ unreadCount:1, pending:null });
  f.sent[0].done(true);
  await poll(10_000);
  c.setForeground(true);
  service.setWindowState(true,true);
  assert.deepEqual(c.snapshot().pending.keys,[item.id+':2']);
  items = [{ ...item, revision:3 }];
  await poll(10_000);
  assert.equal(f.sent[0].closed,true);
  assert.deepEqual(c.snapshot().pending.keys,[item.id+':3']);
  c.setForeground(false);
  service.setWindowState(true,false);
  await poll(10_000);
  assert.equal(f.sent.length,1);
  items = [];
  await poll(10_000);
  assert.deepEqual(c.snapshot(),{ unreadCount:0, pending:null });
});

test('an unfocused window stays in the background until click, stale or duplicate activations are ignored', t => {
  const f = fixture(t), c = f.make();
  c.update('school',[campus(1)]);
  f.sent[0].done(true);
  assert.equal(c.snapshot().pending,null);
  assert.equal(f.activated(),0);
  c.activate('invalid');
  f.sent[0].click();
  c.activate(f.sent[0].batch.token);
  assert.equal(f.activated(),1);
  c.update('school',[]);
  f.sent[0].click();
  assert.equal(f.activated(),1);
  assert.equal(c.snapshot().pending,null);
});

test('blur keeps a school reader, but withdrawing its first item waits for focus before advancing', t => {
  const f = fixture(t), c = f.make();
  f.set(false);
  const list = [campus(1),campus(2)];
  c.setForeground(true);
  c.update('school',list);
  const reading = c.snapshot().pending;
  c.setForeground(false);
  c.update('developer',[news()]);
  assert.deepEqual(c.snapshot(),{ unreadCount:3, pending:reading });
  c.setForeground(true);
  assert.deepEqual(c.snapshot().pending,reading);
  c.setForeground(false);
  c.update('school',list.slice(1));
  assert.deepEqual(c.snapshot(),{ unreadCount:2, pending:null });
  c.setForeground(true);
  assert.equal(c.snapshot().pending.token,reading.token);
  assert.deepEqual(c.snapshot().pending.keys,[list[1].fingerprint]);
  assert.equal(f.sent.length,0);
});

test('developer revision replacement retracts the background reader and does not create a new one until focus', t => {
  const f = fixture(t), c = f.make();
  const item = news();
  c.update('developer',[item]);
  f.sent[0].done(true);
  c.setForeground(true);
  const reading = c.snapshot().pending;
  c.setForeground(false);
  assert.deepEqual(c.snapshot().pending,reading);
  c.update('developer',[{ ...item,revision:2 }]);
  f.sent[1].done(true);
  assert.deepEqual(c.snapshot(),{ unreadCount:1, pending:null });
  assert.equal(f.sent[0].closed,true);
  f.sent[0].click();
  assert.equal(f.activated(),0);
  c.setForeground(true);
  assert.deepEqual(c.snapshot().pending.keys,[item.id+':2']);
  c.setForeground(false);
  c.update('developer',[]);
  c.setForeground(true);
  assert.deepEqual(c.snapshot(),{ unreadCount:0, pending:null });
});

test('late delivery cannot replace a reader across blur, but an explicit Windows click can', t => {
  const f = fixture(t), c = f.make();
  c.update('school',[campus(1)]);
  c.update('developer',[news()]);
  f.sent[1].done(true);
  c.setForeground(true);
  const reading = c.snapshot().pending;
  assert.equal(reading.source,'developer');
  c.setForeground(false);
  f.sent[0].done(true);
  assert.deepEqual(c.snapshot().pending,reading);
  c.setForeground(true);
  assert.deepEqual(c.snapshot().pending,reading);
  f.sent[0].click();
  assert.equal(c.snapshot().pending.source,'school');
  c.defer(c.snapshot().pending.token);
  assert.deepEqual(c.snapshot(),{ unreadCount:2, pending:null });
  c.setForeground(false);
  assert.equal(c.snapshot().pending,null);
  c.setForeground(true);
  assert.equal(c.snapshot().pending.source,'school');
  assert.equal(f.sent.length,2);
});

test('snooze survives in-session updates, focus restores unconfirmed items without a second Windows banner', t => {
  const f = fixture(t), c = f.make();
  const list = [campus(1),campus(2)];
  c.update('school',list);
  f.sent[0].done(true);
  c.setForeground(true);
  c.defer(c.snapshot().pending.token);
  c.update('school',list.slice(1));
  f.set(false);
  assert.deepEqual(c.snapshot(),{ unreadCount:1, pending:null });
  f.set(true);
  c.setForeground(false);
  c.setForeground(true);
  assert.deepEqual(c.snapshot().pending.keys,[list[1].fingerprint]);
  assert.equal(f.sent.length,1);
});

test('disabled Windows notifications still display in-app, with no backlog on re-enable or restart', t => {
  const f = fixture(t), c = f.make();
  f.set(false);
  const n = news();
  c.update('developer',[n]);
  c.setForeground(true);
  assert.equal(c.snapshot().pending.source,'developer');
  f.set(true);
  c.update('developer',[n]);
  c.dispose();
  const next = f.make();
  next.setForeground(true);
  next.update('developer',[n]);
  assert.equal(next.snapshot().unreadCount,1);
  assert.equal(f.sent.length,0);
  next.setForeground(false);
  next.update('developer',[{...n,revision:2}]);
  assert.equal(f.sent.length,1);
});

test('a failed, unsupported or throwing Windows notification does not swallow a dialog or mark as delivered', t => {
  const f = fixture(t), c = f.make();
  c.update('school',[campus(1)]);
  f.sent[0].done(false);
  c.update('school',[campus(1)]);
  c.setForeground(true);
  assert.ok(c.snapshot().pending);
  assert.equal(f.sent.length,1);
  c.setForeground(false);
  c.notify = null;
  c.update('school',[campus(2)]);
  c.setForeground(true);
  assert.ok(c.snapshot().pending);
  c.setForeground(false);
  c.notify = () => { throw new Error('Unavailable'); };
  c.update('school',[campus(3)]);
  c.setForeground(true);
  assert.ok(c.snapshot().pending);
  assert.deepEqual(JSON.parse(fs.readFileSync(c.file)).notified,[]);
});

test('a cold notification click can be resolved against fresh content without trusting a stale body', t => {
  const f = fixture(t), c = f.make();
  const n = news();
  c.update('developer',[n]);
  f.sent[0].done(true);
  const token = f.sent[0].batch.token;
  c.dispose();
  assert.doesNotMatch(fs.readFileSync(c.file,'utf8'),/服务更新|示例正文/);
  const restored = f.make();
  restored.activate(token);
  assert.equal(restored.snapshot().pending,null);
  restored.update('developer',[n]);
  assert.equal(restored.snapshot().pending.token,token);
  assert.equal(f.sent.length,1);
  restored.update('developer',[]);
  assert.equal(restored.snapshot().unreadCount,0);
});

test('upgrade adopts legacy unread history silently and reacts to new fingerprint / revision only', t => {
  const f = fixture(t), c = f.make();
  const d = news();
  c.setForeground(true);
  c.update('school',[campus(1)],true);
  c.update('developer',[d],true);
  assert.equal(f.sent.length,0);
  assert.equal(c.snapshot().pending,null);
  c.setForeground(false);
  c.update('school',[campus(1),campus(2)]);
  c.update('developer',[{...d,revision:2}],true);
  assert.equal(f.sent.length,2);
  f.sent[0].done(true);
  c.setForeground(true);
  assert.deepEqual(c.snapshot().pending.keys,[campus(2).fingerprint]);
  assert.equal(c.snapshot().unreadCount,3);
});

test('portal and online services use independent baselines, progress and expiry', async t => {
  const f = fixture(t), c = f.make();
  let now = Date.now();
  const item = news();
  const portal = new SchoolNotices(f.directory, items=>c.update('school',items.filter(n=>!n.read)));
  const d = new Announcements({
    directory:f.directory, now:()=>now, preference:()=>'system', fetchNotices:async()=>[item],
    onChange:(_,list)=>{ if(list)c.update('developer',list,true); },
  });
  t.after(()=>d.dispose());
  portal.receive('<p>第一篇历史公告</p>');
  await d.refresh();
  assert.equal(c.snapshot().unreadCount,0);
  portal.receive('<p>第一篇历史公告</p><hr><p>第二篇更新公告</p>');
  item.revision++;
  item.source='school';
  await d.refresh();
  assert.equal(d.snapshot().notices[0].source,undefined);
  assert.equal(f.sent.length,2);
  portal.read(portal.items[1].id);
  assert.equal(c.snapshot().unreadCount,1);
  now = item.endsAt;
  d.publish();
  assert.equal(c.snapshot().unreadCount,0);
  assert.equal(f.sent[1].closed,true);
});

test('first sync archives current campus announcements before Windows identifies the network', async t => {
  const f = fixture(t), c = f.make();
  const settings = { profileId:'builtin-cdut-yibin-ruijie' };
  const wired = { ...news(), audience:'yibin', network:'wired' };
  const wireless = { ...news(), network:'wireless' };
  const items = [wired, wireless];
  const d = new Announcements({
    directory:f.directory, preference:()=>'system', fetchNotices:async()=>items,
    onChange:(_,list)=>{ if(list)c.update('developer',list,item=>!d.knownUpdate(item)); },
  });
  t.after(()=>d.dispose());
  c.setForeground(true);
  d.setScope({ settings, network:{ wireConnected:null } });
  await d.refresh();
  assert.deepEqual(d.snapshot().notices,[]);
  const saved = JSON.parse(fs.readFileSync(d.file, 'utf8'));
  assert.equal(saved.acknowledged[wired.id]?.revision,1);
  assert.equal(saved.acknowledged[wireless.id]?.revision,1);
  d.setScope({ settings:{ profileId:'other-campus' }, network:{ wireConnected:true } });
  assert.deepEqual(d.snapshot().notices,[]);
  d.setScope({ settings, network:{ wireConnected:true } });
  assert.deepEqual(d.snapshot().notices,[wired]);
  d.setScope({ settings, network:{ wireConnected:false, label:'WIFI-STU', mode:'auto' } });
  assert.deepEqual(d.snapshot().notices,[wireless]);
  assert.deepEqual(c.snapshot(),{ unreadCount:0, pending:null });
  assert.equal(f.sent.length,0);

  items[0] = { ...wired, revision:2 };
  await d.refresh();
  assert.equal(f.sent.length,0);
  c.setForeground(false);
  d.setScope({ settings, network:{ wireConnected:true } });
  assert.equal(f.sent.length,1);
  f.sent[0].done(true);
  c.setForeground(true);
  assert.deepEqual(c.snapshot().pending.keys,[wired.id+':2']);
  d.acknowledge(wired.id,2);
  await d.refresh();
  assert.deepEqual(c.snapshot(),{ unreadCount:0, pending:null });
  assert.equal(f.sent.length,1);
});

test('a scheduled announcement waits for its start and a known revision survives first sync', async t => {
  const f = fixture(t), c = f.make();
  let now = Date.now();
  const timers = new Map();
  const known = { ...news(), revision:2, network:'wired' };
  const upcoming = { ...news(), startsAt:now+1000, network:'wired' };
  const d = new Announcements({
    directory:f.directory, preference:()=>'system', now:()=>now, fetchNotices:async()=>[known,upcoming],
    schedule:(callback,delay)=>{ timers.set(callback,delay); return callback; }, cancel:key=>timers.delete(key),
    onChange:(_,list)=>{ if(list)c.update('developer',list,item=>!d.knownUpdate(item)); },
  });
  t.after(()=>d.dispose());
  d.importHistory({ [known.id]:{ revision:1, expiresAt:known.endsAt } });
  d.setScope({ settings:{ profileId:'builtin-cdut-yibin-ruijie' }, network:{ wireConnected:true } });
  await d.refresh();
  assert.deepEqual(d.snapshot().unreadIds,[known.id]);
  assert.equal(f.sent.length,1);
  d.acknowledge(known.id,2);
  assert.equal(timers.get(d.expiry),1000);
  now = upcoming.startsAt;
  d.expiry();
  assert.deepEqual(d.snapshot().unreadIds,[upcoming.id]);
  assert.equal(f.sent.length,2);
});

test('Windows headers are distinct and untrusted data cannot inject launch arguments or XML', () => {
  const token = randomUUID();
  const a = toastOptions({source:'school',token,titles:['测试 & <actions/>','B']},'file:///logo.png');
  const b = toastOptions({source:'developer',token,titles:['自定义标题']});
  assert.notEqual(a.groupId,b.groupId);
  assert.match(a.title,/宜宾校区 · 校方公告/);
  assert.match(a.toastXml,/&amp; &lt;actions\/&gt;/);
  assert.doesNotMatch(a.toastXml,/<actions/);
  assert.ok(a.toastXml.includes('launch="we1link-notice:'+token+'"'));
  assert.match(a.body,/2 篇公告/);
  assert.match(b.groupTitle,/微连 · 开发者公告/);
  assert.match(b.body,/PowerT0704/);
});

test('a removed and reissued school notice retains its read state after a restart', t => {
  const f = fixture(t);
  let school = new SchoolNotices(f.directory,()=>{});
  school.receive('已有公告标题');
  school.receive('新公告标题内容');
  school.read(school.items[0].id);
  school.receive('已有公告标题');
  school = new SchoolNotices(f.directory,()=>{});
  school.receive('新公告标题内容');
  assert.equal(school.items[0].read,true);
  school.receive('新公告标题内容已修改');
  assert.equal(school.items[0].read,false);
});

test('a demonstrable revision during upgrade is delivered while unknown historical unread entries stay quiet', async t => {
  const f=fixture(t);
  const first=news();
  const extra=news();
  const c=f.make();
  const history={ baseline:true, imported:true, acknowledged:{ [first.id]:{ revision:1, expiresAt:first.endsAt } }, notified:{} };
  fs.writeFileSync(path.join(f.directory,'online-announcements.json'),JSON.stringify(history));
  const d=new Announcements({
    directory:f.directory, preference:()=>'system', fetchNotices:async()=>[extra,{...first,revision:2}],
    onChange:(_,list)=>{ if(list)c.update('developer',list,item=>!d.knownUpdate(item)); },
  });
  t.after(()=>d.dispose());
  await d.refresh();
  assert.equal(f.sent.length,1);
  f.sent[0].done(true);
  c.setForeground(true);
  assert.deepEqual(c.snapshot().pending.keys,[first.id+':2']);
  assert.equal(c.snapshot().unreadCount,2);
});
