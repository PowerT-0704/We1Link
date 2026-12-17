'use strict';

// Local UI review only. This script is outside the production runtime and installer.
// Start with the development Electron binary. No real credentials, WLAN or online API.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, ipcMain } = require('electron');
if (app.isPackaged || !process.defaultApp) throw new Error('Development preview only');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'we1link-review-'));
process.env.WE1LINK_DATA_DIR = temp;
process.env.WE1LINK_TEST_OFFLINE = '1';
process.env.CAMPUS_LINK_ONLINE_URL = '';
process.env.VITE_DEV_SERVER_URL = '';
const root = path.resolve(__dirname, '../artifacts/preview');
const version = require(path.join(root, 'package.json')).version;
const demo = process.argv.includes('--notices') ? require('./notice-preview.cjs').previewNotices(root) : null;
const time = Date.now();
const id = '202600115@ct';
if (!process.argv.includes('--welcome')) {
  const { YibinService } = require(path.join(root, 'electron', 'yibin.cjs'));
  const fixture = new YibinService({ directory:temp });
  fixture.setCredentials({ username:id, password:'preview-only', rememberPassword:false });
  if (process.argv.includes('--pink')) {
    fixture.savePreferences({ ...fixture.snapshot().preferences, neumorphicPalette:'pink' });
  }
  fixture.dispose();
}
let mode = 'online';
const scenes = [
  ['online','connected','idle','已通过锐捷校园网认证'],
  ['probe','checking','checking','正在核对校园网状态'],
  ['login','idle','idle','尚未登录校园网'],
  ['connecting','connecting','idle','正在连接校园网'],
  ['online','connected','idle','已通过锐捷校园网认证'],
  ['offline','idle','idle','已确认校园网断开'],
  ['recovering','connecting','reconnecting','正在恢复连接'],
  ['online','connected','idle','已重新连接校园网'],
  ['waiting','idle','waiting-wire','等待网卡就绪'],
  ['paused','connected','paused','已联网，守护已暂停'],
  ['sleep','idle','quiet','夜间节能中'],
  ['failed','error','failed','认证失败，请检查账号与运营商'],
];
let sceneIndex = 0;
let latest;
let window;
let reads = 0;
let presenceReads = 0;
let guard = true;
let paused = false;
let autoConnect = true;
const mockNotice = { source: 'school', title: '宿舍无线网络升级提醒', text: '宿舍无线网络升级提醒\n示例公告 · 改造后的宿舍无线网络名称为 WIFI-STU', id: 'example', fingerprint: 'example', read: true, images: 0, updatedAt: time };
const logs = [
  ['success', '状态查询：当前已通过校园网认证'],
  ['info', '有线网络地址已就绪，已确认认证路由'],
  ['warning', '网口信号短暂中断，等待有线网络恢复'],
].map(([level, message], index) => ({ id: String(index), level, message, time: new Date(time - 120000 * index).toISOString(),
  ...(index === 2 ? { details: { code: 'LINK_LOST', requests: [] } } : {}) }));

