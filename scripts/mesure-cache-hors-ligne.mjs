#!/usr/bin/env node
/**
 * Mesure du poids réel d'une mise en cache hors ligne des articles HubMarketing.
 *
 * Ce que fait le script :
 *   1. Appelle l'API locale (comme l'app au démarrage) et mesure le poids JSON
 *      de chaque jeu de données (taille brute + taille compressée gzip).
 *   2. Compte les articles et les photos associées.
 *   3. Télécharge un échantillon d'images dans plusieurs formats
 *      (original via le proxy de l'API + formats PrestaShop publics)
 *      pour calculer un poids moyen par image.
 *   4. Extrapole au catalogue complet et écrit un rapport.
 *
 * Prérequis : Node 18+ et le backend HubMarketing démarré (http://127.0.0.1:4000).
 *
 * Utilisation :
 *   node scripts/mesure-cache-hors-ligne.mjs
 *   node scripts/mesure-cache-hors-ligne.mjs --echantillon 100
 *   node scripts/mesure-cache-hors-ligne.mjs --api http://127.0.0.1:4000/api --site https://www.house-store.com
 *
 * Rien n'est modifié : le script fait uniquement des lectures (GET + 1 POST de lecture).
 */

import { gzipSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// ─── Paramètres ────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
function arg(name, def) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
}
const API_BASE = arg('api', 'http://127.0.0.1:4000/api').replace(/\/$/, '');
const STORE_BASE = arg('site', 'https://www.house-store.com').replace(/\/$/, '');
const SAMPLE_SIZE = Math.max(5, Number(arg('echantillon', 50)));
const TIMEOUT_MS = Math.max(10_000, Number(arg('timeout', 180_000)));

// Formats d'image PrestaShop standards (les noms peuvent varier selon le thème).
const IMAGE_FORMATS = ['small_default', 'home_default', 'medium_default', 'large_default'];

// Les mêmes appels que l'app au chargement (src/App.jsx).
const DATASETS = [
  { key: 'ps_products', label: 'PrestaShop – produits', path: '/prestashop/products?lite=1&limit=5000&batch=1000' },
  { key: 'ps_combinations', label: 'PrestaShop – déclinaisons', path: '/prestashop/combinations?lite=1&limit=20000&batch=1000' },
  { key: 'ps_stock', label: 'PrestaShop – stocks', path: '/prestashop/stock-availables?lite=1&limit=50000' },
  { key: 'sage_products', label: 'Sage – articles (F_ARTICLE)', path: '/sage/products?limit=5000' },
  { key: 'sage_stock', label: 'Sage – stock', path: '/sage/stock?limit=3000' },
  { key: 'ps_tax', label: 'PrestaShop – taxes', path: '/prestashop/tax-rates?limit=5000' },
  { key: 'ps_categories', label: 'PrestaShop – catégories', path: '/prestashop/categories?lite=1&limit=3000' },
  { key: 'ps_suppliers', label: 'PrestaShop – fournisseurs', path: '/prestashop/suppliers?lite=1&limit=2000' },
  { key: 'ps_options', label: 'PrestaShop – valeurs d\'options', path: '/prestashop/product-option-values?lite=1&limit=10000' },
  { key: 'sage_sales_m', label: 'Sage – ventes mensuelles', path: '/sage/sales-monthly?months=12' },
  { key: 'ps_sales_m', label: 'PrestaShop – ventes mensuelles', path: '/prestashop/sales-monthly?months=12' },
];

