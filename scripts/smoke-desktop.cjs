'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { _electron: electron } = require('playwright');
const root = path.resolve(__dirname, '..');
const artifacts = path.join(root, 'artifacts', 'v' + require('../package.json').version);
const target = path.join(artifacts, 'checks');
const appPath = process.env.WE1LINK_CHECK_ASAR ? path.join(root, 'release/win-unpacked/resources/app.asar') : path.join(root, 'artifacts', 'preview');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function seedAccount(directory) {
  const { YibinService } = require('../electron/yibin.cjs');
  const fixture = new YibinService({ directory });
  fixture.setCredentials({ username:'20260005@cm', password:'fixture-only', rememberPassword:false });
  fixture.dispose();
}

async function check(scale) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'we1link-desktop-'));
  seedAccount(data);
  const instance = await electron.launch({
    args: [appPath, '--force-device-scale-factor=' + scale],
    env: { ...process.env, WE1LINK_DATA_DIR: data, WE1LINK_TEST_OFFLINE: '1', CAMPUS_LINK_ONLINE_URL: '', VITE_DEV_SERVER_URL: '' },
    timeout: 14000,
  });
  try {
    const page = await instance.firstWindow({ timeout: 8000 });
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));
    const button = name => page.getByRole('button', { name, exact: true }).first();
    const nav = async name => {
      await page.locator('nav').getByRole('button', { name, exact: true }).click();
      await page.getByText(name, { exact: true }).and(page.locator('.breadcrumb strong')).waitFor();
      await page.waitForFunction(() => document.querySelector('.nav-glider')?.getAnimations().length === 0);
    };
    await page.locator('.connection-banner').waitFor();
    const size = scale === 1 ? [1260, 850] : scale === 1.25 ? [940, 650] : scale === 1.5 ? [820, 580] : [720, 520];
    await instance.evaluate(({ BrowserWindow }, dimensions) => BrowserWindow.getAllWindows()[0].setSize(...dimensions), size);
    await wait(470);
    assert.equal(await instance.evaluate(({ app }) => app.getPath('userData')), data);
    assert.equal(await instance.evaluate(({ app }) => app.getVersion()), require('../package.json').version);
    const info = await page.evaluate(() => [devicePixelRatio, innerWidth, innerHeight]);
    console.log('layout', info);
    assert.ok(Math.abs(info[0] - scale) < 0.01);
    await page.locator('html[data-appearance=neumorphic][data-theme=light]').waitFor();
    assert.notEqual(await page.locator('.sidebar-note .tiny-orbit').evaluate(node => getComputedStyle(node).boxShadow),'none');
    await page.evaluate(() => window.campus.setAppearance('liquid'));
    await page.locator('html[data-appearance=liquid][data-theme=light]').waitFor();
    assert.equal(await page.locator('nav button').count(), 6);
    assert.equal(await page.locator('.quick-card > .quick-setting').count(), 4);
    assert.equal(await page.locator('.compact-access .quick-setting').count(), 1);
    const access = page.locator('.compact-access');
    const summary = access.locator('.wifi-summary');
    await summary.click();
    await access.locator('.wifi-panel:popover-open').waitFor();
    assert.equal(await access.locator('.wifi-option').count(), 2);
    const joinWifi = access.getByRole('switch', { name:'主动连接校园 Wi-Fi' });
    assert.ok(await joinWifi.isChecked());
    assert.ok(await access.getByRole('switch', { name:'智能切网接续' }).isChecked());
    await joinWifi.click();
    await access.locator('.wifi-option [aria-checked=false]').waitFor();
    await access.locator('select').selectOption('free');
    await page.keyboard.press('Escape');
    await access.locator('.wifi-panel').waitFor({ state:'hidden' });
    await access.getByRole('radio',{name:'无线守护'}).click();
    await access.locator('input[value=wireless]:checked:enabled').waitFor();
    await nav('网络管理');
    assert.equal(await page.locator('#campus-wifi-mode').inputValue(), 'free');
    assert.ok(await page.getByRole('radio',{name:'无线守护'}).isChecked());
    assert.ok(await page.getByRole('switch',{name:'主动连接校园 Wi-Fi'}).isChecked());
    await page.getByRole('switch',{name:'主动连接校园 Wi-Fi'}).click();
    await page.locator('#campus-wifi-mode').selectOption('prefer-dorm');
    await page.getByRole('radio',{name:'自动',exact:true}).click();
    await page.locator('input[value=auto]:checked:enabled').waitFor();
    await nav('连接概览');
    await summary.click();
    assert.equal(await access.locator('select').inputValue(), 'prefer-dorm');
    await page.keyboard.press('Escape');
    assert.ok(await access.getByRole('radio',{name:'自动',exact:true}).isChecked());
    const interval = page.getByLabel('断连检测间隔（秒）', { exact:true });
    const saveInterval = async seconds => {
      await interval.fill(String(seconds));
      await button('保存间隔').click();
      await page.locator('#reconnect-interval-help').filter({ hasText:'当前 ' + seconds + ' 秒' }).waitFor();
      assert.equal(await page.evaluate(async () => (await window.campus.getSnapshot()).settings.reconnectIntervalSeconds), seconds);
    };
    assert.equal(await interval.inputValue(), '10');
    assert.equal(await page.getByRole('switch', { name:'启动后自动连接' }).isDisabled(), true);
    for (const invalid of ['2', '3601', '3.5']) {
      await interval.fill(invalid);
      await interval.press('Enter');
      await page.locator('#reconnect-interval-error').waitFor();
      await checkLayout(page, '无效间隔');
    }
    await saveInterval(3);
    for (const item of ['.lg-panel', '.lg-topbar', '.signal-art', '.activity-card', '#username', '#password']) await page.locator(item).first().waitFor();
    await page.locator('#username').fill('20260005@cm');
    assert.equal(await page.locator('.carrier-field select').inputValue(), 'cm');
    await button('显示密码').click();
    assert.equal(await page.locator('#password').getAttribute('type'), 'text');
    await button('隐藏密码').click();
    await page.locator('#username').clear();
    await page.locator('main').evaluate(el => el.scrollTo(0,0));
    const area = await page.evaluate(() => {
      const style = s => getComputedStyle(document.querySelector(s));
      return [style('.sidebar').backgroundColor, style('.titlebar').backgroundColor,
        style('main').borderTopLeftRadius, style('main').backgroundColor, style('.account-card').backgroundColor,
        style('.lg-panel').top, style('.lg-panel').borderRadius, style('.presence-summary,.heading-dot').color];
    });
    assert.deepEqual(area, ['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)', '0px', 'rgb(242, 246, 252)', 'rgb(252, 253, 255)', '8px', '20px', 'rgb(40, 92, 165)']);
    const sparkle = await page.locator('.sidebar-note .tiny-orbit').evaluate(node => {
      const css = getComputedStyle(node);
      return [css.backgroundColor,css.backgroundImage,css.boxShadow,getComputedStyle(node.querySelector('svg')).color];
    });
    assert.deepEqual(sparkle,['rgba(0, 0, 0, 0)','none','none','rgb(37, 78, 130)']);
    const seam = await page.evaluate(() => {
      const bounds = selector => document.querySelector(selector).getBoundingClientRect();
      return [bounds('.lg-panel').right-bounds('.lg-topbar').left, bounds('.lg-topbar').bottom-bounds('main').top];
    });
    assert.ok(seam.every(offset => Math.abs(offset) < 1),'Liquid frame seam '+seam);
    if (scale === 1) await checkColumns(page);
    for (const tab of ['连接概览', '网络管理', '消息中心', '活动日志', '开发日志', '应用设置']) {
      await nav(tab);
      await checkLayout(page, tab);
      if (tab === '网络管理' || tab === '应用设置') {
        assert.equal(await interval.inputValue(), tab === '网络管理' ? '3' : '4');
        await saveInterval(tab === '网络管理' ? 4 : 3600);
        await page.locator('main').evaluate(el => el.scrollTo(0,0));
      }
      if (scale === 2) await page.screenshot({ path: path.join(target, tab + '.png') });
    }
    const appearance = page.getByRole('radio', { name:'玻璃拟态' });
    await appearance.click();
    const theme = page.getByLabel('明暗配色');
    await theme.selectOption('system');
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.locator('html[data-theme=dark]').waitFor();
    await page.emulateMedia({ colorScheme: 'light' });
    await page.locator('html[data-theme=light]').waitFor();
    await theme.selectOption('dark');
    await page.locator('html[data-theme=dark]').waitFor();
    await page.getByRole('radio', { name:'液态玻璃' }).click();
    await page.locator('html[data-appearance=liquid][data-theme=light]').waitFor();
    await appearance.click();
    await page.locator('html[data-appearance=glass][data-theme=dark]').waitFor();
    assert.equal(await theme.inputValue(), 'dark');
    await nav('网络管理');
    await button('添加账号').click();
    await page.locator('#manage-username').fill('20260001@cu');
    assert.equal(await page.locator('dialog .carrier-field select').inputValue(), 'cu');
    await page.locator('#manage-password').fill('local-test-only');
    await button('保存账号密码').click();
    await page.locator('#manage-password').waitFor({ state: 'detached' });
    await page.locator('.saved-account-name').filter({hasText:'@cu'}).waitFor();
    assert.ok(!fs.readFileSync(path.join(data, 'settings.json'), 'utf8').includes('local-test-only'));
    await page.getByLabel('例外日期').fill('2026-12-20');
    await button('保存例外').click();
    await button('移除').waitFor();
    await checkLayout(page, '网络管理 dark');
    await nav('连接概览');
    await page.locator('.home-saved-account').waitFor({timeout:3000});
    await checkLayout(page, '已保存账号 dark');
    assert.equal(await interval.inputValue(), '3600');
    assert.equal(await page.getByRole('switch', { name:'启动后自动连接' }).isEnabled(), true);
    await button('登录其他账号').click();
    await page.locator('.account-switch-modal').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('.account-switch-modal').waitFor({ state: 'detached' });
    assert.deepEqual(errors, []);
    if (scale === 1 && process.env.MEASURE) {
      const style = process.env.REVIEW_STYLE || 'glass';
      if (style !== 'glass') {
        await page.evaluate(async name => {
          await window.campus.setAppearance(name);
          const { preferences } = await window.campus.getSnapshot();
          if (name !== 'liquid') await window.campus.savePreferences({ ...preferences, [name + 'Theme']:'dark' });
        }, style);
        await page.locator('html[data-appearance='+style+'][data-theme='+(style === 'liquid' ? 'light' : 'dark')+']').waitFor();
        await wait(400);
      }
      await measure(instance, page);
    }
  } catch (failure) {
    const [page] = instance.windows();
    if (page && !page.isClosed()) console.log('Offline test window', (await page.locator('body').innerText()).slice(0,660));
    throw failure;
  } finally {
    await instance.close();
    if (path.dirname(data) === os.tmpdir() && path.basename(data).startsWith('we1link-desktop-')) fs.rmSync(data, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function checkLayout(page, tab) {
  const overflow = await page.evaluate(() => [...document.querySelectorAll(
    'main, .overview-grid, .overview-side, .card, nav, .settings-row, .fields, .titlebar, .page-heading, .session-details, .quick-setting, .saved-account-face'
  )].filter(e => e.scrollWidth > e.clientWidth + 2).map(e => [e.className || e.tagName, e.clientWidth, e.scrollWidth]));
  assert.deepEqual(overflow, [], tab + ' overflows ' + JSON.stringify(overflow));
  const punctuation = await page.evaluate(() => [...document.querySelectorAll(
    'h1, h2, .quick-setting p, button, .page-heading p, .connection-banner p'
  )].map(e => e.textContent.trim()).filter(t => /。$/.test(t)));
  assert.deepEqual(punctuation, []);
  const sidebar = await page.evaluate(() => {
    const scroll = document.querySelector('.lg-panel-inner') ?? document.querySelector('.sidebar');
    return scroll.scrollHeight - scroll.clientHeight;
  });
  assert.ok(sidebar <= 2, tab + ' sidebar offscreen ' + sidebar);
  const active = await page.locator('nav .active').boundingBox();
  const glider = await page.locator('.nav-glider').boundingBox();
  if (glider) assert.ok(Math.abs(active.y - glider.y) < 2.1, tab + ' navigation misaligned');
}

// Same baseline as the v1.5.4 overview: main and side cards share both edges.
async function checkColumns(page) {
  const session = await page.locator('.account-card').boundingBox();
  const preferences = await page.locator('.quick-card').boundingBox();
  const scheme = await page.locator('.overview-scheme').boundingBox();
  assert.ok(Math.abs(session.y - preferences.y) < 1);
  assert.ok(Math.abs(session.y + session.height - scheme.y - scheme.height) < 2);
  const note = await page.locator('.session-footnote').count() && await page.locator('.session-footnote').boundingBox();
  if (note) {
    const gap = session.y + session.height - note.y - note.height;
    assert.ok(gap >= 20 && gap <= 36, 'Session bottom spacing ' + gap);
  }
  assert.ok(Math.abs(session.width / preferences.width - 1.8) < 0.02);
  assert.equal(Math.round(preferences.x - session.x - session.width), 21);
}

async function checkOnline() {
  const instance = await electron.launch({ args: [path.join(__dirname, 'preview-window.cjs'), '--exercise-retry', '--force-device-scale-factor=1'] });
  try {
    const page = await instance.firstWindow();
    page.setDefaultTimeout(6800);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const button = name => page.getByRole('button', { name, exact: true }).first();
    await page.bringToFront();
    await page.evaluate(() => window.campus.setAppearance('liquid'));
    await page.getByText('暂无法读取', { exact:true }).waitFor();
    assert.equal(await page.locator('.session-details .identity-button').count(), 0);
    assert.equal(await page.locator('.session-details div').filter({hasText:'当前账号'}).locator('dd').innerText(), '未确认');
    // Automatic retries deliberately pause in the background. The simulated
    // failure and the window gaining foreground can arrive in either order.
    await instance.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].focus());
    await page.waitForFunction(() => document.hasFocus() && !document.hidden);
    await page.getByText('2 台', { exact:true }).waitFor();
    await page.locator('.presence-summary').filter({ hasText: '26' }).waitFor();
    assert.equal(await button('记住此校园网').count(), 0);
    await page.getByText(/已记住当前校园网/).first().waitFor();
    await button('刷新设备').click();
    await page.getByText('3 台', { exact:true }).waitFor();
    await checkColumns(page);
    assert.equal(await page.locator('.session-details dt').count(), 9);
    assert.equal(await button('切换当前账号可见性').innerText(), '20••••115@ct');
    await button('切换当前账号可见性').click();
    await page.getByText('202600115@ct', { exact:true }).waitFor();
    assert.match(await page.locator('.connection-banner').innerText(), /示例同学，.*192\.0\.2\.18/s);
    await button('刷新状态').click();
    await page.getByText('4 台', { exact:true }).waitFor();
    await button('登录其他账号').click();
    await page.locator('dialog .account-switch-list').waitFor();
    await page.getByRole('button', { name:'使用此账号' }).last().click();
    await page.getByRole('button', { name:'注销本机并登录' }).waitFor();
    await button('返回').click();
    await page.keyboard.press('Escape');
    await page.locator('dialog').waitFor({ state:'detached' });
    await button('查看响应').click();
    await page.locator('dialog').waitFor();
    await page.keyboard.press('Escape');
    await instance.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(720,520));
    await wait(450);
    await checkLayout(page, '已登录');
    await button('应用设置').click();
    await button('暂停守护').click();
    await button('恢复守护').waitFor();
    assert.equal(await page.getByRole('switch', { name:'断线自动重连' }).isChecked(), true);
    await button('网络管理').click();
    await button('恢复守护').click();
    await button('暂停守护').waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await instance.close();
  }
}

