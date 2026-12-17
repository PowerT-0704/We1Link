'use strict';
// Check real rendered colours over gradients, translucent panels and the drawing.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { _electron:electron } = require('playwright');
const output = path.resolve(__dirname,'../artifacts/v1.2.0/palettes');
const sizes = [[1,1260,850],[1.25,940,650],[1.5,820,580],[2,720,520]];
const styles = ['neumorphic','gradient','liquid','glass'];
const soft = ['default','pink','violet'];
const palettes = [...soft,'mint','apricot'];
const pages = ['连接概览','网络管理','消息中心','活动日志','应用设置','开发日志'];
const sample = process.argv.includes('--sample');

async function contrast(url) {
  const image = new Image();
  image.src = url;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const ctx = canvas.getContext('2d',{willReadFrequently:true});
  ctx.drawImage(image,0,0);
  const pixels = ctx.getImageData(0,0,canvas.width,canvas.height).data;
  const brightness = (data,i) => {
    const linear = channel => { const v = channel/255; return v <= .04045 ? v/12.92 : ((v+.055)/1.055)**2.4; };
    return .2126*linear(data[i])+.7152*linear(data[i+1])+.0722*linear(data[i+2]);
  };
  const results = {};
  for (const selector of ['.page-heading h1','.page-heading p','.presence-summary','.connection-banner h2','.banner-content p','.banner-meta span','.quick-setting p','.quick-setting strong','.session-details dt','.session-details dd','.section-title h2','.session-notice','.compact-heading h2']) {
    for (const el of document.querySelectorAll(selector)) {
      const range = document.createRange();
      for (const text of el.childNodes) {
        if (text.nodeType!==3 || !text.textContent.trim()) continue;
        range.selectNodeContents(text);
        ctx.fillStyle=getComputedStyle(el).color;
        ctx.fillRect(0,0,1,1);
        const ink=brightness(ctx.getImageData(0,0,1,1).data,0);
        for (const box of range.getClientRects()) {
          const y=Math.round(box.top+box.height/2);
          if (y<1 || y>=image.height) continue;
          for (let x=Math.ceil(box.left); x<box.right && x<image.width; x+=4) {
            const index=4*(y*image.width+x);
            if (pixels[index+3]<250) continue;
            const bg=brightness(pixels,index);
            const ratio=(Math.max(ink,bg)+.05)/(Math.min(ink,bg)+.05);
            results[selector]=Math.min(results[selector]??21,+ratio.toFixed(3));
          }
        }
      }
    }
  }
  return results;
}