function mock(s) {
  latest = s;
  const saved = mode !== 'login';
  const [,status,recovery,message] = scenes[sceneIndex];
  const online = status === 'connected';
  const stopped = paused || recovery === 'paused';
  return {
    ...s, logs, recovery, app: { ...s.app, version, firstRun: false },
    settings: { ...s.settings, autoReconnect: guard, autoConnect: saved && autoConnect, username: saved ? id : '', rememberPassword: saved },
    savedAccounts: saved ? [{ username: id, encrypted: true, startup: true }, { username: '202600218@cm', encrypted: true, startup: false }] : [],
    hasPassword: saved, credentialStatus: saved ? { available: true, storage: 'encrypted', message: '', needsRetry: false } : s.credentialStatus,
    sessionUsername: online && !process.argv.includes('--exercise-retry') ? id : undefined,
    portalSessionId: online ? 100 : undefined,
    connection: { status, canDisconnect: online, monitoring: online && guard && !stopped, reconnectPaused: stopped,
      recoveryPhase: recovery === 'reconnecting' ? recovery : undefined,
      message,
      portalUrl: 'http://10.26.30.253/', checkedAt: new Date(time).toISOString() },
    network: { ...s.network, state: 'remembered', access: 'dorm-wired', label: '宿舍有线', wireConnected: true, trusted: true,
      records: [{ id: 'example', type: 'wired', profileId: s.settings.profileId, label: '宿舍有线' }] },
  };
}
function changeMode(value) {
  mode = value;
  sceneIndex = mode === 'online' ? 0 : 2;
  if (latest && window && !window.isDestroyed()) window.reload();
}
app.on('browser-window-created', (_, win) => {
  if (demo?.isBanner() || (window && !window.isDestroyed())) return;
  window = win;
  demo?.attach(win);
  win.webContents.on('did-finish-load', () => {
    if (process.argv.includes('--welcome')) void win.webContents.insertCSS('.welcome-bar span::after{content:" · 隔离预览，请使用示例账号和密码";margin-left:8px;color:var(--green-dark)}');
    if (!demo) void win.webContents.insertCSS('.system-status::before{content:"模拟 · F7 外观 / F8 账号 / F9 动作";margin-right:6px;color:var(--green-dark)}');
  });
  if (process.argv.includes('--announcement')) {
    win.webContents.once('did-finish-load', async () => {
      await win.webContents.executeJavaScript(`
        new Promise(resolve => {
          let selected = false;
          const check = () => {
            const button = document.querySelector('nav button[aria-label="消息中心"]');
            if (!button) return;
            if (!selected) { selected = true; button.click(); }
            const announcement = document.querySelector('.release-announcement');
            if (!announcement) return;
            observer.disconnect();
            announcement.scrollIntoView({ block: 'nearest' });
            document.title = '微连 We1Link · 首版公告预览';
            resolve(true);
          };
          const observer = new MutationObserver(check);
          observer.observe(document.body, { childList:true, subtree:true });
          check();
        })
      `);
    });
  }
  if (process.argv.includes('--review') && !process.argv.includes('--welcome')) {

    const { workArea } = require('electron').screen.getDisplayMatching(win.getBounds());
    const width = Math.min(workArea.width - 50, 1260);
    const height = Math.min(workArea.height - 50, 850);
    win.setBounds({ width, height, x:workArea.x + Math.round((workArea.width - width) / 2), y:workArea.y + Math.round((workArea.height - height) / 2) });
  }
  const send = win.webContents.send.bind(win.webContents);
  win.webContents.send = (event, ...args) => {
    if (event === 'campus:snapshot') args[0] = mock(args[0]);
    send(event, ...args);
  };
  win.webContents.on('before-input-event', (event, input) => {
    if (latest?.app.needsOnboarding) return;
    if (input.type === 'keyDown' && input.key === 'F7' && !input.isAutoRepeat && latest) {
      event.preventDefault();
      const options = ['neumorphic','gradient','liquid','glass'];
      const next = options[(options.indexOf(latest.settings.appearance) + 1) % options.length];
      void win.webContents.executeJavaScript('window.campus.setAppearance(' + JSON.stringify(next) + ')');
    }
    if (input.type === 'keyDown' && input.key === 'F9' && !input.isAutoRepeat && latest) {
      event.preventDefault();
      sceneIndex = (sceneIndex + 1) % scenes.length;
      mode = scenes[sceneIndex][0];
      win.webContents.send('campus:snapshot', latest);
    }
    if (input.type === 'keyDown' && input.key === 'F8' && !input.isAutoRepeat) {
      event.preventDefault();
      changeMode(mode === 'online' ? 'login' : mode === 'login' ? 'saved' : 'online');
    }
  });
  win.on('close', () => { if (win === window) app.exit(0); });
});
const realHandle = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, handler) => realHandle(channel, async (event, ...args) => {
  if (demo && ['campus:getSchoolNotices','campus:getAnnouncementState'].includes(channel)) return handler(event, ...args);
  switch (channel) {
    case 'campus:getPortalOverview':
      reads++;
      if (process.argv.includes('--exercise-retry') && reads === 1) return { status: 'unavailable' };
      return { status: 'ready', name: '示例同学', account: id, deviceCount: process.argv.includes('--exercise-retry') ? reads : 3, localAddress: '192.0.2.18' };
    case 'campus:getNoticeReminders': case 'campus:deferNotices': break;
    case 'campus:getSchoolNotices': return [mockNotice];
    case 'campus:getOnlinePresence':
      if (process.argv.includes('--exercise-retry') && ++presenceReads === 1) return null;
      return { status: 'ready', count: 26, sessionId: scenes[sceneIndex][1] === 'connected' ? 100 : undefined };
    case 'campus:getOnlineSettings':
    case 'campus:setOnlineParticipation': {
      const settings = await handler(event, ...args);
      const eligible = settings.participating && scenes[sceneIndex][1] === 'connected' &&
        (settings.presenceScope === 'authenticated' || (guard && !paused && scenes[sceneIndex][2] !== 'paused'));
      return { ...settings, configured: true, reportStatus: eligible ? 'reported' : 'inactive', lastReportedAt: eligible ? new Date(time).toISOString() : null };
    }
    case 'campus:getFeedbackStatus': return false;
    case 'campus:getMyFeedback': return { items: [], more: false };
    case 'campus:getAnnouncementState': return { unreadIds: [], pending: null, requested: null, notices: [{ id: 'preview', title: '微连桌面预览', text: '当前使用模拟数据，按 F8 切换首页状态', startsAt: time, endsAt: time + 86400000, revision: 1 }] };
    case 'campus:disconnect': paused = true; changeMode('login'); return mock(latest);
    case 'campus:connect':
    case 'campus:connectAccount': paused = false; changeMode('online'); return mock(latest);
    case 'campus:checkStatus': return mock(latest);
    case 'campus:enterEfficiencyMode': return mock({ ...latest, settings: { ...latest.settings, efficiencyMode:true } });
    case 'campus:setGuardPaused': paused = args[0]; return mock(latest);
    case 'campus:saveSettings':
      if (typeof args[0].autoConnect === 'boolean') {
        autoConnect = args[0].autoConnect;
        return mock(latest);
      }
      if (typeof args[0].autoReconnect === 'boolean') {
        guard = args[0].autoReconnect;
        if (guard && mode === 'online') paused = false;
      }
      break;
    case 'campus:completeOnboarding':
      return mock(await handler(event, { ...args[0], username:id, password:'preview-only' }));
    case 'campus:previewAppearance':
    case 'campus:getSnapshot': case 'campus:savePreferences': case 'campus:setAppearance':
    case 'campus:setAccountVisibility': case 'campus:windowAction': case 'campus:setWifiBehavior':
    case 'campus:setNetworkMode': case 'campus:refreshAnnouncements': case 'campus:readSchoolNotice':
    case 'campus:acknowledgeAnnouncement': break;
    default: throw new Error('这是隔离预览，未执行实际操作');
  }
  const result = await handler(event, ...args);
  return result?.settings ? mock(result) : result;
});
require(path.join(root, 'electron', 'main.cjs'));
