import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sanitizeSageDatabaseName,
  resolveConnectionStringDatabase,
  replaceConnectionStringDatabase,
  quoteSqlIdent,
  quoteSqlMultipartIdent,
  createSagePools,
  withEnglishSession,
} from './sage-pool.js';
import { runInSageDbScope } from './sage-db-scope.js';

const pools = (overrides = {}) => createSagePools({
  getDbConfig: () => ({ connectionString: 'Server=srv;Database=HOUSE;', pool: { max: 6 } }),
  defaultConnectionString: 'Server=srv;Database=HOUSE;',
  globalDatabase: () => 'HOUSE',
  connectTimeoutMs: 10_000,
  requestTimeoutMs: 20_000,
  poolMax: 6,
  env: {},
  ...overrides,
});

test('database names: unsafe characters rejected, spaces trimmed', () => {
  assert.equal(sanitizeSageDatabaseName('  HOUSE_TEST '), 'HOUSE_TEST');
  assert.equal(sanitizeSageDatabaseName('HOUSE];DROP'), '');
  assert.equal(sanitizeSageDatabaseName(''), '');
});

test('connection string: database read from Database or Initial Catalog, replaced in place', () => {
  assert.equal(resolveConnectionStringDatabase('Server=a;Initial Catalog=HOUSE;'), 'HOUSE');
  assert.equal(replaceConnectionStringDatabase('Server=a;Database=HOUSE;Trusted_Connection=yes', 'EXP_REDSTORE'),
    'Server=a;Database=EXP_REDSTORE;Trusted_Connection=yes;');
  assert.equal(replaceConnectionStringDatabase('Server=a', 'HOUSE_TEST'), 'Server=a;Database=HOUSE_TEST;');
  assert.equal(replaceConnectionStringDatabase('Server=a;', 'bad]name'), 'Server=a;');
});

test('SQL identifiers are bracket-quoted, multipart names re-quoted part by part', () => {
  assert.equal(quoteSqlIdent('a]b'), '[a]]b]');
  assert.equal(quoteSqlMultipartIdent('dbo.[F_ART]]X]. F_DOC'), '[dbo].[F_ART]]X].[F_DOC]');
});

test('reporting flags follow the connection-string env vars', () => {
  assert.equal(pools().reportingEnabled, false);
  const p = pools({ env: { SAGE_REPORTING_CONNECTION_STRING: 'x', SAGE_REPORTING_SYNC_CONNECTION_STRING: 'y' } });
  assert.equal(p.reportingEnabled, true);
  assert.equal(p.reportingSyncEnabled, true);
});

test('scoped config targets the session database and switches reporting reads to us_english', () => {
  const { buildScopedDbConfig } = pools();
  assert.equal(buildScopedDbConfig('EXP_REDSTORE').connectionString, 'Server=srv;Database=EXP_REDSTORE;');
  assert.equal(buildScopedDbConfig('EXP_REDSTORE', { reporting: true }).connectionString,
    'Server=srv;Database=EXP_REDSTORE;Language=us_english;');
  assert.equal(buildScopedDbConfig('EXP_REDSTORE').pool.max, 6);
});

test('scoped config follows the live dbConfig (dev database selector)', () => {
  let cfg = { pool: { max: 6 } };
  const { buildScopedDbConfig } = pools({ getDbConfig: () => cfg });
  cfg = { pool: { max: 9 } };
  assert.equal(buildScopedDbConfig('HOUSE_TEST').pool.max, 9);
});

test('no SQL access without driver when the remote connector is active or reporting is unconfigured', async () => {
  const p = pools({ isConnectorEnabled: () => true });
  await assert.rejects(p.getPool(), /remote Sage connector/);
  await assert.rejects(p.runQuery('SELECT 1'), /remote Sage connector/);
  await assert.rejects(pools().getReportingPool(), /SAGE_REPORTING_CONNECTION_STRING manquant/);
  await assert.rejects(pools().getReportingSyncPool(), /SAGE_REPORTING_SYNC_CONNECTION_STRING manquant/);
});

test('reporting sync is refused while an admin session database is in scope', async () => {
  const p = pools({ env: { SAGE_REPORTING_SYNC_CONNECTION_STRING: 'y' } });
  await runInSageDbScope('EXP_REDSTORE', async () => {
    await assert.rejects(p.getReportingSyncPool(), /indisponible sur la base EXP_REDSTORE \(il ne couvre que HOUSE\)/);
  });
});

test('closing the main pool before it was opened is a no-op', async () => {
  await pools().closeSqlPool();
});

test('reporting sessions are always us_english, whatever the configured string says', () => {
  assert.equal(withEnglishSession('Server=a;Database=R'), 'Server=a;Database=R;Language=us_english;');
  assert.equal(withEnglishSession('Server=a;Language=French;Database=R;'), 'Server=a;Database=R;Language=us_english;');
  assert.equal(withEnglishSession(''), '');
});
