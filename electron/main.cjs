'use strict';

const { app, BrowserWindow, ipcMain, safeStorage, dialog, shell, Tray, Menu, nativeImage, session, powerMonitor, clipboard, Notification, nativeTheme } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { SchoolNotices } = require('./school-notices.cjs');
const { safeUrl } = require('./profiles.cjs');
const { OnlineService } = require('./online-service.cjs');
const { Announcements } = require('./announcements.cjs');
const { onlineOrigin } = require('./online-protocol.cjs');
const { buildDiagnosticsReport } = require('./diagnostics-export.cjs');
const { createGuardJournal } = require('./guard-journal.cjs');
const { createNetworkWatcher } = require('./network-watch.cjs');
const { WindowsNetworkObserver } = require('./windows-network.cjs');
const { YibinService, YibinNetwork } = require('./yibin.cjs');
const { createWifiRoaming } = require('./campus-wifi.cjs');
const { createDeviceManager } = require('./device-management.cjs');
const { readManagedDevices, openOfficialDevices } = require('./device-browser.cjs');
const { setIdentity, checkShortcuts } = require('./windows-identity.cjs');
const { NoticeReminders } = require('./notice-reminders.cjs');
const { UpgradeNotice } = require('./upgrade-notice.cjs');
const { windowsNotifications } = require('./notice-windows.cjs');
app.setName('微连 We1Link');
setIdentity(app);
const isolatedData = !app.isPackaged && process.env.WE1LINK_DATA_DIR;
app.setPath('userData', isolatedData ? path.resolve(isolatedData) : path.join(app.getPath('appData'), 'We1Link'));
const isPrimary = app.requestSingleInstanceLock();
let win = null;
let windowReady = false;
let showOnReady = false;
let windowReleaseBlocked = true;
let tray = null;
let menuKey = '';
let previousTip = '';
let service = null;
let networkWatcher = null;
let windowsObserver = null;
let deviceManager = null;
let tooltipTimer = null;
let roaming = null;
let online = null;
let announcements = null;
let school = null;
let reminders;
let upgradeNotice;
let guardJournal;
let quitting = false;
let startServices;
let previewAppearance;
const welcomeMethods = new Set(['getSnapshot', 'previewAppearance', 'completeOnboarding', 'windowAction']);
const indexPath = path.resolve(__dirname, '../dist/index.html');
const indexUrl = pathToFileURL(indexPath).href;
let devUrl = null;
if (!app.isPackaged && process.env.VITE_DEV_SERVER_URL) {
  const parsed = new URL(process.env.VITE_DEV_SERVER_URL);
  if (parsed.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname) || parsed.username || parsed.password) throw new Error('开发服务器仅允许本地 HTTP 地址');
  devUrl = parsed;
}

