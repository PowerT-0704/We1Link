'use strict';

// Run a built renderer in an isolated Electron window with synthetic sessions.
// This fixture deliberately loads neither the client preload nor the main service.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const checkMedia = process.argv.includes('--v134');
const output = path.resolve(__dirname,checkMedia ? '../artifacts/v1.3.4/ui' : '../artifacts/v1.2.9-r1/ui');

if (process.versions.electron) {
  const { app, BrowserWindow, session } = require('electron');
  assert.ok(!app.isPackaged && process.defaultApp);
  app.whenReady().then(() => {
    const partition = session.fromPartition('offline-device-test');
    partition.webRequest.onBeforeRequest((details, done) => done({ cancel:!details.url.startsWith('file:') && !details.url.startsWith('data:') }));
    const win = new BrowserWindow({ show:false, width:1080, height:720, frame:false,
      webPreferences:{ sandbox:true, contextIsolation:true, nodeIntegration:false, session:partition, backgroundThrottling:false } });
    win.webContents.setWindowOpenHandler(() => ({ action:'deny' }));
    win.loadURL('data:text/html,offline');
  });
} else run().catch(error => { console.error(error); process.exitCode = 1; });

function fixture() {
  const username = '202600125@ct';
  const profileId = 'offline';
  const current = {
    preferences:{ theme:'light', gradientTheme:'light', glassTheme:'light', neumorphicTheme:'light', characterMode:'static',
      gradientPalette:'default', neumorphicPalette:'default', reducedMotion:true, quiet:{ enabled:false, weekday:'23:00', weekend:'23:00', wake:'06:00', exceptions:{} } },
    settings:{ profileId, username, rememberPassword:true, autoLaunch:true, autoConnect:true, autoReconnect:true,
      reconnectIntervalSeconds:3, appearance:'neumorphic', accountVisibility:'masked', parameters:{} },
    portalSessionId:12, sessionUsername:username, hasPassword:true, credentialStatus:{ storage:'encrypted',available:true,message:'',needsRetry:false },
    profiles:[{ id:profileId, name:'成都理工大学（宜宾校区）', version:'1.0.0', builtin:true, protocol:'ruijie' }],
    app:{ version:'1.3.4', platform:'win32', packaged:false, firstRun:false, needsOnboarding:false, secureStorage:false, presenceConsent:'withdrawn' },
    connection:{ status:'connected', monitoring:true, message:'当前设备已通过校园网认证', ip:'192.0.2.10' }, recovery:'idle', logs:[],
    network:{ trusted:true, state:'remembered', mode:'auto', wifiPreference:'prefer-dorm', wifiBehavior:'join', smartHandoff:true,
      activeMedium:'wired', label:'宿舍有线', access:'dorm-wired', records:[], wifi:{phase:'idle', target:'', reason:''} },
  };
  const devices = Array.from({ length:4 }, (_, i) => ({ key:'item' + i, ip:'192.0.2.' + (10 + i),
    mac:'02:00:00:00:00:0' + i, startedAt:'2026-12-18 10:3' + i + ':12', local:i === 0, locked:false }));
  const noop = () => () => {};
  let snapshot, progress, complete;
  const test = window.deviceTest = { current, mode:'batch', reads:0, cancelled:0, prepared:[], submissions:0, portals:0, manual:0,
    update() { snapshot(structuredClone(current)); } };
  window.campus = {
    getSnapshot:async () => structuredClone(current), onSnapshot:cb => { snapshot = cb; return () => { snapshot = null; }; },
    getSchoolNotices:async () => [], getOnlineSettings:async () => ({ configured:false, foreground:true }),
    getNoticeReminders:async () => ({ unreadCount:0, pending:null }), getUpgradeNotice:async () => null,
    onOnlineForeground:noop, onSchoolNotices:noop, onNoticeReminders:noop, setWindowReleaseBlocked:() => {},
    getPortalOverview:async () => ({ status:'ready', account:username, name:'示例同学', deviceCount:3, localAddress:'192.0.2.10' }),
    openOnlineDevices:async id => {
      if (id !== current.portalSessionId) throw new Error('会话已变化');
      test.reads++;
      if (test.mode === 'error') throw new Error('管理授权已失效，请打开认证页。');
      let rows = devices.slice(0,3);
      if (test.mode === 'local-media') rows = [{...devices[0],localMedium:'wired'},
        {...devices[1],local:true,localMedium:'wireless'},devices[2]];
      if (test.mode === 'cancelled' || test.mode === 'single-delayed') rows = [devices[0], devices[2]];
      if (test.mode === 'pending') rows = devices;
      if (test.mode === 'locked') rows = [devices[0],{...devices[2], locked:true}, devices[3]];
      if (test.mode === 'delayed') rows = [devices[0], devices[3]];
      if (test.mode === 'reused') rows = [devices[0], {...devices[3],startedAt:'2026-12-18 12:00:00'}];
      if (test.mode === 'empty') rows = [];
      const canManage = test.mode !== 'readonly';
      return { token:'list-' + test.reads, devices:rows.map(d => ({...d,key:d.key + '-' + test.reads})), canManage, canBatch:canManage };
    },
    openDevicePortal:async () => { test.portals++; },
    openPortal:async id => { if (id === profileId) test.manual++; },
    prepareDeviceRemoval:async (token, selected) => {
      if (token !== 'list-' + test.reads || selected.some(key => !key.endsWith('-' + test.reads) || key.startsWith('item0-'))) throw new Error('名单已变化');
      if (test.mode === 'prepare-error') throw new Error('所选设备已变化，请刷新名单。');
      test.prepared = selected;
      return 'prepared';
    },
    removeDevices:async ticket => {
      if (ticket !== 'prepared') throw new Error('无确认');
      test.submissions++;
      if (test.mode === 'single-pending') {
        test.mode = 'single-delayed';
        return [{ key:test.prepared[0], status:'pending' }];
      }
      const result = [{ key:test.prepared[0], status:'removed' }];
      progress(result);
      if (test.mode === 'pending' || test.mode === 'pending-error') {
        test.mode = test.mode === 'pending-error' ? 'error' : 'locked';
        return [...result, { key:test.prepared[1],status:'pending' }, { key:test.prepared[2],status:'skipped' }];
      }
      if (test.prepared.length === 1) return result;
      return new Promise(resolve => { complete = () => {
        test.mode = 'cancelled';
        resolve([...result, { key:test.prepared[1], status:'skipped' }]);
      }; });
    },
    cancelDeviceManagement:async () => { test.cancelled++; complete?.(); complete = null; },
    onDeviceProgress:cb => { progress = cb; return () => { progress = null; }; },
    setGuardPaused:async pause => {
      current.connection.reconnectPaused = pause;
      current.connection.monitoring = !pause;
      return structuredClone(current);
    },
  };
}

