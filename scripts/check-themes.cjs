'use strict';

// Electron-only review fixture. All accounts, network states and counts are local examples.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { _electron: electron } = require('playwright');
const pink = process.argv.includes('--pink');
const output = path.resolve(__dirname, '../artifacts/v1.2.0/', pink ? 'round3/pink' : 'themes');
const full = process.argv.includes('--full');
const dialogs = process.argv.includes('--dialogs');
const styles = { neumorphic:'新拟态', gradient:'现代渐变', liquid:'液态玻璃', glass:'玻璃拟态' };
const pages = ['连接概览','网络管理','消息中心','活动日志','开发日志','应用设置'];
const fields = ['在线设备','所属校园','认证状态','网络类型','运营商','当前账号','认证入口','本机 IPv4','上次检查'];
const sizes = { 1:[1260,850], 1.25:[940,650], 1.5:[820,580], 2:[720,520] };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// Runs inside Chromium after transitions settle. Ignore the mascot and previews of other themes.
function paletteLeaks() {
  const gradient = document.documentElement.dataset.appearance === 'gradient';
  const liquid = document.documentElement.dataset.appearance === 'liquid';
  const leaks = new Set();
  for (const element of document.querySelectorAll('body,body *')) {
    if (!element.getClientRects().length || element.closest('.window-mini,.dino-wrap,.brand-icon,.river-art,.palette-list label span')) continue;
    for (const pseudo of [null, '::before', '::after']) {
      const css = getComputedStyle(element, pseudo);
      if (css.visibility === 'hidden' || !Number(css.opacity) || (pseudo && css.content === 'none')) continue;
      const fields = ['color','backgroundColor','backgroundImage','boxShadow','textShadow','fill','stroke'];
      for (const side of ['Top','Right','Bottom','Left']) {
        if (parseFloat(css['border'+side+'Width'])) fields.push('border'+side+'Color');
      }
      if (css.outlineStyle !== 'none') fields.push('outlineColor');
      for (const field of fields) {
        const value = css[field];
        for (const match of value.matchAll(/(rgba?\(|color\(srgb)\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/g)) {
          const [r,g,b] = match.slice(2).map(x => Number(x) * (match[1].startsWith('color') ? 255 : 1));
          if (g <= b+1 || g <= r+2) continue;
          // The liquid palette permits a single green on verified status marks.
          if (liquid && r === 22 && g === 121 && b === 104 && element.closest(
            '.session-notice.verified>svg,.log-level.success,.log-dot.success,.session-status>span,'+
            '.system-status.is-online>span,.connected .badge:first-child .status-dot,.guard-tip.active>span'
          )) continue;
          // River teal is close to cyan. The older green surfaces sit below 168 degrees.
          if (gradient && (g-b) <= (g-r)*0.2) continue;
          leaks.add([element.getAttribute('class') || element.localName, pseudo, field, value].join(' '));
        }
      }
    }
  }
  return [...leaks];
}

async function check(scale) {
  const app = await electron.launch({ args:[path.join(__dirname,'preview-window.cjs'), '--force-device-scale-factor=' + scale, ...(pink ? ['--pink'] : [])] });
  const errors = [];
  const page = await app.firstWindow();
  try {
    page.on('pageerror', e => errors.push(e.message));
    page.setDefaultTimeout(6000);
    const resize = async size => {
      await app.evaluate(({ BrowserWindow }, dims) => BrowserWindow.getAllWindows()[0].setSize(...dims), size);
      await wait(140);
    };
    const nav = async title => {
      await page.locator('nav').getByRole('button',{name:title,exact:true}).click();
      await page.locator('.breadcrumb strong').filter({hasText:title}).waitFor();
      await wait(75);
    };
    const shot = async name => {
      if (scale !== 1) return;
      await wait(350);
      if (/^(neumorphic|gradient|liquid)-/.test(name)) assert.deepEqual(await page.evaluate(paletteLeaks), [], name);
      await page.screenshot({ path:path.join(output, name+'.png') });
    };
    const modeCheck = async (style, key) => {
      const group = page.getByRole('radiogroup', { name:'校园网接入模式' });
      const choices = group.getByRole('radio');
      assert.deepEqual(await group.locator('label span').allTextContents(), ['自动识别','仅有线','仅无线']);
      assert.equal(await group.locator('svg').count(), style === 'gradient' ? 3 : 0);
      assert.equal(await group.evaluate(e => getComputedStyle(e).display), style === 'gradient' ? 'grid' : 'flex');
      if (scale === 1) await page.locator('.settings-row:has(.network-mode-picker)').screenshot({path:path.join(output,key+'-mode.png')});
      if (style !== 'gradient') return;
      const widths = await choices.evaluateAll(items => items.map(e => e.parentElement.getBoundingClientRect().width));
      assert.ok(Math.max(...widths) - Math.min(...widths) < 1);
      await choices.first().focus();
      for (const mode of ['wired','wireless','auto']) {
        await page.keyboard.press('ArrowRight');
        await group.locator('input[value='+mode+']:checked:enabled:focus').waitFor();
        assert.equal(await page.locator('#campus-wifi-mode').isDisabled(), mode === 'wired');
        await page.waitForFunction(() => {
          const root = document.querySelector('.network-mode-picker');
          const thumb = getComputedStyle(root, '::before');
          const selected = root.querySelector('input:checked').parentElement;
          const dx = new DOMMatrix(thumb.transform === 'none' ? undefined : thumb.transform).m41;
          return Math.abs(dx - selected.offsetLeft + root.firstElementChild.offsetLeft) < 1;
        });
      }
      await choices.nth(2).click();
      await group.locator('input[value=wireless]:checked:enabled').waitFor();
      await choices.first().click();
      await group.locator('input[value=auto]:checked:enabled').waitFor();
      await page.mouse.move(1,1);
      await wait(260);
    };
    const layout = async title => {
      const overlap = await page.evaluate(() => {
        const parts = 'main,.overview-grid,.overview-side,.card,nav,.settings-row,.fields,.titlebar,.page-heading,.session-details,.quick-setting,.saved-account-face,.appearance-options,.network-mode-picker,.network-mode-picker label,.palette-list,.signal-console,.stats-strip,dialog[open]';
        return Array.from(document.querySelectorAll(parts)).filter(e =>
          e.scrollWidth > e.clientWidth+2 && !e.matches('.signal-console')).map(e => [e.className, e.clientWidth, e.scrollWidth]);
      });
      assert.deepEqual(overlap, [], title);
    };
    await page.bringToFront();
    await page.locator('.session-details').waitFor();
    await resize(sizes[scale]);
    const chosen = pink ? 'neumorphic' : process.argv.find(key => key in styles);
    for (const [style,label] of Object.entries(styles)) {
      if (chosen && chosen !== style || !full && !chosen && style === 'liquid') continue;
      await nav('应用设置');
      assert.deepEqual(await page.locator('.appearance-options .option-label').allTextContents(),Object.values(styles));
      await page.getByRole('radio',{name:label,exact:true}).click();
      await page.locator('html[data-appearance='+style+']').waitFor();
      await wait(325);
      for (const tone of style === 'liquid' ? ['light'] : ['light','dark']) {
        const key = style+'-'+tone;
        const colors = page.getByLabel('明暗配色');
        if (style !== 'liquid') await colors.selectOption(tone);
        await page.locator('html[data-theme='+tone+']').waitFor();
        if (pink) {
          await page.locator('html[data-palette=pink]').waitFor();
          const action = await page.locator('.toggle.on').first().evaluate(el => getComputedStyle(el).backgroundImage);
          assert.ok(action.includes('rgb(171, 62, 104)') && action.includes('rgb(146, 52, 93)'),tone+' switch '+action);
        } else if (scale === 1 && style === 'neumorphic' && tone === 'light') {
          const tones = { pink:'#ffe7ed', violet:'#ebe9f0', default:'#e8edf3' };
          assert.deepEqual(await page.locator('.palette-list label').allTextContents(),['雾霾蓝','樱花粉','香芋紫']);
          for (const [palette,hex] of Object.entries(tones)) {
            await page.locator('.palette-list label[data-swatch='+palette+']').click();
            await page.locator('html[data-palette='+palette+']').waitFor();
            const expected = 'rgb('+hex.slice(1).match(/../g).map(pair => parseInt(pair,16)).join(', ')+')';
            const surfaces = await page.locator('main,.settings-card').evaluateAll(items => items.map(item => getComputedStyle(item).backgroundColor));
            assert.ok(surfaces.length > 1 && surfaces.every(value => value === expected),palette+' surfaces '+surfaces);
          }
          await page.evaluate(() => window.scrollTo(0,0));
        }
        await shot(key+'-settings');
        await nav('连接概览');
        await page.getByText('3 台',{exact:true}).first().waitFor();
        assert.deepEqual(await page.locator('.session-details dt').allTextContents(),fields);
        assert.equal(await page.locator('.quick-setting').count(),4);
        for (const item of ['开机自启动','启动后自动连接','断线自动重连','效率模式']) await page.getByRole('switch',{name:item,exact:true}).waitFor();
        assert.equal(await page.locator('.stats-strip').count(),style === 'gradient' ? 1 : 0);
        if (style !== 'liquid') assert.equal(await page.locator('.lg-panel,.lg-topbar').count(),0);
        for (const item of ['.signal-art','.activity-card','.overview-scheme','.interval-editor','.sidebar-note','nav']) await page.locator(item).first().waitFor();
        assert.equal(await page.locator('nav button').count(),6);
        await layout(key);
        assert.ok(await page.locator('.quick-card').evaluate(e => e.scrollHeight <= e.clientHeight+2), key+' preferences clipped');
        await shot(key);
        if (dialogs && (scale === 1 || scale === 2)) {
          for (const name of ['登录其他账号','给开发者留言','使用帮助']) {
            await page.getByRole('button',{name,exact:true}).first().click();
            const dialog = page.locator('dialog[open]').first();
            await dialog.waitFor();
            await layout(key+' '+name);
            await shot(key+'-'+name);
            await page.keyboard.press('Escape');
            await dialog.waitFor({state:'hidden'});
          }
          await page.evaluate(()=>{ window.scrollTo(0,0); document.querySelector('main').scrollTo(0,0); });
        }
        if (scale === 1) {
          await resize([1260,1410]);
          await shot(key+'-full');
          await resize([720,520]);
          await layout(key+' compact');
          await shot(key+'-compact');
          await resize(sizes[scale]);
        }
        if (full || scale === 1) {
          for (const [name,selector] of [['login','#username'],['saved','.home-saved-account'],['online','.session-details']]) {
            await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.sendInputEvent({type:'keyDown',keyCode:'F8'}));
            await page.locator(selector).waitFor();
            await layout(key+' '+name);
            if (name !== 'online') await shot(key+'-'+name);
          }
        }
        if (scale === 1) {
          const scene = () => app.evaluate(({ BrowserWindow }) => {
            const view = BrowserWindow.getAllWindows()[0].webContents;
            for (const type of ['keyDown','keyUp']) view.sendInputEvent({type,keyCode:'F9'});
          });
          for (let i = 0; i < 6; i++) await scene();
          await page.locator('.auth-checking h2').filter({hasText:'正在恢复连接'}).waitFor();
          await shot(key+'-recovery');
          assert.ok(await page.locator('.auth-checking-icon').evaluate(icon => {
            const probe = document.createElement('span');
            probe.style.color = 'var(--green-dark)';
            icon.append(probe);
            const matches = getComputedStyle(icon).color === getComputedStyle(probe).color;
            probe.remove();
            return matches;
          }), key+' spinner');
          await scene();
          await page.locator('.session-details').waitFor();
        }
        for (const title of pages.slice(1)) {
          await nav(title);
          await layout(key+' '+title);
          if (full && title !== '应用设置') await shot(key+'-'+title);
          if (title === '网络管理') await modeCheck(style,key);
        }
        console.log('OK', scale,key);
      }
    }
    assert.deepEqual(errors, []);
  } catch (error) {
    await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});
    throw error;
  } finally { await app.close(); }
}
(async()=>{
  fs.mkdirSync(output,{recursive:true});
  for (const scale of full ? [1,1.25,1.5,2] : [1]) await check(scale);
})().catch(e=>{console.error(e);process.exitCode=1;});
