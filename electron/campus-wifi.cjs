'use strict';

const { isIPv4 } = require('node:net');
const { campusSsid } = require('./campus-network.cjs');
const { accessType } = require('./yibin.cjs');

const SCAN_INTERVAL = 30_000;
const RETRY_DELAY = 5_000;
const ADDRESS_TIMEOUT = 20_000;
const COOLDOWN = 300_000;
const statusMessage = {
  disabled: '无线网络已关闭，开启后再检查。',
  denied: 'Windows 未授权读取无线网络，请检查定位和 Wi-Fi 权限。',
  unsafe: 'CDUTYB-WEB 的安全类型异常，已停止自动连接和认证。',
  busy: '无线网卡正在切换，稍后再检查。',
  unavailable: '无线网卡暂不可用，稍后再检查。',
};
const campus = ssid => typeof ssid === 'string' && accessType({ type:'wireless', label:ssid }) !== 'unknown';
const hasAddress = row => row.addresses?.some(ip => isIPv4(ip) && ip !== '0.0.0.0' && !ip.startsWith('169.254.'));
const settingsKey = p => JSON.stringify([p.enabled, p.generation, p.preferDorm, p.candidates]);

function manualHint(ssid) {
  return ssid === campusSsid ? '若仍无法连接，请在 Windows 手动连接一次 CDUTYB-WEB。'
    : '请先在 Windows 手动连接一次并保存宿舍 Wi-Fi。';
}

