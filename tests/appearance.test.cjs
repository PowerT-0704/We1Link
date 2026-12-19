'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Preferences, defaults, validatePreferences } = require('../electron/preferences.cjs');
const { YibinService } = require('../electron/yibin.cjs');
const { poseFor, arrival, interactive, recoveryPose } = require('../src/character.ts');

function temporary(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'we1link-theme-'));
  t.after(() => fs.rmSync(directory, { recursive:true, force:true }));
  return directory;
}

test('v1.0.1 preferences adopt existing colours without resetting quiet dates or notices', t => {
  const directory = temporary(t);
  const old = { theme:'dark', reducedMotion:true, notices:'off', quiet: { ...defaults().quiet, weekday:'22:10', exceptions:{ '2026-12-31':'weekend' } } };
  fs.writeFileSync(path.join(directory, 'we1link.json'), JSON.stringify(old));
  const preferences = new Preferences(directory);
  assert.deepEqual(preferences.value, { ...defaults(), ...old, characterMode:'expressive', gradientTheme:'dark', neumorphicTheme:'dark' });
  preferences.select('gradient');
  preferences.save({ ...preferences.value, theme:'system' });
  assert.equal(preferences.value.neumorphicTheme, 'system');
  assert.equal(preferences.value.gradientTheme, 'dark');
  preferences.select('neumorphic');
  preferences.save({ ...preferences.value, theme:'light', characterMode:'expressive' });
  assert.deepEqual(new Preferences(directory).value, { ...defaults(), ...old, theme:'light', characterMode:'expressive', gradientTheme:'dark', neumorphicTheme:'system' });
});

for (const [key,retired] of [
  ['neumorphicPalette','mint'], ['neumorphicPalette','apricot'],
  ['glassPalette','pink'], ['glassPalette','violet'], ['glassPalette','mint'], ['glassPalette','apricot'],
]) {
  test('loading retired ' + key + ' ' + retired + ' preserves every other preference', t => {
    const directory = temporary(t);
    const file = path.join(directory, 'we1link.json');
    const old = {
      theme:'dark', neumorphicTheme:'system', gradientTheme:'light', glassTheme:'dark',
      neumorphicPalette:'pink', gradientPalette:'mint', glassPalette:'default', [key]:retired,
      characterMode:'static', reducedMotion:true, notices:'app',
      quiet:{ enabled:false, weekday:'22:05', weekend:'23:10', wake:'07:15', exceptions:{ '2026-12-31':'off' } },
    };
    fs.writeFileSync(file, JSON.stringify(old));
    const prefs = new Preferences(directory);
    const expected = { ...old, [key]:'default', interactionEffects:'light' };
    assert.deepEqual(prefs.value, expected);
    assert.throws(() => validatePreferences(old), /偏好选项无效/);
    assert.throws(() => prefs.save(old), /偏好选项无效/);
    assert.deepEqual(prefs.value, expected);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), old);
    prefs.save(prefs.value);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), expected);
    assert.deepEqual(new Preferences(directory).value, expected);
  });
}

test('retired glass and neumorphic colours migrate together without losing system mode', t => {
  const directory = temporary(t);
  const current = { ...defaults(), glassTheme:'system', gradientPalette:'apricot', notices:'off' };
  const old = { ...current, glassPalette:'pink', neumorphicPalette:'mint' };
  fs.writeFileSync(path.join(directory, 'we1link.json'), JSON.stringify(old));
  const prefs = new Preferences(directory);
  assert.deepEqual(prefs.value, current);
  prefs.save(prefs.value);
  assert.deepEqual(new Preferences(directory).value, current);
});

test('glass stays neutral alongside three neumorphic and five gradient colours', t => {
  const directory = temporary(t);
  const prefs = new Preferences(directory);
  for (const neumorphicPalette of ['default','pink','violet']) {
    for (const palette of ['default','pink','violet','mint','apricot']) {
      const next = { ...prefs.value, neumorphicPalette, gradientPalette:palette, glassPalette:'default' };
      prefs.save(next);
      assert.deepEqual(new Preferences(directory).value, next);
    }
  }
});