async function check([scale,width,height]) {
  const app=await electron.launch({args:[path.join(__dirname,'preview-window.cjs'),'--force-device-scale-factor='+scale]});
  const errors=[];
  const checks=[];
  try {
    const page=await app.firstWindow();
    page.setDefaultTimeout(6500);
    page.on('pageerror',error=>errors.push(error.message));
    await page.locator('.session-details').waitFor();
    await app.evaluate(({BrowserWindow},dims)=>BrowserWindow.getAllWindows()[0].setSize(...dims),[width,height]);
    const nav=async index=>{
      await page.locator('nav button').nth(index).click();
      await page.locator('.breadcrumb strong').filter({hasText:pages[index]}).waitFor();
      if (index===4 || index===0) await page.locator(index===4?'.appearance-options':'.session-details').waitFor();
    };
    await nav(4);
    assert.deepEqual(await page.locator('.appearance-options button').evaluateAll(all=>all.map(b=>b.dataset.option)),styles);
    for(const style of styles) {
      const liquid=style==='liquid';
      await page.locator('[data-option='+style+']').click();
      await page.locator('html[data-appearance='+style+']').waitFor();
      const ids = style==='neumorphic' ? soft : liquid ? [] : palettes;
      assert.deepEqual(await page.locator('.palette-list label').evaluateAll(items=>items.map(el=>el.dataset.swatch)),ids);
      if(!liquid) {
        const select=page.getByLabel('明暗配色');
        await select.selectOption('system');
        for(const colorScheme of ['dark','light']) {
          await page.emulateMedia({colorScheme});
          await page.locator('html[data-theme='+colorScheme+']').waitFor();
        }
        await page.locator('.palette-list label[data-swatch=pink]').click();
        await page.locator('html[data-palette=pink]').waitFor();
        await page.getByRole('button',{name:'恢复原色'}).click();
        await page.locator('html[data-palette=default]').waitFor();
        await page.locator('input[name=palette]:checked').focus();
        await page.keyboard.press('ArrowLeft');
        await page.locator('html[data-palette='+ids.at(-1)+']').waitFor();
        assert.equal(await page.locator('input[name=palette]:checked:focus').inputValue(),ids.at(-1));
        await page.keyboard.press('ArrowRight');
        await page.locator('html[data-palette=default]').waitFor();
        await page.keyboard.press('ArrowRight');
        await page.locator('html[data-palette=pink]').waitFor();
      }
      for(const tone of liquid?['light']:['light','dark']) {
        if (!liquid) await page.getByLabel('明暗配色').selectOption(tone);
        await page.locator('html[data-theme='+tone+']').waitFor();
        for(const id of liquid?['default']:ids) {
          const name = [style,id,tone].join('-');
          if (!liquid) await page.locator('.palette-list label[data-swatch='+id+']').click();
          await page.locator('html[data-palette='+id+']').waitFor();
          if (style==='neumorphic' && id==='pink') {
            const colors=await page.evaluate(()=>{
              const color=s=>getComputedStyle(document.querySelector(s)).backgroundColor;
              return [color('main'),color('.settings-card'),color('[data-option=neumorphic] .window-mini')];
            });
            const base=tone==='light'?'rgb(255, 231, 237)':'rgb(42, 36, 49)';
            assert.deepEqual(colors,[base,tone==='light'?base:'rgb(53, 45, 60)',base],name);
            if (scale===1) {
              await page.evaluate(()=>window.scrollTo(0,0));
              await page.screenshot({path:path.join(output,'../round3/'+name+'-settings.png'),animations:'disabled'});
            }
          }
          const overflow=await page.evaluate(()=>[...document.querySelectorAll('.palette-row,.palette-list,.palette-list label,.appearance-options,.settings-row')].filter(e=>e.scrollWidth>e.clientWidth+2).map(e=>e.className));
          assert.deepEqual(overflow,[],name+' settings');
          await nav(0);
          await page.mouse.move(2,2);
          await page.waitForTimeout(230);
          const layout=await page.evaluate(()=>{
            const parts = document.querySelectorAll('main,.page-heading,.overview-grid,.card,.quick-setting,.banner-content,.session-details,.stats-strip,nav');
            return [...parts].filter(e=>e.scrollWidth>e.clientWidth+2).map(e=>e.className);
          });
          assert.deepEqual(layout,[],name+' overview');
          const result = {scale,style,id,tone};
          if(scale===1) {
            await page.screenshot({path:path.join(output,name+'.png'),animations:'disabled'});
            const png=await page.screenshot({animations:'disabled',style:'*{-webkit-text-fill-color:transparent!important}'});
            result.contrast=await page.evaluate(contrast,'data:image/png;base64,'+png.toString('base64'));
            assert.ok(Object.keys(result.contrast).length>=8,name);
          }
          result.pages=[pages[4],pages[0]];
          if (!sample) {
            for (const index of [1,2,3,5]) {
              await nav(index);
              const clipped=await page.evaluate(()=>[...document.querySelectorAll(
                'main,.titlebar,.card,.page-heading,.settings-row,.network-mode-picker,.fields,.saved-account-face,nav'
              )].filter(e=>e.scrollWidth>e.clientWidth+2).map(e=>e.className));
              assert.deepEqual(clipped,[],name+' '+pages[index]);
              result.pages.push(pages[index]);
            }
          }
          checks.push(result);
          await nav(4);
        }
      }
      console.log('Palette checks',scale,style,checks.length);
    }
    await page.reload();
    await page.locator('html[data-appearance=glass][data-theme=dark][data-palette=apricot]').waitFor();
    const stored=await page.evaluate(async()=>{const {preferences}=await window.campus.getSnapshot();return [preferences.neumorphicPalette,preferences.gradientPalette,preferences.glassPalette]});
    assert.deepEqual(stored,['violet','apricot','apricot']);
    assert.deepEqual(errors,[]);
    return checks;
  } finally { await app.close(); }
}

(async()=>{
  fs.mkdirSync(output,{recursive:true});
  fs.mkdirSync(path.join(output,'../round3'),{recursive:true});
  const all=[];
  for(const size of sample?sizes.slice(0,1):sizes) all.push(...await check(size));
  const failures=all.flatMap(row=>Object.entries(row.contrast||{}).filter(([,ratio])=>ratio<4.5).map(([key,ratio])=>[row.style,row.id,row.tone,key,ratio]));
  fs.writeFileSync(path.join(output,sample?'sample.json':'checks.json'),JSON.stringify(all,null,2)+'\n');
  console.log('Completed',all.length,'layout combinations. Low contrast',failures);
  assert.equal(failures.length,0);
})().catch(error=>{console.error(error);process.exitCode=1});
