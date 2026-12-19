'use strict';

const { randomUUID, createHash } = require('node:crypto');
const { isIPv4 } = require('node:net');
const { networkInterfaces } = require('node:os');
const { setTimeout: delay } = require('node:timers/promises');
const { matchesLocalDevice } = require('./device-view.cjs');
const { inspectFrame } = require('./device-binding.cjs');
const { selectOriginal } = require('./device-handoff.cjs');
const { sameRoute } = require('./device-inspector.cjs');

const stale = '会话或设备名单已变化，请刷新后重新选择。';
const identity = '无法核实当前账号和本机连接，请在认证页核对后刷新。';
const unavailable = '校方设备名单暂时无法读取，请稍后刷新或打开认证页。';
const limitations = {
  expired:'设备管理授权已失效，请打开认证页重新核实。', identity, peers:stale, cancelled:stale,
  route:'设备管理路由尚未就绪，请稍后刷新。', 'route-mismatch':'请确认校园网和设备管理使用同一张网卡。',
  'route-bind':'未能通过已认证的校园网卡访问设备页，请检查校园网连接后重试。',
  window:'校方管理窗口未能打开，请关闭窗口后重试。',
  'read-timeout':'读取设备名单超时，请稍后刷新。', loading:'校方设备页加载未完成，请重试。', incomplete:unavailable,
};
const routeFailures = {
  timeout:'路由查询超时', busy:'路由查询繁忙', stale:'网卡信息已变化',
  missing:'暂时没有可用路由', mismatch:'与已认证的网卡不一致', virtual:'系统选用了虚拟网卡',
};
const stages = { start:'打开窗口', portal:'认证页', list:'读取名单', reload:'复查名单', confirm:'核实身份', action:'操作前核验' };
function failureMessage(ctx) {
  const route = ctx.route;
  if (!route || !['route','route-mismatch'].includes(ctx.failure)) return limitations[ctx.failure] || unavailable;
  const action = ctx.failure === 'route-mismatch' ? '请核对当前校园网连接后重试。' : '请稍后重试。';
  return route + '，' + action;
}
class DeviceError extends Error {}
function requireState(valid, message = stale) {
  if (!valid) throw new DeviceError(message);
}
const normalize = mac => String(mac || '').replace(/[:-]/g, '').toLowerCase();
const unicast = mac => /^[0-9a-f]{12}$/.test(mac) && mac !== '000000000000' && !(parseInt(mac.slice(0, 2),16) & 1);
const same = (a,b) => a.ip === b.ip && a.mac === b.mac && a.startedAt === b.startedAt;
// The school rotates its DOM handles after a change. Only compare handles
// inside a single, independently verified page, never between page loads.
const unchanged = (a,b) => a.length === b.length && a.every(row => b.some(peer => same(row,peer)));
const fingerprint = (account,row) => createHash('sha256').update([account,row.ip,row.mac,row.startedAt].join('|')).digest('hex');
const networkKey = scope => JSON.stringify([scope.adapter.index,scope.adapter.type,scope.adapter.networkId,
  scope.adapter.ssid,scope.adapter.savedProfile,scope.localAddress]);

// The normal school button generates the request. Only a matching one-use
// admission on this exact frame may reach the network. Transport completion
// alone cannot confirm removal. The caller must re-read the entire roster.
async function dispatchOne(view, row, { scope, observer, current, account, admitted }, inspect = inspectFrame) {
  const frame = view.listFrame();
  const live = () => current() && view.valid() && frame && !frame.detached && view.listFrame() === frame;
  if (!live() || !await (view.verifyRoute ? view.verifyRoute(live) : sameRoute(observer, scope, live))) return false;
  const fresh = await inspect(frame);
  if (!live() || !fresh?.same(view.latest) || !fresh.same(view.original)) return false;
  const gate = fresh.arm(row, { original:view.original, account, valid:live });
  if (!gate) return false;
  const request = view.isolated.webRequest;
  let requestId, finish;
  const settled = new Promise(resolve => { finish = resolve; });
  const done = event => { if (requestId !== undefined && event.id === requestId) finish(); };
  try {
    request.onCompleted(done);
    request.onErrorOccurred(done);
    request.onBeforeRequest((details, reply) => {
      let allow = false;
      try {
        if (details.method === 'POST' && live() && gate.intercept(details,frame).allowed) {
          requestId = details.id;
          admitted();
          allow = true;
        }
      } catch { gate.cancel(); }
      reply({ cancel:!allow });
    });
    const args = [fresh.sessions, row.id, Date.now() + 1300].map(value => JSON.stringify(value));
    const click = frame.executeJavaScript('(' + selectOriginal.toString() + ')(' + args.join(',') + ')')
      .then(ok => { if (ok !== true) gate.cancel(); }, () => gate.cancel());
    if ((await gate.result).dispatch !== 'admitted') return false;
    await Promise.race([Promise.all([click,settled]), delay(1800)]);
    return true;
  } finally {
    gate.cancel();
    request.onBeforeRequest((_event,reply) => reply({ cancel:true }));
    request.onCompleted(null);
    request.onErrorOccurred(null);
  }
}

