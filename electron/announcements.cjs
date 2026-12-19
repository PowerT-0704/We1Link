'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { randomId } = require('./online-protocol.cjs');

const REFRESH_INTERVAL = 10_000;
const REFRESH_SPREAD = 1_000;
const MAX_BACKOFF = 300_000;
const MAX_TIMER = 2_147_483_647;

function validHistory(value, now) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([id, entry]) =>
    randomId(id) && Number.isSafeInteger(entry?.revision) && entry.revision > 0 &&
    Number.isSafeInteger(entry.expiresAt) && entry.expiresAt > now));
}

class Announcements {
  constructor({ directory, preference, fetchNotices, onChange, notify, onActivate, now = Date.now, schedule = setTimeout, cancel = clearTimeout, random = Math.random }) {
    this.file = path.join(directory, 'online-announcements.json');
    this.fetchNotices = fetchNotices;
    this.preference = preference;
    this.onChange = onChange;
    this.notify = notify;
    this.onActivate = onActivate;
    this.now = now;
    this.schedule = schedule;
    this.cancel = cancel;
    this.random = random;
    this.failures = 0;
    this.generation = 0;
    this.all = [];
    this.notifications = new Map();
    this.visible = false;
    this.focused = false;
    this.history = { imported: false, acknowledged: {}, notified: {} };
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.history = { baseline: saved.baseline === true, imported: saved.imported === true, acknowledged: validHistory(saved.acknowledged, now()), notified: validHistory(saved.notified, now()) };
    } catch { /* A fresh or unreadable file can be initialized from the window's history. */ }
  }

  saveHistory() {
    for (const key of ['acknowledged', 'notified']) this.history[key] = validHistory(this.history[key], this.now());
    const directory = path.dirname(this.file);
    const temp = this.file + '.' + randomUUID() + '.tmp';
    try {
      fs.mkdirSync(directory, { recursive: true });
      fs.writeFileSync(temp, JSON.stringify(this.history), { flag: 'wx', mode: 0o600 });
      fs.renameSync(temp, this.file);
    } catch {
      try { fs.rmSync(temp, { force: true }); } catch { /* Leave the original file in place. */ }
      // The current process still remembers confirmations if the disk is unavailable.
    }
  }

  importHistory(legacy) {
    if (!this.history.imported) {
      this.history.acknowledged = validHistory(legacy, this.now());
      this.history.imported = true;
      this.saveHistory();
      this.publish();
    }
    return this.snapshot();
  }

  setScope({ settings, network }) {
    const campus = settings.profileId === 'builtin-cdut-yibin-ruijie';
    const medium = network && Object.hasOwn(network, 'activeMedium') ? network.activeMedium : network?.wireConnected ? 'wired' :
      network?.wireConnected === false && network.mode !== 'wired' && network.label ? 'wireless' : null;
    if (this.campus === campus && this.medium === medium) return;
    this.campus = campus;
    this.medium = medium;
    this.publish();
  }

  setWindowState(visible, focused) {
    if (this.visible === visible && this.focused === focused) return;
    this.visible = visible;
    this.focused = focused;
    this.publish();
  }

  relevant({ allNetworks = false } = {}) {
    const now = this.now();
    return this.all.filter(item => item.startsAt <= now && item.endsAt > now &&
      (item.audience === 'all' || this.campus) && (allNetworks || item.network === 'all' || item.network === this.medium));
  }

  snapshot() {
    const active = this.relevant();
    const confirmed = item => this.history.acknowledged[item.id]?.revision === item.revision;
    const requested = this.visible && active.find(item => item.id === this.requested?.id && item.revision === this.requested.revision);
    return {
      notices: this.preference ? active : active.filter(confirmed),
      unreadIds: active.filter(item => !confirmed(item)).map(item => item.id),
      pending: this.preference?.() !== 'off' && this.history.imported && this.visible && this.focused ? active.find(item => !confirmed(item)) ?? null : null,
      requested: requested || null,
    };
  }

  knownUpdate(item) {
    const known = Math.max(this.history.acknowledged[item.id]?.revision ?? 0, this.history.notified[item.id]?.revision ?? 0);
    return known > 0 && known < item.revision;
  }

  acknowledge(id, revision) {
    const active = this.relevant().find(item => item.id === id && item.revision === revision);
    if (!active) return;
    if (this.requested?.id === id && this.requested.revision === revision) this.requested = null;
    this.history.acknowledged[id] = { revision, expiresAt: active.endsAt };
    this.saveHistory();
    this.publish();
  }

  publish() {
    if (this.disposed) return;
    const active = this.relevant();
    const unread = active.filter(item => this.history.acknowledged[item.id]?.revision !== item.revision);
    for (const [key, close] of this.notifications) {
      if (!unread.some(item => item.id + ':' + item.revision === key)) {
        this.notifications.delete(key);
        close();
      }
    }
    const mode = this.preference?.();
    if (!this.suspended && this.history.imported && this.notify) {
      let changed = false;
      for (const item of unread) {
        if (this.history.notified[item.id]?.revision === item.revision) continue;
        this.history.notified[item.id] = { revision: item.revision, expiresAt: item.endsAt };
        changed = true;
        // The legacy callback also commits the channel choice on first sight.
        // A later blur must not replay a revision already offered in-app.
        if (this.focused || (mode && mode !== 'system')) continue;
        const close = this.notify(item, () => {
          if (this.disposed || !this.relevant().some(active => active.id === item.id && active.revision === item.revision)) return;
          this.requested = { id: item.id, revision: item.revision };
          this.onActivate();
          this.publish();
        });
        if (close) this.notifications.set(item.id + ':' + item.revision, close);
      }
      if (changed) this.saveHistory();
    }
    this.onChange(this.snapshot(), this.received && !this.suspended ? unread : null);
  }

  scheduleExpiry() {
    this.cancel(this.expiry);
    const now = this.now();
    const next = Math.min(...this.all.flatMap(item => [item.startsAt, item.endsAt]).filter(time => time > now));
    if (!Number.isFinite(next)) return;
    this.expiry = this.schedule(() => { this.publish(); this.scheduleExpiry(); }, Math.min(MAX_TIMER, Math.max(1, next - now)));
    this.expiry?.unref?.();
  }

  start() {
    if (this.disposed || this.suspended || this.request || this.nextAt !== undefined) return;
    // Spread simultaneous starts once. All subsequent healthy polls are
    // measured from the actual start of the previous request.
    this.scheduleRefresh(this.now() + Math.floor(this.random() * REFRESH_SPREAD));
  }

  scheduleRefresh(at) {
    this.cancel(this.timer);
    this.nextAt = at;
    this.timer = this.schedule(() => { void this.refresh(); }, Math.max(1, at - this.now()));
    this.timer?.unref?.();
  }

  refreshIfStale() {
    if (this.request) return this.request;
    if (this.nextAt > this.now()) return;
    return this.refresh();
  }

  networkRestored() {
    // Do not postpone a healthy poll or replace a server Retry-After.
    if (!this.failures || this.suspended || this.request || this.disposed ||
        this.throttledUntil > this.now()) return;
    this.retryAt = undefined;
    this.scheduleRefresh(Math.min(this.nextAt, this.now() + Math.floor(this.random() * REFRESH_SPREAD)));
  }

  refresh() {
    if (this.disposed || this.suspended) return;
    if (this.request) return this.request;
    const started = this.now();
    if (this.retryAt > started) {
      this.scheduleRefresh(this.retryAt);
      return;
    }
    const generation = this.generation;
    let nextAt = started + REFRESH_INTERVAL;
    this.cancel(this.timer);
    this.request = Promise.resolve().then(() => {
      if (!this.disposed && generation === this.generation) return this.fetchNotices();
    }).then(items => {
      if (this.disposed || generation !== this.generation) return;
      // Developer data must never select the portal-specific rendering branch.
      this.all = items.map(item => {
        if (!Object.hasOwn(item, 'source')) return item;
        const { source, ...notice } = item;
        return notice;
      });
      this.received = true;
      if (this.preference && !this.history.baseline) {
        this.history.baseline = true;
        this.history.imported = true;
        // Windows may identify the network after the first fetch. A later scope change
        // should only reveal history, while scheduled notices and proven updates stay new.
        for (const item of this.relevant({ allNetworks: true })) {
          if (!this.knownUpdate(item)) this.history.acknowledged[item.id] = { revision: item.revision, expiresAt: item.endsAt };
        }
        this.saveHistory();
      }
      this.publish();
      this.scheduleExpiry();
      this.failures = 0;
      this.retryAt = undefined;
      this.throttledUntil = undefined;
    }).catch(error => {
      if (this.disposed || (generation !== this.generation && !error?.retryAt)) return;
      // Keep the last successful list until expiry. Never bypass Retry-After
      // on focus or wake, even if it is longer than the local backoff.
      this.failures = Math.min(5, this.failures + 1);
      const delay = Math.min(MAX_BACKOFF, REFRESH_INTERVAL * 2 ** this.failures);
      this.throttledUntil = error?.retryAt;
      this.retryAt = Math.max(this.now() + delay, this.throttledUntil || 0) + Math.floor(this.random() * REFRESH_SPREAD);
      nextAt = this.retryAt;
    }).finally(() => {
      this.request = null;
      if (this.disposed || this.suspended) return;
      // Discard an in-flight response from before suspend and replace it once.
      if (generation !== this.generation) return this.refresh();
      this.scheduleRefresh(nextAt);
    });
    return this.request;
  }

  suspend() {
    this.generation++;
    this.suspended = true;
    this.cancel(this.timer);
  }

  resume() {
    if (!this.suspended) return this.refreshIfStale();
    this.suspended = false;
    // The network may have recovered while asleep. Only a server deadline
    // should block the first post-wake check.
    this.retryAt = this.throttledUntil;
    return this.refresh();
  }

  dispose() {
    this.disposed = true;
    this.cancel(this.timer);
    this.cancel(this.expiry);
    for (const close of this.notifications.values()) close();
    this.notifications.clear();
  }
}

module.exports = { Announcements };
