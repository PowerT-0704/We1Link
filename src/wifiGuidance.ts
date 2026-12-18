import type { CampusNetworkView, Snapshot } from './types';

export const handoffLabels = {
  supported: '支持自动接续', checking: '正在核验', retrying: '等待复核', ready: '已就绪', failed: '需要手动接续',
};

export function handoffState(network: CampusNetworkView, to: 'wired' | 'wireless') {
  const check = network.handoffCheck;
  return check?.to === to ? check.state : 'supported';
}

const wiredHints = {
  supported: '拔线接续尚未就绪', checking: '正在核实本机原会话', retrying: '原会话等待复核',
  ready: '拔线接续已就绪', failed: '原会话未核实，满额时需手动处理',
};

const dormMessages = {
  identifying: { title: '正在识别宿舍无线', message: 'Windows 正在识别 WIFI-STU，确认网络后再继续认证' },
  rechecking: { title: '正在重新核验宿舍无线', message: '正在核验 WIFI-STU 和校方认证入口，请稍候' },
  unconfirmed: { title: '未能核验宿舍无线', message: '核验超时或网络已变化，请确认已连接 WIFI-STU，再点击「重新核验」' },
};

export function guardPresentation({ settings, connection, network, recovery, deviceLimit, dormReadiness }:
  Pick<Snapshot, 'settings' | 'connection' | 'network' | 'recovery' | 'deviceLimit' | 'dormReadiness'>) {
  const online = connection.status === 'connected';
  const available = !connection.reconnectPaused && recovery !== 'quiet';
  const enabled = settings.autoReconnect && available;
  const dorm = available && dormReadiness && !online && !network?.forgotten && !network?.freeOnly &&
    network?.access !== 'free' && network?.access !== 'dorm-wired' && connection.status !== 'disconnecting'
    ? dormMessages[dormReadiness] : undefined;
  const limit = enabled && !dorm && deviceLimit?.active ? deviceLimit : undefined;
  const wirelessRetained = online && network?.activeMedium === 'wireless' && limit?.medium === 'wired';
  // Monitoring authorizes future retries. It survives a loss of authentication.
  const guardActive = enabled && online && connection.monitoring && (!network || network.state === 'remembered') &&
    (!limit || wirelessRetained);
  const wiredHandoff = guardActive && network?.trusted && network.access === 'dorm-wired' &&
    network.activeMedium === 'wired' && network.mode === 'auto' && network.smartHandoff &&
    !network.freeOnly && network.wifiPreference !== 'free'
    ? '有线守护中 · ' + wiredHints[handoffState(network, 'wireless')]
    : undefined;
  return { guardActive, wirelessRetained, limit, dorm, wiredHandoff };
}

// A visible SSID or a successful association alone never means the portal is ready.
export function wifiGuidance({ network, connection, recovery, deviceLimit, freeParametersMissing, freeNeedsLogin }:
  Pick<Snapshot, 'network' | 'connection' | 'recovery' | 'deviceLimit' | 'freeParametersMissing' | 'freeNeedsLogin'>) {
  if (!network || recovery === 'quiet' || connection.reconnectPaused || connection.recoveryPhase ||
      deviceLimit?.active || (connection.status !== 'idle' && connection.status !== 'error')) return;
  if (network.wifi?.issue === 'unsafe' && (network.access === 'free' || network.access === 'unknown')) {
    return { title: '请确认无线网络', message: 'CDUTYB-WEB 的安全类型异常，已停止自动连接和认证' };
  }
  if (network.access === 'dorm-wifi' && network.label === 'WIFI-STU' && !network.forgotten &&
      connection.status === 'idle' && !connection.canDisconnect && !connection.awaitingConfirmation &&
      connection.checkedAt) {
    return { title: '宿舍无线待认证', message: '已连接 WIFI-STU，尚未通过校园网认证，可点击「连接校园网」' };
  }
  if (network.access !== 'free' || network.forgotten) return;
  if (freeParametersMissing) {
    return { title: '等待认证参数', message: '已连接 CDUTYB-WEB，校方认证参数暂不完整，可打开认证页检查' };
  }
  if (freeNeedsLogin && !connection.canDisconnect && !connection.awaitingConfirmation) {
    return { title: '免费校园网待认证', message: '已连接 CDUTYB-WEB，请点击「连接校园网」完成认证' };
  }
}
