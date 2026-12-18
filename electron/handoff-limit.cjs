'use strict';

const { keyOf } = require('./campus-network.cjs');

const delays = [3000, 7000, 15000, 30000, 60000];
const stableGuard = 30000;
const identity = row => row.index + ':' + keyOf(row);

// One short-lived handoff, scoped to the current guard. It never owns a
// password, a portal session or permission to authenticate on its own.
class HandoffLimit {
  constructor(now) {
    this.now = now;
    this.clear();
  }

  clear() {
    this.origin = null;
    this.source = null;
    this.target = null;
    this.secondary = false;
    this.wait = null;
    this.returnBudget = null;
    this.inFlight = null;
    this.interrupted = null;
  }

  get maxAttempts() { return delays.length; }

  verified(medium, scope, detached = false) {
    // A successful status poll on the existing Wi-Fi session says nothing
    // about a separate wired probe.
    if (!detached && this.target === 'wired' && this.origin === medium && medium === 'wireless' && this.secondary) return false;
    const recovered = Boolean(this.wait);
    // A bouncing cable can expose the original online session between two
    // refusals. Keep only the budget, never the old release authorization.
    let budget = this.returnBudget;
    if (recovered && medium === this.origin) {
      const { attempts, keys, retryAt, ssid, phase, dorm } = this.wait;
      budget = { attempts, keys, retryAt, ssid, dorm, phase:phase === 'uncertain' ? phase : null,
        until:this.now() + stableGuard };
    } else if (medium !== this.origin || (budget && this.now() >= budget.until)) budget = null;
    const interrupted = medium === this.origin && !recovered ? this.interrupted : null;
    this.clear();
    this.returnBudget = budget;
    this.interrupted = interrupted;
    this.origin = medium;
    const row = scope?.adapter;
    if (row && (medium === 'wired' || (row.ssid === 'WIFI-STU' && row.label === row.ssid))) {
      this.source = { key: identity(row), address: scope.localAddress };
    }
    return recovered;
  }

  interrupt() {
    // The previous POST may already have reached the school even though a
    // cable event invalidated its response. Never treat it as a refusal.
    if (this.inFlight) {
      this.interrupted = { ...this.inFlight, until:this.now() + stableGuard };
      this.inFlight = null;
    }
  }

  link(wired, mode) {
    const medium = wired ? 'wired' : 'wireless';
    if (this.inFlight?.medium !== medium) this.interrupt();
    this.secondary = wired && mode === 'wireless';
    if (!this.wait) {
      this.target = this.origin && this.origin !== medium ? medium : null;
      this.until = this.now() + 120000;
      if (this.target && this.interrupted && this.now() >= this.interrupted.until) this.interrupted = null;
      if (this.target && this.returnBudget) {
        const { until, ...budget } = this.returnBudget;
        this.returnBudget = null;
        if (this.now() < until) {
          this.wait = { ...budget, medium, checking:true, canAssist:false, allowEarlyWired:false,
            reason:budget.phase ? '原会话释放结果待确认，仅检查网络。' : null };
        }
      }
      return;
    }
    // Pulling a cable during a secondary probe leaves the original
    // wireless session alone. Retain the budget if the cable flaps.
    if (mode === 'wireless' && !wired && this.wait.medium === 'wired') {
      if (this.wait.phase === 'manual') this.assist('cancel');
      this.secondary = true;
      return;
    }
    if (medium !== this.wait.medium) {
      this.wait.canAssist = false;
      this.wait.manualUntil = null;
      if (this.wait.phase !== 'uncertain') this.wait.phase = null;
    }
    this.target = this.wait.medium = medium;
    this.wait.checking = wired;
  }

  matches(scope) {
    const row = scope?.adapter;
    return row && this.target === row.type && (!this.wait?.restoreAddress || this.wait.restoreAddress === scope.localAddress) &&
      (!this.wait?.dorm || row.type !== 'wireless' || this.sameDormTarget(scope)) &&
      (!this.wait?.keys[row.type] || this.wait.keys[row.type] === identity(row));
  }

  // Windows may replace an identifying NLM profile after association. Bind
  // the login budget to the original adapter and address across that change.
  sameDormTarget(scope) {
    const row = scope?.adapter;
    const dorm = this.wait?.dorm;
    return Boolean(dorm && row?.type === 'wireless' && row.index === dorm.index &&
      row.ssid === 'WIFI-STU' && row.label === row.ssid && row.savedProfile === true &&
      scope.localAddress === dorm.address && row.addresses.includes(dorm.address));
  }

