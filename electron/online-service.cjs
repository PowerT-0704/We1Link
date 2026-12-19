'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomBytes, randomUUID } = require('node:crypto');
const { API_PREFIX, PRESENCE_INTERVAL, PRESENCE_TTL, MAILBOX_TOKEN, ANNOUNCEMENT_AUDIENCES, ANNOUNCEMENT_NETWORKS, ANNOUNCEMENT_LIMIT,
  FEEDBACK_CATEGORIES, randomId, boundedText, feedbackDraft } = require('./online-protocol.cjs');

const FIRST_REPORT_JITTER = 3_000;
const HEARTBEAT_JITTER = 15_000;
const PRESENCE_FRESH_MS = 20_000;
const PRESENCE_FAILURE_GRACE = 60_000;
const RECEIPT = /^CL-[A-F0-9]{12}$/;

function retryDeadline(value, now) {
  const delay = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now;
  return now + (Number.isFinite(delay) ? Math.max(1_000, Math.min(delay, 86_400_000)) : 60_000);
}

class OnlineService {
  constructor({ origin, requireConsent = false, directory, version, safeStorage, fetchRequest = fetch, schedule = setTimeout, cancel = clearTimeout, random = Math.random, now = Date.now, onPresence }) {
    this.origin = origin;
    this.directory = directory;
    this.version = version;
    this.safeStorage = safeStorage;
    this.fetchRequest = fetchRequest;
    this.schedule = schedule;
    this.cancel = cancel;
    this.random = random;
    this.now = now;
    this.throttledUntil = new Map();
    this.requireConsent = requireConsent;
    this.onPresence = onPresence;
    this.presenceScope = 'guard';
    this.authenticated = false;
    this.checking = false;
    this.reportedInSession = false;
    this.presenceRevision = 0;
    this.optOutFile = path.join(directory, requireConsent ? 'online-presence-enabled' : 'online-presence-disabled');
    this.participating = requireConsent === fs.existsSync(this.optOutFile);
    this.guardActive = false;
    this.suspended = false;
    this.disposed = false;
    this.remoteEnabled = false;
    this.failed = 0;
    this.acceleratedRetry = false;
    this.timer = null;
    this.heartbeat = null;
    this.pendingRead = null;
    this.presenceSample = null;
    this.presenceFailedAt = null;
    this.nextReadAt = 0;
    this.lastReportedAt = null;
  }

  mailboxToken(create = false) {
    const storage = this.safeStorage;
    if (!storage?.isEncryptionAvailable() || storage.getSelectedStorageBackend?.() === 'basic_text') return null;
    const file = path.join(this.directory, 'online-mailbox-key');
    try {
      const token = storage.decryptString(fs.readFileSync(file));
      if (!MAILBOX_TOKEN.test(token)) throw new Error('本机留言凭据无效。');
      return token;
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error('无法读取本机留言凭据。');
    }
    if (!create) return null;
    try {
      const token = randomBytes(32).toString('base64url');
      const encrypted = storage.encryptString(token);
      if (!Buffer.isBuffer(encrypted) || !encrypted.length || storage.decryptString(encrypted) !== token) throw new Error('无法验证加密结果。');
      fs.mkdirSync(this.directory, { recursive: true });
      fs.writeFileSync(file, encrypted, { flag: 'wx', mode: 0o600 });
      return token;
    } catch (error) {
      if (error.code === 'EEXIST') return this.mailboxToken();
      throw new Error('无法保存本机留言凭据，请检查系统加密和应用数据目录。');
    }
  }

  settings() {
    const reportStatus = !this.canReport() ? 'inactive' :
      this.requireConsent && this.presenceSample?.status === 'disabled' ? 'disabled' :
      this.failed ? 'retrying' : this.reportedInSession ? 'reported' : 'waiting';
    return { configured: Boolean(this.origin), participating: this.participating, reportStatus, lastReportedAt: this.lastReportedAt,
      ...(this.requireConsent ? { presenceScope: this.presenceScope } : {}) };
  }

  setParticipation(enabled) {
    if (!this.origin || typeof enabled !== 'boolean') throw new Error('在线统计设置无效。');
    if (enabled !== this.participating) {
      if (enabled !== this.requireConsent) fs.rmSync(this.optOutFile, { force: true });
      else {
        fs.mkdirSync(this.directory, { recursive: true });
        fs.writeFileSync(this.optOutFile, '', { mode: 0o600 });
      }
    }
    return this.applyParticipation(enabled);
  }

