'use strict';

// Exercise the preview's real clearCredentials IPC and replace only the school image transport.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { _electron: electron } = require('playwright');
const preview = path.resolve(__dirname, '../artifacts/preview');

function seedSecondary(directory) {
  const { YibinService } = require(path.join(preview, 'electron', 'yibin.cjs'));
  const service = new YibinService({ directory, operation: () => assert.fail('offline fixture') });
  const secondary = { profileId:service.settings.profileId, username:'88888888@ct',
    encrypted:Buffer.from('opaque-test-record').toString('base64') };
  service.commit({ savedAccounts:[secondary], presenceConsent:'withdrawn' });
  service.dispose();
}

async function check() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'we1link-recovery-'));
  const errors = [];
  let app;
  try {
    seedSecondary(directory);
    app = await electron.launch({ args:[preview, '--force-device-scale-factor=1'], env:{
      ...process.env, WE1LINK_DATA_DIR:directory, WE1LINK_TEST_OFFLINE:'1', VITE_DEV_SERVER_URL:'', CAMPUS_LINK_ONLINE_URL:'',
    } });
    const page = await app.firstWindow();
    page.setDefaultTimeout(6000);
    page.on('pageerror', error => errors.push(error.message));
    assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), directory);
    const snapshot = () => page.evaluate(() => window.campus.getSnapshot());
    const nav = name => page.locator('nav').getByRole('button', { name, exact:true }).click();
    await nav('网络管理');
    const before = await snapshot();
    assert.equal(before.app.needsOnboarding, false);
    assert.equal(before.settings.username, '');
    assert.equal(before.credentialStatus.available, false);
    assert.equal(before.savedAccounts.length, 1);
    const clear = page.getByRole('button', { name:'清除密码', exact:true });
    await clear.waitFor();
    assert.ok(await clear.isEnabled(), 'a secondary record alone can be removed');
    // Use the real confirmation branch without requiring a person at a native modal.
    await page.evaluate(() => {
      window.confirmations = [];
      window.confirm = message => window.confirmations.push(message) === 2;
    });
    await clear.click();
    assert.deepEqual((await snapshot()).savedAccounts, before.savedAccounts);
    assert.ok(await clear.isEnabled());
    await clear.click();
    await page.locator('.account-settings-actions button:disabled').filter({ hasText:'清除密码' }).waitFor();
    assert.deepEqual((await snapshot()).savedAccounts, []);
    const confirmations = await page.evaluate(() => window.confirmations);
    assert.equal(confirmations.length, 2);
    assert.ok(confirmations.every(text => text.includes('所有校园网密码')));
    assert.equal(JSON.parse(fs.readFileSync(path.join(directory, 'settings.json'), 'utf8')).savedAccounts, undefined);

    const transport = await app.evaluateHandle(({ BrowserWindow, ipcMain }) => {
      const win = BrowserWindow.getAllWindows()[0];
      const id = 'a'.repeat(64);
      let rejectFirst;
      let calls = 0;
      ipcMain.removeHandler('campus:schoolImage');
      ipcMain.handle('campus:schoolImage', (event, key, index) => {
        if (event.sender !== win.webContents || key !== id || index !== 0) throw new Error('wrong fixture request');
        if (++calls === 1) return new Promise((resolve, reject) => { rejectFirst = reject; });
        return 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
      });
      win.webContents.send('campus:school', [{ id, source:'school', fingerprint:id, images:1, read:true,
        title:'离线附图重试', text:'离线附图重试\n示例内容', updatedAt:Date.now() }]);
      return { count:() => calls, fail:() => rejectFirst(new Error('simulated offline portal')) };
    });
    await nav('消息中心');
    const notice = page.locator('.announcement-list details').filter({ hasText:'离线附图重试' });
    await notice.locator('summary').click();
    const imageButton = notice.getByRole('button', { name:/公告图片与二维码/ });
    await imageButton.click();
    await notice.locator('button:disabled').waitFor();
    assert.equal(await transport.evaluate(state => state.count()), 1);
    await transport.evaluate(state => state.fail());
    await notice.getByRole('status').filter({ hasText:'图片暂不可用' }).waitFor();
    assert.ok(await imageButton.isEnabled(), 'retry is available in the same open notice');
    await imageButton.click();
    const image = notice.locator('img');
    await image.waitFor();
    await image.evaluate(element => element.decode());
    assert.equal(await image.evaluate(element => element.naturalWidth), 1);
    assert.equal(await transport.evaluate(state => state.count()), 2);
    assert.equal(await imageButton.count(), 0);
    assert.equal(await notice.getByRole('status').count(), 0);
    await transport.dispose();
    assert.deepEqual(errors, []);
    console.log('Recovery UI OK: secondary-only account, cancel then clear, school image failure and in-place retry.');
  } finally {
    await app?.close();
    if (path.dirname(directory) === os.tmpdir() && path.basename(directory).startsWith('we1link-recovery-')) {
      fs.rmSync(directory, { recursive:true, force:true, maxRetries:3 });
    }
  }
}

check().catch(error => { console.error(error); process.exitCode = 1; });