  rebindDorm(scope) {
    const w = this.wait;
    if (!w?.suspended || w.medium !== 'wireless' || this.target !== w.medium || this.secondary ||
        w.phase || (w.writeStarted && !w.released) || !this.sameDormTarget(scope) || w.keys.wireless === identity(scope.adapter) ||
        scope.manual || !scope.pinned || !scope.upgraded || !scope.portalVerified || scope.freeOnly ||
        scope.adapter.addresses.length !== 1) return false;
    w.keys.wireless = identity(scope.adapter);
    w.suspended = false;
    w.checking = false;
    w.reason = '已重新核实宿舍无线，保留原重试次数。可手动核对原连接。';
    return true;
  }

  due() {
    const w = this.wait;
    return w && !w.suspended && !w.phase && w.retryAt !== null && w.attempts < delays.length && (this.now() >= w.retryAt ||
      (w.medium === 'wired' && w.allowEarlyWired));
  }

  cooldown(scope) {
    const last = this.interrupted;
    if (!last || last.medium !== scope?.adapter.type) return 0;
    return last.count > delays.length ? Infinity : Math.max(0, last.at + delays[last.count - 1] - this.now());
  }

  // Reserve before the request. A late result, cable bounce or a lost
  // response must not buy a second attempt.
  reserve(scope) {
    const w = this.wait;
    if (!w) {
      if (this.cooldown(scope)) return false;
      if (this.matches(scope)) this.inFlight = { medium:this.target, at:this.now(), count:(this.interrupted?.count ?? 0) + 1 };
      return true;
    }
    if (!this.matches(scope) || !this.due()) return false;
    w.keys[w.medium] = identity(scope.adapter);
    if (w.medium === 'wireless') w.ssid = scope.adapter.label;
    if (w.medium === 'wired') w.allowEarlyWired = false;
    w.attempts++;
    w.retryAt = w.attempts === delays.length ? null : this.now() + delays[w.attempts];
    w.checking = true;
    return true;
  }

  limited(scope) {
    if (!this.matches(scope) || (!this.wait && this.now() > this.until)) return false;
    this.wait ??= { medium: this.target, attempts: this.interrupted?.count ?? 0, keys: { [this.target]: identity(scope.adapter) },
      dorm: this.origin === 'wired' && scope.upgraded && scope.adapter.ssid === 'WIFI-STU'
        ? { index:scope.adapter.index, address:scope.localAddress } : undefined,
      ssid: this.target === 'wireless' ? scope.adapter.label : '',
      allowEarlyWired: this.target === 'wireless', canAssist: Boolean(this.source &&
        (this.target === 'wired' || (scope.adapter.ssid === 'WIFI-STU' && scope.adapter.label === scope.adapter.ssid))) };
    const w = this.wait;
    w.checking = false;
    w.reason = null;
    w.retryAt = w.attempts === delays.length ? null : this.now() + delays[w.attempts];
    return true;
  }

  assist(action) {
    const w = this.wait;
    if (!w?.canAssist || w.suspended || w.retryAt === null || w.checking) return false;
    if (action === 'assist' && !w.phase) {
      w.phase = 'manual';
      w.manualUntil = this.now() + 120000;
      w.remaining = Math.max(0, w.retryAt - this.now());
    } else if (w.phase === 'manual' && ['continue','cancel'].includes(action)) {
      w.phase = null;
      w.manualUntil = null;
      w.retryAt = this.now() + (action === 'continue' ? 0 : w.remaining);
    } else return false;
    return true;
  }

  snapshot() {
    if (!this.wait) return;
    const { medium, attempts, retryAt, checking, manualUntil, canAssist, phase: step, reason } = this.wait;
    const phase = step || (checking ? 'checking' : retryAt === null ? 'exhausted' : 'waiting');
    return { medium, attempts, maxAttempts: delays.length, active: !this.wait.suspended, retryAt: step ? null : retryAt, phase,
      canAssist: Boolean(canAssist && ['waiting', 'manual'].includes(phase)),
      ...(manualUntil ? { manualUntil } : {}), ...(reason ? { reason } : {}) };
  }
}

module.exports = { HandoffLimit };
