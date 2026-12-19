'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { SchoolNotices, parseNotices, imageSource } = require('../electron/school-notices.cjs');
const { OnlineService } = require('../electron/online-service.cjs');
const { Announcements } = require('../electron/announcements.cjs');

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'we1link-notices-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const html = '<h1>宿舍升级<br/>施工提醒</h1><p>改造后&nbsp; WIFI-STU</p><img src="/safe/qrcode.png">'
  + '<hr/><h2>故障报修</h2><div>拨打服务电话</div><script>alert(1)</script>'
  + '<a href="http://10.26.30.253/?userIndex=private">网页</a><img src="https://remote.invalid/code.png">';

test('school text is inert and only same-origin static images are accepted', () => {
  const items = parseNotices(html);
  assert.equal(items.length, 2);
  assert.deepEqual(items[0].urls, ['http://10.26.30.253/safe/qrcode.png']);
  assert.deepEqual(items[1].urls, []);
  assert.doesNotMatch(JSON.stringify(items), /private|alert|remote|<h1/);
  assert.equal(items[0].text, '宿舍升级\n施工提醒\n改造后 WIFI-STU');
  for (const src of ['//other.invalid/a.png', '/x.svg', '/x.png?token=1', 'http://x@10.26.30.253/a.png', 'data:text/html,x', 'http://10.26.30.253:8080/a.png']) assert.equal(imageSource(src), null);
});

test('silent baseline, deduplication, edits, new notices, offline cache and read state', async t => {
  const dir = temp(t);
  const updates = [];
  const school = new SchoolNotices(dir, (_, changes) => updates.push(changes.length));
  school.receive(html);
  school.receive(html.replace('&nbsp;', '  '));
  school.receive(html.replace('施工提醒', '施工时间') + '<hr><p>测试新增公告</p>');
  school.receive('');
  school.receive(null);
  assert.deepEqual(updates, [0, 0, 2]);
  assert.equal(school.items[0].read, false);
  school.read(school.items[0].id);
  assert.doesNotMatch(fs.readFileSync(school.file, 'utf8'), /private|qrcode|userIndex|script/);
  const next = new SchoolNotices(dir, () => {});
  assert.equal(next.items.length, 3);
  assert.ok(next.items[0].read);
  assert.equal(next.items[0].images, 0);
  await assert.rejects(school.image({ currentPortalOverview: () => null }, school.items[0].id, 0), /校园网/);
});
test('presence has explicit consent in We1Link, opt-out survives restart', t => {
  const directory = temp(t);
  const make = () => new OnlineService({ origin: 'https://example.invalid', requireConsent: true, directory });
  assert.equal(make().settings().participating, false);
  make().setParticipation(true);
  assert.equal(make().settings().participating, true);
  make().setParticipation(false);
  assert.equal(make().settings().participating, false);
});
test('developer notices are visible in silent mode and notify only once with revisions', async t => {
  const directory = temp(t);
  let mode = 'system';
  let revision = 1;
  const id = randomUUID();
  const alerts = [];
  const notices = new Announcements({ directory, preference: () => mode, onChange: () => {},
    fetchNotices: async () => [{ id, revision, startsAt: 1, endsAt: Date.now() + 50000, audience: 'all', network: 'all' }],
    notify: n => { alerts.push(n.revision); } });
  t.after(() => notices.dispose());
  notices.setWindowState(true, true);
  await notices.refresh();
  notices.setWindowState(false, false);
  revision++;
  await notices.refresh();
  await notices.refresh();
  mode = 'off'; revision++;
  await notices.refresh();
  assert.equal(notices.snapshot().notices[0].revision, 3);
  assert.equal(notices.snapshot().pending, null);
  assert.deepEqual(alerts, [2]);
});