async function checkAutostart() {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'we1link-desktop-'));
  seedAccount(data);
  let instance;
  try {
    instance = await electron.launch({
      args: [appPath, '--autostart'],
      env: { ...process.env, WE1LINK_DATA_DIR: data, WE1LINK_TEST_OFFLINE: '1', CAMPUS_LINK_ONLINE_URL: '', VITE_DEV_SERVER_URL: '' },
    });
    const page = await instance.firstWindow({ timeout: 8000 });
    await page.locator('.connection-banner').waitFor({ state: 'attached', timeout: 6000 });
    assert.equal(await instance.evaluate(({ app }) => app.getPath('userData')), data);
    assert.equal(await instance.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()), false);
    const snapshot = await page.evaluate(() => window.campus.getSnapshot());
    assert.equal(snapshot.connection.canDisconnect, false);
    assert.equal(snapshot.settings.autoConnect, false);
    console.log('Isolated --autostart started hidden without login');
  } finally {
    await instance?.close();
    if (path.dirname(data) === os.tmpdir() && path.basename(data).startsWith('we1link-desktop-')) fs.rmSync(data, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function smoke() {
  fs.mkdirSync(target, { recursive: true });
  for (const scale of process.env.REVIEW_SCALE ? [Number(process.env.REVIEW_SCALE)] : [1, 1.25, 1.5, 2]) await check(scale);
  await checkOnline();
  await checkAutostart();
  console.log('Desktop checks passed');
}
smoke().catch(err => { console.error(err); process.exitCode = 1; });

async function measure(instance, page) {
  const fps = await page.evaluate(() => new Promise(resolve => {
    const tabs = [...document.querySelectorAll('nav button')];
    let first, frames = 0, index = -1;
    function tick(time) {
      first ??= time;
      const delta = time - first;
      if (delta >= 2400) { resolve(Math.round(frames * 10000 / delta) / 10); return; }
      if (index !== Math.floor(delta / 400)) tabs[++index % tabs.length].click();
      frames++;
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }));
  const sample = () => instance.evaluate(({ app, BrowserWindow }) => {
    const processes = app.getAppMetrics();
    return {
      windows: BrowserWindow.getAllWindows().length,
      cpu: processes.reduce((sum, p) => sum + p.cpu.percentCPUUsage, 0),
      privateMiB: Math.round(processes.reduce((sum, p) => sum + p.memory.privateBytes, 0) / 1024),
      workingSetMiB: Math.round(processes.reduce((sum, p) => sum + p.memory.workingSetSize, 0) / 1024),
      wakeups: processes.map(p => p.cpu.idleWakeupsPerSecond),
    };
  });
  const before = await sample();
  await page.evaluate(() => window.campus.saveSettings({ efficiencyMode: true, minimizeToTray: true }));
  await wait(400);
  await instance.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await wait(1600);
  const released = await sample();
  assert.equal(released.windows, 0);
  const samples = [];
  for (let i = 0; i < 6; i++) { await wait(2000); samples.push(await sample()); }
  const start = Date.now();
  const next = instance.waitForEvent('window', { timeout: 9000 });
  await instance.evaluate(({ app }) => { app.emit('activate'); });
  const restored = await next;
  await restored.locator('[data-theme='+(process.env.REVIEW_STYLE === 'liquid' ? 'light' : 'dark')+'] .connection-banner').waitFor({ timeout: 8000 });
  const metrics = { fps, before, samples, reopenMs: Date.now() - start };
  console.log('Performance', JSON.stringify(metrics));
  const name = process.env.REVIEW_STYLE ? 'metrics-' + process.env.REVIEW_STYLE + '.json' : 'metrics.json';
  fs.writeFileSync(path.join(target, '..', name), JSON.stringify(metrics, null, 2) + '\n');
}
