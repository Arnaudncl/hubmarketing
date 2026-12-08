import test from 'node:test';
import assert from 'node:assert/strict';
import { checkReadOnlySql, runReadOnly } from './sql-guard.js';
import { extractTextToolCall, periodHints, sqlFromArguments } from './agent.js';

test('retrouve la requête quel que soit l\'emballage choisi par le modèle', () => {
  assert.equal(sqlFromArguments({ requete: 'SELECT 1' }), 'SELECT 1');
  assert.equal(sqlFromArguments({ requete: { query: 'SELECT 2' } }), 'SELECT 2');
  assert.equal(sqlFromArguments({ but: 'compter', sql: 'WITH x AS (SELECT 1 AS n) SELECT n FROM x' }), 'WITH x AS (SELECT 1 AS n) SELECT n FROM x');
  assert.equal(sqlFromArguments({ requete: [{ texte: 'SELECT 3' }] }), 'SELECT 3');
  assert.equal(sqlFromArguments({}), '');
});

test('donne au modèle les bornes exactes du mois dernier, y compris en janvier', () => {
  assert.match(periodHints(new Date(2026, 11, 4)), /mois dernier \(novembre 2026\) : >= '20261101' AND < '20261201'/);
  assert.match(periodHints(new Date(2027, 0, 15)), /mois dernier \(décembre 2026\) : >= '20261201' AND < '20270101'/);
  assert.match(periodHints(new Date(2026, 11, 4)), /cette semaine \(depuis lundi\) : >= '20261130'/);
});

test('accepte les lectures SELECT et WITH, avec point-virgule final ou bloc ```sql', () => {
  assert.equal(checkReadOnlySql('SELECT TOP 5 AR_Ref FROM F_ARTICLE;').ok, true);
  assert.equal(checkReadOnlySql('WITH x AS (SELECT 1 AS n) SELECT n FROM x').ok, true);
  assert.equal(checkReadOnlySql('```sql\nSELECT 1 AS n\n```').sql, 'SELECT 1 AS n');
  // Les mots interdits dans une chaîne, un commentaire ou un nom entre crochets ne comptent pas.
  assert.equal(checkReadOnlySql("SELECT CT_Num FROM F_COMPTET WHERE CT_Intitule LIKE '%DELETE%' -- update").ok, true);
  assert.equal(checkReadOnlySql('SELECT [Commentaire 1 :] AS c FROM F_DOCENTETE').ok, true);
  assert.equal(checkReadOnlySql('SELECT AS_QteSto - AS_QteRes AS stock_a_terme FROM F_ARTSTOCK').ok, true);
});

test('refuse toute écriture, procédure, lot ou SELECT INTO', () => {
  for (const sql of [
    'UPDATE F_ARTICLE SET AR_Sommeil = 1',
    'DELETE FROM F_DOCLIGNE',
    'SELECT 1; DROP TABLE F_ARTICLE',
    'SELECT * INTO tmp FROM F_ARTICLE',
    'EXEC sp_who',
    'SELECT 1 /* ouvert',
    "SELECT * FROM OPENROWSET('SQLNCLI', 'x', 'SELECT 1')",
    'WITH x AS (SELECT 1 AS n) DELETE FROM F_ARTICLE',
    'select 1 waitfor delay \'00:00:10\'',
    'SELECT xp_cmdshell',
    '',
  ]) assert.equal(checkReadOnlySql(sql).ok, false, sql);
});

test('runReadOnly annule toujours la transaction et plafonne les lignes', async () => {
  const calls = [];
  let rolledBack = false;
  const rows = Array.from({ length: 6 }, (_, i) => ({ n: i, d: new Date('2026-12-04T00:00:00Z'), s: ' A ' }));
  rows.columns = { n: {}, d: {}, s: {} };
  const pool = {
    transaction: () => ({
      begin: async () => {},
      rollback: async () => { rolledBack = true; },
      request: () => ({ query: async (q) => { calls.push(q); return { recordsets: [rows], recordset: rows }; } }),
    }),
  };
  const out = await runReadOnly(pool, 'SELECT n FROM t', { maxRows: 5 });
  assert.equal(rolledBack, true);
  assert.match(calls[0], /READ UNCOMMITTED/);
  assert.match(calls[0], /SET ROWCOUNT 6/);
  assert.match(calls[1], /SET ROWCOUNT 0/);
  assert.equal(out.truncated, true);
  assert.equal(out.rows.length, 5);
  assert.deepEqual(out.rows[0], [0, '2026-12-04', 'A']);
  await assert.rejects(runReadOnly(pool, 'DELETE FROM t'), /SELECT/);
});

test('récupère un appel d\'outil écrit en texte par le modèle', () => {
  const call = extractTextToolCall('{\n "name": "executer_sql",\n "arguments": { "requete": "SELECT 1" }\n}');
  assert.deepEqual(call, { name: 'executer_sql', arguments: { requete: 'SELECT 1' } });
  assert.equal(extractTextToolCall('```sql\nSELECT 2\n```').arguments.requete, 'SELECT 2');
  assert.equal(extractTextToolCall('Voici la réponse : 42 articles.'), null);
});
