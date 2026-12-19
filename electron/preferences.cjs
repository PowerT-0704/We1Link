'use strict';

const fs = require('node:fs');
const path = require('node:path');

const neumorphicPalettes = ['default', 'pink', 'violet'];
const fullPalettes = [...neumorphicPalettes, 'mint', 'apricot'];

const defaults = () => ({
  theme: 'light', neumorphicTheme: 'light', gradientTheme: 'light', glassTheme: 'light',
  neumorphicPalette: 'default', gradientPalette: 'default', glassPalette: 'default',
  characterMode: 'expressive', interactionEffects: 'light', reducedMotion: false, notices: 'system',
  quiet: { enabled: true, weekday: '23:00', weekend: '23:30', wake: '06:30', exceptions: {} },
});

function validatePreferences(value) {
  const { theme, neumorphicTheme = theme, gradientTheme = theme, glassTheme = 'light',
    neumorphicPalette = 'default', gradientPalette = 'default', glassPalette = 'default',
    characterMode = 'expressive', interactionEffects = 'light', reducedMotion, notices, quiet } = value || {};
  if (![theme, neumorphicTheme, gradientTheme, glassTheme].every(mode => ['light', 'dark', 'system'].includes(mode)) ||
      !neumorphicPalettes.includes(neumorphicPalette) || !fullPalettes.includes(gradientPalette) || glassPalette !== 'default' ||
      !['expressive', 'simple', 'static', 'off'].includes(characterMode) ||
      !['off', 'light', 'enhanced'].includes(interactionEffects) || typeof reducedMotion !== 'boolean' ||
      !['system', 'app', 'off'].includes(notices) || typeof quiet?.enabled !== 'boolean') throw new Error('偏好选项无效。');
  const { enabled, weekday, weekend, wake, exceptions } = quiet;
  const time = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  if (![weekday, weekend, wake].every(t => typeof t === 'string' && time.test(t)) || weekday <= wake || weekend <= wake) {
    throw new Error('请设置夜间开始和次日早晨恢复时间。');
  }
  if (!exceptions || typeof exceptions !== 'object' || Array.isArray(exceptions) || Object.keys(exceptions).length > 366) throw new Error('日期例外最多 366 条。');
  for (const [date, type] of Object.entries(exceptions)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date ||
        !['weekday', 'weekend', 'off'].includes(type)) throw new Error('日期或作息类型无效。');
  }
  return { theme, neumorphicTheme, gradientTheme, glassTheme, neumorphicPalette, gradientPalette, glassPalette,
    characterMode, interactionEffects, reducedMotion, notices, quiet: { enabled, weekday, weekend, wake, exceptions: { ...exceptions } } };
}

// A post-midnight outage belongs to the preceding evening in Shanghai.
function isQuiet(quiet, now) {
  if (!quiet.enabled) return false;
  const date = new Date(now + 8 * 3600000);
  const time = date.toISOString().slice(11, 16);
  if (time < quiet.wake) date.setUTCDate(date.getUTCDate() - 1);
  const key = date.toISOString().slice(0, 10);
  const schedule = quiet.exceptions[key] || ([5, 6].includes(date.getUTCDay()) ? 'weekend' : 'weekday');
  return schedule !== 'off' && (time < quiet.wake || time >= quiet[schedule]);
}

const inheritedModes = { neumorphic: 'neumorphicTheme', gradient: 'gradientTheme' };

class Preferences {
  constructor(directory) {
    this.file = path.join(directory, 'we1link.json');
    let stored;
    try {
      stored = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      // Retired colours are accepted only when loading an older local profile.
      if (['mint', 'apricot'].includes(stored?.neumorphicPalette)) stored.neumorphicPalette = 'default';
      if (['pink', 'violet', 'mint', 'apricot'].includes(stored?.glassPalette)) stored.glassPalette = 'default';
      this.value = validatePreferences(stored);
    } catch { stored = {}; this.value = defaults(); }
    // Older profiles may have only one colour mode. Keep explicit per-surface choices.
    this.inherited = new Set(Object.values(inheritedModes).filter(key => !Object.hasOwn(stored, key)));
  }
  select(appearance) {
    this.inherited.delete(inheritedModes[appearance]);
  }
  save(value) {
    const next = validatePreferences(value);
    const stored = { ...next };
    const inherited = new Set(this.inherited);
    for (const key of inherited) {
      if (next[key] !== this.value[key]) inherited.delete(key);
      else { next[key] = next.theme; delete stored[key]; }
    }
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(stored), { mode: 0o600 });
    fs.renameSync(this.file + '.tmp', this.file);
    this.inherited = inherited;
    this.value = next;
  }
}

module.exports = { Preferences, isQuiet, defaults, validatePreferences };
