'use strict';

const { CampusError } = require('./transport.cjs');
const { Preferences, isQuiet } = require('./preferences.cjs');
const { CampusService } = require('./service.cjs');
const { defaultProfile, publicProfile } = require('./profiles.cjs');
const { campusSsid, CampusNetwork, sameNetwork } = require('./campus-network.cjs');

// Cumulative startup checks at 2, 6, 14, 30, 60 and 120 seconds.
const startupRefreshDelays = [2000, 4000, 8000, 16000, 30000, 60000];

function campusAccount(username) {
  const match = typeof username === 'string' && /^(\d{4,24})(?:@(cm|cu|ct))?$/i.exec(username.trim());
  if (!match) throw new CampusError('请填写数字学号，可带 @cm、@cu 或 @ct 后缀。', 'ACCOUNT_FORMAT');
  return { student: match[1], carrier: match[2]?.toLowerCase() || '' };
}

function accessType(row) {
  if (row?.type === 'wired') return 'dorm-wired';
  if (row?.type !== 'wireless') return 'unknown';
  if (row.label === campusSsid) return 'free';
  return row.label === 'WIFI-STU' || /^B\d{1,2}-\d{3,4}(?:-5G)?$/i.test(row.label) ? 'dorm-wifi' : 'unknown';
}

function loginName(username, access) {
  const { student, carrier } = campusAccount(username);
  if (access === 'free') return student;
  if (!['dorm-wifi', 'dorm-wired'].includes(access)) throw new CampusError('未确认是校园网，已暂停认证。', 'NETWORK_UNTRUSTED');
  if (!carrier) throw new CampusError('宿舍宽带需要运营商，请在网络管理中补充运营商。', 'CARRIER_REQUIRED');
  return student + '@' + carrier;
}

class YibinNetwork extends CampusNetwork {
  syncBrowser = true;
  forgotten = new Set();

  ignoreUntilDetached(record) {
    this.forgotten.add(record.networkId + ':' + record.type);
  }

  isForgotten(scope) {
    return this.forgotten.has(scope.adapter.networkId + ':' + scope.adapter.type);
  }

  observationChanged(mode) {
    if (this.observer.ready) {
      for (const key of this.forgotten) {
        if (key.endsWith(':wired') ? this.observer.wireConnected === false :
            !this.observer.rows.some(row => row.networkId + ':' + row.type === key)) this.forgotten.delete(key);
      }
    }
    const labels = this.observer.rows.map(row => [row.networkId, row.label]);
    for (const [id, label] of labels) {
      if (this.previousLabels?.has(id) && this.previousLabels.get(id) !== label) this.probed.delete(id + ':wireless');
    }
    this.previousLabels = new Map(labels);
    return super.observationChanged(mode);
  }

  async open(profile, parameters, prefs, { trustedOnly = false, manual = false, campusWifiStatus = false, budget = 0, startupWait } = {}) {
    if (profile !== defaultProfile || this.hold) return null;
    const signal = this.controller.signal;
    const medium = this.medium(prefs.mode);
    const rows = this.observer.rows.filter(row => row.type === medium && accessType(row) !== 'unknown')
      .sort((a, b) => Number(accessType(a) === 'free') - Number(accessType(b) === 'free'));
    const target = new URL(profile.homepage);
    for (const adapter of rows) {
      const record = prefs.records.find(r => r.profileId === profile.id && sameNetwork(r, adapter) && r.portal === target.origin);
      const campusWifi = accessType(adapter) === 'free';
      if (!record && trustedOnly && !(campusWifiStatus && campusWifi)) continue;
      const scope = { adapter, record, signal, manual, mode: prefs.mode, profileId: profile.id, campusWifi, pinned: true };
      // Windows may publish the address before the portal route, without another change event.
      const delays = record && startupWait ? [0, 1000, 3000] : [0];
      for (const delay of delays) {
        if (delay) {
          try { await startupWait(delay, undefined, { signal }); }
          catch (error) { if (signal.aborted) return null; throw error; }
        }
        if (!this.usable(scope)) return null;
        try { await this.sourceRoute(scope, target); } catch { continue; }
        if (!this.usable(scope)) return null;
        scope.request = this.requester(scope, profile, budget);
        return scope;
      }
    }
    return null;
  }

  waitError(mode) {
    if (this.hold) return new CampusError('正在等待有线链路恢复，请稍后再试。', 'NETWORK_ROUTE_UNAVAILABLE');
    if (this.medium(mode) === 'wireless') return new CampusError('请先连接校园 Wi-Fi 或已识别的宿舍网络。', 'NETWORK_UNTRUSTED');
    return super.waitError(mode);
  }
}

