'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { YibinNetwork, YibinService } = require('../electron/yibin.cjs');
const { defaultProfile } = require('../electron/profiles.cjs');
const { CampusError } = require('../electron/transport.cjs');

const wired = { index:3, networkId:randomUUID(), type:'wired', label:'LAN', addresses:['192.0.2.3'] };
const wifi = { index:4, networkId:randomUUID(), type:'wireless', label:'WIFI-STU',
  ssid:'WIFI-STU', savedProfile:true, addresses:['192.0.2.4'] };
const usb = { index:5, networkId:randomUUID(), type:'wired', label:'USB', addresses:['192.0.2.5'] };
const record = row => ({ id:randomUUID(), networkId:row.networkId, type:row.type, label:row.label,
  profileId:defaultProfile.id, portal:new URL(defaultProfile.homepage).origin });

function clock(start) {
  let time = start;
  const timers = new Set();
  return {
    now: () => time,
    setTimer(fn, delay) {
      const handle = { fn, at:time + delay };
      timers.add(handle);
      return handle;
    },
    clearTimer(handle) { timers.delete(handle); },
    async advance(ms) {
      const end = time + ms;
      for (let step = 0; ; step++) {
        assert.ok(step < 500, 'timer loop');
        const next = [...timers].sort((a,b) => a.at - b.at)[0];
        if (!next || next.at > end) break;
        timers.delete(next);
        time = next.at;
        await next.fn();
        // A native timer may dispatch a check without returning its promise.
        await new Promise(resolve => setImmediate(resolve));
      }
      time = end;
    },
  };
}

function fixture(t, { firstWifi = false, mode = 'auto', source = wired, online = true, adapter = false, handoffProvider, handoffReadOnly = false,
  start = Date.parse('2026-12-17T12:52:52+08:00') } = {}) {
  const timer = clock(start);
  const posts = [];
  const reads = [];
  const portal = { online:new Set(online ? [source.type] : []), reject:'device-limit' };
  const observer = {
    ready:true, wireConnected:source === wired, rows:[source],
    // An unbound request would follow the phone's default route.
    route:async (_, index) => index === undefined ? usb : observer.rows.find(row => row.index === index),
  };
  const network = new YibinNetwork(observer, {
    resolve:async () => { throw Error('no external DNS'); },
    request:async (url, opts) => {
      const medium = [wired,wifi,usb].find(row => row.addresses.includes(opts.localAddress))?.type;
      const at = timer.now() - start;
      if (opts.method === 'POST') {
        posts.push({ medium, at, ip:opts.localAddress });
        if (portal.pendingLogin) await portal.pendingLogin;
        if (!portal.reject) portal.online.add(medium);
        if (adapter) return JSON.stringify(portal.reject ? { result:'fail', message:'账号已达到同时在线上限' } : { result:'success' });
        const reason = portal.reject === 'device-limit' ? '账号已达到同时在线上限' : '认证被拒绝';
        if (portal.reject) throw Object.assign(new CampusError(reason, 'AUTH_REJECTED'),
          { rejectionReason:portal.reject });
      } else if (url.pathname === '/') {
        reads.push({ medium, at });
        if (portal.unknown) throw new CampusError('无法核实状态', 'STATUS_UNKNOWN');
        if (portal.pending) await portal.pending;
        if (adapter) {
          opts.onResponse({ status:302, location:portal.online.has(medium)
            ? '/eportal/success.jsp?userIndex=fixture' : '/eportal/index.jsp?mac=fixture', setCookies:[] });
          return '';
        }
      }
      return adapter ? '<html>fixture</html>' :
        { online:portal.online.has(medium), portalUrl:portal.url ?? defaultProfile.homepage, message:'fixture' };
    },
  });
  const service = new YibinService({
    directory:require('node:path').join(require('node:os').tmpdir(), randomUUID()),
    network, platform:'win32', handoffProvider, handoffReadOnly, ...timer, networkWait:async () => {},
    safeStorage:{ isEncryptionAvailable:() => true, encryptString:s => Buffer.from(s), decryptString:b => b.toString() },
    operation:adapter ? undefined : (p, action, context) =>
      context.networkRequester(p.homepage, { method:action === 'login' ? 'POST' : 'GET' }),
  });
  service.persist = () => {};
  service.completeOnboarding({ username:'20261234@ct', password:'mock-only', rememberPassword:true });
  service.saveSettings({ autoConnect:true, autoReconnect:true, reconnectIntervalSeconds:3 });
  service.networkPreferences.mode = mode;
  service.networkPreferences.wifiBehavior = 'join';
  service.networkPreferences.records = firstWifi ? [record(wired)] : [record(wired),record(wifi)];
  service.startBrowserSync();
  t.after(() => service.dispose());
  async function attach(...rows) {
    observer.wireConnected = rows.includes(wired);
    observer.rows = rows;
    await service.onNetworkChanged();
  }
  return { service, portal, observer, posts, reads, attach, ...timer };
}

module.exports = { fixture, clock, wired, wifi, usb, record };
