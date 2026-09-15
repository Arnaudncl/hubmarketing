import dotenv from 'dotenv';
import sqlModule from 'mssql/msnodesqlv8.js';
const sql = sqlModule?.default || sqlModule;

dotenv.config({ path: 'E:/HubMarketing/hubmarketing-ui/server/.env' });

const reportingConfig = {
  connectionString: process.env.SAGE_REPORTING_CONNECTION_STRING,
  options: { trustServerCertificate: true },
};
const liveConfig = {
  connectionString: process.env.SAGE_CONNECTION_STRING,
  options: { trustServerCertificate: true },
};

const phantoms = [126262,126267,126274,126282,126310,126317,126321,126323,126324,126335,126351];

const reportingPool = await new sql.ConnectionPool(reportingConfig).connect();
const livePool = await new sql.ConnectionPool(liveConfig).connect();

const res = await reportingPool.request().query(`
  SELECT RG_No, RG_Piece, RG_Libelle, RG_Valide, cbFlag, cbProt, RG_Cloture, RG_Transfere,
         cbCreation, cbModification, CO_NoCaissier, CT_NumPayeur
  FROM F_CREGLEMENT
  WHERE RG_No IN (${phantoms.join(',')})
  ORDER BY RG_No
`);

console.log('=== Detail des 11 lignes fantomes (reporting) ===');
for (const r of res.recordset) {
  console.log(`RG_No=${r.RG_No} Piece=${r.RG_Piece} Libelle=${r.RG_Libelle} Valide=${r.RG_Valide} cbFlag=${r.cbFlag} cbProt=${r.cbProt} Cloture=${r.RG_Cloture} Transfere=${r.RG_Transfere} Caissier=${r.CO_NoCaissier} Payeur=${r.CT_NumPayeur}`);
  console.log(`    creation=${r.cbCreation}  modification=${r.cbModification}`);
}

// Verifie si la piece associee existe encore en prod (F_DOCENTETE)
const pieces = [...new Set(res.recordset.map(r => String(r.RG_Piece || '').trim()).filter(Boolean))];
if (pieces.length) {
  console.log('\n=== Pieces associees, existent-elles en PROD (F_DOCENTETE) ? ===');
  const pieceList = pieces.map(p => `'${p.replace(/'/g,"''")}'`).join(',');
  const docRes = await livePool.request().query(`
    SELECT DO_Piece, DO_Type, DO_Domaine, DO_Date, DO_Ref FROM F_DOCENTETE WHERE DO_Piece IN (${pieceList})
  `);
  const found = new Set(docRes.recordset.map(r => String(r.DO_Piece).trim()));
  for (const p of pieces) {
    console.log(`Piece "${p}": ${found.has(p) ? 'PRESENTE en prod' : 'ABSENTE de prod'}`);
  }
  for (const r of docRes.recordset) {
    console.log(`  -> ${r.DO_Piece} DO_Type=${r.DO_Type} DO_Domaine=${r.DO_Domaine} Date=${r.DO_Date} Ref=${r.DO_Ref}`);
  }
}

await reportingPool.close();
await livePool.close();
process.exit(0);