class YibinService extends CampusService {
  constructor(options) {
    super(options);
    this.confirmDorm = options.confirmDorm;
    this.preferences = new Preferences(options.directory);
    this.preferences.select(this.settings.appearance);
    this.wasWired = this.network?.observer.wireConnected === true;
    this.lastDorm = false;
    this.failures = 0;
    this.loginFailures = 0;
    this.suspended = false;
    this.startupRefreshTimer = null;
    this.startupRefreshIndex = 0;
    this.browserTimer = null;
    this.syncBrowser = false;
    this.rediscoverySignal = null;
  }

  // Resolve once per process, before any background work. A portal session isn't a saved account.
  prepareWelcome(legacyParticipant) {
    const hasAccount = Boolean(this.settings.username || this.savedAccounts.some(account => account.username));
    this.appInfo.needsOnboarding = !hasAccount;
    this.presenceConsent ??= legacyParticipant ? 'accepted' : hasAccount ? 'withdrawn' : 'pending';
    // An older consent covered guarded sessions only. Missing scope cannot widen it.
    this.presenceScope ??= 'guard';
    this.appInfo.presenceConsent = this.presenceConsent;
    this.appInfo.presenceScope = this.presenceScope;
  }

  finishWelcome(input) {
    if (!this.appInfo.needsOnboarding || input?.privacyAcknowledged !== true || input.skip !== undefined) {
      throw new Error('请先阅读并确认隐私说明');
    }
    const { privacyAcknowledged, participate, presenceScope = this.presenceScope, ...account } = input;
    const withdrawn = this.presenceConsent === 'withdrawn';
    if (participate !== !withdrawn || !['guard', 'authenticated'].includes(presenceScope) ||
        (this.presenceConsent !== 'pending' && presenceScope !== this.presenceScope)) throw new Error('请确认在线统计选项');
    if (typeof account.rememberPassword !== 'boolean') throw new Error('请选择密码保存方式');
    campusAccount(account.username);
    // One atomic settings write includes the consent, encrypted credentials and network options.
    super.completeOnboarding(account, withdrawn ? 'withdrawn' : 'accepted', presenceScope);
    this.preferences.select(this.settings.appearance);
    this.appInfo.presenceConsent = this.presenceConsent;
    this.appInfo.presenceScope = this.presenceScope;
    this.appInfo.needsOnboarding = false;
  }

  setPresenceChoice(enabled, presenceScope = this.presenceScope) {
    if (this.appInfo.needsOnboarding || typeof enabled !== 'boolean' || !['guard', 'authenticated'].includes(presenceScope)) throw new Error('在线统计设置无效');
    this.commit({ presenceConsent: enabled ? 'accepted' : 'withdrawn', presenceScope });
    this.appInfo.presenceConsent = this.presenceConsent;
    this.appInfo.presenceScope = this.presenceScope;
  }

  // Only fill gaps left by the regular guard. Passive checks never call connect().
  startBrowserSync() {
    if (!this.network || this.syncBrowser) return;
    this.syncBrowser = true;
    this.on('snapshot', () => this.scheduleBrowserSync());
    this.scheduleBrowserSync();
  }

  cancelBrowserSync() {
    if (this.browserTimer !== null) this.clearTimer(this.browserTimer);
    this.browserTimer = null;
  }

  needsBrowserSync() {
    if (!this.syncBrowser || this.disposed || this.suspended || this.network.hold || this.monitorTimer !== null) return false;
    const scope = this.network.current;
    if (scope && this.network.usable(scope)) {
      if (scope.record && !this.portalChanged(scope) && this.monitoring()) return false;
      return Boolean(scope.record || scope.campusWifi || scope.portalVerified || this.lastStatusError === 'NETWORK_PORTAL_CHANGED');
    }
    const medium = this.network.medium(this.networkPreferences.mode);
    return this.network.observer.rows.some(row => row.type === medium && accessType(row) !== 'unknown' &&
      (row.type === 'wireless' || this.networkPreferences.records.some(record => record.networkId === row.networkId)));
  }