async function run() {
  const { _electron:electron } = require('playwright');
  const html = path.resolve(process.argv[2] || path.join(__dirname, '../dist'), 'index.html');
  assert.ok(fs.existsSync(html), 'Pass the directory of an offline renderer build.');
  fs.mkdirSync(output,{ recursive:true });
  const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'we1link-device-ui-'));
  const app = await electron.launch({ args:[__filename,'--user-data-dir=' + tmp,'--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows','--disable-background-timer-throttling','--force-device-scale-factor=1'] });
  try {
    const page = await app.firstWindow();
    const errors = [];
    page.on('pageerror', error => { errors.push(error.message); console.error(error.message); });
    page.setDefaultTimeout(4500);
    await page.addInitScript(fixture);
    await page.goto(pathToFileURL(html).href);
    const button = name => page.getByRole('button', { name, exact:typeof name === 'string' });
    const dialog = page.locator('dialog.device-manager');
    const rows = dialog.locator('li input');
    const all = dialog.getByRole('checkbox',{ name:'全选其他设备' });
    const mode = name => page.evaluate(value => { window.deviceTest.mode = value; }, name);
    const shot = async (name, element = dialog) => page.screenshot({ path:path.join(output, name + '.png'), clip:await element.boundingBox() });
    const open = async () => { await button('查看在线设备').click(); await rows.first().waitFor(); };
    const close = async () => { await page.keyboard.press('Escape'); await dialog.waitFor({ state:'hidden' }); };
    await open();
    assert.equal(await page.evaluate(() => window.deviceTest.reads), 1);
    assert.equal(await rows.count(), 3);
    if (checkMedia) assert.deepEqual(await dialog.locator('.devices-tag').allTextContents(),['本机']);
    assert.ok(await rows.first().isDisabled() && await all.isEnabled());
    assert.equal(await dialog.locator('input:checked').count(), 0);
    await rows.nth(1).check();
    assert.ok(await rows.nth(2).isEnabled());
    await rows.nth(2).check();
    assert.ok(await all.isChecked());
    await shot('first-batch');
    await rows.nth(2).uncheck();
    assert.ok(await all.evaluate(input => input.indeterminate));
    await shot('single');
    await button(/^下线所选设备/).click();
    await button('确认下线 1 台').waitFor();
    assert.equal(await page.evaluate(() => window.deviceTest.submissions), 0);
    assert.equal(await dialog.locator('li').count(), 1);
    await button('返回名单').click();
    await rows.first().waitFor();
    assert.equal(await dialog.locator('input:checked').count(), 0);
    await rows.nth(1).check();
    await button(/^下线所选设备/).click();
    await button('确认下线 1 台').click();
    await dialog.getByText('已下线',{exact:true}).waitFor();
    await button('刷新名单').click();
    await all.check();
    assert.equal(await dialog.locator('li input:checked').count(), 2);
    await button(/^下线所选设备/).click();
    await button('确认下线 2 台').waitFor();
    assert.deepEqual(await page.evaluate(() => window.deviceTest.prepared.map(key => key.split('-')[0])), ['item1','item2']);
    await shot('confirm');
    await button('确认下线 2 台').click();
    await dialog.getByText('已处理 1 / 2 台').waitFor();
    await button('取消后续').click();
    await dialog.getByText('192.0.2.12 未执行').waitFor();
    await rows.first().waitFor();
    assert.equal(await rows.count(), 2);
    assert.equal(await dialog.locator('input:checked').count(), 0);
    await shot('results');
    await button('刷新名单').click();
    await rows.nth(1).check();
    await mode('readonly');
    await button('进入校方管理页').click();
    await dialog.getByText(/当前仅供查看/).waitFor();
    assert.equal(await page.evaluate(() => window.deviceTest.portals), 1);
    assert.equal(await dialog.locator('input:enabled, input:checked').count(), 0);
    await shot('readonly');
    await mode('empty');
    await button('刷新名单').click();
    await dialog.getByText(/暂未返回在线设备/).waitFor();
    await mode('error');
    await button('重试').click();
    await dialog.getByText(/管理授权已失效/).waitFor();
    await button('打开认证页').click();
    assert.equal(await page.evaluate(() => window.deviceTest.manual), 1);
    await shot('expired');
    await mode('prepare-error');
    await button('重试').click();
    await rows.nth(1).check();
    await button(/^下线所选设备/).click();
    await dialog.getByText(/所选设备已变化/).waitFor();
    assert.equal(await dialog.locator('li').count(), 0);
    assert.equal(await page.evaluate(() => window.deviceTest.submissions), 2);
    await close();
    console.log('PASS first-use multi-select, local protection, review, cancel, portal, readonly, stale and empty lists.');
    await mode('single-pending');
    await open();
    await rows.nth(1).check();
    await button(/^下线所选设备/).click();
    await button('确认下线 1 台').click();
    await dialog.getByText('192.0.2.11 已下线').waitFor();
    assert.equal(await rows.count(),2);
    assert.equal(await dialog.locator('input:checked').count(),0);
    assert.equal(await page.evaluate(() => window.deviceTest.submissions),3);
    await shot('single-verified');
    await close();
    console.log('PASS one pending device verified on automatic refresh, remaining device unselected.');
    for (const failedRead of [false,true]) {
      await mode('pending');
      await open();
      await all.check();
      await button(/^下线所选设备/).click();
      await button('确认下线 3 台').waitFor();
      const before = await page.evaluate(() => [window.deviceTest.reads,window.deviceTest.submissions]);
      if (failedRead) await mode('pending-error');
      await button('确认下线 3 台').click();
      await dialog.getByText('192.0.2.11 已下线').waitFor();
      await dialog.getByText('192.0.2.12 结果待核实').waitFor();
      await dialog.getByText('192.0.2.13 未执行').waitFor();
      if (failedRead) {
        await dialog.getByText(/管理授权已失效/).waitFor();
        assert.equal(await rows.count(),0);
        await shot('reload-error');
        await mode('locked');
        await button('重试').click();
      }
      await rows.first().waitFor();
      assert.equal(await page.evaluate(() => window.deviceTest.reads),before[0] + (failedRead ? 2 : 1));
      assert.equal(await dialog.locator('input:checked').count(),0);
      assert.ok(await rows.first().isDisabled() && await rows.nth(1).isDisabled() && await rows.nth(2).isEnabled());
      await shot('reselect');
      await all.check();
      assert.equal(await dialog.locator('li input:checked').count(),1);
      assert.ok(await rows.nth(2).isChecked());
      await mode('reused');
      await button('刷新名单').click();
      await dialog.getByText('2026-12-18 12:00:00').waitFor();
      await dialog.getByText('192.0.2.12 结果待核实').waitFor();
      assert.equal(await dialog.locator('input:checked').count(),0);
      await mode('delayed');
      await button('刷新名单').click();
      await dialog.getByText('192.0.2.12 已下线').waitFor();
      assert.equal(await page.evaluate(() => window.deviceTest.submissions),before[1] + 1);
      await shot('reconciled');
      await close();
    }
    console.log('PASS unresolved write, automatic reload, no replay, per-session lock, failed refresh, peer identity and delayed result.');
    await mode('batch');
    for (const key of ['sessionUsername','portalSessionId']) {
      await open();
      await rows.nth(1).check();
      const before = await page.evaluate(() => window.deviceTest.cancelled);
      await page.evaluate(field => {
        const test = window.deviceTest;
        test.current[field] = field === 'sessionUsername' ? '202600111@cu' : 23;
        test.update();
      }, key);
      await dialog.waitFor({state:'hidden'});
      await page.waitForFunction(value => window.deviceTest.cancelled > value, before);
    }
    console.log('PASS account and session changes clear the dialog and stop management.');
    if (checkMedia) await mode('local-media');
    for (const appearance of ['neumorphic','gradient','glass','liquid']) {
      for (const width of [1080,720]) {
        await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setSize(w,w === 720 ? 520 : 720), width);
        await page.evaluate(style => {
          const test = window.deviceTest;
          test.current.settings.appearance = style;
          test.update();
        },appearance);
        await open();
        await all.check();
        if (checkMedia) {
          const tags = dialog.locator('.devices-tag');
          assert.deepEqual(await tags.allTextContents(),['本机有线','本机 Wi-Fi']);
          assert.deepEqual(await rows.evaluateAll(items=>items.map(i=>[i.disabled,i.checked])),
            [[true,false],[true,false],[false,true]]);
          assert.ok(await tags.evaluateAll(items=>items.every(tag=>{
            const rect=tag.getBoundingClientRect();
            const row=tag.closest('li').getBoundingClientRect();
            const time=tag.previousElementSibling.getBoundingClientRect();
            return rect.right<=row.right && rect.left>=time.right && rect.height<36 &&
              tag.scrollWidth<=tag.clientWidth+1;
          })),appearance + '-' + width + ' local labels');
        }
        await page.waitForTimeout(130);
        const good = await dialog.evaluate(element => {
          const r = element.getBoundingClientRect();
          return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight &&
            [...element.querySelectorAll('li,.devices-content,.devices-actions,.devices-heading')].every(row => row.scrollWidth <= row.clientWidth + 1);
        });
        assert.ok(good,appearance + '-' + width);
        await shot(appearance + '-' + width);
        await close();
      }
    }
    console.log('PASS 4 themes × 2 window sizes.');
    for (const reason of ['manual','credentials','captcha','logout']) {
      await page.evaluate(value => {
        const test = window.deviceTest;
        Object.assign(test.current.connection,{ reconnectPaused:true, pauseReason:value, monitoring:false });
        test.update();
      },reason);
      if (reason === 'manual') {
        const banner = page.locator('.connection-banner');
        await banner.scrollIntoViewIfNeeded();
        await shot('resume',banner);
      }
      await button('恢复守护').click();
      await button('恢复守护').waitFor({ state:'hidden' });
      assert.equal(await page.evaluate(() => window.deviceTest.current.connection.reconnectPaused), false);
    }
    await page.evaluate(() => {
      const test = window.deviceTest;
      test.current.connection = { status:'idle', monitoring:false, message:'' };
      test.current.recovery = 'quiet';
      test.update();
    });
    await page.locator('.connection-banner').getByRole('heading',{ name:'夜间节能中' }).waitFor();
    assert.equal(await button('恢复守护').count(),0);
    await page.evaluate(() => {
      const test = window.deviceTest;
      test.current.recovery = 'idle';
      test.current.deviceLimit = { active:true,medium:'wireless',phase:'manual',attempts:0,maxAttempts:5,canAssist:true,manualUntil:Date.now()+120000 };
      test.update();
    });
    await button('已处理，继续连接').waitFor();
    assert.equal(await button('恢复守护').count(),0);
    assert.equal(await button('查看在线设备').count(),1);
    assert.deepEqual(errors,[]);
    console.log('PASS guard resume, pause reasons, quiet hours and manual handoff.');
  } finally {
    await app.close();
    if (path.dirname(tmp) === path.resolve(require('node:os').tmpdir()) && path.basename(tmp).startsWith('we1link-device-ui-')) {
      fs.rmSync(tmp,{recursive:true,force:true,maxRetries:3});
    }
  }
}
