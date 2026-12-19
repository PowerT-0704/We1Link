'use strict';

const { CampusError } = require('./transport.cjs');
const { isIPv4 } = require('node:net');
const { Preferences, isQuiet } = require('./preferences.cjs');
const { CampusService } = require('./service.cjs');
const { HandoffLimit } = require('./handoff-limit.cjs');
const { HandoffSession } = require('./handoff-session.cjs');
const { inspectDeviceEntry, isDeviceEntry, matchesLocalDevice, SELF_SERVICE_URL } = require('./device-view.cjs');
const { defaultProfile, publicProfile } = require('./profiles.cjs');
const { campusSsid, CampusNetwork, sameNetwork, keyOf, wifiPreferences } = require('./campus-network.cjs');

// Cumulative startup checks at 2, 6, 14, 30, 60 and 120 seconds.
const startupRefreshDelays = [2000, 4000, 8000, 16000, 30000, 60000];
const outageExpiry = 300000;
const verificationOffsets = [850, 3000, 7000, 15000, 30000];
const proofInterval = 30 * 60000;
const preflightDelays = [7000, 30000];
const journalMedium = row => accessType(row) === 'free' ? 'free' : row?.type ?? 'unknown';
const journalHandoff = new Map([
  ['portal-match','preflight-ok'], ['portal-incomplete','preflight-failed'],
  ['released','release-released'], ['gone','release-gone'], ['blocked','release-blocked'],
  ['continue','manual-continue'],
]);
const usableAddress = ip => isIPv4(ip) && !/^(?:0\.|127\.|169\.254\.)/.test(ip) && Number(ip.split('.')[0]) < 224;

const rejectionMessages = {
  'device-limit': '在线设备数已达上限，请检查在线设备后重试。',
  credentials: '认证被拒绝，请检查账号、密码和运营商。',
  locked: '账号已锁定或登录尝试次数受限，请稍后核实账号状态。',
  subscription: '校园网套餐可能已到期或欠费，请核实账号状态。',
  unbound: '校园网账号可能尚未开通或绑定，请核实账号状态。',
  unknown: '校方未接受认证，请核对账号、密码和运营商后重试。',
};

function campusAccount(username) {
  const match = typeof username === 'string' && /^(\d{4,24})(?:@(cm|cu|ct))?$/i.exec(username.trim());
  if (!match) throw new CampusError('请填写数字学号，可带 @cm、@cu 或 @ct 后缀。', 'ACCOUNT_FORMAT');
  return { student: match[1], carrier: match[2]?.toLowerCase() || '' };
}

