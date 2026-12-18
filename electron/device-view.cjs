'use strict';

const SELF_SERVICE_URL = 'http://10.26.30.254:8080/selfservice/';
const { networkInterfaces } = require('node:os');
const normalize = value => typeof value === 'string' ? value.replace(/[:-]/g, '').toLowerCase() : '';
function isDeviceEntry(link) {
  return Boolean(link && link.href.length <= 4096 && link.origin === new URL(SELF_SERVICE_URL).origin &&
    !link.username && !link.password && !link.hash &&
    link.pathname === '/selfservice/module/userself/web/portal_business_detail.jsf' &&
    link.searchParams.get('callBack') === 'portal_business_detail' && link.searchParams.get('index') === '3' &&
    [...link.searchParams.keys()].every(k => ['channel','name','password','ip','callBack','index'].includes(k) &&
      link.searchParams.getAll(k).length === 1));
}

// A match on the success page proves which adapter was authenticated, not
// which remote session a "disconnect" button addresses. Keep these separate.
function matchesLocalDevice(scope, device, interfaces = networkInterfaces) {
  if (!scope?.pinned || device.ip !== scope.localAddress || !scope.adapter.addresses.includes(device.ip)) return false;
  const rows = Object.values(interfaces()).flat().filter(r => !r.internal && r.address === device.ip);
  const mac = normalize(device.mac);
  if (rows.length !== 1 || !/^[\da-f]{12}$/.test(mac) || mac === '000000000000' ||
      mac !== normalize(rows[0].mac) || (parseInt(mac.slice(0, 2), 16) & 1)) return false;
  return true;
}

async function inspectDeviceEntry(network, scope, device, current, interfaces = networkInterfaces) {
  const report = { adapterMatched:false, entryReached:false, loginRequired:false, listedAddress:false };
  if (!current() || !network.usable(scope) || !matchesLocalDevice(scope, device, interfaces)) return report;
  report.adapterMatched = true;
  if (typeof device.entry !== 'string' || device.entry.length > 4096) return report;
  const link = URL.parse(device.entry);
  if (!isDeviceEntry(link)) return report;
  const route = await network.sourceRoute(scope, link);
  if (!current() || !network.usable(scope) || scope.localAddress !== route.localAddress) return report;
  let status;
  const page = await network.request(link, { ...route, method:'GET', signal:scope.signal, captureDiagnostics:false,
    allowRedirect:true, onResponse:r => { status = r.status; } }, 4000);
  if (!current() || !network.usable(scope) || status !== 200) return report;
  report.entryReached = true;
  report.loginRequired = /<input\b[^>]*\btype=['"]password['"]/i.test(page);
  report.listedAddress = page.includes(scope.localAddress) && /上线时间/.test(page);
  // The current JSF response is a shell. Do not evaluate its scripts or
  // treat row positions, userIndex, or the list size as a release handle.
  return report;
}

async function openOnlineDevices(service, id, openExternal) {
  const scope = service.network?.current;
  const current = () => scope && service.network.current?.signal === scope.signal && service.currentPortalOverview()?.id === id;
  if (!Number.isSafeInteger(id) || !current()) throw new Error('校园网会话已变化，请刷新状态后再查看在线设备。');
  await service.network.sourceRoute(scope, SELF_SERVICE_URL);
  if (!current()) throw new Error('校园网会话已变化，请刷新状态后再查看在线设备。');
  await openExternal(SELF_SERVICE_URL);
}

module.exports = { openOnlineDevices, inspectDeviceEntry, isDeviceEntry, matchesLocalDevice, SELF_SERVICE_URL };