// ─── Utilitaires ───────────────────────────────────────────────────────────
function fmt(bytes) {
  if (bytes == null || !Number.isFinite(bytes)) return 'n/d';
  const u = ['o', 'Ko', 'Mo', 'Go'];
  let i = 0;
  let v = bytes;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toLocaleString('fr-FR', { maximumFractionDigits: v < 10 ? 1 : 0 })} ${u[i]}`;
}

async function fetchWithTimeout(url, init = {}, timeout = TIMEOUT_MS) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeout);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
}

function toArray(v) {
  if (!v) return [];
  return Array.isArray(v) ? v : [v];
}

function imageIdsOf(product) {
  const imgs = product?.associations?.images;
  const list = toArray(Array.isArray(imgs) ? imgs : imgs?.image ?? imgs)
    .map(i => Number(i?.id ?? i))
    .filter(n => Number.isFinite(n) && n > 0);
  if (!list.length && Number(product?.id_default_image) > 0) list.push(Number(product.id_default_image));
  return [...new Set(list)];
}

function percentile(sorted, p) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

function stats(values) {
  const s = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!s.length) return null;
  const sum = s.reduce((a, b) => a + b, 0);
  return { n: s.length, moyenne: sum / s.length, mediane: percentile(s, 50), p90: percentile(s, 90), max: s[s.length - 1] };
}

async function measureImage(url) {
  try {
    const res = await fetchWithTimeout(url, {}, 30_000);
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    const ct = res.headers.get('content-type') || '';
    if (!ct.startsWith('image/')) return null;
    return buf.length;
  } catch {
    return null;
  }
}

// Exécute des tâches avec une concurrence limitée (pour ne pas surcharger le site).
async function pool(items, concurrency, worker) {
  const out = new Array(items.length);
  let idx = 0;
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (idx < items.length) {
      const i = idx++;
      out[i] = await worker(items[i], i);
    }
  }));
  return out;
}

// ─── 1. Données JSON ───────────────────────────────────────────────────────
async function measureDatasets() {
  console.log(`\n1/3  Mesure des données (API : ${API_BASE})\n`);
  const results = [];
  const payloads = {};
  for (const ds of DATASETS) {
    process.stdout.write(`   • ${ds.label.padEnd(36)} `);
    const t0 = Date.now();
    try {
      const res = await fetchWithTimeout(`${API_BASE}${ds.path}`);
      const text = await res.text();
      const raw = Buffer.byteLength(text, 'utf8');
      let json = null;
      try { json = JSON.parse(text); } catch { /* ignoré */ }
      if (!res.ok || json?.ok === false) {
        console.log(`ERREUR ${res.status} ${json?.message ? '– ' + json.message.slice(0, 80) : ''}`);
        results.push({ ...ds, ok: false, erreur: json?.message || `HTTP ${res.status}` });
        continue;
      }
      // Taille "compacte" = ce qu'on stockerait vraiment (JSON sans enveloppe).
      const rows = json?.rows ?? json;
      const compact = Buffer.byteLength(JSON.stringify(rows), 'utf8');
      const gz = gzipSync(Buffer.from(JSON.stringify(rows))).length;
      const count = Array.isArray(rows) ? rows.length : (json?.count ?? null);
      payloads[ds.key] = rows;
      results.push({ ...ds, ok: true, lignes: count, octets: compact, octetsGzip: gz, octetsReponse: raw, ms: Date.now() - t0 });
      console.log(`${String(count ?? '-').padStart(6)} lignes   ${fmt(compact).padStart(9)}   (gzip ${fmt(gz)})   ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    } catch (e) {
      console.log(`ERREUR – ${e.name === 'AbortError' ? 'délai dépassé' : e.message}`);
      results.push({ ...ds, ok: false, erreur: e.message });
    }
  }
  return { results, payloads };
}

// ─── 2. Fiches complètes (display=full) sur un échantillon ─────────────────
async function measureFullProducts(products) {
  const ids = products.slice(0, Math.min(20, products.length)).map(p => Number(p.id)).filter(Boolean);
  if (!ids.length) return null;
  try {
    const res = await fetchWithTimeout(`${API_BASE}/prestashop/products-by-ids`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids }),
    });
    const json = await res.json();
    const rows = json?.rows || [];
    if (!rows.length) return null;
    const sizes = rows.map(r => Buffer.byteLength(JSON.stringify(r), 'utf8'));
    return stats(sizes);
  } catch {
    return null;
  }
}

