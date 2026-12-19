'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { randomId } = require('./online-protocol.cjs');

const sources = ['school', 'developer'];
const keyFor = (source, item) => source === 'school' ? item.fingerprint : item.id + ':' + item.revision;
const validKey = key => typeof key === 'string' && (/^[a-f0-9]{64}$/.test(key) ||
  (randomId(key.split(':')[0]) && /^[^:]+:[1-9]\d{0,15}$/.test(key)));

// Only opaque references are journalled. Source caches remain authoritative for content and read state.
class NoticeReminders {
  constructor({ directory, enabled, notify, onChange, onActivate }) {
    this.file = path.join(directory, 'notice-reminders.json');
    this.enabled = enabled;
    this.notify = notify;
    this.onChange = onChange;
    this.onActivate = onActivate;
    this.lists = new Map();
    this.snoozed = new Set();
    this.live = new Map();
    this.foreground = false;
    this.selected = null;
    this.batches = [];
    this.notified = new Set();
    this.muted = new Set();
    this.initialized = new Set();
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.batches = data.batches.filter(b => randomId(b?.token) && sources.includes(b.source) &&
        Array.isArray(b.keys) && b.keys.length && b.keys.length <= 32 && b.keys.every(validKey) &&
        Number.isInteger(b.total) && b.total >= b.keys.length && b.total <= 32).slice(0, 42);
      this.notified = new Set(data.notified.filter(validKey).slice(-256));
      this.muted = new Set(data.muted.filter(validKey).slice(-256));
      this.initialized = new Set(data.initialized.filter(s => sources.includes(s)));
    } catch { /* No prior queue. Adopt unread history without replaying it. */ }
  }

  save() {
    const temp = this.file + '.' + randomUUID() + '.tmp';
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(temp, JSON.stringify({ batches: this.batches, initialized: [...this.initialized],
        notified: [...this.notified], muted: [...this.muted] }), { flag: 'wx', mode: 0o600 });
      fs.renameSync(temp, this.file);
    } catch {
      try { fs.rmSync(temp, { force: true }); } catch { /* Keep state in memory. */ }
    }
  }

  remember(collection, keys) {
    for (const key of keys) collection.add(key);
    while (collection.size > 256) collection.delete(collection.values().next().value);
  }

  update(source, unread, legacy = false) {
    const items = new Map(unread.map(item => [keyFor(source, item), item]));
    this.lists.set(source, items);
    const first = !this.initialized.has(source);
    this.initialized.add(source);
    let changed = first;
    const known = new Set();
    for (const batch of this.batches) {
      if (batch.source !== source) continue;
      const remaining = batch.keys.filter(key => items.has(key));
      if (remaining.length !== batch.keys.length) {
        changed = true;
        batch.keys = remaining;
        if (!remaining.length) {
          this.retire(batch.token);
          this.snoozed.delete(batch.token);
        }
      }
      for (const key of remaining) known.add(key);
    }
    this.batches = this.batches.filter(batch => batch.keys.length);
    const archived = first && legacy ? unread.filter(item => legacy === true || legacy(item)).map(item => keyFor(source, item)) : [];
    if (archived.length) {
      this.batches.push({ source, keys: archived, token: randomUUID(), total: archived.length, archive: true });
      this.remember(this.muted, archived);
    }
    const added = [...items.keys()].filter(key => !known.has(key) && !archived.includes(key));
    if (added.length) {
      const batch = { source, keys: added, token: randomUUID(), total: added.length };
      this.batches.push(batch);
      changed = true;
      const fresh = added.filter(key => !this.notified.has(key) && !this.muted.has(key));
      // Pick the channel when we discover the batch. Focus changes may reveal
      // unread content, but must never reissue it as a Windows notification.
      if (fresh.length && !this.foreground && this.enabled() && this.notify) {
        this.dispatch(batch, fresh, fresh.map(key => items.get(key).title));
      } else {
        this.remember(this.muted, fresh);
      }
    }
    if (changed) this.save();
    this.publish();
  }

  dispatch(batch, keys, titles) {
    const token = batch.token;
    const delivery = { waiting: true };
    this.live.set(token, delivery);
    const finish = delivered => {
      if (!delivery.waiting || this.live.get(token) !== delivery) return;
      delivery.waiting = false;
      clearTimeout(delivery.timeout);
      // Failure is distinct from delivery. Keep the in-app reminder without a retry storm.
      this.remember(delivered ? this.notified : this.muted, keys);
      this.save();
      this.publish();
    };
    delivery.timeout = setTimeout(() => finish(false), 1800);
    delivery.timeout.unref?.();
    try {
      delivery.close = this.notify({ source: batch.source, token, titles }, finish, () => {
        finish(true);
        this.activate(token);
      });
    } catch { finish(false); }
  }

  retire(token) {
    const live = this.live.get(token);
    this.live.delete(token);
    if (live) {
      clearTimeout(live.timeout);
      try { live.close?.(); } catch { /* Windows may already have removed the notification. */ }
    }
  }

  preferencesChanged() {
    if (this.enabled()) return;
    for (const batch of this.batches) {
      if (this.live.get(batch.token)?.waiting) this.remember(this.muted, batch.keys);
      this.retire(batch.token);
    }
    this.save();
    this.publish();
  }

  setForeground(active) {
    if (this.foreground === active) return;
    this.foreground = active;
    if (active) this.snoozed.clear();
    this.publish();
  }

  activate(token) {
    const batch = this.batches.find(b => b.token === token && !b.archive);
    if (!batch) return;
    if (this.lastActivation?.token === token && Date.now() - this.lastActivation.time < 500) return;
    this.lastActivation = { token, time: Date.now() };
    this.batches = [batch, ...this.batches.filter(b => b !== batch)];
    this.selected = null;
    this.snoozed.delete(token);
    this.onActivate();
    this.publish();
  }

  defer(token) {
    if (!this.foreground || this.snapshot().pending?.token !== token) return;
    for (const batch of this.batches) this.snoozed.add(batch.token);
    this.publish();
  }

  snapshot() {
    const unreadCount = [...this.lists.values()].reduce((sum, list) => sum + list.size, 0);
    const eligible = b => !b.archive && !this.snoozed.has(b.token) && this.lists.has(b.source) && !this.live.get(b.token)?.waiting;
    // Only the same unread item may stay open across blur. A retracted
    // head must not silently advance to its successor in the background.
    const current = this.selected && this.batches.find(b => b.token === this.selected.token &&
      b.keys[0] === this.selected.key && eligible(b));
    const batch = current || (this.foreground && this.batches.find(eligible));
    return { unreadCount, pending: batch ? { ...batch, keys: [...batch.keys] } : null };
  }

  publish() {
    const state = this.snapshot();
    this.selected = state.pending && { token: state.pending.token, key: state.pending.keys[0] };
    const fingerprint = JSON.stringify(state);
    if (fingerprint === this.last) return;
    this.last = fingerprint;
    this.onChange(state);
  }

  dispose() {
    for (const delivery of this.live.values()) clearTimeout(delivery.timeout);
    this.live.clear();
  }
}

module.exports = { NoticeReminders, keyFor };