  // We1Link stores the choice together with onboarding data, independent of connectivity.
  applyParticipation(enabled, scope = this.presenceScope) {
    if (typeof enabled !== 'boolean' || !['guard', 'authenticated'].includes(scope)) throw new Error('在线统计设置无效。');
    this.participating = enabled;
    this.presenceScope = scope;
    this.reconcile();
    return this.settings();
  }

  updateGuard(snapshot) {
    if (this.portalSessionId !== snapshot.portalSessionId) {
      this.portalSessionId = snapshot.portalSessionId;
      this.authenticated = false;
      this.heartbeat?.abort();
      this.clearReportTimer();
      this.reportedInSession = false;
      this.pendingRead = null;
      this.presenceSample = null;
      this.presenceFailedAt = null;
      this.nextReadAt = 0;
    }
    const { connection, network } = snapshot;
    // A manual recheck on the same session may briefly show "checking".
    // Keep its existing timer, but do not begin a heartbeat until it resolves.
    this.checking = this.requireConsent && connection.status === 'checking';
    this.authenticated = (connection.status === 'connected' || (this.checking && this.authenticated)) && !connection.awaitingConfirmation &&
      Number.isSafeInteger(this.portalSessionId) && this.portalSessionId > 0 &&
      network?.state === 'remembered' && network.trusted === true && !network.forgotten;
    this.guardActive = connection.monitoring && !connection.reconnectPaused && (!network || network.state === 'remembered');
    this.reconcile();
  }

  setSuspended(suspended) {
    this.suspended = suspended;
    if (suspended) this.pendingRead = null;
    this.reconcile();
  }

  eligible() {
    const eligible = this.requireConsent ? this.authenticated && (this.presenceScope === 'authenticated' || this.guardActive) : this.guardActive;
    return Boolean(this.origin && this.participating && eligible && !this.suspended && !this.disposed);
  }

  canReport() { return !this.checking && this.eligible(); }

  reconcile() {
    if (this.eligible()) {
      if (!this.checking) this.queue(Math.floor(this.random() * FIRST_REPORT_JITTER));
    } else {
      this.reportedInSession = false;
      this.clearReportTimer();
      this.heartbeat?.abort();
    }
  }

  clearReportTimer() {
    if (this.timer !== null) this.cancel(this.timer);
    this.timer = null;
  }

  queue(delay) {
    if (this.timer !== null || this.heartbeat || !this.eligible()) return;
    this.timer = this.schedule(() => {
      this.timer = null;
      void this.report();
    }, delay);
    this.timer?.unref?.();
  }

  installationId() {
    if (this.id) return this.id;
    const file = path.join(this.directory, 'online-installation-id');
    try {
      const id = fs.readFileSync(file, 'utf8').trim();
      if (!randomId(id)) throw new Error('在线统计标识损坏。');
      this.id = id;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      fs.mkdirSync(this.directory, { recursive: true });
      const id = randomUUID();
      fs.writeFileSync(file, id, { flag: 'wx', mode: 0o600 });
      this.id = id;
    }
    return this.id;
  }