test('retired palette migration does not relax validation of unrelated or unknown values', t => {
  const directory = temporary(t);
  for (const invalid of [{ neumorphicPalette:'unknown' }, { neumorphicPalette:'mint', gradientPalette:'unknown' },
    { glassPalette:'unknown' }, { glassPalette:'pink', glassTheme:'unknown' }]) {
    fs.writeFileSync(path.join(directory, 'we1link.json'), JSON.stringify({ ...defaults(), notices:'off', ...invalid }));
    assert.deepEqual(new Preferences(directory).value, defaults());
  }
});

test('expressive is the initial dinosaur, persisted quiet and static modes are not promoted', t => {
  const directory = temporary(t);
  const preferences = new Preferences(directory);
  assert.equal(preferences.value.characterMode, 'expressive');
  for (const characterMode of ['simple','static','off','expressive']) {
    preferences.save({ ...preferences.value, characterMode, reducedMotion:true });
    const saved = new Preferences(directory);
    assert.equal(saved.value.characterMode, characterMode);
    assert.equal(saved.value.reducedMotion, true);
  }
});

test('interaction effects default to light and persist independently of character and reduced motion', t => {
  const directory = temporary(t);
  const service = new YibinService({ directory, operation: () => assert.fail('effects must not query the network') });
  t.after(() => service.dispose());
  assert.equal(service.snapshot().preferences.interactionEffects, 'light');
  const original = { ...service.snapshot().preferences, characterMode:'static', reducedMotion:true };
  service.savePreferences(original);
  for (const interactionEffects of ['enhanced','off','light']) {
    const expected = { ...original, interactionEffects };
    const saved = service.savePreferences({ ...service.snapshot().preferences, interactionEffects });
    assert.deepEqual(saved.preferences, expected);
    assert.deepEqual(new Preferences(directory).value, expected);
  }
});

test('invalid colours, roles and interaction effects are rejected before committing a setting', t => {
  const prefs = new Preferences(temporary(t));
  for (const key of ['neumorphicTheme','gradientTheme','glassTheme','theme','neumorphicPalette','gradientPalette','glassPalette','characterMode','interactionEffects']) {
    assert.throws(() => prefs.save({ ...prefs.value, [key]:'unknown' }));
  }
  for (const characterMode of ['simple','expressive','static','off']) {
    assert.equal(validatePreferences({ ...defaults(), characterMode }).characterMode, characterMode);
  }
  assert.equal(fs.existsSync(prefs.file), false);
});

for (const appearance of ['neumorphic','gradient','liquid','glass']) {
  test(appearance+' supports onboarding, persisted account and isolated palettes without a network request', t => {
    const directory = temporary(t);
    const options = {
      directory, platform:'win32', safeStorage:{ isEncryptionAvailable:()=>true, encryptString: s => Buffer.from(s), decryptString: b => b.toString() },
      operation: () => assert.fail('appearance must not query the network'),
    };
    const initial = new YibinService(options);
    assert.equal(initial.settings.appearance, 'neumorphic');
    initial.completeOnboarding({ appearance, reconnectIntervalSeconds:3, username:'20260001@ct', password:'example-only', rememberPassword:true });
    initial.savePreferences({ ...initial.snapshot().preferences, gradientTheme:'dark', neumorphicTheme:'system', glassTheme:'dark',
      neumorphicPalette:'pink', gradientPalette:'mint', glassPalette:'default' });
    for (const style of ['neumorphic','gradient','liquid','glass',appearance]) assert.equal(initial.setAppearance(style).settings.appearance, style);
    assert.throws(() => initial.setAppearance('invalid'));
    initial.dispose();
    const restored = new YibinService(options);
    const snapshot = restored.snapshot();
    assert.equal(snapshot.settings.appearance, appearance);
    assert.equal(snapshot.settings.reconnectIntervalSeconds, 3);
    assert.equal(snapshot.settings.username, '20260001@ct');
    assert.equal(snapshot.hasPassword, true);
    assert.equal(snapshot.preferences.gradientTheme, 'dark');
    assert.equal(snapshot.preferences.neumorphicTheme, 'system');
    assert.equal(snapshot.preferences.glassTheme, 'dark');
    assert.equal(snapshot.preferences.neumorphicPalette, 'pink');
    assert.equal(snapshot.preferences.gradientPalette, 'mint');
    assert.equal(snapshot.preferences.glassPalette, 'default');
    restored.dispose();
  });
}

