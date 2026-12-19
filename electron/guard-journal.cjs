'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MAX_BYTES = 4 * 1024 * 1024;
const RETENTION_MS = 48 * 60 * 60 * 1000;
const MAX_COUNT = 999999;
const MAX_BATCH_ROWS = 256;
const media = new Set(['wired', 'wireless', 'free', 'unknown']);
const failures = new Set([
  'portal-parameters', 'portal-failure', 'login-limit', 'login-failure',
  'preflight-failed', 'verify-route', 'verify-read-timeout',
  'verify-expired', 'verify-peers', 'verify-identity', 'verify-incomplete',
  'release-blocked', 'release-uncertain',
  'preflight-route', 'preflight-route-mismatch', 'preflight-route-bind', 'preflight-loading', 'preflight-read-timeout',
  'preflight-expired', 'preflight-identity', 'preflight-peers', 'preflight-incomplete', 'preflight-cancelled',
  'device-route-timeout', 'device-route-busy', 'device-route-stale', 'device-route-missing',
  'device-route-mismatch', 'device-route-bind', 'device-read-failed',
]);
const codes = new Set([
  ...failures, 'wire-up', 'wire-down', 'wifi-connected', 'address-ready',
  'portal-ready', 'quiet-enter', 'quiet-exit', 'login-submit', 'login-success', 'login-existing',
  'preflight-ok', 'release-start', 'release-released', 'release-gone',
  'manual-continue', 'guard-active', 'handoff-expired', 'guard-paused',
  'wifi-identifying', 'wifi-unconfirmed', 'wifi-rechecking', 'wifi-rebound', 'dorm-profile-ready',
  'handoff-suspended', 'handoff-resumed', 'handoff-scheduled', 'handoff-tick',
  'preflight-retry', 'verify-start', 'verify-confirming',
  'device-route-virtual', 'device-list-ready',
]);

function valid(code, medium, count) {
  return codes.has(code) && media.has(medium) && Number.isInteger(count) && count > 0 && count <= MAX_COUNT;
}

// Only canonical ASCII rows are written, so the string lengths below are also byte counts.
function encode({ time, code, medium, count }) {
  return JSON.stringify({ time, code, medium, count }) + '\n';
}

function recent(time, now) {
  return Number.isSafeInteger(time) && time >= 0 && time > now - RETENTION_MS && time <= now;
}

