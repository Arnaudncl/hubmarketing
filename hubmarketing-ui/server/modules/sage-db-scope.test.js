import test from 'node:test';
import assert from 'node:assert/strict';
import {
  runInSageDbScope,
  scopedSageDatabase,
  parseAdminDatabases,
  resolveAllowedDatabase,
  isWriteBlockedInScope,
  sageDbCookie,
} from './sage-db-scope.js';

test('admin databases: EXP_REDSTORE by default, env list otherwise, unsafe names dropped', () => {
  assert.deepEqual(parseAdminDatabases(''), ['EXP_REDSTORE']);
  assert.deepEqual(parseAdminDatabases('EXP_REDSTORE, HOUSE_TEST;bad]name'), ['EXP_REDSTORE', 'HOUSE_TEST']);
});

test('only listed databases can be chosen, with their canonical case', () => {
  const allowed = ['EXP_REDSTORE'];
  assert.equal(resolveAllowedDatabase('exp_redstore', allowed), 'EXP_REDSTORE');
  assert.equal(resolveAllowedDatabase('HOUSE_ARCHIVE', allowed), '');
  assert.equal(resolveAllowedDatabase('', allowed), '');
});

test('scope follows async work of the request and stays out of other requests', async () => {
  assert.equal(scopedSageDatabase(), '');
  const inside = await runInSageDbScope('EXP_REDSTORE', async () => {
    await new Promise((r) => setTimeout(r, 5));
    return scopedSageDatabase();
  });
  assert.equal(inside, 'EXP_REDSTORE');
  assert.equal(scopedSageDatabase(), '');
});

test('writes are refused in consultation, reads and read-only POSTs are not', () => {
  assert.equal(isWriteBlockedInScope('GET', '/sage/products'), false);
  assert.equal(isWriteBlockedInScope('POST', '/sage/sales-by-refs'), false);
  assert.equal(isWriteBlockedInScope('POST', '/campaigns/auth/login'), false);
  assert.equal(isWriteBlockedInScope('POST', '/system/sage-db/session'), false);
  assert.equal(isWriteBlockedInScope('POST', '/campaigns/sage-all/report.xlsx'), false);
  assert.equal(isWriteBlockedInScope('PUT', '/campaigns/sage-all/report/values'), true);
  assert.equal(isWriteBlockedInScope('POST', '/sage/promotions/create-batch'), true);
  assert.equal(isWriteBlockedInScope('POST', '/sage/bulk-update-prices'), true);
  assert.equal(isWriteBlockedInScope('POST', '/prestashop/update-prices'), true);
  assert.equal(isWriteBlockedInScope('PUT', '/campaigns/abc'), true);
  assert.equal(isWriteBlockedInScope('POST', '/system/sync/trigger'), true);
  assert.equal(isWriteBlockedInScope('POST', '/system/offline/warmup'), true);
  assert.equal(isWriteBlockedInScope('POST', '/system/sage-dev/config'), true);
  assert.equal(isWriteBlockedInScope('POST', '/system/email-report/send-now'), true);
});

test('cookie is a browser-session cookie, cleared on return to the default database', () => {
  assert.match(sageDbCookie('EXP_REDSTORE'), /^hi_sage_db=EXP_REDSTORE; Path=\/; HttpOnly; SameSite=Lax$/);
  assert.match(sageDbCookie(''), /Max-Age=0/);
});