test('upgrading a retired appearance preserves the account and explicit per-surface modes', t => {
  for (const explicit of [false, true]) {
    const directory = temporary(t);
    const service = new YibinService({ directory });
    service.setCredentials({ username:'20260001@ct', password:'test-only', rememberPassword:false });
    service.prepareWelcome(false);
    service.setPresenceChoice(false);
    const saved = JSON.parse(fs.readFileSync(service.file, 'utf8'));
    saved.settings.appearance = 'classic';
    fs.writeFileSync(service.file, JSON.stringify(saved));
    fs.writeFileSync(service.preferences.file, JSON.stringify({ theme:'dark', ...(explicit ? { neumorphicTheme:'system' } : {}),
      gradientTheme:'light', notices:'app', reducedMotion:true, quiet:defaults().quiet }));
    service.dispose();

    const restored = new YibinService({ directory });
    restored.prepareWelcome(false);
    assert.equal(restored.appInfo.needsOnboarding, false);
    assert.equal(restored.settings.username, '20260001@ct');
    assert.equal(restored.presenceConsent, 'withdrawn');
    assert.equal(restored.settings.appearance, 'neumorphic');
    assert.equal(restored.preferences.value.neumorphicTheme, explicit ? 'system' : 'dark');
    assert.equal(restored.preferences.value.gradientTheme, 'light');
    assert.equal(restored.preferences.value.glassTheme, 'light');
    assert.equal(restored.preferences.value.glassPalette, 'default');
    assert.equal(restored.preferences.value.notices, 'app');
    assert.equal(restored.preferences.value.reducedMotion, true);
    assert.equal(YibinService.supportsAppearance('classic'), false);
    assert.throws(() => restored.setAppearance('classic'), /外观/);
    assert.throws(() => restored.completeOnboarding({ skip:true, appearance:'classic' }), /外观/);
    assert.deepEqual(JSON.parse(fs.readFileSync(restored.file, 'utf8')), saved);
    restored.setAccountVisibility('full');
    assert.equal(JSON.parse(fs.readFileSync(restored.file, 'utf8')).settings.appearance, 'neumorphic');
    restored.dispose();
  }
});

test('glass uses a v1.1.1-compatible fallback and only restores the matching marker', t => {
  const directory = temporary(t);
  const service = new YibinService({ directory });
  service.setAppearance('glass');
  service.setAccountVisibility('full');
  const saved = JSON.parse(fs.readFileSync(service.file, 'utf8'));
  assert.equal(saved.settings.appearance, 'neumorphic');
  assert.equal(saved.glassAppearance, true);
  assert.equal(Object.hasOwn(saved.settings, 'glassAppearance'), false);
  service.dispose();
  const restored = new YibinService({ directory });
  assert.equal(restored.settings.appearance, 'glass');
  assert.equal(restored.settings.accountVisibility, 'full');
  restored.setAppearance('neumorphic');
  assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(restored.file, 'utf8')), 'glassAppearance'), false);
  restored.dispose();
  saved.settings.appearance = 'gradient';
  fs.writeFileSync(service.file, JSON.stringify(saved));
  const changed = new YibinService({ directory });
  assert.equal(changed.settings.appearance, 'gradient');
  changed.dispose();
});

test('a surface switch applies the window material before a single snapshot and skips redundant work', t => {
  const service = new YibinService({ directory: temporary(t) });
  const events = [];
  const apply = () => {
    events.push(service.settings.appearance);
    service.appInfo.windowGlass = service.settings.appearance === 'liquid';
  };
  service.on('snapshot', value => events.push(value.app.windowGlass));
  service.setAppearance('liquid', apply);
  service.setAppearance('liquid', apply);
  service.setAppearance('glass', apply);
  assert.deepEqual(events, ['liquid', true, 'glass', false]);
  service.dispose();
});