// ─── 3. Images ─────────────────────────────────────────────────────────────
async function measureImages(products) {
  console.log(`\n2/3  Mesure des images (échantillon de ${SAMPLE_SIZE} articles, site : ${STORE_BASE})\n`);
  const withImages = products.filter(p => imageIdsOf(p).length);
  const imagesPerProduct = products.map(p => imageIdsOf(p).length);
  const totalImages = imagesPerProduct.reduce((a, b) => a + b, 0);

  // Échantillon réparti sur tout le catalogue (récents et anciens).
  const step = Math.max(1, Math.floor(withImages.length / SAMPLE_SIZE));
  const sample = withImages.filter((_, i) => i % step === 0).slice(0, SAMPLE_SIZE);

  const formats = ['original', ...IMAGE_FORMATS];
  const sizes = Object.fromEntries(formats.map(f => [f, []]));
  let done = 0;

  await pool(sample, 4, async (p) => {
    const imgId = imageIdsOf(p)[0];
    const path = String(imgId).split('').join('/');
    const urls = {
      original: `${API_BASE}/prestashop/image/${p.id}/${imgId}`,
      ...Object.fromEntries(IMAGE_FORMATS.map(f => [f, `${STORE_BASE}/img/p/${path}/${imgId}-${f}.jpg`])),
    };
    for (const f of formats) {
      const s = await measureImage(urls[f]);
      if (s != null) sizes[f].push(s);
    }
    done++;
    process.stdout.write(`\r   ${done}/${sample.length} articles analysés`);
  });
  console.log('');

  const perFormat = {};
  for (const f of formats) {
    perFormat[f] = stats(sizes[f]);
    const st = perFormat[f];
    console.log(`   • ${f.padEnd(15)} ${st ? `moyenne ${fmt(st.moyenne).padStart(8)}   médiane ${fmt(st.mediane).padStart(8)}   max ${fmt(st.max).padStart(8)}   (${st.n} images)` : 'indisponible (format absent ou inaccessible)'}`);
  }

  return {
    articlesAvecImage: withImages.length,
    totalImages,
    imagesParArticle: products.length ? totalImages / products.length : 0,
    parFormat: perFormat,
  };
}

// ─── 4. Synthèse ───────────────────────────────────────────────────────────
function buildReport({ datasets, fullProduct, images, nbArticles }) {
  const okSets = datasets.filter(d => d.ok);
  const dataTotal = okSets.reduce((a, d) => a + d.octets, 0);
  const dataGzip = okSets.reduce((a, d) => a + d.octetsGzip, 0);
  const avg = f => images?.parFormat?.[f]?.moyenne ?? null;

  const scenarios = [];
  const add = (label, bytes) => scenarios.push({ label, octets: bytes });
  add('Données seules (tout ce que l\'app charge)', dataTotal);
  for (const f of ['small_default', 'home_default', 'medium_default', 'large_default', 'original']) {
    const a = avg(f);
    if (a == null) continue;
    add(`Données + 1 image/article en ${f}`, dataTotal + a * images.articlesAvecImage);
    add(`Données + toutes les images en ${f}`, dataTotal + a * images.totalImages);
  }
  return { dataTotal, dataGzip, scenarios, parArticle: nbArticles ? dataTotal / nbArticles : null, fullProduct };
}

