// Accès SQL Sage partagé : driver mssql/msnodesqlv8, pools (base principale, bases de session administrateur,
// HOUSE_REPORTING, compte de synchro reporting) et helpers SQL / chaîne de connexion.
// Les pools sont créés par createSagePools() : index.js garde la configuration active (dbConfig change quand
// le sélecteur de base Sage de dev bascule), ce module garde l'état des connexions.
import { scopedSageDatabase } from './sage-db-scope.js';

// ===== Noms de base et chaîne de connexion =====
export const normalizeSageDatabaseName = (value = '') => String(value || '').trim();
export const sanitizeSageDatabaseName = (value = '') => {
  const clean = normalizeSageDatabaseName(value);
  if (!clean) return '';
  if (!/^[A-Za-z0-9_.\- ]+$/.test(clean)) return '';
  return clean;
};
export const readConnectionStringValue = (connectionString = '', key = '') => {
  const targetKey = String(key || '').trim().toLowerCase();
  if (!targetKey) return '';
  const parts = String(connectionString || '').split(';');
  for (const partRaw of parts) {
    const part = String(partRaw || '').trim();
    if (!part) continue;
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const partKey = part.slice(0, idx).trim().toLowerCase();
    if (partKey !== targetKey) continue;
    return part.slice(idx + 1).trim();
  }
  return '';
};
export const resolveConnectionStringDatabase = (connectionString = '') => (
  readConnectionStringValue(connectionString, 'Database')
  || readConnectionStringValue(connectionString, 'Initial Catalog')
  || ''
);
export const replaceConnectionStringDatabase = (connectionString = '', databaseName = '') => {
  const cleanDb = sanitizeSageDatabaseName(databaseName);
  if (!cleanDb) return String(connectionString || '');
  const raw = String(connectionString || '').trim();
  if (!raw) return `Database=${cleanDb};`;
  let replaced = false;
  const parts = raw
    .split(';')
    .map((partRaw) => {
      const part = String(partRaw || '').trim();
      if (!part) return '';
      const idx = part.indexOf('=');
      if (idx <= 0) return part;
      const key = part.slice(0, idx).trim();
      const lowerKey = key.toLowerCase();
      if (lowerKey === 'database' || lowerKey === 'initial catalog') {
        replaced = true;
        return `${key}=${cleanDb}`;
      }
      return part;
    })
    .filter(Boolean);
  if (!replaced) parts.push(`Database=${cleanDb}`);
  return `${parts.join(';')};`;
};

// Les requêtes reporting passent des dates 'AAAA-MM-JJ' en texte : en session française, SQL Server les lit
// année-jour-mois (erreur après le 12 du mois, jour et mois inversés sans erreur avant). Langue imposée ici.
export const withEnglishSession = (connectionString = '') => {
  const parts = String(connectionString || '').split(';').map((p) => p.trim())
    .filter((p) => p && !/^language\s*=/i.test(p));
  return parts.length ? `${parts.join(';')};Language=us_english;` : '';
};

// ===== Identifiants SQL =====
export const quoteSqlIdent = (v) => `[${String(v || '').replace(/]/g, ']]')}]`;
export const quoteSqlMultipartIdent = (value = '') => String(value || '')
  .split('.')
  .map((part) => String(part || '').trim())
  .filter(Boolean)
  .map((part) => {
    const unwrapped = part.startsWith('[') && part.endsWith(']')
      ? part.slice(1, -1).replace(/]]/g, ']')
      : part;
    return quoteSqlIdent(unwrapped);
  })
  .join('.');

// ===== Driver =====
// Chargé à la demande (msnodesqlv8 est natif Windows). `sql` est un binding vivant : il vaut undefined tant
// qu'aucun pool n'a été ouvert, d'où l'appel préalable à getSqlDriver()/getPool() avant d'utiliser sql.NVarChar.
export let sql;
export async function getSqlDriver() {
  if (sql) return sql;
  const mod = await import('mssql/msnodesqlv8.js');
  sql = mod?.default || mod;
  return sql;
}

const recordsetOf = async (getter, query, params = {}) => {
  const p = await getter();
  const req = p.request();
  Object.entries(params).forEach(([k, v]) => req.input(k, v));
  const result = await req.query(query);
  return result.recordset;
};

