// Stockage des campagnes marketing : un fichier JSON unique sur le serveur central
// (OFFLINE_CACHE_DIR/campaigns/campaigns.json), partagé par tous les postes.
// Écriture atomique (fichier temporaire + rename) et contrôle de version optimiste
// (updatedAt) pour que deux gérants qui modifient la même campagne ne s'écrasent pas.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import process from 'node:process';

export const CAMPAIGN_STATUSES = ['draft', 'validated', 'published', 'done'];
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_ITEMS = 5000;

// Retire les caractères de contrôle (retours ligne compris) des champs texte.
// eslint-disable-next-line no-control-regex
const str = (v, max = 200) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);
const num = (v, min, max) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.min(max, Math.max(min, n));
};
// Aller-retour obligatoire : Date accepte "2027-02-31" et le transforme en 3 mars.
const isValidYmd = (v) => {
  if (!YMD_RE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};

const SNAPSHOT_FIELDS = ['stock', 'sales3m', 'rotation', 'costHt', 'priceTtc', 'taxRate', 'discountedTtc', 'marginPct', 'discountedMarginPct'];

function sanitizeItem(raw) {
  const ref = str(raw?.ref, 64).toUpperCase();
  if (!ref) return null;
  const item = {
    ref,
    productId: str(raw?.productId, 32),
    name: str(raw?.name, 255),
    remisePct: num(raw?.remisePct, 0, 90) ?? 0,
  };
  if (raw?.snapshot && typeof raw.snapshot === 'object') {
    item.snapshot = {};
    for (const key of SNAPSHOT_FIELDS) {
      const n = Number(raw.snapshot[key]);
      if (Number.isFinite(n)) item.snapshot[key] = n;
    }
  }
  return item;
}

// Valide et normalise une campagne reçue du client. Renvoie { campaign } ou { error }.
export function sanitizeCampaignInput(raw, { partial = false } = {}) {
  const out = {};
  if (!partial || raw?.name !== undefined) {
    out.name = str(raw?.name, 160);
    if (!out.name) return { error: 'Le nom de la campagne est obligatoire.' };
  }
  for (const key of ['startDate', 'endDate']) {
    if (!partial || raw?.[key] !== undefined) {
      const v = str(raw?.[key], 10);
      if (!isValidYmd(v)) return { error: `Date invalide (${key === 'startDate' ? 'début' : 'fin'}).` };
      out[key] = v;
    }
  }
  if (out.startDate && out.endDate && out.endDate < out.startDate) {
    return { error: 'La date de fin doit être après la date de début.' };
  }
  if (!partial || raw?.status !== undefined) {
    const status = str(raw?.status, 20) || 'draft';
    if (!CAMPAIGN_STATUSES.includes(status)) return { error: 'Statut inconnu.' };
    out.status = status;
  }
  if (!partial || raw?.notes !== undefined) out.notes = str(raw?.notes, 2000);
  if (!partial || raw?.items !== undefined) {
    const items = Array.isArray(raw?.items) ? raw.items : [];
    if (items.length > MAX_ITEMS) return { error: `Une campagne est limitée à ${MAX_ITEMS} produits.` };
    const seen = new Set();
    out.items = [];
    for (const it of items) {
      const clean = sanitizeItem(it);
      if (!clean || seen.has(clean.ref)) continue;
      seen.add(clean.ref);
      out.items.push(clean);
    }
  }
  return { campaign: out };
}

export function createCampaignStore({ dataDir }) {
  const dir = path.join(dataDir, 'campaigns');
  const file = path.join(dir, 'campaigns.json');

  const readAll = () => {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      return Array.isArray(parsed?.campaigns) ? parsed.campaigns : [];
    } catch (e) {
      if (e?.code === 'ENOENT') return [];
      throw e;
    }
  };
  const writeAll = (campaigns) => {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, campaigns }, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  };

  return {
    list() {
      return readAll().sort((a, b) => String(a.startDate).localeCompare(String(b.startDate)));
    },
    get(id) {
      return readAll().find((c) => c.id === id) || null;
    },
    create(input, user) {
      const now = new Date().toISOString();
      const campaign = {
        id: crypto.randomUUID(),
        ...input,
        outlook: null,
        createdAt: now,
        createdBy: user,
        updatedAt: now,
        updatedBy: user,
      };
      const all = readAll();
      all.push(campaign);
      writeAll(all);
      return campaign;
    },
    // baseUpdatedAt : version vue par le client ; si quelqu'un a enregistré entre-temps -> conflit.
    update(id, patch, user, baseUpdatedAt) {
      const all = readAll();
      const idx = all.findIndex((c) => c.id === id);
      if (idx < 0) return { notFound: true };
      const current = all[idx];
      if (baseUpdatedAt && current.updatedAt !== baseUpdatedAt) return { conflict: true, campaign: current };
      const next = { ...current, ...patch, id, updatedAt: new Date().toISOString(), updatedBy: user };
      if (next.endDate < next.startDate) return { error: 'La date de fin doit être après la date de début.' };
      all[idx] = next;
      writeAll(all);
      return { campaign: next };
    },
    // Mise à jour interne (synchro Outlook) sans changer l'auteur ni la version métier.
    patchInternal(id, patch) {
      const all = readAll();
      const idx = all.findIndex((c) => c.id === id);
      if (idx < 0) return null;
      all[idx] = { ...all[idx], ...patch };
      writeAll(all);
      return all[idx];
    },
    remove(id) {
      const all = readAll();
      const next = all.filter((c) => c.id !== id);
      if (next.length === all.length) return false;
      writeAll(next);
      return true;
    },
  };
}