  scheduleBrowserSync() {
    if (!this.needsBrowserSync()) return this.cancelBrowserSync();
    const delay = this.monitorDelay();
    if (this.browserTimer !== null && this.browserDelay === delay) return;
    this.cancelBrowserSync();
    this.browserDelay = delay;
    this.browserTimer = this.setTimer(async () => {
      this.browserTimer = null;
      if (!this.needsBrowserSync()) return;
      try {
        if (!this.busy && !this.networkRunning) await this.refreshForegroundStatus(() => !this.disposed && !this.suspended);
      } catch (error) {
        if (!this.disposed) this.log('warning', '校园网状态暂时无法更新。', false, this.errorDetails(error));
      } finally { this.scheduleBrowserSync(); }
    }, delay);
    this.browserTimer?.unref?.();
  }

  cancelStartupRefresh() {
    if (this.startupRefreshTimer !== null) this.clearTimer(this.startupRefreshTimer);
    this.startupRefreshTimer = null;
  }

  needsStartupRefresh() {
    return !this.disposed && !this.suspended && !this.reconnectPaused && this.networkStartup &&
      typeof this.network?.observer.refresh === 'function' && !this.network.current?.record &&
      !this.network.current?.campusWifi && Boolean(this.startupCredentials());
  }

  scheduleStartupRefresh() {
    if (!this.needsStartupRefresh()) return this.cancelStartupRefresh();
    if (this.startupRefreshTimer !== null || this.startupRefreshIndex >= startupRefreshDelays.length) return;
    if (!this.startupRefreshIndex) this.log('info', '启动时校园网尚未就绪，将在两分钟内复查网卡、地址和路由。');
    const delay = startupRefreshDelays[this.startupRefreshIndex];
    this.startupRefreshTimer = this.setTimer(() => {
      this.startupRefreshTimer = null;
      if (!this.needsStartupRefresh()) return;
      this.startupRefreshIndex++;
      // Ask Windows for a fresh local snapshot. Normal network checks still own authentication.
      this.network.observer.refresh();
      this.scheduleStartupRefresh();
    }, delay);
    this.startupRefreshTimer?.unref?.();
  }

  finishNetworkCheck() {
    super.finishNetworkCheck();
    this.scheduleStartupRefresh();
    this.scheduleBrowserSync();
  }

  setAppearance(value, onApplied) {
    return super.setAppearance(value, () => {
      this.preferences.select(value);
      onApplied?.();
    });
  }

  savePreferences(value) {
    this.preferences.select(this.settings.appearance);
    const previousDelay = this.monitorDelay();
    this.preferences.save(value);
    if (this.monitorDelay() !== previousDelay) {
      this.cancelMonitorTimer();
      this.scheduleMonitor();
    }
    return this.publish();
  }

  savingPower() {
    const offline = this.connection.status === 'idle' || (this.connection.status === 'error' && !this.connection.awaitingConfirmation);
    return this.lastDorm && offline && isQuiet(this.preferences.value.quiet, this.now());
  }

  monitorDelay() {
    const base = super.monitorDelay();
    if (this.savingPower()) return Math.max(300000, base);
    return Math.max(base, this.failures ? Math.min(120000, 5000 * 2 ** Math.min(this.failures, 5)) : 0);
  }

  scheduleMonitor() {
    if (!this.suspended && !this.network?.hold) super.scheduleMonitor();
  }

  async onNetworkChanged(change = {}) {
    if (this.disposed || this.suspended || !this.network) return this.snapshot();
    const driver = this.network.observer;
    if (driver.wireConnected === true) {
      this.wasWired = true;
      if (this.network.hold) {
        this.log('info', '有线链路已恢复，等待地址和路由。', false);
        this.cancelHold();
      }
    } else if (driver.wireConnected === false && this.wasWired) {
      this.wasWired = false;
      if (this.networkPreferences.mode === 'auto' && !this.reconnectPaused) {
        this.network.hold = true;
        this.network.observation = null;
        this.network.pruneProbes();
        this.log('warning', '网口失去链路。等待 15 秒后检查可用的校园 Wi-Fi。', false);
        this.holdTimer = this.setTimer(() => void this.releaseHold(), 15000);
        this.holdTimer?.unref?.();
      }
    }
    if (this.network.hold) {
      if (this.network.current) {
        this.network.invalidate();
        this.cancelMonitorTimer();
        this.resetNetworkConnection();
      }
      return this.publish();
    }
    if (!change.routeOnly) {
      this.failures = 0;
      const row = driver.rows.find(r => r.type === this.network.medium(this.networkPreferences.mode));
      if (row) {
        this.lastDorm = accessType(row).startsWith('dorm-');
        this.log('info', this.lastDorm ? '宿舍网卡地址已就绪，正在确认认证路由。' :
          accessType(row) === 'free' ? '已识别免费校园网，正在确认路由。' : '非校园无线网络，未提交账号。', false);
      } else if (driver.wireConnected) this.log('info', '网线已连接，等待获取有效的 IPv4 地址。', false);
    }
    return super.onNetworkChanged(change);
  }

