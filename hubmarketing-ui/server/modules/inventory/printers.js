// Imprimantes réseau par compte (réglage administrateur) et impression directe des planches d'étiquettes.
// Le téléphone envoie la planche (HTML, images incluses) ; le serveur la convertit en PDF avec Microsoft Edge
// sans accès réseau, puis l'envoie à l'imprimante en IPP chiffré (IPPS, ex. Canon iR C3326 sur le port 443).
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const MAX_PRINTERS = 20;
const PAPERS = ['A4', 'A3'];
const MEDIA = { A4: 'iso_a4_210x297mm', A3: 'iso_a3_297x420mm' };
const HOST_RE = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$|^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;
const cleanText = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
const slug = (v) => cleanText(v, 40).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// Configuration enregistrée : { printers: [{ id, name, host, port, paper }], assignments: { compte: idImprimante } }.
export function sanitizePrintersConfig(input = {}) {
  const errors = [];
  const printers = [];
  for (const raw of Array.isArray(input.printers) ? input.printers.slice(0, MAX_PRINTERS) : []) {
    const name = cleanText(raw?.name, 40);
    const host = cleanText(raw?.host, 253).toLowerCase();
    if (!name && !host) continue;
    if (!name) { errors.push(`Nom manquant pour l’imprimante ${host}.`); continue; }
    if (!HOST_RE.test(host)) { errors.push(`Adresse invalide pour « ${name} » : indiquez une adresse IP (ex. 192.168.21.20).`); continue; }
    let id = slug(raw?.id) || slug(name) || 'imprimante';
    while (printers.some((p) => p.id === id)) id += '-2';
    const port = Number(raw?.port);
    printers.push({ id, name, host, port: Number.isInteger(port) && port > 0 && port < 65536 ? port : 443, paper: PAPERS.includes(raw?.paper) ? raw.paper : 'A4' });
  }
  const assignments = {};
  for (const [user, id] of Object.entries(input.assignments && typeof input.assignments === 'object' ? input.assignments : {})) {
    const u = cleanText(user, 64).toLowerCase();
    if (u && printers.some((p) => p.id === id)) assignments[u] = id;
  }
  return { config: { printers, assignments }, errors };
}