function toMarkdown({ date, nbArticles, datasets, images, report }) {
  const L = [];
  L.push(`# Poids du cache hors ligne – HubMarketing`, '', `Mesuré le ${date} · ${nbArticles} articles PrestaShop`, '');
  L.push('## Données', '', '| Jeu de données | Lignes | Poids | Gzip |', '|---|---:|---:|---:|');
  for (const d of datasets) {
    L.push(d.ok
      ? `| ${d.label} | ${d.lignes ?? '-'} | ${fmt(d.octets)} | ${fmt(d.octetsGzip)} |`
      : `| ${d.label} | – | erreur : ${String(d.erreur).slice(0, 60)} | – |`);
  }
  L.push(`| **Total** | | **${fmt(report.dataTotal)}** | **${fmt(report.dataGzip)}** |`, '');
  if (report.parArticle) L.push(`Soit environ **${fmt(report.parArticle)} de données par article**.`, '');
  if (report.fullProduct) L.push(`Pour comparaison, une fiche produit complète (display=full) pèse en moyenne ${fmt(report.fullProduct.moyenne)}.`, '');
  if (images) {
    L.push('## Images', '', `${images.articlesAvecImage} articles avec image · ${images.totalImages} photos au total · ${images.imagesParArticle.toFixed(1)} photos/article en moyenne`, '');
    L.push('| Format | Moyenne | Médiane | Max | Échantillon |', '|---|---:|---:|---:|---:|');
    for (const [f, s] of Object.entries(images.parFormat)) {
      L.push(s ? `| ${f} | ${fmt(s.moyenne)} | ${fmt(s.mediane)} | ${fmt(s.max)} | ${s.n} |` : `| ${f} | indisponible | | | |`);
    }
    L.push('');
  }
  L.push('## Scénarios de cache', '', '| Scénario | Poids total estimé |', '|---|---:|');
  for (const s of report.scenarios) L.push(`| ${s.label} | **${fmt(s.octets)}** |`);
  L.push('');
  return L.join('\n');
}

// ─── Main ──────────────────────────────────────────────────────────────────
async function main() {
  console.log('Mesure du poids du cache hors ligne – HubMarketing');

  try {
    const r = await fetchWithTimeout(`${API_BASE}/prestashop/health`, {}, 15_000);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
  } catch (e) {
    console.error(`\nImpossible de joindre l'API (${API_BASE}) : ${e.message}`);
    console.error('Démarrez d\'abord le backend (start-hubmarketing.bat), puis relancez ce script.');
    process.exit(1);
  }

  const { results: datasets, payloads } = await measureDatasets();
  const products = toArray(payloads.ps_products);
  const nbArticles = products.length;

  const images = nbArticles ? await measureImages(products) : null;

  console.log('\n3/3  Fiches complètes et synthèse');
  const fullProduct = await measureFullProducts(products);
  const report = buildReport({ datasets, fullProduct, images, nbArticles });

  console.log(`\n   Articles PrestaShop : ${nbArticles}`);
  console.log(`   Données totales     : ${fmt(report.dataTotal)} (gzip ${fmt(report.dataGzip)})`);
  if (report.parArticle) console.log(`   Données par article : ${fmt(report.parArticle)}`);
  console.log('\n   Scénarios :');
  for (const s of report.scenarios) console.log(`   • ${s.label.padEnd(52)} ${fmt(s.octets).padStart(9)}`);

  const date = new Date().toISOString().slice(0, 16).replace('T', ' ');
  const here = dirname(fileURLToPath(import.meta.url));
  const outDir = join(here, '..', 'rapports');
  mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().slice(0, 10);
  const mdPath = join(outDir, `poids-cache-hors-ligne-${stamp}.md`);
  const jsonPath = join(outDir, `poids-cache-hors-ligne-${stamp}.json`);
  writeFileSync(mdPath, toMarkdown({ date, nbArticles, datasets, images, report }), 'utf8');
  writeFileSync(jsonPath, JSON.stringify({ date, apiBase: API_BASE, storeBase: STORE_BASE, nbArticles, datasets: datasets.map(({ path, ...d }) => ({ path, ...d })), images, report }, null, 2), 'utf8');
  console.log(`\nRapport écrit :\n   ${mdPath}\n   ${jsonPath}\n`);
}

main().catch(e => {
  console.error('\nErreur inattendue :', e);
  process.exit(1);
});
