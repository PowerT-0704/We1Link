'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Preferences, defaults, validatePreferences } = require('../electron/preferences.cjs');
const { YibinService } = require('../electron/yibin.cjs');
const { poseFor, arrival, interactive } = require('../src/character.ts');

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
  assert.deepEqual(preferences.value, { ...old, characterMode:'simple', gradientTheme:'dark', neumorphicTheme:'dark' });
  preferences.select('gradient');
  preferences.save({ ...preferences.value, theme:'system' });
  assert.equal(preferences.value.neumorphicTheme, 'system');
  assert.equal(preferences.value.gradientTheme, 'dark');
  preferences.select('neumorphic');
  preferences.save({ ...preferences.value, theme:'light', characterMode:'expressive' });
  assert.deepEqual(new Preferences(directory).value, { ...old, theme:'light', characterMode:'expressive', gradientTheme:'dark', neumorphicTheme:'system' });
});

test('invalid colours and roles are rejected before committing a setting', t => {
  const prefs = new Preferences(temporary(t));
  for (const key of ['neumorphicTheme','gradientTheme','theme','characterMode']) {
    assert.throws(() => prefs.save({ ...prefs.value, [key]:'unknown' }));
  }
  for (const characterMode of ['simple','expressive','static','off']) {
    assert.equal(validatePreferences({ ...defaults(), characterMode }).characterMode, characterMode);
  }
  assert.equal(fs.existsSync(prefs.file), false);
});

for (const appearance of ['neumorphic','gradient']) {
  test(appearance+' supports onboarding, persisted account and isolated palettes without a network request', t => {
    const directory = temporary(t);
    const options = {
      directory, platform:'win32', safeStorage:{ isEncryptionAvailable:()=>true, encryptString: s => Buffer.from(s), decryptString: b => b.toString() },
      operation: () => assert.fail('appearance must not query the network'),
    };
    const initial = new YibinService(options);
    assert.equal(initial.settings.appearance, 'liquid');
    initial.completeOnboarding({ appearance, reconnectIntervalSeconds:3, username:'20260001@ct', password:'example-only', rememberPassword:true });
    initial.savePreferences({ ...initial.snapshot().preferences, gradientTheme:'dark', neumorphicTheme:'system' });
    for (const style of ['gradient','liquid','classic',appearance]) assert.equal(initial.setAppearance(style).settings.appearance, style);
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
    restored.dispose();
  });
}

test('only confirmed transitions celebrate, never ordinary periodic checks', () => {
  assert.equal(arrival(undefined, 'online'), 'welcome');
  assert.equal(arrival('connecting', 'online'), 'success');
  assert.equal(arrival('recovering', 'online'), 'restored');
  for (const pose of ['online','paused','checking','waiting','failed']) assert.equal(arrival(pose, 'online'), undefined);
  for (const scene of ['failed','waiting','recovering','connecting','checking','success','sleep']) assert.equal(interactive(scene), false);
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
  for (const phase of ['waiting-wire', 'waiting-address']) assert.equal(pose('idle',phase),'waiting');
});

test('primary and secondary text in both new themes reach 4.5:1 on solid surfaces', () => {
  function luminance(hex) {
    const channels = hex.match(/../g).map(pair => parseInt(pair,16)/255)
      .map(v => v <= 0.04045 ? v/12.92 : ((v+0.055)/1.055)**2.4);
    return channels[0]*0.2126 + channels[1]*0.7152 + channels[2]*0.0722;
  }
  for (const style of ['gradient','neumorphic']) {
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
