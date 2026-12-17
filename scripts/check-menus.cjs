'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { _electron:electron } = require('playwright');
const output = path.resolve(__dirname, '../artifacts/v1.2.0/welcome');

async function run() {
  fs.mkdirSync(output,{recursive:true});
  const app = await electron.launch({args:[path.join(__dirname,'preview-window.cjs'),'--force-device-scale-factor=1']});
  const errors = [];
  let checks = 0;
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(5000);
    page.on('pageerror',error => errors.push(error.message));
    await page.bringToFront();
    await page.locator('.session-details').waitFor();
    const nav = async name => {
      await page.locator('nav').getByRole('button',{name,exact:true}).click();
      await page.locator('.breadcrumb strong').filter({hasText:name}).waitFor();
    };
    const picker = async (selector, capture) => {
      const menu = page.locator(selector).first();
      await menu.scrollIntoViewIfNeeded();
      await menu.click();
      await page.locator('select:open').waitFor();
      await page.waitForTimeout(220);
      const info = await menu.evaluate(e => {
        const panel = getComputedStyle(e,'::picker(select)');
        const box = e.getBoundingClientRect();
        const bounds = Array.from(e.options,option => option.getBoundingClientRect());
        return {
          appearance:panel.appearance, opacity:panel.opacity, width:parseFloat(panel.width), size:box.width,
          color:panel.backgroundColor, focus:getComputedStyle(e).outlineStyle,
          above:bounds.at(-1).bottom <= box.top, below:bounds[0].top >= box.bottom,
          inside:bounds.every(b => b.left >= 0 && b.right <= innerWidth+1 && b.top >= 0 && b.bottom <= innerHeight+1),
          duration:panel.transitionDuration, overflow:e.scrollWidth-e.clientWidth,
        };
      });
      const msg = selector+' '+JSON.stringify(info);
      assert.equal(info.appearance,'base-select',msg);
      assert.equal(info.opacity,'1',msg);
      assert.ok(info.inside && (info.above || info.below) && Math.abs(info.width-info.size)<1 && info.overflow<=2,msg);
      assert.equal(info.focus,'none',msg);
      if (capture) await page.screenshot({path:path.join(output,capture+'.png')});
      if (checks % 2 && !selector.startsWith('dialog')) await page.locator('.breadcrumb strong').click();
      else await page.keyboard.press('Escape');
      await page.locator('select:open').waitFor({state:'detached'});
      assert.equal(await menu.evaluate(e=>getComputedStyle(e).outlineStyle),'none');
      checks++;
      return info;
    };
    const palette = 'select[aria-label="明暗配色"]';
    const role = 'select[aria-label="角色表现"]';
    for (const style of ['neumorphic','gradient','liquid','glass']) {
      for (const tone of style === 'liquid' ? ['light'] : ['light','dark']) {
        await page.evaluate(async ({style,tone}) => {
          await window.campus.setAppearance(style);
          const { preferences } = await window.campus.getSnapshot();
          await window.campus.savePreferences({...preferences,theme:tone,neumorphicTheme:tone,gradientTheme:tone,glassTheme:tone});
        },{style,tone});
        await page.locator('html[data-appearance='+style+'][data-theme='+tone+']').waitFor();
        await nav('应用设置');
        const name = style+'-'+tone;
        if (style !== 'liquid') await picker(palette,name);
        await picker(role,style==='liquid'?name:null);
        await nav('网络管理');
        await picker('#campus-wifi-mode');
        await picker('select[aria-label="当晚策略"]');
        await nav('消息中心');
        await page.getByRole('switch',{name:'Windows 公告通知'}).waitFor();
        await nav('活动日志');
        await picker('select[aria-label="筛选日志"]');
        await nav('连接概览');
        await page.getByRole('button',{name:'给开发者留言',exact:true}).first().click();
        await picker('dialog .online-feedback-form select');
        assert.equal(await page.locator('dialog[open]').count(),1);
        await page.keyboard.press('Escape');
        await page.locator('dialog[open]').waitFor({state:'hidden'});
        for (const target of ['#username','.home-saved-account','.session-details']) {
          await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].webContents.sendInputEvent({type:'keyDown',keyCode:'F8'}));
          await page.locator(target).waitFor();
          if (target === '#username') {
            await page.locator('#username').fill('20261122');
            await picker('.carrier-field select');
          }
        }
        console.log('Menus OK',name);
      }
    }
    await nav('应用设置');
    await page.locator('[data-option=neumorphic]').click();
    await page.locator(palette).waitFor();
    await page.locator('[data-option=neumorphic]').focus();
    await page.keyboard.press('Tab');
    await page.locator(palette+':focus').waitFor();
    assert.equal(await page.locator(palette).evaluate(e=>getComputedStyle(e).outlineStyle),'solid');
    await page.keyboard.press('Space');
    await page.locator('select:open').waitFor();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.locator(palette+' option[value=system]:checked').waitFor({state:'attached'});
    await page.emulateMedia({reducedMotion:'reduce'});
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(720,520));
    await page.waitForTimeout(280);
    const compact = await picker(palette,'menu-compact');
    assert.equal(compact.duration,'0s');
    assert.deepEqual(errors,[]);
    console.log(checks,'menu checks + keyboard, dismissal and motion OK');
  } finally { await app.close(); }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
