'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { YibinService, YibinNetwork } = require('../electron/yibin.cjs');
const { OnlineService } = require('../electron/online-service.cjs');

const vault = {
  isEncryptionAvailable: () => true,
  encryptString: value => Buffer.from(value).reverse(),
  decryptString: data => Buffer.from(data).reverse().toString(),
};
const input = {
  privacyAcknowledged:true, participate:true, username:'202612345@ct', password:'mock-only-secret',
  rememberPassword:true, reconnectIntervalSeconds:3, networkMode:'wireless', appearance:'neumorphic',
};

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'we1link-intro-'));
  const clients = [];
  t.after(() => {
    clients.forEach(service => service.dispose());
    fs.rmSync(directory, { recursive:true, force:true });
  });
  function start(legacy = false, safeStorage = vault) {
    const service = new YibinService({
      directory, safeStorage, operation: () => assert.fail('no network during setup'),
      network: new YibinNetwork({ ready:true, rows:[], wireConnected:false, route:async () => null }),
    });
    clients.push(service);
    service.prepareWelcome(legacy);
    return service;
  }
  return { directory, start };
}

test('fresh users cannot bypass privacy, participation, credentials or interval checks', t => {
  const service = fixture(t).start();
  assert.equal(service.snapshot().app.needsOnboarding, true);
  assert.equal(service.presenceConsent, 'pending');
  for (const bad of [{ privacyAcknowledged:false },{ participate:false },{ presenceScope:'all' },{ skip:true },{ username:'' },
    { username:'01234@cu@ct' },{ password:'' },{ reconnectIntervalSeconds:2 },{ networkMode:'other' }]) {
    assert.throws(() => service.finishWelcome({ ...input, ...bad }));
    assert.equal(fs.existsSync(service.file), false);
    assert.equal(service.appInfo.needsOnboarding, true);
  }
  assert.throws(() => service.setPresenceChoice(true));
});

test('one write commits the encrypted account, statistics choice and selected options offline', t => {
  const { start } = fixture(t);
  const service = start();
  const persist = service.persist.bind(service);
  service.persist = () => { throw new Error('write failed'); };
  const accepted = { ...input, presenceScope: 'authenticated' };
  assert.throws(() => service.finishWelcome(accepted), /write failed/);
  assert.equal(service.settings.username, '');
  assert.equal(service.presenceConsent, 'pending');
  assert.equal(service.presenceScope, 'guard');
  assert.equal(service.appInfo.needsOnboarding, true);
  service.persist = persist;
  service.finishWelcome(accepted);
  assert.equal(fs.readFileSync(service.file,'utf8').includes(input.password), false);
  assert.throws(() => service.finishWelcome(input));
  const saved = start().snapshot();
  assert.equal(saved.app.needsOnboarding, false);
  assert.equal(saved.app.presenceConsent, 'accepted');
  assert.equal(saved.app.presenceScope, 'authenticated');
  assert.equal(saved.settings.username, input.username);
  assert.equal(saved.settings.reconnectIntervalSeconds, 3);
  assert.equal(saved.network.mode, 'wireless');
  assert.equal(saved.settings.appearance, 'neumorphic');
  assert.equal(saved.credentialStatus.storage, 'encrypted');
});

test('legacy opt-in never expands silently, an explicit scope change is atomic and withdrawal survives re-onboarding', t => {
  const { start } = fixture(t);
  const service = start();
  service.finishWelcome(input);
  const state = JSON.parse(fs.readFileSync(service.file, 'utf8'));
  delete state.presenceScope;
  fs.writeFileSync(service.file, JSON.stringify(state));
  const old = start();
  assert.equal(old.presenceConsent, 'accepted');
  assert.equal(old.presenceScope, 'guard');
  assert.throws(() => old.setPresenceChoice(true, 'invalid'));
  const persist = old.persist;
  old.persist = () => { throw Error('disk unavailable'); };
  assert.throws(() => old.setPresenceChoice(true, 'authenticated'), /disk unavailable/);
  assert.equal(old.presenceScope, 'guard');
  assert.equal(start().presenceScope, 'guard');
  old.persist = persist;
  old.setPresenceChoice(true, 'authenticated');
  assert.equal(start().presenceScope, 'authenticated');
  old.setPresenceChoice(false);
  old.commit({ credential:null, savedAccounts:[], memoryCredential:null, settings:{ ...old.settings, username:'', rememberPassword:false } });
  const next = start(true);
  assert.equal(next.presenceConsent, 'withdrawn');
  assert.throws(() => next.finishWelcome({ ...input, presenceScope: 'authenticated' }));
  next.finishWelcome({ ...input, presenceScope:'authenticated', participate:false });
  const restored = start(true);
  assert.equal(restored.presenceConsent, 'withdrawn');
  assert.equal(restored.presenceScope, 'authenticated');
  restored.setPresenceChoice(false, 'guard');
  assert.equal(start(true).presenceScope, 'guard');
  assert.equal(start(true).presenceConsent, 'withdrawn');
});

