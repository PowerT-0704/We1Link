'use strict';

// Synthetic source text only. Never evaluate the UI function or send a request.
const test = require('node:test');
const assert = require('node:assert/strict');
const { declaration, fingerprint, contractFor } = require('../electron/device-declaration.cjs');
const { admission } = require('../electron/device-request.cjs');

const source = `function sample(key) {
  var row = document.getElementById('mockRow-' + key).value;
  var owner = document.getElementById('mockOwner').value;
  mock.ajax({
    url:'../../mock/fixture.jsf?action=mock.single',
    type:'POST',
    data:'record=' + owner + ':' + row,
    complete:done
  });
}`;
const shape = {
  relative:'../../mock/fixture.jsf?action=mock.single',
  field:'record', rowPrefix:'mockRow-', ownerControl:'mockOwner',
};
const page = 'https://campus.invalid/selfservice/sample/views/portal_onlinedevice_list.jsf';
const endpoint = 'https://campus.invalid/selfservice/mock/fixture.jsf';
const pin = fingerprint(shape);
const owner = 'fakeOwner';
const request = {
  frameMatches:true, method:'POST', url:endpoint + '?action=mock.single', body:'record=fakeOwner%3Alocal001',
};

test('the UI reader extracts only static labels, independent of local names and spacing', () => {
  assert.deepEqual(declaration(source),shape);
  const renamed = source.replaceAll('key','index').replaceAll('row','entry').replaceAll("'",'"').replaceAll(' + ','+');
  assert.deepEqual(declaration(renamed),shape);
  assert.equal(fingerprint(declaration(renamed)),pin);
  assert.match(pin,/^[a-f0-9]{64}$/);
  for (const key of Object.keys(shape)) {
    const changed = { ...shape, [key]:shape[key] + 'x' };
    assert.notEqual(fingerprint(changed),pin);
    assert.equal(contractFor(changed,page,owner,pin),null);
  }
});

test('missing, ambiguous or unrelated UI bindings cannot declare a single row', () => {
  for (const other of [
    null, '', source + ' '.repeat(12001), source + source,
    source.replace('mock.ajax',"var extra = document.getElementById('mockExtra').value; mock.ajax"),
    source.replace("' + key","' + other"),
    source.replace("'mockRow-' + key","'mockRow-'"),
    source.replace("owner + ':' + row","row + ':' + owner"),
    source.replace("owner + ':' + row","owner + ':' + key"),
    source.replace('var row','var key').replace("':' + row","':' + key"),
    source.replace('POST','GET'), source.replace("':'","' '"),
    source.replace('mock.single','mock.single&extra=yes'),
    source.replace('mockRow-','secret'), source.replace('mockOwner','password'),
    source.replace('record=','credential='), source.replace('mock.single','mock.unbind'),
  ]) assert.equal(declaration(other),null);
});

test('custom fingerprints work only on isolated .invalid hosts and never replace the default pin', () => {
  assert.equal(contractFor(shape,page,owner),null);
  for (const host of ['mock.example','campus.invalid.example','notinvalid','192.0.2.8','localhost']) {
    assert.equal(contractFor(shape,page.replace('campus.invalid',host),owner,pin),null,host);
  }
  const contract = contractFor(declaration(source),page,owner,pin);
  assert.deepEqual(contract,{
    endpoint, method:'POST', target:{ in:'body', name:'record', format:'compound', owner },
    query:{ action:'mock.single' }, body:{},
  });
  assert.equal(contractFor(shape,page,owner),null);
});

test('an isolated test fingerprint still requires a clean document and same-origin endpoint', () => {
  const incomplete = { ...shape, rowPrefix:null };
  assert.equal(contractFor(incomplete,page,owner,fingerprint(incomplete)),null);
  for (const other of [
    'bad address', page + '?test=1', page + '#fragment', page.replace('https:','file:'),
    page.replace('/selfservice/','/public/'),
    page.replace('campus.invalid','mock@campus.invalid'), page.replace('list.jsf','other.jsf'),
  ]) assert.equal(contractFor(shape,other,owner,pin),null);
  for (const relative of [
    '//other.invalid/selfservice/mock.jsf?action=mock.single',
    '/other/mock.jsf?action=mock.single', shape.relative + '&extra=1', shape.relative + '#fragment',
    '../../mock/fixture.jsf',
  ]) {
    const other = { ...shape, relative };
    assert.equal(contractFor(other,page,owner,fingerprint(other)),null);
  }
});

function fixture(valid = () => true) {
  const contract = contractFor(declaration(source),page,owner,pin);
  assert.ok(contract);
  let now = 0, task = null;
  const gate = admission({
    contract, valid, ownId:'local001', peerIds:['other002','other003'],
    now:() => now, timeout:500,
    setTimer(fn, delay) {
      task = { fn, at:now + delay };
      return task;
    },
    clearTimer(handle) {
      assert.equal(task,handle);
      task = null;
    },
  });
  return {
    gate, contract,
    pending:() => task !== null,
    advance(ms, runTimer = true) {
      now += ms;
      if (runTimer && task && now >= task.at) task.fn();
    },
  };
}

async function assertClosed(f, dispatch, reason) {
  assert.equal(f.pending(),false);
  assert.deepEqual(f.gate.decide(request),{ allowed:false, reason:'closed' });
  assert.deepEqual(f.gate.cancel(),{ allowed:false, reason:'closed' });
  assert.deepEqual(await f.gate.result,{ dispatch, reason });
}

test('one declaration admits only one compound request and snapshots the reviewed contract', async () => {
  const f = fixture();
  f.contract.target.owner = 'changed';
  f.contract.query.action = 'changed';
  f.advance(499);
  assert.deepEqual(f.gate.decide(request),{ allowed:true, reason:'exact' });
  await assertClosed(f,'admitted','exact');
});

test('a first request with another row or changed query cannot be retried under the same approval', async () => {
  for (const [diff, reason] of [
    [{ body:'record=fakeOwner:other002' },'body'],
    [{ body:'record=changed:local001' },'body'],
    [{ url:request.url + '&record=other003' },'query'],
    [{ url:endpoint + '?action=mock.changed' },'query'],
  ]) {
    const f = fixture();
    assert.deepEqual(f.gate.decide({ ...request, ...diff }),{ allowed:false, reason });
    await assertClosed(f,'blocked',reason);
  }
});

test('expiration closes an idle gate and late delivery fails even when the timer callback is delayed', async () => {
  const idle = fixture();
  idle.advance(500);
  await assertClosed(idle,'blocked','deadline');
  for (const delay of [500,501]) {
    const delayed = fixture();
    delayed.advance(delay,false);
    assert.equal(delayed.pending(),true);
    assert.deepEqual(delayed.gate.decide(request),{ allowed:false, reason:'deadline' });
    await assertClosed(delayed,'blocked','deadline');
  }
});

test('cancellation, stale authorization and errors during validation cannot admit a request', async () => {
  const cancelled = fixture();
  cancelled.gate.cancel();
  await assertClosed(cancelled,'blocked','cancelled');
  let checks = 0;
  for (const [valid, reason] of [
    [() => false,'scope'],
    [() => ++checks === 1,'revoked'],
    [() => { throw Error('fixture validation failed'); },'invalid'],
  ]) {
    const f = fixture(valid);
    assert.deepEqual(f.gate.decide(request),{ allowed:false, reason });
    await assertClosed(f,'blocked',reason);
  }
});
