// Visuels finaux d'une campagne (étape 5) : images déposées après création dans ChatGPT, avec légende,
// canaux et date de publication prévue. Fichiers et index stockés à part de la campagne
// (OFFLINE_CACHE_DIR/campaigns/visuals/<idCampagne>/), pour ne pas créer de conflits d'enregistrement
// avec le tableau des remises.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import process from 'node:process';

export const VISUAL_MAX_BYTES = 15 * 1024 * 1024;
export const VISUAL_CHANNELS = ['instagram', 'instagram-story', 'facebook', 'site', 'magasin'];
export const VISUAL_STATUSES = ['draft', 'scheduled', 'published'];
const ID_RE = /^[0-9a-f-]{36}$/i;

// Type réel d'après les premiers octets (on ne se fie pas à l'extension).
export function detectImageType(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return { mime: 'image/png', ext: 'png' };
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return { mime: 'image/webp', ext: 'webp' };
  return null;
}

const str = (v, max) => String(v ?? '').replace(/\r/g, '').slice(0, max);

export function sanitizeVisualPatch(raw) {
  const out = {};
  if (raw?.caption !== undefined) out.caption = str(raw.caption, 5000);
  if (raw?.ref !== undefined) out.ref = str(raw.ref, 64).trim().toUpperCase();
  if (raw?.channels !== undefined) out.channels = [...new Set((Array.isArray(raw.channels) ? raw.channels : []).filter((c) => VISUAL_CHANNELS.includes(c)))];
  if (raw?.scheduledAt !== undefined) {
    const v = str(raw.scheduledAt, 16);
    out.scheduledAt = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v) ? v : '';
  }
  if (raw?.status !== undefined && VISUAL_STATUSES.includes(raw.status)) out.status = raw.status;
  if (raw?.checked !== undefined) out.checked = !!raw.checked; // « prix et textes vérifiés »
  return out;
}

export function createVisualStore({ dataDir }) {
  const root = path.join(dataDir, 'campaigns', 'visuals');
  const dirOf = (campaignId) => {
    if (!ID_RE.test(String(campaignId))) throw new Error('Identifiant de campagne invalide.');
    return path.join(root, campaignId);
  };
  const indexOf = (campaignId) => path.join(dirOf(campaignId), 'index.json');
  const read = (campaignId) => {
    try { return JSON.parse(fs.readFileSync(indexOf(campaignId), 'utf8')); } catch (e) { if (e?.code === 'ENOENT') return []; throw e; }
  };
  const write = (campaignId, list) => {
    fs.mkdirSync(dirOf(campaignId), { recursive: true });
    const file = indexOf(campaignId);
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(list, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  };
  return {
    list: read,
    add(campaignId, buffer, { originalName = '', user = '' } = {}) {
      const type = detectImageType(buffer);
      if (!type) return { error: 'Format non reconnu : déposez une image PNG, JPEG ou WEBP.' };
      if (buffer.length > VISUAL_MAX_BYTES) return { error: 'Image trop lourde (15 Mo maximum).' };
      const id = crypto.randomUUID();
      const file = `${id}.${type.ext}`;
      fs.mkdirSync(dirOf(campaignId), { recursive: true });
      fs.writeFileSync(path.join(dirOf(campaignId), file), buffer);
      const now = new Date().toISOString();
      const visual = {
        id, file, mime: type.mime, size: buffer.length, originalName: str(originalName, 160),
        ref: '', caption: '', channels: [], scheduledAt: '', status: 'draft', checked: false,
        createdAt: now, createdBy: user, updatedAt: now, updatedBy: user,
      };
      const list = read(campaignId);
      list.push(visual);
      write(campaignId, list);
      return { visual };
    },
    update(campaignId, id, patch, user) {
      const list = read(campaignId);
      const v = list.find((x) => x.id === id);
      if (!v) return { notFound: true };
      Object.assign(v, sanitizeVisualPatch(patch), { updatedAt: new Date().toISOString(), updatedBy: user });
      write(campaignId, list);
      return { visual: v };
    },
    remove(campaignId, id) {
      const list = read(campaignId);
      const v = list.find((x) => x.id === id);
      if (!v) return false;
      try { fs.unlinkSync(path.join(dirOf(campaignId), v.file)); } catch { /* déjà absent */ }
      write(campaignId, list.filter((x) => x.id !== id));
      return true;
    },
    filePath(campaignId, id) {
      const v = read(campaignId).find((x) => x.id === id);
      return v ? { path: path.join(dirOf(campaignId), v.file), mime: v.mime, name: v.originalName || v.file } : null;
    },
    removeCampaign(campaignId) {
      try { fs.rmSync(dirOf(campaignId), { recursive: true, force: true }); } catch { /* rien à supprimer */ }
    },
  };
}
