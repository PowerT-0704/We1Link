'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { setIdentity, repairShortcut } = require('../electron/windows-identity.cjs');
const { build } = require('../package.json');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'we1link-link-'));
  const project = path.join(root,'We1Link');
  const target = path.join(project,'node_modules/electron/dist/electron.exe');
  const file = path.join(root,'Electron.lnk');
  fs.mkdirSync(path.dirname(target),{recursive:true});
  fs.mkdirSync(path.join(project,'electron'));
  fs.writeFileSync(path.join(project,'electron/main.cjs'),'');
  fs.writeFileSync(path.join(project,'package.json'), JSON.stringify({name:'we1link',build,main:'electron/main.cjs'}));
  fs.writeFileSync(target,'test');
  const original = { target, args:'', appUserModelId:build.appId };
  fs.writeFileSync(file,JSON.stringify(original));
  const shell = {
    readShortcutLink: f => JSON.parse(fs.readFileSync(f,'utf8')),
    writeShortcutLink(f,op,props) {
      assert.equal(op,'update');
      fs.writeFileSync(f,JSON.stringify({ ...this.readShortcutLink(f), ...props }));
      return true;
    },
  };
  t.after(()=>fs.rmSync(root,{force:true,recursive:true}));
  return { shell, file, root, project, original, repair:()=>repairShortcut(shell,root,root) };
}

test('installed and preview application identities stay distinct and production uses a stable activator', () => {
  const create = isPackaged => {
    const app = { isPackaged, setAppUserModelId(id) { this.id=id; }, setToastActivatorCLSID(guid) { this.guid=guid; } };
    setIdentity(app);
    return app;
  };
  assert.equal(create(true).id,build.appId);
  assert.equal(create(false).id,build.appId+'.dev');
  assert.equal(create(false).guid,undefined);
  if (process.platform==='win32') {
    assert.match(create(true).guid,/^\{[\dA-F-]{36}\}$/);
    assert.equal(create(true).guid,create(true).guid);
  }
});

test('a genuine duplicate is backed up once, updated and read back without changing target', t => {
  const f=fixture(t);
  assert.equal(f.repair(),'repaired');
  assert.deepEqual(f.shell.readShortcutLink(f.file),{...f.original,appUserModelId:build.appId+'.dev'});
  assert.equal(f.repair(),'skipped');
  const backup=path.join(f.root,'shortcut-backups');
  const files=fs.readdirSync(backup);
  assert.equal(files.length,1);
  assert.deepEqual(f.shell.readShortcutLink(path.join(backup,files[0])),f.original);
});

test('unrelated apps, command arguments and wrong workspaces are left untouched', t => {
  const f=fixture(t);
  for (const props of [{ appUserModelId:'another.app' },{ args:'another-app' },{target:path.join(f.root,'electron.exe')}]) {
    const before={...f.original,...props};
    fs.writeFileSync(f.file,JSON.stringify(before));
    assert.equal(f.repair(),'skipped');
    assert.deepEqual(f.shell.readShortcutLink(f.file),before);
  }
  fs.writeFileSync(f.file,JSON.stringify(f.original));
  fs.writeFileSync(path.join(f.project,'package.json'),JSON.stringify({name:'other',build,main:'electron/main.cjs'}));
  assert.equal(f.repair(),'skipped');
  assert.equal(fs.existsSync(path.join(f.root,'shortcut-backups')),false);
});

test('shortcut write errors and failed verification restore the exact original bytes', t => {
  const f=fixture(t);
  for (const result of [false,true]) {
    f.shell.writeShortcutLink=file=>{ fs.writeFileSync(file,'{}'); return result; };
    assert.equal(f.repair(),'failed');
    assert.equal(fs.readFileSync(f.file,'utf8'),JSON.stringify(f.original));
  }
});

test('an unavailable backup destination leaves the shortcut unchanged', t => {
  const f=fixture(t);
  fs.writeFileSync(path.join(f.root,'shortcut-backups'),'occupied');
  assert.equal(f.repair(),'failed');
  assert.deepEqual(f.shell.readShortcutLink(f.file),f.original);
});
