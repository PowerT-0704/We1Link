'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const valid = value => typeof value === 'string' && /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/.test(value);
const order = new Intl.Collator('en', { numeric: true });
const before = (left, right) => order.compare(left, right) < 0;

function installedFrom(resources, version) {
  try {
    const file = path.join(resources, 'we1link-upgrade.ini');
    if (fs.statSync(file).size > 128) return null;
    const match = /^\[Upgrade\]\r?\nFrom=([\d.]+)\r?\nTo=([\d.]+)\r?\n?$/.exec(fs.readFileSync(file, 'utf8'));
    return match && valid(match[1]) && match[2] === version && before(match[1], version) ? match[1] : null;
  } catch { return null; }
}

// The installer marker bridges versions that predate the per-user history.
// Keep acknowledgement separate from startup so a tray launch cannot consume it.
class UpgradeNotice {
  constructor({ directory, resources, version, freshInstall = false }) {
    this.file = path.join(directory, 'upgrade-notice.json');
    this.version = version;
    if (!valid(version)) return;
    if (!freshInstall) {
      try {
        const { highest, acknowledged } = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        if (valid(highest) && valid(acknowledged) && !before(highest, acknowledged)) {
          this.highest = highest;
          this.acknowledged = acknowledged;
          if (!before(highest, version)) return;
        }
      } catch (error) {
        // A damaged history is not evidence of an upgrade. Never replay an old marker.
        if (error.code === 'ENOENT') this.acknowledged = installedFrom(resources, version);
      }
    }
    this.highest = version;
    this.acknowledged ??= version;
    this.save();
  }

  pending() {
    return this.highest === this.version && this.acknowledged && before(this.acknowledged, this.version)
      ? { from: this.acknowledged, to: this.version } : null;
  }

  acknowledge(version) {
    if (version !== this.version || !this.pending()) return false;
    this.acknowledged = version;
    if (!this.save()) throw new Error('本次更新说明已关闭，但未能保存阅读进度。');
    return true;
  }

  save() {
    const temp = this.file + '.' + randomUUID() + '.tmp';
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(temp, JSON.stringify({ highest: this.highest, acknowledged: this.acknowledged }), { flag: 'wx', mode: 0o600 });
      fs.renameSync(temp, this.file);
      return true;
    } catch {
      try { fs.rmSync(temp, { force: true }); } catch { /* Keep the last valid history. */ }
      return false;
    }
  }
}

module.exports = { UpgradeNotice };
