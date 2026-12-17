'use strict';
// Isolated desktop build, no network adapter and only a loopback statistics service.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { _electron:electron } = require('playwright');
const { API_PREFIX } = require('../electron/online-protocol.cjs');
const desktop = path.resolve(__dirname, '../artifacts/preview');
const output = path.resolve(__dirname, '../artifacts/v1.2.0/performance');
const nativeDrag = process.argv.includes('--native-drag');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// Record intermediate text even if the next IPC response arrives before the
// next screenshot. Install this before the rebuilt renderer starts as well.
function tracePresence() {
  const changes = window.presenceChanges = [];
  const badges = window.presenceBadges = [];
  const firstFrame = () => {
    const summary = document.querySelector('.presence-summary');
    if (!summary?.getClientRects().length || document.hidden) {
      requestAnimationFrame(firstFrame);
      return;
    }
    window.presenceFirstFrame = { appearance:document.documentElement.dataset.appearance,
      text:summary.textContent.trim(),
      badge:document.querySelector('.banner-statuses .status-badge[role=status]')?.textContent.trim() ?? 'missing' };
  };
  requestAnimationFrame(firstFrame);
  const record = () => {
    const summary = document.querySelector('.presence-summary');
    if (!summary) return;
    const text = summary.textContent.trim();
    if (changes.at(-1) !== text) changes.push(text);
    const status = document.querySelector('.banner-statuses .status-badge[role=status]')?.textContent.trim() ?? 'missing';
    if (badges.at(-1) !== status) badges.push(status);
  };
  new MutationObserver(record).observe(document, { childList:true, characterData:true, subtree:true });
  record();
}

async function resizeAndMove(instance) {
  const edges = [1150,1120,1000,999,900,850,820,770];
  const descending = [...new Set(edges.flatMap(width => [width+1,width,width-1]))];
  const widths = [...descending,721,720,721,...descending.reverse()];
  const resized = await instance.evaluate(async ({ BrowserWindow },widths) => {
    const win = BrowserWindow.getAllWindows()[0];
    const { x,y } = win.getBounds();
    let resizes = 0, moves = 0;
    const resize = () => resizes++;
    const move = () => moves++;
    win.on('resize',resize);
    win.on('move',move);
    const actual = [];
    for (const width of widths) {
      win.setBounds({ x,y, width, height:520+Math.round((width-720)/2) });
      await new Promise(resolve => setTimeout(resolve,30));
      actual.push(win.getBounds().width);
    }
    for (const i of [1,2,3,2,1,0]) {
      win.setPosition(x+i*6,y+i*3);
      await new Promise(resolve => setTimeout(resolve,35));
    }
    win.off('resize',resize);
    win.off('move',move);
    return { resizes,moves,actual };
  },widths);
  assert.ok(resized.resizes > 1 && resized.moves > 1,JSON.stringify(resized));
  assert.deepEqual(resized.actual,widths,'Window did not cross all responsive breakpoints');
  return resized;
}

