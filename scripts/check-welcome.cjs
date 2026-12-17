'use strict';

// Exercise the actual main process with a blank, isolated profile and a loopback-only service.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const { _electron: electron } = require('playwright');
const appPath = path.resolve(__dirname, '../artifacts/preview');
const output = path.resolve(__dirname, '../artifacts/v1.2.0/welcome');
const sizes = [[1,1260,850],[1.25,940,650],[1.5,820,580],[2,720,520]];

async function check([scale,width,height]) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(),'we1link-setup-check-'));
  const requests = [], errors = [];
  const server = http.createServer((req,res) => {
    requests.push(req.method+' '+req.url);
    res.writeHead(200,{'Content-Type':'application/json'});
    res.end(JSON.stringify({ enabled:true, count:7, notices:[] }));
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  const env = { ...process.env, WE1LINK_DATA_DIR:directory, WE1LINK_TEST_OFFLINE:'1', VITE_DEV_SERVER_URL:'',
    CAMPUS_LINK_ONLINE_URL:'http://127.0.0.1:'+server.address().port };
  let app, page;
  async function open(args = []) {
    app = await electron.launch({ args:[appPath,'--force-device-scale-factor='+scale,...args], env });
    page = await app.firstWindow();
    page.on('pageerror', e => errors.push(e.message));
    page.setDefaultTimeout(5000);
    await app.evaluate(({ BrowserWindow },size) => BrowserWindow.getAllWindows()[0].setSize(...size),[width,height]);
    assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), directory);
  }
  async function shot(name) {
    if (scale !== 1 && scale !== 2) return;
    await page.waitForTimeout(name === 'welcome' ? 1100 : 460);
    await page.screenshot({path:path.join(output, name+(scale===2?'-compact':'')+'.png'),scale:'css'});
  }
  const button = name => page.getByRole('button',{name,exact:true}).first();
  const layout = async () => {
    const errors = await page.evaluate(() => [...document.querySelectorAll('.welcome-dialog,.welcome-body,.welcome-setup,.welcome-form,.welcome-actions,.appearance-options,.welcome-form select,.welcome-bar')].filter(e => e.scrollWidth > e.clientWidth+2 || e.getBoundingClientRect().right > innerWidth+1).map(e => e.className));
    assert.deepEqual(errors,[]);
  };
  try {
    await open();
    await page.bringToFront();
    await page.locator('.welcome-checks').waitFor();
    await layout();
    await shot('welcome');
    assert.equal(await page.locator('main,nav').count(),0);
    assert.equal(await page.getByRole('checkbox',{checked:true}).count(),0);
    assert.ok(await button('下一步').isDisabled());
    await page.keyboard.press('Escape');
    await page.mouse.click(5,5);
    assert.ok(await page.locator('dialog[open]').isVisible());
    await assert.rejects(page.evaluate(() => window.campus.completeOnboarding({skip:true})));
    await assert.rejects(page.evaluate(() => window.campus.getOnlinePresence()));
    await page.locator('.privacy-details summary').click();
    await layout();
    await page.locator('.privacy-details summary').click();
    await page.getByRole('checkbox').first().check();
    assert.ok(await button('下一步').isDisabled());
    const consent = page.getByRole('checkbox').last();
    const scope = page.getByRole('combobox',{name:'统计范围'});
    assert.equal(await scope.inputValue(),'authenticated');
    await consent.check();
    const guard = scale === 1.25 || scale === 1.5;
    if (guard) {
      await scope.selectOption('guard');
      assert.equal(await consent.isChecked(),false);
      assert.ok(await button('下一步').isDisabled());
      await consent.check();
    }
    await button('下一步').click();
    await page.locator('#welcome-username').waitFor();
    assert.equal(await page.locator('html').getAttribute('data-appearance'),'neumorphic');
    assert.equal(await page.locator('.recommended').count(),1);
    assert.equal(await page.locator('.recommended').evaluate(e => e.closest('button').dataset.option),'neumorphic');
    await layout();
    await shot('setup');
    await button('保存并开始').click();
    await page.getByRole('alert').waitFor();
    await page.locator('#welcome-username').fill('202600115@ct');
    await page.locator('#welcome-password').fill('test-only-credential');
    await page.locator('#welcome-interval').fill('3');
    await page.getByRole('radio',{name:'仅有线'}).click();
    for (const option of ['gradient','liquid','glass','neumorphic']) {
      await page.locator('[data-option='+option+']').click();
      await page.locator('html[data-appearance='+option+']').waitFor({state:'attached'});
      await layout();
    }
    await button('上一步').click();
    await button('下一步').click();
    assert.equal(await page.locator('#welcome-password').inputValue(),'test-only-credential');
    assert.equal(await page.locator('.carrier-field select').inputValue(),'ct');
    await page.locator('.carrier-field select').click();
    await shot('carrier');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('dialog[open]').count(),1);
    assert.deepEqual(requests,[]);
    assert.ok(!fs.existsSync(path.join(directory,'online-installation-id')));
    await button('保存并开始').click();
    await page.locator('.connection-banner').waitFor();
    const saved = await page.evaluate(() => window.campus.getSnapshot());
    assert.equal(saved.app.presenceConsent,'accepted');
    assert.equal(saved.app.presenceScope,guard ? 'guard' : 'authenticated');
    assert.equal(saved.settings.appearance,'neumorphic');
    assert.equal(saved.credentialStatus.storage,'encrypted');
    assert.equal(saved.network.mode,'wired');
    assert.equal(saved.settings.reconnectIntervalSeconds,3);
    assert.ok(!fs.readFileSync(path.join(directory,'settings.json'),'utf8').includes('test-only-credential'));
    assert.ok(requests.some(r => r.startsWith('GET ')));
    assert.ok(!requests.some(r => r.startsWith('POST ')));
    if (scale === 1) {
      await page.locator('nav').getByRole('button',{name:'应用设置'}).click();
      const toggle = page.getByRole('switch',{name:'参与在线统计'});
      await toggle.waitFor();
      assert.equal(await toggle.getAttribute('aria-checked'),'true');
      await toggle.click();
      await page.locator('.settings-row:has-text("参与在线统计") [aria-checked=false]').first().waitFor();
      await app.close();
      await open(['--autostart']);
      await page.locator('.connection-banner').waitFor({state:'attached'});
      assert.ok(!await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isVisible()));
      const next = await page.evaluate(()=>window.campus.getSnapshot());
      assert.equal(next.app.needsOnboarding,false);
      assert.equal(next.app.presenceConsent,'withdrawn');
      assert.equal(next.credentialStatus.storage,'encrypted');
      assert.equal((await page.evaluate(()=>window.campus.getOnlineSettings())).participating,false);
    }
    assert.deepEqual(errors,[]);
    console.log('Welcome OK',scale);
  } finally {
    await app?.close();
    server.close();
    if (path.dirname(directory)===os.tmpdir() && path.basename(directory).startsWith('we1link-setup-check-')) fs.rmSync(directory,{recursive:true,force:true,maxRetries:3});
  }
}
(async()=>{
  fs.mkdirSync(output,{recursive:true});
  for(const size of sizes) await check(size);
})().catch(error=>{console.error(error);process.exitCode=1;});
