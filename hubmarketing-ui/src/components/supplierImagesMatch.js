// Rapprochement d'un pack d'images fournisseur (.zip) avec les articles du catalogue.
// Un groupe = un dossier du zip ("di8736-moustiquaire…/") ou les images à plat d'une même réf ("DI8736_global.jpg").
// Ordre de recherche : réf. article → réf. fournisseur → désignation (cosinus pondéré par la rareté des mots).

const IMAGE_EXT = /\.(jpe?g|png|webp)$/i;
const MIME_BY_EXT = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };
const REF_PREFIX = /^([a-z]{1,4}\d{2,7})(?=[-_ .(]|$)/i;
const SKIP_SEGMENT = /^(__MACOSX|\..*)$/;
const STOPWORDS = new Set(["de", "du", "des", "le", "la", "les", "et", "en", "a", "au", "aux", "pour", "avec", "sans", "sur", "un", "une", "the"]);
const VIEW_SUFFIX = /^(global|visu\d*|situ\d*|\d{1,2})$/i;

export const normRefKey = (v) => String(v || "").toUpperCase().replace(/[^A-Z0-9]/g, "");

export function tokenizeDesignation(text) {
  return String(text || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((t) => (
      t.length >= 3
      && !STOPWORDS.has(t)
      && !/^[a-z]*\d+(\.\d+)?(cm|mm|kg|g|cl|ml|l|m)?$/.test(t)
      && !/^m\d+$/.test(t)
    ));
}

export function mimeForImageName(name) {
  const ext = String(name || "").split(".").pop().toLowerCase();
  return MIME_BY_EXT[ext] || "image/jpeg";
}

// La vue "global" passe en premier (image de couverture), puis visuels, puis mises en situation.
export function rankImageName(name) {
  const n = String(name || "").toLowerCase();
  if (/global/.test(n)) return 0;
  if (/visu/.test(n)) return 1;
  if (/situ/.test(n)) return 2;
  return 3;
}
export const sortImageNames = (a, b) => rankImageName(a) - rankImageName(b) || String(a).localeCompare(String(b), "fr", { numeric: true });

const baseName = (path) => String(path || "").split("/").pop();

function splitRef(name) {
  const m = REF_PREFIX.exec(String(name || "").trim());
  if (!m) return { ref: "", rest: String(name || "") };
  return { ref: m[1].toUpperCase(), rest: String(name).trim().slice(m[1].length).replace(/^[-_ .]+/, "") };
}

/**
 * entries: [{ path: "dossier/sous-dossier/fichier.jpg", ... }] (chemins du zip, "/" comme séparateur).
 * Retourne [{ key, ref, label, entries }] ; images triées global → visu → situ.
 */
export function groupZipImageEntries(entries) {
  const groups = new Map();
  const add = (key, ref, label, entry) => {
    if (!groups.has(key)) groups.set(key, { key, ref, label, entries: [] });
    const g = groups.get(key);
    if (!g.label && label) g.label = label;
    g.entries.push(entry);
  };
  for (const entry of entries || []) {
    const parts = String(entry?.path || "").replace(/\\/g, "/").split("/").filter(Boolean);
    if (!parts.length || parts.some((p) => SKIP_SEGMENT.test(p))) continue;
    const fileName = parts[parts.length - 1];
    if (!IMAGE_EXT.test(fileName)) continue;
    const folder = parts.length > 1 ? parts[parts.length - 2] : "";
    const fromFolder = splitRef(folder);
    if (fromFolder.ref) { add(`REF:${fromFolder.ref}`, fromFolder.ref, fromFolder.rest, entry); continue; }
    const base = fileName.replace(IMAGE_EXT, "");
    const fromFile = splitRef(base);
    if (fromFile.ref) {
      const rest = fromFile.rest.replace(/[-_ ]+(global|visu\d*|situ\d*|\d{1,2})$/i, "");
      add(`REF:${fromFile.ref}`, fromFile.ref, VIEW_SUFFIX.test(rest) ? "" : rest, entry);
      continue;
    }
    // Pas de référence : le nom du dossier (ou du fichier, s'il est à la racine) sert de désignation.
    add(`DIR:${folder ? parts.slice(0, -1).join("/") : base}`, "", folder || base, entry);
  }
  return [...groups.values()].map((g) => ({
    ...g,
    entries: g.entries.slice().sort((a, b) => sortImageNames(baseName(a.path), baseName(b.path))),
  }));
}

/**
 * products: [{ id, ref, displayRef, variantRefs, supplierRef, supplierRefs, name }]
 * Retourne match({ ref, label }) → { product, confidence: "exact"|"fuzzy", via, score } | null
 */
export function buildProductMatcher(products, { cleanName = (s) => s } = {}) {
  const list = Array.isArray(products) ? products : [];
  const byRef = new Map();
  const bySupplierRef = new Map();
  const tokenIndex = new Map();
  const productTokens = [];
  const variantList = (v) => (Array.isArray(v) ? v : String(v || "").split(/[\s,;|/\\]+/));
  list.forEach((p, idx) => {
    [p?.ref, p?.displayRef, ...variantList(p?.variantRefs)].map(normRefKey).filter(Boolean)
      .forEach((k) => { if (!byRef.has(k)) byRef.set(k, p); });
    [p?.supplierRef, ...(Array.isArray(p?.supplierRefs) ? p.supplierRefs : [])].map(normRefKey).filter(Boolean)
      .forEach((k) => { if (!bySupplierRef.has(k)) bySupplierRef.set(k, p); });
    const tokens = new Set(tokenizeDesignation(cleanName(String(p?.name || ""))));
    productTokens[idx] = tokens;
    tokens.forEach((t) => {
      const arr = tokenIndex.get(t) || [];
      arr.push(idx);
      tokenIndex.set(t, arr);
    });
  });
  const total = Math.max(1, list.length);
  const idf = (t) => Math.log(1 + total / ((tokenIndex.get(t) || []).length || 1));
  const normCache = new Map();
  const productNorm = (idx) => {
    if (!normCache.has(idx)) {
      let s = 0;
      productTokens[idx].forEach((t) => { s += idf(t) ** 2; });
      normCache.set(idx, Math.sqrt(s) || 1);
    }
    return normCache.get(idx);
  };

  return function match({ ref = "", label = "" } = {}) {
    const key = normRefKey(ref);
    if (key) {
      const p = byRef.get(key);
      if (p) return { product: p, confidence: "exact", via: "réf. article", score: 100 };
      const s = bySupplierRef.get(key);
      if (s) return { product: s, confidence: "exact", via: "réf. fournisseur", score: 100 };
    }
    const slugTokens = [...new Set(tokenizeDesignation(label))];
    if (slugTokens.length < 2) return null;
    const slugNorm = Math.sqrt(slugTokens.reduce((s, t) => s + idf(t) ** 2, 0)) || 1;
    const dots = new Map();
    const shared = new Map();
    slugTokens.forEach((t) => {
      const w = idf(t) ** 2;
      (tokenIndex.get(t) || []).forEach((idx) => {
        dots.set(idx, (dots.get(idx) || 0) + w);
        shared.set(idx, (shared.get(idx) || 0) + 1);
      });
    });
    let bestIdx = -1;
    let best = 0;
    dots.forEach((dot, idx) => {
      if ((shared.get(idx) || 0) < 2) return;
      const sim = dot / (slugNorm * productNorm(idx));
      if (sim > best) { best = sim; bestIdx = idx; }
    });
    if (bestIdx < 0 || best < 0.5) return null;
    return { product: list[bestIdx], confidence: "fuzzy", via: "désignation", score: Math.round(best * 100) };
  };
}