async function main() {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'we1link-presence-'));
  const reads = [];
  const unexpected = [];
  const server = createServer((request,response) => {
    const reply = body => {
      response.writeHead(200, { 'Content-Type':'application/json', 'Cache-Control':'no-store' });
      response.end(JSON.stringify(body));
    };
    if (request.method === 'GET') {
      if (request.url === API_PREFIX+'/presence') {
        reads.push(Date.now());
        const count = nativeDrag ? 26 : 25 + reads.length;
        setTimeout(() => reply({ enabled:true, count }),150);
        return;
      }
      if (request.url === API_PREFIX+'/announcements') return reply({ items:[] });
      if (request.url === API_PREFIX+'/feedback/status') return reply({ acceptingFeedback:true });
    }
    unexpected.push(request.method+' '+request.url);
    response.writeHead(404);
    response.end();
  });
  let instance;
  try {
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const { YibinService } = require(path.join(desktop,'electron/yibin.cjs'));
    const fixture = new YibinService({ directory:data });
    fixture.setCredentials({ username:'20260005@cm', password:'preview-only', rememberPassword:false });
    fixture.dispose();
    instance = await electron.launch({
      args:[desktop,'--force-device-scale-factor=1'],
      env:{ ...process.env, WE1LINK_DATA_DIR:data, WE1LINK_TEST_OFFLINE:'1', VITE_DEV_SERVER_URL:'',
        CAMPUS_LINK_ONLINE_URL:'http://127.0.0.1:'+server.address().port },
    });
    assert.equal(await instance.evaluate(({ app }) => app.getPath('userData')),data);
    const errors = [];
    const steps = [];
    const page = await instance.firstWindow({ timeout:10000 });
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(6000);
    await page.bringToFront();
    const countText = n => '正在守护'+n.toLocaleString('zh-CN')+'个恐龙宝宝的校园网';
    const count = (view,n) => view.locator('.presence-summary').filter({ hasText:countText(n) });
    await count(page,26).waitFor();
    await page.evaluate(tracePresence);
    await page.context().addInitScript(tracePresence);
    const check = async (view,step) => {
      await wait(120);
      await count(view,26).waitFor({ timeout:3000 });
      const { changes,badges } = await view.evaluate(() => ({ changes:window.presenceChanges, badges:window.presenceBadges }));
      assert.deepEqual(changes,[countText(26)],step+' text: '+JSON.stringify(changes));
      assert.equal(await count(view,26).getAttribute('title'),'合计参与统计的新旧版微连，同一安装只计一次');
      assert.deepEqual(badges,['反馈服务器已连接'],step+' badges: '+JSON.stringify(badges));
      assert.equal(reads.length,1,step+' repeated presence GET');
      steps.push({ step, elapsedMs:Date.now()-reads[0], reads:reads.length, badge:badges[0] });
    };
    await check(page,'initial');
    if (nativeDrag) {
      await page.evaluate(() => window.campus.setAppearance('liquid').then(() => {}));
      await page.locator('html[data-appearance=liquid] .lg-topbar').waitFor();
      await wait(450);
      // Optional manual check: drag the lower-right corner after the test title appears.
      // A programmatic setBounds is not a Windows will-resize event.
      const drag = await instance.evaluate(async ({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0];
        win.setSize(1090,740);
        win.center();
        win.setTitle('We1Link 1.2.0 - Resize check');
        const start = win.getBounds();
        const edges = [];
        return new Promise(resolve => {
          let timer;
          function finish() {
            clearTimeout(timer);
            clearTimeout(timeout);
            resolve({ start, end:win.getBounds(), edges });
          }
          const timeout = setTimeout(finish,80000);
          win.on('will-resize', (_event,_bounds,details) => {
            edges.push(details.edge);
            clearTimeout(timer);
            timer = setTimeout(finish,3500);
          });
        });
      });
      assert.ok(drag.edges.includes('bottom-right'),JSON.stringify(drag));
      assert.notEqual(drag.start.width,drag.end.width);
      assert.notEqual(drag.start.height,drag.end.height);
      const record = await page.evaluate(() => ({ changes:window.presenceChanges, badges:window.presenceBadges }));
      assert.deepEqual(record.changes,[countText(26)]);
      assert.deepEqual(record.badges,['反馈服务器已连接']);
      for (let i=1; i<reads.length;i++) assert.ok(reads[i]-reads[i-1] >= 20000);
      assert.deepEqual(errors,[]);
      assert.deepEqual(unexpected,[]);
      fs.mkdirSync(output,{ recursive:true });
      fs.writeFileSync(path.join(output,'native-drag.json'),JSON.stringify({appearance:'liquid', drag, ...record, reads:reads.length},null,2)+'\n');
      console.log('Native resize OK',drag.start,drag.end,drag.edges.length,record);
      return;
    }
    const resized = await resizeAndMove(instance);
    await check(page,'resize and move');
    const windowAction = async action => {
      await instance.evaluate(async ({ BrowserWindow },method) => {
        const win = BrowserWindow.getAllWindows()[0];
        const done = {
          maximize:() => win.isMaximized(), unmaximize:() => !win.isMaximized(),
          focus:() => win.isFocused(),
          minimize:() => win.isMinimized(), restore:() => !win.isMinimized(),
        }[method];
        win[method]();
        for (let i=0; i<60 && !done(); i++) await new Promise(resolve => setTimeout(resolve,40));
        if (!done()) throw new Error('Window failed to '+method);
      },action);
    };
    await windowAction('maximize');
    await check(page,'maximize');
    await windowAction('unmaximize');
    await check(page,'unmaximize');
    // Windows can keep focus on a sole application window after blur().
    // A short-lived, blank sibling generates an actual native focus change.
    const auxiliaryPage = instance.waitForEvent('window',{ timeout:5000 });
    const other = await instance.evaluateHandle(async ({ BrowserWindow }) => {
      const auxiliary = new BrowserWindow({ parent:BrowserWindow.getAllWindows()[0], modal:true,
        show:false, width:84, height:52, frame:false, skipTaskbar:true,
        webPreferences:{ sandbox:true, contextIsolation:true, nodeIntegration:false } });
      await auxiliary.loadURL('about:blank');
      auxiliary.show();
      auxiliary.focus();
      return auxiliary;
    });
    try {
      await (await auxiliaryPage).bringToFront();
      // Playwright emulates focus in the document. Check the same native
      // BrowserWindow state that gates presence reads in the main process.
      const nativeFocus = await other.evaluate(async win => {
        const parent = win.getParentWindow();
        win.focus();
        for (let i=0; i<60 && (parent.isFocused() || !win.isFocused()); i++) {
          await new Promise(resolve => setTimeout(resolve,40));
        }
        return { parent:parent.isFocused(), auxiliary:win.isFocused() };
      });
      assert.deepEqual(nativeFocus,{ parent:false, auxiliary:true });
      assert.equal(await page.evaluate(() => window.campus.getOnlinePresence()),null);
      await wait(220);
    } finally {
      await other.evaluate(win => win.destroy());
      await other.dispose();
    }
    await windowAction('focus');
    await check(page,'blur and focus');
    await windowAction('minimize');
    assert.equal(await page.evaluate(() => window.campus.getOnlinePresence()),null);
    await wait(220);
    await windowAction('restore');
    await windowAction('focus');
    await check(page,'minimize and restore');
    for (const name of ['消息中心','应用设置','网络管理','连接概览']) {
      await page.locator('nav').getByRole('button',{ name, exact:true }).click();
      await page.locator('.breadcrumb strong').filter({ hasText:name }).waitFor();
    }
    await check(page,'tab round trip');
    const byStyle = {};
    const firstFrames = [];
    let restored = page;
    for (const style of ['gradient','liquid','glass','neumorphic']) {
      await restored.evaluate(appearance => window.campus.setAppearance(appearance).then(() => {}),style);
      await restored.locator('html[data-appearance='+style+']').waitFor();
      byStyle[style] = await resizeAndMove(instance);
      await check(restored,style);
      if (style === 'gradient') {
        const heading = await restored.locator('.stats-strip .presence-summary').evaluate(summary => summary.previousElementSibling?.textContent);
        assert.equal(heading,'在线守护');
      }
      if (style !== 'gradient' && style !== 'neumorphic') continue;
      await restored.evaluate(() => window.campus.saveSettings({ efficiencyMode:true, minimizeToTray:true }).then(() => {}));
      await wait(450);
      const closed = restored.waitForEvent('close',{ timeout:4000 });
      await instance.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
      await closed;
      assert.equal(await instance.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length),0);
      const opened = instance.waitForEvent('window',{ timeout:8000 });
      await instance.evaluate(({ app }) => { app.emit('activate'); });
      restored = await opened;
      restored.on('pageerror',error => errors.push(error.message));
      await restored.bringToFront();
      await check(restored,style+' efficiency-mode renderer rebuilt');
      await restored.waitForFunction(() => !!window.presenceFirstFrame,null,{ timeout:2000 });
      const first = await restored.evaluate(() => window.presenceFirstFrame);
      assert.deepEqual(first,{ appearance:style, text:countText(26), badge:'反馈服务器已连接' });
      firstFrames.push(first);
    }
    assert.ok(Date.now()-reads[0] < 20000,'Window tests exceeded the cache lifetime');
    // Keep the real clock. An overlong cache must not pass just by suppressing all refreshes.
    await count(restored,27).waitFor({ timeout:24000 });
    assert.equal(reads.length,2);
    assert.ok(reads[1]-reads[0] >= 20000,'Premature refresh');
    const changes = await restored.evaluate(() => window.presenceChanges);
    const badges = await restored.evaluate(() => window.presenceBadges);
    assert.deepEqual(changes,[countText(26),countText(27)]);
    assert.deepEqual(badges,['反馈服务器已连接']);
    assert.deepEqual(unexpected,[]);
    assert.deepEqual(errors,[]);
    const result = { resized, byStyle, firstFrames, steps, changes, badges, firstRefreshMs:reads[1]-reads[0], reads:reads.length };
    fs.mkdirSync(output,{ recursive:true });
    fs.writeFileSync(path.join(output,'presence-window.json'),JSON.stringify(result,null,2)+'\n');
    console.log('Presence window passed',result);
  } finally {
    await instance?.close();
    server.close();
    if (path.dirname(data) === os.tmpdir() && path.basename(data).startsWith('we1link-presence-')) {
      fs.rmSync(data,{ recursive:true, force:true, maxRetries:3 });
    }
  }
}

main().catch(error => { console.error(error); process.exitCode=1; });