function createDeviceManager(service, {
  read, official, parent, visible, foreground, progress, writable, now = Date.now,
  dispatch = dispatchOne, interfaces = networkInterfaces, wait = delay,
}) {
  let active, running;
  const spent = new Set();
  const observer = service.network?.observer;
  function cancel() {
    const ctx = active;
    active = null;
    if (!ctx) return;
    clearTimeout(ctx.timer);
    ctx.scope.signal.removeEventListener('abort', cancel);
    if (ctx.window) void ctx.window.dispose();
  }
  function current(ctx) {
    return active === ctx && observer?.ready && !ctx.scope.signal.aborted && !service.disposed && !service.suspended &&
      visible() && !service.handoff?.wait && !service.handoff?.target && !service.releaseProbe &&
      service.network?.current?.signal === ctx.scope.signal && service.network.usable(ctx.scope) &&
      networkKey(service.network.current) === ctx.network && networkKey(ctx.scope) === ctx.network &&
      !service.portalChanged(ctx.scope) && service.currentPortalOverview() === ctx.entry &&
      service.currentAccount().username.toLowerCase() === ctx.account;
  }
  function begin(id) {
    requireState(!running && !active?.window && foreground(), '请在连接概览中完成当前操作。');
    cancel();
    const entry = service.currentPortalOverview();
    const scope = service.network?.current;
    requireState(Number.isSafeInteger(id) && entry?.id === id && scope?.pinned && scope.signal === entry.signal);
    const account = String(entry.username).toLowerCase();
    const row = scope.adapter;
    requireState(/^\d{4,24}@(ct|cm|cu)$/.test(account) && (row.type === 'wired' ||
      (row.type === 'wireless' && row.ssid === 'WIFI-STU' && row.savedProfile && row.label === row.ssid)),
    '当前接入方式尚未核实设备管理权限，请从认证页查看。');
    const ctx = { id, scope, entry, account, network:networkKey(scope), token:randomUUID(), macs:new Set(), ips:new Set() };
    active = ctx;
    if (!current(ctx)) { cancel(); throw new DeviceError(stale); }
    scope.signal.addEventListener('abort', cancel, { once:true });
    ctx.timer = setTimeout(cancel, 5 * 60 * 1000);
    ctx.timer.unref?.();
    return ctx;
  }
  function protect(ctx) {
    const rows = Object.values(interfaces()).flat().filter(row => !row.internal);
    for (const row of rows) {
      if (isIPv4(row.address)) ctx.ips.add(row.address);
      if (unicast(normalize(row.mac))) ctx.macs.add(normalize(row.mac));
    }
    for (const adapter of observer.rows) for (const ip of adapter.addresses) ctx.ips.add(ip);
    return rows;
  }
  function local(ctx,row) {
    return ctx.macs.has(row.mac) || ctx.ips.has(row.ip);
  }
  async function inventory() {
    const adapters = await observer.localInterfaces?.();
    if (adapters) return { adapters, macs:adapters.map(adapter => adapter.mac) };
    return { adapters:[], macs:await observer.localMacs() };
  }
  // This labels a physical interface, not an active link. An IP alone protects
  // the row but cannot identify its medium. Never use this label to authorize.
  function localMedium(ctx,row,sources) {
    if (!row.local) return null;
    const types = new Set(ctx.adapters.filter(adapter => adapter.mac === row.mac).map(adapter => adapter.type));
    const matches = sources.filter(source => source.address === row.ip);
    if (matches.length > 1 || (matches.length && normalize(matches[0].mac) !== row.mac)) return null;
    if (matches.length && row.ip === ctx.scope.localAddress) types.add(ctx.scope.adapter.type);
    for (const adapter of observer.rows) {
      if ((matches.length || types.size) && adapter.addresses.includes(row.ip)) types.add(adapter.type);
    }
    const [type] = types;
    return types.size === 1 && (type === 'wired' || type === 'wireless') ? type : null;
  }
  function eligible(ctx,row) {
    return writable && ctx.identified && unicast(row.mac) && !local(ctx,row) &&
      !spent.has(fingerprint(ctx.account,row));
  }
  function admitted(ctx,row) {
    ctx.rosterChanged = true;
    spent.add(fingerprint(ctx.account,row));
  }
  async function options(ctx) {
    requireState(current(ctx));
    ctx.failure = null;
    ctx.route = null;
    let [overview, { macs, adapters }] = await Promise.all([
      service.getPortalOverview(ctx.id,true), inventory(),
    ]);
    // The first online overview can precede the device card. Retry only
    // the read, never a mismatched identity or a management action.
    if (current(ctx) && (!overview?.account || overview.deviceCount === null) &&
        (!overview?.account || overview.account === ctx.account)) {
      await wait(1600);
      requireState(current(ctx));
      overview = await service.getPortalOverview(ctx.id,true);
    }
    requireState(current(ctx));
    requireState(overview?.status === 'ready', unavailable);
    requireState(overview.account === ctx.account && overview.localAddress === ctx.scope.localAddress, identity);
    const count = overview.deviceCount;
    requireState(Number.isInteger(count) && count >= 0 && count <= 32, unavailable);
    protect(ctx);
    ctx.adapters = adapters;
    if (macs) for (const mac of macs) ctx.macs.add(mac);
    const source = Object.values(interfaces()).flat().filter(r => !r.internal && r.address === ctx.scope.localAddress);
    ctx.identified = source.length === 1 && Boolean(macs?.includes(normalize(source[0].mac)));
    return {
      observer, scope:ctx.scope, account:ctx.account, count, parent:parent(), current:() => current(ctx),
      onRoute:({ stage, entry, reason, ms, pinned }) => {
        if (!current(ctx) || !Object.hasOwn(routeFailures,reason) || !Object.hasOwn(stages,stage)) return;
        ctx.route = (entry === 'portal' ? '认证入口' : '设备入口') + routeFailures[reason];
        if (reason === 'virtual') {
          if (ctx.virtual) return;
          ctx.virtual = true;
        }
        service.emit?.('guard-event','device-route-' + reason,ctx.scope.adapter.type);
        service.log?.(reason === 'virtual' ? 'info' : 'warning',
          stages[stage] + ' · ' + ctx.route + (pinned ? '（指定校园网卡）' : '') + ' · ' + ms + ' 毫秒', false);
      },
      onFailure:reason => {
        ctx.failure = reason;
        if (current(ctx) && reason !== 'cancelled') {
          service.emit?.('guard-event',reason === 'route-bind' ? 'device-route-bind' : 'device-read-failed',ctx.scope.adapter.type);
          service.log?.('warning', failureMessage(ctx), false);
        }
      },
      onAdmitted:row => admitted(ctx,row),
      verifyOfficial:expected => withList(ctx, rows => unchanged(rows,expected)),
      canManage:row => {
        if (!current(ctx)) return false;
        protect(ctx);
        return eligible(ctx,row);
      },
    };
  }

  async function withList(ctx, fn, canRecheck) {
    const opts = await options(ctx);
    if (!opts.count) return fn([],null);
    if (canRecheck) opts.canRecheck = canRecheck;
    const view = await read(opts);
    try {
      requireState(current(ctx));
      requireState(view?.valid() && view.original.same(view.latest) && view.latest.belongsTo(ctx.account),
        failureMessage(ctx));
      const rows = view.latest.sessions;
      requireState(rows.length === opts.count && rows.every(row => isIPv4(row.ip) && unicast(row.mac)) &&
        rows.filter(row => matchesLocalDevice(ctx.scope,row,interfaces)).length === 1, identity);
      const sources = protect(ctx);
      return await fn(rows,view,sources);
    } finally {
      if (view) await view.dispose();
    }
  }
  // A request admitted by the school page can finish after its window
  // closes. Reopen the page independently even if dispatch or cleanup threw.
  // Never pass a write callback to either of these reads.
  async function verifyRemoval(ctx, expected, rest) {
    const canRecheck = (first,second,count) =>
      (count === expected.length || count === rest.length) &&
      (unchanged(first,expected) || unchanged(first,rest)) &&
      (unchanged(second,rest) || (unchanged(first,expected) && unchanged(second,expected)));
    for (let attempt = 0; attempt < 2 && current(ctx); attempt++) {
      if (attempt) await wait(1200);
      if (!current(ctx)) return false;
      // getPortalOverview joins a pending read, possibly started before
      // admission. Drain it so the next overview is actually fresh.
      if (ctx.entry.pending) await ctx.entry.pending;
      if (!current(ctx)) return false;
      try {
        const after = await withList(ctx, rows => rows, canRecheck);
        if (!current(ctx) || !ctx.identified) return false;
        if (unchanged(after,rest)) return true;
        if (!unchanged(after,expected)) return false;
      } catch (error) {
        if (!(error instanceof DeviceError) ||
            !['updating','loading','read-timeout','incomplete'].includes(ctx.failure)) return false;
      }
    }
    return false;
  }
  async function exclusive(ctx, action) {
    requireState(!running && ctx && current(ctx), '请刷新设备列表后重试。');
    running = ctx;
    try { return await action(); }
    catch (error) {
      cancel();
      throw error instanceof DeviceError ? error : new DeviceError(unavailable);
    } finally {
      running = null;
      if (ctx.rosterChanged) service.recheckHandoffRoster?.(ctx.entry);
    }
  }
  async function list(id) {
    const ctx = begin(id);
    return exclusive(ctx, () => withList(ctx, (rows,view,sources) => {
      ctx.records = rows.map(row => ({ ...row, key:randomUUID(), local:local(ctx,row) }));
      const devices = ctx.records.map(row => ({
        key:row.key,ip:row.ip,mac:row.mac.match(/../g).join(':').toUpperCase(),startedAt:row.startedAt,
        local:row.local,localMedium:localMedium(ctx,row,sources),locked:spent.has(fingerprint(ctx.account,row)),
      }));
      const canManage = Boolean(writable && ctx.identified && rows.length);
      service.emit?.('guard-event','device-list-ready',ctx.scope.adapter.type);
      return { token:ctx.token, devices, canManage, canBatch:canManage };
    }));
  }
  async function open(id) {
    const ctx = begin(id);
    await exclusive(ctx, async () => {
      const opts = await options(ctx);
      const view = await official(opts);
      try {
        requireState(current(ctx) && view?.valid(),failureMessage(ctx));
        ctx.window = view;
        await view.closed;
        // Let Windows return focus to the parent without taking it from
        // another application. The renderer refreshes as soon as we return.
        for (let i = 0; current(ctx) && !foreground() && i < 8; i++) await wait(75);
      } finally {
        if (view && !ctx.window) await view.dispose();
        cancel();
      }
    });
  }
  async function prepare(token, keys) {
    const ctx = active;
    return exclusive(ctx, async () => {
      ctx.confirm = null;
      requireState(writable && foreground() && ctx.token === token && Array.isArray(keys) &&
        keys.length > 0 && keys.length <= ctx.records.length && new Set(keys).size === keys.length);
      const chosen = keys.map(key => ctx.records.find(row => row.key === key));
      requireState(chosen.every(row => row && !row.local && eligible(ctx,row)), identity);
      await withList(ctx, rows => {
        requireState(unchanged(ctx.records,rows) && chosen.every(row => eligible(ctx,row)));
      });
      requireState(current(ctx) && foreground());
      ctx.confirm = { token:randomUUID(), chosen, expires:now()+60000 };
      return ctx.confirm.token;
    });
  }
  async function remove(confirmation) {
    const ctx = active;
    return exclusive(ctx, async () => {
      const plan = ctx.confirm;
      ctx.confirm = null;
      requireState(foreground() && plan && plan.token === confirmation && now() < plan.expires);
      const results = [];
      let expected = ctx.records;
      let stop = false;
      for (const target of plan.chosen) {
        let status = 'skipped', sent = false;
        const rest = expected.filter(row => row !== target);
        const valid = () => current(ctx) && foreground() && eligible(ctx,target);
        if (!stop && valid()) {
          try {
            await withList(ctx, async (rows,view) => {
              if (unchanged(rows,rest)) { ctx.rosterChanged = true; status = 'offline'; return; }
              requireState(unchanged(rows,expected) && valid() && view);
              const latest = rows.find(row => same(row,target));
              const freshMacs = await observer.localMacs();
              requireState(freshMacs && !freshMacs.includes(latest.mac),identity);
              const gate = () => { protect(ctx); return valid(); };
              requireState(gate());
              status = 'failed';
              await dispatch(view,latest,{ scope:ctx.scope,observer,current:gate,account:ctx.account,
                admitted:() => { sent = true; status = 'pending'; admitted(ctx,target); } });
            });
          } catch {
            status = sent ? 'pending' : 'skipped';
          }
          if (sent) {
            try {
              if (await verifyRemoval(ctx,expected,rest)) status = 'removed';
            } catch {
              // The original session remains locked, even on read failure.
              status = 'pending';
            }
          }
        }
        stop = status !== 'removed' && status !== 'offline';
        expected = rest;
        results.push({ key:target.key, status });
        if (current(ctx)) progress(results.slice());
      }
      cancel();
      return results;
    });
  }
  return {
    list, open, prepare, remove, cancel,
    invalidate() {
      if (active && !current(active)) cancel();
    },
    get busy() { return Boolean(running); },
  };
}

module.exports = { createDeviceManager, dispatchOne };
