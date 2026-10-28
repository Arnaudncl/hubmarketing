// Couverture de stock des campagnes : historique par référence (lu dans HOUSE_REPORTING) et durée de
// couverture visée par catégorie (au-delà, le produit est en surstock), réglée par l'administrateur.
// En archipel, un import couvre plusieurs mois de ventes : la rotation sur 3 mois ne suffit pas.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

export const DEFAULT_COVERAGE_MONTHS = 12;
const MIN_MONTHS = 1;
const MAX_MONTHS = 36;
const DAYS_PER_MONTH = 30.44;

const ymd = (v) => {
  if (!v) return '';
  const d = v instanceof Date ? v : new Date(v);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const daysBetween = (a, b) => (new Date(b) - new Date(a)) / 86400000;

// Ligne SQL agrégée -> { sales12, lastSale, lastReceipt, receipts, cycleMonths }.
// Réceptions : bons de réception (DO_Type 13) ; une référence sans bon de réception retombe sur les
// factures d'achat (16/17), jamais les deux additionnés (une même livraison serait comptée deux fois).
// cycleMonths : intervalle moyen entre deux réceptions sur la période lue (null sous 2 réceptions).
export function stockAgeEntry(r) {
  const useBl = Number(r?.nBl) > 0;
  const receipts = Number(useBl ? r.nBl : r?.nInv) || 0;
  const first = ymd(useBl ? r.firstBl : r?.firstInv);
  const last = ymd(useBl ? r.lastBl : r?.lastInv);
  const cycle = receipts >= 2 && first && last ? daysBetween(first, last) / (receipts - 1) / DAYS_PER_MONTH : null;
  return {
    sales12: Math.round(Number(r?.sales12) || 0),
    lastSale: ymd(r?.lastSale),
    lastReceipt: last,
    receipts,
    cycleMonths: cycle !== null && cycle > 0 ? Math.round(cycle * 10) / 10 : null,
  };
}

const months = (v) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= MIN_MONTHS && n <= MAX_MONTHS ? n : null;
};
// eslint-disable-next-line no-control-regex
const label = (v) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 120);

export function sanitizeCoverage(raw) {
  const byCategory = {};
  for (const [k, v] of Object.entries(raw?.byCategory || {}).slice(0, 500)) {
    const key = label(k);
    const m = months(v);
    if (key && m) byCategory[key] = m;
  }
  return { defaultMonths: months(raw?.defaultMonths) || DEFAULT_COVERAGE_MONTHS, byCategory };
}

export function createCoverageStore({ dataDir }) {
  const dir = path.join(dataDir, 'campaigns');
  const file = path.join(dir, 'coverage.json');
  return {
    get() {
      try {
        const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
        return { ...sanitizeCoverage(saved), updatedAt: saved.updatedAt || '', updatedBy: saved.updatedBy || '' };
      } catch (e) {
        if (e?.code === 'ENOENT') return { ...sanitizeCoverage({}), updatedAt: '', updatedBy: '' };
        throw e;
      }
    },
    set(raw, user) {
      const next = { ...sanitizeCoverage(raw), updatedAt: new Date().toISOString(), updatedBy: user || '' };
      fs.mkdirSync(dir, { recursive: true });
      const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
      fs.renameSync(tmp, file);
      return next;
    },
  };
}
