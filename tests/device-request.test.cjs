'use strict';

// All declarations and browser requests here are synthetic. No network transport.
const test = require('node:test');
const assert = require('node:assert/strict');
const { assessRequest } = require('../electron/device-request.cjs');

const endpoint = 'https://campus.invalid/mock.jsf';
const ownId = 'local001';
const peerIds = ['other002','other003'];
const query = 'action=single&view=list';
const form = 'record=local001&panel=devices';
const request = {
  method:'POST', url:endpoint + '?' + query, body:form, frameMatches:true, approved:true,
  ownId, peerIds,
  contract:{
    endpoint, method:'POST', target:{ in:'body', name:'record' },
    query:{ action:'single', view:'list' }, body:{ panel:'devices' },
  },
};

function compound(owner = 'fakeOwner') {
  return {
    ...request, body:'panel=devices&record=' + owner + '%3A' + ownId,
    contract:{ ...request.contract, target:{ ...request.contract.target, format:'compound', owner } },
  };
}

function accepted(candidate) {
  assert.deepEqual(assessRequest(candidate),{ allowed:true, reason:'exact' });
}

function rejected(candidate) {
  const result = assessRequest(candidate);
  assert.equal(result.allowed,false,JSON.stringify(candidate));
  assert.match(result.reason,/^[a-z-]+$/);
  assert.deepEqual(Object.keys(result).sort(),['allowed','reason']);
}

test('unique query and form fields can be reordered and URL-encoded once', () => {
  accepted(request);
  accepted({ ...request, url:endpoint + '?view=list&%61ction=single', body:'panel=devices&rec%6Frd=%6Cocal001' });
  accepted({
    ...request, url:endpoint + '?view=list&record=local001&action=single', body:'',
    contract:{ ...request.contract, target:{ in:'query', name:'record' }, body:{} },
  });
  accepted({ ...request, url:endpoint, contract:{ ...request.contract, query:{} } });
});

test('malformed escapes, double encoding, lossy decoding and empty fields fail closed', () => {
  for (const value of ['', '%', '%GG', '%E0%A4', '%00local001', '%256Cocal001', 'local001+', 'local001%26', 'local001=']) {
    rejected({ ...request, body:'panel=devices&record=' + value });
  }
  for (const raw of ['', 'view=list&action=', 'view=list&%2561ction=single', query + '&', 'action=single;view=list']) {
    rejected({ ...request, url:endpoint + '?' + raw });
  }
  for (const body of ['', null, 42, {}, 'record&panel=devices', 'record=local001&&panel=devices', form + '\n']) {
    rejected({ ...request, body });
  }
});

test('a target cannot move, duplicate or shadow another field across query and body', () => {
  for (const field of ['record=local001','record=other002','%72ecord=other003','RECORD=local001','panel=devices']) {
    rejected({ ...request, body:form + '&' + field });
    rejected({ ...request, url:request.url + '&' + field });
  }
  rejected({ ...request, url:request.url + '&record=local001', body:'panel=devices' });
  rejected({ ...request, body:'record=local001&%72ecord=local001' });
  const inQuery = {
    ...request, url:request.url + '&record=local001', body:'panel=devices',
    contract:{ ...request.contract, target:{ in:'query', name:'record' } },
  };
  accepted(inQuery);
  rejected({ ...inQuery, url:inQuery.url + '&%72ecord=other002' });
  rejected({ ...inQuery, body:form });
  // Even a declaration with matching field counts cannot legitimize duplicates.
  for (const key of ['record','VIEW','%76iew']) {
    rejected({
      ...request, body:form + '&' + key + '=list',
      contract:{ ...request.contract, body:{ panel:'devices', [decodeURIComponent(key)]:'list' } },
    });
  }
});

test('reserved or ambiguous field names are invalid even when explicitly declared', () => {
  for (const name of ['__proto__','constructor','prototype','__PROTo__','record[]','record;other','selectAll']) {
    rejected({
      ...request, body:'panel=devices&' + encodeURIComponent(name) + '=local001',
      contract:{ ...request.contract, target:{ in:'body', name } },
    });
  }
});

