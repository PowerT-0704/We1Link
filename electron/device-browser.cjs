'use strict';

const { openDeviceList, allowRead, loginPath } = require('./device-inspector.cjs');
const { matchesLocalDevice, SELF_SERVICE_URL } = require('./device-view.cjs');
const { inspectFrame } = require('./device-binding.cjs');
const { uploadText } = require('./device-request.cjs');

const origin = new URL(SELF_SERVICE_URL).origin;
const hasLogin = "Array.from(document.querySelectorAll('input[type=password]')).some(el => el.getClientRects().length)";

// Each call starts at the school homepage in its own temporary partition.
// Keep browser objects and both full bindings in the main process only.
async function acquire(options, official) {
  const { observer, scope, account, count, current, onFailure, parent } = options;
  const active = () => {
    try {
      return observer.ready && scope.pinned && !scope.signal.aborted && !parent?.isDestroyed() && current() === true;
    } catch { return false; }
  };
  if (!active() || !Number.isInteger(count) || count < 1 || count > 32 ||
      typeof account !== 'string' || !/^\d{4,24}@(ct|cm|cu)$/i.test(account)) {
    onFailure?.('identity');
    return null;
  }
  let view;
  const sessions = await openDeviceList({ observer, scope, account, count, current:active, onFailure,
    onRoute:options.onRoute }, context => {
    const { original, latest } = context;
    const frame = context.listFrame();
    const locals = latest.sessions.filter(row => row.ip === scope.localAddress);
    if (!active() || !frame || frame.detached || !latest.belongsTo(account) || !original.same(latest) ||
        latest.sessions.length !== count || locals.length !== 1 || !matchesLocalDevice(scope, locals[0])) return false;
    view = { ...context, frame, url:frame.url, local:locals[0] };
    return true;
  }, { official, canRecheck:options.canRecheck });
  if (!sessions || !view) return null;

  const { window, frame, url, isolated, state, original, latest, local } = view;
  let disposed = false, finish, watch;
  const closed = new Promise(resolve => { finish = resolve; });
  const valid = () => {
    try {
      return !disposed && active() && !state.login && !window.isDestroyed() && !frame.detached &&
        frame.url === url && view.listFrame() === frame && matchesLocalDevice(scope, local);
    } catch { return false; }
  };
  const listFrame = () => valid() ? frame : null;
  const dispose = () => {
    if (disposed) return closed;
    disposed = true;
    clearInterval(watch);
    parent?.off('closed', dispose);
    scope.signal.removeEventListener('abort', dispose);
    void view.dispose().then(finish, () => { state.cleanupFailed = true; finish(); });
    return closed;
  };
  if (!valid()) {
    await dispose();
    onFailure?.('cancelled');
    return null;
  }
  scope.signal.addEventListener('abort', dispose, { once:true });
  parent?.once('closed', dispose);
  window.once('closed', dispose);
  window.webContents.once('render-process-gone', dispose);
  if (!official) {
    // openDeviceList has already blocked all traffic. Only the caller's
    // separately confirmed one-shot gate can temporarily replace that rule.
    return { original, latest, sessions, isolated, state, listFrame, valid, dispose, closed, verifyRoute:view.verifyRoute };
  }
  const routed = async () => valid() && await view.verifyRoute(valid) && valid();
  try {
    if (!await routed()) {
      await dispose();
      onFailure?.('route');
      return null;
    }
    showOfficial({ window, isolated, original, latest, frame, account, parent, state, local, observer,
      valid, routed, dispose, canManage:options.canManage,
      verifyOfficial:options.verifyOfficial, onAdmitted:options.onAdmitted });
    let checking = false;
    watch = setInterval(async () => {
      if (checking) return;
      checking = true;
      try {
        if (!await routed() || await window.webContents.mainFrame.executeJavaScript(hasLogin) ||
            await frame.executeJavaScript(hasLogin) || !valid()) dispose();
      }
      catch { dispose(); }
      finally { checking = false; }
    }, 3000);
    watch.unref();
    return { valid, dispose, closed };
  } catch {
    await dispose();
    onFailure?.('window');
    return null;
  }
}

