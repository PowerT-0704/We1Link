'use strict';

const { createHash } = require('node:crypto');
const { isIPv4 } = require('node:net');
const { networkInterfaces } = require('node:os');
const { isNetworkId } = require('./windows-network.cjs');

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const accountOf = value => typeof value === 'string' && /^\d{4,24}@(ct|cm|cu)$/i.test(value) ? value.toLowerCase() : null;
const usableIp = value => isIPv4(value) && !/^(?:0\.|127\.|169\.254\.)/.test(value) && Number(value.split('.')[0]) < 224;
const positive = value => Number.isSafeInteger(value) && value > 0;
const preparationFailures = new Set(['route','read-timeout','loading','expired','identity','peers',
  'route-mismatch','route-bind','cancelled','incomplete']);
const sessionId = value => positive(value) || (typeof value === 'string' && value.length <= 256 &&
  /[\da-z]/i.test(value) && !/[?&#\s\p{C}]/u.test(value) && !value.includes('://'));
const startTime = value => positive(value) || (typeof value === 'string' &&
  /^(?:\d{4}-)?(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])[ T](?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?$/.test(value));

function normalizeMac(value) {
  if (typeof value !== 'string' || !/^(?:[\da-f]{12}|[\da-f]{2}([:-])[\da-f]{2}(?:\1[\da-f]{2}){4})$/i.test(value)) return null;
  const mac = value.replace(/[:-]/g, '').toLowerCase();
  return mac === '000000000000' || (parseInt(mac.slice(0, 2), 16) & 1) ? null : mac;
}

// The physical interface and the source route were selected by YibinNetwork.
// Never resolve a MAC by the Windows display name or the default route.
function localMac(scope) {
  const rows = Object.values(networkInterfaces()).flat().filter(row =>
    !row.internal && (row.family === 'IPv4' || row.family === 4) && row.address === scope.localAddress);
  return rows.length === 1 ? rows[0].mac : null;
}

function endpoint(scope) {
  const adapter = scope?.adapter;
  if (!adapter || scope.pinned !== true || scope.freeOnly || scope.signal?.aborted !== false ||
      !scope.profileId || !isNetworkId(adapter.networkId) || !positive(adapter.index) ||
      !usableIp(scope.localAddress) || !Array.isArray(adapter.addresses) || !adapter.addresses.includes(scope.localAddress)) return null;
  if (adapter.type !== 'wired' && !(adapter.type === 'wireless' && adapter.ssid === 'WIFI-STU' &&
      adapter.label === adapter.ssid)) return null;
  const { type, index, networkId } = adapter;
  return { type, index, networkId, profileId:scope.profileId, ip:scope.localAddress };
}

function macFor(provider, scope) {
  return normalizeMac(provider.mac ? provider.mac(scope) : localMac(scope));
}

function sameEndpoint(known, scope) {
  const next = endpoint(scope);
  return next && next.index === known.index && next.networkId === known.networkId &&
    next.type === known.type && next.profileId === known.profileId && next.ip === known.ip;
}

// Keep the complete binding for every pre-dispatch check. Some portals
// regenerate button handles when a row disappears. A separate fingerprint
// of the protected sessions can confirm that change, never authorize a write.
function identify(list, account, origin, target) {
  if (!account || accountOf(list?.account) !== account || !Array.isArray(list.sessions) || list.complete !== true) return null;
  const ids = new Set();
  const ips = new Set();
  const macs = new Set();
  const others = [];
  const peers = [];
  let own = null;
  for (const session of list.sessions) {
    const { id, ip, startedAt } = session ?? {};
    const mac = normalizeMac(session?.mac);
    if (!sessionId(id) || !startTime(startedAt) || !mac || !usableIp(ip) ||
        target?.mac === mac || target?.ip === ip || ids.has(String(id).toLowerCase()) ||
        ips.has(ip) || macs.has(mac)) return null;
    ids.add(String(id).toLowerCase());
    ips.add(ip);
    macs.add(mac);
    if (mac === origin.mac || ip === origin.ip) {
      if (own || mac !== origin.mac || ip !== origin.ip) return null;
      own = { id, startedAt };
    } else {
      others.push(digest([id, ip, mac, startedAt]));
      peers.push(digest([ip, mac, startedAt]));
    }
  }
  return { own, others:digest(others.sort()), peers:digest(peers.sort()), peerCount:peers.length };
}

class HandoffSession {
  #provider;
  #proof = null;
  #generation = 0;
  #busy = false;
  // A lost response must not grant another write, even across clear/re-enrol.
  #spent = new Set();

  constructor(provider) {
    this.#provider = provider;
  }

  clear() {
    this.#generation++;
    this.#proof = null;
    this.#provider?.close?.();
  }

  identified() {
    return Boolean(this.#proof && !this.#spent.has(this.#proof.key));
  }

  ready() {
    const provider = this.#provider;
    const allowed = this.identified() && typeof provider?.releaseOne === 'function';
    return {
      wired: allowed && this.#proof.origin.type === 'wireless' && provider.verified?.wired === true,
      wireless: allowed && this.#proof.origin.type === 'wired' && provider.verified?.wireless === true,
    };
  }

  async prepare({ account, scope, valid, readOnlyList, count, onFailure }) {
    // Forward a closed category once. No page contents or provider exception
    // can escape to the event log or request another read.
    const failed = reason => {
      try { onFailure?.(preparationFailures.has(reason) ? reason : 'incomplete'); }
      catch { /* A diagnostic observer must not trigger another enrolment. */ }
      return false;
    };
    if (this.#busy) return failed('cancelled');
    // An ephemeral read can prove identity but must never install a writer.
    const provider = this.#provider ?? { list:readOnlyList };
    const username = accountOf(account);
    const previous = this.#proof;
    if (provider.deferRefresh && this.identified() && !previous.retryTarget &&
        previous.account === username && count === previous.peerCount + 1) {
      // Check before replacing the isolated view. A deferred read is not a
      // fresh verification and must not rebuild or extend the old binding.
      const revision = ++this.#generation;
      const current = () => revision === this.#generation && !this.#busy && !previous.retryTarget &&
        valid() === true && sameEndpoint(previous.origin, scope);
      try {
        if (current() && previous.origin.mac === macFor(provider, scope) &&
            await provider.deferRefresh(scope, current) === true && current() && previous.origin.mac === macFor(provider, scope)) {
          return failed('route');
        }
      } catch {
        // No positive evidence of a temporary outage. Re-enrol from scratch.
      }
      if (revision !== this.#generation || this.#busy || previous.retryTarget) return failed('cancelled');
    }
    this.clear();
    const generation = this.#generation;
    if (!username || typeof provider?.list !== 'function') return failed('identity');
    try {
      if (valid() !== true) return failed('cancelled');
      const origin = endpoint(scope);
      if (!origin) return failed('identity');
      origin.mac = macFor(provider, scope);
      if (!origin.mac) return failed('identity');
      let failure;
      const report = reason => { failure = failure === undefined && preparationFailures.has(reason) ? reason : 'incomplete'; };
      const list = provider.enroll ? await provider.enroll(scope, { account:username, current:valid, count, onFailure:report }) :
        this.#provider ? await provider.list(scope) : await provider.list(scope, report);
      if (generation !== this.#generation || valid() !== true) return failed('cancelled');
      if (!sameEndpoint(origin, scope) || origin.mac !== macFor(provider, scope)) return failed('identity');
      if (failure !== undefined || list?.complete !== true || !Array.isArray(list.sessions)) {
        return failed(list?.complete ? 'incomplete' : failure);
      }
      if (count !== undefined && list.sessions.length !== count) return failed('peers');
      const roster = identify(list, username, origin);
      if (!roster?.own) return failed('identity');
      const uiRowHandles = provider.uiRowHandles === true;
      const key = uiRowHandles ? digest([username, origin.ip, origin.mac, roster.own.startedAt]) :
        digest([username, String(roster.own.id).toLowerCase()]);
      if (this.#spent.has(key)) return failed('expired');
      this.#proof = { account:username, origin, ...roster, key, uiRowHandles };
      return true;
    } catch {
      // Authentication may be unavailable. Never forward raw provider errors.
      return failed('incomplete');
    } finally {
      if (generation === this.#generation && !this.#proof) provider.close?.();
    }
  }

  async release({ account, scope, valid, verifyTarget, verifyRoute, phase, onDispatch }) {
    let matches = 0;
    let attempts = 0;
    let dispatch = 'none';
    let retain = false;
    const result = (status, reason) => ({ status, matches, attempts, dispatch, ...(reason && { reason }) });
    if (this.#busy) return result('cancelled');
    const proof = this.#proof;
    const provider = this.#provider;
    if (!proof) return result('manual','expired');
    this.#busy = true;
    try {
      if (proof.account !== accountOf(account) || !this.ready()[scope?.adapter?.type]) return result('manual','identity');
      const target = endpoint(scope);
      const origin = proof.origin;
      if (!target || target.type === origin.type || target.profileId !== origin.profileId ||
          target.index === origin.index || target.ip === origin.ip) return result('manual','identity');
      target.mac = macFor(provider, scope);
      if (!target.mac || target.mac === origin.mac || (proof.retryTarget &&
          (!sameEndpoint(proof.retryTarget, scope) || target.mac !== proof.retryTarget.mac))) return result('manual','identity');
      const current = () => this.#proof === proof && valid() === true &&
        provider.verified?.[target.type] === true && sameEndpoint(target, scope);
      let reason;
      const failed = cause => {
        if (attempts) return 'uncertain';
        reason = cause;
        return 'manual';
      };
      const checkList = async (confirmHandles = false) => {
        if (!current()) return 'cancelled';
        const list = await provider.list(scope, current);
        if (!current() || target.mac !== macFor(provider, scope)) return 'cancelled';
        if (list?.status !== undefined) {
          if (!attempts && list.status === 'retry' && Object.keys(list).every(key => key === 'status' || key === 'reason') &&
              ['route','read-timeout'].includes(list.reason)) {
            reason = list.reason;
            return 'retry';
          }
          return failed(list.status === 'manual' && ['expired','identity','peers','route'].includes(list.reason)
            ? list.reason : 'incomplete');
        }
        if (list?.complete !== true || !Array.isArray(list.sessions)) return failed('incomplete');
        const roster = identify(list, proof.account, origin, target);
        if (!roster) return failed('identity');
        if (roster.peerCount !== proof.peerCount || roster.peers !== proof.peers) return failed('peers');
        if (roster.others !== proof.others) {
          if (!proof.uiRowHandles || dispatch !== 'admitted' || roster.own || !proof.peerCount) {
            return failed('peers');
          }
          // Only a second independent read with the original session absent
          // and every peer unchanged may confirm a UI-only handle rotation.
          if (!confirmHandles) return 'recheck';
        }
        if (!roster.own) return 'gone';
        if (roster.own.id !== proof.own.id || roster.own.startedAt !== proof.own.startedAt) return failed('identity');
        matches = 1;
        return null;
      };
      phase?.('verifying');
      let status = await checkList();
      if (!status) {
        if (!current()) return result('cancelled');
        let online;
        try { online = await verifyTarget(); }
        catch (error) {
          if (error?.code !== 'TIMEOUT') throw error;
          reason = 'read-timeout';
          status = 'retry';
        }
        if (!current()) return result('cancelled');
        if (online === true) return result('online');
        if (!status) {
          if (online !== false) return result('manual','incomplete');
          status = await checkList();
        }
      }
      if (!current()) return result('cancelled');
      if (status === 'retry') {
        // A new probe may have a new signal. Pin the same physical target
        // across retries and repeat both complete checks before any write.
        if (target.mac !== macFor(provider, scope)) return result('cancelled');
        proof.retryTarget = target;
        retain = true;
        return result(status, reason);
      }
      if (status === 'gone') this.clear();
      if (status) return result(status, reason);
      // DHCP or a routing change can invalidate the last status check while
      // the management service is still returning the second roster.
      if (verifyRoute !== undefined) {
        const pinned = await verifyRoute();
        if (!current()) return result('cancelled');
        if (pinned !== true) return result('manual','route');
      }
      phase?.('releasing');
      if (!current() || target.mac !== macFor(provider, scope) || this.#spent.has(proof.key)) return result('cancelled');
      this.#spent.add(proof.key);
      attempts = 1;
      // A provider attempt consumes the one-shot proof. Until it settles,
      // cancellation must assume the request could have left the application.
      dispatch = 'unknown';
      onDispatch?.(dispatch);
      let dispatching = true;
      try {
        // A verified provider must recheck valid() immediately before dispatch
        // and bind the write to this immutable session, with no transport retry.
        const targetRecord = Object.freeze({ ...proof.own, ip:origin.ip, mac:origin.mac });
        const reply = await provider.releaseOne(scope, proof.own.id, {
          targetRecord, account:proof.account, valid:() => dispatching && current(),
        });
        // Only an explicit 'blocked' guarantees zero admissions and no pending
        // write. A legacy false, a timeout or an unrecognized reply cannot.
        if (reply === true || reply?.dispatch === 'admitted') dispatch = 'admitted';
        else if (reply?.dispatch === 'blocked') dispatch = 'blocked';
      } catch {
        // A transport error leaves the outcome unknown. Check the roster once.
        dispatch = 'unknown';
      } finally {
        dispatching = false;
      }
      if (!current()) return result('cancelled');
      onDispatch?.(dispatch);
      phase?.('confirming');
      status = await checkList();
      if (status === 'recheck' || (!status && proof.uiRowHandles && dispatch === 'admitted')) {
        // A stale first response can still show the old row. Never retry the
        // write. A changed or ambiguous peer set fails closed on either read.
        status = await checkList(status === 'recheck');
        if (status === 'recheck') status = await checkList(true);
        if (status !== 'gone' && status !== 'cancelled') return result('uncertain');
      }
      if (!current()) return result('cancelled');
      if (status === 'gone') return result(dispatch === 'admitted' ? 'released' : 'gone');
      if (status) return result(status);
      return result(dispatch === 'blocked' ? 'blocked' : 'uncertain');
    } catch {
      if (dispatch === 'blocked') return result('blocked');
      return attempts ? result('uncertain') : result('manual','incomplete');
    } finally {
      this.#busy = false;
      if (this.#proof === proof && !retain && (provider?.close || proof.retryTarget)) this.clear();
    }
  }
}

module.exports = { HandoffSession };
