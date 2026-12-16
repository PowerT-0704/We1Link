'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { randomId } = require('./online-protocol.cjs');

const labels = {
  school: ['宜宾校区 · 校方公告', '摘录自学校官方认证门户'],
  developer: ['微连 · 开发者公告', '来自 PowerT0704'],
};

const escapeXml = value => value.replace(/[\u0000-\u001f]/g, ' ').replace(/&/g, '&amp;')
  .replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

function toastOptions({ source, token, titles }, iconUrl) {
  const [title, credit] = labels[source];
  const heading = titles.length === 1 ? titles[0] : titles[0] + ' 等 ' + titles.length + ' 篇公告';
  const groupId = 'wl-' + source;
  const launch = 'we1link-notice:' + token;
  // A custom launch payload survives renderer disposal and Windows Action Center reactivation.
  // Never accept XML, URLs or launch arguments from a notice itself.
  const logo = iconUrl ? '<image placement="appLogoOverride" src="' + escapeXml(iconUrl) + '"/>' : '';
  const toastXml = '<toast launch="' + launch + '"><header id="' + groupId + '" title="' + title +
    '" arguments="' + launch + '"/><visual><binding template="ToastGeneric">' + logo +
    '<text>' + title + '</text><text>' + escapeXml(heading) + '</text><text placement="attribution">' +
    credit + '</text></binding></visual></toast>';
  return { id: token.replaceAll('-', '').slice(0, 16), groupId, groupTitle: title, title, body: heading + '\n' + credit, toastXml };
}

function windowsNotifications({ app, Notification }, activate) {
  if (!app.isPackaged || process.platform !== 'win32') return null;
  try {
    if (!Notification.isSupported()) return null;
    Notification.handleActivation(details => {
      const prefix = 'we1link-notice:';
      if (typeof details.arguments !== 'string' || !details.arguments.startsWith(prefix)) return;
      const token = details.arguments.slice(prefix.length);
      if (randomId(token)) activate(token);
    });
  } catch { return null; }

  let iconUrl;
  return (batch, done, clicked) => {
    if (!iconUrl) {
      try {
        // Windows cannot read an image inside app.asar.
        const icon = path.join(app.getPath('userData'), 'notice-icon.png');
        fs.copyFileSync(path.join(__dirname, '../assets/icon.png'), icon);
        iconUrl = pathToFileURL(icon).href;
      } catch { /* The registered application icon is still available. */ }
    }
    const toast = new Notification(toastOptions(batch, iconUrl));
    toast.once('show', () => done(true));
    toast.once('failed', () => done(false));
    toast.once('click', clicked);
    toast.show();
    return () => toast.close();
  };
}

module.exports = { toastOptions, windowsNotifications };
