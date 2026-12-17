'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { _electron: electron } = require('playwright');
const output = path.resolve(__dirname, '../artifacts/v1.2.0/themes');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function run() {
  fs.mkdirSync(output,{recursive:true});
  const app = await electron.launch({ args:[path.join(__dirname,'preview-window.cjs'), '--force-device-scale-factor=1'] });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror',e=>errors.push(e.message));
  try {
    page.setDefaultTimeout(5000);
    await page.bringToFront();
    const nav = async name => {
      await page.locator('nav').getByRole('button',{name,exact:true}).click();
      await page.locator('.breadcrumb strong').filter({hasText:name}).waitFor();
    };
    const key = keyCode => app.evaluate(({ BrowserWindow }, code) => {
      const view = BrowserWindow.getAllWindows()[0].webContents;
      view.sendInputEvent({type:'keyDown',keyCode:code});
      view.sendInputEvent({type:'keyUp',keyCode:code});
    },keyCode);
    const theme = page.getByLabel('明暗配色');
    const mode = page.getByLabel('角色表现',{exact:true});
    const selector = name => page.getByRole('radio',{name,exact:true});
    const home = page.locator('.mascot-spot .dino-wrap');
    const expectPose = async scene => {
      await page.locator('.mascot-spot [data-scene='+scene+']').waitFor();
      console.log('scene',scene);
    };
    await expectPose('welcome');
    await expectPose('online');
    await page.locator('[data-character=expressive]').waitFor();
    await home.hover();
    await home.click();
    await page.locator('.mascot-spot [data-gesture]').waitFor();
    const interval = page.getByLabel('断连检测间隔（秒）',{exact:true});
    await interval.fill('12');
    await nav('应用设置');
    await selector('液态玻璃').focus();
    await page.keyboard.press('ArrowRight');
    await page.locator('html[data-appearance=glass]').waitFor();
    await theme.selectOption('dark');
    await page.locator('html[data-theme=dark]').waitFor();
    await selector('新拟态').click();
    await page.locator('html[data-appearance=neumorphic][data-theme=light]').waitFor();
    await theme.selectOption('light');
    await page.locator('html[data-theme=light]').waitFor();
    await selector('现代渐变').focus();
    await page.keyboard.press('Enter');
    await page.locator('html[data-appearance=gradient][data-theme=light]').waitFor();
    await theme.selectOption('dark');
    await page.locator('html[data-theme=dark]').waitFor();
    await theme.selectOption('system');
    await page.emulateMedia({colorScheme:'light'});
    await page.locator('html[data-theme=light]').waitFor();
    await page.emulateMedia({colorScheme:'dark'});
    await page.locator('html[data-theme=dark]').waitFor();
    await mode.selectOption('simple');
    await page.locator('[data-character=simple]').waitFor();
    await mode.selectOption('expressive');
    await page.locator('[data-character=expressive]').waitFor();
    await nav('连接概览');
    assert.equal(await interval.inputValue(),'12');
    await expectPose('online');
    await home.hover();
    await home.click();
    await page.locator('.mascot-spot [data-gesture]').waitFor();
    assert.equal(await page.locator('.session-details dt').count(),9);
    for (const scene of ['checking','offline','connecting','success','offline','recovering','restored','waiting','paused','sleep','failed','online']) {
      await key('F9');
      await expectPose(scene);
      await wait(350);
      if (scene === 'paused') assert.equal(await page.locator('.session-details dt').count(),9);
      if (scene === 'online') continue;
      await page.locator('.connection-banner').screenshot({path:path.join(output,'scene-'+scene+'.png')});
    }
    await nav('应用设置');
    await selector('新拟态').click();
    await page.locator('html[data-appearance=neumorphic][data-theme=light]').waitFor();
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.locator('html[data-reduce=true]').waitFor();
    await nav('连接概览');
    assert.equal(await home.getAttribute('data-animate'), 'false');
    assert.equal(await home.evaluate(el=>el.getAnimations({subtree:true}).length),0);
    await page.emulateMedia({reducedMotion:'no-preference'});
    await nav('应用设置');
    await mode.selectOption('static');
    await page.locator('[data-character=static]').waitFor();
    await nav('连接概览');
    assert.equal(await home.getAttribute('data-animate'), 'false');
    await nav('应用设置');
    await mode.selectOption('off');
    await page.locator('[data-character=off]').waitFor();
    await nav('连接概览');
    assert.equal(await home.count(),0);
    await page.locator('.brand-icon img').waitFor();
    await page.locator('.signal-art').waitFor();
    await page.reload();
    await page.locator('html[data-appearance=neumorphic][data-theme=light] [data-character=off]').waitFor();
    assert.deepEqual(errors,[]);
    console.log('Character, keyboard, preferences and isolation checks passed');
  } catch (error) {
    await page.screenshot({path:path.join(output,'character-failure.png')}).catch(()=>{});
    throw error;
  } finally { await app.close(); }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