export function createPrintersStore({ dataDir }) {
  const file = path.join(dataDir, 'printers.json');
  let config = { printers: [], assignments: {} };
  try { config = sanitizePrintersConfig(JSON.parse(fs.readFileSync(file, 'utf8'))).config; } catch { /* pas encore de réglage */ }
  return {
    get: () => config,
    forUser: (username) => config.printers.find((p) => p.id === config.assignments[String(username || '').toLowerCase()]) || null,
    async save(input) {
      const { config: next, errors } = sanitizePrintersConfig(input);
      if (errors.length) return { errors };
      await fsp.mkdir(dataDir, { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      await fsp.writeFile(tmp, JSON.stringify(next, null, 2), 'utf8');
      await fsp.rename(tmp, file);
      config = next;
      return { config };
    },
  };
}

// Planche reçue du téléphone : seules les images intégrées (data:) sont gardées, aucune ressource extérieure
// ni fichier local n'est chargé pendant la conversion.
export function sanitizeSheetHtml(html) {
  let s = String(html || '');
  if (!/^\s*<!doctype html>/i.test(s)) throw new Error('Planche d’étiquettes invalide.');
  s = s.replace(/<(iframe|object|embed|link|base|meta\s+http-equiv)[^>]*>/gi, '');
  s = s.replace(/\b(src|href|xlink:href|poster)\s*=\s*("|')(?!data:image\/|#)[^"']*\2/gi, '$1=$2$2');
  s = s.replace(/url\(\s*(["']?)(?!data:image\/)[^)]*\)/gi, 'none');
  s = s.replace(/@import[^;]+;/gi, '');
  return s;
}

const EDGE_PATHS = [
  process.env.PDF_BROWSER_PATH,
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].filter(Boolean);

// HTML -> PDF avec Edge sans interface, réseau coupé (les règles d'impression @page de la planche s'appliquent).
export async function renderPdfWithEdge(html, { timeoutMs = 60000 } = {}) {
  const browser = EDGE_PATHS.find((p) => fs.existsSync(p));
  if (!browser) throw new Error('Microsoft Edge introuvable sur le serveur : conversion PDF impossible.');
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'hi-labels-'));
  const input = path.join(dir, `${randomUUID()}.html`);
  const output = path.join(dir, 'planche.pdf');
  try {
    await fsp.writeFile(input, html, 'utf8');
    await new Promise((resolve, reject) => {
      execFile(browser, [
        '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
        '--no-pdf-header-footer', `--user-data-dir=${path.join(dir, 'profil')}`, '--host-resolver-rules=MAP * ~NOTFOUND',
        '--virtual-time-budget=5000', `--print-to-pdf=${output}`, `file:///${input.replace(/\\/g, '/')}`,
      ], { timeout: timeoutMs, windowsHide: true }, (err) => (fs.existsSync(output) ? resolve() : reject(err || new Error('PDF non produit.'))));
    });
    return await fsp.readFile(output);
  } finally {
    fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

// ── IPP (RFC 8011), requête Print-Job minimale ────────────────────────────────
const u8 = (n) => Buffer.from([n]);
const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const ippAttr = (tag, name, value) => {
  const v = Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8');
  return Buffer.concat([u8(tag), u16(Buffer.byteLength(name)), Buffer.from(name), u16(v.length), v]);
};
export function buildPrintJob({ uri, pdf, jobName = 'Etiquettes', user = 'house-insight', paper = 'A4', requestId = 1 }) {
  return Buffer.concat([
    u8(1), u8(1), u16(0x0002), u32(requestId),
    u8(0x01),
    ippAttr(0x47, 'attributes-charset', 'utf-8'),
    ippAttr(0x48, 'attributes-natural-language', 'fr'),
    ippAttr(0x45, 'printer-uri', uri),
    ippAttr(0x42, 'requesting-user-name', cleanText(user, 60) || 'house-insight'),
    ippAttr(0x42, 'job-name', cleanText(jobName, 80) || 'Etiquettes'),
    ippAttr(0x49, 'document-format', 'application/pdf'),
    u8(0x02),
    ippAttr(0x44, 'media', MEDIA[paper] || MEDIA.A4),
    ippAttr(0x44, 'print-scaling', 'none'), // taille réelle : 7 × 20 cm reste 7 × 20 cm
    ippAttr(0x44, 'sides', 'one-sided'),
    u8(0x03),
    pdf,
  ]);
}
// Statut IPP < 0x0100 : réussi (0x0001/0x0002 = attributs ignorés ou ajustés par l'imprimante).
export function parseIppStatus(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 8) return { ok: false, status: -1 };
  const status = buf.readUInt16BE(2);
  return { ok: status < 0x0100, status };
}

export function sendPdfToPrinter({ host, port = 443, pdf, jobName, user, paper, timeoutMs = 60000 }) {
  const body = buildPrintJob({ uri: `ipps://${host}/ipp/print`, pdf, jobName, user, paper });
  return new Promise((resolve, reject) => {
    const req = https.request({
      host, port, path: '/ipp/print', method: 'POST',
      // Imprimante du magasin : certificat auto-signé de l'imprimante.
      rejectUnauthorized: false,
      headers: { 'Content-Type': 'application/ipp', 'Content-Length': body.length },
      timeout: timeoutMs,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const { ok, status } = parseIppStatus(Buffer.concat(chunks));
        if (res.statusCode === 200 && ok) resolve({ status });
        else reject(new Error(`l’imprimante a refusé le travail (HTTP ${res.statusCode}, IPP 0x${status.toString(16)}).`));
      });
    });
    req.on('timeout', () => req.destroy(new Error('l’imprimante ne répond pas.')));
    req.on('error', (e) => reject(new Error(e.message.startsWith('l’imprimante') ? e.message : `imprimante injoignable (${e.code || e.message}).`)));
    req.end(body);
  });
}