function trusted(event) {
  if (!win || win.isDestroyed() || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) return false;
  const frame = event.senderFrame;
  if (!frame) return false;
  if (devUrl) return frame.origin === devUrl.origin && new URL(frame.url).origin === devUrl.origin;
  // A file origin alone is opaque. Pin the exact document and the owned main frame as well.
  return frame.url.split('#')[0] === indexUrl;
}
function supportsWindowGlass() {
  if (process.platform !== 'win32') return false;
  const build = Number(os.release().split('.')[2] || '0');
  return build >= 22621 && !nativeTheme.prefersReducedTransparency && !nativeTheme.inForcedColorsMode && !nativeTheme.shouldUseHighContrastColors;
}
function applyWindowGlass() {
  // 液态玻璃模式在 Win11 22H2+ 使用系统 Acrylic 材质，让侧边栏透视桌面；其余情况回退为应用内玻璃。
  if (!service) return;
  const enabled = (previewAppearance ?? service.settings.appearance) === 'liquid' && supportsWindowGlass();
  let applied = false;
  if (win && !win.isDestroyed() && process.platform === 'win32') {
    try {
      win.setBackgroundMaterial(enabled ? 'acrylic' : 'none');
      win.setBackgroundColor(enabled ? '#00000000' : '#f6f7fb');
      applied = enabled;
    } catch { applied = false; }
  }
  service.appInfo.windowGlass = applied;
}
function isMainWindowVisible(window = win) {
  return Boolean(window && window === win && !window.isDestroyed() && window.isVisible() && !window.isMinimized());
}
function isMainWindowForeground(window = win) {
  return isMainWindowVisible(window) && window.isFocused();
}
function registerIpc() {
  const handle = (method, handler) => ipcMain.handle(`campus:${method}`, async (event, ...args) => {
    if (!trusted(event)) throw new Error('已拒绝不受信任的页面请求。');
    if (service.appInfo.needsOnboarding && !welcomeMethods.has(method)) throw new Error('请先完成首次引导');
    return handler(...args);
  });
  handle('savePreferences', value => {
    const previous = service.preferences.value.notices;
    const result = service.savePreferences(value);
    if (previous !== service.preferences.value.notices) reminders.preferencesChanged();
    return result;
  });
  handle('getNoticeReminders', () => reminders.snapshot());
  handle('getUpgradeNotice', () => upgradeNotice?.pending() ?? null);
  handle('acknowledgeUpgrade', version => isMainWindowForeground() && Boolean(upgradeNotice?.acknowledge(version)));
  handle('deferNotices', token => reminders.defer(token));
  handle('getSchoolNotices', () => school.items);
  handle('readSchoolNotice', id => school.read(id));
  handle('schoolImage', (id, index) => school.image(service, id, index));
  handle('setGuardPaused', paused => service.setGuardPaused(paused));
  handle('getGuardJournal', () => guardJournal.status());
  handle('setGuardJournalEnabled', enabled => {
    if (typeof enabled !== 'boolean') throw new Error('本机诊断开关无效。');
    return guardJournal.setEnabled(enabled);
  });
  handle('clearGuardJournal', () => guardJournal.clear());
  handle('getSnapshot', () => service.snapshot());
  handle('getPortalOverview', (id, refresh) => isMainWindowForeground() ? service.getPortalOverview(id, refresh) : null);
  handle('openOnlineDevices', id => deviceManager.list(id));
  handle('openDevicePortal', id => deviceManager.open(id));
  handle('prepareDeviceRemoval', (token, keys) => deviceManager.prepare(token, keys));
  handle('removeDevices', confirmation => deviceManager.remove(confirmation));
  handle('cancelDeviceManagement', () => deviceManager.cancel());
  handle('getOnlineSettings', () => ({ ...online.settings(), foreground: isMainWindowForeground(), cachedPresence: online.presenceSnapshot() }));
  handle('setOnlineParticipation', (enabled, scope) => {
    service.setPresenceChoice(enabled, scope);
    return online.applyParticipation(enabled, service.presenceScope);
  });
  handle('getOnlinePresence', () => isMainWindowForeground() ? online.foregroundPresence() : null);
  handle('sendOnlineFeedback', draft => online.sendFeedback(draft));
  handle('getFeedbackStatus', () => online.feedbackStatus());
  handle('getMyFeedback', page => online.myFeedback(page));
  handle('getAnnouncementState', legacy => announcements?.importHistory(legacy) ?? null);
  handle('refreshAnnouncements', () => isMainWindowForeground() ? announcements?.refreshIfStale() : undefined);
  handle('acknowledgeAnnouncement', (id, revision) => announcements?.acknowledge(id, revision));
  handle('copyText', text => {
    if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > 1024 * 1024) throw new Error('复制内容无效或过长。');
    clipboard.writeText(text);
  });
  handle('saveSettings', async patch => {
    const previousProfile = service.settings.profileId;
    const snapshot = service.saveSettings(patch);
    return previousProfile !== service.settings.profileId ? service.checkStatus({ allowWaiting: true }) : snapshot;
  });
  handle('setAppearance', value => service.setAppearance(value, applyWindowGlass));
  handle('setAccountVisibility', value => service.setAccountVisibility(value));
  handle('saveCredentials', input => service.setCredentials(input));
  handle('previewAppearance', appearance => {
    if (!service.appInfo.needsOnboarding || !YibinService.supportsAppearance(appearance)) throw new Error('当前无法预览外观');
    previewAppearance = appearance;
    applyWindowGlass();
  });
  handle('completeOnboarding', input => {
    service.finishWelcome(input);
    previewAppearance = undefined;
    applyWindowGlass();
    startServices();
    return service.publish();
  });
  handle('retryCredentials', async () => {
    const snapshot = service.retryCredentials();
    return service.busy ? snapshot : service.autoConnectIfEnabled();
  });
  handle('connect', input => service.connect(input));
  handle('connectAccount', input => service.connectAccount(input));
  handle('setStartupAccount', username => service.setStartupAccount(username));
  handle('retryAccountSave', () => service.retryAccountSave());
  handle('disconnect', () => service.disconnect());
  handle('checkStatus', () => service.checkStatus());
  handle('setNetworkMode', mode => service.setNetworkMode(mode));
  handle('setWifiBehavior', behavior => service.setWifiBehavior(behavior));
  handle('setWifiPreference', preference => service.setWifiPreference(preference));
  handle('setSmartHandoff', enabled => service.setSmartHandoff(enabled));
  handle('handoffAction', action => {
    if (!isMainWindowForeground()) throw new Error('请在微连前台操作。');
    return service.handoffAction(action, url => shell.openExternal(url));
  });
  handle('openWifiPermissions', () => {
    if (windowsObserver) return shell.openExternal('ms-settings:privacy-location');
  });
  handle('rememberNetwork', () => service.rememberNetwork());
  handle('forgetNetwork', id => service.forgetNetwork(id));
  handle('clearCredentials', () => service.clearCredentials());
  handle('exportDiagnostics', async () => {
    const report = buildDiagnosticsReport(service.snapshot());
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    const result = await dialog.showSaveDialog(win, { title: '导出诊断包', defaultPath: `we1link-diagnostics-${stamp}.json`, filters: [{ name: '诊断包 JSON', extensions: ['json'] }] });
    if (result.canceled || !result.filePath) return { canceled: true };
    fs.writeFileSync(result.filePath, report, { encoding: 'utf8', mode: 0o600 });
    service.log('success', '诊断包已导出。');
    return { canceled: false, path: result.filePath };
  });
  handle('openMaintainer', () => shell.openExternal('https://github.com/PowerT-0704'));
  handle('openLicenses', async () => {
    const message = await shell.openPath(path.join(app.getAppPath().replace(/app\.asar$/, 'app.asar.unpacked'), 'assets', 'licenses'));
    if (message) throw new Error(message);
  });
  handle('openPortal', async id => {
    if (id !== service.settings.profileId) throw new Error('仅支持宜宾校区认证门户。');
    await shell.openExternal(safeUrl(service.profile(id).homepage).href);
  });

  ipcMain.on('campus:setWindowReleaseBlocked', (event, blocked) => {
    if (trusted(event) && typeof blocked === 'boolean') windowReleaseBlocked = blocked;
  });
  handle('enterEfficiencyMode', async () => {
    const target = win;
    const trayAvailable = () => tray && !tray.isDestroyed();
    if (process.platform !== 'win32' || !trayAvailable()) throw new Error('系统托盘暂不可用，请保留前台窗口后重试。');
    const { response } = await dialog.showMessageBox(target, {
      type: 'question', title: '开启效率模式', message: '开启效率模式并进入系统托盘？',
      detail: (service.settings.minimizeToTray ? '' : '将同时开启「关闭时最小化到托盘」。') +
        '关闭前台界面后，网络守护继续运行。可双击托盘图标重新打开。',
      buttons: ['取消', '开启并进入托盘'], defaultId: 0, cancelId: 0, noLink: true,
    });
    if (response !== 1 || target.isDestroyed()) return null;
    if (!trayAvailable()) throw new Error('系统托盘暂不可用，效率模式未开启。');
    const snapshot = service.enableEfficiencyMode();
    setImmediate(() => {
      if (!target.isDestroyed() && trayAvailable()) target.close();
    });
    return snapshot;
  });
  handle('windowAction', action => {
    if (action === 'minimize') win.minimize();
    else if (action === 'maximize') win.isMaximized() ? win.unmaximize() : win.maximize();
    else if (action === 'close') win.close();
    else throw new Error('窗口操作无效。');
  });
}

