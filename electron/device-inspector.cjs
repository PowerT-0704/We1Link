'use strict';

const { randomUUID } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');
const { defaultProfile } = require('./profiles.cjs');
const { isDeviceEntry, SELF_SERVICE_URL } = require('./device-view.cjs');
const { inspectFrame } = require('./device-binding.cjs');
const { uploadText } = require('./device-request.cjs');
const { bindViewer, restoreDirect } = require('./device-channel.cjs');

const portal = new URL(defaultProfile.homepage);
const devices = new URL(SELF_SERVICE_URL);
const settleSteps = 5;
const settleDelay = 200;
const isList = u => u?.origin === devices.origin && u.pathname.startsWith('/selfservice/') &&
  u.pathname.endsWith('/portal_onlinedevice_list.jsf') && !u.search && !u.hash;
const loginPath = path => /\/login(?:[._/]|$)/i.test(path) || path?.toLowerCase() === '/eportal/index.jsp';

// Electron includes the non-empty string "net::OK" on successful completions.
// An error callback can never attest to a successful read, even with a 200.
function readFailure({ error, statusCode }, completed) {
  if (statusCode === 401 || statusCode === 403) return 'expired';
  if (error === 'net::ERR_TIMED_OUT' || error === 'net::ERR_CONNECTION_TIMED_OUT') return 'read-timeout';
  if (!completed || (error && error !== 'net::OK') || !Number.isInteger(statusCode) ||
      statusCode < 200 || statusCode >= 300) return 'incomplete';
  return null;
}

// Deliberately separate from admission. No dispatch capability is installed
// in this session, even if the site changes the markup or sends a redirect.
function allowRead({ url, method, resourceType, uploadData }, state) {
  const u = URL.parse(url);
  if (!u || u.username || u.password || u.hash || state.login) return false;
  const path = u.pathname.toLowerCase();
  if (![portal.hostname,devices.hostname].includes(u.hostname) || !['http:','https:'].includes(u.protocol) ||
      !['','8080'].includes(u.port) || /logout|offline|unbind|delete|disconnect|kickout/i.test(path)) return false;
  const content = ['stylesheet','script','image','font'].includes(resourceType);
  if (content && method === 'GET') {
    if (u.search && !/^\?(?:(?:v|ver|version|t|_)=)?[\w.-]{1,64}$/i.test(u.search)) return false;
    if (path.startsWith('/eportal/') && (!u.search || /^\?(?:v=)?[\d.]+$/.test(u.search)) &&
        /\.(?:js|css|png|gif|jpe?g|ico|woff2?)$/i.test(path)) return true;
    if (u.origin !== portal.origin && !(state.open && u.origin === devices.origin && path.startsWith('/selfservice/'))) return false;
    return /\.(?:js|css|ico|gif|png|jpe?g|svg|ttf|webp|woff2?)$/i.test(path) ||
      path.includes('/a4j/') || path.includes('/javax.faces.resource/');
  }
  if (u.origin === portal.origin && path === '/eportal/interface.do' && resourceType === 'xhr' &&
      u.searchParams.size === 1 && u.searchParams.has('method') && ['getonlineuserinfo','pageinfo'].includes(
        u.searchParams.get('method').toLowerCase()) && ['GET','POST'].includes(method)) {
    if (uploadData?.length) {
      const body = uploadText(uploadData, 16384);
      if (body === null || /[^\x20-\x7e]/.test(body)) return false;
      const params = new URLSearchParams(body);
      if ([...params.keys()].some(k => !['userIndex','queryString','pageIndex','pageType'].includes(k) ||
          params.getAll(k).length !== 1)) return false;
    }
    if (u.searchParams.get('method').toLowerCase() === 'getonlineuserinfo') state.info = true;
    return true;
  }
  if (method !== 'GET' || !['mainFrame','subFrame'].includes(resourceType)) return false;
  if (loginPath(path)) state.login = true;
  if (u.origin === portal.origin && resourceType === 'mainFrame') {
    return ['/', '/eportal/redirectortosuccess.jsp', '/eportal/success.jsp'].includes(path);
  }
  if (!state.open || u.origin !== devices.origin) return false;
  if (resourceType === 'mainFrame' && !state.entry && isDeviceEntry(u)) {
    state.entry = true;
    return true;
  }
  if (resourceType !== 'subFrame' || !state.entry || !path.startsWith('/selfservice/')) return false;
  if (path.endsWith('/blank_hk.jsf')) return !u.search;
  if (!isList(u) || state.reads >= state.limit) return false;
  state.reads++;
  return true;
}

