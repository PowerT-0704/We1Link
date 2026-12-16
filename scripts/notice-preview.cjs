'use strict';

// An isolated, clickable stand-in for Windows banners. No OS registration or live service.
const { app, BrowserWindow, screen } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');

function previewNotices(root) {
  if (app.isPackaged || !process.defaultApp || process.env.WE1LINK_TEST_OFFLINE !== '1') throw new Error('Preview only');
  const runtime = file => require(path.join(root, 'electron', file + '.cjs'));
  const school = runtime('school-notices');
  const announcements = runtime('announcements');
  const platform = runtime('notice-windows');
  const icon = fs.readFileSync(path.join(root, 'assets/icon.png')).toString('base64');
  const identifiers = [randomUUID(), randomUUID()];
  let portal, developer, revision = 0, creating = false;
  const windows = new Map();
  const sample = '<h3>欢迎来到宜宾校区</h3><p>这是首次静默收录的示例公告</p>';
  process.env.CAMPUS_LINK_ONLINE_URL = 'https://example.invalid';
  runtime('online-service').OnlineService.prototype.request = async function (url) {
    if (url !== '/announcements') throw new Error('预览禁止外部请求');
    const items = revision ? [
      ['微连 v1.1.1 · 公告提醒有了新变化', '这是一条开发者示例公告。\n\n现在，你可以直接点击 Windows 通知阅读更新。校方和开发者的消息会分别整理，每看完一篇，就能单独确认。\n\n如果想晚点看，点击右上角关闭，下次回到微连时可以继续阅读。'],
      ['按自己的习惯接收公告', '在「消息中心」中可以单独关闭 Windows 公告通知。微连内的更新提醒仍会保留。'],
    ].map(([title, text], i) => ({ id: identifiers[i], title, text, revision, startsAt:Date.now()-60000,
      endsAt:Date.now()+86400000, audience:'all', network:'all' })) : [];
    return { items };
  };
  school.SchoolNotices = class extends school.SchoolNotices {
    constructor(...args) { super(...args); portal = this; }
  };
  announcements.Announcements = class extends announcements.Announcements {
    constructor(...args) { super(...args); developer = this; }
  };

  platform.windowsNotifications = () => (batch, done, activate) => {
    const { title, body } = platform.toastOptions(batch);
    windows.get(batch.source)?.destroy();
    const area = screen.getPrimaryDisplay().workArea;
    const width = 354, height = 122;
    creating = true;
    let toast;
    try {
      toast = new BrowserWindow({
        x: area.x + area.width - width - 16, y: area.y + area.height - height - 14 - (batch.source === 'school' ? height + 9 : 0),
        width, height, show:false, focusable:false, frame:false, resizable:false, skipTaskbar:true,
        alwaysOnTop:true, backgroundColor:'#f9fafc', title:'微连通知预览',
        webPreferences:{ sandbox:true, contextIsolation:true, nodeIntegration:false, partition:'preview-notifications' },
      });
    } finally { creating = false; }
    windows.set(batch.source, toast);
    const timer = setTimeout(() => { if (!toast.isDestroyed()) toast.destroy(); }, 14000);
    toast.on('closed', () => {
      clearTimeout(timer);
      if (windows.get(batch.source) === toast) windows.delete(batch.source);
    });
    toast.webContents.setWindowOpenHandler(({ url }) => {
      setImmediate(() => {
        if (url === 'about:blank#read') activate();
        if (!toast.isDestroyed()) toast.destroy();
      });
      return { action: 'deny' };
    });
    toast.once('ready-to-show', () => {
      if (toast.isDestroyed()) return;
      toast.showInactive();
      done(true);
    });
    const safe = value => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const html = '<!doctype html><html lang="zh"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;; style-src &apos;unsafe-inline&apos;; img-src data:"><title>微连通知预览</title>' +
      '<style>*{box-sizing:border-box}body{margin:0;font:13px "Microsoft YaHei UI";color:#223045}a{color:inherit;text-decoration:none;display:block}a:hover{background:#edf1f6}.read{height:100vh;padding:13px 18px}.dismiss{position:absolute;right:8px;top:7px;font-size:17px;padding:1px 8px;border-radius:6px}img{vertical-align:middle;margin-right:8px}small{color:#637080;font-size:11px}strong{font-size:14px;display:block;margin:8px 0 4px}p{margin:0 0 3px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}</style>' +
      '<a class="read" target="_blank" href="about:blank#read"><img width="21" src="data:image/png;base64,' + icon + '">微连 We1Link　<small>模拟 Windows 通知</small>' +
      '<strong>' + safe(title) + '</strong><p>' + safe(body.split('\n')[0]) + '</p><small>' + safe(body.split('\n')[1]) +
      '</small></a><a class="dismiss" target="_blank" href="about:blank#close">×</a></html>';
    void toast.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html)).catch(() => done(false));
    return () => { if (!toast.isDestroyed()) toast.destroy(); };
  };

  async function trigger() {
    await developer.refresh();
    if (!revision) portal.receive(sample);
    revision++;
    portal.receive('<h3>宜宾校区校园网服务提醒</h3><p>同学们好！</p><p>这是第 ' + revision +
      ' 轮预览使用的模拟公告，不代表学校发布的真实通知。</p><p>本周网络服务时间如有变化，请以学校官方认证门户发布的信息为准。遇到网络异常时，可先在微连首页检查当前认证状态。</p>' +
      '<hr><h3>自习室无线网络使用提示</h3><p>示例公告 · 第 ' + revision + ' 轮</p><p>连接免费校园网时，请使用学校统一分配的账号。离开公共电脑前，记得退出个人账号。</p>');
    await developer.refresh();
  }
  function attach(win) {
    win.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || input.isAutoRepeat || !['F6','F10'].includes(input.key)) return;
      event.preventDefault();
      if (input.key === 'F10') {
        win.minimize();
        setTimeout(() => void trigger(), 500);
      } else void trigger();
    });
    win.webContents.on('did-finish-load', () => {
      void win.webContents.insertCSS('.system-status::before{content:"模拟 · F6 公告 / F7 外观 / F10 后台";margin-right:6px;color:var(--green-dark)}');
      if (!revision && !process.argv.includes('--manual')) setTimeout(() => void trigger(), 1250);
    });
  }
  return { attach, isBanner: () => creating };
}
module.exports = { previewNotices };