  cancelHold() {
    if (this.holdTimer) this.clearTimer(this.holdTimer);
    this.holdTimer = null;
    if (this.network) this.network.hold = false;
  }

  async releaseHold() {
    this.cancelHold();
    if (this.disposed || this.suspended) return;
    await this.onNetworkChanged();
    this.emit('wifi-ready');
  }

  suspendNetwork() {
    this.suspended = true;
    this.cancelBrowserSync();
    this.cancelStartupRefresh();
    this.cancelHold();
    this.cancelMonitorTimer();
    this.network?.invalidate();
  }

  async resumeNetwork() {
    this.suspended = false;
    this.failures = 0;
    if (this.network) {
      this.network.observationChanged(this.networkPreferences.mode);
      this.resetNetworkConnection();
      return this.runNetworkCheck({ recovery: true });
    }
    return this.refreshStatus();
  }

  dispose() {
    this.syncBrowser = false;
    this.cancelBrowserSync();
    this.cancelStartupRefresh();
    this.cancelHold();
    super.dispose();
  }

  async runNetworkCheck(options = {}) {
    if (this.suspended || this.network?.hold) return this.snapshot();
    if (this.network && options.recovery && (this.reconnectPaused || (!this.settings.autoReconnect && !this.settings.autoConnect))) {
      return this.refreshForegroundStatus(() => !this.suspended && !this.disposed);
    }
    return super.runNetworkCheck(options);
  }

  wifiCandidates() {
    const trusted = this.networkPreferences.records.filter(r => r.type === 'wireless' && r.profileId === defaultProfile.id &&
      r.portal === new URL(defaultProfile.homepage).origin && accessType(r) === 'dorm-wifi').map(r => r.label);
    return [...new Set([...trusted, campusSsid])];
  }

  shouldJoinCampusWifi() {
    return !this.suspended && super.shouldJoinCampusWifi() && !this.network.hold && !this.network.observer.rows.some(r => r.type === 'wireless');
  }

  validatedSettings(input) {
    const next = super.validatedSettings(input);
    if (next.profileId !== defaultProfile.id) throw new Error('仅支持宜宾校区。');
    if (next.username) campusAccount(next.username);
    return next;
  }

  snapshot() {
    const result = super.snapshot();
    if (result.connection.status === 'error' && result.connection.awaitingConfirmation) {
      result.connection.canDisconnect = false;
      result.sessionUsername = undefined;
    }
    result.preferences = structuredClone(this.preferences.value);
    result.recovery = this.network?.hold ? 'waiting-wire' : this.reconnectPaused ? 'paused' :
      this.savingPower() ? 'quiet' : this.network?.waitingState(this.networkPreferences.mode) === 'wired-route' && !this.network.current ?
        'waiting-address' : this.recoveryPhase || (this.connection.status === 'error' ? 'failed' : 'idle');
    result.profiles = [publicProfile(defaultProfile, true)];
    if (result.network) {
      const scope = this.network.current;
      const access = this.network.usable(scope) ? accessType(scope.adapter) : 'unknown';
      result.network.access = access;
      result.network.forgotten = Boolean(scope && this.network.isForgotten(scope));
      if (result.network.forgotten) result.network.canRemember = false;
      result.network.trusted = Boolean(scope?.record && this.network.usable(scope) && !this.portalChanged(scope));
      const name = result.connection.status === 'connected' ? result.sessionUsername : this.currentAccount().username;
      if (name && access !== 'unknown') {
        const { student, carrier } = campusAccount(name);
        if (access === 'free' || carrier) result.network.loginName = loginName(name, access);
      }
    }
    return result;
  }

  networkError(error) {
    if (error.code === 'NETWORK_PORTAL_CHANGED' || error.code === 'PORTAL_REDIRECT') {
      return '正在重新确认校园网认证入口，请稍后再试。';
    }
    return super.networkError(error);
  }