function visitList() {
  if (Array.from(document.querySelectorAll('input[type=password]')).some(el => el.getClientRects().length)) return 'expired';
  const entries = Array.from(document.querySelectorAll('body *')).filter(el => el.getClientRects().length &&
    /^(?:查看)?在线设备(?:\s*\d+\s*台?)?$/.test(el.innerText?.trim()) &&
    !Array.from(el.children).some(c => /在线设备/.test(c.innerText || '')));
  if (!entries.length) return 'missing';
  if (entries.length !== 1 || entries[0].closest('form')) return false;
  entries[0].click();
  return true;
}

function matchesRoute(route, scope) {
  return route && route.index === scope.adapter.index && route.type === scope.adapter.type &&
    route.networkId === scope.adapter.networkId && route.addresses?.length === 1 && route.addresses[0] === scope.localAddress &&
    (route.type !== 'wireless' || route.ssid === 'WIFI-STU');
}

// Only a manual viewer or the read-only enrolment phase may request a
// source-bound channel. A missing or different physical route never qualifies.
async function checkRoutes(observer, scope, current, { viewer, preflight, bound, initial, retry, stage, report } = {}) {
  const endpoints = [['portal',portal.hostname],['devices',devices.hostname]];
  const detailed = viewer || preflight;
  let virtual = false;
  for (const pinned of [false,true]) {
    if (pinned && !virtual && !bound) break;
    if (pinned && (scope.adapter.addresses?.length !== 1 || scope.adapter.addresses[0] !== scope.localAddress ||
        (scope.adapter.type === 'wireless' && !scope.adapter.savedProfile))) return 'mismatch';
    for (const [entry,host] of endpoints) {
      for (let attempt = 0; ; attempt++) {
        if (!current()) return 'mismatch';
        const start = Date.now();
        const result = detailed && observer.routeDetail
          ? await observer.routeDetail(host, pinned ? scope.adapter.index : undefined)
          : { row:await observer.route(host), reason:'missing' };
        if (!current()) return 'mismatch';
        if (matchesRoute(result.row, scope) && (!pinned || result.row.type !== 'wireless' || result.row.savedProfile)) break;
        const reason = result.row !== null ? 'mismatch' : result.reason;
        report?.({ stage, entry, reason, ms:Date.now() - start, pinned });
        if (reason === 'virtual' && !pinned && detailed && scope.pinned && (initial || bound)) {
          virtual = true;
          break;
        }
        if (reason === 'mismatch' || reason === 'stale' || reason === 'virtual') return 'mismatch';
        if (!retry || attempt || !['missing','timeout','busy'].includes(reason)) return 'missing';
        await wait(200);
      }
    }
  }
  return initial && virtual ? 'bind' : 'ready';
}

async function routeStatus(observer, scope, current) {
  return checkRoutes(observer, scope, current);
}

async function sameRoute(observer, scope, current) {
  return await routeStatus(observer, scope, current) === 'ready';
}

// Sample the same navigation for one extra second (two during enrolment). A completed GET
// can precede Chromium's document commit. No polling pass can start a GET.
async function readyList(listFrame, state, live, delay, pending, previous) {
  state.readTimeout = false;
  const stamp = "Array.from(document.querySelectorAll('input[type=password]')).some(el => el.getClientRects().length)" +
    " ? false : document.readyState === 'complete' ? performance.timeOrigin : null";
  const steps = state.enrolling ? settleSteps * 2 : settleSteps;
  for (let step = 0; step <= steps; step++) {
    if (step) await delay(settleDelay);
    if (!live() || state.login) return null;
    if (pending()) continue;
    const frame = listFrame();
    if (!frame || state.reads !== state.limit) return null;
    const time = await frame.executeJavaScript(stamp);
    if (time === false) state.login = true;
    if (!live() || state.login || listFrame() !== frame) return null;
    if (time === null) continue;
    if (!Number.isFinite(time)) return null;
    if (previous === undefined || time > previous) return { frame, time };
    // A stale, completed document is never a retryable timeout.
    if (time < previous || step === steps) return null;
  }
  state.readTimeout = true;
  return null;
}

// A subframe request is counted before it completes. Never treat the same
// document as independent evidence when a reload stalls or is cancelled.
async function refreshList(frame, listFrame, state, live, delay = wait, ms = 1100, pending = () => false) {
  const previous = await readyList(listFrame, state, live, delay, pending);
  if (!previous || previous.frame !== frame || !live() || listFrame() !== frame) return null;
  state.limit = state.reads + 1;
  if (!frame.reload()) return null;
  await delay(ms);
  const next = await readyList(listFrame, state, live, delay, pending, previous.time);
  return next?.frame ?? null;
}

// Called once for an already authenticated, pinned adapter. Re-enter by the
// public success-page UI, never by replaying a URL from another web session.
async function readDeviceList(options) {
  return openDeviceList(options);
}