function iconImage() {
  const target = path.resolve(__dirname, '../assets/icon.png');
  if (fs.existsSync(target)) {
    const icon = nativeImage.createFromPath(target);
    if (!icon.isEmpty()) return icon;
  }
  const pixels = Buffer.alloc(16 * 16 * 4);
  for (let i = 0; i < pixels.length; i += 4) { pixels[i] = 220; pixels[i + 1] = 100; pixels[i + 2] = 66; pixels[i + 3] = 255; }
  return nativeImage.createFromBitmap(pixels, { width: 16, height: 16 });
}
function showWindow() {
  if (!service || quitting) return;
  if (!win || win.isDestroyed()) {
    createWindow(true);
    return;
  }
  if (!windowReady) {
    showOnReady = true;
    return;
  }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}
function trayAction(action) {
  Promise.resolve().then(action).catch(() => service.log('warning', '操作未完成，请打开主窗口检查当前设置。'));
}
function formatDuration(milliseconds) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟`;
  return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`;
}
function trayDormState({ network, connection, recovery, dormReadiness }) {
  if (connection.reconnectPaused || recovery === 'quiet' || network?.forgotten ||
      network?.freeOnly || network?.access === 'free' || network?.access === 'dorm-wired' ||
      ['connected', 'disconnecting'].includes(connection.status)) return;
  return dormReadiness;
}
function trayGuardText(snapshot) {
  if (!snapshot.settings.autoReconnect && !trayDormState(snapshot)) return '';
  if (snapshot.connection.reconnectPaused) {
    if (snapshot.connection.pauseReason === 'manual') return '已手动暂停守护';
    if (snapshot.connection.pauseReason === 'logout') return '已手动注销';
    return '守护已暂停，请查看活动日志';
  }
  if (snapshot.recovery === 'quiet') {
    if (snapshot.quietReason === 'free-parameters') {
      const seconds = snapshot.settings.reconnectIntervalSeconds;
      return '夜间节能中 · 免费校园网认证参数暂不完整 · ' + (seconds > 300 ? '每 ' + seconds + ' 秒复核' : '每 5 分钟复核');
    }
    return snapshot.settings.reconnectIntervalSeconds > 300 ? '夜间节能中 · 低频检查' : '夜间节能中 · 每 5 分钟检查';
  }
  const dorm = trayDormState(snapshot);
  if (dorm === 'identifying') return 'Windows 正在识别 WIFI-STU';
  if (dorm === 'rechecking') return '正在重新核验 WIFI-STU 和校方认证入口';
  if (dorm === 'unconfirmed') return '未能核验 WIFI-STU，请确认无线连接后重新核验';
  const limit = snapshot.deviceLimit;
  if (!limit?.active && snapshot.network?.access === 'dorm-wifi' && snapshot.network.label === 'WIFI-STU' &&
      !snapshot.network.forgotten && snapshot.connection.status === 'idle' && snapshot.connection.checkedAt &&
      !snapshot.connection.canDisconnect && !snapshot.connection.awaitingConfirmation && !snapshot.connection.recoveryPhase) {
    return '已连接 WIFI-STU，尚未通过校园网认证';
  }
  if (!limit?.active) return '';
  const retained = snapshot.connection.status === 'connected' && snapshot.connection.monitoring &&
    snapshot.network?.activeMedium === 'wireless' && limit.medium === 'wired';
  return (retained ? '无线守护中 · ' : '') + trayLimitText(limit);
}
function trayLimitText(limit) {
  const target = limit.medium === 'wired' ? '有线' : '无线';
  if (limit.phase === 'manual') return '设备数受限 · 手动处理中，重试已暂停';
  if (limit.reason && !['waiting', 'checking', 'exhausted'].includes(limit.phase)) return limit.reason;
  if (limit.phase === 'exhausted') return `设备数仍受限，已停止${target}重试，继续检测`;
  if (limit.phase === 'checking') return `正在核实${target}认证状态`;
  if (limit.retryAt === null || limit.retryAt <= Date.now()) return `设备数受限，等待核实${target}认证状态`;
  // Tray updates follow snapshots, so show an absolute time instead of a stale countdown.
  const when = new Date(limit.retryAt).toLocaleTimeString('zh-CN', { hour12: false });
  return `设备数受限 · ${when} 重试${target} ${limit.attempts + 1}/${limit.maxAttempts}` +
    (limit.canAssist ? ' · 可在主窗口手动处理' : '');
}
function trayTooltip(snapshot, guardText) {
  if (snapshot.connection.status !== 'connected') return '微连 We1Link · ' + (guardText || '校园网连接工具');
  // Only display the interface verified for this session, never the first OS adapter (e.g. USB).
  const ip = snapshot.connection.ip;
  const since = typeof snapshot.connection.since === 'string' ? Date.parse(snapshot.connection.since) : NaN;
  const duration = Number.isFinite(since) ? formatDuration(Date.now() - since) : '';
  const medium = snapshot.network?.activeMedium === 'wireless' ? snapshot.network.label : snapshot.network?.activeMedium === 'wired' ? '宿舍有线' : '';
  return ['微连 We1Link · 已连接', medium, guardText, ip ? `IP ${ip}` : '', duration ? `在线 ${duration}` : ''].filter(Boolean).join(' ｜ ');
}
function updateTray(snapshot) {
  if (!tray || tray.isDestroyed()) return;
  if (snapshot.app.needsOnboarding) {
    tray.setToolTip('微连 We1Link · 请完成首次设置');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '继续设置', click: showWindow },
      { label: '退出微连 We1Link', click: () => app.quit() },
    ]));
    return;
  }
  const busy = snapshot.connection.refreshing || ['checking', 'connecting', 'disconnecting'].includes(snapshot.connection.status);
  const connected = snapshot.connection.status === 'connected';
  const dorm = trayDormState(snapshot);
  const limit = snapshot.deviceLimit?.active && !dorm ? snapshot.deviceLimit : undefined;
  const canConnect = dorm ? dorm === 'unconfirmed' : !limit || ['waiting', 'exhausted'].includes(limit.phase);
  const connectLabel = dorm === 'unconfirmed' ? '重新核验' : limit?.phase === 'waiting' ? '立即重试' :
    limit?.phase === 'exhausted' ? '重新检测' : '连接校园网';
  const guardText = trayGuardText(snapshot);
  const tip = trayTooltip(snapshot, guardText);
  if (tip !== previousTip) { tray.setToolTip(tip); previousTip = tip; }
  const key = [busy, connected, guardText, canConnect, connectLabel, snapshot.connection.reconnectPaused, snapshot.settings.autoReconnect,
    snapshot.settings.profileId, snapshot.connection.canDisconnect, (snapshot.selectedAccount?.credentialStatus ?? snapshot.credentialStatus).available].join('|');
  if (key === menuKey) return;
  menuKey = key;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '打开微连 We1Link', click: showWindow },
    ...(guardText ? [{ label: guardText, enabled: false }] : []),
    { type: 'separator' },
    { label: '查询认证状态', enabled: !busy && Boolean(snapshot.settings.profileId), click: () => trayAction(() => service.checkStatus()) },
    { label: snapshot.connection.reconnectPaused ? '恢复守护' : '暂停守护', enabled: snapshot.connection.reconnectPaused || (snapshot.settings.autoReconnect && (connected || snapshot.recovery === 'quiet' || Boolean(dorm) || snapshot.deviceLimit?.active === true)), click: () => trayAction(() => service.setGuardPaused(!service.reconnectPaused)) },
    { label: connectLabel, enabled: canConnect && !busy && Boolean(snapshot.settings.profileId) && !snapshot.connection.canDisconnect && (snapshot.selectedAccount?.credentialStatus ?? snapshot.credentialStatus).available, click: () => trayAction(() => service.connectCurrent()) },
    { label: '断开认证', enabled: !busy && snapshot.connection.canDisconnect, click: () => trayAction(() => service.disconnect()) },
    { type: 'separator' },
    { label: '退出微连 We1Link', click: () => { quitting = true; app.quit(); } },
  ]));
}
function configureSession() {
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.on('will-download', event => event.preventDefault());
  const connect = devUrl ? `'self' ${devUrl.origin} ws://${devUrl.host}` : "'none'";
  const script = devUrl ? "'self' 'unsafe-inline'" : "'self'";
  const csp = `default-src 'self'; script-src ${script}; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src ${connect}; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; frame-ancestors 'none'`;
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [csp] } });
  });
}
function createWindow(visibleAtStart) {
  windowReady = false;
  showOnReady = visibleAtStart;
  windowReleaseBlocked = true;
  const window = new BrowserWindow({
    width: 1260, height: 850, minWidth: 720, minHeight: 520, show: false, frame: false,
    title: '微连 We1Link', backgroundColor: '#f6f7fb', icon: iconImage(),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, allowRunningInsecureContent: false, spellcheck: false, devTools: !app.isPackaged },
  });
  win = window;
  if (process.platform !== 'darwin') window.setMenu(null);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.on('will-attach-webview', event => event.preventDefault());
  window.once('ready-to-show', () => {
    windowReady = true;
    if (showOnReady && !quitting) window.show();
  });
  let presenceForeground = false;
  const reportForeground = () => {
    const foreground = isMainWindowForeground(window);
    if (!isMainWindowVisible(window)) deviceManager?.cancel();
    if (!service.appInfo.needsOnboarding) {
      reminders.setForeground(foreground);
      announcements?.setWindowState(isMainWindowVisible(window), foreground);
    }
    if (foreground === presenceForeground || window.isDestroyed()) return;
    presenceForeground = foreground;
    window.webContents.send('campus:online-foreground', foreground);
  };
  for (const event of ['focus', 'blur', 'show', 'hide', 'minimize', 'restore']) window.on(event, reportForeground);
  window.on('focus', () => {
    if (service && !service.appInfo.needsOnboarding) void service.refreshOnFocus(() => isMainWindowForeground(window)).catch(() => {});
  });
  window.on('close', event => {
    if (quitting || service.appInfo.needsOnboarding || !service.settings.minimizeToTray || !tray || tray.isDestroyed()) {
      quitting = true;
      return;
    }
    event.preventDefault();
    if (process.platform === 'win32' && service.settings.efficiencyMode && windowReady && !windowReleaseBlocked && !service.busy && !service.refreshing && !service.networkRunning) {
      window.destroy();
    } else {
      window.hide();
    }
  });
  window.webContents.on('render-process-gone', () => deviceManager?.cancel());
  window.on('closed', () => { deviceManager?.cancel(); win = null; reminders.setForeground(false); announcements?.setWindowState(false, false); });
  if (devUrl) window.loadURL(devUrl.href); else window.loadFile(indexPath);
  applyWindowGlass();
  return window;
}