test('withdrawal survives account deletion and prevents re-enabling statistics through onboarding', t => {
  const { start } = fixture(t);
  const service = start();
  service.finishWelcome(input);
  service.setPresenceChoice(false);
  assert.equal(start(true).appInfo.needsOnboarding, false);
  service.commit({ credential:null, savedAccounts:[], memoryCredential:null, settings:{ ...service.settings, username:'', rememberPassword:false } });
  const next = start(true);
  assert.equal(next.appInfo.needsOnboarding, true);
  assert.equal(next.presenceConsent, 'withdrawn');
  assert.throws(() => next.finishWelcome(input));
  next.finishWelcome({ ...input, participate:false });
  assert.equal(start(true).presenceConsent, 'withdrawn');
});

test('upgrades use local accounts, including secondary accounts, even with a locked vault', t => {
  const { start } = fixture(t);
  const first = start();
  first.setCredentials({ username:input.username, password:input.password, rememberPassword:true });
  const old = JSON.parse(fs.readFileSync(first.file,'utf8'));
  delete old.presenceConsent;
  old.onboardingComplete = false;
  fs.writeFileSync(first.file,JSON.stringify(old));
  assert.equal(start(true).presenceConsent, 'accepted');
  assert.equal(start(false).presenceConsent, 'withdrawn');
  assert.equal(start(false,{}).appInfo.needsOnboarding, false);
  old.savedAccounts = [old.credential];
  old.settings.username = '';
  old.credential = null;
  fs.writeFileSync(first.file,JSON.stringify(old));
  assert.equal(start().appInfo.needsOnboarding, false);
  old.savedAccounts = [];
  old.onboardingComplete = true;
  fs.writeFileSync(first.file,JSON.stringify(old));
  assert.equal(start().appInfo.needsOnboarding, true);
});

test('an unavailable vault requires explicit session-only use and never persists a password', t => {
  const { start } = fixture(t);
  const service = start(false,{});
  assert.throws(() => service.finishWelcome(input), /加密/);
  assert.equal(service.presenceConsent, 'pending');
  assert.equal(fs.existsSync(service.file), false);
  service.finishWelcome({ ...input, rememberPassword:false });
  assert.equal(service.snapshot().credentialStatus.available, true);
  const next = start();
  assert.equal(next.snapshot().credentialStatus.available, false);
  assert.equal(next.appInfo.needsOnboarding, false);
  assert.equal(fs.readFileSync(service.file,'utf8').includes(input.password), false);
});

test('participation only starts during active guard and cancellation stops an outstanding timer', t => {
  const { directory } = fixture(t);
  const online = new OnlineService({directory, origin:'https://example.invalid', requireConsent:true,
    fetchRequest:() => assert.fail('unexpected fetch'), schedule:()=>42, cancel:()=>{} });
  t.after(() => online.dispose());
  online.applyParticipation(true);
  assert.equal(online.timer, null);
  online.updateGuard({ connection:{monitoring:true}, network:{state:'remembered'} });
  assert.equal(online.timer, null);
  online.updateGuard({ portalSessionId:1, connection:{status:'connected',monitoring:true}, network:{state:'remembered',trusted:true} });
  assert.equal(online.timer, 42);
  online.applyParticipation(false);
  assert.equal(online.timer, null);
  assert.equal(online.canReport(), false);
  assert.equal(fs.existsSync(path.join(directory,'online-installation-id')), false);
});