test('only confirmed transitions celebrate, never ordinary periodic checks', () => {
  assert.equal(arrival(undefined, 'online'), 'welcome');
  assert.equal(arrival('connecting', 'online'), 'success');
  assert.equal(arrival('recovering', 'online'), 'restored');
  for (const pose of ['online','paused','checking','waiting','failed']) assert.equal(arrival(pose, 'online'), undefined);
  for (const scene of ['failed','waiting','recovering','connecting','checking','success','sleep']) assert.equal(interactive(scene), false);
});

test('the head stays still through recovery probes and only nods on confirmed recovery', () => {
  let current = 'recovering';
  for (const next of ['checking','connecting','checking','recovering']) {
    current = recoveryPose(current,next);
    assert.equal(current,'recovering');
    assert.equal(arrival(current,next),undefined);
  }
  assert.equal(arrival(current,recoveryPose(current,'online')),'restored');
  for (const next of ['paused','sleep','failed','offline','waiting']) assert.equal(recoveryPose(current,next),next);
  assert.equal(recoveryPose('online','checking'),'checking');
  assert.equal(recoveryPose('offline','connecting'),'connecting');
});

test('dinosaur follows recovery, checking and pause separately from connectivity', () => {
  const pose = (status, recovery = 'idle', flags = {}) => poseFor({ connection:{ status, ...flags }, recovery });
  assert.equal(pose('connected', 'idle', { refreshing:true }), 'online');
  assert.equal(pose('connected', 'paused'), 'paused');
  assert.equal(pose('idle', 'quiet'), 'sleep');
  assert.equal(pose('connecting', 'reconnecting'), 'recovering');
  assert.equal(pose('connecting'), 'connecting');
  assert.equal(pose('error', 'failed'), 'failed');
  assert.equal(pose('error', 'failed', { awaitingConfirmation:true }), 'checking');
  assert.equal(pose('idle', 'idle', { checkedAt:'example' }), 'offline');
  assert.equal(pose('idle','waiting-address'),'waiting');
});

test('quiet outages suppress stale handoff prompts while a working Wi-Fi keeps its online pose', () => {
  const deviceLimit = { active:true, phase:'waiting', medium:'wired', attempts:4, maxAttempts:5 };
  const pose = (status, recovery, flags = {}) => poseFor({ connection:{ status, ...flags }, recovery, deviceLimit });
  assert.equal(pose('connected','idle'),'online');
  assert.equal(pose('idle','idle'),'waiting');
  assert.equal(pose('idle','quiet', { awaitingConfirmation:true }),'sleep');
  assert.equal(pose('idle','quiet', { reconnectPaused:true }),'paused');
  assert.equal(pose('connecting','reconnecting'),'recovering');
  deviceLimit.active = false;
  assert.equal(pose('idle','idle', { awaitingConfirmation:true }),'checking');
  assert.equal(pose('idle','quiet'),'sleep');
});

test('primary and secondary text reach 4.5:1 on solid surfaces', () => {
  function luminance(hex) {
    const channels = hex.match(/../g).map(pair => parseInt(pair,16)/255)
      .map(v => v <= 0.04045 ? v/12.92 : ((v+0.055)/1.055)**2.4);
    return channels[0]*0.2126 + channels[1]*0.7152 + channels[2]*0.0722;
  }
  for (const style of ['gradient','neumorphic','glass']) {
    const source = fs.readFileSync(path.join(__dirname,'../src',style+'.css'),'utf8');
    for (const mode of [0,1]) {
      const colour = key => {
        const pattern = new RegExp('--'+key+':#([0-9a-f]{3,6});','gi');
        const raw = [...source.matchAll(pattern)][mode][1];
        return raw.length === 3 ? raw.replace(/./g,'$&$&') : raw;
      };
      for (const background of ['base','surface']) {
        for (const text of ['ink','sub','accent']) {
          const [a,b] = [luminance(colour(background)),luminance(colour(text))].sort((x,y)=>x-y);
          assert.ok((b+0.05)/(a+0.05) >= 4.5, [style,mode,text,background].join(' '));
        }
      }
    }
  }
});