// Only the native observer can associate. It rechecks the selected profile,
// adapter and current SSID immediately before asking Windows to switch.
function createWifiRoaming({ observer, policy, report, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const failures = new Map();
  let disposed = false, epoch = 0, timer = null, running = null, pending = false;
  let settings, snapshot, previous, proposal, association, scan, issue, blockedUntil = 0;
  let wire = observer.wireConnected, unplugRetry = false;

  function publish(phase, target = '', reason = '') {
    const message = JSON.stringify([phase, target, reason]);
    if (disposed || previous === message) return;
    previous = message;
    report(phase, target, reason);
  }
  function cancel() {
    if (timer !== null) clearTimer(timer);
    timer = null;
  }
  function valid(token) {
    return !disposed && token === epoch && wire === observer.wireConnected && settingsKey(policy()) === settings;
  }
  function reset() {
    epoch++;
    cancel();
    pending = false;
    association = proposal = scan = undefined;
    blockedUntil = 0;
  }
  function failed(ssid, join = false) {
    if (!failures.has(ssid)) failures.set(ssid, { until:now() + COOLDOWN, join });
  }

  async function check(token) {
    const current = () => valid(token);
    const afterUnplug = unplugRetry;
    unplugRetry = false;
    const interval = () => policy().quiet ? COOLDOWN : SCAN_INTERVAL;
    const wait = (delay, phase, target, reason) => {
      if (!current()) return;
      cancel();
      timer = setTimer(() => {
        if (disposed || token !== epoch) return;
        timer = null;
        return update(true);
      }, Math.max(1, delay));
      timer?.unref?.();
      publish(phase, target, reason);
    };
    // A cable-down event can precede the first usable WLAN snapshot. Give
    // this edge one fresh scan, never reuse a cached profile or skip inspect().
    function confirmUnplug() {
      proposal = scan = undefined;
      blockedUntil = now() + RETRY_DELAY;
      wait(RETRY_DELAY, 'scanning', '', '网线已断开，5 秒后再次确认校园 Wi-Fi。');
    }
    function unavailable(status) {
      proposal = scan = undefined;
      const limited = status === 'disabled' || status === 'denied' || status === 'unsafe';
      if (afterUnplug && !limited) return confirmUnplug();
      const delay = limited ? COOLDOWN : status === 'busy' ? RETRY_DELAY : interval();
      blockedUntil = now() + delay;
      wait(delay, 'blocked', '', statusMessage[status] || statusMessage.unavailable);
    }

    // A network can be associated before it obtains an IPv4 address.
    // Absence from the IP observer is never proof that the radio is idle.
    async function inspect() {
      const state = await observer.wifiState();
      if (!current()) return;
      if (state?.status !== 'ok') return unavailable(state?.status);
      const cards = state.interfaces;
      if (!cards?.length || cards.some(card => !Number.isInteger(card.index) || card.index <= 0 ||
          typeof card.connected !== 'boolean')) return unavailable('unavailable');
      const connected = cards.filter(card => card.connected);
      if (cards.some(card => card.busy) || connected.length > 1) return unavailable('busy');
      const link = connected[0];
      const rows = observer.rows.filter(row => row.type === 'wireless');
      if ((link && !campus(link.ssid)) || rows.some(row => row.index !== link?.index || row.label !== link?.ssid)) {
        proposal = undefined;
        if (association && link?.index === association.index && link.ssid === association.ssid) {
          return wait(RETRY_DELAY, 'address', association.ssid, '正在等待 Windows 更新无线网卡地址。');
        }
        association = undefined;
        return wait(interval(), 'blocked', '', '保留当前无线连接，等待网卡状态明确。');
      }
      return { cards, index:link?.index, ssid:link?.ssid || '', address:rows.some(hasAddress) };
    }

    try {
      const names = [...new Set(policy().candidates.filter(campus))];
      if (!names.length) return publish('blocked', '', '没有符合当前偏好的校园 Wi-Fi。');
      let state = await inspect();
      if (!state || !current()) return;
      for (;;) {
        const { cards, index, ssid, address } = state;
        const p = policy();
        for (const [name, failure] of failures) if (failure.until <= now()) failures.delete(name);
        if (ssid && address && ssid === p.active && p.failed !== ssid) failures.delete(ssid);
        if (association && (association.index !== index || association.ssid !== ssid)) {
          if (!ssid) failed(association.ssid);
          association = undefined;
        }
        if (ssid && !address) {
          if (!association) return wait(interval(), 'address', ssid, '等待当前网络获取 IPv4 地址，不主动切换。');
          const remaining = association.until - now();
          if (remaining > 0) return wait(remaining, 'address', ssid, '正在等待 Windows 分配 IPv4 地址。');
          failed(ssid);
        } else association = undefined;

        const portalFailed = ssid && ssid === p.failed && p.active !== ssid;
        if (portalFailed) failed(ssid);
        const fallback = portalFailed || Boolean(association && !address);
        const preferDorm = ssid === campusSsid && p.preferDorm;
        const allowed = names.includes(ssid) || (ssid !== campusSsid && names.some(name => name !== campusSsid));
        if (ssid && allowed && !fallback && !preferDorm) {
          proposal = undefined;
          return publish('idle');
        }
        const choices = names.filter(name => name !== ssid);
        if (!choices.length) return fallback ? publish('blocked', ssid, '当前网络暂不可用，当前偏好下没有备用网络。') : publish('idle');
        const available = choices.filter(name => !failures.has(name));
        const rejected = choices.find(name => failures.get(name)?.join);
        if (!available.length) {
          proposal = undefined;
          return wait(Math.min(...choices.map(name => failures.get(name).until)) - now(), 'cooldown', '',
            rejected && !ssid ? manualHint(rejected) : '候选网络暂时不可用，冷却结束后再试。');
        }
        if (proposal && (ssid !== campusSsid || proposal.index !== index)) proposal = undefined;
        if (proposal && now() < proposal.due) {
          return wait(proposal.due - now(), 'scanning', proposal.ssid, '已发现宿舍网，5 秒后再次确认。');
        }
        if (!scan || proposal || now() >= scan.at + (fallback ? SCAN_INTERVAL : interval())) {
          if (!scan) publish('scanning', '', '正在检查附近可用的校园 Wi-Fi。');
          if (!current()) return;
          const result = await observer.wifiScan();
          if (!current()) return;
          if (result?.status !== 'ok' || !Array.isArray(result.networks)) return unavailable(result?.status);
          scan = { networks:result.networks, at:now() };
        }
        // The native observer accepts a selection only for 30 s. During a
        // longer quiet interval, an unrelated update must not restart a scan.
        const unsafe = available.includes(campusSsid) && scan.networks.some(item => item.ssid === campusSsid && item.issue === 'unsafe');
        const candidates = scan.networks.filter(item => available.includes(item.ssid) && cards.some(card => card.index === item.index) &&
          (!ssid || item.index === index));
        const target = now() < scan.at + SCAN_INTERVAL && available.map(name => {
          if (name === campusSsid && unsafe) return;
          const matches = candidates.filter(item => item.ssid === name && !item.issue);
          return matches.find(item => item.discovery === undefined && typeof item.profile === 'string' && item.profile.trim()) ||
            (name === campusSsid && matches.find(item => item.discovery === true && item.profile === undefined));
        }).find(Boolean);
        if (!target) {
          proposal = undefined;
          if (afterUnplug && !ssid && !unsafe) return confirmUnplug();
          if (ssid && allowed && !fallback) return wait(scan.at + interval() - now(), 'idle');
          const manual = candidates.find(item => item.issue === 'manual')?.ssid || rejected;
          const reason = unsafe ? statusMessage.unsafe : manual ? manualHint(manual) :
            names.length === 1 && names[0] === campusSsid ? '附近暂未发现 CDUTYB-WEB，将自动继续查找。' :
              '附近暂未发现符合偏好的校园 Wi-Fi，将自动继续查找。';
          return wait(scan.at + interval() - now(), 'blocked', '', reason);
        }
        if (ssid === campusSsid && !fallback && (preferDorm || !names.includes(ssid)) &&
            (proposal?.ssid !== target.ssid || proposal.profile !== target.profile)) {
          proposal = { ...target, due:now() + RETRY_DELAY };
          return wait(RETRY_DELAY, 'scanning', target.ssid, '已发现宿舍网，5 秒后再次确认。');
        }
        proposal = undefined;

        const live = await inspect();
        if (!live || !current()) return;
        if (now() >= scan.at + SCAN_INTERVAL) {
          scan = undefined;
          return wait(RETRY_DELAY, 'scanning', target.ssid, '正在重新确认可用的校园 Wi-Fi。');
        }
        if (policy().busy || live.index !== index || live.ssid !== ssid || live.address !== address ||
            !live.cards.some(card => card.index === target.index) ||
            p.active !== policy().active || p.failed !== policy().failed) {
          return wait(RETRY_DELAY, 'blocked', '', '网络状态已变化，稍后重新确认。');
        }
        publish('connecting', target.ssid, target.discovery ? '正在临时连接开放的 CDUTYB-WEB。' : '正在使用 Windows 已保存的配置连接。');
        if (!current()) return;
        const { index:adapter, ssid:name, profile } = target;
        const joined = await observer.wifiJoin(target.discovery ? { index:adapter, ssid:name, discovery:true } :
          { index:adapter, ssid:name, profile }, ssid);
        if (!current()) return;
        if (joined) {
          association = { index:adapter, ssid:name, until:now() + ADDRESS_TIMEOUT };
          return wait(ADDRESS_TIMEOUT, 'address', name, '正在等待 Windows 分配 IPv4 地址。');
        }
        if (afterUnplug && !ssid) return confirmUnplug();
        failed(name, true);
        // A failed association may have left the old network intact, disconnected
        // it, or coincided with a manual selection. Check before trying the next.
        state = await inspect();
        if (!state || !current()) return;
      }
    } catch {
      if (current()) unavailable('unavailable');
    }
  }

  async function update(immediate = false) {
    if (disposed) return;
    const p = policy();
    const key = settingsKey(p);
    const signature = JSON.stringify([key, p.active, p.failed, p.quiet, observer.wifiIssue, observer.wireConnected,
      observer.rows.filter(row => row.type === 'wireless').map(row => [row.index, row.label, row.addresses])]);
    if (!immediate && snapshot === signature) return running;
    snapshot = signature;
    if (key !== settings || wire !== observer.wireConnected) {
      unplugRetry = p.enabled && wire === true && observer.wireConnected === false;
      wire = observer.wireConnected;
      settings = key;
      reset();
    }
    if (issue && !observer.wifiIssue) blockedUntil = 0;
    issue = observer.wifiIssue;
    if (!p.enabled) return publish('idle');
    if (blockedUntil > now()) return running;
    cancel();
    pending = true;
    if (!running) {
      running = Promise.resolve().then(async () => {
        try {
          while (!disposed && pending) {
            pending = false;
            // An in-flight scan can have installed a cooldown after update().
            if (blockedUntil <= now()) await check(epoch);
          }
        } finally { running = null; }
      });
    }
    return running;
  }
  return { update, dispose() { disposed = true; reset(); failures.clear(); } };
}

module.exports = { createWifiRoaming };
