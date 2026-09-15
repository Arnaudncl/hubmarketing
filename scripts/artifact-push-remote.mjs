// Pousse le rapport d'encaissement du jour vers la page "Cahier d'encaissement" (Artifact),
// depuis une machine SEPAREE du PC magasin -- ce PC n'a besoin que d'un acces reseau a l'API
// du magasin (port 4000) et du CLI `claude` installe/connecte localement.
//
// Pourquoi une machine separee : sur le PC magasin, le process qui faisait ce push a disparu
// silencieusement au moins une fois (aucune trace de crash dans les logs du superviseur -- donc
// probablement un arret externe : veille, redemarrage Windows...), sans que rien ne le relance.
// Faire tourner ce script sur un PC different, allume en permanence, decouple cette automatisation
// de la fiabilite du PC magasin.
//
// Architecture identique a celle deja testee et fiable sur le PC magasin (server/index.js) :
// - setInterval 30s, cout nul tant qu'aucun creneau n'est du (pas d'appel claude -p a vide).
// - creneau du = premier horaire du jour non encore marque "envoye" (sentKeys).
// - creneau du depuis plus de STALE_MINUTES minutes -> abandonne (pas de rattrapage en boucle).
// - apres un echec, cooldown avant de retenter (pas de martelement toutes les 30s).
// - invocation claude -p via -EncodedCommand (PowerShell) pour eviter les problemes de guillemets
//   dans un prompt multi-lignes passe par child_process.spawn.
//
// A CONFIGURER avant de lancer :
//   1. STORE_API_BASE  -- l'adresse LAN du PC magasin (remplacer l'IP ci-dessous si besoin).
//   2. CLAUDE_EXE_CANDIDATES -- verifier que le bon chemin claude.ps1 de CETTE machine y figure
//      (lancer `where claude` dans un terminal PowerShell sur cette machine pour le trouver).
//
// Lancement : node artifact-push-remote.mjs
// A garder en vie en permanence (ex: pm2, NSSM en service Windows, ou une fenetre qui reste ouverte).

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ===== Configuration =====
const STORE_API_BASE = process.env.STORE_API_BASE || 'http://192.168.20.72:4000';
const ARTIFACT_URL = process.env.ENCAISSEMENT_ARTIFACT_URL
  || 'https://claude.ai/code/artifact/085e60fa-35f9-4393-96ce-ec913a70ea26';
const SCHEDULE_TIMES = ['09:30', '10:30', '11:30', '12:30', '13:30', '14:30', '15:30', '16:30', '17:30'];
const TIMEZONE = 'Pacific/Noumea';
const STALE_MINUTES = 20;
const RETRY_COOLDOWN_MS = 5 * 60 * 1000;
const STATE_PATH = path.join(__dirname, 'artifact-push-remote-state.json');
const CLAUDE_EXE_CANDIDATES = [
  'C:\\nvm4w\\nodejs\\claude.ps1',
  path.join(process.env.APPDATA || '', 'npm', 'claude.ps1'),
];

// ===== Etat (sentKeys pour deduplication, persiste entre redemarrages du script) =====
function loadState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
  } catch {
    return { sentKeys: {}, lastPushAt: '', lastError: '' };
  }
}
function saveState(state) {
  try { fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2)); } catch {}
}
let state = loadState();

// ===== Helpers heure/planning (equivalents simplifies de ceux du PC magasin) =====
function getCurrentReportTimeKey(timezone) {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(now).reduce((acc, p) => { acc[p.type] = p.value; return acc; }, {});
  const daySql = `${parts.year}-${parts.month}-${parts.day}`;
  const hhmm = `${parts.hour}:${parts.minute}`;
  return { daySql, hhmm };
}
function hhmmToMinutes(hhmm) {
  const m = /^(\d{2}):(\d{2})$/.exec(String(hhmm || ''));
  if (!m) return NaN;
  return Number(m[1]) * 60 + Number(m[2]);
}
function pickDueScheduleTime({ nowHhmm, daySql, scheduleTimes, sentKeys }) {
  const nowMinutes = hhmmToMinutes(nowHhmm);
  if (!Number.isFinite(nowMinutes) || !daySql) return '';
  const times = [...scheduleTimes].sort((a, b) => hhmmToMinutes(a) - hhmmToMinutes(b));
  for (const t of times) {
    const dueMinutes = hhmmToMinutes(t);
    if (!Number.isFinite(dueMinutes) || dueMinutes > nowMinutes) continue;
    const key = `${daySql}|${t}`;
    if (!sentKeys?.[key]) return t;
  }
  return '';
}

function resolveClaudeExecutable() {
  return CLAUDE_EXE_CANDIDATES.find((p) => { try { return fs.existsSync(p); } catch { return false; } }) || null;
}