// The ordinary inspector closes after the second read. A retained view is
// exclusive to its caller. A user view never borrows the handoff window.
async function openDeviceList({ observer, scope, current, account, count, diagnostic, onFailure, onRoute, preflight }, retain, viewer) {
  const { BrowserWindow, session } = require('electron');
  const state = { reads:0, limit:1 };
  const enrolling = preflight === true && typeof retain === 'function' && !viewer;
  if (enrolling) state.enrolling = true;
  const windows = [];
  let listing, isolated, closed = false, timer, retained = false, sessions, failure;
  const pending = new Set();
  const fail = reason => { failure ??= reason; return null; };
  const live = () => !closed && !state.login && !failure && (retained || (!scope.signal.aborted && current() === true));
  let disconnect, useBound = false;
  const verify = async (stage, valid, retry = false) => checkRoutes(observer,scope,valid,{
    viewer:Boolean(viewer), preflight:enrolling, bound:useBound, initial:stage === 'start', retry, stage, report:onRoute,
  });
  const routed = async stage => {
    const status = await verify(stage,live,Boolean(viewer) || enrolling);
    if (status === 'bind') {
      useBound = true;
      return true;
    }
    return status === 'ready' || fail(status === 'missing' ? 'route' : 'route-mismatch');
  };
  const settled = (event, completed) => {
    if (!pending.delete(event.id)) return;
    const reason = readFailure(event, completed);
    if (reason === 'expired') state.login = true;
    else if (reason) fail(reason);
  };
  function close() {
    if (closed) return;
    closed = true;
    disconnect?.();
    for (const w of windows) if (!w.isDestroyed()) w.destroy();
  }
  async function dispose() {
    close();
    if (isolated) {
      isolated.webRequest.onBeforeRequest((_details, respond) => respond({ cancel:true }));
      isolated.webRequest.onCompleted(null);
      isolated.webRequest.onErrorOccurred(null);
      await Promise.all([isolated.closeAllConnections(), isolated.clearStorageData()])
        .catch(() => { state.cleanupFailed = true; });
    }
  }
  function view() {
    const w = new BrowserWindow({ show:false, width:1340, height:920, webPreferences:{
      sandbox:true, nodeIntegration:false, contextIsolation:true, devTools:false, backgroundThrottling:false,
      webSecurity:true, disableDialogs:viewer?.official !== true, session:isolated,
    } });
    windows.push(w);
    if (viewer?.official) {
      w.setMenu(null);
      w.setTitle('校方在线设备 · 微连');
      w.on('page-title-updated', event => event.preventDefault());
    }
    w.webContents.setWindowOpenHandler(({ url }) => {
      if (!retained && live() && state.open && !listing && !state.entry && isDeviceEntry(URL.parse(url))) {
        listing = view();
        void listing.loadURL(url, { httpReferrer:portal.origin + '/' }).catch(close);
      }
      return { action:'deny' };
    });
    w.webContents.on('will-attach-webview', event => event.preventDefault());
    return w;
  }
  async function load() {
    if (!live() || !scope.pinned || !['wired','wireless'].includes(scope.adapter.type) ||
        (scope.adapter.type === 'wireless' && scope.adapter.ssid !== 'WIFI-STU') || !await routed('start')) return null;
    isolated = session.fromPartition('device-read-' + randomUUID(), { cache:false });
    isolated.setPermissionCheckHandler(() => false);
    isolated.setPermissionRequestHandler((_wc,_p,response) => response(false));
    isolated.on('will-download', event => event.preventDefault());
    isolated.webRequest.onCompleted(event => settled(event, true));
    isolated.webRequest.onErrorOccurred(event => settled(event, false));
    isolated.webRequest.onBeforeRequest((details, respond) => {
      let permitted = false;
      try { permitted = live() && allowRead(details, state); } catch { close(); }
      // Navigation can cancel an auxiliary blank frame. Its lifetime says
      // nothing about the owner or the actual list navigation.
      if (permitted && Number.isSafeInteger(details.id)) {
        const url = URL.parse(details.url);
        if ((details.resourceType === 'xhr' && url.searchParams.get('method')?.toLowerCase() === 'getonlineuserinfo') ||
            (details.resourceType === 'mainFrame' && isDeviceEntry(url)) ||
            (details.resourceType === 'subFrame' && isList(url))) pending.add(details.id);
      }
      respond({ cancel:!permitted });
    });
    if (useBound) {
      try {
        disconnect = await bindViewer(isolated,scope.localAddress,
          () => live() && !scope.signal.aborted && current() === true);
      } catch { return fail('route-bind'); }
      if (!live()) { disconnect(); return null; }
    } else await isolated.setProxy({ mode:'direct' });
    if (!live()) return null;
    const home = view();
    await home.loadURL(portal.href).catch(() => false);
    // A completed overview and a unique control can be ready well before
    // the old fixed delay. Only a missing control may be sampled again.
    for (const early of [true, false]) {
      await wait(early ? 600 : 1700);
      if (!live()) return null;
      if (early && (!state.info || pending.size)) continue;
      for (let step = 0; live() && pending.size && step < settleSteps; step++) await wait(settleDelay);
      if (pending.size) return fail('read-timeout');
      if (!live() || !state.info) return null;
      const success = URL.parse(home.webContents.getURL());
      if (success?.origin !== portal.origin || success.pathname.toLowerCase() !== '/eportal/success.jsp' ||
          !await routed('portal')) return null;
      state.open = true;
      const visited = await home.webContents.executeJavaScriptInIsolatedWorld(1001,[{ code:'(' + visitList.toString() + ')()' }]);
      if (visited === 'expired') return fail('expired');
      if (early && visited === 'missing' && !state.entry && !listing) {
        state.open = false;
        continue;
      }
      if (visited !== true || !live()) return null;
      state.visited = true;
      break;
    }
    const listFrame = () => {
      if (!live() || !state.entry || state.reads !== state.limit || (listing || home).isDestroyed()) return null;
      const wc = (listing || home).webContents;
      if (!isDeviceEntry(URL.parse(wc.getURL()))) return null;
      const frames = wc.mainFrame.frames.filter(frame => isList(URL.parse(frame.url)));
      return frames.length === 1 ? frames[0] : null;
    };
    const reading = () => pending.size > 0;
    await wait(1200);
    if (!live()) return null;
    const earlyFrame = !reading() && listFrame();
    if (!earlyFrame || !await earlyFrame.executeJavaScript("document.readyState === 'complete'")) await wait(1400);
    const frame = (await readyList(listFrame, state, live, wait, reading))?.frame;
    state.found = Boolean(frame);
    if (!frame || !await routed('list')) return null;
    const a = await inspectFrame(frame, undefined, diagnostic);
    state.bound = Boolean(a);
    if (!a || !live() || listFrame() !== frame) return null;
    const refreshed = await refreshList(frame, listFrame, state, live, wait, 1700, reading);
    if (!refreshed || !await routed('reload')) return null;
    const b = await inspectFrame(refreshed, undefined, diagnostic);
    if (!b || !live() || listFrame() !== refreshed) return null;
    // Only a post-submission read may recognise a delayed summary or the
    // target disappearing between reads. Discard the view in either case.
    if (!a.same(b) || a.sessions.length !== count) {
      if (viewer?.canRecheck && a.belongsTo(account) && b.belongsTo(account) &&
          viewer.canRecheck(a.sessions,b.sessions,count)) return fail('updating');
      if (!a.same(b)) return fail('peers');
    }
    if (!await routed('confirm')) return null;
    state.stable = true;
    state.ownerMatched = a.belongsTo(account);
    state.countMatched = a.sessions.length === count;
    if (!state.ownerMatched) return fail('identity');
    if (!state.countMatched) return fail('peers');
    if (!live()) return null;
    if (retain) {
      // Block all idle traffic. The next network may be a different NIC.
      isolated.webRequest.onBeforeRequest((_details, respond) => respond({ cancel:true }));
      if (listing && !home.isDestroyed()) home.destroy();
      if (enrolling) {
        delete state.enrolling;
        if (useBound) {
          // Keep the two verified documents, never the old NIC's sockets or
          // permits. No traffic is admitted until the new route passes its
          // own direct checks in device-handoff.
          disconnect();
          disconnect = undefined;
          try {
            if (!await restoreDirect(isolated,live)) return fail('route-bind');
          } catch { return fail('route-bind'); }
          if (!await routed('confirm')) return null;
        }
      }
      if (!live() || listFrame() !== refreshed) return null;
      retained = retain({ original:a, listFrame, isolated, state, dispose,
        ...(viewer ? { latest:b, window:listing || home,
          verifyRoute:async valid => await verify('action',valid) === 'ready' } : {}) }) === true;
      if (!retained) return fail('identity');
    }
    return a.sessions;
  }
  scope.signal.addEventListener('abort', close, { once:true });
  try {
    sessions = await Promise.race([load(), new Promise(resolve => {
      timer = setTimeout(() => { close(); resolve(fail('read-timeout')); }, 15000);
    })]);
    return sessions;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    scope.signal.removeEventListener('abort', close);
    // Closing the isolated window can itself abort a pending GET.
    const reason = state.login ? 'expired' : failure ??
      (state.readTimeout ? pending.size ? 'read-timeout' : 'loading' : 'incomplete');
    if (!retained) await dispose();
    if (!sessions) onFailure?.(scope.signal.aborted || !current() ? 'cancelled' : reason);
    diagnostic?.({ ...state });
  }
}

module.exports = { allowRead, readFailure, readDeviceList, openDeviceList, refreshList, sameRoute, routeStatus, checkRoutes, loginPath };
