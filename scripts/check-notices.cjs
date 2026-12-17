'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { _electron: electron } = require('playwright');
const target = path.resolve(__dirname, '../artifacts/v1.2.0/notices');
const sizes = [[1,1260,850],[1.25,940,650],[1.5,820,580],[2,720,520]];
const options = ['neumorphic','gradient','liquid','glass'];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function check([scale,width,height]) {
  const app = await electron.launch({ args:[path.join(__dirname,'preview-window.cjs'),'--notices','--manual','--force-device-scale-factor='+scale] });
  const errors = [];
  const attach = page => {
    page.setDefaultTimeout(6000);
    page.on('pageerror', error => errors.push(error.message));
  };
  try {
    let page = await app.firstWindow();
    attach(page);
    const focus = () => app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('file:'));
      if (!win.isVisible()) win.show();
      if (!win.isFocused()) win.focus();
      win.webContents.focus();
    });
    const button = name => page.getByRole('button',{ name,exact:true }).first();
    const modal = () => page.locator('.notice-reader[open]');
    const banner = source => app.windows().find(w => w.url().startsWith('data:') && decodeURIComponent(w.url()).includes(source));
    const checkText = async text => { await modal().filter({hasText:text}).waitFor(); };
    const nav = name => page.locator('nav').getByRole('button',{name:new RegExp(name)}).click();
    const count = n => page.waitForFunction(n => Number(document.querySelector('.nav-count')?.textContent || 0) === n,n);
    const hotkey = key => app.evaluate(({BrowserWindow}, keyCode) => {
      const win = BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().startsWith('file:'));
      for (const type of ['keyDown','keyUp']) win.webContents.sendInputEvent({type,keyCode});
    },key);
    const trigger = async (key = 'F6') => {
      await hotkey(key);
      for (let i=0; i<60 && !(banner('开发者公告') && banner('校方公告')); i++) await wait(60);
      assert.ok(banner('校方公告') && banner('开发者公告'), 'two grouped banners expected '+app.windows().map(w=>w.url().slice(0,30)).join(','));
    };
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size), [width,height]);
    await focus();
    await page.locator('.session-details').waitFor();
    await count(0);
    await trigger();
    await checkText('校方公告更新');
    await count(4);
    if (scale === 1) {
      await banner('校方公告').screenshot({path:path.join(target,'school-banner.png')});
      await banner('开发者公告').screenshot({path:path.join(target,'developer-banner.png')});
    }
    for (const style of options) {
      for (const tone of style === 'liquid' ? ['light'] : ['light','dark']) {
        await page.evaluate(async ({style,tone}) => {
          await window.campus.setAppearance(style);
          const { preferences } = await window.campus.getSnapshot();
          await window.campus.savePreferences({...preferences,theme:tone,neumorphicTheme:tone,gradientTheme:tone,glassTheme:tone});
        },{style,tone});
        await page.locator('html[data-appearance='+style+'][data-theme='+tone+']').waitFor({state:'attached'});
        await wait(270);
        // The app intentionally defers a dialog when Windows switches focus mid-sample.
        await focus();
        const fits = await modal().evaluate(root => {
          const box = root.getBoundingClientRect();
          const bar = root.querySelector('.notice-actions').getBoundingClientRect();
          return box.top >= 0 && box.bottom <= innerHeight+1 && box.left >= 0 && box.right <= innerWidth+1 &&
            bar.bottom <= box.bottom+1 && [...root.querySelectorAll('article,header,footer')].every(e=>e.scrollWidth <= e.clientWidth+1);
        });
        assert.ok(fits, style+' '+tone+' '+scale);
        if (scale === 1 || scale === 2) await page.screenshot({path:path.join(target,style+'-'+tone+(scale===2?'-compact':'')+'.png'),scale:'css'});
      }
    }
    await banner('开发者公告').locator('.read').click({noWaitAfter:true});
    await checkText('微连开发者公告');
    if (scale === 1) await page.screenshot({path:path.join(target,'developer.png')});
    await button('下一条').click();
    await checkText('2 / 2');
    await count(3);
    await button('知道了').click();
    await checkText('校方公告更新');
    await count(2);
    await page.keyboard.press('Escape');
    await modal().waitFor({state:'hidden'});
    await count(2);
    await nav('消息中心');
    await page.locator('.announcement-list summary').filter({hasText:'服务提醒'}).click();
    await count(1);
    await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().startsWith('file:')).hide());
    await focus();
    await checkText('自习室');
    await button('知道了').click();
    await count(0);
    const toggle = page.getByRole('switch',{name:'Windows 公告通知'});
    await toggle.click();
    await page.locator('[aria-label="Windows 公告通知"][aria-checked=false]').waitFor();
    await button('使用帮助').click();
    await page.locator('#help-title').waitFor();
    await hotkey('F6');
    await count(4);
    assert.equal(await page.locator('dialog[open]').count(),1);
    assert.equal(await modal().count(),0);
    await page.keyboard.press('Escape');
    await checkText('校方公告更新');
    assert.equal(app.windows().length,1);
    await button('查看消息中心').click();
    await modal().waitFor({state:'hidden'});
    await toggle.click();
    await page.locator('[aria-label="Windows 公告通知"][aria-checked=true]').waitFor();
    assert.equal(app.windows().length,1);
    if (scale === 1) {
      await trigger('F10');
      assert.equal(await modal().count(),0);
      await banner('开发者公告').locator('.read').click({noWaitAfter:true});
      await checkText('微连开发者公告');
      // An efficiency-mode close destroys the renderer. The pending queue must outlive it.
      await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().startsWith('file:')).destroy());
      const next = app.waitForEvent('window',{predicate:w=>!w.url().startsWith('data:'),timeout:6000});
      await banner('校方公告').locator('.read').click({noWaitAfter:true});
      page = await next;
      attach(page);
      await checkText('校方公告更新');
      await count(4);
    }
    assert.deepEqual(errors,[]);
    console.log('Notices OK',scale,'7 palettes, two sources, CTA, snooze, preferences');
  } finally { await app.close(); }
}
(async()=>{
  fs.mkdirSync(target,{recursive:true});
  for(const size of sizes) await check(size);
})().catch(error=>{console.error(error);process.exitCode=1;});
