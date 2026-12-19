'use strict';

const { setTimeout: wait } = require('node:timers/promises');
const { openDeviceList, allowRead, readFailure, refreshList, sameRoute, routeStatus, checkRoutes, loginPath } = require('./device-inspector.cjs');
const { inspectFrame } = require('./device-binding.cjs');
const { matchesLocalDevice } = require('./device-view.cjs');

// Run in the sandboxed list frame. Only the original page's visible single-row
// control may act. Its actual request still has to pass the one-use gate.
function selectOriginal(expected, target, expires) {
  const visible = el => el.getClientRects().length > 0;
  if (Date.now() > expires || Array.from(document.querySelectorAll('input[type=password]')).some(visible)) return false;
  const buttons = Array.from(document.querySelectorAll('input[type=button],input[type=submit],a,button,[role=button]'))
    .filter(el => visible(el) && String(el.value || el.textContent).trim() === '下线');
  if (buttons.length !== expected.length) return false;
  const remaining = new Map(expected.map(row => [row.id,row]));
  let selected;
  for (const button of buttons) {
    if (button.tagName !== 'INPUT' || button.type !== 'button' || button.disabled || button.form) return false;
    const id = button.getAttribute('onclick')?.trim()
      .match(/^(?:return\s+)?[\w$]+\(\s*(['"])([a-f\d]{12,128})\1\s*\)\s*;?\s*$/i)?.[2];
    const known = remaining.get(id);
    if (!known || !remaining.delete(id)) return false;
    let parent = button.parentElement;
    const time = /\b\d\d-\d\d\s+\d\d:\d\d:\d\d\b/g;
    while (parent && parent !== document.body && !parent.textContent.match(time)) parent = parent.parentElement;
    if (!parent || parent === document.body || buttons.filter(b => parent.contains(b)).length !== 1) return false;
    const text = parent.textContent;
    const dates = text.match(time) || [];
    const ips = new Set(text.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g));
    const macs = new Set((text.match(/\b(?:[a-f\d]{2}[:-]?){5}[a-f\d]{2}\b/ig) || [])
      .map(mac => mac.replace(/[:-]/g,'').toLowerCase()));
    if (ips.size !== 1 || !ips.has(known.ip) || macs.size !== 1 || !macs.has(known.mac) ||
        dates.length !== 1 || dates[0].replace(/\s+/g,' ') !== known.startedAt) return false;
    if (id === target) selected = button;
  }
  if (remaining.size || !selected?.isConnected || Date.now() > expires) return false;
  selected.click();
  return true;
}

function createDeviceHandoff(observer, { open = openDeviceList, inspect = inspectFrame, delay = wait } = {}) {
  let active = null;
  let generation = 0;
  function close() {
    generation++;
    const view = active;
    active = null;
    if (!view) return;
    view.gate?.cancel();
    void view.dispose();
  }

  function sameAdapter(scope) {
    const row = scope.adapter;
    const matches = adapter => adapter.index === row.index && adapter.networkId === row.networkId &&
      adapter.type === row.type && adapter.addresses.length === 1 && adapter.addresses[0] === scope.localAddress &&
      (row.type === 'wired' || (row.type === 'wireless' && adapter.ssid === 'WIFI-STU' && row.ssid === adapter.ssid));
    return observer.wireConnected === (row.type === 'wired') && observer.rows.filter(matches).length === 1;
  }

  // The original wired adapter can disappear after unplugging. On a return
  // to wired, insist that the original Wi-Fi is still the same local NIC.
  function eligible(view, scope, valid) {
    if (!view || view !== active || view.state.login || view.redirected || !observer.ready ||
        !scope?.pinned || scope.signal?.aborted !== false || !valid() || !scope.adapter ||
        scope.adapter.type === view.origin.type || !sameAdapter(scope)) return false;
    const row = scope.adapter;
    const { origin } = view;
    if (origin.type === 'wired') return row.type === 'wireless';
    return origin.type === 'wireless' && row.type === 'wired' && observer.rows.some(r =>
      r.type === 'wireless' && r.index === origin.index && r.networkId === origin.networkId &&
      r.ssid === 'WIFI-STU' && r.addresses.length === 1 && r.addresses[0] === origin.ip &&
      matchesLocalDevice({ pinned:true, adapter:r, localAddress:origin.ip }, origin));
  }

  function restrict(view) {
    const settle = (event, completed) => {
      if (event.id === view.requestId && view.finish) view.finish();
      const read = view.readRequest;
      if (read && event.id === read.id) {
        const reason = readFailure(event, completed);
        read.pending = false;
        read.timeout = reason === 'read-timeout';
        read.failed = Boolean(reason);
        if (reason === 'expired') view.state.login = true;
      }
    };
    view.isolated.webRequest.onCompleted(event => settle(event, true));
    view.isolated.webRequest.onErrorOccurred(event => settle(event, false));
    view.isolated.webRequest.onBeforeRequest((request, respond) => {
      let allowed = false;
      try {
        if (view === active && !view.gate && ['mainFrame','subFrame'].includes(request.resourceType) &&
            (request.resourceType !== 'subFrame' || request.url !== view.url)) {
          // A redirect can arrive after the read deadline. Block it even
          // when idle and retire the old view before the next verification.
          view.redirected = true;
          if (loginPath(URL.parse(request.url)?.pathname)) view.state.login = true;
        } else if (view === active && view.permit?.()) {
          if (view.gate) {
            if (request.method === 'POST' && view.frame === view.listFrame()) {
              allowed = view.gate.intercept(request, view.frame).allowed;
              if (allowed) view.requestId = request.id;
            }
          } else if (view.reading && request.method === 'GET' &&
            (request.resourceType === 'subFrame' ? request.url === view.url && Number.isSafeInteger(request.id) :
              ['stylesheet','script','image','font'].includes(request.resourceType))) {
            allowed = allowRead(request, view.state);
            if (allowed && request.resourceType === 'subFrame') {
              view.readRequest = { id:request.id, pending:true };
            }
          }
        }
      } catch {
        view.gate?.cancel();
      }
      respond({ cancel:!allowed });
    });
  }

  return {
    uiRowHandles:true,
    get verified() {
      return { wired:active?.origin.type === 'wireless', wireless:active?.origin.type === 'wired' };
    },
    close,
    async deferRefresh(scope, current) {
      const view = active;
      const live = () => view && view === active && !view.spent && !view.gate && !view.reading &&
        !view.state.login && !view.redirected && observer.ready && current() &&
        sameAdapter(scope) && view.listFrame()?.url === view.url;
      // A virtual default can now be checked by re-enrolling. Only a
      // temporary lookup failure should postpone renewal of the old proof.
      return await checkRoutes(observer,scope,live,{ preflight:true, initial:true }) === 'missing' && live();
    },
    async enroll(scope, { account, current, count, onFailure }) {
      close();
      const revision = generation;
      const live = () => revision === generation && current() && !scope.signal.aborted;
      const row = scope.adapter;
      if (!live() || !scope.pinned || !observer.ready || !Number.isInteger(count) || count < 1 ||
          (row.type !== 'wired' && !(row.type === 'wireless' && row.ssid === 'WIFI-STU'))) return null;
      const sessions = await open({ observer, scope, current:live, account, count, onFailure, preflight:true }, context => {
        const frame = context.listFrame();
        const source = context.original.sessions.filter(r => r.ip === scope.localAddress);
        if (!live() || !frame || source.length !== 1 || !matchesLocalDevice(scope, source[0]) ||
            !context.original.belongsTo(account) || context.original.sessions.length !== count) return false;
        const origin = { ...source[0], type:row.type, index:row.index, networkId:row.networkId };
        const view = { ...context, account, origin, url:frame.url };
        restrict(view);
        active = view;
        return true;
      });
      return live() && active && sessions ? { account, sessions, complete:true } : null;
    },

    async list(scope, valid) {
      const view = active;
      const live = () => eligible(view, scope, valid);
      const manual = reason => ({ status:'manual', reason:view?.state.login ? 'expired' : reason });
      if (!live()) return manual('identity');
      // Keep two reads available for post-dispatch confirmation even if a
      // slow document consumed part of the original eight-read allowance.
      if (view.reading || view.gate || view.state.reads >= (view.spent ? 8 : 6)) return manual('incomplete');
      view.latest = null;
      const frame = view.listFrame();
      if (!frame || frame.url !== view.url) return manual('expired');
      const retry = reason => !view.spent && live() && view.listFrame() === frame && frame.url === view.url
        ? { status:'retry', reason } : manual('incomplete');
      // Chromium can keep displaying the previous document while a GET is
      // pending. Never stack reloads or treat that old document as evidence.
      if (view.readRequest?.pending) return retry('read-timeout');
      if (view.readRequest?.failed && !view.readRequest.timeout) return manual('incomplete');
      view.readRequest = null;
      const route = await routeStatus(observer, scope, live);
      if (route === 'missing') return retry('route');
      if (route !== 'ready' || !live() || view.listFrame() !== frame || frame.url !== view.url) return manual('route');
      view.reading = true;
      view.permit = live;
      try {
        const refreshed = await refreshList(frame, view.listFrame, view.state, () => live() && !view.readRequest?.failed, delay, 1100,
          () => Boolean(view.readRequest?.pending));
        const read = view.readRequest;
        if (read?.failed) return read.timeout && !refreshed ? retry('read-timeout') : manual('incomplete');
        if (!refreshed && (view.state.readTimeout || read?.pending)) return retry('read-timeout');
        if (!read || read.pending || !refreshed || refreshed.url !== view.url) return manual('incomplete');
        view.readRequest = null;
        const fresh = await inspect(refreshed);
        if (!fresh) return manual('incomplete');
        if (!fresh.belongsTo(view.account)) return manual('identity');
        const after = await routeStatus(observer, scope, live);
        if (after === 'missing' && view.original.same(fresh)) return retry('route');
        if (after !== 'ready' || !live() || view.listFrame() !== refreshed || refreshed.url !== view.url) return manual('route');
        view.latest = fresh;
        return { account:view.account, complete:true, sessions:fresh.sessions };
      } finally {
        view.reading = false;
        view.permit = null;
      }
    },

    async releaseOne(scope, id, { valid, account, targetRecord }) {
      const view = active;
      const blocked = { dispatch:'blocked' };
      const live = () => eligible(view, scope, valid) && account === view.account &&
        targetRecord.id === id && id === view.origin.id && targetRecord.ip === view.origin.ip &&
        targetRecord.mac === view.origin.mac && targetRecord.startedAt === view.origin.startedAt;
      if (!live() || view.spent || view.reading || !view.original.same(view.latest) ||
          !await sameRoute(observer, scope, live)) return blocked;
      const frame = view.listFrame();
      if (!frame || frame.url !== view.url || !live()) return blocked;
      const snapshot = await inspect(frame);
      const current = () => live() && frame === view.listFrame() && frame.url === view.url &&
        snapshot?.same(view.latest) && snapshot.same(view.original);
      if (!current() || view.spent) return blocked;
      const gate = snapshot.arm(targetRecord, { original:view.original, account, valid:current });
      if (!gate) return blocked;
      view.spent = true;
      view.frame = frame;
      view.gate = gate;
      view.permit = current;
      try {
        const settled = new Promise(resolve => { view.finish = resolve; });
        const args = [snapshot.sessions, id, Date.now() + 1300].map(value => JSON.stringify(value));
        const code = '(' + selectOriginal.toString() + ')(' + args.join(',') + ')';
        const acted = frame.executeJavaScript(code).then(clicked => {
          if (clicked !== true) gate.cancel();
        }, () => gate.cancel());
        const result = await gate.result;
        // Admission precedes transport completion. Reloading too early could
        // abort the page's own request. A timeout permits reads only.
        if (result.dispatch === 'admitted') await Promise.race([Promise.all([acted, settled]), delay(1100)]);
        return result;
      } finally {
        gate.cancel();
        view.finish = null;
        view.gate = null;
        view.frame = null;
        view.permit = null;
      }
    },
  };
}

module.exports = { createDeviceHandoff, selectOriginal };