// ===== Pools =====
export function createSagePools({
  getDbConfig,
  defaultConnectionString = '',
  isConnectorEnabled = () => false,
  globalDatabase = () => '',
  connectTimeoutMs,
  requestTimeoutMs,
  poolMax,
  env = process.env,
}) {
  let pool;

  async function closeSqlPool() {
    if (!pool) return;
    try {
      if (pool?.connected) await pool.close();
    } catch {}
    pool = null;
  }

  // Pools des bases de session administrateur (une par base, gardées ouvertes comme le pool principal).
  const scopedSagePools = new Map();
  // reporting : connexion en anglais comme HOUSE_REPORTING (compte SQL), pour que ses requêtes, qui passent des
  // dates 'AAAA-MM-JJ' en texte, soient lues pareil (la connexion Windows à Sage est en français, format jma).
  const buildScopedDbConfig = (database, { reporting = false } = {}) => ({
    ...getDbConfig(),
    connectionString: reporting
      ? withEnglishSession(replaceConnectionStringDatabase(defaultConnectionString, database))
      : replaceConnectionStringDatabase(defaultConnectionString, database),
  });
  async function getScopedSagePool(database, { reporting = false } = {}) {
    const key = `${database.toLowerCase()}|${reporting ? 'reporting' : 'sage'}`;
    const existing = scopedSagePools.get(key);
    if (existing) {
      const p = await existing;
      if (p?.connected) return p;
      scopedSagePools.delete(key);
    }
    const sqlDriver = await getSqlDriver();
    const pending = new sqlDriver.ConnectionPool(buildScopedDbConfig(database, { reporting })).connect();
    scopedSagePools.set(key, pending);
    pending.catch(() => scopedSagePools.delete(key));
    return pending;
  }

  async function getPool() {
    if (isConnectorEnabled()) {
      throw new Error('Local SQL access disabled: using remote Sage connector.');
    }
    const scopedDb = scopedSageDatabase();
    if (scopedDb) return getScopedSagePool(scopedDb);
    if (pool?.connected) return pool;
    const sqlDriver = await getSqlDriver();
    // new ConnectionPool(...).connect() (et non le raccourci sqlDriver.connect(...), qui
    // partage un pool global interne au package mssql et se fait écraser par tout autre
    // pool ouvert dans le même process — voir getReportingPool()/getReportingSyncPool()).
    pool = await new sqlDriver.ConnectionPool(getDbConfig()).connect();
    return pool;
  }

  // Base de reporting isolée (HOUSE_REPORTING) : lecture seule, sans FILESTREAM,
  // alimentée par synchro depuis HOUSE. Ne jamais l'utiliser pour une écriture,
  // et ne jamais retomber sur getPool()/runQuery() si elle est indisponible
  // (voir plan d'architecture §20 - pas de fallback silencieux vers HOUSE prod).
  let reportingPool;
  const reportingConnectionString = env.SAGE_REPORTING_CONNECTION_STRING || '';
  const reportingEnabled = !!reportingConnectionString;
  const reportingDbConfig = {
    connectionString: withEnglishSession(reportingConnectionString),
    connectionTimeout: connectTimeoutMs,
    requestTimeout: requestTimeoutMs,
    pool: {
      max: poolMax,
      min: 0,
      idleTimeoutMillis: 30_000,
    },
    options: {
      trustServerCertificate: true,
    },
  };

  // HOUSE_REPORTING ne contient que HOUSE. Quand l'administrateur consulte une autre base (ex. EXP_REDSTORE),
  // les lectures « reporting » portent directement sur cette base (mêmes tables Sage, requêtes en lecture seule),
  // et la synchro vers HOUSE_REPORTING est refusée.
  const assertNoScopedSageDatabase = (what) => {
    const scopedDb = scopedSageDatabase();
    if (scopedDb) throw new Error(`${what} indisponible sur la base ${scopedDb} (il ne couvre que ${globalDatabase()}).`);
  };

  async function getReportingPool() {
    const scopedDb = scopedSageDatabase();
    if (scopedDb) return getScopedSagePool(scopedDb, { reporting: true });
    if (!reportingEnabled) {
      throw new Error('Reporting SQL non configuré (SAGE_REPORTING_CONNECTION_STRING manquant).');
    }
    if (reportingPool?.connected) return reportingPool;
    const sqlDriver = await getSqlDriver();
    reportingPool = await new sqlDriver.ConnectionPool(reportingDbConfig).connect();
    return reportingPool;
  }

  async function closeReportingPool() {
    if (!reportingPool) return;
    try {
      if (reportingPool?.connected) await reportingPool.close();
    } catch {}
    reportingPool = null;
  }

  // Écriture sur HOUSE_REPORTING via un compte dédié (reporting_sync), jamais sur HOUSE.
  let reportingSyncPool;
  const reportingSyncConnectionString = env.SAGE_REPORTING_SYNC_CONNECTION_STRING || '';
  const reportingSyncEnabled = !!reportingSyncConnectionString;
  const reportingSyncDbConfig = {
    connectionString: reportingSyncConnectionString,
    connectionTimeout: connectTimeoutMs,
    requestTimeout: requestTimeoutMs,
    pool: { max: 2, min: 0, idleTimeoutMillis: 30_000 },
    options: { trustServerCertificate: true },
  };

  async function getReportingSyncPool() {
    assertNoScopedSageDatabase('Synchro reporting');
    if (!reportingSyncEnabled) {
      throw new Error('Reporting sync SQL non configuré (SAGE_REPORTING_SYNC_CONNECTION_STRING manquant).');
    }
    if (reportingSyncPool?.connected) return reportingSyncPool;
    const sqlDriver = await getSqlDriver();
    reportingSyncPool = await new sqlDriver.ConnectionPool(reportingSyncDbConfig).connect();
    return reportingSyncPool;
  }

  return {
    reportingEnabled,
    reportingSyncEnabled,
    assertNoScopedSageDatabase,
    buildScopedDbConfig,
    getScopedSagePool,
    getPool,
    closeSqlPool,
    runQuery: (query, params) => recordsetOf(getPool, query, params),
    getReportingPool,
    closeReportingPool,
    runReportingQuery: (query, params) => recordsetOf(getReportingPool, query, params),
    getReportingSyncPool,
    runReportingSyncQuery: (query, params) => recordsetOf(getReportingSyncPool, query, params),
  };
}