function createGuardJournal({ directory, now = Date.now, flushIntervalMs = 30000, cleanupIntervalMs = 3600000 }) {
  const file = path.join(directory, 'guard-journal.jsonl');
  const disabled = path.join(directory, 'guard-journal.disabled');
  const pending = [], latest = new Map();
  let enabled = false, available = true, closed = false;
  let oldest = Infinity, batchTimer, cleanupTimer;
  // Check the opt-out before accepting the first event. All journal I/O is asynchronous.
  try { enabled = !fs.lstatSync(disabled, { throwIfNoEntry: false }); }
  catch { available = false; }

  const status = () => ({ enabled, available });
  let tail = Promise.resolve(status());
  function enqueue(action, retry = false) {
    tail = tail.then(async () => {
      if (!available && !retry) return status();
      try {
        await action();
        available = true;
        scheduleCleanup();
      } catch {
        // Fail closed until an explicit clear or preference change succeeds.
        available = false;
      }
      return status();
    });
    return tail;
  }

  async function size() {
    try {
      const info = await fs.promises.lstat(file);
      if (!info.isFile() || info.nlink !== 1) throw new Error('Invalid journal file');
      return info.size;
    } catch (error) {
      if (error.code === 'ENOENT') return 0;
      throw error;
    }
  }

  async function remove() {
    await fs.promises.rm(file, { force: true });
    oldest = Infinity;
  }

  async function compact(time, bytes, reserve = 0) {
    if (!bytes) { oldest = Infinity; return; }
    // A file larger than the writer's hard limit is invalid. Never load it into memory.
    if (bytes > MAX_BYTES) return remove();
    const text = await fs.promises.readFile(file, 'utf8');
    const rows = [];
    let length = 0;
    oldest = Infinity;
    // Walk backwards so rotation always keeps the newest complete rows. Leave room for
    // another MiB of appends instead of rewriting a full journal on every batch.
    const limit = bytes + reserve > MAX_BYTES ? MAX_BYTES * 0.75 : MAX_BYTES - reserve;
    for (let end = text.length, lines = 0; end > 0; lines++) {
      if (lines && lines % 2048 === 0) await new Promise(resolve => setImmediate(resolve));
      const start = text.lastIndexOf('\n', end - 1) + 1;
      const line = text.slice(start, end);
      end = start - 1;
      if (line.length < 40 || line.length > 128) continue;
      let row;
      try { row = JSON.parse(line); } catch { continue; }
      if (!recent(row?.time, time) || !valid(row.code, row.medium, row.count)) continue;
      const safe = encode(row);
      if (length + safe.length > limit) break;
      rows.push(safe);
      length += safe.length;
      oldest = Math.min(oldest, row.time);
    }
    if (!rows.length) return remove();
    const clean = rows.reverse().join('');
    if (clean !== text) await fs.promises.writeFile(file, clean, { mode: 0o600 });
  }

  // Each detached batch enters the same queue as clearing and disabling. A write that
  // has already started must finish before removal, and cannot restore old data later.
  function drain(cleanup) {
    clearTimeout(batchTimer);
    batchTimer = null;
    const batch = pending.splice(0);
    latest.clear();
    return enqueue(async () => {
      const time = now();
      const rows = batch.filter(row => recent(row.time, time));
      const expired = cleanup && oldest <= time - RETENTION_MS;
      if (!rows.length && !expired) return;
      const text = rows.map(encode).join('');
      const bytes = await size();
      if (expired || bytes + text.length > MAX_BYTES) await compact(time, bytes, text.length);
      if (text) {
        await fs.promises.appendFile(file, text, { mode: 0o600 });
        for (const row of rows) oldest = Math.min(oldest, row.time);
      }
    });
  }

  function record(code, medium = 'unknown', count = 1) {
    if (closed || !enabled || !available || !valid(code, medium, count)) return false;
    // Preserve individual transitions and submission times. In an event storm reserve
    // one slot per unseen category/medium so later outcomes can still be recorded.
    const key = code + ':' + medium;
    const row = latest.get(key);
    const reserve = codes.size * media.size - latest.size;
    if (row && (failures.has(code) || pending.length + reserve >= MAX_BATCH_ROWS)) {
      row.count = Math.min(MAX_COUNT, row.count + count);
    } else {
      const entry = { time: now(), code, medium, count };
      pending.push(entry);
      latest.set(key, entry);
    }
    if (!batchTimer) {
      // Keep aggregating into the bounded buffer if the previous disk write stalls.
      const timer = setTimeout(() => {
        void tail.then(() => { if (batchTimer === timer) drain(false); });
      }, flushIntervalMs);
      batchTimer = timer.unref();
    }
    return true;
  }

  function scheduleCleanup() {
    clearTimeout(cleanupTimer);
    if (!enabled || closed || oldest === Infinity) return;
    // Wake at the oldest event's expiry. Only check the clock on earlier
    // wakeups, including after a clock change or suspension.
    const delay = Math.min(cleanupIntervalMs, Math.max(1, oldest + RETENTION_MS - now()));
    cleanupTimer = setTimeout(() => {
      if (!available || closed || !enabled) return;
      if (oldest <= now() - RETENTION_MS) void drain(true);
      else scheduleCleanup();
    }, delay);
    cleanupTimer.unref();
  }

  function reset(next) {
    enabled = next;
    clearTimeout(batchTimer);
    batchTimer = null;
    pending.length = 0;
    latest.clear();
    scheduleCleanup();
    return enqueue(async () => {
      await fs.promises.mkdir(directory, { recursive: true });
      if (next) {
        await remove();
        await fs.promises.rm(disabled, { force: true });
      } else {
        // Persist the opt-out first so a crash during removal is repaired on startup.
        try { await fs.promises.writeFile(disabled, '', { flag: 'wx', mode: 0o600 }); }
        catch (error) { if (error.code !== 'EEXIST') throw error; }
        finally { await remove(); }
      }
    }, true);
  }

  function setEnabled(next) {
    if (closed || typeof next !== 'boolean' || (enabled === next && available)) return tail;
    return reset(next);
  }

  function close() {
    if (closed) return tail;
    closed = true;
    clearTimeout(cleanupTimer);
    return drain(true);
  }

  if (available) {
    if (enabled) {
      enqueue(async () => {
        await fs.promises.mkdir(directory, { recursive: true });
        await compact(now(), await size());
      });
      scheduleCleanup();
    } else enqueue(remove);
  }
  return { record, status, setEnabled, clear: () => closed ? tail : reset(enabled),
    flush: () => closed ? tail : drain(true), close };
}

module.exports = { createGuardJournal };