// ===== Le push lui-meme : identique au mecanisme deja teste et fiable sur le PC magasin =====
function pushEncaissementReportToArtifact() {
  return new Promise((resolve, reject) => {
    const claudeExe = resolveClaudeExecutable();
    if (!claudeExe) {
      reject(new Error(`Binaire claude introuvable. Verifiez CLAUDE_EXE_CANDIDATES dans ce script (chemins testes: ${CLAUDE_EXE_CANDIDATES.join(', ')}).`));
      return;
    }
    const curlCmd = `curl -s ${STORE_API_BASE}/api/sage/encaissement-report-with-month`;
    const promptText = [
      `Pousse le rapport d'encaissement du jour vers la page "Cahier d'encaissement" (Artifact). Étapes exactes, sans rien demander ni faire d'autre :`,
      `1. Exécute exactement cette commande (sans guillemets autour de l'URL) : ${curlCmd}`,
      `2. Parse le JSON. Prends l'objet "day" tel quel (il contient déjà daySql, dateLabel, totalAmount, totalRegs, panierMoyen, modes, settlement).`,
      `3. Calcule monthId = les 7 premiers caractères de day.daySql (format YYYY-MM), et monthLabel = le nom du mois en français + l'année pour cette date (ex: "septembre 2026").`,
      `4. Appelle l'outil Artifact avec action "write_db", url "${ARTIFACT_URL}", db_op "batch", writes: [`,
      `     { "op": "set", "collection": "reports", "doc_id": day.daySql, "data": day },`,
      `     { "op": "set", "collection": "months", "doc_id": monthId, "data": { "monthLabel": monthLabel } }`,
      `   ]`,
      `5. Termine par une seule ligne indiquant succès ou échec. N'écris rien d'autre.`,
    ].join('\n');
    const claudeExeEsc = claudeExe.replace(/'/g, "''");
    const curlCmdEsc = curlCmd.replace(/'/g, "''");
    const psScript = [
      "$ErrorActionPreference = 'Stop'",
      "$prompt = @'",
      promptText,
      "'@",
      `$claudeExe = '${claudeExeEsc}'`,
      `$curlCmd = '${curlCmdEsc}'`,
      '& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $claudeExe -p $prompt --permission-mode auto --allowedTools "Bash($curlCmd*),Artifact"',
    ].join('\n');
    const encodedCommand = Buffer.from(psScript, 'utf16le').toString('base64');
    const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodedCommand];
    const child = spawn('powershell.exe', args, { windowsHide: true, detached: false, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.stderr.on('data', (d) => { out += d.toString(); });
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      reject(new Error('Timeout (3 min) sans réponse de claude -p.'));
    }, 3 * 60 * 1000);
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out.trim());
      else reject(new Error(`claude -p a quitté avec le code ${code}: ${out.trim().slice(0, 500)}`));
    });
  });
}

// ===== Boucle du scheduler =====
let inFlight = false;
let lastAttemptAt = 0;
async function tick() {
  if (inFlight) return;
  inFlight = true;
  let key = '';
  try {
    const status = getCurrentReportTimeKey(TIMEZONE);
    const nowMinutes = hhmmToMinutes(status.hhmm);
    const dueTime = pickDueScheduleTime({
      nowHhmm: status.hhmm, daySql: status.daySql, scheduleTimes: SCHEDULE_TIMES, sentKeys: state.sentKeys,
    });
    if (!dueTime) return;
    key = `${status.daySql}|${dueTime}`;
    if (state.sentKeys?.[key]) return;
    if (Number.isFinite(nowMinutes) && nowMinutes - hhmmToMinutes(dueTime) > STALE_MINUTES) {
      state.sentKeys[key] = 'skipped-stale';
      saveState(state);
      console.warn(`[artifact-push] ${key}: créneau périmé (>${STALE_MINUTES}min), ignoré.`);
      return;
    }
    if (Date.now() - lastAttemptAt < RETRY_COOLDOWN_MS) return;
    lastAttemptAt = Date.now();
    try {
      const resultText = await pushEncaissementReportToArtifact();
      state.sentKeys[key] = new Date().toISOString();
      state.lastPushAt = new Date().toISOString();
      state.lastError = '';
      saveState(state);
      console.log(`[artifact-push] ${key}: ${resultText.slice(0, 300)}`);
    } catch (error) {
      state.lastError = String(error?.message || 'Push artifact échoué.');
      saveState(state);
      console.error(`[artifact-push] ${key} échoué:`, state.lastError);
    }
  } finally {
    inFlight = false;
  }
}

console.log(`[artifact-push] démarré depuis ce PC. Cible API magasin: ${STORE_API_BASE} | Créneaux: ${SCHEDULE_TIMES.join(', ')} (${TIMEZONE})`);
setInterval(() => { tick().catch(() => {}); }, 30_000);
tick().catch(() => {});