  async readStartupStatus(profile, context, scope) {
    // Every read starts at the configured portal with a fresh route check and empty cookie jar.
    const delays = [1000, 3000, 6000];
    let networkRequester = scope.request;
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.operation(profile, 'status', { ...context, networkRequester, approvedPortal: profile.homepage, yibin: true });
      } catch (error) {
        if (error.code !== 'NETWORK_PORTAL_CHANGED' || !error.fromSuccessRedirect || attempt >= delays.length ||
            !this.network.usable(scope) || this.portalChanged(scope)) throw error;
        if (!attempt) this.log('info', '启动时门户跳转异常，正在重新核实原认证入口。');
        await this.networkWait(delays[attempt], undefined, { signal: scope.signal });
        if (this.disposed || this.suspended || !this.networkStartup || !this.startupCredentials() ||
            !this.network.usable(scope) || this.portalChanged(scope) || this.network.current !== scope) throw error;
        networkRequester = this.network.requester(scope, profile, 2200);
      }
    }
  }

  // Use the network-specific identity only on the wire. The local credential key
  // always remains the complete user-provided account, including its carrier.
  async perform(profile, action, context, scope) {
    if (!this.network) return super.perform(profile, action, context, scope);
    if (!this.network.usable(scope) || profile.id !== defaultProfile.id) throw this.network.waitError(this.networkPreferences.mode);
    context = { ...context, onRediscovered: requests => {
      if (!this.network.usable(scope) || this.rediscoverySignal === scope.signal) return;
      this.rediscoverySignal = scope.signal;
      this.log('info', '已通过当前网卡重新确认校方认证入口。', false, { code: 'PORTAL_CONFIRMED', requests });
    } };
    const access = accessType(scope.adapter);
    if (access === 'unknown') throw new CampusError('当前网络未被识别为宜宾校园网。', 'NETWORK_UNTRUSTED');
    this.lastDorm = access.startsWith('dorm-');
    if (action === 'login') {
      if (scope.manual) this.loginFailures = 0;
      const username = loginName(context.username, access);
      if (access !== 'free' && (!scope.record || this.portalChanged(scope))) {
        if (!scope.manual || !await this.confirmDorm?.(scope.adapter)) throw new CampusError('尚未确认宿舍网络，未提交账号。', 'NETWORK_UNTRUSTED');
        if (!this.network.usable(scope)) throw new CampusError('网络已变化，请重新确认。', 'NETWORK_CHANGED');
        scope.confirmedDorm = true;
      }
      context = { ...context, username, requireNewLogin: true };
    }
    try {
      const bootRead = action === 'status' && this.networkStartup && !scope.manual && scope.record && this.startupCredentials();
      const result = bootRead ? await this.readStartupStatus(profile, context, scope)
        : await this.operation(profile, action, { ...context, networkRequester: scope.request, approvedPortal: profile.homepage, yibin: true });
      if (result.online) { this.failures = 0; this.loginFailures = 0; }
      return result;
    } catch (error) {
      if (!this.network.usable(scope)) throw error;
      this.failures++;
      if (action === 'login' && !scope.manual) this.loginFailures++;
      if (action === 'login' && (this.loginFailures >= 3 || ['AUTH_REJECTED', 'CAPTCHA_REQUIRED', 'INVALID_PARAMETERS'].includes(error.code))) {
        this.reconnectPaused = true;
        this.networkStartup = false;
        this.stopMonitoring();
        if (this.loginFailures >= 3 && error.code !== 'AUTH_REJECTED') {
          throw new CampusError('连续三次未恢复认证，已暂停守护，请检查网络后手动连接。', error.code);
        }
        if (error.code === 'AUTH_REJECTED') {
          const limit = /上限|在线设备|超限|设备数/.test(error.message);
          throw new CampusError(limit ? '校方限制了本次连接，已暂停自动重试。' : '校方未接受认证，请核对账号、密码和运营商后重试。', error.code);
        }
      }
      throw error;
    }
  }

  rememberNewNetwork(scope) {
    const proof = this.network?.proof;
    if (!scope || proof?.scope !== scope || proof.portal !== new URL(defaultProfile.homepage).origin ||
        !this.network.usable(scope) || this.network.isForgotten(scope)) return;
    if (scope.record) {
      if (proof.portal === scope.record.portal) this.blockedPortalRecords.delete(scope.record.id);
      return;
    }
    // An authenticated browser session is also proof. Never use the local default as its owner.
    if (!scope.portalVerified && !scope.confirmedDorm && !scope.campusWifi) return;
    try {
      if (this.saveConfirmedNetwork({ newOnly: true, refreshWirelessLabel: true })) {
        this.log('info', '已核实认证入口并自动记住当前校园网。', false);
      }
    } catch (error) { this.log('warning', '当前校园网已认证，暂时无法保存网络记录。', false, this.errorDetails(error)); }
  }
}

module.exports = { YibinNetwork, YibinService, accessType, campusAccount, loginName };