test('compound form matches one exact owner and session, with no additional target', () => {
  const sample = compound();
  accepted(sample);
  accepted({ ...sample, body:'record=fakeOwner:local001&panel=devices' });
  for (const token of [
    'fakeOwner%253Alocal001', 'fakeOwner:other002', 'changed:local001', ':local001', 'fakeOwner:',
    'fakeOwner:local001:other002', 'fakeOwner:local001&record=fakeOwner:local001',
    'fakeOwner:local001&%72ecord=fakeOwner:other002', 'fakeOwner:local001%26record%3Dother003',
  ]) rejected({ ...sample, body:'panel=devices&record=' + token });
  rejected({ ...sample, url:sample.url + '&record=fakeOwner%3Alocal001' });
  rejected({
    ...sample, url:sample.url + '&record=fakeOwner%3Alocal001', body:'panel=devices',
    contract:{ ...sample.contract, target:{ ...sample.contract.target, in:'query' } },
  });
  rejected({ ...sample, contract:{ ...sample.contract, target:{ ...sample.contract.target, format:'list' } } });
});

test('owner and session identities stay distinct even under case folding', () => {
  for (const owner of ['', ownId, ownId.toUpperCase(), peerIds[0], peerIds[0].toUpperCase()]) rejected(compound(owner));
  for (const peers of [undefined, 'other002', [''], ['LOCAL001'], ['other002','OTHER002']]) {
    rejected({ ...request, peerIds:peers });
  }
  rejected({ ...request, body:'record=other002&panel=devices' });
});

test('batch, unbind and additional session identifiers are never accepted as fixed values', () => {
  for (const value of ['bulk','Unbind','disconnectAll','all','other002','prefixOTHER003','local001']) {
    rejected({
      ...request, url:endpoint + '?action=' + value + '&view=list',
      contract:{ ...request.contract, query:{ action:value, view:'list' } },
    });
  }
  rejected({ ...request, body:form + '&extra=yes' });
  rejected({ ...request, url:request.url + '&extra=yes' });
  rejected({ ...request, ownId:'all', body:'record=all&panel=devices' });
  rejected(compound('all'));
});

test('only the exact URL matches, even if normalization would reach the declared page', () => {
  for (const address of [
    'http://campus.invalid/mock.jsf', 'https://campus.invalid.example/mock.jsf',
    'https://campus.invalid@other.invalid/mock.jsf', 'https://user@campus.invalid/mock.jsf',
    'https://campus.invalid:443/mock.jsf', 'https://campus.invalid/./mock.jsf',
    'https://campus.invalid/other/../mock.jsf', 'https://campus.invalid/%6Dock.jsf',
    'https://campus.invalid/mock.jsf/', 'https://campus.invalid/other.jsf',
  ]) rejected({ ...request, url:address + '?' + query });
  for (const suffix of ['#','#fragment','\t','\\','\r\n']) rejected({ ...request, url:request.url + suffix });
});

test('an invalid endpoint declaration cannot authorize itself', () => {
  for (const address of [
    'file:///mock.jsf', 'https://user@campus.invalid/mock.jsf', 'https://campus.invalid/%6Dock.jsf',
    'https://campus.invalid/batch.jsf', 'https://campus.invalid/all.jsf',
    'https://campus.invalid/../mock.jsf', endpoint + '?fixed=1',
  ]) {
    rejected({ ...request, url:address + '?' + query, contract:{ ...request.contract, endpoint:address } });
  }
});

test('redirected, wrong-frame and non-POST requests cannot consume approval', () => {
  for (const change of [{ redirected:true }, { frameMatches:false }, { frameMatches:1 }, { approved:'true' }, { method:'GET' }]) {
    rejected({ ...request, ...change });
  }
  rejected({ ...request, method:'GET', contract:{ ...request.contract, method:'GET' } });
  rejected(null);
  rejected({ ...request, contract:null });
});
