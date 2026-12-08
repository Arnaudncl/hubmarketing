// Garde des requêtes écrites par l'IA : une seule lecture (SELECT / WITH … SELECT), jamais d'écriture.
// Deuxième barrière à l'exécution (voir runReadOnly) : transaction toujours annulée, lecture sans verrou,
// nombre de lignes plafonné.

const FORBIDDEN = [
  'insert', 'update', 'delete', 'merge', 'drop', 'alter', 'create', 'truncate', 'exec', 'execute', 'grant', 'revoke',
  'deny', 'backup', 'restore', 'dbcc', 'shutdown', 'waitfor', 'openrowset', 'opendatasource', 'openquery', 'openxml',
  'bulk', 'into', 'use', 'kill', 'reconfigure', 'declare', 'set', 'commit', 'rollback', 'begin', 'save', 'dump', 'load',
  'checkpoint', 'readtext', 'writetext', 'updatetext', 'disable', 'enable', 'receive', 'send',
];
const FORBIDDEN_RE = new RegExp(`\\b(${FORBIDDEN.join('|')})\\b`, 'i');
const PROC_RE = /\b(sp_|xp_)\w*/i;

// Retire commentaires et littéraux pour ne contrôler que le code SQL lui-même.
function stripSql(sql) {
  return sql
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/"(?:[^"]|"")*"/g, '""')
    .replace(/\[(?:[^\]]|\]\])*\]/g, '[x]');
}

// -> { ok: true, sql } (requête nettoyée) ou { ok: false, error }
export function checkReadOnlySql(input) {
  let sql = String(input ?? '').trim();
  const fenced = sql.match(/^```(?:sql)?\s*([\s\S]*?)```$/i);
  if (fenced) sql = fenced[1].trim();
  sql = sql.replace(/;\s*$/, '').trim();
  if (!sql) return { ok: false, error: 'Requête vide.' };
  if (sql.length > 20_000) return { ok: false, error: 'Requête trop longue.' };
  if (/\/\*/.test(sql.replace(/\/\*[\s\S]*?\*\//g, ''))) return { ok: false, error: 'Commentaire non fermé.' };
  const code = stripSql(sql);
  if (code.includes(';')) return { ok: false, error: 'Une seule requête à la fois (pas de point-virgule au milieu).' };
  if (!/^\s*(select|with)\b/i.test(code)) return { ok: false, error: 'Seules les requêtes SELECT (ou WITH … SELECT) sont autorisées.' };
  const bad = code.match(FORBIDDEN_RE) || code.match(PROC_RE);
  if (bad) return { ok: false, error: `Mot interdit dans une requête de lecture : ${bad[0].toUpperCase()}.` };
  return { ok: true, sql };
}

const toCell = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : typeof v === 'string' ? v.trim() : v);

// Exécute une requête déjà contrôlée, en lecture seule, sur une connexion du pool.
// -> { columns, rows, truncated, ms }
export async function runReadOnly(pool, sql, { maxRows = 2000, lockTimeoutMs = 5000 } = {}) {
  const checked = checkReadOnlySql(sql);
  if (!checked.ok) throw new Error(checked.error);
  const started = Date.now();
  const tx = pool.transaction();
  await tx.begin();
  try {
    const req = tx.request();
    const result = await req.query(
      `SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED; SET LOCK_TIMEOUT ${Number(lockTimeoutMs) | 0}; SET ROWCOUNT ${(Number(maxRows) | 0) + 1};\n${checked.sql}`,
    );
    const sets = result.recordsets || [];
    const set = sets[sets.length - 1] || result.recordset || [];
    const columns = set.columns ? Object.keys(set.columns) : Object.keys(set[0] || {});
    const truncated = set.length > maxRows;
    const rows = set.slice(0, maxRows).map((r) => columns.map((c) => toCell(r[c])));
    return { columns, rows, truncated, ms: Date.now() - started };
  } finally {
    try { await tx.request().query('SET ROWCOUNT 0; SET TRANSACTION ISOLATION LEVEL READ COMMITTED;'); } catch {}
    try { await tx.rollback(); } catch {}
  }
}
