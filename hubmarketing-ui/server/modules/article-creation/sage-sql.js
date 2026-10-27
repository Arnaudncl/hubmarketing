// Création d'articles : lectures SQL en lecture seule dans la base choisie (HOUSE ou HOUSE_TEST).
// La connexion est injectée (request(database) → requête mssql) ; les écritures passent par le pont Objets Métiers.
import { ARTICLE_LIBRES } from './router.js';
const quoteSqlIdent = (v) => `[${String(v || '').replace(/]/g, ']]')}]`;
export function createArticleSql({ request, tables: { TABLE_PRODUCTS = 'F_ARTICLE', TABLE_ART_SUPPLIERS = 'F_ARTFOURNISS', TABLE_SUPPLIERS = 'F_COMPTET', TABLE_FAMILIES = 'F_FAMILLE' } = {} }) {
  return {
  async nextRef(database) {
    const req = await request(database);
    const rows = (await req.query(`SELECT MAX(CAST(AR_Ref AS BIGINT)) AS maxRef FROM ${TABLE_PRODUCTS} WHERE AR_Ref NOT LIKE '%[^0-9]%' AND LEN(AR_Ref) BETWEEN 1 AND 18`)).recordset;
    return Number(rows[0]?.maxRef || 0) + 1;
  },
  async lookup(database, refs) {
    const req = await request(database);
    const names = refs.map((ref, i) => { req.input(`r${i}`, ref); return `@r${i}`; });
    return (await req.query(`
      SELECT LTRIM(RTRIM(af.AF_RefFourniss)) AS supplierRef, LTRIM(RTRIM(af.CT_Num)) AS supplierCtNum, LTRIM(RTRIM(ct.CT_Intitule)) AS supplierName,
        af.AF_Principal AS principal, af.AF_PrixDev AS priceDev, LTRIM(RTRIM(dv.D_CodeISO)) AS currency,
        LTRIM(RTRIM(a.AR_Ref)) AS articleRef, LTRIM(RTRIM(a.AR_Design)) AS designation, LTRIM(RTRIM(a.FA_CodeFamille)) AS familyCode,
        LTRIM(RTRIM(COALESCE(NULLIF(a.AR_CodeBarre, ''), af.AF_CodeBarre))) AS barcode, a.AR_Sommeil AS dormant,
        a.AR_PrixVen AS salePrice, a.AR_PrixTTC AS salePriceTtc, LTRIM(RTRIM(c1.CL_Intitule)) AS catalogue1, LTRIM(RTRIM(c2.CL_Intitule)) AS catalogue2,
        ${ARTICLE_LIBRES.map((l) => `a.${quoteSqlIdent(l.sage)} AS ${quoteSqlIdent(l.key)}`).join(', ')}
      FROM ${TABLE_ART_SUPPLIERS} af
      JOIN ${TABLE_PRODUCTS} a ON a.AR_Ref = af.AR_Ref
      LEFT JOIN F_CATALOGUE c1 ON c1.CL_No = a.CL_No1 AND a.CL_No1 <> 0
      LEFT JOIN F_CATALOGUE c2 ON c2.CL_No = a.CL_No2 AND a.CL_No2 <> 0
      LEFT JOIN ${TABLE_SUPPLIERS} ct ON ct.CT_Num = af.CT_Num
      LEFT JOIN P_DEVISE dv ON dv.cbIndice = af.AF_Devise
      WHERE UPPER(LTRIM(RTRIM(af.AF_RefFourniss))) IN (${names.join(',')})
      ORDER BY af.AF_Principal DESC, a.AR_Ref`)).recordset;
  },
  // Familles des articles actifs contenant chaque mot (mot entier) ; « starts » : désignations qui commencent par ce mot.
  async familyStats(database, words) {
    const req = await request(database);
    const values = words.map((w, i) => { req.input(`w${i}`, w); return `(@w${i})`; });
    const result = await req.query(`
      SELECT w.word, LTRIM(RTRIM(a.FA_CodeFamille)) AS familyCode, COUNT(*) AS n,
        SUM(CASE WHEN a.AR_Design LIKE w.word + ' %' OR a.AR_Design = w.word THEN 1 ELSE 0 END) AS starts
      FROM (VALUES ${values.join(',')}) w(word)
      JOIN ${TABLE_PRODUCTS} a ON ' ' + a.AR_Design + ' ' LIKE '% ' + w.word + ' %'
      WHERE a.AR_Sommeil = 0 AND a.FA_CodeFamille <> ''
      GROUP BY w.word, a.FA_CodeFamille;
      SELECT LTRIM(RTRIM(FA_CodeFamille)) AS code, LTRIM(RTRIM(FA_Intitule)) AS label FROM ${TABLE_FAMILIES} WHERE FA_Type = 0;`);
    return { stats: result.recordsets[0], labels: Object.fromEntries(result.recordsets[1].map((f) => [f.code, f.label])) };
  },
  // Catalogue le plus fréquent des articles de chaque famille (MEUBUR → MEUBLE > BUREAU), avec sa part.
  async familyCatalogues(database, families) {
    const req = await request(database);
    const names = families.slice(0, 60).map((f, i) => { req.input(`f${i}`, f); return `@f${i}`; });
    if (!names.length) return [];
    return (await req.query(`
      SELECT x.familyCode, LTRIM(RTRIM(c1.CL_Intitule)) AS catalogue1, LTRIM(RTRIM(c2.CL_Intitule)) AS catalogue2, x.n, x.total
      FROM (SELECT LTRIM(RTRIM(FA_CodeFamille)) AS familyCode, CL_No1, CL_No2, COUNT(*) AS n,
              SUM(COUNT(*)) OVER (PARTITION BY FA_CodeFamille) AS total,
              ROW_NUMBER() OVER (PARTITION BY FA_CodeFamille ORDER BY COUNT(*) DESC) AS rn
            FROM ${TABLE_PRODUCTS} WHERE CL_No1 <> 0 AND FA_CodeFamille IN (${names.join(',')}) GROUP BY FA_CodeFamille, CL_No1, CL_No2) x
      JOIN F_CATALOGUE c1 ON c1.CL_No = x.CL_No1
      LEFT JOIN F_CATALOGUE c2 ON c2.CL_No = x.CL_No2 AND x.CL_No2 <> 0
      WHERE x.rn = 1`)).recordset;
  },
  // Bon de commande : dépôts, acheteurs actifs, catalogue complet et valeurs du dernier bon de commande (DO_Type 12).
  async orderOptions(database) {
    const req = await request(database);
    const result = await req.query(`
      SELECT DE_No AS no, LTRIM(RTRIM(DE_Intitule)) AS label FROM F_DEPOT ORDER BY DE_No;
      SELECT CO_No AS no, LTRIM(RTRIM(CO_Nom)) AS nom, LTRIM(RTRIM(CO_Prenom)) AS prenom FROM F_COLLABORATEUR WHERE CO_Acheteur = 1 AND CO_Sommeil = 0 ORDER BY CO_No;
      SELECT TOP 1 DE_No AS depot, CO_No AS buyer FROM F_DOCENTETE WHERE DO_Domaine = 1 AND DO_Type = 12 ORDER BY DO_Date DESC, DO_Piece DESC;
      SELECT LTRIM(RTRIM(p.CL_Intitule)) AS catalogue1, LTRIM(RTRIM(c.CL_Intitule)) AS catalogue2 FROM F_CATALOGUE p LEFT JOIN F_CATALOGUE c ON c.CL_NoParent = p.CL_No WHERE p.CL_Niveau = 0 ORDER BY p.CL_Intitule, c.CL_Intitule;`);
    const [depots, buyers, last, catalogues] = result.recordsets;
    return { depots, buyers, defaultDepot: last[0]?.depot ?? null, defaultBuyer: last[0]?.buyer ?? null, catalogues };
  },
  // Relecture SQL d'un article créé : prix de vente, indicateur TTC, catalogue et informations libres enregistrés.
  async articleCheck(database, ref) {
    const req = await request(database);
    req.input('ref', ref);
    const rows = (await req.query(`
      SELECT a.AR_PrixVen AS salePrice, a.AR_PrixTTC AS salePriceTtc, a.AR_Publie AS published, LTRIM(RTRIM(c1.CL_Intitule)) AS catalogue1, LTRIM(RTRIM(c2.CL_Intitule)) AS catalogue2,
        ${ARTICLE_LIBRES.map((l) => `a.${quoteSqlIdent(l.sage)}`).join(', ')}
      FROM ${TABLE_PRODUCTS} a
      LEFT JOIN F_CATALOGUE c1 ON c1.CL_No = a.CL_No1 AND a.CL_No1 <> 0
      LEFT JOIN F_CATALOGUE c2 ON c2.CL_No = a.CL_No2 AND a.CL_No2 <> 0
      WHERE a.AR_Ref = @ref`)).recordset;
    return rows[0] || null;
  },
  // Relecture SQL du bon créé : type, fournisseur, dépôt et lignes réellement enregistrés par Sage.
  async orderCheck(database, piece) {
    const req = await request(database);
    req.input('piece', piece);
    const rows = (await req.query(`
      SELECT e.DO_Type AS doType, LTRIM(RTRIM(e.DO_Tiers)) AS supplierCtNum, e.DE_No AS depot, e.CO_No AS buyer, LTRIM(RTRIM(e.DO_Ref)) AS reference,
        (SELECT COUNT(*) FROM F_DOCLIGNE l WHERE l.DO_Domaine = 1 AND l.DO_Type = e.DO_Type AND l.DO_Piece = e.DO_Piece) AS lines,
        (SELECT SUM(l.DL_Qte) FROM F_DOCLIGNE l WHERE l.DO_Domaine = 1 AND l.DO_Type = e.DO_Type AND l.DO_Piece = e.DO_Piece) AS quantity
      FROM F_DOCENTETE e WHERE e.DO_Domaine = 1 AND e.DO_Piece = @piece`)).recordset;
    return rows[0] || null;
  },
  // Exemples de désignations récentes par famille : l’assistant reprend le style de la base.
  async examples(database, families) {
    const req = await request(database);
    const names = families.slice(0, 10).map((f, i) => { req.input(`f${i}`, f); return `@f${i}`; });
    return (await req.query(`
      SELECT familyCode, designation FROM (
        SELECT LTRIM(RTRIM(FA_CodeFamille)) AS familyCode, LTRIM(RTRIM(AR_Design)) AS designation,
          ROW_NUMBER() OVER (PARTITION BY FA_CodeFamille ORDER BY cbModification DESC) AS rn
        FROM ${TABLE_PRODUCTS} WHERE AR_Sommeil = 0 AND AR_Design <> ''${names.length ? ` AND FA_CodeFamille IN (${names.join(',')})` : ''}
      ) x WHERE rn <= ${names.length ? 12 : 3} ORDER BY familyCode`)).recordset.slice(0, 120);
  },
};
}
