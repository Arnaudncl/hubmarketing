// Codes-barres scannés → code connu de Sage.
// Un carton porte souvent un GTIN-14 (indicateur 1-8 + EAN-13 de l'article avec une autre clé),
// ou un ITF-14 / EAN-13 préfixé de 0, alors que Sage ne connaît que l'EAN-13 (ou l'UPC-A) de l'article.
// Même logique côté navigateur : public/encaissement/app.js et H-FLOW public/app.js.

// Clé de contrôle GS1 (EAN-8/13, UPC-A, GTIN-14) calculée sur les chiffres sans la clé.
export function gs1CheckDigit(body) {
  let sum = 0;
  for (let i = body.length - 1, w = 3; i >= 0; i -= 1, w = w === 3 ? 1 : 3) sum += Number(body[i]) * w;
  return String((10 - (sum % 10)) % 10);
}

// Le code tel quel d'abord, puis ses équivalents GS1.
export function barcodeLookupCandidates(raw) {
  const code = String(raw || '').trim().toUpperCase();
  if (!code) return [];
  const out = [code];
  if (/^\d{14}$/.test(code)) {
    const ean13Body = code.slice(1, 13);
    out.push(ean13Body + gs1CheckDigit(ean13Body)); // GTIN-14 carton → EAN-13 unité
    if (code[0] === '0') out.push(code.slice(1));
    if (code.startsWith('00')) out.push(code.slice(2)); // ITF-14 d'un UPC-A
  } else if (/^0\d{12}$/.test(code)) {
    out.push(code.slice(1)); // EAN-13 commençant par 0 → UPC-A
  } else if (/^\d{12}$/.test(code)) {
    out.push(`0${code}`); // UPC-A → EAN-13
  }
  return [...new Set(out)];
}

const matchSql = (param) => `(
  UPPER(LTRIM(RTRIM(CAST(p.AR_Ref AS NVARCHAR(64))))) = ${param}
  OR UPPER(LTRIM(RTRIM(CAST(p.AR_CodeBarre AS NVARCHAR(64))))) = ${param}
  OR EXISTS (SELECT 1 FROM F_ARTFOURNISS af WHERE af.AR_Ref = p.AR_Ref AND UPPER(LTRIM(RTRIM(CAST(af.AF_CodeBarre AS NVARCHAR(64))))) = ${param})
  OR EXISTS (SELECT 1 FROM F_ARTENUMREF en WHERE en.AR_Ref = p.AR_Ref AND UPPER(LTRIM(RTRIM(CAST(en.AE_CodeBarre AS NVARCHAR(64))))) = ${param})
)`;

// Premier équivalent du code que Sage connaît (référence, code-barres article, fournisseur ou coloris),
// sinon le code d'origine. Une requête, et seulement pour un code numérique de 12 à 14 chiffres.
export async function canonicalScanCode(raw, run) {
  const candidates = barcodeLookupCandidates(raw);
  if (candidates.length < 2 || typeof run !== 'function') return candidates[0] || '';
  // Une requête courte par équivalent, dans l'ordre (une seule requête combinée était trop lente sur F_ARTICLE).
  for (const candidate of candidates) {
    try {
      const rows = await run(`SELECT TOP 1 1 AS hit FROM F_ARTICLE p WHERE ${matchSql('@bc')}`, { bc: candidate });
      if (rows?.length) return candidate;
    } catch (error) {
      console.warn(`[barcode] recherche de ${candidate} impossible : ${error.message}`);
    }
  }
  return candidates[0];
}