  async request(route, body, signal, { mailbox, limit = 2048 } = {}) {
    if (!this.origin) throw new Error('在线服务尚未配置。');
    const method = body ? 'POST' : 'GET';
    const key = method + ' ' + route.split('?', 1)[0];
    const rateLimit = () => Object.assign(new Error('请求过于频繁，请稍后重试。'), {
      status: 429, retryAt: this.throttledUntil.get(key),
    });
    if (this.throttledUntil.get(key) > this.now()) throw rateLimit();
    const timeout = AbortSignal.timeout(5_000);
    const response = await this.fetchRequest(`${this.origin}${API_PREFIX}${route}`, {
      method,
      headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(mailbox ? { Authorization: `Bearer ${mailbox}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      redirect: 'error',
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 429) {
        const until = retryDeadline(response.headers.get('retry-after'), this.now());
        this.throttledUntil.set(key, Math.max(until, this.throttledUntil.get(key) ?? 0));
        throw rateLimit();
      }
      throw Object.assign(new Error('在线服务暂不可用，请稍后重试。'), { status: response.status });
    }
    // The service only returns small status objects. Bound reads even if a proxy returns a different response.
    const reader = response.body?.getReader();
    const decoder = new TextDecoder();
    let size = 0;
    let content = '';
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) {
        await reader.cancel();
        throw new Error('在线服务响应无效。');
      }
      content += decoder.decode(value, { stream: true });
    }
    return JSON.parse(content + decoder.decode());
  }

  presenceState(value) {
    this.remoteEnabled = value?.enabled === true && Number.isSafeInteger(value.count) && value.count >= 0;
    if (this.remoteEnabled) return { status: 'ready', count: value.count };
    return { status: value?.enabled === false ? 'disabled' : 'unavailable' };
  }

  // The renderer can be destroyed in efficiency mode. Keep only the current
  // session's aggregate in main memory. Heartbeat probes bypass this cache.
  presenceSnapshot() {
    const now = this.now();
    // An idle window must not resurrect counts older than the server's heartbeat window.
    const sample = this.presenceSample && now - this.presenceSample.updatedAt < PRESENCE_TTL ? this.presenceSample : null;
    const failedAt = this.presenceFailedAt;
    const refreshAt = Math.max(this.nextReadAt, this.throttledUntil.get('GET /presence') ?? 0);
    const sessionId = this.portalSessionId;
    const revision = this.presenceRevision;
    if (!sample && failedAt === null && refreshAt <= now) return null;
    if (!sample || (failedAt !== null && now - failedAt >= PRESENCE_FAILURE_GRACE)) {
      return { status: 'unavailable', sessionId, revision, refreshAt };
    }
    return {
      ...sample, sessionId, revision, stale: failedAt !== null || now - sample.updatedAt >= PRESENCE_FRESH_MS,
      refreshAt: failedAt === null ? refreshAt : Math.min(refreshAt, failedAt + PRESENCE_FAILURE_GRACE),
    };
  }

  async foregroundPresence() {
    if (!this.origin || this.suspended || this.disposed) return null;
    const cached = this.presenceSnapshot();
    if (cached && cached.refreshAt > this.now()) return cached;
    const sessionId = this.portalSessionId;
    await this.getPresence();
    if (this.suspended || this.disposed || sessionId !== this.portalSessionId) return null;
    return this.presenceSnapshot();
  }

  recordPresence(value) {
    this.presenceRevision++;
    const now = this.now();
    if (value.status === 'unavailable') {
      this.nextReadAt = now + (this.presenceFailedAt === null ? 2_000 : PRESENCE_FRESH_MS);
      this.presenceFailedAt ??= now;
    } else {
      this.presenceSample = { ...value, updatedAt: now };
      this.nextReadAt = now + PRESENCE_FRESH_MS;
      this.presenceFailedAt = null;
    }
    return value;
  }

  getPresence() {
    if (!this.origin || this.suspended || this.disposed) return Promise.resolve({ status: 'unavailable' });
    if (this.pendingRead) return this.pendingRead;
    const current = this.request('/presence').then(value => {
      if (this.pendingRead !== current) return { status: 'unavailable' };
      const wasEnabled = this.remoteEnabled;
      const presence = this.presenceState(value);
      // A healthy GET can shorten a backoff once. Repeated POST failures must still back off.
      if (!wasEnabled && this.remoteEnabled && this.failed && !this.acceleratedRetry && this.canReport() && !this.heartbeat) {
        this.acceleratedRetry = true;
        this.clearReportTimer();
        this.reconcile();
      }
      return this.recordPresence(presence);
    }).catch(() => {
      // A failed count read does not disable an otherwise healthy POST stream.
      return this.pendingRead === current ? this.recordPresence({ status: 'unavailable' }) : { status: 'unavailable' };
    }).finally(() => { if (this.pendingRead === current) this.pendingRead = null; });
    this.pendingRead = current;
    return current;
  }

  async report() {
    if (!this.canReport() || this.heartbeat) return;
    const controller = new AbortController();
    this.heartbeat = controller;
    let accepted = false;
    let deferred = false;
    try {
      if (!this.remoteEnabled) await this.getPresence();
      // Verification began while the probe was pending. No POST was attempted,
      // so let the next verified snapshot restart the first-report timer.
      if (this.remoteEnabled && this.checking) {
        deferred = true;
        return;
      }
      if (this.remoteEnabled && this.canReport() && !controller.signal.aborted) {
        const value = await this.request('/presence', { installationId: this.installationId() }, controller.signal);
        if (controller.signal.aborted || !this.eligible()) return;
        const result = this.presenceState(value);
        if (result.status === 'ready') {
          this.lastReportedAt = new Date(this.now()).toISOString();
          this.reportedInSession = true;
          accepted = true;
        }
        if (result.status !== 'unavailable') {
          // The server has already deduplicated this installation. Its POST
          // response supersedes every GET started before the acknowledgement.
          this.pendingRead = null;
          this.recordPresence(result);
          this.onPresence?.(this.presenceSnapshot());
        }
      }
    } catch {
      if (!controller.signal.aborted) this.remoteEnabled = false;
    } finally {
      this.heartbeat = null;
      if (controller.signal.aborted || deferred) this.reconcile();
      else {
        this.failed = accepted ? 0 : Math.min(this.failed + 1, 4);
        if (accepted) this.acceleratedRetry = false;
        this.queue(PRESENCE_INTERVAL * Math.max(1, this.failed) + Math.floor(this.random() * HEARTBEAT_JITTER));
      }
    }
  }

  async sendFeedback(input) {
    const draft = feedbackDraft(input);
    if (!draft) throw new Error('请选择留言类别，并填写 1 至 1000 字的正文。');
    const mailbox = this.mailboxToken(true);
    let result;
    try { result = await this.request('/feedback', { ...draft, version: this.version }, undefined, { mailbox }); }
    catch (error) {
      if (error.status === 403) return { status: 'closed' };
      if (error.status === 410) return { status: 'deleted' };
      if (error.status === 429) throw error;
      throw new Error('留言暂时无法发送，草稿已保留。');
    }
    if (typeof result?.id !== 'string' || !RECEIPT.test(result.id)) throw new Error('未能确认留言结果，请重试。');
    return { status: 'sent', id: result.id, canView: Boolean(mailbox) };
  }

  async feedbackStatus() {
    const value = await this.request('/feedback/status');
    if (typeof value?.acceptingFeedback !== 'boolean') throw new Error('暂时无法查询留言状态。');
    return value.acceptingFeedback;
  }

  async myFeedback(page) {
    if (!Number.isInteger(page) || page < 1 || page > 10_000) throw new Error('留言页码无效。');
    const mailbox = this.mailboxToken();
    if (!mailbox) return { items: [], more: false };
    const value = await this.request(`/feedback/mine?page=${page}`, undefined, undefined, { mailbox, limit: 96 * 1024 });
    if (!Array.isArray(value?.items) || value.items.length > 10 || typeof value.more !== 'boolean' || !value.items.every(item =>
      item && typeof item.id === 'string' && RECEIPT.test(item.id) && Object.hasOwn(FEEDBACK_CATEGORIES, item.category) &&
      boundedText(item.text, 1000) && Number.isSafeInteger(item.createdAt) && (item.reply === null || boundedText(item.reply, 1000)) &&
      (item.repliedAt === null || Number.isSafeInteger(item.repliedAt)) && (item.resolvedAt === null || Number.isSafeInteger(item.resolvedAt)))) {
      throw new Error('留言列表响应无效。');
    }
    return { items: value.items, more: value.more };
  }

  async announcements() {
    const value = await this.request('/announcements', undefined, undefined, { limit: 48 * 1024 });
    if (!Array.isArray(value?.items) || value.items.length > ANNOUNCEMENT_LIMIT || !value.items.every(item =>
      item && randomId(item.id) && boundedText(item.title, 80) && boundedText(item.text, 1000) &&
      ANNOUNCEMENT_AUDIENCES.includes(item.audience) && ANNOUNCEMENT_NETWORKS.includes(item.network) &&
      Number.isSafeInteger(item.revision) && item.revision > 0 && Number.isSafeInteger(item.startsAt) &&
      Number.isSafeInteger(item.endsAt) && item.endsAt > item.startsAt)) throw new Error('公告响应无效。');
    return value.items;
  }

  dispose() {
    this.disposed = true;
    this.pendingRead = null;
    this.reconcile();
  }
}

module.exports = { OnlineService };
