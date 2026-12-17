// Recherche dans le catalogue des articles gardé sur l'appareil (hors ligne).
// Mêmes règles que /api/inventaire/articles (server/modules/inventory/router.js) :
//  - code exact d'abord (référence, code-barres article, fournisseur ou coloris, équivalents GS1 compris) ;
//  - puis chaque mot présent dans la référence ou la désignation (sans tenir compte des accents ni de la casse) ;
//  - 40 résultats au plus, triés par désignation ; sans recherche, les 60 derniers articles créés ayant du stock.
// Module sans dépendance au navigateur : testé par server/modules/inventory/catalog-search.test.js.

export const SEARCH_LIMIT = 40;
export const BROWSE_LIMIT = 60;

const fold = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();

// Clé de contrôle GS1 et équivalents d'un code scanné : même logique que server/modules/barcode.js.
function gs1CheckDigit(body) {
  let sum = 0;
  for (let i = body.length - 1, w = 3; i >= 0; i -= 1, w = w === 3 ? 1 : 3) sum += Number(body[i]) * w;
  return String((10 - (sum % 10)) % 10);
}
export function barcodeLookupCandidates(raw) {
  const code = String(raw || '').trim().toUpperCase();
  if (!code) return [];
  const out = [code];
  if (/^\d{14}$/.test(code)) {
    const ean13Body = code.slice(1, 13);
    out.push(ean13Body + gs1CheckDigit(ean13Body));
    if (code[0] === '0') out.push(code.slice(1));
    if (code.startsWith('00')) out.push(code.slice(2));
  } else if (/^0\d{12}$/.test(code)) {
    out.push(code.slice(1));
  } else if (/^\d{12}$/.test(code)) {
    out.push(`0${code}`);
  }
  return [...new Set(out)];
}

// Index construit une fois par version du catalogue : texte replié et table des codes exacts.
export function buildIndex(rows = []) {
  const entries = rows.map((row) => ({ row, ref: fold(row.ref), name: fold(row.name) }));
  const byCode = new Map(); // code -> [{ entry, gammeNo }]
  const add = (code, entry, gammeNo) => {
    const c = String(code || '').trim().toUpperCase();
    if (!c) return;
    if (!byCode.has(c)) byCode.set(c, []);
    const list = byCode.get(c);
    if (!list.some((x) => x.entry === entry)) list.push({ entry, gammeNo });
  };
  for (const e of entries) {
    add(e.row.ref, e, 0);
    add(e.row.barcode, e, 0);
    for (const [code, gammeNo] of Object.entries(e.row.codes || {})) add(code, e, Number(gammeNo) || 0);
  }
  return { entries, byCode };
}

const inStock = (row) => Object.values(row.stocks || {}).some((q) => Number(q) > 0);
const byName = (a, b) => String(a.row.name || '').localeCompare(String(b.row.name || ''), 'fr', { sensitivity: 'base' });

// Résultats au format de /articles (copies : l'appelant peut les modifier sans toucher au catalogue).
export function searchIndex(index, rawQuery, { browse = false } = {}) {
  if (!index) return [];
  const q = String(rawQuery || '').trim().slice(0, 60);
  if (browse || q.length < 2) {
    if (!browse) return [];
    return index.entries.filter((e) => inStock(e.row)).sort((a, b) => (Number(b.row.seq) || 0) - (Number(a.row.seq) || 0))
      .slice(0, BROWSE_LIMIT).map((e) => ({ ...e.row }));
  }
  const upper = q.toUpperCase();
  const exact = barcodeLookupCandidates(upper).map((c) => index.byCode.get(c)).find((list) => list?.length) || [];
  const words = fold(q).split(/\s+/).filter(Boolean).slice(0, 5);
  const exactEntries = new Set(exact.map((x) => x.entry));
  const others = index.entries.filter((e) => !exactEntries.has(e) && words.every((w) => e.ref.includes(w) || e.name.includes(w)));
  const first = exact.map((x) => x.entry).sort(byName);
  const rows = [...first, ...others.sort(byName)].slice(0, SEARCH_LIMIT).map((e) => ({ ...e.row }));
  // Code de coloris scanné : article signalé avec son coloris (comme le serveur).
  const colorHit = exact.find((x) => x.gammeNo > 0);
  if (colorHit) {
    const row = rows.find((r) => r.ref === colorHit.entry.row.ref);
    const g = colorHit.entry.row.gammes?.find((x) => Number(x.no) === colorHit.gammeNo);
    if (row) row.scan = { code: upper, gammeNo: colorHit.gammeNo, gammeLabel: g?.label || '' };
  }
  return rows;
}