if (!isPrimary) app.quit();
else {
  app.on('second-instance', showWindow);
  let shutdown = 'idle';
  app.on('before-quit', event => {
    if (shutdown === 'done') return;
    if (guardJournal) event.preventDefault();
    if (shutdown === 'flushing') return;
    shutdown = 'flushing';
    quitting = true;
    deviceManager?.cancel();
    roaming?.dispose();
    if (tooltipTimer) { clearInterval(tooltipTimer); tooltipTimer = null; }
    reminders?.dispose(); announcements?.dispose(); online?.dispose();
    networkWatcher?.stop(); windowsObserver?.stop(); service?.dispose();
    if (!guardJournal) return;
    // Allow the final local batch to finish without letting storage problems block exit.
    const finish = () => {
      if (shutdown === 'done') return;
      shutdown = 'done';
      clearTimeout(timeout);
      app.quit();
    };
    const timeout = setTimeout(finish, 1000);
    guardJournal.close().then(finish, finish);
  });
  app.on('window-all-closed', () => { if (!tray || quitting) app.quit(); });
  app.on('activate', showWindow);
  app.whenReady().then(() => {
    let origin = null;
    try {
      const url = app.isPackaged ? require('../package.json').campusLinkOnlineUrl : process.env.CAMPUS_LINK_ONLINE_URL;
      origin = onlineOrigin(url, { allowLocalHttp: !app.isPackaged });
    } catch {
      console.warn('微连在线服务地址无效。');
    }
    online = new OnlineService({
      origin, requireConsent: true, directory: app.getPath('userData'), version: app.getVersion(), safeStorage,
      onPresence: value => {
        if (!quitting && isMainWindowForeground()) win.webContents.send('campus:online-presence', value);
      },
    });
    const shortcutMessages = checkShortcuts(app, shell);
    const settingsFile = path.join(app.getPath('userData'), 'settings.json');
    const freshInstall = !fs.existsSync(settingsFile);
    const offline = isolatedData && process.env.WE1LINK_TEST_OFFLINE === '1';
    if (process.platform === 'win32' && !offline) {
      const relative = path.join('dist', 'We1Link.NetworkObserver.exe');
      const observerPath = app.isPackaged ? path.join(process.resourcesPath, 'app.asar.unpacked', relative) : path.join(app.getAppPath(), relative);
      windowsObserver = new WindowsNetworkObserver(observerPath);
    }
    service = new YibinService({
      devicePreflight: !offline && Boolean(windowsObserver),
      deviceHandoff: app.isPackaged && !isolatedData && windowsObserver
        ? require('./device-handoff.cjs').createDeviceHandoff(windowsObserver) : undefined,
      deviceReader: !app.isPackaged && !isolatedData && windowsObserver
        ? require('./device-inspector.cjs').readDeviceList : undefined,
      confirmDorm: async adapter => {
        if (!win || !isMainWindowVisible()) return false;
        const result = await dialog.showMessageBox(win, {
          type: 'question', title: '首次使用宿舍网络', message: '确认这是你的宿舍网络？',
          detail: (adapter.type === 'wired' ? '当前有线网络' : adapter.label) + ' 将使用带运营商后缀的账号。认证成功后按守护偏好记住该网络。',
          buttons: ['取消', '确认并连接'], cancelId: 0, defaultId: 0, noLink: true,
        });
        return result.response === 1;
      },
      network: offline ? new YibinNetwork({ ready: true, rows: [], wireConnected: false, route: async () => null }) : windowsObserver ? new YibinNetwork(windowsObserver) : undefined,
      directory: app.getPath('userData'), safeStorage, version: app.getVersion(), packaged: app.isPackaged, firstRun: freshInstall,
      readAutoLaunch: () => app.isPackaged && app.getLoginItemSettings(process.platform === 'win32' ? { path: process.execPath, args: ['--autostart'] } : {}).openAtLogin,
      autoLaunch: enabled => {
        if (!['win32', 'darwin'].includes(process.platform)) throw new Error('开机自启动支持 Windows 和 macOS。');
        if (!app.isPackaged) throw new Error('开发预览不注册开机自启动，请安装正式版后设置。');
        const options = process.platform === 'win32' ? { path: process.execPath, args: ['--autostart'] } : {};
        app.setLoginItemSettings({ ...options, openAtLogin: enabled, ...(process.platform === 'win32' ? { enabled } : {}) });
        const actual = app.getLoginItemSettings(options).openAtLogin;
        if (actual !== enabled) throw new Error('开机自启动设置未生效，请检查系统登录项或启动应用设置。');
        return actual;
      },
    });
    if (app.isPackaged && ['win32', 'darwin'].includes(process.platform)) service.settings.autoLaunch = app.getLoginItemSettings(process.platform === 'win32' ? { path: process.execPath, args: ['--autostart'] } : {}).openAtLogin;
    if (process.platform === 'darwin') Menu.setApplicationMenu(Menu.buildFromTemplate([
      { role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' },
    ]));
    for (const message of shortcutMessages) service.log(message.startsWith('已备份') ? 'info' : 'warning', message, false);
    const directory = app.getPath('userData');
    guardJournal = createGuardJournal({ directory });
    service.on('guard-event', (code, medium) => guardJournal.record(code, medium));
    if (app.isPackaged) upgradeNotice = new UpgradeNotice({ directory, resources: process.resourcesPath, version: app.getVersion(), freshInstall });
    const send = (channel, ...args) => {
      if (win && !win.isDestroyed()) win.webContents.send(channel, ...args);
    };
    reminders = new NoticeReminders({
      directory, enabled: () => service.preferences.value.notices === 'system',
      onChange: state => send('campus:notice-reminders', state),
      onActivate: showWindow,
    });
    if (origin) announcements = new Announcements({
      directory, preference: () => service.preferences.value.notices,
      fetchNotices: () => online.announcements(),
      onChange: (state, unread) => {
        send('campus:announcements', state);
        if (unread) reminders.update('developer', unread, item => !announcements.knownUpdate(item));
      },
    });
    school = new SchoolNotices(directory, items => {
      send('campus:school', items);
      reminders.update('school', items.filter(item => !item.read));
    });
    service.on('school-announcement', raw => {
      try { school.receive(raw); } catch { service.log('warning', '本次校方公告读取失败，保留上次内容。', false); }
    });
    nativeTheme.on('updated', () => {
      if (quitting || !win || win.isDestroyed()) return;
      applyWindowGlass();
      service.publish();
    });
    service.prepareWelcome(online.participating);
    deviceManager = createDeviceManager(service, {
      read:readManagedDevices, official:openOfficialDevices,
      parent:() => win, visible:isMainWindowVisible, foreground:isMainWindowForeground,
      writable:Boolean(app.isPackaged && windowsObserver && !isolatedData),
      progress:results => {
        if (isMainWindowVisible()) win.webContents.send('campus:device-progress', results);
      },
    });
    service.beforeAutomaticRelease = () => {
      deviceManager.cancel();
      return !deviceManager.busy;
    };
    configureSession(); registerIpc();
    const openedAtLogin = process.argv.includes('--autostart') || (process.platform === 'darwin' && app.getLoginItemSettings().wasOpenedAtLogin);
    createWindow(!openedAtLogin || service.appInfo.needsOnboarding);
    tray = new Tray(iconImage().resize({ width: 20, height: 20 }));
    tray.on('double-click', showWindow);
    let wasConnected = false;
    service.on('snapshot', snapshot => {
      deviceManager.invalidate();
      if (snapshot.connection.status === 'connected' && !tooltipTimer) {
        tooltipTimer = setInterval(() => updateTray(service.snapshot()), 60000);
        tooltipTimer.unref?.();
      } else if (snapshot.connection.status !== 'connected' && tooltipTimer) {
        clearInterval(tooltipTimer);
        tooltipTimer = null;
      }
      roaming?.update();
      if (!snapshot.app.needsOnboarding) {
        online.updateGuard(snapshot);
        announcements?.setScope(snapshot);
        const connected = snapshot.connection.status === 'connected';
        if (connected && !wasConnected) announcements?.networkRestored();
        wasConnected = connected;
      }
      if (win && !win.isDestroyed()) win.webContents.send('campus:snapshot', snapshot);
      updateTray(snapshot);
    });
    startServices = () => {
      reminders.notify = windowsNotifications({ app, Notification }, token => reminders.activate(token));
      reminders.update('school', school.items.filter(item => !item.read), true);
      reminders.setForeground(isMainWindowForeground());
      online.applyParticipation(service.presenceConsent === 'accepted', service.presenceScope);
      announcements?.setWindowState(isMainWindowVisible(), isMainWindowForeground());
      const initialSnapshot = service.snapshot();
      online.updateGuard(initialSnapshot);
      announcements?.setScope(initialSnapshot);
      announcements?.start();
      updateTray(initialSnapshot);
      if (windowsObserver) {
        roaming = createWifiRoaming({
          observer: windowsObserver, policy: () => service.wifiPolicy(),
          report: (phase, target, reason) => service.reportWifi(phase, target, reason),
        });
        service.on('wifi-ready', () => roaming.update(true));
        service.on('wifi-state', () => roaming.update());
        windowsObserver.on('change', () => {
          if (windowsObserver.rows.length) announcements?.networkRestored();
          void service.onNetworkChanged().catch(() => {});
          roaming.update();
        });
        windowsObserver.on('route', () => { void service.onNetworkChanged({ routeOnly: true }).catch(() => {}); });
        service.startBrowserSync();
        windowsObserver.start();
      } else if (!offline) {
        networkWatcher = createNetworkWatcher({ onChange: () => { void service.onNetworkChanged().catch(() => {}); } });
        networkWatcher.start();
      }

      void service.initialize().catch(() => service.log('warning', '启动状态检查未完成，请点击检测网络重试。'));
      powerMonitor.on('suspend', () => { deviceManager.cancel(); service.suspendNetwork?.(); roaming?.update(); online.setSuspended(true); announcements?.suspend(); });
      powerMonitor.on('resume', () => {
        // Wait for the refreshed guard scope before resuming heartbeats.
        online.updateGuard({ connection: { monitoring: false } });
        online.setSuspended(false);
        void announcements?.resume();
        windowsObserver?.refresh();
        void (service.resumeNetwork?.() ?? service.refreshStatus()).then(snapshot => online.updateGuard(snapshot)).catch(() => {});
        roaming?.update(true);
      });
    };
    if (service.appInfo.needsOnboarding) updateTray(service.snapshot());
    else startServices();
  }).catch(() => {
    dialog.showErrorBox('微连 We1Link启动失败', '无法初始化校园网连接工具，请重新安装或检查应用数据目录权限。');
    quitting = true; app.quit();
  });
}
