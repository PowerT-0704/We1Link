'use strict';

const { execFile } = require('node:child_process');
const { join } = require('node:path');
const { promisify } = require('node:util');
const { campusSsid } = require('./campus-network.cjs');

const execute = promisify(execFile);
async function runWlan(...args) {
  const netsh = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'netsh.exe');
  const { stdout } = await execute(netsh, ['wlan', ...args], { windowsHide: true, timeout: 4000, maxBuffer: 128 * 1024 });
  return stdout;
}

function createCampusWifiJoin(canJoin, run = runWlan, candidates = () => [campusSsid]) {
  let running = false;
  return async () => {
    if (running || !canJoin()) return false;
    running = true;
    try {
      const interfaces = await run('show', 'interfaces');
      if (interfaces.split(/\r?\n/).some(line => /^\s*SSID\s*:\s*(.*?)\s*$/.exec(line)?.[1] && candidates().includes(line.split(':').slice(1).join(':').trim()))) return false;
      const networks = await run('show', 'networks', 'mode=ssid');
      const visible = new Set(networks.split(/\r?\n/).map(line => /^\s*SSID\s+\d+\s*:\s*(.*?)\s*$/.exec(line)?.[1]));
      const target = candidates().find(label => visible.has(label));
      if (!target || !canJoin()) return false;
      // Windows connects only through an existing saved profile of this name.
      await run('connect', 'name=' + target, 'ssid=' + target);
      return true;
    } catch {
      return false; // Wi-Fi scan permissions and missing profiles are handled by Windows.
    } finally {
      running = false;
    }
  };
}

module.exports = { createCampusWifiJoin };