function accessType(row) {
  if (row?.type === 'wired') return 'dorm-wired';
  if (row?.type !== 'wireless' || (row.ssid !== undefined && row.ssid !== row.label)) return 'unknown';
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

const studentOnly = username => /^\d{4,24}$/.test(username);
const upgraded = row => row?.type === 'wireless' && row.ssid === 'WIFI-STU' && row.label === row.ssid && row.savedProfile === true;
const samePreflight = (proof, scope, account) => proof && proof.signal === scope.signal && proof.account === account &&
  proof.index === scope.adapter.index && proof.address === scope.localAddress && proof.adapter === keyOf(scope.adapter);
// The SSID comes from WLAN. NLM can still be attributing that association
// to a temporary network, even though DHCP and the portal already work.
const identifying = row => row?.ssid === 'WIFI-STU' && typeof row.networkName === 'string' &&
  /^(?:正在识别|未识别的网络|Identifying|Unidentified network)?[.\s…]*$/i.test(row.networkName.trim());

class YibinNetwork extends CampusNetwork {
  syncBrowser = true;
  forgotten = new Set();

  ignoreUntilDetached(record) {
    this.forgotten.add(keyOf(record));
  }

  isForgotten(scope) {
    return this.forgotten.has(keyOf(scope.adapter));
  }

  medium(mode, freeOnly = this.policy?.().freeOnly) {
    if (!this.observer.ready || this.observer.wireConnected == null) return null;
    return freeOnly || mode === 'wireless' || (mode === 'auto' && this.keepWifi) ? 'wireless' : super.medium(mode);
  }

  waitingState(mode) {
    return this.medium(mode) === 'wireless' ? 'paused' : super.waitingState(mode);
  }

  accepts(row, freeOnly = this.policy?.().freeOnly, preference = this.policy?.().preference) {
    const access = accessType(row);
    if (freeOnly) return access === 'free';
    if (access === 'free') return preference !== 'dorm';
    if (access === 'dorm-wifi') return preference !== 'free';
    return access === 'dorm-wired';
  }

  usable(scope) {
    if (!scope || scope.signal.aborted) return false;
    const freeOnly = scope.manual ? scope.freeOnly : this.policy?.().freeOnly;
    return !identifying(scope.adapter) && this.medium(scope.mode, freeOnly) === scope.adapter.type && this.accepts(scope.adapter, freeOnly) &&
      this.observer.rows.some(r => !identifying(r) && r.index === scope.adapter.index && sameNetwork(r, scope.adapter) &&
        this.accepts(r, freeOnly) && (!scope.localAddress || r.addresses.includes(scope.localAddress)) &&
        (!scope.upgraded || upgraded(r)));
  }

  observationChanged(mode) {
    if (this.observer.ready) {
      for (const key of this.forgotten) {
        if (key.endsWith(':wired') ? this.observer.wireConnected === false :
            !this.observer.rows.some(row => keyOf(row) === key)) this.forgotten.delete(key);
      }
    }
    return super.observationChanged(mode);
  }

  async open(profile, parameters, prefs, { trustedOnly = false, manual = false, campusWifiStatus = false, budget = 0, startupWait, username } = {}) {
    if (profile !== defaultProfile) return null;
    const signal = this.controller.signal;
    const freeOnly = manual && username ? studentOnly(username) : this.policy?.().freeOnly;
    const medium = this.medium(prefs.mode, freeOnly);
    const rank = row => row.label === 'WIFI-STU' ? 0 : accessType(row) === 'free' ? 2 : 1;
    const rows = this.observer.rows.filter(row => row.type === medium && row.addresses.some(usableAddress) &&
      this.accepts(row, freeOnly, prefs.wifiPreference))
      .sort((a, b) => rank(a) - rank(b));
    const target = new URL(profile.homepage);
    let tried = false;
    for (const adapter of rows) {
      const record = prefs.records.find(r => r.profileId === profile.id && sameNetwork(r, adapter) && r.portal === target.origin);
      const campusWifi = accessType(adapter) === 'free' || upgraded(adapter);
      if (!record && trustedOnly && !(campusWifiStatus && campusWifi)) continue;
      const scope = { adapter, record, signal, manual, mode: prefs.mode, profileId: profile.id, campusWifi,
        freeOnly, upgraded: upgraded(adapter), pinned: true };
      // Windows may publish the address before the portal route, without another change event.
      const delays = record && startupWait ? [0, 1000, 3000] : [0];
      for (const delay of delays) {
        if (delay) {
          try { await startupWait(delay, undefined, { signal }); }
          catch (error) { if (signal.aborted) return null; throw error; }
        }
        if (!this.usable(scope)) return null;
        tried = true;
        try { scope.localAddress = (await this.sourceRoute(scope, target)).localAddress; } catch { continue; }
        if (!usableAddress(scope.localAddress)) continue;
        if (!this.usable(scope)) return null;
        scope.request = this.requester(scope, profile, budget);
        return scope;
      }
    }
    if (tried && !signal.aborted && !manual) this.routeUnavailable?.();
    return null;
  }

  waitError(mode) {
    if (this.medium(mode) === 'wireless') return new CampusError('请先连接校园 Wi-Fi 或已识别的宿舍网络。', 'NETWORK_UNTRUSTED');
    return super.waitError(mode);
  }
}

class YibinService extends CampusService {
  constructor(options) {
    super(options);
    // Apply the 1.3 defaults once, including previous opt-outs. The next normal
    // save commits the marker and both account types' choices atomically.
    const prefs = this.networkPreferences;
    if (!prefs.wirelessDefaults130) {
      prefs.wifiBehavior = 'join';
      prefs.studentWifiBehavior = 'join';
      prefs.smartHandoff = true;
      prefs.wirelessDefaults130 = true;
    } else prefs.studentWifiBehavior ??= 'join';
    this.confirmDorm = options.confirmDorm;
    if (this.network) this.network.policy = () => ({
      freeOnly: studentOnly(this.currentAccount().username), preference: this.networkPreferences.wifiPreference,
    });
    this.wifiGeneration = 0;
    this.wifiCleared = false;
    this.wifiProgress = { phase: 'idle', target: '', reason: '' };
    this.wiredRetryAt = 0;
    this.wiredFailures = 0;
    this.preferences = new Preferences(options.directory);
    this.preferences.select(this.settings.appearance);
    this.wasWired = this.network?.observer.wireConnected === true;
    this.handoff = new HandoffLimit(this.now);
    this.handoffReadOnly = options.handoffReadOnly === true;
    this.devicePreflight = options.devicePreflight === true;
    this.deviceReader = options.deviceReader;
    this.deviceHandoff = options.deviceHandoff;
    this.hasProvider = Boolean(options.handoffProvider);
    this.handoffSession = new HandoffSession(options.handoffProvider ?? this.deviceHandoff);
    this.handoffStats = { merged:0, checks:0, submissions:0 };
    this.limitTimer = null;
    this.dormWait = null;
    this.outage = null;
    this.quietActive = false;
    this.portalFailures = 0;
    this.freeParameterFailures = 0;
    if (this.network) {
      this.network.routeUnavailable = () => this.notePortalFailure();
      this.network.onLoginRequest = medium => {
        this.handoffStats.submissions++;
        this.emit('guard-event', 'login-submit', medium === 'wired' ? medium : journalMedium(this.network.current?.adapter));
        this.log('info', (medium === 'wired' ? '有线' : '无线') + '网卡与源地址已核实，发出校园网认证请求。', false);
      };
    }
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

  // One timer for gaps left by the regular guard. Only an armed guard
  // missing its route or resuming a verified handoff may send credentials.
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

  suspendedOnFreeWifi() {
    return this.handoff.wait?.suspended && this.monitoring() &&
      this.network.medium(this.networkPreferences.mode) === 'wireless' &&
      this.campusLinks()?.some(row => accessType(row) === 'free');
  }

  needsBrowserSync() {
    if (this.disposed || this.suspended || this.monitorTimer !== null || this.dormWait) return false;
    if (this.handoff.wait) return this.suspendedOnFreeWifi();
    if (!this.syncBrowser) return false;
    if (this.passiveAfterEdit) return true;
    const scope = this.network.current;
    if (scope && this.network.usable(scope)) {
      if (scope.record && !this.portalChanged(scope) && this.monitoring()) return false;
      // The first-visit Wi-Fi retry already owns recovery on this adapter.
      if (!scope.record && scope.campusWifi && this.connection.status === 'error' && !this.network.isForgotten(scope) &&
          !this.reconnectPaused && !this.portalChanged(scope) &&
          (this.monitoring() || (this.networkStartup && this.startupCredentials()))) return false;
      return Boolean(scope.record || scope.campusWifi || scope.portalVerified || this.lastStatusError === 'NETWORK_PORTAL_CHANGED');
    }
    const medium = this.network.medium(this.networkPreferences.mode);
    return this.network.observer.rows.some(row => row.type === medium && row.addresses.some(usableAddress) && this.network.accepts(row) &&
      (row.type === 'wireless' || this.networkPreferences.records.some(record => record.networkId === row.networkId)));
  }

  scheduleBrowserSync() {
    if (!this.needsBrowserSync()) return this.cancelBrowserSync();
    let delay = this.monitorDelay();
    if (this.handoff.wait) {
      const quiet = isQuiet(this.preferences.value.quiet, this.now());
      delay = this.portalFailures === 1 ? 5000 : quiet ? outageExpiry : 60000;
    }
    if (this.browserTimer !== null && this.browserDelay === delay) return;
    this.cancelBrowserSync();
    this.browserDelay = delay;
    this.browserTimer = this.setTimer(async () => {
      this.browserTimer = null;
      if (!this.needsBrowserSync()) return;
      try {
        if (!this.busy && !this.networkRunning) {
          const scope = this.network.current;
          if (!this.handoff.wait && this.monitoring() && !this.passiveAfterEdit &&
              (!scope || (scope.upgraded && !scope.record && this.canRetryHandoff(scope)))) {
            await this.runNetworkCheck({ recovery:true });
          } else await this.refreshForegroundStatus(() => !this.disposed && !this.suspended);
        }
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
    return !this.disposed && !this.suspended && !this.dormWait && !this.reconnectPaused && this.networkStartup &&
      typeof this.network?.observer.refresh === 'function' && !this.network.current?.record &&
      !this.network.current?.campusWifi && Boolean(this.startupCredentials());
  }

  needsLinkRefresh() {
    if (!this.monitoring() || this.suspended || typeof this.network?.observer.refresh !== 'function') return false;
    const links = this.campusLinks();
    // Windows can send link-up without the following IP snapshot. A retained
    // wireless guard must not hide the missing cable address.
    return links?.length === 0 || (this.network.observer.wireConnected === true &&
      !this.network.policy().freeOnly && !links?.some(row => row.type === 'wired'));
  }

  scheduleStartupRefresh() {
    // Reuse the local observer timer when a running guard has no campus
    // address. Refreshing Windows does not issue any portal requests.
    if (this.needsLinkRefresh()) {
      if (this.startupRefreshTimer !== null) return;
      this.startupRefreshTimer = this.setTimer(() => {
        this.startupRefreshTimer = null;
        if (!this.needsLinkRefresh()) return;
        this.network.observer.refresh();
        this.trackQuiet();
        this.scheduleStartupRefresh();
      }, this.savingPower() ? 300000 : 30000);
      this.startupRefreshTimer?.unref?.();
      return;
    }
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
    this.trackQuiet();
    this.scheduleStartupRefresh();
    this.scheduleBrowserSync();
    this.trackWifiRecovery();
    this.emit('wifi-state');
  }

  clearWifiRecovery() {
    if (this.wifiRetryTimer) this.clearTimer(this.wifiRetryTimer);
    this.wifiRetryTimer = null;
    this.wifiFailure = null;
  }

  // Allow DHCP and routing to settle before abandoning an associated network.
  // Browser-only synchronization never acquires authority to send credentials.
  trackWifiRecovery() {
    if (this.handoff.wait || this.dormWait) return this.clearWifiRecovery();
    if (!this.network || this.disposed || this.suspended || this.reconnectPaused ||
        this.network.medium(this.networkPreferences.mode) !== 'wireless') return this.clearWifiRecovery();
    const scope = this.network.current;
    const row = scope?.adapter ?? this.network.observer.rows.find(r => r.type === 'wireless' && this.network.accepts(r));
    if (!row || row.type !== 'wireless' || this.network.forgotten.has(keyOf(row)) ||
        (scope && (!this.network.usable(scope) || this.connection.status !== 'error' || this.portalChanged(scope)))) {
      return this.clearWifiRecovery();
    }
    const key = keyOf(row) + ':' + row.index;
    if (this.wifiFailure?.key !== key) {
      this.clearWifiRecovery();
      this.wifiFailure = { key, ssid: row.label, first: this.now(), confirmed: false };
    } else if (this.now() - this.wifiFailure.first >= 20000) this.wifiFailure.confirmed = true;
    if (this.wifiRetryTimer || (scope?.record && this.monitorTimer) || (this.browserTimer && (scope || this.monitoring())) ||
        (!this.monitoring() && !(this.networkStartup && this.startupCredentials()) && !this.shouldJoinCampusWifi())) return;
    const failure = this.wifiFailure;
    const delay = this.savingPower() ? 300000 : failure.confirmed ? 30000 : 5000;
    this.wifiRetryTimer = this.setTimer(() => {
      this.wifiRetryTimer = null;
      if (this.disposed || this.suspended || this.reconnectPaused || this.wifiFailure !== failure ||
          !this.network.observer.rows.some(r => keyOf(r) + ':' + r.index === key)) return;
      if (scope?.campusWifi && !scope.record) this.network.probed.delete(keyOf(row));
      void this.runNetworkCheck({ recovery: true }).catch(() => {});
    }, delay);
    this.wifiRetryTimer?.unref?.();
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

  // Windows reports the physical link separately from the IPv4 snapshot.
  // A stale wired row after a link-down event is not evidence of connectivity.
  campusLinks() {
    const driver = this.network?.observer;
    if (!driver?.ready || typeof driver.wireConnected !== 'boolean') return null;
    const wireless = this.network.policy().freeOnly || this.networkPreferences.mode !== 'wired';
    return driver.rows.filter(row => (row.type === 'wired' ? driver.wireConnected : wireless) &&
      row.addresses.some(usableAddress) && this.network.accepts(row) && !this.network.forgotten.has(keyOf(row)));
  }

  cancelOutage() {
    if (this.outage) this.clearTimer(this.outage.timer);
    this.outage = null;
  }

  expireHandoff() {
    this.emit('guard-event', 'handoff-expired', this.handoff.target ?? 'unknown');
    this.resetHandoff();
    this.network.keepWifi = false;
    this.cancelWiredCheck();
    this.log('info', '连续 5 分钟没有可用校园链路，已结束旧切网任务并清除原会话授权。', false);
    this.emit('wifi-state');
  }

  // With an IP still present, require separate negative observations,
  // including a fresh one at expiry. A single timeout never renews a budget.
  notePortalFailure(freeParameters = false) {
    if (this.disposed || this.suspended) return;
    this.freeParameterFailures = freeParameters ? this.freeParameterFailures + 1 : 0;
    // A foreground read can confirm the outage before the fast timer fires.
    // Let the current check schedule its successor at the quiet cadence.
    if (this.freeParameterFailures === 2 && isQuiet(this.preferences.value.quiet, this.now())) {
      this.cancelMonitorTimer();
      if (this.networkRunning && this.wifiRetryTimer) {
        this.clearTimer(this.wifiRetryTimer);
        this.wifiRetryTimer = null;
      }
    }
    if (++this.portalFailures === 1) this.portalLostAt = this.now();
    if (this.portalFailures < 2 || !this.handoff.origin || !this.monitoring() ||
        (this.handoff.secondary && !this.suspendedOnFreeWifi() && this.campusLinks()?.some(row => row.type === 'wireless'))) return;
    if (this.now() - this.portalLostAt >= outageExpiry) this.expireHandoff();
  }

  syncHandoffLink() {
    const w = this.handoff.wait;
    const links = this.campusLinks();
    // Keep the retry count through brief flaps. A secondary wired probe may
    // disappear while the Wi-Fi guard is still perfectly healthy.
    if (w) {
      const present = links?.some(row => !identifying(row) && row.addresses.some(localAddress =>
        this.handoff.matches({ adapter:row, localAddress })));
      const paused = !present && w.phase !== 'recovering';
      if (paused && !w.suspended) {
        this.emit('guard-event', 'handoff-suspended', w.medium);
        this.cancelLimitTimer();
        this.limitPending = null;
        this.releaseProbe?.invalidate();
        if (w.writeStarted && !w.released && w.phase !== 'uncertain') this.holdUncertain(w);
        if (w.phase === 'manual') this.handoff.assist('cancel');
        if (w.phase === 'verifying') {
          this.handoffSession.clear();
          w.verifyAt = null;
          w.phase = null;
          w.reason = '目标网络已变化，无法继续自动核验。';
        }
        w.checking = false;
        this.log('info', '目标校园链路暂不可用，暂停切网重试并保留剩余次数。', false);
      } else if (!paused && w.suspended) {
        this.emit('guard-event', 'handoff-resumed', w.medium);
        this.log('info', '校园链路恢复，按原有剩余次数复核认证。', false);
      }
      w.suspended = paused;
    }
    // Unknown observer state or sleep breaks the evidence of continuous loss.
    if (!links || links.length || !this.monitoring() || !this.handoff.origin) return this.cancelOutage();
    if (this.outage) return;
    const outage = this.outage = { since:this.now() };
    outage.timer = this.setTimer(() => {
      if (this.outage !== outage || this.disposed || this.suspended) return;
      if (this.campusLinks()?.length !== 0) return this.cancelOutage();
      this.expireHandoff();
      this.publish();
    }, outageExpiry);
    outage.timer?.unref?.();
  }

  missingFreeParameters() {
    const scope = this.network?.current;
    return this.freeParameterFailures >= 2 && this.connection.status === 'error' &&
      accessType(scope?.adapter) === 'free' && this.network.usable(scope);
  }

  savingPower() {
    if (this.reconnectPaused || this.suspended || !isQuiet(this.preferences.value.quiet, this.now())) return false;
    const liveLimit = this.handoff.wait && !this.handoff.wait.suspended && !this.detachedProbe();
    if ((liveLimit || this.handoff.cooldown(this.network?.current)) && this.portalFailures < 2) return false;
    if (this.missingFreeParameters()) return true;
    const links = this.campusLinks();
    if (links?.length === 0 && (this.monitoring() || this.lastDorm ||
        this.networkPreferences.records.some(r => r.profileId === defaultProfile.id && this.network.accepts(r)))) return true;
    const offline = this.connection.status === 'idle' || (this.connection.status === 'error' &&
      (!this.connection.awaitingConfirmation || this.portalFailures >= 2));
    return this.lastDorm && offline && !this.recoveryPhase;
  }

  quietOutage() {
    // Passive browser synchronization can be throttled at night while a
    // reachable sign-in page still needs to offer manual authentication.
    const scope = this.network?.current;
    const canSignIn = this.connection.status === 'idle' && !this.connection.awaitingConfirmation &&
      scope?.portalVerified && this.network.usable(scope) && !this.portalFailures;
    return !canSignIn && this.savingPower();
  }

  trackQuiet() {
    if (this.disposed || this.suspended) return;
    const quiet = this.quietOutage();
    if (this.quietActive === quiet) return;
    this.quietActive = quiet;
    this.emit('guard-event', quiet ? 'quiet-enter' : 'quiet-exit', journalMedium(this.network?.current?.adapter));
    this.log('info', quiet ? '校园网暂不可用，进入夜间节能，网卡变化时立即复核。' :
      '退出夜间节能，按当前网络状态与守护设置继续检测。', true);
  }

  monitorDelay() {
    const cooldown = this.handoff?.cooldown(this.network?.current);
    if (cooldown && Number.isFinite(cooldown)) return cooldown;
    const base = super.monitorDelay();
    if (this.savingPower()) return Math.max(300000, base);
    return Math.max(base, this.failures ? Math.min(120000, 5000 * 2 ** Math.min(this.failures, 5)) : 0);
  }

  scheduleMonitor() {
    if (this.passiveAfterEdit || (this.handoff.wait && (!this.detachedProbe() || this.suspendedOnFreeWifi()))) return;
    if (!this.suspended) super.scheduleMonitor();
  }

  armMonitoring() {
    const scope = this.network?.current;
    if (this.settings.autoReconnect && !this.reconnectPaused && this.connection.status === 'connected' &&
        scope?.record && this.network.usable(scope) && !this.portalChanged(scope)) {
      const medium = scope.adapter.type;
      this.cancelDormWait();
      if (this.guardedSignal !== scope.signal || this.guardedMedium !== medium) {
        this.guardedSignal = scope.signal;
        this.guardedMedium = medium;
        this.emit('guard-event', 'guard-active', journalMedium(scope.adapter));
      }
      this.passiveAfterEdit = false;
      const switching = this.handoff.target;
      const recovered = this.handoff.verified(medium, scope, this.detachedProbe());
      if (recovered || (switching && switching === medium)) {
        this.cancelOutage();
        this.cancelLimitTimer();
        this.handoffEvent('recovered', medium);
        const stats = this.handoffStats;
        const elapsed = Math.max(0, this.now() - (stats.started ?? this.now()));
        this.log('info', '切网耗时 ' + elapsed + ' 毫秒，定时复核 ' + stats.checks + ' 次，发起认证 ' + stats.submissions + ' 次，合并重复检测 ' + stats.merged + ' 次。', false);
        this.log('success', medium === 'wired' ? '宿舍有线已恢复，守护已继续。' : '无线认证已恢复，守护已继续。', false);
      }
    }
    super.armMonitoring();
    this.prepareHandoff(scope);
  }

  stopMonitoring() {
    if (this.guardedSignal) this.emit('guard-event', 'guard-paused', journalMedium(this.network?.current?.adapter));
    this.guardedSignal = null;
    this.onlineSignal = null;
    if (this.network) this.network.keepWifi = false;
    this.cancelStartupRefresh();
    this.resetHandoff();
    super.stopMonitoring();
  }

  cancelLimitTimer() {
    if (this.limitTimer !== null) this.clearTimer(this.limitTimer);
    this.limitTimer = null;
  }

  resetHandoff() {
    this.incompleteLoginSignal = null;
    this.cancelDormWait();
    this.cancelOutage();
    this.cancelLimitTimer();
    this.releaseProbe?.invalidate();
    this.handoffSession.clear();
    this.preflight = null;
    this.limitPending = null;
    this.handoff.clear();
  }

  handoffEvent(event, medium = this.handoff.wait?.medium ?? this.handoff.target, evidence) {
    if (journalHandoff.has(event)) this.emit('guard-event', journalHandoff.get(event), medium);
    if (event === 'merged') this.handoffStats.merged++;
    if (event === 'check') this.handoffStats.checks++;
    this.emit('handoff-event', { event, medium, attempts:this.handoff.wait?.attempts ?? 0, ...evidence });
  }

  preflightFailed(proof, medium, reason, publish = true) {
    if (this.preflight !== proof || this.suspended || this.disposed) return;
    this.handoffEvent('portal-incomplete', medium);
    this.emit('guard-event', 'preflight-' + reason, medium);
    // Retry only an unfinished read of the same live wired session. No
    // independent timer, and no replay for a rejected proof or a changed list.
    const delay = preflightDelays[proof.retries];
    if (medium === 'wired' && delay && ['route','loading','read-timeout'].includes(reason) &&
        !this.handoffSession.identified()) proof.retryAt = this.now() + delay;
    proof.display = reason === 'cancelled' ? undefined : proof.retryAt ? 'retrying' : 'failed';
    if (publish) this.publish();
  }

  // The saved proof includes all peers. Re-enrol once after a manual
  // operation, without resetting a handoff that has already begun.
  recheckHandoffRoster(entry) {
    const scope = this.network?.current;
    if (!scope || this.disposed || this.suspended || this.handoff.wait || this.handoff.target || this.releaseProbe ||
        !this.deviceHandoff || !this.monitoring() || this.currentPortalOverview() !== entry ||
        !samePreflight(this.preflight,scope,this.currentAccount().username)) return;
    this.preflight = null;
    this.prepareHandoff(scope);
    if (!this.preflight) this.handoffSession.clear();
    this.publish();
  }

  prepareHandoff(scope) {
    if (!this.hasProvider && !this.devicePreflight) return;
    if (!this.monitoring() || this.handoff.wait || this.handoff.target || !this.networkPreferences.smartHandoff ||
        this.networkPreferences.mode === 'wired' || this.networkPreferences.wifiPreference === 'free' ||
        !this.handoff.source || !scope?.record || this.network.policy().freeOnly ||
        this.connection.status !== 'connected' || !this.network.usable(scope) || this.portalChanged(scope)) return;
    const account = this.currentAccount().username;
    const previous = this.preflight;
    const renewal = samePreflight(previous, scope, account);
    // Piggyback on confirmed status observations. Keep the last proof if
    // the foreground overview is temporarily unreadable during renewal.
    const retry = renewal && previous.retryAt && this.now() >= previous.retryAt &&
      this.now() - previous.checkedAt < proofInterval;
    if (renewal && ((!retry && this.now() - previous.checkedAt < proofInterval) || this.savingPower() || this.suspended)) return;
    if (!renewal) this.handoffSession.clear();
    const proof = this.preflight = { signal:scope.signal, account, index:scope.adapter.index, checkedAt:this.now(),
      address:scope.localAddress, adapter:keyOf(scope.adapter), retries:retry ? previous.retries + 1 : 0 };
    if (retry) this.emit('guard-event', 'preflight-retry', scope.adapter.type);
    const valid = () => this.preflight === proof && this.monitoring() && this.network.usable(scope) &&
      this.currentAccount().username === account && !this.handoff.target && !this.suspended;
    if (this.hasProvider) {
      proof.display = 'checking';
      let reason = 'incomplete';
      void this.handoffSession.prepare({ account, scope, valid, onFailure:code => { reason = code; } }).then(ok => {
        if (!valid()) return;
        if (!ok) return this.preflightFailed(proof, scope.adapter.type, reason);
        proof.display = undefined;
        this.handoffEvent('portal-match', scope.adapter.type);
        this.publish();
      });
    } else {
      // getPortalOverview joins a concurrent user-initiated read.
      const entry = this.currentPortalOverview();
      if (entry) {
        if (this.deviceHandoff) proof.display = 'checking';
        const inspect = async () => {
          // A fresh overview can omit its device card on renewal as well as
          // at login. Allow one delayed read per cycle, never on short retries.
          await this.getPortalOverview(entry.id, Boolean(this.deviceHandoff));
          if (!retry && this.deviceHandoff && valid() && !proof.inspected && this.currentPortalOverview() === entry) {
            await this.networkWait(1600);
            if (valid() && !this.savingPower() && !proof.inspected && this.currentPortalOverview() === entry) {
              await this.getPortalOverview(entry.id, true);
            }
          }
          if (this.deviceHandoff && valid() && !proof.inspected && this.currentPortalOverview() === entry) {
            this.preflightFailed(proof, scope.adapter.type, 'loading');
          }
        };
        void inspect().catch(() => {
          if (valid()) this.preflightFailed(proof, scope.adapter.type, 'incomplete');
        });
      }
    }
  }

  inspectDevice(scope, device) {
    const proof = this.preflight;
    if (!proof || proof.inspected || this.hasProvider || proof.signal !== scope.signal) return;
    const valid = () => this.preflight === proof && this.monitoring() && !this.handoff.target &&
      this.currentAccount().username === proof.account && this.network.usable(scope);
    if (!valid()) return;
    if (device.account !== proof.account.toLowerCase()) {
      // A read-only overview may still be followed by an account-matched
      // observation. A live writer, however, must discard any prior proof.
      if (this.deviceHandoff || this.handoffSession.identified()) {
        proof.inspected = true;
        this.handoffSession.clear();
        this.preflightFailed(proof, scope.adapter.type, 'identity');
      }
      return;
    }
    proof.inspected = true;
    if (this.deviceReader || this.deviceHandoff) {
      if (!matchesLocalDevice(scope, device) || typeof device.entry !== 'string' ||
          !isDeviceEntry(URL.parse(device.entry))) {
        this.handoffSession.clear();
        this.preflightFailed(proof, scope.adapter.type, 'identity');
        return;
      }
      const { account, count } = device;
      const overview = this.currentPortalOverview();
      const current = () => valid() && !this.suspended && !scope.signal.aborted &&
        this.networkPreferences.smartHandoff && !this.handoff.wait && !!overview &&
        this.currentPortalOverview() === overview && overview.signal === scope.signal;
      const readOnlyList = async (_scope, onFailure) => {
        const sessions = await this.deviceReader({ observer:this.network.observer, scope, current, account, count, onFailure });
        return { account, sessions, complete:Array.isArray(sessions) && sessions.length === count };
      };
      let reason = 'incomplete';
      if (this.deviceHandoff && proof.display !== 'checking') {
        proof.display = 'checking';
        this.publish();
      }
      void this.handoffSession.prepare({ account, scope, valid:current, count, readOnlyList,
        onFailure:code => { reason = code; } }).then(ok => {
        if (!current()) return;
        proof.adapterMatched = true;
        if (ok) {
          proof.display = undefined;
          this.handoffEvent('portal-match', scope.adapter.type, { adapterMatched:true });
        } else this.preflightFailed(proof, scope.adapter.type, reason, false);
        this.log('info', ok ? (this.deviceHandoff ? '已核实本机原连接。切网满额时将再次核对后接续。' :
          '已核对本机原会话。当前为只读预览，满额时请手动接续。') :
          proof.retryAt ? '设备管理信息尚未就绪，将在守护时重新核实。' :
          this.handoffSession.identified() ? '管理路由暂不可用，保留原记录，切网前仍需重新核实。' :
          '已核对本机网卡，设备列表未能完整确认，满额时请手动接续。', false);
        this.publish();
      });
      return;
    }
    void inspectDeviceEntry(this.network, scope, device, valid).then(report => {
      if (!valid()) return;
      proof.adapterMatched = report.adapterMatched && report.entryReached && !report.loginRequired;
      this.handoffEvent(proof.adapterMatched ? 'portal-match' : 'portal-incomplete', scope.adapter.type, report);
      this.log('info', proof.adapterMatched ? '已核实本机认证网卡。校方单条会话下线尚未验证，满额时请手动接续。' :
        '暂时无法核实本机设备记录，满额时请手动接续。');
    }).catch(() => { if (valid()) this.handoffEvent('portal-incomplete', scope.adapter.type); });
  }

  refreshOnFocus(visible) {
    if (!this.handoff.wait) return this.refreshForegroundStatus(visible);
    this.handoffEvent('merged');
    return Promise.resolve(this.snapshot());
  }

  monitorTick() {
    if (!this.handoff.wait || this.detachedProbe()) return super.monitorTick();
    this.handoffEvent('merged');
    return Promise.resolve(this.snapshot());
  }

  detachedProbe() {
    return this.handoff.secondary && this.network?.observer.wireConnected === false;
  }

  canRetryHandoff(scope) {
    if (!this.monitoring() || !this.handoff.matches(scope)) return false;
    if (this.handoff.wait) return this.handoff.due();
    return this.handoff.interrupted?.medium === scope.adapter.type && !this.handoff.cooldown(scope);
  }

  cancelDormWait() {
    if (this.dormWait?.timer) this.clearTimer(this.dormWait.timer);
    this.dormWait = null;
  }

  // Only the observer can establish a new Windows profile. Stop the fast
  // checks after 30 s. A later link/route event or a click can still wake us.
  updateDormWait() {
    const driver = this.network?.observer;
    const w = this.handoff.wait;
    const row = driver?.ready && !this.reconnectPaused && !this.suspended && !this.disposed &&
      this.network.medium(this.networkPreferences.mode) === 'wireless' &&
      driver.rows.find(r => r.ssid === 'WIFI-STU' && this.network.accepts(r) && !this.network.forgotten.has(keyOf(r)));
    const changing = row && w?.suspended && w.medium === 'wireless' && w.ssid === 'WIFI-STU';
    const pending = identifying(row);
    if (!pending && !changing) {
      this.cancelDormWait();
      return false;
    }
    let watch = this.dormWait;
    if (!watch || watch.index !== row.index || watch.wait !== w) {
      this.cancelDormWait();
      watch = this.dormWait = { index:row.index, wait:w, started:this.now() };
      this.clearWifiRecovery();
      this.cancelBrowserSync();
      this.emit('guard-event', pending ? 'wifi-identifying' : 'wifi-rechecking', 'wireless');
    }
    const eligible = !changing || (this.handoff.sameDormTarget({ adapter:row, localAddress:w.dorm?.address }) &&
      row.addresses.length === 1 && (!w.writeStarted || w.released) && !w.phase && !this.handoff.secondary);
    const next = verificationOffsets.find(offset => watch.started + offset > this.now());
    if (!eligible || next === undefined) {
      if (watch.state !== 'unconfirmed') this.emit('guard-event', 'wifi-unconfirmed', 'wireless');
      watch.state = 'unconfirmed';
      if (watch.timer) this.clearTimer(watch.timer);
      watch.timer = null;
      return pending;
    }
    watch.state = pending ? 'identifying' : 'rechecking';
    if (!watch.timer) {
      watch.timer = this.setTimer(async () => {
        if (watch !== this.dormWait || this.disposed || this.suspended) return;
        watch.timer = null;
        driver.refresh?.();
        if (this.updateDormWait()) return this.publish();
        try { await this.runNetworkCheck({ recovery:true }); }
        catch (error) {
          if (watch === this.dormWait) this.log('warning', '宿舍无线暂未核实，等待网络恢复。', false, this.errorDetails(error));
        }
        if (watch === this.dormWait) this.publish();
      }, watch.started + next - this.now());
      watch.timer?.unref?.();
    }
    return pending;
  }

  deferAutomaticLogin(scope) {
    // Both normal and first-visit paths call this only after a fresh offline
    // response and source-route check. Never carry a release proof across IDs.
    const w = this.handoff.wait;
    if (w?.suspended && this.dormWait?.wait === w && this.monitoring() && !this.handoffReadOnly &&
        !this.passiveAfterEdit && !this.suspended && !this.lastStatusError && this.network.usable(scope) &&
        !this.network.isForgotten(scope) && !this.portalChanged(scope) &&
        this.sameReconnectIdentity(this.reconnectCredentials()) && this.handoff.rebindDorm(scope)) {
      this.handoffSession.clear();
      this.cancelDormWait();
      this.emit('guard-event', 'wifi-rebound', 'wireless');
      this.emit('guard-event', 'handoff-resumed', 'wireless');
      this.log('info', w.reason, false);
      this.scheduleLimitCheck(this.handoff.due());
      this.publish();
      return true;
    }
    return this.handoffReadOnly || this.passiveAfterEdit || this.handoff.cooldown(scope) ||
      (this.handoff.wait && !this.canRetryHandoff(scope));
  }

  // A click while waiting is an early check, never an acknowledgement
  // that a device has been released or permission to start a new round.
  resumeLimitedConnection(account) {
    const w = this.handoff.wait;
    if (this.dormWait && this.sameReconnectIdentity(account)) {
      if (!this.busy && !this.networkRunning && !this.suspended && !this.dormWait.manual) {
        const watch = this.dormWait;
        watch.manual = true;
        this.network.observer.refresh?.();
        this.emit('guard-event', 'manual-continue', 'wireless');
        void this.runNetworkCheck({ recovery:true }).catch(error => {
          this.log('warning', '重新核验宿舍无线失败，请检查当前网络。', false, this.errorDetails(error));
        }).finally(() => { watch.manual = false; });
      }
      return true;
    }
    if (!w || !this.sameReconnectIdentity(account)) return false;
    if (w.suspended || this.suspended || !this.monitoring() || this.busy || this.networkRunning ||
        w.phase || w.checking || w.manualCheck) return true;
    const matching = this.campusLinks()?.some(adapter => adapter.addresses.some(localAddress =>
      (!w.address || localAddress === w.address) && this.handoff.matches({ adapter, localAddress })));
    if (!matching) return true;
    w.manualCheck = true;
    if (w.retryAt !== null) w.retryAt = this.now();
    this.emit('guard-event', 'manual-continue', w.medium);
    this.log('info', '已合并手动连接，立即复核本轮接续，保留剩余认证次数。', false);
    this.scheduleLimitCheck(true);
    return true;
  }

  // One deadline owns a limited handoff. A busy operation drains the due
  // check on completion instead of starting another polling loop.
  scheduleLimitCheck(immediate = false) {
    this.cancelLimitTimer();
    const w = this.handoff.wait;
    if (!w || w.suspended || !this.monitoring() || this.suspended || this.limitPending ||
        (this.handoff.secondary && !this.canCheckWired() && w.phase !== 'recovering')) return;
    const quiet = this.savingPower() || (this.lastDorm && isQuiet(this.preferences.value.quiet, this.now()));
    const passive = quiet ? 300000 : 60000;
    const remaining = (w.manualUntil ?? w.retryAt) - this.now();
    const delay = immediate || w.phase === 'recovering' ? 0 :
      w.phase === 'verifying' ? Math.max(0, (w.verifyAt ?? 0) - this.now()) :
      w.phase === 'manual' ? Math.max(0, remaining) :
      w.retryAt === null || w.phase === 'uncertain' ? passive :
      remaining > 0 ? remaining : this.portalFailures === 1 ? 5000 : quiet ? passive : 30000;
    if (w.retryAt !== null || w.phase === 'verifying') this.emit('guard-event', 'handoff-scheduled', w.medium);
    const timer = this.limitTimer = this.setTimer(async () => {
      if (this.limitTimer !== timer || w !== this.handoff.wait || !this.monitoring() || this.suspended) return;
      this.limitTimer = null;
      if (w.retryAt !== null || w.phase === 'verifying') this.emit('guard-event', 'handoff-tick', w.medium);
      if (this.busy || this.networkRunning) {
        this.limitPending = w;
        this.handoffEvent('merged');
        return;
      }
      try {
        w.manualCheck = false;
        if (w.phase === 'manual') {
          if (this.now() >= w.manualUntil) {
            this.handoff.assist('cancel');
            w.reason = '处理时间已到，按剩余次数复核。';
          }
          return;
        }
        if (w.phase === 'verifying') {
          await this.tryRelease(w);
          if (this.handoff.wait !== w || w.phase || !this.handoff.due()) return;
        }
        if (w.phase === 'recovering') {
          await this.restoreWifi(w);
          return;
        }
        this.handoffEvent('check');
        w.checking = Boolean(this.handoff.due());
        if (this.handoff.secondary) {
          const passive = !w.checking;
          if (this.canCheckWired()) await this.checkWiredReturn();
          // A wired status read cannot confirm that the old Wi-Fi is still
          // online. Refresh it at the passive cadence, never reacquire a slot.
          if (passive && w === this.handoff.wait && this.handoff.secondary && this.network.current?.adapter.type === 'wireless') {
            await this.refreshForegroundStatus(() => this.handoff.wait === w && !this.suspended && this.monitoring());
          }
        } else if (this.handoff.due() && !this.portalChanged(this.network.current)) {
          await this.runNetworkCheck({ recovery:true });
        } else await this.refreshForegroundStatus(() => w === this.handoff.wait && this.monitoring() && !this.suspended);
      } catch (error) {
        if (w === this.handoff.wait) this.log('warning', '切网状态暂时无法核实，稍后再检查。', false, this.errorDetails(error));
      } finally {
        if (w === this.handoff.wait && this.limitTimer === null) {
          w.checking = false;
          this.scheduleLimitCheck();
          this.publish();
        }
      }
    }, delay);
    timer?.unref?.();
  }

  resumeNetworkCheck() {
    if (!this.busy && !this.networkRunning && this.limitPending) {
      const due = this.limitPending;
      this.limitPending = null;
      if (due === this.handoff.wait) this.scheduleLimitCheck(true);
    }
    super.resumeNetworkCheck();
  }

  deferVerification(w, reason) {
    const next = verificationOffsets.find(offset => w.verifyStarted + offset > this.now());
    if (next === undefined) return this.endVerification(w, reason);
    w.verifyAt = w.verifyStarted + next;
    w.phase = 'verifying';
    w.reason = reason === 'route' ? '等待设备管理路由就绪，保留原连接记录。' : '读取在线设备超时，稍后重新核实。';
    this.emit('guard-event', 'verify-' + reason, w.medium);
    if (w.verifyReason !== reason) this.log('info', w.reason, false);
    w.verifyReason = reason;
  }

  async tryRelease(w) {
    w.verifyAt = null;
    w.lastProbe = this.now();
    // Allow a late timer tick, never resurrect the probe after a long sleep.
    if (this.now() - w.verifyStarted > verificationOffsets.at(-1) + 250) {
      this.endVerification(w, w.verifyReason ?? 'route');
      return;
    }
    if (this.beforeAutomaticRelease?.() === false) return this.deferVerification(w, 'loading');
    const account = this.currentAccount();
    const network = this.network;
    const medium = w.medium;
    const probe = this.releaseProbe = new YibinNetwork(network.observer, { request:network.request, resolve:network.resolve });
    const generation = this.wifiGeneration;
    let timeout;
    let routeMissing = false;
    probe.routeUnavailable = () => { routeMissing = true; };
    const valid = () => this.handoff.wait === w && this.releaseProbe === probe && generation === this.wifiGeneration &&
      !this.suspended && this.monitoring() && !this.handoffReadOnly && this.networkPreferences.smartHandoff === true &&
      this.currentAccount().username === account.username && this.network.observer.wireConnected === (w.medium === 'wired');
    this.busy = true;
    try {
      const scope = await probe.open(defaultProfile, account.parameters, { ...this.networkPreferences, mode:w.medium });
      if (!scope && routeMissing && valid() && w.phase === 'verifying' && !w.writeStarted &&
          this.campusLinks()?.some(adapter => adapter.addresses.includes(w.address) &&
            this.handoff.matches({ adapter, localAddress:w.address }))) {
        this.deferVerification(w, 'route');
        return;
      }
      const current = () => valid() && probe.usable(scope) && this.handoff.matches(scope) &&
        !network.isForgotten(scope) && !this.portalChanged(scope) && Boolean(scope.record || scope.upgraded) &&
        scope.localAddress === w.address;
      if (!current() || !this.sameReconnectIdentity(this.reconnectCredentials())) return;
      const verifyTarget = async () => {
        const status = await this.operation(defaultProfile, 'status', { parameters:account.parameters,
          networkRequester:probe.requester(scope, defaultProfile, 3500), approvedPortal:defaultProfile.homepage, yibin:true });
        if (!current() || !status.portalUrl || new URL(status.portalUrl).origin !== new URL(defaultProfile.homepage).origin ||
            (await probe.sourceRoute(scope, status.portalUrl)).localAddress !== scope.localAddress) return null;
        return status.online;
      };
      const phase = step => {
        if (!current()) return;
        w.phase = step;
        w.reason = { verifying:'正在核实本机原连接', releasing:'正在释放本机原连接', confirming:'正在确认原会话是否已释放' }[step];
        if (step === 'verifying') this.emit('guard-event', 'verify-start', medium);
        if (step === 'confirming') this.emit('guard-event', 'verify-confirming', medium);
        this.handoffEvent(step);
        this.publish();
      };
      let dispatch = 'none';
      const onDispatch = state => {
        if (state === 'unknown' && !w.writeStarted) this.emit('guard-event', 'release-start', medium);
        dispatch = state;
        w.writeStarted = state === 'admitted' || state === 'unknown';
      };
      const verifyRoute = async () => {
        if (!current()) return false;
        const route = await probe.sourceRoute(scope, defaultProfile.homepage);
        return current() && route.localAddress === w.address;
      };
      // A stalled management request must not hold the application busy.
      // Revoking the probe also revokes the provider's last dispatch guard.
      const expired = new Promise(resolve => {
        const cancel = () => {
          const attempts = dispatch === 'none' ? 0 : 1;
          resolve({ status:'cancelled', attempts, matches:attempts, dispatch });
        };
        scope.signal.addEventListener('abort', cancel, { once:true });
        timeout = this.setTimer(() => probe.invalidate(), 12000);
        timeout?.unref?.();
      });
      const result = await Promise.race([expired, this.handoffSession.release({
        account:account.username, scope, valid:current, verifyTarget, verifyRoute, phase, onDispatch,
      })]);
      if (this.handoff.wait !== w) return;
      if (current() && !w.writeStarted && result.attempts === 0 && result.dispatch === 'none') {
        if (result.status === 'retry' && ['route','read-timeout'].includes(result.reason)) {
          this.deferVerification(w, result.reason);
          return;
        }
        if (result.status === 'manual' && result.reason) {
          this.endVerification(w, result.reason);
          return;
        }
      }
      const admitted = result.dispatch === 'unknown' ? null : Number(result.dispatch === 'admitted');
      this.handoffEvent(result.status, medium, { dispatch:result.dispatch, releaseAttempts:result.attempts, admitted });
      const summary = admitted === null ? '无法确认请求是否放行' : '本地放行 ' + admitted + ' 次';
      this.log('info', '本机原会话匹配 ' + result.matches + ' 条，尝试释放 ' + result.attempts + ' 次，' + summary + '。', false);
      if (current() && ['online','gone','released'].includes(result.status)) {
        w.released = result.status !== 'online';
        if (w.released && this.handoff.secondary) this.markWifiReleased();
        w.phase = null;
        w.reason = w.released ? '原连接已释放，正在重新核实认证。' : '目标网络已认证，正在恢复守护。';
        w.retryAt = this.now();
      } else if (current() && result.status === 'blocked') {
        // Keep the original guard and login deadline. The release proof has
        // been spent, but this local refusal did not use a login retry.
        w.phase = null;
        w.reason = '下线请求被本地拦截，未发送。可手动核对本机原连接。';
        this.log('warning', w.reason, false);
      } else if (w.writeStarted || result.status === 'uncertain') {
        this.holdUncertain(w, result.dispatch === 'blocked');
      }
    } catch {
      if (this.handoff.wait === w && w.writeStarted) this.holdUncertain(w);
    } finally {
      if (this.handoff.wait === w && !w.verifyAt && ['verifying','releasing','confirming'].includes(w.phase)) {
        this.endVerification(w, 'incomplete');
      }
      if (timeout !== undefined) this.clearTimer(timeout);
      probe.invalidate();
      this.releaseProbe = null;
      this.busy = false;
      this.resumeNetworkCheck();
    }
  }

  endVerification(w, reason) {
    this.handoffSession.clear();
    w.phase = null;
    w.reason = ({
      route:'未能确认设备管理路由', 'read-timeout':'读取设备名单超时', expired:'设备管理授权已失效',
      peers:'其他设备的会话发生变化', identity:'本机原会话身份不匹配',
    })[reason] ?? '设备名单不完整';
    w.reason += '，未自动下线。可手动核对原连接。';
    this.emit('guard-event', 'verify-' + reason, w.medium);
    this.log('warning', w.reason, false);
  }

  holdUncertain(w, blocked = false) {
    if (w.phase !== 'uncertain') this.emit('guard-event', 'release-uncertain', w.medium);
    if (w.writeStarted && this.handoff.secondary) this.markWifiReleased();
    w.phase = 'uncertain';
    w.reason = !blocked ? '未能确认释放结果，仅检查网络，请核对在线设备。' :
      '下线请求未发送，设备列表复核异常，仅检查网络，请核对在线设备。';
    w.retryAt = null;
    w.canAssist = false;
    this.log('warning', w.reason, false);
  }

  markWifiReleased() {
    this.resetNetworkConnection();
    this.recoveryPhase = null;
  }

  handleLimit(error, scope) {
    const first = !this.handoff.wait;
    if (scope.manual || error.code !== 'AUTH_REJECTED' || error.rejectionReason !== 'device-limit' ||
        !this.monitoring() || !this.handoff.limited(scope)) return false;
    const w = this.handoff.wait;
    this.handoffEvent('limit');
    if (first) {
      w.address = scope.localAddress;
      if (w.canAssist && this.networkPreferences.smartHandoff && !this.handoffReadOnly &&
          this.handoffSession.ready()[w.medium]) {
        w.verifyStarted = this.now();
        w.routeWakes = 0;
        w.phase = 'verifying';
        w.reason = '正在核实本机原连接';
      }
    } else if (w.released && this.handoff.secondary && w.attempts < this.handoff.maxAttempts) {
      this.requestRollback(w);
    }
    if (w.canAssist && !w.phase && !w.released && !w.writeStarted) {
      w.reason = this.networkPreferences.smartHandoff && !this.handoffReadOnly
        ? '原会话未核实，未自动下线。请手动核对本机原连接。'
        : '请核对原会话，必要时手动释放本机名额。';
    }
    this.loginFailures = 0;
    this.wiredFailures = 0;
    this.failures = 0;
    this.cancelMonitorTimer();
    this.cancelBrowserSync();
    this.clearWifiRecovery();
    this.scheduleLimitCheck(w.phase === 'recovering');
    return true;
  }

  limitMessage() {
    const { retryAt, attempts, phase, reason } = this.handoff.wait;
    if (phase) return reason;
    return retryAt === null ? '在线设备仍受限，已停止自动尝试，继续检测网络。' :
      '在线设备数量受限，等待原连接释放，' + Math.max(0, Math.ceil((retryAt - this.now()) / 1000)) + ' 秒后重试 ' + (attempts + 1) + '/' + this.handoff.maxAttempts + '。';
  }

  setSmartHandoff(enabled) {
    if (typeof enabled !== 'boolean' || !this.network) throw new Error('智能切网设置无效。');
    if (enabled === this.networkPreferences.smartHandoff) return this.snapshot();
    this.commit({ networkPreferences:{ ...this.networkPreferences, smartHandoff:enabled } });
    if (!enabled) {
      this.handoffSession.clear();
      this.preflight = null;
      this.releaseProbe?.invalidate();
      const w = this.handoff.wait;
      if (w?.writeStarted && !w.released) this.holdUncertain(w);
      else if (w?.phase === 'verifying') {
        w.verifyAt = null;
        w.phase = null;
        w.reason = '智能切网已关闭，继续按剩余次数核实认证。';
        this.scheduleLimitCheck(this.handoff.due());
      }
    } else this.prepareHandoff(this.network.current);
    return this.publish();
  }

  async handoffAction(action, openExternal) {
    const w = this.handoff.wait;
    if (!w || w.suspended || this.portalFailures >= 2 || !this.monitoring() || this.suspended || this.busy || this.networkRunning ||
        this.detachedProbe() || this.handoffReadOnly) throw new Error('当前没有可处理的切网任务。');
    if (action === 'devices' && w.phase === 'manual') {
      const scope = this.network.current;
      if (!this.network.usable(scope)) throw new Error('请先确认校园网连接。');
      await this.network.sourceRoute(scope, SELF_SERVICE_URL);
      if (this.handoff.wait !== w || w.suspended || w.phase !== 'manual' || !this.network.usable(scope)) throw new Error('切网任务已变化。');
      await openExternal(SELF_SERVICE_URL);
      return this.snapshot();
    }
    if (!this.handoff.assist(action)) throw new Error('切网任务已变化，请重新查看。');
    this.handoffEvent(action);
    if (action === 'continue') {
      w.released = true;
      if (this.handoff.secondary) this.markWifiReleased();
    }
    w.reason = action === 'assist' ? '等待你核对本机原会话，请勿操作其他设备。' :
      action === 'continue' ? '已收到处理确认，正在核实网络。' : '已恢复定时复核。';
    this.log('info', w.reason, false);
    this.scheduleLimitCheck(action === 'continue');
    return this.publish();
  }

  async onNetworkChanged(change = {}) {
    if (this.disposed || this.suspended || !this.network) return this.snapshot();
    const driver = this.network.observer;
    if (typeof driver.wireConnected === 'boolean' && this.wasWired !== driver.wireConnected) {
      this.passiveAfterEdit = false;
      this.emit('guard-event', driver.wireConnected ? 'wire-up' : 'wire-down', 'wired');
    }
    if (typeof driver.wireConnected === 'boolean' && this.wasWired !== driver.wireConnected &&
        this.monitoring() && !this.network.policy().freeOnly && this.networkPreferences.mode !== 'wired') {
      const mode = this.networkPreferences.mode;
      const source = this.network.current?.adapter;
      const retain = driver.wireConnected && mode === 'auto' && this.handoff.origin === 'wireless' &&
        source?.ssid === 'WIFI-STU' && this.handoff.source && driver.rows.some(r => r.index === source.index && sameNetwork(r, source));
      const hadWifi = this.network.keepWifi;
      this.network.keepWifi = Boolean(retain);
      if (!this.handoff.wait && !this.handoff.returnBudget) this.handoffStats = { started:this.now(), merged:0, checks:0, submissions:0 };
      const w = this.handoff.wait;
      if (w?.writeStarted && !w.released) this.holdUncertain(w);
      if (w?.phase === 'verifying' && w.medium !== (driver.wireConnected ? 'wired' : 'wireless')) {
        this.handoffSession.clear();
        w.verifyAt = null;
        w.phase = null;
        w.reason = null;
      }
      this.releaseProbe?.invalidate();
      this.handoff.link(driver.wireConnected, retain || hadWifi ? 'wireless' : mode);
      if (this.detachedProbe() && w?.released && w.phase !== 'uncertain') this.requestRollback(w);
      this.handoffEvent('start', driver.wireConnected ? 'wired' : 'wireless');
      this.cancelLimitTimer();
    }
    if (driver.wireConnected === true) {
      this.wasWired = true;
    } else if (driver.wireConnected === false && this.wasWired) {
      this.wasWired = false;
      this.cancelWiredCheck();
      if (this.networkPreferences.mode === 'auto' && this.handoff.origin !== 'wireless' &&
          !this.network.policy().freeOnly && !this.reconnectPaused) {
        this.log('warning', '宿舍有线物理链路已断开，立即检查校园 Wi-Fi。', false);
      }
    }
    this.syncHandoffLink();
    if (!change.routeOnly) {
      this.failures = 0;
      const wifi = driver.rows.find(r => r.type === 'wireless' && this.network.accepts(r));
      const association = wifi && keyOf(wifi);
      if (association && association !== this.lastAssociation) this.emit('guard-event', 'wifi-connected', journalMedium(wifi));
      this.lastAssociation = association;
      const dormProfile = upgraded(wifi) && !identifying(wifi) && wifi.addresses.some(usableAddress)
        ? association + ':' + wifi.index : null;
      if (dormProfile && dormProfile !== this.lastDormProfile) this.emit('guard-event', 'dorm-profile-ready', 'wireless');
      this.lastDormProfile = dormProfile;
      const medium = this.network.medium(this.networkPreferences.mode);
      const row = this.campusLinks()?.find(r => r.type === medium);
      const addressKey = row ? keyOf(row) + ':' + row.index + ':' + row.addresses.join(',') : medium;
      if (addressKey !== this.addressKey) {
        this.portalFailures = 0;
        this.freeParameterFailures = 0;
        if (medium === 'wired' && !row) this.log('info', '网线已连接，等待获取有效的 IPv4 地址。', false);
      }
      if (row && addressKey !== this.addressKey) {
        this.emit('guard-event', 'address-ready', journalMedium(row));
        this.lastDorm = accessType(row).startsWith('dorm-');
        this.log('info', this.lastDorm ? '宿舍网卡地址已就绪，正在确认认证路由。' :
          accessType(row) === 'free' ? '已识别免费校园网，正在确认路由。' : '非校园无线网络，未提交账号。', false);
      }
      this.addressKey = addressKey;
    }
    const result = await super.onNetworkChanged(change);
    // Cable insertion and delayed DHCP can leave the Wi-Fi observation unchanged.
    const updated = await this.maybeCheckWired(result);
    // Link-only changes can leave the active Wi-Fi observation unchanged.
    this.scheduleStartupRefresh();
    const waiting = this.handoff.wait;
    if (waiting?.phase === 'verifying' && waiting.verifyAt && waiting.verifyReason === 'route' &&
        !waiting.suspended && !this.releaseProbe && waiting.routeWakes < verificationOffsets.length &&
        this.now() - waiting.lastProbe >= 250 && this.now() < waiting.verifyAt) {
      waiting.routeWakes++;
      this.scheduleLimitCheck(true);
    }
    if (this.handoff.wait && this.limitTimer === null && !this.releaseProbe) {
      this.handoff.wait.checking = false;
      this.scheduleLimitCheck();
      if (this.detachedProbe()) this.scheduleMonitor();
    }
    this.trackQuiet();
    return updated;
  }

  suspendNetwork() {
    this.suspended = true;
    this.cancelDormWait();
    this.handoff.interrupt();
    this.portalFailures = 0;
    this.freeParameterFailures = 0;
    this.releaseProbe?.invalidate();
    this.handoffSession.clear();
    this.preflight = null;
    if (this.handoff.wait?.writeStarted && !this.handoff.wait.released) this.holdUncertain(this.handoff.wait);
    this.limitPending = null;
    this.cancelLimitTimer();
    this.clearWifiRecovery();
    this.cancelWiredCheck();
    this.wifiGeneration++;
    this.cancelBrowserSync();
    this.cancelStartupRefresh();
    this.cancelOutage();
    this.cancelMonitorTimer();
    this.network?.invalidate();
  }

  async resumeNetwork() {
    this.suspended = false;
    this.failures = 0;
    if (this.network) {
      if (typeof this.network.observer.wireConnected === 'boolean' && this.network.observer.wireConnected !== this.wasWired) {
        this.network.observation = null;
        return this.onNetworkChanged();
      }
      this.syncHandoffLink();
      this.network.observationChanged(this.networkPreferences.mode);
      this.resetNetworkConnection();
      try { return await this.runNetworkCheck({ recovery: true }); }
      finally { if (this.handoff.wait) this.scheduleLimitCheck(); }
    }
    return this.refreshStatus();
  }

  dispose() {
    this.clearWifiRecovery();
    this.cancelWiredCheck();
    this.syncBrowser = false;
    this.cancelBrowserSync();
    this.cancelStartupRefresh();
    this.cancelOutage();
    super.dispose();
  }

  async runNetworkCheck(options = {}) {
    if (this.suspended) return this.snapshot();
    if (this.updateDormWait()) {
      this.recoveryPhase = null;
      return this.publish();
    }
    if (this.dormWait && !this.busy && !this.networkRunning) {
      // A failed first-visit probe cannot block a fresh, read-only check
      // of the replacement profile. Authorization still requires rebindDorm.
      const row = this.network.observer.rows.find(r => r.index === this.dormWait.index);
      if (upgraded(row)) this.network.probed.delete(keyOf(row));
      options = { recovery:true, routeOnly:false };
    }
    if (this.suspendedOnFreeWifi()) {
      // The old task owns the entire retry budget. A different SSID can
      // supply status evidence, never automatic login or rollback authority.
      if (options.routeOnly) return super.runNetworkCheck(options);
      return this.refreshForegroundStatus(() => !this.suspended && this.suspendedOnFreeWifi());
    }
    if (this.network && options.recovery && (this.reconnectPaused || (!this.settings.autoReconnect && !this.settings.autoConnect))) {
      return this.maybeCheckWired(await this.refreshForegroundStatus(() => !this.suspended && !this.disposed));
    }
    const snapshot = await super.runNetworkCheck(options);
    if (this.detachedProbe() && this.handoff.wait && this.connection.status === 'idle' &&
        this.network.current?.portalVerified && this.network.usable(this.network.current) &&
        !this.lastStatusError && !this.handoff.wait.phase && this.handoff.wait.attempts < this.handoff.maxAttempts) {
      this.requestRollback(this.handoff.wait);
      this.scheduleLimitCheck(true);
    }
    return this.maybeCheckWired(snapshot);
  }

  maybeCheckWired(snapshot) {
    if (!this.canCheckWired() || this.busy || this.networkRunning || this.wiredRetryAt > this.now()) return snapshot;
    if (this.handoff.wait && this.handoff.secondary && (this.handoff.wait.phase && this.handoff.wait.phase !== 'uncertain' ||
        this.limitTimer !== null && !this.handoff.wait.checking)) return snapshot;
    return this.checkWiredReturn();
  }

  canCheckWired() {
    return !this.disposed && !this.suspended && !this.reconnectPaused && !this.wiredBlocked &&
      (this.networkPreferences.mode === 'wireless' || this.network?.keepWifi) &&
      this.network?.observer.wireConnected === true && !this.network.policy().freeOnly && this.currentAccount().username &&
      this.network.observer.rows.some(r => r.type === 'wired');
  }

  cancelWiredCheck() {
    this.wiredProbe?.invalidate();
    if (this.wiredTimer) this.clearTimer(this.wiredTimer);
    this.wiredTimer = null;
    this.wiredRetryAt = 0;
    this.wiredFailures = 0;
    this.wiredBlocked = false;
  }

  requestRollback(w) {
    w.suspended = false;
    w.phase = 'recovering';
    w.reason = '有线接续失败，正在恢复原无线。';
    this.handoffEvent('rollback', 'wireless');
    this.log('warning', w.reason, false);
  }

  async restoreWifi(w) {
    const source = this.handoff.source;
    const row = this.network.observer.rows.find(r => r.type === 'wireless' && r.ssid === 'WIFI-STU' &&
      r.index + ':' + keyOf(r) === source?.key && r.addresses.includes(source.address));
    if (!row || !this.handoff.secondary || !this.monitoring() || w.attempts >= this.handoff.maxAttempts) {
      this.holdUncertain(w);
      return;
    }
    // Reuse the original budget and bind recovery to the original adapter.
    this.wiredBlocked = true;
    this.handoff.secondary = false;
    this.handoff.target = w.medium = 'wireless';
    w.keys.wireless = source.key;
    w.restoreAddress = source.address;
    w.ssid = 'WIFI-STU';
    w.phase = null;
    w.canAssist = false;
    w.retryAt = this.now();
    w.checking = true;
    await this.runNetworkCheck({ recovery:true });
  }

  // Check the second interface without replacing the live Wi-Fi session, timer or proof.
  async checkWiredReturn() {
    const active = this.currentAccount();
    const generation = this.wifiGeneration;
    const observer = this.network.observer;
    const probe = this.wiredProbe = new YibinNetwork(observer, { request: this.network.request, resolve: this.network.resolve });
    probe.onLoginRequest = this.network.onLoginRequest;
    // Once the original Wi-Fi has disappeared, only this pinned wired
    // probe can tell whether a retained DHCP lease still reaches campus.
    const soleLink = () => this.handoff.secondary && !this.campusLinks()?.some(row => row.type === 'wireless');
    probe.routeUnavailable = () => { if (valid() && soleLink()) this.notePortalFailure(); };
    const valid = () => this.canCheckWired() && generation === this.wifiGeneration &&
      active.username === this.currentAccount().username && this.wiredProbe === probe;
    this.busy = true;
    this.publish();
    let scope;
    let submitting = false;
    const submissions = this.handoffStats.submissions;
    try {
      scope = await probe.open(defaultProfile, active.parameters, { ...this.networkPreferences, mode:'wired' }, { budget: 2500 });
      if (!valid() || !probe.usable(scope) || this.network.isForgotten(scope)) return this.snapshot();
      const perform = async (action, credentials = {}) => {
        const result = await this.operation(defaultProfile, action, { ...credentials, parameters: active.parameters,
          approvedPortal: defaultProfile.homepage, yibin: true, requireNewLogin: true,
          networkRequester: probe.requester(scope, defaultProfile, action === 'status' ? 3500 : 0) });
        if (!valid() || !probe.usable(scope) || !result.portalUrl ||
            new URL(result.portalUrl).origin !== new URL(defaultProfile.homepage).origin) return null;
        await probe.sourceRoute(scope, result.portalUrl);
        return valid() && probe.usable(scope) ? result : null;
      };
      let result = await perform('status');
      if (typeof result?.online === 'boolean') {
        this.emit('guard-event', 'portal-ready', 'wired');
        if (soleLink()) this.portalFailures = 0;
        this.log('info', '已通过有线网卡核实校园网认证入口。', false);
      }
      let credentials;
      if (result?.online === false && scope.record && !this.portalChanged(scope) && !this.wiredBlocked &&
          !this.handoffReadOnly && !this.passiveAfterEdit) {
        credentials = this.monitoring() ? this.reconnectCredentials() : this.networkStartup ? this.startupCredentials() : null;
        if (!credentials || !this.sameReconnectIdentity(credentials)) return this.snapshot();
        if (!this.handoff.reserve(scope)) return this.snapshot();
        submitting = true;
        this.handoffEvent('login', 'wired');
        this.wiredFailures++;
        this.log('info', '正在通过宿舍有线网卡提交认证。', false);
        result = await perform('login', { username: loginName(credentials.username, 'dorm-wired'), password: credentials.password });
      }
      if (result?.online !== true || !valid()) return this.snapshot();
      const prefs = { ...this.networkPreferences, mode:'auto' };
      const next = await this.network.open(defaultProfile, active.parameters, { ...prefs, mode:'wired' });
      if (!valid() || !this.network.usable(next) || !sameNetwork(next.adapter, scope.adapter) ||
          next.adapter.index !== scope.adapter.index || next.adapter.type !== 'wired') return this.snapshot();
      // This is a verified transfer, not a manual preference edit. Keep the
      // existing round through armMonitoring so its accounting finishes once.
      if (this.networkPreferences.mode !== 'auto') super.commit({ networkPreferences: prefs });
      this.network.keepWifi = false;
      next.mode = 'auto';
      this.network.invalidate();
      this.network.observationChanged('auto');
      next.signal = this.network.controller.signal;
      next.request = this.network.requester(next, defaultProfile, 0);
      this.network.current = next;
      this.network.proof = { scope: next, portal: new URL(result.portalUrl).origin };
      this.session = credentials && !result.alreadyOnline ? { ...credentials } : null;
      this.connection = { status: 'connected', message: result.message, checkedAt: new Date().toISOString(),
        ip: result.ip, portalUrl: result.portalUrl };
      this.networkStartup = false;
      this.lastDorm = true;
      this.rememberNewNetwork(next);
      this.portalSignal = this.onlineSignal = next.signal;
      this.emit('guard-event', this.session ? 'login-success' : 'login-existing', 'wired');
      this.cancelMonitorTimer();
      this.armMonitoring();
      this.cancelWiredCheck();
      this.log('success', this.session ? '宿舍有线认证成功。' : '已确认宿舍有线认证有效。', false);
      this.log('success', '宿舍有线已恢复，已切回自动模式。', false);
    } catch (error) {
      const wait = this.handoff.wait;
      if (valid()) this.recordFailure(error, submitting && this.handoffStats.submissions !== submissions, 'wired');
      if (valid() && submitting && error.code === 'PORTAL_PARAMETERS' &&
          this.handoffStats.submissions === submissions && this.wiredFailures) this.wiredFailures--;
      if (valid() && !submitting && soleLink() &&
          ['TIMEOUT','NETWORK_ERROR','NETWORK_ROUTE_UNAVAILABLE','STATUS_UNKNOWN'].includes(error.code)) this.notePortalFailure();
      if (valid() && submitting && probe.usable(scope) && this.handleLimit(error, scope)) {
        this.log('warning', '宿舍有线 · ' + this.limitMessage(), false, this.errorDetails(error));
      } else if (valid() && ['AUTH_REJECTED','CAPTCHA_REQUIRED','INVALID_PARAMETERS','CARRIER_REQUIRED'].includes(error.code)) {
        this.resetHandoff();
        this.wiredBlocked = true;
        const reason = rejectionMessages[error.rejectionReason] || '有线认证被拒绝。';
        if (wait?.released) {
          this.pauseReason = error.code === 'CAPTCHA_REQUIRED' ? 'captcha' : error.rejectionReason || 'unknown';
          this.reconnectPaused = true;
          this.stopMonitoring();
          this.resetNetworkConnection();
          this.log('warning', reason + '已停止自动认证，请核对账号状态。', false, this.errorDetails(error));
        } else this.log('warning', reason + '已停止有线重试，保留无线守护。', false, this.errorDetails(error));
      } else if (valid() && wait?.released && wait.attempts < this.handoff.maxAttempts && !wait.phase) {
        this.requestRollback(wait);
        this.scheduleLimitCheck(true);
      }
    } finally {
      if (submitting && (!valid() || !probe.usable(scope))) this.handoff.interrupt();
      if (submitting) this.handoff.inFlight = null;
      if (valid() && this.handoff.wait && this.handoff.secondary) {
        this.handoff.wait.checking = false;
        if (this.limitTimer === null) this.scheduleLimitCheck();
      } else if (valid() && !this.wiredBlocked) {
        if (this.wiredFailures >= 3) {
          this.wiredBlocked = true;
          this.log('warning', '有线认证连续三次失败，保留无线守护。', false);
        } else {
          const cooldown = this.handoff.cooldown(scope);
          const delay = cooldown && Number.isFinite(cooldown) ? cooldown : this.savingPower() ? 300000 : 30000;
          this.wiredRetryAt = this.now() + delay;
          if (this.wiredTimer) this.clearTimer(this.wiredTimer);
          this.wiredTimer = this.setTimer(() => {
            this.wiredTimer = null;
            if (this.canCheckWired()) void this.runNetworkCheck({ recovery:true, routeOnly:true }).catch(() => {});
          }, delay);
          this.wiredTimer?.unref?.();
        }
      }
      probe.invalidate();
      this.wiredProbe = null;
      this.busy = false;
      this.trackQuiet();
      this.scheduleMonitor();
      this.resumeNetworkCheck();
      if (!this.disposed) this.publish();
    }
    return this.snapshot();
  }

  commit(changes = {}) {
    const before = this.networkPreferences;
    const old = this.settings;
    const credential = this.credential;
    const memory = this.memoryCredential;
    // Welcome and the mode picker both commit the mode and its switch once.
    // A preference edit or a verified return to auto must keep a manual opt-out.
    if (before.mode !== 'wireless' && changes.networkPreferences?.mode === 'wireless') {
      const key = this.wifiBehaviorKey(changes.settings?.username);
      changes = { ...changes, networkPreferences: { ...changes.networkPreferences, [key]: 'join' } };
    }
    const previousBehavior = before[this.wifiBehaviorKey()];
    super.commit(changes);
    const behavior = this.networkPreferences[this.wifiBehaviorKey()];
    if ((memory !== this.memoryCredential && this.memoryCredential?.password) ||
        (previousBehavior !== 'join' && behavior === 'join')) this.wifiCleared = false;
    // Edits that still allow the same target cannot buy another set of attempts.
    const waiting = this.handoff.wait;
    if (waiting && old.username === this.settings.username && old.autoReconnect === this.settings.autoReconnect &&
        credential === this.credential && memory === this.memoryCredential) {
      const { mode, wifiPreference } = this.networkPreferences;
      if ((before.mode === mode && before.wifiPreference === wifiPreference) ||
          (waiting.medium === 'wireless' && mode !== 'wired' && waiting.ssid &&
            this.network.accepts({ type:'wireless', label:waiting.ssid }, false, wifiPreference)) ||
          (waiting.medium === 'wired' && mode === before.mode)) return;
    }
    if (before.mode !== this.networkPreferences.mode || previousBehavior !== behavior ||
        before.wifiPreference !== this.networkPreferences.wifiPreference || old.username !== this.settings.username ||
        old.autoConnect !== this.settings.autoConnect || old.autoReconnect !== this.settings.autoReconnect ||
        credential !== this.credential || memory !== this.memoryCredential) {
      if (this.handoff.wait && !this.handoff.secondary && (this.networkRunning || this.busy)) {
        // Saving a password is allowed during the final read. Its result
        // cannot authorize automatic submission with the replacement key.
        this.monitorGeneration++;
        this.network.invalidate();
        this.resetNetworkConnection();
      }
      if (this.handoff.wait) this.passiveAfterEdit = true;
      this.resetHandoff();
      const active = this.network?.current;
      if (old.username === this.settings.username && credential === this.credential && memory === this.memoryCredential &&
          this.monitoring() && this.connection.status === 'connected' && active?.record &&
          this.network.usable(active) && !this.portalChanged(active)) this.handoff.verified(active.adapter.type, active);
      this.clearWifiRecovery();
      this.wifiGeneration++;
      this.cancelWiredCheck();
    }
  }

  setGuardPaused(paused) {
    if (paused === true) {
      this.pauseReason = 'manual';
      this.clearWifiRecovery();
      this.cancelWiredCheck();
      this.wifiGeneration++;
    }
    return super.setGuardPaused(paused);
  }

  async disconnect(options) {
    this.pauseReason = 'logout';
    this.clearWifiRecovery();
    this.cancelWiredCheck();
    this.wifiGeneration++;
    return super.disconnect(options);
  }

  clearCredentials() {
    this.assertIdle();
    this.resetHandoff();
    this.clearWifiRecovery();
    this.cancelWiredCheck();
    this.wifiGeneration++;
    this.networkStartup = false;
    // Block the replacement scan as well as the one already in flight. Keep
    // the saved preference for the next explicit account or Wi-Fi choice.
    const before = this.wifiCleared;
    this.wifiCleared = true;
    try { return super.clearCredentials(); }
    catch (error) { this.wifiCleared = before; throw error; }
  }

  forgetNetwork(id) {
    this.assertIdle();
    if (this.networkPreferences.records.some(record => record.id === id)) {
      if (this.handoff.wait) this.passiveAfterEdit = true;
      this.resetHandoff();
    }
    return super.forgetNetwork(id);
  }

  setWifiPreference(wifiPreference) {
    this.assertIdle();
    if (!this.network || !wifiPreferences.includes(wifiPreference)) throw new Error('无线网络偏好无效。');
    if (this.networkPreferences.wifiPreference === wifiPreference) return this.snapshot();
    this.commit({ networkPreferences: { ...this.networkPreferences, wifiPreference } });
    if (this.network.medium(this.networkPreferences.mode) === 'wired' || this.network.policy().freeOnly) return this.publish();
    this.network.observation = null;
    this.network.probed.clear();
    void this.onNetworkChanged().catch(() => {});
    return this.publish();
  }

  setNetworkMode(mode) {
    this.assertIdle();
    if (['wired','wireless','auto'].includes(mode) && mode !== this.networkPreferences.mode) {
      if (this.network) this.network.keepWifi = false;
      this.cancelWiredCheck();
      this.network?.probed.clear();
    }
    const snapshot = super.setNetworkMode(mode);
    this.emit('wifi-ready');
    return snapshot;
  }

  wifiBehaviorKey(username = this.currentAccount().username) {
    return studentOnly(username) ? 'studentWifiBehavior' : 'wifiBehavior';
  }

  wifiCandidates() {
    if (this.network?.policy().freeOnly || this.networkPreferences.wifiPreference === 'free') return [campusSsid];
    // A missing DHCP lease during the wait must not make roaming pick a
    // different SSID. The normal preference returns after verification.
    const pending = this.handoff.wait;
    if (pending?.medium === 'wireless' && pending.ssid) return [pending.ssid];
    const trusted = this.networkPreferences.records.filter(r => r.type === 'wireless' && r.profileId === defaultProfile.id &&
      r.portal === new URL(defaultProfile.homepage).origin && accessType(r) === 'dorm-wifi').map(r => r.label);
    return [...new Set(['WIFI-STU', ...trusted, ...(this.networkPreferences.wifiPreference === 'dorm' ? [] : [campusSsid])])];
  }

  shouldJoinCampusWifi() {
    return !this.disposed && !this.suspended && !this.reconnectPaused &&
      (!this.wifiCleared || Boolean(this.selectedAccount?.password)) &&
      this.networkPreferences[this.wifiBehaviorKey()] === 'join' && this.network?.medium(this.networkPreferences.mode) === 'wireless' &&
      Boolean(this.currentAccount().username) && !this.network.observer.rows.some(r => r.type === 'wireless' &&
        (accessType(r) === 'unknown' || this.network.forgotten.has(keyOf(r))));
  }

  wifiPolicy() {
    const scope = this.network.current;
    const ssid = this.network.usable(scope) && scope.adapter.type === 'wireless' ? scope.adapter.label : '';
    const failure = this.wifiFailure;
    const failed = failure?.confirmed && this.network.observer.rows.some(row => keyOf(row) + ':' + row.index === failure.key);
    return { enabled: this.shouldJoinCampusWifi(), candidates: this.wifiCandidates(), busy: this.busy || this.networkRunning,
      preferDorm: !this.network.policy().freeOnly && this.networkPreferences.wifiPreference === 'prefer-dorm',
      quiet: this.savingPower(), generation: this.wifiGeneration,
      active: this.connection.status === 'connected' ? ssid : '',
      failed: failed && this.connection.status !== 'connected' ? failure.ssid : '' };
  }

  reportWifi(phase, target = '', reason = '') {
    const prev = this.wifiProgress;
    if (this.disposed || (prev.phase === phase && prev.target === target && prev.reason === reason)) return;
    this.wifiProgress = { phase, target, reason };
    if (phase === 'connecting') this.log('info', '正在连接 ' + target + '。', false);
    if (phase === 'address' && prev.phase === 'connecting' && prev.target === target) {
      this.log('info', '校园 Wi-Fi 已关联，等待地址和路由。', false);
    }
    if (phase === 'blocked' && reason) this.log('warning', reason, false);
    this.publish();
  }

  validatedSettings(input) {
    const next = super.validatedSettings(input);
    if (next.profileId !== defaultProfile.id) throw new Error('仅支持宜宾校区。');
    if (next.username) campusAccount(next.username);
    return next;
  }

  snapshot() {
    const result = super.snapshot();
    if (this.dormWait && !this.reconnectPaused) result.dormReadiness = this.dormWait.state;
    else if (this.handoff.wait && !this.handoff.wait.suspended && !this.detachedProbe() && this.portalFailures < 2) {
      result.deviceLimit = this.handoff.snapshot();
    }
    if (this.reconnectPaused) result.connection.pauseReason = this.pauseReason || 'manual';
    if (result.connection.status === 'error' && result.connection.awaitingConfirmation) {
      result.connection.canDisconnect = false;
      result.sessionUsername = undefined;
    }
    result.preferences = structuredClone(this.preferences.value);
    result.recovery = this.reconnectPaused ? 'paused' :
      this.quietOutage() ? 'quiet' : this.network?.waitingState(this.networkPreferences.mode) === 'wired-route' && !this.network.current ?
        'waiting-address' : this.recoveryPhase || (this.connection.status === 'error' ? 'failed' : 'idle');
    if (result.recovery === 'quiet' && this.missingFreeParameters()) result.quietReason = 'free-parameters';
    result.profiles = [publicProfile(defaultProfile, true)];
    if (result.network) {
      result.network.handoffReady = this.handoffReadOnly ? { wired:false, wireless:false } : this.handoffSession.ready();
      result.network.handoffIdentified = this.handoffSession.identified();
      result.network.handoffAdapterMatched = this.preflight?.adapterMatched === true;
      const scope = this.network.current;
      const access = this.network.usable(scope) ? accessType(scope.adapter) : 'unknown';
      result.network.access = access;
      result.network.activeMedium = access === 'unknown' ? null : scope.adapter.type;
      if (result.network.activeMedium && result.connection.status === 'connected') result.connection.ip ??= scope.localAddress;
      result.network.freeOnly = this.network.policy().freeOnly;
      result.network.wifiBehavior = this.networkPreferences[this.wifiBehaviorKey()];
      result.network.wifi = { ...this.wifiProgress, issue: this.network.observer.wifiIssue ?? null,
        checkingWired: Boolean(this.wiredProbe) };
      result.network.forgotten = Boolean(scope && this.network.isForgotten(scope));
      // Display only the live source's check. Capability in the opposite
      // direction is independent of this proof and grants no release rights.
      const proof = this.preflight;
      if (proof && !this.suspended && !this.handoffReadOnly && !this.handoff.wait && !this.handoff.target &&
          this.handoff.source && result.connection.monitoring && result.connection.status === 'connected' &&
          result.network.activeMedium === this.handoff.origin && !result.network.forgotten && !result.network.freeOnly &&
          result.network.smartHandoff && result.network.mode !== 'wired' && result.network.wifiPreference !== 'free' &&
          (access === 'dorm-wired' || upgraded(scope?.adapter)) &&
          samePreflight(proof, scope, this.currentAccount().username)) {
        const to = access === 'dorm-wired' ? 'wireless' : 'wired';
        const state = result.network.handoffReady[to] ? 'ready' :
          !result.network.handoffIdentified && (this.deviceHandoff || this.hasProvider) ? proof.display : undefined;
        if (state) result.network.handoffCheck = { to, state };
      }
      if (access === 'free' && !result.network.forgotten) {
        result.freeParametersMissing = this.freeParameterFailures > 0 && this.connection.status === 'error';
        result.freeNeedsLogin = Boolean(scope.portalVerified && this.connection.status === 'idle' &&
          !this.connection.awaitingConfirmation && !this.reconnectPaused && !this.handoff.wait &&
          !this.busy && !this.monitoring() &&
          !(this.networkStartup && this.settings.autoConnect && this.credential));
      }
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

  errorDetails(error) {
    if (error.code !== 'AUTH_REJECTED') return super.errorDetails(error);
    const reason = Object.hasOwn(rejectionMessages, error.rejectionReason) ? error.rejectionReason : 'unknown';
    return { code:error.code, reason, requests:[] };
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

  recordFailure(error, submitting, medium) {
    const code = error.code === 'PORTAL_PARAMETERS' ? 'portal-parameters' :
      error.rejectionReason === 'device-limit' ? 'login-limit' : submitting ? 'login-failure' : 'portal-failure';
    this.emit('guard-event', code, medium);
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
    if (access === 'free' && scope.adapter.ssid === campusSsid && usableAddress(scope.localAddress)) {
      context.freeAddress = scope.localAddress;
    }
    this.lastDorm = access.startsWith('dorm-');
    if (action === 'login') {
      if (this.handoffReadOnly) throw new CampusError('只读验收期间不提交认证。', 'READ_ONLY');
      if (scope.manual) {
        this.resetHandoff();
        this.loginFailures = 0;
      }
      const username = loginName(context.username, access);
      if (access !== 'free' && ((!scope.record && !scope.upgraded) || this.portalChanged(scope))) {
        if (!scope.manual || !await this.confirmDorm?.(scope.adapter)) throw new CampusError('尚未确认宿舍网络，未提交账号。', 'NETWORK_UNTRUSTED');
        if (!this.network.usable(scope)) throw new CampusError('网络已变化，请重新确认。', 'NETWORK_CHANGED');
        scope.confirmedDorm = true;
      }
      if (!this.handoff.reserve(scope)) throw new CampusError('在线设备受限，稍后再检查。', 'DEVICE_LIMIT_WAIT');
      if (!scope.manual && this.handoff.target) this.handoffEvent('login', scope.adapter.type);
      context = { ...context, username, requireNewLogin: true };
    }
    const submissions = this.handoffStats.submissions;
    try {
      const bootRead = action === 'status' && this.networkStartup && !scope.manual && scope.record && this.startupCredentials();
      const result = bootRead ? await this.readStartupStatus(profile, context, scope)
        : await this.operation(profile, action, { ...context, networkRequester: scope.request, approvedPortal: profile.homepage, yibin: true });
      if (action === 'status' && (typeof result.online !== 'boolean' || !result.portalUrl)) {
        throw new CampusError('校方认证状态暂未确认。', 'STATUS_UNKNOWN');
      }
      if (action === 'status' && this.network.usable(scope)) {
        if (this.portalSignal !== scope.signal || this.portalFailures) {
          this.portalSignal = scope.signal;
          this.emit('guard-event', 'portal-ready', journalMedium(scope.adapter));
        }
        if (!result.online) this.onlineSignal = this.guardedSignal = null;
        if (this.handoff.target && !scope.portalVerified && new URL(result.portalUrl).origin === new URL(profile.homepage).origin) {
          this.log('info', '已通过目标网卡核实校园网认证入口。', false);
        }
        this.portalFailures = 0;
        // A positive status read can still be followed by a second,
        // incomplete redirect on the login path of the same adapter.
        if (result.online || this.incompleteLoginSignal !== scope.signal) this.freeParameterFailures = 0;
      }
      if (result.online || action === 'login') this.incompleteLoginSignal = null;
      if (result.online && this.network.usable(scope) && (action === 'login' || this.onlineSignal !== scope.signal)) {
        this.onlineSignal = scope.signal;
        this.emit('guard-event', action === 'login' && !result.alreadyOnline ? 'login-success' : 'login-existing', journalMedium(scope.adapter));
      }
      if (result.online) { this.failures = 0; this.loginFailures = 0; this.freeParameterFailures = 0; }
      return result;
    } catch (error) {
      if (!this.network.usable(scope)) throw error;
      // ePortal reads the landing page again before submitting. Missing
      // parameters at that stage are not a failed credential submission.
      const preflight = action === 'login' && error.code === 'PORTAL_PARAMETERS' && this.handoffStats.submissions === submissions;
      this.incompleteLoginSignal = preflight && access === 'free' ? scope.signal : null;
      if (action === 'status' || action === 'login') {
        this.recordFailure(error, action === 'login' && !preflight, journalMedium(scope.adapter));
      }
      if ((action === 'status' || preflight) && access === 'free' && error.code === 'PORTAL_PARAMETERS') {
        this.notePortalFailure(true);
      } else if (action === 'status' && (['TIMEOUT','NETWORK_ERROR','NETWORK_ROUTE_UNAVAILABLE','STATUS_UNKNOWN'].includes(error.code) ||
          (this.suspendedOnFreeWifi() && ['UNKNOWN_RESPONSE','HTTP_ERROR','PORTAL_REDIRECT','NETWORK_PORTAL_CHANGED'].includes(error.code)))) {
        this.notePortalFailure();
      } else this.freeParameterFailures = 0;
      if (action === 'login' && this.handleLimit(error, scope)) {
        throw Object.assign(new CampusError(this.limitMessage(), error.code), { rejectionReason:'device-limit' });
      }
      this.failures++;
      if (preflight) throw error;
      if (action === 'login' && !scope.manual) this.loginFailures++;
      if (action === 'login' && (this.loginFailures >= 3 || ['AUTH_REJECTED', 'CAPTCHA_REQUIRED', 'INVALID_PARAMETERS'].includes(error.code))) {
        this.pauseReason = error.code === 'AUTH_REJECTED' ? error.rejectionReason || 'unknown' :
          error.code === 'CAPTCHA_REQUIRED' ? 'captcha' : error.code === 'INVALID_PARAMETERS' ? 'credentials' : 'failures';
        this.reconnectPaused = true;
        this.networkStartup = false;
        this.stopMonitoring();
        if (this.loginFailures >= 3 && error.code !== 'AUTH_REJECTED') {
          throw new CampusError('连续三次未恢复认证，已暂停守护，请检查网络后手动连接。', error.code);
        }
        if (error.code === 'AUTH_REJECTED') {
          const hint = access === 'free' && this.pauseReason === 'credentials'
            ? '免费校园网认证被拒绝，请检查学号和密码。' : rejectionMessages[this.pauseReason] || rejectionMessages.unknown;
          throw Object.assign(new CampusError(hint, error.code),
            { rejectionReason:this.pauseReason });
        }
      }
      throw error;
    } finally {
      if (action === 'login') {
        if (!this.network.usable(scope)) this.handoff.interrupt();
        this.handoff.inFlight = null;
      }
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
      if (this.saveConfirmedNetwork({ newOnly: true })) {
        this.log('info', '已核实认证入口并自动记住当前校园网。', false);
      }
    } catch (error) { this.log('warning', '当前校园网已认证，暂时无法保存网络记录。', false, this.errorDetails(error)); }
  }
}

module.exports = { YibinNetwork, YibinService, accessType, campusAccount, loginName };
