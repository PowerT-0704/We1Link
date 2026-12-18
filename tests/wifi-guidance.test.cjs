'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { wifiGuidance, guardPresentation, handoffState, handoffLabels } = require('../src/wifiGuidance.ts');
const { poseFor } = require('../src/character.ts');

const network = { access:'free', wifi:{ issue:null } };
const idle = { network, connection:{ status:'idle' } };

const dorm = {
  settings:{ autoReconnect:true }, recovery:'idle',
  network:{ access:'dorm-wifi', label:'WIFI-STU', state:'remembered', activeMedium:'wireless' },
  connection:{ status:'idle', monitoring:true, checkedAt:'2026-12-18T08:00:00.000Z' },
};

test('each direction separates capability from the current proof, including failures and pending retries', () => {
  const labels = network => ['wireless','wired'].map(to => handoffLabels[handoffState(network,to)]);
  const support = '支持自动接续';
  assert.deepEqual(labels({ handoffAdapterMatched:true }),[support,support]);
  for (const [state,label] of Object.entries({ ready:'已就绪', checking:'正在核验', retrying:'等待复核', failed:'需要手动接续' })) {
    assert.deepEqual(labels({ handoffCheck:{ to:'wireless', state } }),[label,support]);
    assert.deepEqual(labels({ handoffCheck:{ to:'wired', state } }),[support,label]);
  }
});

test('wired guard and verified cable handoff are distinct, and only a verified target shows readiness', () => {
  const wired = { ...dorm.network, activeMedium:'wired', access:'dorm-wired', mode:'auto', trusted:true,
    smartHandoff:true, wifiPreference:'prefer-dorm' };
  const message = fields => guardPresentation({ ...dorm, connection:{ monitoring:true, status:'connected' },
    network:{ ...wired, ...fields } }).wiredHandoff;
  assert.match(message({}), /尚未就绪/);
  assert.match(message({ handoffAdapterMatched:true }), /尚未就绪/);
  const check = state => ({ handoffCheck:{ to:'wireless', state } });
  assert.match(message(check('checking')), /正在核实/);
  assert.match(message(check('retrying')), /等待复核/);
  assert.match(message(check('failed')), /原会话未核实/);
  assert.match(message(check('ready')), /拔线接续已就绪/);
  for (const change of [{ smartHandoff:false },{ mode:'wired' },{ access:'free' },{ freeOnly:true },
    { wifiPreference:'free' },{ trusted:false },{ activeMedium:'wireless' }]) {
    assert.equal(message({ ...check('ready'), ...change }),undefined);
  }
});

test('monitoring alone never shows an active guard after unplugging', () => {
  for (const status of ['idle','checking','connecting','disconnecting','error','connected']) {
    const state = { ...dorm, connection:{ ...dorm.connection, status } };
    assert.equal(guardPresentation(state).guardActive, status === 'connected');
    if (status === 'idle') assert.match(wifiGuidance(state).message, /WIFI-STU，尚未通过校园网认证/);
    else assert.equal(wifiGuidance(state), undefined);
  }
  for (const fields of [{ checkedAt:undefined }, { awaitingConfirmation:true }, { canDisconnect:true }]) {
    assert.equal(wifiGuidance({ ...dorm, connection:{ ...dorm.connection, ...fields } }), undefined);
  }
});

test('Windows identification, verification and timeout displace a stale handoff without claiming authentication', () => {
  for (const [dormReadiness, message] of [['identifying',/Windows 正在识别/], ['rechecking',/正在核验/], ['unconfirmed',/重新核验/]]) {
    const state = { ...dorm, dormReadiness, network:{ access:'unknown' }, deviceLimit:{ active:true, medium:'wireless' } };
    const view = guardPresentation(state);
    assert.equal(view.limit, undefined);
    assert.equal(view.guardActive, false);
    assert.match(view.dorm.message, message);
    assert.equal(poseFor(state), dormReadiness === 'unconfirmed' ? 'waiting' : 'checking');
  }
  const pending = { ...dorm, dormReadiness:'unconfirmed' };
  assert.ok(guardPresentation({ ...pending, settings:{ autoReconnect:false } }).dorm);
  for (const fields of [{ recovery:'quiet' }, { connection:{ reconnectPaused:true } }, { network:{ access:'free' } },
    { network:{ access:'dorm-wired' } }, { network:{ forgotten:true } }, { network:{ freeOnly:true } }]) {
    assert.equal(guardPresentation({ ...pending, ...fields }).dorm, undefined);
  }
});

test('returning to wired keeps an authenticated wireless guard while showing the wired limit', () => {
  const deviceLimit = { active:true, medium:'wired', phase:'waiting', reason:'设备数受限', canAssist:true };
  const state = { ...dorm, deviceLimit, connection:{ ...dorm.connection, status:'connected' } };
  const view = guardPresentation(state);
  assert.equal(view.guardActive, true);
  assert.equal(view.wirelessRetained, true);
  assert.equal(view.limit, deviceLimit);
  assert.equal(guardPresentation({ ...state, connection:dorm.connection }).guardActive, false);
  assert.equal(guardPresentation({ ...state, deviceLimit:{ ...deviceLimit, medium:'wireless' } }).guardActive, false);
  for (const fields of [{ settings:{ autoReconnect:false } }, { recovery:'quiet' }, { connection:{ reconnectPaused:true } }]) {
    const changed = guardPresentation({ ...state, ...fields });
    assert.equal(changed.guardActive, false);
    assert.equal(changed.limit, undefined);
  }
});

test('association alone never promises login readiness or asks to reconnect to Wi-Fi', () => {
  assert.equal(wifiGuidance(idle), undefined);
  const ready = wifiGuidance({ ...idle, freeNeedsLogin:true });
  assert.match(ready.message, /点击「连接校园网」/);
  const missing = wifiGuidance({ ...idle, connection:{ status:'error' }, freeParametersMissing:true });
  assert.match(missing.message, /认证参数.*不完整/);
  assert.doesNotMatch(missing.message, /手动连接|运营商|点击「连接校园网」/);
});

test('unsafe free SSID wins over a stale login suggestion without obscuring a working wired connection', () => {
  const unsafe = { ...network, wifi:{ issue:'unsafe' } };
  for (const access of ['unknown', 'free']) {
    const notice = wifiGuidance({ ...idle, network:{ ...unsafe, access }, freeNeedsLogin:true });
    assert.match(notice.message, /安全类型异常/);
    assert.doesNotMatch(notice.message, /点击|打开认证页/);
  }
  assert.equal(wifiGuidance({ ...idle, network:{ ...unsafe, access:'dorm-wired' } }), undefined);
});

test('night mode, handoff, login in progress, pause and account changes supersede free login prompts', () => {
  for (const change of [
    { recovery:'quiet' }, { deviceLimit:{ active:true } }, { network:{ ...network, forgotten:true } },
    { network:{ ...network, access:'dorm-wifi' } }, { network:undefined },
    ...['connecting','checking','connected','disconnecting'].map(status => ({ connection:{ status } })),
    ...[{ reconnectPaused:true }, { recoveryPhase:'reconnecting' }, { canDisconnect:true }, { awaitingConfirmation:true }]
      .map(field => ({ connection:{ ...idle.connection, ...field } })),
  ]) assert.equal(wifiGuidance({ ...idle, freeNeedsLogin:true, ...change }), undefined);
  assert.equal(wifiGuidance({ ...idle, freeParametersMissing:true, recovery:'quiet' }), undefined);
});
