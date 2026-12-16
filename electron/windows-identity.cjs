'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
// electron-builder strips "build" from the packaged manifest.
const { name } = require('../package.json');
const productName = '微连 We1Link';

const production = 'cn.w3f7.we1link';
const development = production + '.dev';
const toastId = '{487AC879-0366-4078-9801-EE11A49F89AC}';

function setIdentity(app) {
  app.setAppUserModelId(app.isPackaged ? production : development);
  if (app.isPackaged && process.platform === 'win32') app.setToastActivatorCLSID(toastId);
}

function isProjectShortcut(link) {
  if (link.appUserModelId !== production || link.args || !path.isAbsolute(link.target)) return false;
  const target = path.resolve(link.target);
  const project = path.resolve(path.dirname(target), '../../..');
  if (path.basename(project).toLowerCase() !== name ||
      path.join(project, 'node_modules/electron/dist/electron.exe').toLowerCase() !== target.toLowerCase()) return false;
  if (!fs.statSync(target).isFile() || fs.realpathSync.native(target).toLowerCase() !== target.toLowerCase()) return false;
  const manifest = JSON.parse(fs.readFileSync(path.join(project, 'package.json'), 'utf8'));
  return manifest.name === name && manifest.build?.appId === production &&
    manifest.build.productName === productName && manifest.main === 'electron/main.cjs' &&
    fs.existsSync(path.join(project, manifest.main));
}

// Never enumerate or rewrite unrelated Start Menu entries. Keep a recoverable original outside Programs.
function repairShortcut(shell, programs, data) {
  const file = path.join(programs, 'Electron.lnk');
  let backup;
  try {
    if (!fs.existsSync(file) || !fs.lstatSync(file).isFile()) return 'skipped';
    const link = shell.readShortcutLink(file);
    if (!isProjectShortcut(link)) return 'skipped';
    const folder = path.join(data, 'shortcut-backups');
    fs.mkdirSync(folder, { recursive: true });
    const copy = path.join(folder, 'Electron-' + randomUUID() + '.lnk.bak');
    fs.copyFileSync(file, copy, fs.constants.COPYFILE_EXCL);
    if (!fs.readFileSync(copy).equals(fs.readFileSync(file))) return 'failed';
    backup = copy;
    if (!shell.writeShortcutLink(file, 'update', { appUserModelId: development })) throw new Error('Shortcut update failed');
    const updated = shell.readShortcutLink(file);
    if (updated.appUserModelId !== development || updated.target !== link.target || updated.args !== link.args) {
      throw new Error('Shortcut verification failed');
    }
    return 'repaired';
  } catch {
    if (backup) {
      try { fs.copyFileSync(backup, file); } catch { return 'restore-failed'; }
    }
    return 'failed';
  }
}

function checkShortcuts(app, shell) {
  if (!app.isPackaged || process.platform !== 'win32') return [];
  const root = path.join(app.getPath('appData'), 'Microsoft');
  const status = repairShortcut(shell, path.join(root, 'Windows/Start Menu/Programs'), app.getPath('userData'));
  const messages = [];
  if (status === 'repaired') messages.push('已备份并修复开发快捷方式的应用标识');
  if (status === 'failed' || status === 'restore-failed') messages.push(status === 'failed'
    ? '开发快捷方式检查未完成，原有设置已保留' : '快捷方式恢复失败，原文件保留在微连数据目录的 shortcut-backups 中');
  for (const file of ['Electron.lnk', productName + '.lnk', 'We1Link.lnk']) {
    try {
      const pinned = path.join(root, 'Internet Explorer/Quick Launch/User Pinned/TaskBar', file);
      if (fs.existsSync(pinned) && isProjectShortcut(shell.readShortcutLink(pinned))) {
        messages.push('任务栏仍固定了开发图标，请取消固定并从开始菜单重新固定微连');
        break;
      }
    } catch { /* A stale pin never blocks startup. */ }
  }
  return messages;
}

module.exports = { setIdentity, checkShortcuts, repairShortcut };
