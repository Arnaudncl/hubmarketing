// Commandes d'achat import en cours (FIBC…), lues en lecture seule sur HOUSE_REPORTING.

import process from 'node:process';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import sql from 'mssql';
import { extractRefs } from './compare.js';

const toDate = (value) => {
  if (!(value instanceof Date) || value.getUTCFullYear() < 1900) return null; // Sage : 1753-01-01 = pas de date
  return value.toISOString().slice(0, 10);
};
const clean = (value) => String(value ?? '').trim();

export async function loadOpenOrders() {
  dotenv.config({ path: fileURLToPath(new URL('../../.env', import.meta.url)), quiet: true });
  const connectionString = process.env.SAGE_REPORTING_CONNECTION_STRING;
  if (!connectionString) throw new Error('SAGE_REPORTING_CONNECTION_STRING manquant.');

  const config = sql.ConnectionPool.parseConnectionString(connectionString);
  config.options = { ...(config.options || {}), trustServerCertificate: true };
  config.requestTimeout = 60_000;
  const pool = await new sql.ConnectionPool(config).connect();
  try {
    const { recordset } = await pool.request().query(`
      SELECT h.DO_Piece, h.DO_Ref, h.DO_Date, h.DO_DateLivr, h.CT_Intitule_Index,
             h.DO_Coord01, h.DO_Coord02, h.DO_Coord03, h.DO_Coord04,
             h.[Commentaire 1 :] AS Commentaire1, h.[Commentaire 2 :] AS Commentaire2
      FROM dbo.F_DOCENTETE h
      WHERE h.DO_Domaine = 1 AND h.DO_Type = 12 AND h.DO_Piece LIKE 'FIBC%'
        AND h.DO_Date >= DATEADD(month, -18, GETDATE())
      ORDER BY h.DO_DateLivr, h.DO_Piece`);
    return recordset.map((row) => ({
      piece: clean(row.DO_Piece),
      supplier: clean(row.CT_Intitule_Index),
      supplierRef: clean(row.DO_Ref),
      orderDate: toDate(row.DO_Date),
      sageDate: toDate(row.DO_DateLivr),
      refs: extractRefs([row.DO_Coord01, row.DO_Coord02, row.DO_Coord03, row.DO_Coord04, row.Commentaire1, row.Commentaire2]),
    }));
  } finally {
    await pool.close();
  }
}