// The page generates its own request. Never invoke a management control,
// manufacture a request or replay it. Match a real focused button and require
// a separate native confirmation before admitting the single reviewed action.
async function confirmAction(request, view) {
  const { window, frame, valid, routed, local, original, latest, account, canManage, observer, verifyOfficial } = view;
  const body = uploadText(request.uploadData);
  const values = body && [...new URLSearchParams(body).values()];
  if (!values || values.length !== 1) return false;
  const target = latest.sessions.find(row => values[0] === account.split('@')[0] + ':' + row.ip);
  const eligible = () => valid() && target && target.ip !== local.ip && target.mac !== local.mac &&
    canManage?.(target) === true;
  if (!eligible()) return false;
  const focused = await frame.executeJavaScript(
    "document.activeElement?.type === 'button' && document.activeElement.getAttribute('onclick')");
  const clicked = typeof focused === 'string' &&
    focused.trim().match(/^(?:return\s+)?[\w$]+\(\s*(['"])([a-f\d]{12,128})\1\s*\)\s*;?\s*$/i);
  if (!clicked || clicked[2] !== target.id || !eligible() || !await routed()) return false;
  const { dialog } = require('electron');
  const { response } = await dialog.showMessageBox(window, {
    type:'question', title:'校方在线设备', message:'确认通过校方页面下线这台设备？',
    detail:'设备地址 ' + target.ip + '　上线时间 ' + target.startedAt + '\n该设备的校园网连接将中断，不会解除无感认证。',
    buttons:['取消','确认下线'], defaultId:0, cancelId:0, noLink:true,
  });
  if (response !== 1) return false;
  // A page may have stayed open while a session disappeared or an address
  // was reused. Its DOM alone cannot confirm the current server roster.
  if (!eligible() || !await routed() || await verifyOfficial?.(latest.sessions) !== true) return false;
  const macs = await observer.localMacs();
  if (!macs?.includes(local.mac) || macs.includes(target.mac) || !eligible()) return false;
  const snapshot = await inspectFrame(frame);
  if (!eligible() || !snapshot?.same(latest) || !snapshot.same(original) || !await routed() || !eligible()) return false;
  const gate = snapshot.arm(target, { original, account, valid:eligible });
  if (!gate?.intercept(request, frame).allowed) return false;
  view.onAdmitted(target);
  return true;
}

function showOfficial(view) {
  const { window, parent, isolated, frame, state, valid, dispose } = view;
  const wc = window.webContents;
  let gesture = 0, pending = false, submitted;
  const foreground = () => valid() && window.isVisible() && window.isFocused();
  wc.on('before-mouse-event', (_event, mouse) => {
    if (mouse.type === 'mouseUp' && mouse.button === 'left' && foreground()) gesture = Date.now();
  });
  wc.on('before-input-event', (_event, key) => {
    if (key.type === 'keyDown' && !key.isAutoRepeat && ['Enter',' '].includes(key.key) && foreground()) gesture = Date.now();
  });
  const settled = event => {
    if (event.statusCode === 401 || event.statusCode === 403 ||
        (submitted !== undefined && submitted === event.id)) dispose();
  };
  isolated.webRequest.onCompleted(settled);
  isolated.webRequest.onErrorOccurred(settled);
  isolated.webRequest.onBeforeRequest((request, respond) => {
    const url = URL.parse(request.url);
    const navigation = ['mainFrame','subFrame'].includes(request.resourceType);
    if (!valid() || navigation || !url || url.origin !== origin || url.username || url.password || url.hash ||
        !url.pathname.startsWith('/selfservice/') || loginPath(url.pathname)) {
      respond({ cancel:true });
      if (!valid() || navigation || loginPath(url?.pathname)) dispose();
      return;
    }
    if (request.method === 'GET' && ['script','stylesheet','image','font'].includes(request.resourceType)) {
      respond({ cancel:!allowRead(request, state) });
      return;
    }
    if (pending || submitted !== undefined || request.method !== 'POST' || request.resourceType !== 'xhr' ||
        !Number.isSafeInteger(request.id) || request.frame !== frame || request.redirected ||
        !foreground() || !gesture || Date.now() - gesture > 10000 || typeof view.onAdmitted !== 'function') {
      respond({ cancel:true });
      return;
    }
    pending = true;
    gesture = 0;
    void confirmAction(request, view).then(allowed => {
      pending = false;
      if (allowed && valid()) submitted = request.id;
      respond({ cancel:submitted !== request.id });
      if (!valid()) dispose();
    }, () => { respond({ cancel:true }); dispose(); });
  });
  if (parent) window.setParentWindow(parent);
  wc.navigationHistory.clear();
  window.show();
}

const readManagedDevices = options => acquire(options, false);
const openOfficialDevices = options => acquire(options, true);
module.exports = { readManagedDevices, openOfficialDevices };
