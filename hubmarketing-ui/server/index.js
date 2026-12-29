import 'dotenv/config';
import { timingSafeEqual, createHash, createHmac } from 'node:crypto';
import dotenv from 'dotenv';
import express from 'express';
import cors from 'cors';
import multer from 'multer';
import { XMLBuilder, XMLParser } from 'fast-xml-parser';
import { spawn, spawnSync, execSync, execFileSync } from 'child_process';
import path from 'path';
import fs from 'fs';
import os from 'os';
import http from 'http';
import https from 'https';
import { fileURLToPath } from 'url';
import { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';
import selfsigned from 'selfsigned';
import nodemailer from 'nodemailer';
import * as XLSX from 'xlsx';
import { jsPDF } from 'jspdf';
import { loadSalesInsights, loadSellerDetail, summarizeWebOrders } from './modules/sales-insights.js';
import { canDetail, createReads, loadEntries, loadFinance, loadTreasury, readOnTime } from './modules/finance.js';
import { createPhotoshopConnectorRouter } from './modules/photoshop-connector/router.js';
import { createAutopilotRouter } from './modules/autopilot/router.js';
import { createRemotionRouter } from './modules/remotion/router.js';
import { createTemplateGeneratorRouter } from './modules/template-generator/router.js';
import { createSupplierImagesRouter } from './modules/supplier-images/router.js';
import { canonicalScanCode } from './modules/barcode.js';
import { createArrivalsSelectionRouter } from './modules/arrivals-selection/router.js';
import { createCampaignsRouter, CLEAR_SESSION_COOKIE } from './modules/campaigns/router.js';
import { canAccessApp, effectiveApplications, lagoraMenus } from './modules/campaigns/applications.js';
import { appsFor, createTicketStore } from './modules/portal/apps.js';
import { createArticlePreparationRouter, articleIdentity } from './modules/article-creation/router.js';
import { createNativeArticleClient } from './modules/article-creation/native-client.js';
import { createArticleSql } from './modules/article-creation/sage-sql.js';
import { createSageSalesClient } from './modules/sales/client.js';
import { createCheckoutConnector } from './modules/checkout/client.js';
import { createCheckoutRouter } from './modules/checkout/router.js';
import { createDockRouter } from './modules/dock/router.js';
import { createSageTransferClient, createDemoTransferClient } from './modules/dock/client.js';
import { createInventoryRouter } from './modules/inventory/router.js';
import { createAskSageRouter } from './modules/ask-sage/router.js';
import { createPushService } from './modules/push/service.js';
import { createBroadcastRouter } from './modules/push/broadcast.js';
import { createCashDigest, cashDigestRecipient } from './modules/push/cash-digest.js';
import { createAlertMailer, buildTestMail } from './modules/mail/alerts.js';
import { createReplyStore, createReplyReader } from './modules/mail/replies.js';
import { createGraphClient } from './modules/campaigns/outlook-sync.js';
import { readGraphMailConfig, createGraphMailSender, createMailTransport } from './modules/mail/graph-mail.js';
import { createPasskeys } from './modules/passkeys.js';
import {
  SAGE_DB_COOKIE,
  runInSageDbScope,
  scopedSageDatabase,
  parseAdminDatabases,
  resolveAllowedDatabase,
  isWriteBlockedInScope,
  sageDbCookie,
} from './modules/sage-db-scope.js';
import { rightDenied } from './modules/insight-rights.js';
import {
  sql,
  getSqlDriver,
  createSagePools,
  sanitizeSageDatabaseName,
  resolveConnectionStringDatabase,
  replaceConnectionStringDatabase,
  quoteSqlIdent,
  quoteSqlMultipartIdent,
} from './modules/sage-pool.js';
import { parseTablePlan, createAssistantTable, selectSalesTableRows } from './modules/assistant-tables.js';

const app = express();
const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_' });
const xmlBuilder = new XMLBuilder({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  format: false,
  suppressEmptyNode: false,
  cdataPropName: '#cdata',
  suppressBooleanAttributes: false,
});
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.join(__dirname, '.env'), override: true });
// Réglages propres au poste/serveur (secrets Outlook, etc.) : hors de l'installeur, donc conservés
// à chaque mise à jour. Prioritaires sur le .env embarqué. Ex. C:\ProgramData\HouseInsight\server.env
const LOCAL_ENV_PATH = process.env.HOUSE_INSIGHT_LOCAL_ENV
  || path.join(process.env.PROGRAMDATA || 'C:\\ProgramData', 'HouseInsight', 'server.env');
if (fs.existsSync(LOCAL_ENV_PATH)) dotenv.config({ path: LOCAL_ENV_PATH, override: true });

const PORT = Number(process.env.PORT || 4000);
const UI_PORT = Number(process.env.UI_PORT || 5174);
const LISTEN_HOST = String(process.env.LISTEN_HOST || '0.0.0.0').trim() || '0.0.0.0';
const CORS_ORIGIN = process.env.CORS_ORIGIN || 'http://127.0.0.1:5173,http://127.0.0.1:5174,http://localhost:5173,http://localhost:5174';
const CACHE_TTL_MS = Math.max(5_000, Number(process.env.API_CACHE_TTL_MS || 120_000));
const CACHE_TTL_SHORT_MS = Math.max(3_000, Number(process.env.API_CACHE_TTL_SHORT_MS || 30_000));
const CACHE_TTL_KPI_MS = Math.max(30_000, Number(process.env.API_CACHE_TTL_KPI_MS || 300_000));
const CACHE_TTL_MONTHLY_MS = Math.max(60_000, Number(process.env.API_CACHE_TTL_MONTHLY_MS || 1_800_000));
const SYNC_MIN_INTERVAL_MS = Math.max(5_000, Number(process.env.SYNC_MIN_INTERVAL_MS || 20_000));
const OFFLINE_MAX_AGE_MS = Math.max(3_600_000, Number(process.env.OFFLINE_MAX_AGE_MS || 30 * 24 * 60 * 60 * 1000));
const OFFLINE_IMAGE_PREFETCH_LIMIT = Math.max(0, Number(process.env.OFFLINE_IMAGE_PREFETCH_LIMIT || 300));
const OFFLINE_IMAGE_TIMEOUT_MS = Math.max(2_000, Number(process.env.OFFLINE_IMAGE_TIMEOUT_MS || 8_000));
const OFFLINE_IMAGE_FAIL_STREAK_STOP = Math.max(1, Number(process.env.OFFLINE_IMAGE_FAIL_STREAK_STOP || 5));
const OFFLINE_WARMUP_TASK_TIMEOUT_MS = Math.max(3_000, Number(process.env.OFFLINE_WARMUP_TASK_TIMEOUT_MS || 25_000));
const OFFLINE_WARMUP_TOTAL_TIMEOUT_MS = Math.max(10_000, Number(process.env.OFFLINE_WARMUP_TOTAL_TIMEOUT_MS || 120_000));
const SQL_REQUEST_TIMEOUT_MS = Math.max(3_000, Number(process.env.SQL_REQUEST_TIMEOUT_MS || 20_000));
const SQL_CONNECT_TIMEOUT_MS = Math.max(3_000, Number(process.env.SQL_CONNECT_TIMEOUT_MS || 10_000));
const SQL_POOL_MAX = Math.max(2, Number(process.env.SQL_POOL_MAX || 6));
const HTTP_TIMEOUT_MS = Math.max(5_000, Number(process.env.HTTP_TIMEOUT_MS || 30_000));
const CACHE_FETCH_TIMEOUT_MS = Math.max(3_000, Number(process.env.CACHE_FETCH_TIMEOUT_MS || 60_000));
const EMAIL_REPORT_SEND_TIMEOUT_MS = Math.max(15_000, Number(process.env.EMAIL_REPORT_SEND_TIMEOUT_MS || 120_000));
const PROMO_SYNC_TIMEOUT_BASE_MS = Math.max(30_000, Number(process.env.PROMO_SYNC_TIMEOUT_BASE_MS || 120_000));
const PROMO_SYNC_TIMEOUT_PER_REF_MS = Math.max(0, Number(process.env.PROMO_SYNC_TIMEOUT_PER_REF_MS || 2_500));
const PROMO_SYNC_TIMEOUT_MAX_MS = Math.max(PROMO_SYNC_TIMEOUT_BASE_MS, Number(process.env.PROMO_SYNC_TIMEOUT_MAX_MS || 900_000));
const PRESTA_CATALOG_CACHE_TTL_MS = Math.max(30_000, Number(process.env.PRESTA_CATALOG_CACHE_TTL_MS || 180_000));
const PS_IMAGE_UPLOAD_MAX_MB = Math.max(1, Number(process.env.PS_IMAGE_UPLOAD_MAX_MB || 12));
const PS_IMAGE_UPLOAD_MAX_FILES = Math.max(1, Number(process.env.PS_IMAGE_UPLOAD_MAX_FILES || 8));
const PS_IMAGE_UPLOAD_TIMEOUT_MS = Math.max(5_000, Number(process.env.PS_IMAGE_UPLOAD_TIMEOUT_MS || HTTP_TIMEOUT_MS));
const ASSISTANT_XLSX_UPLOAD_MAX_MB = Math.max(1, Number(process.env.ASSISTANT_XLSX_UPLOAD_MAX_MB || 25));
const SAGE_CONNECTOR_URL = String(process.env.SAGE_CONNECTOR_URL || '').trim().replace(/\/+$/, '');
const SAGE_CONNECTOR_API_KEY = String(process.env.SAGE_CONNECTOR_API_KEY || '').trim();
const SAGE_CONNECTOR_EXPECTED_KEY = String(process.env.SAGE_CONNECTOR_EXPECTED_KEY || '').trim();
const SAGE_CONNECTOR_TIMEOUT_MS = Math.max(5_000, Number(process.env.SAGE_CONNECTOR_TIMEOUT_MS || HTTP_TIMEOUT_MS));
const LABEL_PRODUCT_URL_BASE = String(process.env.LABEL_PRODUCT_URL_BASE || 'https://www.house-store.com/p/').trim();
const OPENAI_API_KEY = String(process.env.OPENAI_API_KEY || '').trim();
const OPENAI_MODEL = String(process.env.OPENAI_MODEL || 'gpt-4.1-mini').trim();
const OPENAI_CHAT_COMPLETIONS_URL = String(process.env.OPENAI_CHAT_COMPLETIONS_URL || 'https://api.openai.com/v1/chat/completions').trim();
const OPENAI_TIMEOUT_MS = Math.max(5_000, Number(process.env.OPENAI_TIMEOUT_MS || 45_000));

const GEMINI_API_KEY = String(process.env.GEMINI_API_KEY || '').trim();
const GEMINI_MODEL = String(process.env.GEMINI_MODEL || 'gemini-2.5-flash').trim();
const GEMINI_BASE_URL = String(process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta').trim().replace(/\/+$/, '');
const OLLAMA_LOCAL_BASE_URL = String(process.env.OLLAMA_LOCAL_BASE_URL || 'http://127.0.0.1:11434').trim().replace(/\/+$/, '');
const OLLAMA_LOCAL_MODEL = String(process.env.OLLAMA_LOCAL_MODEL || 'gemma3:4b').trim();
const OLLAMA_CLOUD_API_URL = String(process.env.OLLAMA_CLOUD_API_URL || 'https://ollama.com/api').trim().replace(/\/+$/, '');
const OLLAMA_CLOUD_MODEL = String(process.env.OLLAMA_CLOUD_MODEL || 'gpt-oss:120b-cloud').trim();
const OLLAMA_API_KEY = String(process.env.OLLAMA_API_KEY || '').trim();
const OLLAMA_TIMEOUT_MS = Math.max(5_000, Number(process.env.OLLAMA_TIMEOUT_MS || OPENAI_TIMEOUT_MS));
const OLLAMA_LOCAL_STATUS_TIMEOUT_MS = Math.max(1_000, Number(process.env.OLLAMA_LOCAL_STATUS_TIMEOUT_MS || 2_500));
const ASSISTANT_CONTEXT_MAX_CHARS = Math.max(20_000, Number(process.env.ASSISTANT_CONTEXT_MAX_CHARS || 1_200_000));
const ASSISTANT_CONTEXTUAL_CONTEXT_MAX_CHARS = Math.max(10_000, Number(process.env.ASSISTANT_CONTEXTUAL_CONTEXT_MAX_CHARS || 120_000));
const ASSISTANT_CONTEXTUAL_FETCH_TIMEOUT_MS = Math.max(5_000, Number(process.env.ASSISTANT_CONTEXTUAL_FETCH_TIMEOUT_MS || 35_000));
const ASSISTANT_CONTEXTUAL_LOG_MAX_CHARS = Math.max(1_000, Number(process.env.ASSISTANT_CONTEXTUAL_LOG_MAX_CHARS || 12_000));
const ASSISTANT_CONTEXTUAL_DEBUG_LOGS = !['0', 'false', 'no', 'off'].includes(String(process.env.ASSISTANT_CONTEXTUAL_DEBUG_LOGS ?? '1').trim().toLowerCase());
const ASSISTANT_PROVIDER = String(process.env.ASSISTANT_PROVIDER || 'openai').trim().toLowerCase();
const OFFLINE_CACHE_DIR = path.resolve(process.env.OFFLINE_CACHE_DIR || path.join(__dirname, '.offline-cache'));
const HTTPS_PORT = Math.max(1, Number(process.env.HTTPS_PORT || 4443));
// Adresse sans port (https://outils.house-store.com) : HTTPS aussi sur 443, et 80 qui y redirige.
// Actif sur le serveur central seulement (--service-backend) ; STANDARD_PORTS=1 ou 0 pour forcer.
const STANDARD_PORTS = String(process.env.STANDARD_PORTS ?? '').trim()
  ? !['0', 'false', 'no', 'off'].includes(String(process.env.STANDARD_PORTS).trim().toLowerCase())
  : process.argv.includes('--service-backend');
const HTTPS_ENABLED = !['0', 'false', 'no', 'off'].includes(String(process.env.HTTPS_ENABLED ?? '1').trim().toLowerCase());
const HTTPS_CERT_PATH = path.resolve(process.env.HTTPS_CERT_PATH || path.join(OFFLINE_CACHE_DIR, 'tls', 'hubmarketing-local.crt'));
const HTTPS_KEY_PATH = path.resolve(process.env.HTTPS_KEY_PATH || path.join(OFFLINE_CACHE_DIR, 'tls', 'hubmarketing-local.key'));
const resolveWebDistPaths = () => {
  const resourcesLikeRoot = path.resolve(__dirname, '..', '..');
  const candidates = [
    process.env.WEB_DIST_DIR || '',
    path.resolve(__dirname, '..', 'dist'),
    path.join(resourcesLikeRoot, 'app.asar', 'dist'),
    path.join(resourcesLikeRoot, 'app.asar.unpacked', 'dist'),
    path.join(resourcesLikeRoot, 'dist'),
  ];
  if (process?.resourcesPath) {
    candidates.push(
      path.join(process.resourcesPath, 'app.asar', 'dist'),
      path.join(process.resourcesPath, 'app.asar.unpacked', 'dist'),
      path.join(process.resourcesPath, 'dist')
    );
  }
  const seen = new Set();
  for (const raw of candidates) {
    const value = String(raw || '').trim();
    if (!value) continue;
    const dir = path.resolve(value);
    const key = process.platform === 'win32' ? dir.toLowerCase() : dir;
    if (seen.has(key)) continue;
    seen.add(key);
    const indexPath = path.join(dir, 'index.html');
    if (fs.existsSync(indexPath)) {
      return { dir, indexPath };
    }
  }
  const fallbackDir = path.resolve(__dirname, '..', 'dist');
  return {
    dir: fallbackDir,
    indexPath: path.join(fallbackDir, 'index.html'),
  };
};
const webDistPaths = resolveWebDistPaths();
const WEB_DIST_DIR = webDistPaths.dir;
const WEB_DIST_INDEX = webDistPaths.indexPath;
const WEB_DIST_AVAILABLE = fs.existsSync(WEB_DIST_INDEX);

const WEB_STATIC_CONTENT_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.htm': 'text/html; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.crt': 'application/x-x509-ca-cert',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

const resolveWebAssetContentType = (filePath = '') => {
  const ext = String(path.extname(String(filePath || '')).toLowerCase());
  return WEB_STATIC_CONTENT_TYPES[ext] || 'application/octet-stream';
};

const safeResolveWebDistFile = (relativePath = '') => {
  const rel = String(relativePath || '').replace(/^\/+/, '').trim();
  if (!rel) return null;
  const targetPath = path.resolve(WEB_DIST_DIR, rel);
  const rootPrefix = WEB_DIST_DIR.endsWith(path.sep) ? WEB_DIST_DIR : `${WEB_DIST_DIR}${path.sep}`;
  if (targetPath !== WEB_DIST_DIR && !targetPath.startsWith(rootPrefix)) return null;
  return targetPath;
};

const sendWebDistFile = (res, absoluteFilePath, { cache = false } = {}) => {
  fs.readFile(absoluteFilePath, (error, payload) => {
    if (error) {
      const code = String(error.code || '').toUpperCase();
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        return res.status(404).send('Not found');
      }
      return res.status(500).json({
        ok: false,
        code: 'WEB_ASSET_READ_FAILED',
        message: error.message || 'Impossible de lire la ressource web.',
      });
    }
    res.setHeader('Content-Type', resolveWebAssetContentType(absoluteFilePath));
    res.setHeader('Cache-Control', cache ? 'public, max-age=3600' : 'no-store');
    return res.status(200).send(payload);
  });
};
const PHOTOSHOP_CONNECTOR_DIR = path.join(OFFLINE_CACHE_DIR, 'photoshop-connector');
const OFFLINE_DB_PATH = path.join(OFFLINE_CACHE_DIR, 'hubmarketing-offline.sqlite');
const OFFLINE_IMAGES_DIR = path.join(OFFLINE_CACHE_DIR, 'images');
const ASSISTANT_CONFIG_PATH = path.join(OFFLINE_CACHE_DIR, 'assistant-config.json');
const SALES_SEGMENTS_CONFIG_PATH = path.join(OFFLINE_CACHE_DIR, 'sales-segments-config.json');
const SAGE_DEV_CONFIG_PATH = path.join(OFFLINE_CACHE_DIR, 'sage-dev-config.json');
const EMAIL_REPORT_CONFIG_PATH = path.join(OFFLINE_CACHE_DIR, 'email-report-config.json');
const EMAIL_REPORT_STATE_PATH = path.join(OFFLINE_CACHE_DIR, 'email-report-state.json');
const EMAIL_REPORT_ATTACHMENTS_DIR = path.join(OFFLINE_CACHE_DIR, 'email-report-attachments');
const UPDATE_CONFIG_PATH = path.join(OFFLINE_CACHE_DIR, 'update-config.json');
const UPDATE_FALLBACK_LOCAL_DIR = path.resolve(__dirname, '..', '..', 'updates');
const UPDATE_DIR_CANDIDATES = process.platform === 'win32'
  ? [
      String(process.env.UPDATE_DIR || '').trim(),
      'N:\\IT\\Updates',
      'I:\\AMATSOEKIR\\IT\\Updates',
      'I:\\AMATSOEKIR\\IT',
      UPDATE_FALLBACK_LOCAL_DIR,
    ]
  : [String(process.env.UPDATE_DIR || '').trim(), UPDATE_FALLBACK_LOCAL_DIR];
const pickInitialUpdateDir = () => {
  for (const candidateRaw of UPDATE_DIR_CANDIDATES) {
    const candidate = String(candidateRaw || '').trim();
    if (!candidate) continue;
    const resolved = path.resolve(candidate);
    try {
      if (fs.existsSync(resolved)) return resolved;
    } catch {}
  }
  return path.resolve(UPDATE_FALLBACK_LOCAL_DIR);
};
const DEFAULT_UPDATE_DIR = pickInitialUpdateDir();
let updateDirRuntime = DEFAULT_UPDATE_DIR;
const UPDATE_DIR = DEFAULT_UPDATE_DIR; // fallback default (runtime path can change)
const UPDATE_MANIFEST_PATH = path.join(DEFAULT_UPDATE_DIR, 'update-manifest.json');
const UPDATE_PROGRESS_PATH = path.join(DEFAULT_UPDATE_DIR, 'update-progress.json');
const UPDATE_BUILD_PROGRESS_PATH = path.join(OFFLINE_CACHE_DIR, 'update-build-progress.json');
const UPDATE_BUILD_LOG_PATH = path.resolve(__dirname, '..', '..', 'logs', 'build-desktop-installers.log');
const UPDATE_SETUP_PREFIX = 'House Insight Setup';
const LOG_ROOT_DIR = path.resolve(process.env.LOG_ROOT_DIR || path.join(OFFLINE_CACHE_DIR, 'logs'));
const OPERATIONS_LOG_DIR = path.join(LOG_ROOT_DIR, 'operations');
const AUTH_LOG_PATH = path.join(LOG_ROOT_DIR, 'auth-errors.log');
const logAuthError = (context = '', error = null) => {
  try {
    fs.mkdirSync(LOG_ROOT_DIR, { recursive: true });
    const line = `[${new Date().toISOString()}] ${context}: ${error?.stack || error?.message || error}\n`;
    fs.appendFileSync(AUTH_LOG_PATH, line, 'utf8');
  } catch {}
};
const CRASH_LOG_PATH = path.join(LOG_ROOT_DIR, 'crash.log');
const logCrash = (context = '', error = null) => {
  try {
    fs.mkdirSync(LOG_ROOT_DIR, { recursive: true });
    const line = `[${new Date().toISOString()}] ${context}: ${error?.stack || error?.message || error}\n`;
    fs.appendFileSync(CRASH_LOG_PATH, line, 'utf8');
  } catch {}
};
process.on('uncaughtException', (error) => {
  console.error('[crash] uncaughtException:', error);
  logCrash('uncaughtException', error);
  process.exit(1);
});
process.on('unhandledRejection', (reason) => {
  console.error('[crash] unhandledRejection:', reason);
  logCrash('unhandledRejection', reason);
});
// Journal des blocages : un fil séparé attend un battement du serveur chaque seconde. Quand la boucle
// principale ne répond plus, il note depuis quand et les requêtes en cours (API/blocages.log).
const FREEZE_WORKER = `
const { parentPort, workerData } = require('node:worker_threads');
const fs = require('node:fs');
const open = new Map();
let last = Date.now();
let frozenSince = 0;
const write = (text) => { try { fs.appendFileSync(workerData.file, '[' + new Date().toISOString() + '] ' + text + '\\n'); } catch {} };
parentPort.on('message', (m) => {
  if (m.t === 'start') open.set(m.id, { route: m.route, at: Date.now() });
  else if (m.t === 'end') open.delete(m.id);
  else {
    if (frozenSince) write('FIN du blocage après ' + Math.round((Date.now() - frozenSince) / 1000) + ' s');
    frozenSince = 0;
    last = Date.now();
  }
});
setInterval(() => {
  if (frozenSince || Date.now() - last < workerData.limitMs) return;
  frozenSince = last;
  const list = [...open.values()].map((r) => r.route + ' (' + Math.round((Date.now() - r.at) / 1000) + ' s)');
  write('BLOCAGE : serveur muet depuis ' + Math.round((Date.now() - last) / 1000) + ' s, ' + list.length + ' requête(s) en cours : ' + (list.join(', ') || 'aucune (tâche de fond)'));
}, 1000);
`;
let freezeWorker = null;
try {
  fs.mkdirSync(LOG_ROOT_DIR, { recursive: true });
  freezeWorker = new Worker(FREEZE_WORKER, { eval: true, workerData: { file: path.join(LOG_ROOT_DIR, 'blocages.log'), limitMs: 8000 } });
  freezeWorker.on('error', (error) => { logCrash('freezeWorker', error); freezeWorker = null; });
  freezeWorker.unref();
  setInterval(() => freezeWorker?.postMessage({ t: 'beat' }), 1000).unref();
} catch (error) {
  logCrash('freezeWorker', error);
}
let freezeRequestId = 0;
app.use((req, res, next) => {
  const id = ++freezeRequestId;
  // Chemin sans paramètres : aucun jeton ni donnée saisie dans le journal.
  freezeWorker?.postMessage({ t: 'start', id, route: `${req.method} ${req.path}` });
  res.once('close', () => freezeWorker?.postMessage({ t: 'end', id }));
  next();
});
const DRIVE_UNC_CACHE = new Map();
const resolveDriveUncRoot = (driveLetter = '') => {
  const drive = String(driveLetter || '').trim().slice(0, 1).toUpperCase();
  if (!/^[A-Z]$/.test(drive)) return '';
  if (DRIVE_UNC_CACHE.has(drive)) return DRIVE_UNC_CACHE.get(drive) || '';
  try {
    const output = String(execSync(`cmd /c net use ${drive}:`, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
    }) || '');
    const lines = output.split(/\r?\n/);
    const unc = lines
      .map((line) => {
        const idx = line.indexOf('\\\\');
        return idx >= 0 ? line.slice(idx).trim() : '';
      })
      .find((value) => value.startsWith('\\\\')) || '';
    DRIVE_UNC_CACHE.set(drive, unc);
    return unc;
  } catch {
    DRIVE_UNC_CACHE.set(drive, '');
    return '';
  }
};
const resolveExistingManifestPath = (requestedPath = '') => {
  const requested = String(requestedPath || '').trim();
  const runtimeDir = getUpdateDirRuntime();
  const runtimeManifest = getUpdateManifestPath(runtimeDir);
  const candidates = [];
  if (requested) candidates.push(requested);
  candidates.push(runtimeManifest, UPDATE_MANIFEST_PATH);
  if (process.platform === 'win32' && requested) {
    const m = requested.match(/^([A-Za-z]):[\\/](.*)$/);
    if (m) {
      const drive = String(m[1] || '').toUpperCase();
      const tail = String(m[2] || '').replace(/[\\/]+/g, '\\');
      const uncRoot = resolveDriveUncRoot(drive);
      if (uncRoot) candidates.push(path.join(uncRoot, tail));
    }
  }
  const uniq = [...new Set(candidates.map((p) => path.resolve(p)))];
  return uniq.find((p) => fs.existsSync(p)) || '';
};
const resolvePreferredUpdateSource = () => {
  const buildProgress = readUpdateBuildProgress();
  const buildStatus = String(buildProgress?.status || '').trim().toLowerCase();
  const buildManifestPath = String(buildProgress?.manifestPath || '').trim();
  const buildSetupPath = String(buildProgress?.setupPath || '').trim();
  const buildSetupVersion = String(buildProgress?.setupVersion || '').trim();
  const buildUpdatesDir = sanitizeUpdateDirValue(buildProgress?.updatesDir || '') || getUpdateDirRuntime();
  const buildLooksPublished = (buildStatus === 'completed' || !!buildSetupVersion || !!buildSetupPath) && !!buildManifestPath;
  if (buildLooksPublished) {
    let resolvedBuildManifestPath = '';
    try {
      resolvedBuildManifestPath = fs.existsSync(buildManifestPath) ? buildManifestPath : '';
    } catch {
      resolvedBuildManifestPath = '';
    }
    return {
      updatesDir: buildUpdatesDir,
      manifestPath: resolvedBuildManifestPath || buildManifestPath,
      manifestResolved: !!resolvedBuildManifestPath,
      setupPath: buildSetupPath,
      setupVersion: buildSetupVersion,
      source: 'build-progress',
      progress: buildProgress,
    };
  }
  const runtimeDir = getUpdateDirRuntime();
  const runtimeManifestPath = getUpdateManifestPath(runtimeDir);
  const resolvedRuntimeManifestPath = resolveExistingManifestPath(runtimeManifestPath);
  return {
    updatesDir: runtimeDir,
    manifestPath: resolvedRuntimeManifestPath || runtimeManifestPath,
    manifestResolved: !!resolvedRuntimeManifestPath,
    setupPath: '',
    setupVersion: '',
    source: 'runtime',
    progress: buildProgress,
  };
};
const ACCESS_CONTROL_CONFIG_PATH = path.join(OFFLINE_CACHE_DIR, 'access-control.json');
const VPN_CONFIG_PATH = path.join(OFFLINE_CACHE_DIR, 'vpn-config.json');
const VPN_RUNTIME_AUTH_FILE_PATH = path.join(OFFLINE_CACHE_DIR, 'vpn-auth-runtime.txt');
const ACCESS_CONTROL_SECRET_ENV = String(process.env.ACCESS_CONTROL_SECRET || '').trim();
const ACCESS_CONTROL_TOKEN_TTL_HOURS = Math.max(1, Math.min(48, Number(process.env.ACCESS_CONTROL_TOKEN_TTL_HOURS || 12)));
const SUPERVISOR_PROXY_BASES = String(process.env.SUPERVISOR_BASES || 'http://127.0.0.1:4011,http://127.0.0.1:4010')
  .split(',')
  .map((v) => String(v || '').trim().replace(/\/+$/, ''))
  .filter(Boolean);
const VPN_CONNECT_TIMEOUT_MS = Math.max(6_000, Number(process.env.VPN_CONNECT_TIMEOUT_MS || 15_000));
const DEFAULT_COPY_PROMPT_TEMPLATE = [
  'Génère un récapitulatif court (max 300 caractères) et une description longue (max 1200 caractères) pour une fiche produit PrestaShop.',
  'Retourne UNIQUEMENT un JSON valide avec les clés: recap, description.',
  'Aucun texte supplémentaire, pas de Markdown.',
  'Ne jamais mentionner le fournisseur.',
  'Ne jamais mentionner le prix.',
  'Nom: {{name}}',
  'Catégorie: {{category}}',
  'Dimensions: {{dimensions}}',
  'Poids: {{weight}}',
  'Variantes: {{variants}}',
].join('\n');
let assistantProviderRuntime = ASSISTANT_PROVIDER || 'openai';
let assistantApiKeyRuntime = '';
let assistantModelRuntime = '';
let assistantBaseUrlRuntime = '';
let assistantCopyPromptTemplateRuntime = DEFAULT_COPY_PROMPT_TEMPLATE;
let vpnProc = null;
let vpnStartedAt = null;
let vpnLastError = '';
let vpnLogTail = [];
let vpnExternalProbe = { at: 0, running: false };
const resolveDefaultReportTimeZone = () => {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return String(tz || '').trim() || 'Pacific/Noumea';
  } catch {
    return 'Pacific/Noumea';
  }
};
const DEFAULT_EMAIL_REPORT_CONFIG = {
  enabled: false,
  smtp: {
    host: '',
    port: 587,
    secure: false,
    user: '',
    pass: '',
    rejectUnauthorized: false,
  },
  from: '',
  senderName: 'HOUSE',
  recipients: [],
  schedule: {
    enabled: false,
    times: ['18:30'],
    timezone: resolveDefaultReportTimeZone(),
  },
  remarks: '',
  ecartCaisse: '',
  template: {
    subject: '',
    text: '',
    html: '',
  },
};
let emailReportConfigRuntime = { ...DEFAULT_EMAIL_REPORT_CONFIG };
let emailReportStateRuntime = { sentKeys: {}, lastSentAt: '', lastError: '' };
let emailReportSchedulerTimer = null;

const DEFAULT_SAGE_CONNECTION_STRING =
  process.env.SAGE_CONNECTION_STRING ||
  'Driver={SQL Server};Server=SRV-SAGE\\SAGE;Database=House;Trusted_Connection=Yes;';
const DEV_MODE_ENABLED = String(process.env.NODE_ENV || '').trim().toLowerCase() !== 'production';
const SAGE_DEV_SELECTOR_ENABLED = !isSageConnectorEnabled() && !['0', 'false', 'no', 'off'].includes(String(
  process.env.SAGE_DEV_DB_SELECTOR_ENABLED ?? (DEV_MODE_ENABLED ? '1' : '0')
).trim().toLowerCase());
const parseJson = (raw, fallback = null) => {
  try {
    return JSON.parse(String(raw || ''));
  } catch {
    return fallback;
  }
};
// Helpers de nom de base / chaîne de connexion : voir modules/sage-pool.js.
const parseSageDevPresetDatabases = () => {
  const raw = String(process.env.SAGE_DEV_DB_PRESETS || process.env.SAGE_DEV_DATABASES || '').trim();
  const json = raw.startsWith('[') ? parseJson(raw, []) : null;
  const values = Array.isArray(json)
    ? json
    : raw.split(/[,\r\n;]+/).map((value) => String(value || '').trim()).filter(Boolean);
  const seen = new Set();
  return values
    .map((entry) => {
      if (entry && typeof entry === 'object') {
        const label = String(entry.label || entry.name || entry.database || '').trim();
        const database = sanitizeSageDatabaseName(entry.database || entry.name || entry.label || '');
        if (!database) return null;
        return { label: label || database, database };
      }
      const text = String(entry || '').trim();
      if (!text) return null;
      const [labelRaw, databaseRaw] = text.includes('|') ? text.split('|') : [text, text];
      const database = sanitizeSageDatabaseName(databaseRaw);
      if (!database) return null;
      return {
        label: String(labelRaw || database).trim() || database,
        database,
      };
    })
    .filter(Boolean)
    .filter((entry) => {
      const key = entry.database.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
};
const DEFAULT_SAGE_DATABASE = sanitizeSageDatabaseName(resolveConnectionStringDatabase(DEFAULT_SAGE_CONNECTION_STRING));
const SAGE_DEV_PRESET_DATABASES = parseSageDevPresetDatabases();
// Autres bases Sage proposées à l'administrateur pour sa session (consultation), en plus de la base par défaut.
const SAGE_ADMIN_DATABASES = parseAdminDatabases(process.env.SAGE_ADMIN_DATABASES)
  .filter((db) => db.toLowerCase() !== DEFAULT_SAGE_DATABASE.toLowerCase());
const SAGE_DEV_DB_DISCOVERY_INCLUDE = parseStringListCsv(
  process.env.SAGE_DEV_DB_DISCOVERY_INCLUDE,
  ['House', 'House-Test', 'House_Test', 'HOUSE-TEST']
);
const ensureSageDevPresetIncludes = (items = [], databaseName = '') => {
  const cleanDb = sanitizeSageDatabaseName(databaseName);
  if (!cleanDb) return [...items];
  if (items.some((entry) => String(entry?.database || '').trim().toLowerCase() === cleanDb.toLowerCase())) return [...items];
  return [...items, { label: cleanDb, database: cleanDb }];
};
const mergeSageDatabaseChoices = (...groups) => {
  const out = [];
  const seen = new Set();
  groups.flat().forEach((entry) => {
    const database = sanitizeSageDatabaseName(entry?.database || entry?.name || entry || '');
    if (!database) return;
    const key = database.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      label: String(entry?.label || entry?.name || database).trim() || database,
      database,
    });
  });
  return out;
};
const buildSageDatabaseCandidates = (databaseName = '') => {
  const cleanDb = sanitizeSageDatabaseName(databaseName);
  if (!cleanDb) return [];
  const variants = [
    cleanDb,
    cleanDb.replace(/-/g, '_'),
    cleanDb.replace(/_/g, '-'),
  ]
    .map((value) => sanitizeSageDatabaseName(value))
    .filter(Boolean);
  const out = [];
  const seen = new Set();
  variants.forEach((value) => {
    const key = value.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(value);
  });
  return out;
};
const readJsonFile = (filePath, fallback) => {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return parseJson(fs.readFileSync(filePath, 'utf8'), fallback);
  } catch {
    return fallback;
  }
};
const writeJsonFile = (filePath, payload) => {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
};
const readSageDevRuntimeConfig = () => {
  const saved = readJsonFile(SAGE_DEV_CONFIG_PATH, {}) || {};
  const selectedDatabase = sanitizeSageDatabaseName(saved?.selectedDatabase || DEFAULT_SAGE_DATABASE);
  return {
    selectedDatabase,
  };
};
let sageDevRuntimeConfig = readSageDevRuntimeConfig();
const getActiveSageConnectionString = () => {
  const selectedDatabase = SAGE_DEV_SELECTOR_ENABLED
    ? sanitizeSageDatabaseName(sageDevRuntimeConfig?.selectedDatabase || DEFAULT_SAGE_DATABASE)
    : '';
  return selectedDatabase
    ? replaceConnectionStringDatabase(DEFAULT_SAGE_CONNECTION_STRING, selectedDatabase)
    : DEFAULT_SAGE_CONNECTION_STRING;
};
const buildActiveDbConfig = () => ({
  connectionString: getActiveSageConnectionString(),
  connectionTimeout: SQL_CONNECT_TIMEOUT_MS,
  requestTimeout: SQL_REQUEST_TIMEOUT_MS,
  pool: {
    max: SQL_POOL_MAX,
    min: 0,
    idleTimeoutMillis: 30_000,
  },
  options: {
    trustedConnection: true,
    trustServerCertificate: true,
  },
});
let dbConfig = buildActiveDbConfig();
// Pools SQL Sage (principal, bases de session admin, HOUSE_REPORTING, synchro) : voir modules/sage-pool.js.
// Créés ici, avant les routeurs, pour que les appels déclenchés à leur construction trouvent les pools.
const {
  reportingEnabled: SAGE_REPORTING_ENABLED,
  reportingSyncEnabled: REPORTING_SYNC_ENABLED,
  buildScopedDbConfig,
  getScopedSagePool,
  getPool,
  closeSqlPool,
  runQuery,
  getReportingPool,
  runReportingQuery,
  getReportingSyncPool,
  runReportingSyncQuery,
} = createSagePools({
  getDbConfig: () => dbConfig,
  defaultConnectionString: DEFAULT_SAGE_CONNECTION_STRING,
  isConnectorEnabled: () => isSageConnectorEnabled(),
  globalDatabase: () => globalSageDatabase(),
  connectTimeoutMs: SQL_CONNECT_TIMEOUT_MS,
  requestTimeoutMs: SQL_REQUEST_TIMEOUT_MS,
  poolMax: SQL_POOL_MAX,
});

const TABLE_PRODUCTS = process.env.SAGE_TABLE_PRODUCTS || 'F_ARTICLE';
const TABLE_ART_COMPTA = process.env.SAGE_TABLE_ART_COMPTA || 'F_ARTCOMPTA';
const TABLE_FAM_COMPTA = process.env.SAGE_TABLE_FAM_COMPTA || 'F_FAMCOMPTA';
const TABLE_ART_SUPPLIERS = process.env.SAGE_TABLE_ART_SUPPLIERS || 'F_ARTFOURNISS';
const TABLE_SUPPLIERS = process.env.SAGE_TABLE_SUPPLIERS || 'F_COMPTET';
const TABLE_FAMILIES = process.env.SAGE_TABLE_FAMILIES || 'F_FAMILLE';
const SAGE_FAMILY_CODE_COLUMN = process.env.SAGE_FAMILY_CODE_COLUMN || 'FA_CodeFamille';
const SAGE_FAMILY_LABEL_COLUMN = process.env.SAGE_FAMILY_LABEL_COLUMN || 'FA_Intitule';
const TABLE_DEPOTS = process.env.SAGE_TABLE_DEPOTS || 'F_DEPOT';
const SAGE_DEPOT_CODE_COLUMN = process.env.SAGE_DEPOT_CODE_COLUMN || 'DE_No';
const SAGE_DEPOT_LABEL_COLUMN_CANDIDATES = parseStringListCsv(
  process.env.SAGE_DEPOT_LABEL_COLUMNS,
  ['DE_Intitule', 'DE_Design', 'DE_Libelle', 'DE_LibDepot', 'DE_Designation', 'DE_Nom', 'LIB_DEPOT']
);
const TABLE_STOCK = process.env.SAGE_TABLE_STOCK || 'F_STOCK';
const TABLE_ARTGAMME = process.env.SAGE_TABLE_ARTGAMME || 'F_ARTGAMME';
const TABLE_GAMSTOCK = process.env.SAGE_TABLE_GAMSTOCK || 'F_GAMSTOCK';
const VIEW_ARTGAMME_DETAILS = process.env.SAGE_VIEW_ARTGAMME_DETAILS || 'vw_ArticleGammeDetails';
const TABLE_SALES_LINES = process.env.SAGE_TABLE_SALES_LINES || 'F_DOCLIGNE';
const TABLE_DOC_HEADERS = process.env.SAGE_TABLE_DOC_HEADERS || 'F_DOCENTETE';
// Heure réelle du ticket de caisse (TA_Date/TA_Heure) : cbCreation sur les lignes/entêtes ne reflète
// que le moment où le ticket est transformé en facture (traitement groupé en fin/cours de journée),
// pas l'heure de vente. TA_Heure est un entier HHMMSS (ex: 171506 = 17:15:06).
const TABLE_TICKETS = process.env.SAGE_TABLE_TICKETS || 'F_TICKETARCHIVE';
const TABLE_TAXES = process.env.SAGE_TABLE_TAXES || 'F_TAXE';
const SAGE_SALES_FILTER = process.env.SAGE_SALES_FILTER || '(DO_Domaine = 0 AND DO_Type = 7)';
const SAGE_SALES_DATE_SQL = process.env.SAGE_SALES_DATE_SQL || 'DO_Date';
const TABLE_PAYMENTS = process.env.SAGE_TABLE_PAYMENTS || 'F_CREGLEMENT';
const SAGE_PAYMENTS_DATE_SQL = process.env.SAGE_PAYMENTS_DATE_SQL || 'RG_Date';
const SAGE_PAYMENTS_AMOUNT_SQL = process.env.SAGE_PAYMENTS_AMOUNT_SQL || 'RG_Montant';
// RG_Heure : entier HHMMSS (ex: 94900 = 09:49:00), même format que F_TICKETARCHIVE.TA_Heure.
const SAGE_PAYMENTS_TIME_SQL = process.env.SAGE_PAYMENTS_TIME_SQL || 'RG_Heure';
// Article Sage des cessions d'immobilisations : dans le CA facturé, mais hors activité du magasin.
const SAGE_DISPOSAL_REF = 'CESIMMO';
const SALES_MONTHS_DEFAULT = Math.max(1, Number(process.env.SALES_MONTHS_DEFAULT || 12));
// DO_Type = 7 = Facture/Avoir (vente clôturée). DO_Type = 6 = ticket de caisse déjà vendu mais pas
// encore clôturé/facturé (passe à 7 à la clôture de caisse) : vérifié le 08/09/2026, TOUTES les ventes
// du jour en cours sont en DO_Type=6 tant que la clôture n'a pas tourné (0 ligne en DO_Type=7 avant ça).
// Sans (6,7), le dashboard "En direct" afficherait 0 F toute la journée jusqu'à la clôture. Séparément,
// les Devis (DO_Type=0, préfixe "DE"), Bons de Commande (1, "BC") et Préparations de Livraison (2, "PL")
// doivent être exclus : les devis seuls totalisent ~130M F de lignes avec référence article valide.
// Les ventes issues de la saisie de caisse décentralisée sont stockées dans
// F_DOCLIGNE sous DO_Domaine=3 / DO_Type=30 avant leur transformation en
// documents de vente (DO_Domaine=0 / DO_Type=6,7). Elles doivent alimenter
// les mêmes KPI, sans inclure les commandes, livraisons ou devis.
const SAGE_SALES_TODAY_BASE_FILTER = process.env.SAGE_SALES_TODAY_BASE_FILTER || '((DO_Domaine = 0 AND DO_Type IN (6, 7)) OR (DO_Domaine = 3 AND DO_Type = 30))';
const SAGE_FAMILY_LABEL_CACHE_TTL_MS = Math.max(60_000, Number(process.env.SAGE_FAMILY_LABEL_CACHE_TTL_MS || 30 * 60 * 1000));
const SAGE_DEPOT_LABEL_CACHE_TTL_MS = Math.max(60_000, Number(process.env.SAGE_DEPOT_LABEL_CACHE_TTL_MS || 30 * 60 * 1000));
const quoteSqlIdentSimple = (v) => `[${String(v || '').replace(/]/g, ']]')}]`;

const buildSageProductsQuery = ({ limit = 1000, orderBy = 'AR_Ref DESC', whereSql = '' } = {}) => {
  const whereClause = whereSql ? `WHERE ${whereSql}` : '';
  return `
    SELECT TOP (${limit})
      p.*,
      af.CT_Num AS supplierCode,
      af.AF_RefFourniss AS supplierRef,
      ct.CT_Intitule AS supplierName,
      ct.CT_Sommeil AS supplierDormant,
      ac.ACP_ComptaCPT_Taxe1,
      ac.ACP_ComptaCPT_Taxe2,
      ac.ACP_ComptaCPT_Taxe3,
      fc.FCP_ComptaCPT_Taxe1,
      fc.FCP_ComptaCPT_Taxe2,
      fc.FCP_ComptaCPT_Taxe3,
      LTRIM(RTRIM(CAST(fam.${quoteSqlIdentSimple(SAGE_FAMILY_LABEL_COLUMN)} AS NVARCHAR(255)))) AS sageFamilyLabel
    FROM ${TABLE_PRODUCTS} p
    LEFT JOIN (
      SELECT AR_Ref, CT_Num, AF_RefFourniss
      FROM (
        SELECT
          AR_Ref,
          CT_Num,
          AF_RefFourniss,
          AF_Principal,
          ROW_NUMBER() OVER (PARTITION BY AR_Ref ORDER BY AF_Principal DESC, AF_PrixAch ASC, CT_Num ASC) AS rn
        FROM ${TABLE_ART_SUPPLIERS}
      ) s
      WHERE rn = 1
    ) af ON af.AR_Ref = p.AR_Ref
    LEFT JOIN ${TABLE_SUPPLIERS} ct
      ON ct.CT_Num = af.CT_Num
    LEFT JOIN (
      SELECT
        AR_Ref,
        MAX(NULLIF(LTRIM(RTRIM(ACP_ComptaCPT_Taxe1)), '')) AS ACP_ComptaCPT_Taxe1,
        MAX(NULLIF(LTRIM(RTRIM(ACP_ComptaCPT_Taxe2)), '')) AS ACP_ComptaCPT_Taxe2,
        MAX(NULLIF(LTRIM(RTRIM(ACP_ComptaCPT_Taxe3)), '')) AS ACP_ComptaCPT_Taxe3
      FROM ${TABLE_ART_COMPTA}
      WHERE ACP_Type = 0
      GROUP BY AR_Ref
    ) ac ON ac.AR_Ref = p.AR_Ref
    LEFT JOIN (
      SELECT
        FA_CodeFamille,
        MAX(NULLIF(LTRIM(RTRIM(FCP_ComptaCPT_Taxe1)), '')) AS FCP_ComptaCPT_Taxe1,
        MAX(NULLIF(LTRIM(RTRIM(FCP_ComptaCPT_Taxe2)), '')) AS FCP_ComptaCPT_Taxe2,
        MAX(NULLIF(LTRIM(RTRIM(FCP_ComptaCPT_Taxe3)), '')) AS FCP_ComptaCPT_Taxe3
      FROM ${TABLE_FAM_COMPTA}
      WHERE FCP_Type = 0
      GROUP BY FA_CodeFamille
    ) fc ON fc.FA_CodeFamille = p.FA_CodeFamille
    LEFT JOIN ${TABLE_FAMILIES} fam
      ON LTRIM(RTRIM(CAST(fam.${quoteSqlIdentSimple(SAGE_FAMILY_CODE_COLUMN)} AS NVARCHAR(64)))) = LTRIM(RTRIM(CAST(p.FA_CodeFamille AS NVARCHAR(64))))
    ${whereClause}
    ORDER BY ${orderBy}
  `;
};

function parseIntListCsv(raw, fallback = []) {
  const vals = String(raw ?? '')
    .split(',')
    .map(v => String(v ?? '').trim())
    .filter(v => v.length > 0)
    .map(v => Number(v))
    .filter(v => Number.isFinite(v))
    .map(v => Math.trunc(v));
  return vals.length ? [...new Set(vals)] : [...fallback];
}

function parseStringListCsv(raw, fallback = []) {
  const vals = String(raw ?? '')
    .split(',')
    .map(v => String(v ?? '').trim())
    .filter(v => v.length > 0);
  return vals.length ? [...new Set(vals)] : [...fallback];
}

const SAGE_DOC_TYPES_FACTURE_COMPTA = parseIntListCsv(
  process.env.SAGE_DOC_TYPES_FACTURE_COMPTA,
  [7]
);
const SAGE_DOC_TYPES_PREPA_LIVRAISON = parseIntListCsv(
  process.env.SAGE_DOC_TYPES_PREPA_LIVRAISON,
  [2]
);
const SAGE_DOC_TYPES_BON_COMMANDE = parseIntListCsv(
  process.env.SAGE_DOC_TYPES_BON_COMMANDE,
  [1]
);
const SAGE_DOC_TYPES_TICKET = parseIntListCsv(
  process.env.SAGE_DOC_TYPES_TICKET,
  [6]
);
const SAGE_PURCHASE_REQUEST_DOC_TYPES = parseIntListCsv(
  process.env.SAGE_PURCHASE_REQUEST_DOC_TYPES,
  [10]
);
const SAGE_PURCHASE_PREP_DOC_TYPES = parseIntListCsv(
  process.env.SAGE_PURCHASE_PREP_DOC_TYPES,
  [11]
);
const SAGE_PURCHASE_OPEN_DOC_TYPES = parseIntListCsv(
  process.env.SAGE_PURCHASE_OPEN_DOC_TYPES,
  [12]
);
const SAGE_PURCHASE_DELIVERY_DOC_TYPES = parseIntListCsv(
  process.env.SAGE_PURCHASE_DELIVERY_DOC_TYPES,
  [13]
);
const SAGE_PURCHASE_RETURN_DOC_TYPES = parseIntListCsv(
  process.env.SAGE_PURCHASE_RETURN_DOC_TYPES,
  [14]
);
const SAGE_PURCHASE_CREDIT_DOC_TYPES = parseIntListCsv(
  process.env.SAGE_PURCHASE_CREDIT_DOC_TYPES,
  [15]
);
const SAGE_PURCHASE_INVOICE_DOC_TYPES = parseIntListCsv(
  process.env.SAGE_PURCHASE_INVOICE_DOC_TYPES,
  [16, 17]
);
const SAGE_PURCHASE_WORKFLOW_DOC_TYPES = [...new Set([
  ...SAGE_PURCHASE_REQUEST_DOC_TYPES,
  ...SAGE_PURCHASE_PREP_DOC_TYPES,
  ...SAGE_PURCHASE_OPEN_DOC_TYPES,
  ...SAGE_PURCHASE_DELIVERY_DOC_TYPES,
  ...SAGE_PURCHASE_RETURN_DOC_TYPES,
  ...SAGE_PURCHASE_CREDIT_DOC_TYPES,
  ...SAGE_PURCHASE_INVOICE_DOC_TYPES,
].map(v => Math.trunc(Number(v))).filter(v => Number.isFinite(v)))];
const SAGE_DOC_TYPES_KPI = [...new Set([
  ...SAGE_DOC_TYPES_FACTURE_COMPTA,
  ...SAGE_DOC_TYPES_PREPA_LIVRAISON,
  ...SAGE_DOC_TYPES_BON_COMMANDE,
  ...SAGE_DOC_TYPES_TICKET,
].map(v => Math.trunc(Number(v))).filter(v => Number.isFinite(v)))];
const SAGE_DOC_TYPES_FACTURE_COMPTA_SET = new Set(SAGE_DOC_TYPES_FACTURE_COMPTA);
const SAGE_DOC_TYPES_PREPA_LIVRAISON_SET = new Set(SAGE_DOC_TYPES_PREPA_LIVRAISON);
const SAGE_DOC_TYPES_BON_COMMANDE_SET = new Set(SAGE_DOC_TYPES_BON_COMMANDE);
const SAGE_DOC_TYPES_TICKET_SET = new Set(SAGE_DOC_TYPES_TICKET);
const SAGE_PURCHASE_REQUEST_DOC_TYPES_SET = new Set(SAGE_PURCHASE_REQUEST_DOC_TYPES);
const SAGE_PURCHASE_PREP_DOC_TYPES_SET = new Set(SAGE_PURCHASE_PREP_DOC_TYPES);
const SAGE_PURCHASE_OPEN_DOC_TYPES_SET = new Set(SAGE_PURCHASE_OPEN_DOC_TYPES);
const SAGE_PURCHASE_DELIVERY_DOC_TYPES_SET = new Set(SAGE_PURCHASE_DELIVERY_DOC_TYPES);
const SAGE_PURCHASE_RETURN_DOC_TYPES_SET = new Set(SAGE_PURCHASE_RETURN_DOC_TYPES);
const SAGE_PURCHASE_CREDIT_DOC_TYPES_SET = new Set(SAGE_PURCHASE_CREDIT_DOC_TYPES);
const SAGE_PURCHASE_INVOICE_DOC_TYPES_SET = new Set(SAGE_PURCHASE_INVOICE_DOC_TYPES);
const toDocTypeInt = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : null;
};
const resolveSageDocTypeLabel = (value) => {
  const docType = toDocTypeInt(value);
  if (docType === null) return 'Type inconnu';
  if (SAGE_DOC_TYPES_FACTURE_COMPTA_SET.has(docType)) return 'Facture comptabilisée';
  if (SAGE_DOC_TYPES_PREPA_LIVRAISON_SET.has(docType)) return 'BL / Livraison';
  if (SAGE_DOC_TYPES_BON_COMMANDE_SET.has(docType)) return 'Bon de commande';
  if (SAGE_DOC_TYPES_TICKET_SET.has(docType)) return 'Ticket';
  return `Type ${docType}`;
};
const resolvePurchaseWorkflowTypeMeta = (value) => {
  const docType = toDocTypeInt(value);
  if (docType === null) return { key: 'unknown', label: 'Type inconnu' };
  if (SAGE_PURCHASE_REQUEST_DOC_TYPES_SET.has(docType)) return { key: 'request', label: 'Demande achat' };
  if (SAGE_PURCHASE_PREP_DOC_TYPES_SET.has(docType)) return { key: 'order', label: 'Prépa commande' };
  if (SAGE_PURCHASE_OPEN_DOC_TYPES_SET.has(docType)) return { key: 'purchase_order', label: 'Bon de commande achat' };
  if (SAGE_PURCHASE_DELIVERY_DOC_TYPES_SET.has(docType)) return { key: 'delivery', label: 'BL / Livraison' };
  if (SAGE_PURCHASE_RETURN_DOC_TYPES_SET.has(docType)) return { key: 'return', label: 'Retour achat' };
  if (SAGE_PURCHASE_CREDIT_DOC_TYPES_SET.has(docType)) return { key: 'credit', label: "Avoir achat" };
  if (SAGE_PURCHASE_INVOICE_DOC_TYPES_SET.has(docType)) return { key: 'purchase_invoice', label: 'Facture achat' };
  if (SAGE_DOC_TYPES_TICKET_SET.has(docType)) return { key: 'ticket', label: 'Ticket' };
  return { key: `type_${docType}`, label: resolveSageDocTypeLabel(docType) };
};
const normalizePurchasePieceDisplay = (piece = '', docType = null) => {
  const raw = String(piece || '').trim().toUpperCase();
  if (!raw) return '';
  const meta = resolvePurchaseWorkflowTypeMeta(docType);
  if (meta.key === 'purchase_order' && /^BC\d+$/i.test(raw)) return `FI${raw}`;
  return raw;
};
const normalizeCustomerRefToken = (value = '') => String(value || '').trim().toUpperCase();
const toIsoDateOnly = (value) => {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const shiftIsoDate = (isoDate, days = 0) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(isoDate || ''))) return '';
  const d = new Date(`${isoDate}T00:00:00`);
  if (Number.isNaN(d.getTime())) return '';
  d.setDate(d.getDate() + Number(days || 0));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const diffDaysBetween = (fromRaw, toRaw) => {
  const fromIso = toIsoDateOnly(fromRaw);
  const toIso = toIsoDateOnly(toRaw);
  if (!fromIso || !toIso) return null;
  const from = new Date(`${fromIso}T00:00:00`);
  const to = new Date(`${toIso}T00:00:00`);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) return null;
  const ms = to.getTime() - from.getTime();
  return Math.round(ms / 86400000);
};
const DEFAULT_PRO_CLIENT_MARKERS = [
  'FANC',
  'RSMA',
  'COMGEND',
  'APPEL D OFFRE',
  'APPEL OFFRE',
  'MARCHE PUBLIC',
];
const SAGE_PRO_CLIENT_CODES = parseStringListCsv(
  process.env.SAGE_PRO_CLIENT_CODES,
  []
);
const SAGE_PRO_CLIENT_KEYWORDS = parseStringListCsv(
  process.env.SAGE_PRO_CLIENT_KEYWORDS,
  DEFAULT_PRO_CLIENT_MARKERS
);
const normalizeMatchText = (value = '') => String(value || '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .toUpperCase()
  .replace(/[^A-Z0-9]+/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();
const normalizeCustomerRefLookupToken = (value = '') => normalizeMatchText(value).replace(/\s+/g, '');
const buildCustomerRefLookupSql = (alias = 'l') => {
  const a = String(alias || 'l').trim() || 'l';
  return `REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(
    UPPER(LTRIM(RTRIM(COALESCE(NULLIF(CAST(${a}.AC_RefClient AS NVARCHAR(255)), ''), NULLIF(CAST(${a}.DO_Ref AS NVARCHAR(255)), ''))))),
    ' ', ''), CHAR(9), ''), CHAR(10), ''), CHAR(13), ''), NCHAR(160), ''), '-', ''), '/', ''), '.', ''), CHAR(176), ''), CHAR(186), ''), NCHAR(176), ''), NCHAR(186), '')`;
};
const normalizeClientCode = (value = '') => normalizeMatchText(value).replace(/\s+/g, '');
const normalizeClientCodeList = (list = []) => {
  return [...new Set(
    (Array.isArray(list) ? list : [])
      .map(v => normalizeClientCode(v))
      .filter(Boolean)
  )];
};
let proClientCodesRuntime = normalizeClientCodeList(SAGE_PRO_CLIENT_CODES);
let proClientCodeSetRuntime = new Set(proClientCodesRuntime);
const PRO_CLIENT_KEYWORDS_NORMALIZED = [
  ...new Set(
    SAGE_PRO_CLIENT_KEYWORDS
      .map(v => normalizeMatchText(v))
      .filter(Boolean)
  ),
];
const parseProClientCodesInput = (raw) => {
  if (Array.isArray(raw)) return normalizeClientCodeList(raw);
  return normalizeClientCodeList(
    String(raw || '')
      .split(/[\r\n,;]+/)
      .map(v => String(v || '').trim())
      .filter(Boolean)
  );
};
const setProClientCodesRuntime = (raw) => {
  proClientCodesRuntime = parseProClientCodesInput(raw);
  proClientCodeSetRuntime = new Set(proClientCodesRuntime);
  return proClientCodesRuntime;
};

function isProfessionalCustomerMarker(fields = {}) {
  const customerCode = normalizeClientCode(fields.customerCode || fields.CT_Num || '');
  if (customerCode && proClientCodeSetRuntime.has(customerCode)) return true;
  // If at least one explicit client code is configured, keep segmentation strict:
  // only configured client codes are considered "pro".
  if (proClientCodeSetRuntime.size > 0) return false;
  const hay = normalizeMatchText([
    fields.customerCode,
    fields.customerName,
    fields.docRef,
    fields.customerRef,
  ].filter(Boolean).join(' '));
  if (!hay) return false;
  const wrapped = ` ${hay} `;
  return PRO_CLIENT_KEYWORDS_NORMALIZED.some((kw) => {
    if (!kw) return false;
    if (kw.includes(' ')) return wrapped.includes(` ${kw} `);
    return wrapped.includes(` ${kw} `);
  });
}

const PS_BASE_URL = (process.env.PS_BASE_URL || 'https://www.house-store.com/api').replace(/\/+$/, '');
const PRESTASHOP_STORE_BASE_URL = String(process.env.PS_STORE_BASE_URL || '').trim().replace(/\/+$/, '');
const PS_API_KEY = process.env.PS_API_KEY || '';
const PS_SHOP_ID = String(process.env.PS_SHOP_ID || '').trim();
const PS_DISABLE_SHOPS_ASSOC = ['1', 'true', 'yes', 'y', 'on'].includes(String(process.env.PS_DISABLE_SHOPS_ASSOC || '').trim().toLowerCase());
const PS_DEFAULT_CATEGORY_ID = Math.max(1, Number(process.env.PS_DEFAULT_CATEGORY_ID || 2));
const PS_DEFAULT_TAX_RULES_GROUP_ID = Math.max(1, Number(process.env.PS_DEFAULT_TAX_RULES_GROUP_ID || 1));
const parseTaxGroupRateOverrides = (raw = '') => {
  const out = {};
  String(raw || '')
    .split(/[;,]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .forEach((pair) => {
      const [rateRaw, groupRaw] = pair.split(':').map((v) => String(v || '').trim());
      const rate = Number(rateRaw.replace(',', '.'));
      const groupId = Number(groupRaw);
      if (!Number.isFinite(rate) || !Number.isFinite(groupId) || rate <= 0 || groupId <= 0) return;
      out[rate.toFixed(2)] = Math.round(groupId);
    });
  return out;
};
const PS_TAX_RULES_GROUP_BY_RATE = (() => {
  // Default TGC mapping (NC): 6% -> 7, 11% -> 42, 22% -> 43
  const defaults = { '6.00': 7, '11.00': 42, '22.00': 43 };
  const overrides = parseTaxGroupRateOverrides(process.env.PS_TAX_RULES_GROUP_BY_RATE || '');
  return { ...defaults, ...overrides };
})();
const PS_TAX_RATE_BY_RULES_GROUP = (() => {
  const out = {};
  Object.entries(PS_TAX_RULES_GROUP_BY_RATE || {}).forEach(([rateRaw, gidRaw]) => {
    const rate = Number(String(rateRaw || '').replace(',', '.'));
    const gid = Number(gidRaw);
    if (!Number.isFinite(rate) || !Number.isFinite(gid) || rate <= 0 || gid <= 0) return;
    const key = String(Math.round(gid));
    const normalizedRate = normalizeTaxRate(rate);
    if (normalizedRate > 0) out[key] = normalizedRate;
  });
  return out;
})();
const CORS_ALLOW_ALL = ['1', 'true', 'yes', 'y', 'on'].includes(String(process.env.CORS_ALLOW_ALL || '').trim().toLowerCase());
const CORS_ALLOW_PRIVATE_LAN = !['0', 'false', 'no', 'n', 'off'].includes(String(process.env.CORS_ALLOW_PRIVATE_LAN || '1').trim().toLowerCase());

const allowedOrigins = CORS_ORIGIN.split(',').map(s => s.trim()).filter(Boolean);
const isPrivateLanOrigin = (origin = '') => {
  try {
    const u = new URL(String(origin || ''));
    const h = String(u.hostname || '').trim().toLowerCase();
    if (!h) return false;
    if (h === 'localhost' || h === '127.0.0.1' || h === '::1') return true;
    if (!h.includes('.')) return true;
    if (h.endsWith('.intra') || h.endsWith('.local') || h.endsWith('.lan') || h.endsWith('.home.arpa')) return true;
    if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
    if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
    const m = h.match(/^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
    if (m) {
      const second = Number(m[1]);
      if (Number.isFinite(second) && second >= 16 && second <= 31) return true;
    }
    return false;
  } catch {
    return false;
  }
};
// Same-origin: the page was served by this server under the name in Host (e.g. outils.house-store.com).
const isSameOrigin = (origin = '', host = '') => {
  try {
    return !!host && new URL(String(origin)).host.toLowerCase() === String(host).toLowerCase();
  } catch {
    return false;
  }
};
const corsOptions = (req, callback) => {
  const origin = req.headers.origin;
  const allow = !origin
    || CORS_ALLOW_ALL || allowedOrigins.includes('*')
    || allowedOrigins.includes(origin)
    || isSameOrigin(origin, req.headers.host)
    || (CORS_ALLOW_PRIVATE_LAN && isPrivateLanOrigin(origin));
  if (!allow) return callback(new Error(`CORS blocked for origin: ${origin}`));
  return callback(null, { origin: true });
};
// CORS is only required for API routes; keep static web assets outside this middleware
// to avoid blocking same-origin browser module/style requests on intranet hostnames.
app.use('/api', cors(corsOptions));
// Limite étendue pour les routes nécessitant des images en base64 (analyse IA, détourage, QR…)
app.use('/api/template-gen', express.json({ limit: '25mb' }));
// Planche d'étiquettes envoyée à l'imprimante du compte : photos intégrées à la page.
app.use('/api/inventaire/labels/print-sheet', express.json({ limit: '40mb' }));
app.use(express.json({ limit: '3mb' }));
const resolveOperationScope = (route = '') => {
  if (route.startsWith('/api/prestashop/')) return 'prestashop';
  if (route.startsWith('/api/sage/promotions/')) return 'sage-promotion';
  if (route.startsWith('/api/system/email-report/')) return 'system-email';
  if (route.startsWith('/api/system/update/')) return 'system-update';
  return 'system';
};
app.use((req, res, next) => {
  const method = String(req.method || '').toUpperCase();
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) return next();
  const route = String(req.originalUrl || req.url || '');
  const shouldAudit = route.startsWith('/api/prestashop/')
    || route.startsWith('/api/sage/promotions/')
    || route.startsWith('/api/system/update/')
    || route.startsWith('/api/system/update/config')
    || route.startsWith('/api/system/email-report/');
  if (!shouldAudit) return next();
  const startedAt = Date.now();
  const originalJson = res.json.bind(res);
  res.json = (payload) => {
    let nextPayload = payload;
    try {
      const statusCode = Number(res.statusCode || 200);
      const payloadObj = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : null;
      const okFlag = payloadObj && Object.prototype.hasOwnProperty.call(payloadObj, 'ok') ? !!payloadObj.ok : statusCode < 400;
      const resultStatus = okFlag ? 'ok' : 'error';
      const summary = payloadObj
        ? {
            ok: !!payloadObj.ok,
            message: String(payloadObj.message || '').trim(),
            count: Number(payloadObj.count || 0),
            success: Number(payloadObj.success || payloadObj?.summary?.success || 0),
            failed: Number(payloadObj.failed || payloadObj?.summary?.failed || 0),
            unmatched: Number(payloadObj?.summary?.unmatched || 0),
          }
        : { ok: okFlag };
      const logEntry = appendOperationLog({
        scope: resolveOperationScope(route),
        action: route,
        status: resultStatus,
        method,
        route,
        durationMs: Date.now() - startedAt,
        message: String(payloadObj?.message || '').trim(),
        summary,
        request: req.body || {},
        response: payloadObj || payload,
      });
      if (payloadObj && !Object.prototype.hasOwnProperty.call(payloadObj, 'operationLog')) {
        nextPayload = {
          ...payloadObj,
          operationLog: {
            id: logEntry.id,
            url: logEntry.url,
            at: logEntry.at,
          },
        };
      }
    } catch {}
    return originalJson(nextPayload);
  };
  return next();
});

const ACCESS_CONTROL_DEFAULT = {
  webEnabled: true,
  authEnabled: true,
  lanUsernameOnly: true,
  requireVpnForWeb: false,
  sessionHours: ACCESS_CONTROL_TOKEN_TTL_HOURS,
  allowedUsers: [],
};

const normalizeUserName = (value = '') => String(value || '').trim().toLowerCase();
const resolveUserNameAliases = (value = '') => {
  const raw = normalizeUserName(value).replace(/\//g, '\\');
  if (!raw) return [];
  const aliases = new Set();
  const add = (v) => {
    const normalized = normalizeUserName(v).replace(/\//g, '\\');
    if (normalized) aliases.add(normalized);
  };
  add(raw);
  const host = normalizeUserName(os.hostname());
  const slashIdx = raw.lastIndexOf('\\');
  if (slashIdx >= 0 && slashIdx < raw.length - 1) {
    const prefix = raw.slice(0, slashIdx);
    const localPart = raw.slice(slashIdx + 1);
    add(localPart);
    if (prefix === '.' || prefix === 'localhost' || prefix === host) add(localPart);
  }
  const atIdx = raw.indexOf('@');
  if (atIdx > 0) add(raw.slice(0, atIdx));
  return [...aliases];
};
const resolveCanonicalUserName = (value = '') => {
  const aliases = resolveUserNameAliases(value);
  if (!aliases.length) return '';
  const local = aliases.find((v) => !/[\\@]/.test(String(v || '')));
  return local || aliases[0];
};
const buildWindowsLookupCandidates = (value = '') => {
  const aliases = resolveUserNameAliases(value);
  const out = new Set();
  aliases.forEach((v) => {
    const s = String(v || '').trim().replace(/\//g, '\\');
    if (!s) return;
    out.add(s);
    if (s.startsWith('.\\')) out.add(s.slice(2));
    const slashIdx = s.lastIndexOf('\\');
    if (slashIdx >= 0 && slashIdx < s.length - 1) {
      out.add(s.slice(slashIdx + 1));
    }
    const atIdx = s.indexOf('@');
    if (atIdx > 0) out.add(s.slice(0, atIdx));
  });
  return [...out];
};
const buildWindowsCredentialCandidates = (value = '') => {
  const raw = String(value || '').trim();
  const aliases = resolveUserNameAliases(value);
  const host = String(os.hostname() || '').trim();
  const out = new Set();
  if (raw) out.add(raw);
  aliases.forEach((v) => {
    const s = String(v || '').trim();
    if (!s) return;
    out.add(s);
    if (!/[\\@]/.test(s)) {
      out.add(`.\\${s}`);
      if (host) out.add(`${host}\\${s}`);
    }
  });
  return [...out];
};
const parseAllowedUsers = (value = []) => {
  if (Array.isArray(value)) {
    return [...new Set(value.map((v) => normalizeUserName(v)).filter(Boolean))];
  }
  return String(value || '')
    .split(/[\r\n,;]+/)
    .map((v) => normalizeUserName(v))
    .filter(Boolean)
    .filter((v, i, arr) => arr.indexOf(v) === i);
};
const normalizeSessionHours = (value = ACCESS_CONTROL_TOKEN_TTL_HOURS) => {
  const hours = Number(value);
  if (!Number.isFinite(hours)) return ACCESS_CONTROL_TOKEN_TTL_HOURS;
  return Math.max(1, Math.min(72, hours));
};
const sanitizeAccessControlConfig = (raw) => {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    webEnabled: src.webEnabled !== false,
    authEnabled: src.authEnabled !== false,
    lanUsernameOnly: src.lanUsernameOnly !== false,
    // Option VPN supprimée : l'accès web ne dépend plus jamais d'un tunnel VPN.
    requireVpnForWeb: false,
    sessionHours: normalizeSessionHours(src.sessionHours),
    allowedUsers: parseAllowedUsers(src.allowedUsers),
  };
};
const readJsonFileObjectSafe = (filePath) => {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    const raw = String(fs.readFileSync(filePath, 'utf8') || '');
    const cleaned = raw.replace(/^\uFEFF/, '').trim();
    if (!cleaned) return null;
    const parsed = JSON.parse(cleaned);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
};
const saveJsonFileSafe = (filePath, payload) => {
  try {
    ensureDir(path.dirname(filePath));
    fs.writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    return true;
  } catch {
    return false;
  }
};
const listLanIpv4Addresses = () => {
  const ifaces = os.networkInterfaces ? os.networkInterfaces() : {};
  const out = [];
  Object.values(ifaces || {}).forEach((list) => {
    (Array.isArray(list) ? list : []).forEach((item) => {
      const family = String(item?.family || '');
      const isV4 = family === 'IPv4' || family === '4';
      const address = String(item?.address || '').trim();
      if (!isV4 || !address || item?.internal) return;
      if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(address)) return;
      if (address.startsWith('169.254.')) return;
      out.push(address);
    });
  });
  return [...new Set(out)];
};
const buildSelfSignedCertNames = () => {
  const dnsSet = new Set();
  const ipSet = new Set();
  const addDns = (value = '') => {
    const v = String(value || '').trim();
    if (!v) return;
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(v)) return;
    if (v === '0.0.0.0') return;
    dnsSet.add(v);
  };
  const addIp = (value = '') => {
    const v = String(value || '').trim();
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(v)) return;
    ipSet.add(v);
  };
  addDns('localhost');
  addIp('127.0.0.1');
  addDns(os.hostname());
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(LISTEN_HOST)) addIp(LISTEN_HOST);
  else addDns(LISTEN_HOST);
  listLanIpv4Addresses().forEach(addIp);
  return { dns: [...dnsSet], ips: [...ipSet] };
};
const ensureHttpsCertificate = () => {
  const keyExists = fs.existsSync(HTTPS_KEY_PATH);
  const certExists = fs.existsSync(HTTPS_CERT_PATH);
  if (keyExists && certExists) {
    return {
      key: fs.readFileSync(HTTPS_KEY_PATH, 'utf8'),
      cert: fs.readFileSync(HTTPS_CERT_PATH, 'utf8'),
      generated: false,
    };
  }
  const names = buildSelfSignedCertNames();
  const altNames = [
    ...names.dns.map((value) => ({ type: 2, value })),
    ...names.ips.map((ip) => ({ type: 7, ip })),
  ];
  const attrs = [{ name: 'commonName', value: names.dns[0] || 'localhost' }];
  const pems = selfsigned.generate(attrs, {
    keySize: 2048,
    algorithm: 'sha256',
    days: 825,
    extensions: [{ name: 'subjectAltName', altNames }],
  });
  ensureDir(path.dirname(HTTPS_KEY_PATH));
  ensureDir(path.dirname(HTTPS_CERT_PATH));
  fs.writeFileSync(HTTPS_KEY_PATH, String(pems.private || ''), 'utf8');
  fs.writeFileSync(HTTPS_CERT_PATH, String(pems.cert || ''), 'utf8');
  return {
    key: String(pems.private || ''),
    cert: String(pems.cert || ''),
    generated: true,
  };
};
const httpsRuntimeState = {
  enabled: HTTPS_ENABLED,
  ready: false,
  port: HTTPS_PORT,
  keyPath: HTTPS_KEY_PATH,
  certPath: HTTPS_CERT_PATH,
  generated: false,
  error: '',
};
const resolvePreferredProtocol = (req = null) => {
  if (httpsRuntimeState.ready) return 'https';
  return String(req?.headers?.['x-forwarded-proto'] || '').toLowerCase() === 'https' ? 'https' : 'http';
};
const resolvePreferredAppPort = () => (httpsRuntimeState.ready ? HTTPS_PORT : PORT);
const parseExtraArgs = (value = '') => {
  const raw = String(value || '').trim();
  if (!raw) return [];
  const parts = raw.match(/(?:[^\s"]+|"[^"]*")+/g) || [];
  return parts
    .map((p) => String(p || '').trim())
    .filter(Boolean)
    .map((p) => (p.startsWith('"') && p.endsWith('"') ? p.slice(1, -1) : p));
};
const readWindowsGatewayIpv4Set = () => {
  if (process.platform !== 'win32') return new Set();
  try {
    const cmd = [
      "$rows = Get-NetIPConfiguration | Where-Object { $_.IPv4Address -and $_.IPv4DefaultGateway } | ForEach-Object { $_.IPv4Address.IPAddress };",
      "$rows | ConvertTo-Json -Compress",
    ].join(' ');
    const out = spawnSync('powershell.exe', ['-NoProfile', '-Command', cmd], { windowsHide: true, encoding: 'utf8' });
    if (Number(out?.status ?? 1) !== 0) return new Set();
    const raw = String(out?.stdout || '').trim();
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    const arr = Array.isArray(parsed) ? parsed : [parsed];
    const values = arr
      .map((v) => String(v || '').trim())
      .filter((v) => /^\d{1,3}(\.\d{1,3}){3}$/.test(v));
    return new Set(values);
  } catch {
    return new Set();
  }
};
const WINDOWS_SOPHOS_BIN_CANDIDATES = [
  'C:\\Program Files (x86)\\Sophos\\Connect\\GUI\\SophosConnect.exe',
  'C:\\Program Files\\Sophos\\Connect\\GUI\\SophosConnect.exe',
  'C:\\Program Files (x86)\\Sophos\\Connect\\GUI\\scgui.exe',
  'C:\\Program Files\\Sophos\\Connect\\GUI\\scgui.exe',
];
const WINDOWS_OPENVPN_BIN_CANDIDATES = [
  'C:\\Program Files\\OpenVPN\\bin\\openvpn.exe',
  'C:\\Program Files (x86)\\OpenVPN\\bin\\openvpn.exe',
];
const sanitizeVpnProvider = (value = '') => {
  const v = String(value || '').trim().toLowerCase();
  if (v === 'sophos' || v === 'sophos_connect' || v === 'sophosconnect') return 'sophos';
  if (v === 'custom') return 'custom';
  return 'openvpn';
};
const inferVpnProviderFromBin = (value = '') => {
  const v = String(value || '').trim().toLowerCase();
  if (!v) return '';
  if (v.includes('sophos') || v.includes('scgui')) return 'sophos';
  if (v.includes('openvpn')) return 'openvpn';
  return '';
};
const resolveDefaultVpnProvider = (rawProvider = '', appBinHint = '') => {
  if (String(rawProvider || '').trim()) return sanitizeVpnProvider(rawProvider);
  const inferred = inferVpnProviderFromBin(appBinHint);
  if (inferred) return inferred;
  if (process.platform === 'win32') {
    const sophosFound = WINDOWS_SOPHOS_BIN_CANDIDATES.some((p) => fs.existsSync(p));
    const openVpnFound = WINDOWS_OPENVPN_BIN_CANDIDATES.some((p) => fs.existsSync(p));
    if (sophosFound && !openVpnFound) return 'sophos';
  }
  return 'openvpn';
};
const defaultVpnProcessNamesByProvider = (provider = 'openvpn') => {
  if (provider === 'sophos') {
    return process.platform === 'win32'
      ? ['SophosConnect.exe', 'scgui.exe']
      : ['sophosconnect'];
  }
  if (provider === 'custom') return [];
  return process.platform === 'win32' ? ['openvpn.exe'] : ['openvpn'];
};
const normalizeProcessNames = (value = '') => String(value || '')
  .split(/[\r\n,;]+/)
  .map((v) => String(v || '').trim())
  .filter(Boolean)
  .filter((v, i, arr) => arr.indexOf(v) === i);
const sanitizeVpnConfig = (raw) => {
  const src = raw && typeof raw === 'object' ? raw : {};
  const provider = resolveDefaultVpnProvider(
    src.provider || process.env.VPN_PROVIDER || '',
    src.appBin || src.openVpnBin || process.env.VPN_APP_BIN || process.env.VPN_OPENVPN_BIN || ''
  );
  const defaultOpenVpnBin = process.platform === 'win32'
    ? (WINDOWS_OPENVPN_BIN_CANDIDATES.find((p) => fs.existsSync(p)) || WINDOWS_OPENVPN_BIN_CANDIDATES[0])
    : 'openvpn';
  const defaultSophosBin = process.platform === 'win32'
    ? (WINDOWS_SOPHOS_BIN_CANDIDATES.find((p) => fs.existsSync(p)) || WINDOWS_SOPHOS_BIN_CANDIDATES[0])
    : 'sophosconnect';
  const defaultBin = provider === 'sophos' ? defaultSophosBin : defaultOpenVpnBin;
  const appBinSource = provider === 'openvpn'
    ? (src.appBin || src.openVpnBin)
    : src.appBin;
  const appBinRaw = String(
    appBinSource
    || process.env.VPN_APP_BIN
    || process.env.VPN_OPENVPN_BIN
    || defaultBin
  ).trim();
  const processNamesRaw = String(
    src.processNamesRaw
    || src.processNames
    || process.env.VPN_PROCESS_NAMES
    || defaultVpnProcessNamesByProvider(provider).join(',')
  ).trim();
  const authUsername = String(src.authUsername || process.env.VPN_AUTH_USERNAME || '').trim();
  const authPassword = String(src.authPassword || process.env.VPN_AUTH_PASSWORD || '');
  return {
    enabled: src.enabled !== false,
    provider,
    appBin: appBinRaw,
    openVpnBin: provider === 'openvpn' ? appBinRaw : String(src.openVpnBin || ''),
    profilePath: String(src.profilePath || process.env.VPN_PROFILE_PATH || '').trim(),
    authFile: String(src.authFile || process.env.VPN_AUTH_FILE || '').trim(),
    authUsername,
    authPassword,
    extraArgsRaw: String(src.extraArgsRaw || process.env.VPN_EXTRA_ARGS || '').trim(),
    processNamesRaw,
    requireForWeb: ['1', 'true', 'yes', 'on', 'y'].includes(String(src.requireForWeb ?? process.env.VPN_REQUIRE_FOR_WEB ?? '0').trim().toLowerCase()),
  };
};
const cleanupVpnRuntimeAuthFile = () => {
  try {
    if (fs.existsSync(VPN_RUNTIME_AUTH_FILE_PATH)) fs.unlinkSync(VPN_RUNTIME_AUTH_FILE_PATH);
  } catch {}
};
const resolveOpenVpnAuthFile = ({ cfg, authUsername = '', authPassword = '' } = {}) => {
  const authFilePath = String(cfg?.authFile || '').trim();
  if (authFilePath) return authFilePath;
  const username = String(authUsername || cfg?.authUsername || '').trim();
  const password = String(authPassword || cfg?.authPassword || '');
  if (!username || !password) return '';
  try {
    ensureDir(path.dirname(VPN_RUNTIME_AUTH_FILE_PATH));
    fs.writeFileSync(VPN_RUNTIME_AUTH_FILE_PATH, `${username}\n${password}\n`, 'utf8');
    return VPN_RUNTIME_AUTH_FILE_PATH;
  } catch {
    return '';
  }
};
const resolveVpnExecutablePath = (cfg = vpnConfigRuntime) => {
  const binRaw = String(cfg?.appBin || '').trim();
  if (!binRaw) return '';
  if (/[\\/]/.test(binRaw)) return binRaw;
  if (process.platform !== 'win32') return binRaw;
  const where = spawnSync('where.exe', [binRaw], { windowsHide: true, encoding: 'utf8' });
  if (Number(where?.status ?? 1) === 0) {
    const first = String(where.stdout || '')
      .split(/\r?\n/)
      .map((v) => String(v || '').trim())
      .find(Boolean);
    if (first) return first;
  }
  const provider = sanitizeVpnProvider(cfg?.provider || 'openvpn');
  if (provider === 'sophos') {
    const exact = WINDOWS_SOPHOS_BIN_CANDIDATES.find((p) => fs.existsSync(p));
    if (exact) return exact;
    if (/sophos/i.test(binRaw)) {
      const fallback = WINDOWS_SOPHOS_BIN_CANDIDATES.find((p) => fs.existsSync(p));
      if (fallback) return fallback;
    }
    return binRaw;
  }
  if (provider === 'openvpn') {
    const exact = WINDOWS_OPENVPN_BIN_CANDIDATES.find((p) => fs.existsSync(p));
    if (exact) return exact;
  }
  return binRaw;
};
const isManagedVpnRunning = () => !!vpnProc && !vpnProc.killed;
const appendVpnLog = (chunk = '') => {
  const lines = String(chunk || '')
    .split(/\r?\n/)
    .map((l) => String(l || '').trim())
    .filter(Boolean);
  if (!lines.length) return;
  lines.forEach((line) => {
    vpnLogTail.push({
      at: new Date().toISOString(),
      line: line.slice(0, 500),
    });
  });
  if (vpnLogTail.length > 40) vpnLogTail = vpnLogTail.slice(vpnLogTail.length - 40);
};
const resolveVpnProcessNames = (cfg = vpnConfigRuntime) => {
  const provider = sanitizeVpnProvider(cfg?.provider || 'openvpn');
  const names = normalizeProcessNames(cfg?.processNamesRaw || '');
  if (names.length) return names;
  return defaultVpnProcessNamesByProvider(provider);
};
const detectWindowsProcessByName = (name = '') => {
  const processName = String(name || '').trim();
  if (!processName) return false;
  const out = spawnSync('tasklist.exe', ['/FI', `IMAGENAME eq ${processName}`], { windowsHide: true, encoding: 'utf8' });
  const txt = String(out?.stdout || '').toLowerCase();
  return Number(out?.status ?? 1) === 0 && txt.includes(processName.toLowerCase());
};
const detectExternalVpnRunning = (cfg = vpnConfigRuntime) => {
  const names = resolveVpnProcessNames(cfg);
  if (!names.length) return false;
  try {
    if (process.platform === 'win32') {
      return names.some((n) => detectWindowsProcessByName(n));
    }
    const pattern = names.map((n) => String(n || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    if (!pattern) return false;
    const out = spawnSync('sh', ['-lc', `pgrep -f "${pattern}" >/dev/null && echo RUNNING || echo STOPPED`], { encoding: 'utf8' });
    return String(out?.stdout || '').includes('RUNNING');
  } catch {
    return false;
  }
};
const probeExternalVpnRunning = (force = false) => {
  const now = Date.now();
  if (!force && now - Number(vpnExternalProbe.at || 0) < 4_000) {
    return !!vpnExternalProbe.running;
  }
  const running = detectExternalVpnRunning(vpnConfigRuntime);
  vpnExternalProbe = { at: now, running };
  return running;
};
let vpnConfigRuntime = sanitizeVpnConfig(readJsonFileObjectSafe(VPN_CONFIG_PATH));
const getVpnStatusPayload = (forceProbe = false) => {
  const managed = isManagedVpnRunning();
  const external = probeExternalVpnRunning(forceProbe);
  const running = managed || external;
  const hasRoutePermissionError = (vpnLogTail || []).some((it) => {
    const line = String(it?.line || '').toLowerCase();
    return line.includes('route addition failed')
      || line.includes('access is denied')
      || line.includes('access denied')
      || line.includes('status=5')
      || line.includes('refus');
  });
  return {
    ok: true,
    running,
    managed,
    external,
    degraded: hasRoutePermissionError,
    pid: vpnProc?.pid || null,
    startedAt: vpnStartedAt ? vpnStartedAt.toISOString() : null,
    uptimeSec: vpnStartedAt ? Math.max(0, Math.floor((Date.now() - vpnStartedAt.getTime()) / 1000)) : 0,
    lastError: vpnLastError || '',
    warning: hasRoutePermissionError ? 'Tunnel actif mais routes VPN refusées (droits admin requis).' : '',
    logs: vpnLogTail.slice(-20),
    config: {
      ...vpnConfigRuntime,
      provider: vpnConfigRuntime.provider || 'openvpn',
      appBin: vpnConfigRuntime.appBin || vpnConfigRuntime.openVpnBin || '',
      authFile: vpnConfigRuntime.authFile ? '***' : '',
      authFileConfigured: !!vpnConfigRuntime.authFile,
      authUsername: vpnConfigRuntime.authUsername || '',
      authPassword: '',
      authPasswordConfigured: !!vpnConfigRuntime.authPassword,
    },
  };
};
const startVpnProcess = (options = {}) => {
  if (isManagedVpnRunning()) return { ok: true, message: 'VPN déjà connecté (géré).' };
  const cfg = sanitizeVpnConfig(vpnConfigRuntime);
  vpnConfigRuntime = cfg;
  cleanupVpnRuntimeAuthFile();
  const runtimeAuthUsername = String(options?.authUsername || '').trim();
  const runtimeAuthPassword = String(options?.authPassword || '');
  const authFileFromPayload = String(options?.authFile || '').trim();
  if (!cfg.enabled) return { ok: false, message: 'VPN désactivé dans la configuration.' };
  if (!cfg.appBin) return { ok: false, message: 'Exécutable VPN non configuré.' };
  const resolvedAppBin = resolveVpnExecutablePath(cfg);
  const hasPathHint = /[\\/]/.test(resolvedAppBin);
  if (hasPathHint && !fs.existsSync(resolvedAppBin)) return { ok: false, message: `Exécutable VPN introuvable: ${resolvedAppBin}` };
  let effectiveAuthFile = authFileFromPayload || resolveOpenVpnAuthFile({ cfg, authUsername: runtimeAuthUsername, authPassword: runtimeAuthPassword });
  if (cfg.provider === 'openvpn') {
    if (!cfg.profilePath) return { ok: false, message: 'Profil OpenVPN (.ovpn) non configuré.' };
    if (!fs.existsSync(cfg.profilePath)) return { ok: false, message: `Profil introuvable: ${cfg.profilePath}` };
    if (effectiveAuthFile && !fs.existsSync(effectiveAuthFile)) return { ok: false, message: `Fichier auth introuvable: ${effectiveAuthFile}` };
    if (!effectiveAuthFile) {
      appendVpnLog('WARN: Aucun fichier auth-user-pass fourni (OpenVPN pourra échouer avec auth-user-pass).');
    }
  }

  const extraArgs = parseExtraArgs(cfg.extraArgsRaw);
  const args = [];
  if (cfg.provider === 'openvpn') {
    args.push('--config', cfg.profilePath);
    if (effectiveAuthFile) args.push('--auth-user-pass', effectiveAuthFile);
    args.push(...extraArgs);
    args.push('--verb', '3');
  } else if (cfg.provider === 'sophos') {
    args.push(...extraArgs);
    if (cfg.profilePath) args.push(cfg.profilePath);
  } else {
    args.push(...extraArgs);
    if (cfg.profilePath) args.push(cfg.profilePath);
  }

  const workingDir = cfg.profilePath ? (path.dirname(cfg.profilePath) || __dirname) : __dirname;
  try {
    const child = spawn(resolvedAppBin, args, {
      cwd: workingDir,
      windowsHide: cfg.provider === 'sophos' ? false : true,
      detached: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env },
    });
    vpnProc = child;
    vpnStartedAt = new Date();
    vpnLastError = '';
    appendVpnLog(`VPN start requested via ${cfg.provider} (${resolvedAppBin})`);
    child.stdout?.on('data', (chunk) => appendVpnLog(chunk));
    child.stderr?.on('data', (chunk) => appendVpnLog(chunk));
    child.on('error', (error) => {
      vpnLastError = error?.message || 'Erreur VPN';
      appendVpnLog(`ERROR: ${vpnLastError}`);
    });
    child.on('exit', (code, signal) => {
      appendVpnLog(`VPN exited (code=${code ?? 'null'}, signal=${signal || 'none'})`);
      vpnProc = null;
      vpnStartedAt = null;
    });
    if (cfg.provider === 'sophos') {
      return {
        ok: true,
        message: 'Sophos Connect lancé. Finalisez la connexion dans la fenêtre Sophos si nécessaire.',
        pid: child.pid || null,
      };
    }
    return { ok: true, message: 'Connexion VPN lancée.', pid: child.pid || null };
  } catch (error) {
    vpnLastError = error?.message || 'Erreur démarrage VPN';
    appendVpnLog(`ERROR: ${vpnLastError}`);
    return { ok: false, message: vpnLastError };
  }
};
const stopExternalVpnProcesses = (cfg = vpnConfigRuntime) => {
  if (process.platform !== 'win32') return 0;
  const names = resolveVpnProcessNames(cfg);
  let killed = 0;
  names.forEach((name) => {
    const processName = String(name || '').trim();
    if (!processName) return;
    const out = spawnSync('taskkill.exe', ['/F', '/IM', processName], { windowsHide: true, encoding: 'utf8' });
    if (Number(out?.status ?? 1) === 0) killed += 1;
  });
  return killed;
};
const stopVpnProcess = () => {
  cleanupVpnRuntimeAuthFile();
  if (!isManagedVpnRunning()) {
    const killed = stopExternalVpnProcesses(vpnConfigRuntime);
    if (killed > 0) {
      appendVpnLog(`External VPN process kill requested (${killed}).`);
      return { ok: true, message: `Arrêt demandé sur ${killed} process VPN externe(s).` };
    }
    return { ok: true, message: 'Aucun tunnel VPN géré à arrêter.' };
  }
  try {
    vpnProc.kill('SIGTERM');
    appendVpnLog('VPN stop requested.');
    return { ok: true, message: 'Déconnexion VPN demandée.' };
  } catch (error) {
    vpnLastError = error?.message || 'Erreur arrêt VPN';
    appendVpnLog(`ERROR: ${vpnLastError}`);
    return { ok: false, message: vpnLastError };
  }
};
const restartVpnProcess = () => {
  stopVpnProcess();
  return startVpnProcess();
};
let accessControlRuntime = sanitizeAccessControlConfig(readJsonFileObjectSafe(ACCESS_CONTROL_CONFIG_PATH) || ACCESS_CONTROL_DEFAULT);
const ACCESS_TOKEN_SECRET = createHash('sha256')
  .update(
    ACCESS_CONTROL_SECRET_ENV
    || `${os.hostname()}|${os.userInfo().username}|${__dirname}|house-insight-auth-v1`
  )
  .digest('hex');

const asBase64Url = (value) => Buffer.from(String(value || ''), 'utf8').toString('base64url');
const fromBase64Url = (value) => Buffer.from(String(value || ''), 'base64url').toString('utf8');
const signAuthPayload = (payloadB64) => createHmac('sha256', ACCESS_TOKEN_SECRET).update(payloadB64).digest('base64url');
const createAuthToken = ({ username = '', mode = 'lan', clientIp = '', sessionHours = ACCESS_CONTROL_TOKEN_TTL_HOURS } = {}) => {
  const now = Date.now();
  const exp = now + normalizeSessionHours(sessionHours) * 60 * 60 * 1000;
  const body = {
    username: normalizeUserName(username),
    mode: String(mode || 'lan'),
    clientIp: String(clientIp || ''),
    iat: now,
    exp,
  };
  const payloadB64 = asBase64Url(JSON.stringify(body));
  const sig = signAuthPayload(payloadB64);
  return `${payloadB64}.${sig}`;
};
const verifyAuthToken = (token = '') => {
  const raw = String(token || '').trim();
  const idx = raw.lastIndexOf('.');
  if (idx <= 0) return null;
  const payloadB64 = raw.slice(0, idx);
  const providedSig = raw.slice(idx + 1);
  const expectedSig = signAuthPayload(payloadB64);
  try {
    const a = Buffer.from(providedSig);
    const b = Buffer.from(expectedSig);
    if (a.length === 0 || a.length !== b.length || !timingSafeEqual(a, b)) return null;
  } catch {
    return null;
  }
  try {
    const payload = JSON.parse(fromBase64Url(payloadB64));
    if (!payload || typeof payload !== 'object') return null;
    const exp = Number(payload.exp || 0);
    if (!Number.isFinite(exp) || exp <= Date.now()) return null;
    const username = normalizeUserName(payload.username || '');
    if (!username) return null;
    return {
      username,
      mode: String(payload.mode || ''),
      clientIp: String(payload.clientIp || ''),
      iat: Number(payload.iat || 0),
      exp,
    };
  } catch {
    return null;
  }
};
const parseCookieMap = (cookieHeader = '') => {
  const out = {};
  String(cookieHeader || '')
    .split(';')
    .map((part) => String(part || '').trim())
    .filter(Boolean)
    .forEach((kv) => {
      const idx = kv.indexOf('=');
      if (idx <= 0) return;
      const k = kv.slice(0, idx).trim();
      const v = kv.slice(idx + 1).trim();
      if (!k) return;
      out[k] = decodeURIComponent(v || '');
    });
  return out;
};
const getAuthTokenFromReq = (req) => {
  const authHeader = String(req.headers?.authorization || '').trim();
  if (/^bearer\s+/i.test(authHeader)) {
    return authHeader.replace(/^bearer\s+/i, '').trim();
  }
  const cookies = parseCookieMap(req.headers?.cookie || '');
  return String(cookies.hi_auth || '').trim();
};
const normalizeIp = (value = '') => {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (raw.startsWith('::ffff:')) return raw.slice(7);
  return raw;
};
// X-Forwarded-For n'est cru que s'il vient d'un relais local (ex. H-Flow sur la même machine qui relaie
// http://house-campagne). Venant d'un autre poste, il serait falsifiable : un « X-Forwarded-For:
// 127.0.0.1 » suffirait à se faire passer pour le serveur (contournement de l'authentification).
const getClientIp = (req) => {
  const peer = normalizeIp(req.socket?.remoteAddress || req.ip || '');
  const fwd = String(req.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  const peerIsLocal = peer === '127.0.0.1' || peer === '::1';
  return fwd && peerIsLocal ? normalizeIp(fwd) : peer;
};
const isLoopbackIp = (ip = '') => {
  const s = normalizeIp(ip);
  return s === '127.0.0.1' || s === '::1' || s === 'localhost';
};
// IP LAN de confiance traitées comme localhost pour le middleware /api ci-dessous (bypass auth+VPN) :
// utilisé pour l'automatisation du push "Cahier d'encaissement" depuis PCARNAUD2 (192.168.20.64,
// héberge déjà HOUSE_REPORTING) après qu'un incident le 10/09/2026 a montré que faire tourner ce
// scheduler sur le PC magasin seul n'était pas assez fiable (process disparu sans trace). Défini via
// env var plutôt qu'en dur : pas de secret ici, juste une IP interne, mais on évite de coder une IP
// spécifique au client dans la base du dépôt.
const TRUSTED_SERVICE_IPS = new Set(
  String(process.env.TRUSTED_SERVICE_IPS || '')
    .split(',')
    .map((s) => normalizeIp(s.trim()))
    .filter(Boolean)
);
const isTrustedServiceIp = (ip = '') => TRUSTED_SERVICE_IPS.has(normalizeIp(ip));
const isPrivateLanIp = (ip = '') => {
  const s = normalizeIp(ip);
  if (!s) return false;
  if (isLoopbackIp(s)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(s)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(s)) return true;
  const m = s.match(/^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (m) {
    const second = Number(m[1]);
    if (Number.isFinite(second) && second >= 16 && second <= 31) return true;
  }
  return false;
};
const authRequiredForClient = (req) => {
  const ip = getClientIp(req);
  if (!accessControlRuntime.authEnabled) return false;
  return !isLoopbackIp(ip) && !isTrustedServiceIp(ip);
};
const webAllowedForClient = (req) => {
  const ip = getClientIp(req);
  if (isLoopbackIp(ip) || isTrustedServiceIp(ip)) return true;
  if (!accessControlRuntime.webEnabled) return false;
  return true;
};
const windowsUserExists = (username = '') => {
  const user = String(username || '').trim();
  if (!user) return false;
  if (process.platform !== 'win32') return true;
  const candidates = buildWindowsLookupCandidates(user);
  try {
    for (const candidate of candidates) {
      const out = spawnSync('net.exe', ['user', String(candidate || '').trim()], {
        windowsHide: true,
        encoding: 'utf8',
      });
      if (Number(out?.status ?? 1) === 0) return true;
    }
    for (const candidate of candidates) {
      const simple = String(candidate || '').trim().replace(/^.*[\\]/, '').replace(/@.*$/, '');
      if (!simple) continue;
      const out = spawnSync('net.exe', ['user', simple, '/domain'], {
        windowsHide: true,
        encoding: 'utf8',
      });
      if (Number(out?.status ?? 1) === 0) return true;
    }
  } catch (error) {
    console.warn('[auth] windowsUserExists failed:', error?.message || error);
  }
  return false;
};
const validateWindowsCredentials = (username = '', password = '') => {
  const user = String(username || '').trim();
  const pass = String(password || '');
  if (!user || !pass) return false;
  if (process.platform !== 'win32') return true;
  const candidates = buildWindowsCredentialCandidates(user);
  try {
    for (const candidate of candidates) {
      const args = ['use', '\\\\127.0.0.1\\IPC$', pass, `/user:${candidate}`];
      const login = spawnSync('net.exe', args, { windowsHide: true, encoding: 'utf8' });
      if (Number(login?.status ?? 1) === 0) {
        spawnSync('net.exe', ['use', '\\\\127.0.0.1\\IPC$', '/delete', '/y'], { windowsHide: true, encoding: 'utf8' });
        return true;
      }
    }
  } catch (error) {
    console.warn('[auth] validateWindowsCredentials failed:', error?.message || error);
  }
  return false;
};
const isAllowedUser = (username = '') => {
  const aliases = resolveUserNameAliases(username);
  if (!aliases.length) return false;
  const allowed = Array.isArray(accessControlRuntime.allowedUsers) ? accessControlRuntime.allowedUsers : [];
  if (!allowed.length) return true;
  return aliases.some((v) => allowed.includes(v));
};
const authPublicPaths = new Set([
  '/system/access-config',
  '/system/auth/login',
  '/system/auth/session',
  '/system/auth/logout',
  // Connexion par empreinte / visage (modules/passkeys.js) : avant toute session.
  '/system/auth/passkey/login/options',
  '/system/auth/passkey/login/verify',
]);

// Session de la page Campagnes (comptes House Insight) : renseigné quand le routeur est monté plus bas.
let campaignsSessionUser = () => '';
// Photos produits : page Campagnes et impression des étiquettes (droit labels.print). Renseigné au même endroit.
let canReadProductPhotos = () => false;
// Comptes House Insight (identifiant + mot de passe, profil de menus) : renseigné au montage du routeur Campagnes.
let campaignsAccounts = null;
// Lectures dont la page Campagnes a besoin, ouvertes aux utilisateurs connectés à la page.
const CAMPAIGNS_PAGE_READS = new Set(['/sage/products', '/sage/stock', '/sage/taxes', '/sage/promotions', '/sage/promotions/refs-in-window', '/prestashop/url-by-reference']);
// Photos produits (Campagnes étape 4, étiquettes 7 × 20) : /prestashop/product-cover/:id et /prestashop/image/:id/:imageId.
const PRODUCT_PHOTO_PREFIXES = ['/prestashop/product-cover/', '/prestashop/image/'];

app.use('/api', (req, res, next) => {
  if (req.method === 'OPTIONS') return next();
  req.hiClientIp = getClientIp(req);

  if (!webAllowedForClient(req) && !authPublicPaths.has(req.path)) {
    const webDisabled = !accessControlRuntime.webEnabled;
    return res.status(403).json({
      ok: false,
      code: webDisabled ? 'WEB_DISABLED' : 'VPN_REQUIRED',
      message: webDisabled
        ? 'Accès web désactivé par l’administrateur.'
        : 'Accès web réservé aux clients connectés au VPN.',
    });
  }

  const refuse = (message) => res.status(403).json({ ok: false, code: 'RIGHT_FORBIDDEN', message, error: message });
  if (authPublicPaths.has(req.path)) return next();
  // /api/campaigns et /api/inventaire appliquent leur propre contrôle (connexion avec mot de passe + droits par rôle).
  if (req.path === '/campaigns' || req.path.startsWith('/campaigns/')) return next();
  if (req.path === '/inventaire' || req.path.startsWith('/inventaire/')) return next();
  if (req.path.startsWith('/ask-sage/')) return next(); // questions Sage : même contrôle que Campagnes (administrateurs)
  if (req.path.startsWith('/encaissement/')) return next(); // caisse : même contrôle que Magasin
  if (req.path.startsWith('/portal/')) return next(); // portail http://house/ : même contrôle que Campagnes
  if (req.method === 'GET' && PRODUCT_PHOTO_PREFIXES.some((p) => req.path.startsWith(p)) && canReadProductPhotos(req)) return next();
  if (req.method === 'GET'
    && CAMPAIGNS_PAGE_READS.has(req.path)
    // Données Sage brutes (prix d'achat) : jamais pour l'équipe de vente.
    && campaignsSessionUser(req, { catalog: req.path.startsWith('/sage/') })) return next();

  const token = getAuthTokenFromReq(req);
  const session = verifyAuthToken(token);
  if (!session && !authRequiredForClient(req)) {
    const denied = rightDenied({ method: req.method, path: req.path, serverLocal: isLoopbackIp(req.hiClientIp) });
    return denied ? refuse(denied) : next();
  }
  // La liste allowedUsers ne concerne que les comptes Windows : un compte House Insight est autorisé par son existence.
  if (!session || (session.mode !== 'local' && !isAllowedUser(session.username))) {
    return res.status(401).json({
      ok: false,
      code: 'AUTH_REQUIRED',
      message: 'Connexion requise.',
    });
  }
  const profile = campaignsAccounts?.profileFor(session.username);
  if (!canAccessApp(profile, 'insight')) return res.status(403).json({ok:false,code:'APP_FORBIDDEN',message:'Accès House Insight non autorisé pour ce compte.'});
  const denied = rightDenied({ method: req.method, path: req.path, profile });
  if (denied) return refuse(denied);
  req.hiAuth = session;
  return next();
});

// Base Sage de session choisie par un administrateur (cookie hi_sage_db) : voir modules/sage-db-scope.js.
// Renseigné quand le routeur Campagnes (droits) est monté plus bas.
let sageAdminUser = () => null;
const globalSageDatabase = () => resolveConnectionStringDatabase(getActiveSageConnectionString()) || DEFAULT_SAGE_DATABASE;
const requestedSessionSageDatabase = (req) => {
  if (isSageConnectorEnabled()) return '';
  const database = resolveAllowedDatabase(parseCookieMap(req.headers?.cookie || '')[SAGE_DB_COOKIE], SAGE_ADMIN_DATABASES);
  if (!database || database.toLowerCase() === globalSageDatabase().toLowerCase()) return '';
  return database;
};
app.use('/api', (req, res, next) => {
  if (req.method === 'OPTIONS') return next();
  const database = requestedSessionSageDatabase(req);
  if (!database || !sageAdminUser(req)) return next();
  if (isWriteBlockedInScope(req.method, req.path)) {
    return res.status(409).json({
      ok: false,
      code: 'SAGE_DB_READ_ONLY',
      message: `Base Sage ${database} ouverte en consultation : action refusée. Revenez sur ${globalSageDatabase()} pour la faire.`,
    });
  }
  return runInSageDbScope(database, next);
});

const toIsoDateSafe = (value) => {
  const time = Number(value);
  if (!Number.isFinite(time) || time <= 0) return null;
  const date = new Date(time);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};
const toAccessConfigView = (req, session = null) => {
  const clientIp = getClientIp(req);
  const clientIsLoopback = isLoopbackIp(clientIp);
  const clientIsPrivateLan = isPrivateLanIp(clientIp);
  // L'interface demande un compte partout, sauf sur le serveur lui-même. Les IP de confiance
  // (TRUSTED_SERVICE_IPS) ne dispensent que les appels automatiques : ce sont aussi des postes utilisateurs,
  // où l'interface s'ouvrait sans compte, en administrateur.
  const requireAuth = accessControlRuntime.authEnabled && !clientIsLoopback;
  // Comptes House Insight : mot de passe toujours exigé, y compris sur le réseau local.
  const passwordRequired = true;
  const vpnConnected = accessControlRuntime.requireVpnForWeb
    ? (isManagedVpnRunning() || probeExternalVpnRunning(false))
    : isManagedVpnRunning();
  const sessionExpiresAt = session ? toIsoDateSafe(session.exp) : null;
  return {
    webEnabled: !!accessControlRuntime.webEnabled,
    authEnabled: !!accessControlRuntime.authEnabled,
    lanUsernameOnly: !!accessControlRuntime.lanUsernameOnly,
    requireVpnForWeb: !!accessControlRuntime.requireVpnForWeb,
    vpnConnected,
    sessionHours: normalizeSessionHours(accessControlRuntime.sessionHours),
    allowedUsers: Array.isArray(accessControlRuntime.allowedUsers) ? accessControlRuntime.allowedUsers : [],
    authRequired: requireAuth,
    passwordRequired,
    client: {
      ip: clientIp,
      isLoopback: clientIsLoopback,
      isPrivateLan: clientIsPrivateLan,
      isPublicLike: !clientIsPrivateLan && !clientIsLoopback,
    },
    session: session
      ? {
          authenticated: true,
          username: session.username,
          mode: session.mode || '',
          expiresAt: sessionExpiresAt,
        }
      : { authenticated: false, username: '', mode: '', expiresAt: null },
    // Profil appliqué à l'interface (menus) : celui du compte connecté, administrateur sur le poste serveur.
    profile: campaignsAccounts
      ? (session ? campaignsAccounts.profileFor(session.username) : (clientIsLoopback ? campaignsAccounts.profileFor('serveur', { serverLocal: true }) : null))
      : null,
  };
};
const authCookieForToken = (token = '', maxAgeSec = 0) => {
  const base = [`hi_auth=${encodeURIComponent(token || '')}`, 'Path=/', 'SameSite=Lax'];
  if (Number(maxAgeSec) > 0) base.push(`Max-Age=${Math.floor(maxAgeSec)}`);
  else base.push('Max-Age=0');
  return base.join('; ');
};

app.get('/api/system/access-config', (req, res) => {
  const session = verifyAuthToken(getAuthTokenFromReq(req));
  res.json({
    ok: true,
    config: toAccessConfigView(req, session),
  });
});

app.post('/api/system/access-config', (req, res) => {
  const session = verifyAuthToken(getAuthTokenFromReq(req));
  const clientIp = getClientIp(req);
  if (!isLoopbackIp(clientIp) && !session) {
    return res.status(401).json({ ok: false, message: 'Connexion requise pour modifier la diffusion web.' });
  }
  if (session && !campaignsAccounts?.profileFor(session.username)?.isAdmin) {
    return res.status(403).json({ ok: false, code: 'RIGHT_FORBIDDEN', message: 'Action système réservée aux administrateurs.' });
  }
  accessControlRuntime = sanitizeAccessControlConfig({
    ...accessControlRuntime,
    ...(req.body && typeof req.body === 'object' ? req.body : {}),
  });
  saveJsonFileSafe(ACCESS_CONTROL_CONFIG_PATH, accessControlRuntime);
  res.json({
    ok: true,
    message: 'Configuration accès web enregistrée.',
    config: toAccessConfigView(req, session),
  });
});

app.get('/api/system/auth/session', (req, res) => {
  const session = verifyAuthToken(getAuthTokenFromReq(req));
  res.json({
    ok: true,
    ...toAccessConfigView(req, session),
  });
});

// Nom à vérifier auprès de Windows : un alias House Insight ("arnaud") est remplacé par l'identifiant
// principal du compte ("amat.arnaud") ; tout autre nom ("HOUSE\amat.arnaud") est gardé tel quel.
const windowsLoginName = (raw = '') => {
  const resolved = campaignsAccounts?.resolveLoginName?.(raw) || '';
  return resolved && resolved !== resolveCanonicalUserName(raw) ? resolved : raw;
};

app.post('/api/system/auth/login', (req, res) => {
  try {
    if (!webAllowedForClient(req)) {
      const webDisabled = !accessControlRuntime.webEnabled;
      return res.status(403).json({
        ok: false,
        code: webDisabled ? 'WEB_DISABLED' : 'VPN_REQUIRED',
        message: webDisabled
          ? 'Accès web désactivé.'
          : 'VPN requis avant connexion.',
      });
    }
    const usernameInput = String(req.body?.username || '').trim();
    const password = String(req.body?.password || '');
    // Connexion par code PIN (4 ou 6 chiffres) : même identifiant, même blocage après 5 essais.
    const pin = String(req.body?.pin ?? '').trim();
    if (!usernameInput || (!password && !pin)) {
      return res.status(400).json({ ok: false, message: pin || req.body?.pin !== undefined ? 'Identifiant et code requis.' : 'Identifiant et mot de passe requis.' });
    }
    if (!campaignsAccounts) {
      return res.status(503).json({ ok: false, message: 'Comptes House Insight indisponibles : réessayez dans un instant.' });
    }

    // Comptes House Insight uniquement (identifiant + mot de passe gérés dans Profils).
    // Seule exception : un administrateur CAMPAIGNS_ADMINS sans mot de passe House Insight peut encore
    // entrer avec Windows, pour ne jamais se retrouver bloqué hors de l'interface.
    let username = '';
    let mode = 'local';
    const result = pin ? campaignsAccounts.authenticate(usernameInput, pin, 'pin') : campaignsAccounts.authenticate(usernameInput, password);
    if (result.ok) {
      username = result.username;
    } else if (!pin && result.code === 'NOT_LOCAL_ACCOUNT' && campaignsAccounts.isEnvAdmin(usernameInput)
      && validateWindowsCredentials(windowsLoginName(usernameInput), password)) {
      username = resolveCanonicalUserName(windowsLoginName(usernameInput)) || normalizeUserName(usernameInput);
      mode = 'password';
    } else {
      return res.status(result.status === 404 ? 401 : (result.status || 401)).json({
        ok: false,
        message: result.code === 'NOT_LOCAL_ACCOUNT' ? (pin ? 'Identifiant ou code incorrect.' : 'Identifiant ou mot de passe incorrect.') : result.error,
      });
    }
    const loginProfile = campaignsAccounts.profileFor(username);
    if (!canAccessApp(loginProfile, 'insight')) return res.status(403).json({ok:false,message:'Votre rôle ne donne pas accès à House Insight. Utilisez le portail pour vos applications.'});
    return sendLoginSession(req, res, { username, mode });
  } catch (error) {
    console.error('[auth] login failed:', error);
    logAuthError('login failed', error);
    return res.status(500).json({
      ok: false,
      message: 'Erreur serveur pendant la validation de la connexion.',
    });
  }
});

// Ouverture de session (cookie + réponse JSON), commune à la connexion par mot de passe et par empreinte.
function sendLoginSession(req, res, { username, mode, via = 'password' }) {
  try {
    const clientIp = getClientIp(req);
    const canonicalUsername = username;

    const sessionHours = normalizeSessionHours(accessControlRuntime.sessionHours);
    const token = createAuthToken({
      username: canonicalUsername || username,
      mode,
      clientIp,
      sessionHours,
    });
    const maxAgeSec = sessionHours * 60 * 60;
    const sessionExp = Date.now() + maxAgeSec * 1000;
    let config = null;
    try {
      config = toAccessConfigView(req, {
        username: canonicalUsername || username,
        mode,
        exp: sessionExp,
      });
    } catch (configError) {
      console.warn('[auth] login config fallback:', configError?.message || configError);
      logAuthError('login config fallback', configError);
    }
    // Le portail et ses outils suivent la même connexion : leur session précédente est fermée.
    res.setHeader('Set-Cookie', [authCookieForToken(token, maxAgeSec), CLEAR_SESSION_COOKIE]);
    return res.json({
      ok: true,
      message: via === 'passkey' ? 'Connexion par empreinte réussie.' : 'Connexion réussie.',
      session: {
        authenticated: true,
        username: canonicalUsername || username,
        mode,
        expiresAt: toIsoDateSafe(sessionExp),
      },
      config,
    });
  } catch (error) {
    console.error('[auth] login failed:', error);
    logAuthError('login failed', error);
    return res.status(500).json({
      ok: false,
      message: 'Erreur serveur pendant la validation de la connexion.',
    });
  }
}

app.post('/api/system/auth/logout', (_req, res) => {
  res.setHeader('Set-Cookie', authCookieForToken('', 0));
  res.json({ ok: true, message: 'Déconnexion effectuée.' });
});

// Connexion par empreinte / visage (clés d'accès) : modules/passkeys.js.
// Clés liées au nom de domaine : https://outils.house-store.com:4443/app/ (PASSKEY_RP_IDS pour en ajouter).
const passkeys = createPasskeys({
  storePath: path.join(OFFLINE_CACHE_DIR, 'passkeys.json'),
  allowedRpIds: String(process.env.PASSKEY_RP_IDS || 'outils.house-store.com,localhost').split(','),
  currentUser: (req) => {
    const session = verifyAuthToken(getAuthTokenFromReq(req));
    return session?.username ? { username: session.username, mode: session.mode || 'local' } : null;
  },
  canUsePasskey: (username, mode) => {
    if (!campaignsAccounts) return 'Comptes House Insight indisponibles : réessayez dans un instant.';
    if (mode !== 'local' && !(campaignsAccounts.isEnvAdmin(username) && isAllowedUser(username))) return 'Compte non autorisé.';
    const profile = campaignsAccounts.profileFor(username);
    if (!profile) return `Le compte « ${username} » n’existe plus.`;
    if (!canAccessApp(profile, 'insight')) return 'Votre rôle ne donne pas accès à House Insight.';
    return true;
  },
  issueSession: sendLoginSession,
  loginAllowed: (req) => {
    if (webAllowedForClient(req)) return true;
    const webDisabled = !accessControlRuntime.webEnabled;
    return { status: 403, body: { ok: false, code: webDisabled ? 'WEB_DISABLED' : 'VPN_REQUIRED', message: webDisabled ? 'Accès web désactivé.' : 'VPN requis avant connexion.' } };
  },
  log: (entry) => { try { campaignsRouter?.log?.(entry); } catch { /* journal facultatif */ } },
});
app.use('/api/system/auth/passkey', passkeys.router);
app.get('/api/system/network/lan', (req, res) => {
  const isPrivateIpv4 = (ip = '') => {
    const v = String(ip || '').trim();
    if (v.startsWith('10.')) return true;
    if (v.startsWith('192.168.')) return true;
    if (v.startsWith('172.')) {
      const p = Number(v.split('.')[1] || 0);
      return p >= 16 && p <= 31;
    }
    return false;
  };
  const ifaces = os.networkInterfaces ? os.networkInterfaces() : {};
  const rows = [];
  Object.entries(ifaces || {}).forEach(([name, list]) => {
    (Array.isArray(list) ? list : []).forEach((item) => {
      const family = String(item?.family || '');
      const isV4 = family === 'IPv4' || family === '4';
      const address = String(item?.address || '').trim();
      if (!isV4 || !address || item?.internal) return;
      if (address.startsWith('169.254.')) return;
      rows.push({
        interface: String(name || ''),
        address,
        cidr: String(item?.cidr || ''),
        netmask: String(item?.netmask || ''),
      });
    });
  });
  const uniqueRows = [];
  const seen = new Set();
  rows.forEach((row) => {
    const key = `${row.interface}|${row.address}`;
    if (seen.has(key)) return;
    seen.add(key);
    uniqueRows.push(row);
  });
  const protocol = resolvePreferredProtocol(req);
  const appPort = resolvePreferredAppPort();
  const urls = uniqueRows.map((row) => `${protocol}://${row.address}:${UI_PORT}`);
  const appUrls = uniqueRows.map((row) => `${protocol}://${row.address}:${appPort}/app/`);
  const gatewayIpSet = readWindowsGatewayIpv4Set();
  const preferredRows = uniqueRows.filter((row) => {
    const name = String(row?.interface || '').toLowerCase();
    if (!isPrivateIpv4(row?.address || '')) return false;
    if (gatewayIpSet.size > 0 && !gatewayIpSet.has(String(row?.address || '').trim())) return false;
    if (name.includes('tailscale')) return false;
    if (name.includes('vethernet')) return false;
    if (name.includes('virtual')) return false;
    if (name.includes('docker')) return false;
    if (name.includes('hyper-v')) return false;
    return true;
  });
  const preferredUrls = preferredRows.map((row) => `${protocol}://${row.address}:${UI_PORT}`);
  const preferredAppUrls = preferredRows.map((row) => `${protocol}://${row.address}:${appPort}/app/`);
  const httpsUrls = uniqueRows.map((row) => `https://${row.address}:${HTTPS_PORT}`);
  const httpsAppUrls = uniqueRows.map((row) => `https://${row.address}:${HTTPS_PORT}/app/`);
  const preferredHttpsUrls = preferredRows.map((row) => `https://${row.address}:${HTTPS_PORT}`);
  const preferredHttpsAppUrls = preferredRows.map((row) => `https://${row.address}:${HTTPS_PORT}/app/`);
  res.json({
    ok: true,
    apiPort: PORT,
    appPort,
    uiPort: UI_PORT,
    httpsEnabled: !!httpsRuntimeState.enabled,
    httpsReady: !!httpsRuntimeState.ready,
    httpsPort: HTTPS_PORT,
    httpsError: String(httpsRuntimeState.error || ''),
    preferredProtocol: protocol,
    host: os.hostname(),
    addresses: uniqueRows,
    urls,
    appUrls,
    preferredUrls,
    preferredAppUrls,
    httpsUrls,
    httpsAppUrls,
    preferredHttpsUrls,
    preferredHttpsAppUrls,
    localhostUrls: [`${protocol}://localhost:${UI_PORT}`, `${protocol}://127.0.0.1:${UI_PORT}`],
    localhostAppUrls: [`${protocol}://localhost:${appPort}/app/`, `${protocol}://127.0.0.1:${appPort}/app/`],
    localhostHttpsUrls: [`https://localhost:${HTTPS_PORT}`, `https://127.0.0.1:${HTTPS_PORT}`],
    localhostHttpsAppUrls: [`https://localhost:${HTTPS_PORT}/app/`, `https://127.0.0.1:${HTTPS_PORT}/app/`],
  });
});
app.get('/api/system/vpn/config', (_req, res) => {
  res.json({
    ok: true,
    config: {
      ...vpnConfigRuntime,
      authFile: vpnConfigRuntime.authFile ? '***' : '',
      authFileConfigured: !!vpnConfigRuntime.authFile,
      authUsername: vpnConfigRuntime.authUsername || '',
      authPassword: '',
      authPasswordConfigured: !!vpnConfigRuntime.authPassword,
    },
  });
});
app.post('/api/system/vpn/config', (req, res) => {
  const payload = req.body && typeof req.body === 'object' ? req.body : {};
  const clearStoredCredentials = ['1', 'true', 'yes', 'on', 'y'].includes(String(payload.clearStoredCredentials ?? '0').trim().toLowerCase());
  const nextAuthUsername = clearStoredCredentials
    ? ''
    : String(Object.prototype.hasOwnProperty.call(payload, 'authUsername') ? payload.authUsername : vpnConfigRuntime.authUsername || '').trim();
  const hasAuthPasswordInPayload = Object.prototype.hasOwnProperty.call(payload, 'authPassword');
  const nextAuthPassword = clearStoredCredentials
    ? ''
    : (hasAuthPasswordInPayload ? String(payload.authPassword || '') : String(vpnConfigRuntime.authPassword || ''));
  const next = sanitizeVpnConfig({
    ...vpnConfigRuntime,
    ...payload,
    authFile: payload.authFile ?? vpnConfigRuntime.authFile,
    authUsername: nextAuthUsername,
    authPassword: nextAuthPassword,
  });
  vpnConfigRuntime = next;
  saveJsonFileSafe(VPN_CONFIG_PATH, vpnConfigRuntime);
  res.json({
    ok: true,
    message: 'Configuration VPN enregistrée.',
    config: {
      ...vpnConfigRuntime,
      authFile: vpnConfigRuntime.authFile ? '***' : '',
      authFileConfigured: !!vpnConfigRuntime.authFile,
      authUsername: vpnConfigRuntime.authUsername || '',
      authPassword: '',
      authPasswordConfigured: !!vpnConfigRuntime.authPassword,
    },
  });
});
app.get('/api/system/vpn/status', (_req, res) => {
  res.json(getVpnStatusPayload(true));
});
app.post('/api/system/vpn/connect', (req, res) => {
  const payload = req.body && typeof req.body === 'object' ? req.body : {};
  const out = startVpnProcess({
    authUsername: String(payload.authUsername || '').trim(),
    authPassword: String(payload.authPassword || ''),
    authFile: String(payload.authFile || '').trim(),
  });
  const status = getVpnStatusPayload(true);
  res.status(out.ok ? 200 : 400).json({ ...status, ...out });
});
app.post('/api/system/vpn/disconnect', (_req, res) => {
  const out = stopVpnProcess();
  const status = getVpnStatusPayload(true);
  res.status(out.ok ? 200 : 400).json({ ...status, ...out });
});
app.post('/api/system/vpn/restart', (_req, res) => {
  const out = restartVpnProcess();
  const status = getVpnStatusPayload(true);
  res.status(out.ok ? 200 : 400).json({ ...status, ...out });
});
app.use('/api/photoshop-connector', createPhotoshopConnectorRouter({ baseDir: PHOTOSHOP_CONNECTOR_DIR }));
app.use('/api/remotion', createRemotionRouter());
app.use('/api/template-gen', createTemplateGeneratorRouter());
const campaignsRouter = createCampaignsRouter({
  dataDir: OFFLINE_CACHE_DIR,
  // Connexion au portail ou à un outil : Insight s'ouvre avec le même compte, ou se ferme s'il n'y a pas droit.
  insightSessionCookie: (req, username) => {
    if (!webAllowedForClient(req) || !canAccessApp(campaignsAccounts?.profileFor(username), 'insight')) return authCookieForToken('', 0);
    const sessionHours = normalizeSessionHours(accessControlRuntime.sessionHours);
    return authCookieForToken(createAuthToken({ username, mode: 'local', clientIp: getClientIp(req), sessionHours }), sessionHours * 3600);
  },
  resolveSession: (req) => {
    const session = verifyAuthToken(getAuthTokenFromReq(req));
    return session ? { username: session.username, mode: session.mode } : null;
  },
  // Seul le serveur lui-même (http://localhost:4000 ouvert sur la .64) est administrateur sans connexion.
  // Les IP de confiance (TRUSTED_SERVICE_IPS) ne le sont pas : ce sont des postes utilisateurs.
  isServerLocal: (req) => isLoopbackIp(getClientIp(req)),
  sageDbKey: () => scopedSageDatabase(),
  runReportingQuery: (query, params) => runReportingQuery(query, params),
  isReportingEnabled: () => SAGE_REPORTING_ENABLED,
  salesLinesTable: TABLE_SALES_LINES,
  salesDateColumn: SAGE_SALES_DATE_SQL,
  salesFilterSql: SAGE_SALES_TODAY_BASE_FILTER,
  // Réutilise la création de promotions existante (Sage F_TARIF + synchro prix spécifiques PrestaShop).
  createPromotionsBatch: async (promotions) => {
    const response = await fetchWithTimeout(
      `http://127.0.0.1:${PORT}/api/sage/promotions/create-batch`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ promotions }),
      },
      15 * 60 * 1000
    );
    return { status: response.status, json: await response.json().catch(() => ({})) };
  },
  // Chevauchements : promotions Sage de la période (déstockage sans date de fin, démarque précédente).
  fetchPromoRowsInWindow: (from, to) => fetchPromoRowsInWindow(from, to),
  // 2e démarque : retire les articles de la promotion précédente (+ prix spécifiques PrestaShop).
  removeRefsFromPromotions: async (items) => {
    const response = await fetchWithTimeout(
      `http://127.0.0.1:${PORT}/api/sage/promotions/remove-refs-batch`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ items, cleanupPrestaSpecificPrices: true }),
      },
      15 * 60 * 1000
    );
    return { status: response.status, json: await response.json().catch(() => ({})) };
  },
});
app.use('/api/campaigns', campaignsRouter);
// Notifications push des applis installées sur smartphone (abonnements par appareil, destinataires selon les droits).
const pushService = createPushService({
  dataDir: OFFLINE_CACHE_DIR,
  identify: (req) => campaignsRouter.identify(req),
  accessFor: (name) => campaignsRouter.accessFor(name),
  log: (entry) => campaignsRouter.log(entry),
});
app.use('/api/push', pushService.router);
// Messages écrits par un administrateur (Administration > Notifications).
app.use('/api/notifications', createBroadcastRouter({
  dataDir: OFFLINE_CACHE_DIR,
  push: pushService,
  identify: (req) => campaignsRouter.identify(req),
  people: () => campaignsRouter.activePeople(),
  log: (entry) => campaignsRouter.log(entry),
}));
// Compte bloqué après trop d'essais (mot de passe, code, pavé H-Flow) : les administrateurs sont prévenus.
campaignsRouter.onSecurityAlert = ({ title, body }) => pushService.notify((who) => who.permissions?.has?.('admin'), { title: `House Insight · ${title}`, body, url: '/', tag: 'security-alert' });
campaignsSessionUser = (req, opts) => campaignsRouter.sessionUser(req, opts);
// Emails d'alerte (ajouts de stock, messages non lus) : Microsoft 365 (voir modules/mail/graph-mail.js), sinon serveur SMTP
// du rapport d'encaissement (email-report-config.json), même si l'envoi du rapport est désactivé. Seuls les comptes avec une adresse email en reçoivent.
// APP_PUBLIC_URL : adresse des liens ; CHAT_MAIL_DELAY_MIN : minutes avant l'email d'un message non lu (0 = pas d'email).
const APP_PUBLIC_URL = String(process.env.APP_PUBLIC_URL || 'https://outils.house-store.com:4443').trim().replace(/\/+$/, '');
const sendSmtpAlert = async ({ to, subject, text, html, replyTo }) => {
  const cfg = sanitizeEmailReportConfig(emailReportConfigRuntime);
  const address = String(cfg.from || cfg.smtp.user || '').trim();
  if (!address) throw new Error('Adresse expéditeur manquante (réglages email).');
  const transporter = createEmailTransporter(cfg);
  try {
    await awaitWithTimeout(transporter.sendMail({ from: { name: 'House Insight', address }, to, subject, text, html, ...(replyTo ? { replyTo } : {}) }), EMAIL_REPORT_SEND_TIMEOUT_MS, 'Délai d’envoi SMTP dépassé');
  } finally { try { transporter.close(); } catch { /* déjà fermé */ } }
};
const graphMailConfig = readGraphMailConfig();
const sendAlertMail = createMailTransport({
  graphSend: createGraphMailSender(graphMailConfig),
  smtpSend: sendSmtpAlert,
  smtpReady: () => !!String(emailReportConfigRuntime?.smtp?.host || '').trim(),
});
campaignsRouter.sendTestMail = ({ to }) => sendAlertMail({ to, ...buildTestMail({ appUrl: APP_PUBLIC_URL }) });
const alertMailer = createAlertMailer({ send: sendAlertMail, recipients: campaignsRouter.mailRecipients, appUrl: APP_PUBLIC_URL, log: (entry) => campaignsRouter.log(entry) });
const CHAT_MAIL_DELAY_MIN = Number(process.env.CHAT_MAIL_DELAY_MIN ?? 5);
// Réponses par email publiées dans la messagerie (MS_GRAPH_MAIL_REPLIES=1) : lues dans la boîte d'envoi.
const mailReplies = graphMailConfig.enabled && graphMailConfig.replies ? createReplyStore({ dataDir: OFFLINE_CACHE_DIR }) : null;
if (CHAT_MAIL_DELAY_MIN > 0) campaignsRouter.createChatMailer({
  send: sendAlertMail, appUrl: APP_PUBLIC_URL, delayMs: CHAT_MAIL_DELAY_MIN * 60_000,
  ...(mailReplies ? { replyRef: mailReplies.issue, replyTo: graphMailConfig.user } : {}),
}).start();
if (mailReplies) createReplyReader({
  makeGraph: () => createGraphClient(graphMailConfig), mailbox: graphMailConfig.user, store: mailReplies,
  account: (username) => campaignsRouter.mailRecipients().find((r) => r.who.username === username) || null,
  post: (who, conv, text) => campaignsRouter.postChatAs(who, conv, text),
  notice: (to, why) => sendAlertMail({ to, subject: 'Messagerie House Store · réponse non transmise', text: `Votre réponse n’a pas été publiée : ${why}.\n${APP_PUBLIC_URL}/chat/`, html: `<p>Votre réponse n’a pas été publiée : ${why}.</p><p><a href="${APP_PUBLIC_URL}/chat/">Ouvrir la messagerie</a></p>` }),
  log: (entry) => campaignsRouter.log(entry),
}).start();
canReadProductPhotos = (req) => campaignsRouter.canReadProductPhotos(req);

// Inventaires magasin (pages /inventaire et /inventaire/direction) : mêmes comptes et droits que Campagnes.
// L'ajustement du stock passe par SageStockApi (Objets Métiers) : SAGE_STOCK_API_URL dans server.env.
const SAGE_STOCK_API_URL = String(process.env.SAGE_STOCK_API_URL || 'http://127.0.0.1:5300').trim().replace(/\/+$/, '');
const createSageStockClient = (baseUrl) => ({
  status: async () => {
    const response = await fetchWithTimeout(`${baseUrl}/api/sage/config/database`, { headers: { Accept: 'application/json' } }, 5000);
    if (!response.ok) return { ok: false, url: baseUrl, error: `HTTP ${response.status}` };
    const json = await response.json().catch(() => ({}));
    return { ok: true, url: baseUrl, database: String(json?.activeDatabaseName || json?.ActiveDatabaseName || '') };
  },
  push: async ({ depot, ref, realQty, user }) => {
    const response = await fetchWithTimeout(`${baseUrl}/api/sage/inventory/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ depotCode: depot, articleRef: ref, realQty, userId: user, deviceId: 'house-insight-inventaire' }),
    }, 120000);
    if (response.ok) return { ok: true };
    return { ok: false, error: (await response.text().catch(() => '')).replace(/^"|"$/g, '') || `HTTP ${response.status}` };
  },
});
const sageStockApi = SAGE_STOCK_API_URL ? createSageStockClient(SAGE_STOCK_API_URL) : null;
app.use('/api/inventaire', createInventoryRouter({
  dataDir: OFFLINE_CACHE_DIR,
  identify: (req) => campaignsRouter.identify(req),
  log: (entry) => campaignsRouter.log(entry),
  runQuery: (query, params) => runQuery(query, params),
  runReportingQuery: (query, params) => runReportingQuery(query, params),
  isReportingEnabled: () => SAGE_REPORTING_ENABLED,
  salesLinesTable: TABLE_SALES_LINES,
  salesFilterSql: SAGE_SALES_TODAY_BASE_FILTER,
  stockTable: TABLE_STOCK,
  gammeTable: TABLE_ARTGAMME,
  gamStockTable: TABLE_GAMSTOCK,
  // Ajouts de quantité : base au choix (lectures SQL dans la base demandée) ; l'entrée de stock passe par le pont
  // Objets Métiers des Articles, qui ouvre Sage sur cette base (mouvement d'entrée, coloris compris).
  databases: ['HOUSE', 'HOUSE_TEST'],
  runQueryOn: async (database, query, params = {}, { reporting = false } = {}) => {
    const req = (await getScopedSagePool(database, { reporting })).request();
    Object.entries(params).forEach(([k, v]) => req.input(k, v));
    return (await req.query(query)).recordset;
  },
  stockEntry: createNativeArticleClient({ receiptDir: path.join(OFFLINE_CACHE_DIR, 'inventaire', 'sage-receipts') }),
  notify: pushService.notify,
  mailAddition: alertMailer.addition,
  depotNames: String(process.env.INVENTORY_DEPOTS || 'NORMANDIE,MAGENTA,EXPO MA').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean),
  readDatabase: () => globalSageDatabase(),
  scopedDatabase: () => scopedSageDatabase(),
  sageApi: sageStockApi,
  sageSalesApi: createSageSalesClient({ baseUrl: String(process.env.SAGE_SALES_API_URL || SAGE_STOCK_API_URL) }),
  campaignLabelPrices: (id) => campaignsRouter.labelPrices(id),
  // Godex G300 du magasin (partagée par Caisse7, port RAW 9100) : étiquettes code-barres imprimées par le serveur.
  labelPrinter: String(process.env.GODEX_PRINTER_HOST ?? '192.168.21.123').trim()
    ? { host: String(process.env.GODEX_PRINTER_HOST ?? '192.168.21.123').trim(), port: Number(process.env.GODEX_PRINTER_PORT) || 9100, name: 'Godex G300' }
    : null,
}));
// DOCK (onglet de /inventaire) : transferts entre dépôts préparés puis réceptionnés par scan.
// DOCK_SAGE_MODE (server.env) :
//   test (défaut) : MT créés dans HOUSE_TEST par le connecteur SageStockApi de test (DOCK_TEST_API_URL,
//                   http://127.0.0.1:5310), articles et stocks lus dans HOUSE_TEST ;
//   live          : MT créés dans la base de production (SAGE_STOCK_API_URL) — ancien DOCK_SAGE_WRITE=1 ;
//   demo          : aucune écriture, pièces fictives.
const DOCK_SAGE_MODE = process.env.DOCK_SAGE_WRITE === '1' ? 'live'
  : (['test', 'live', 'demo'].includes(String(process.env.DOCK_SAGE_MODE || '').trim().toLowerCase())
    ? String(process.env.DOCK_SAGE_MODE).trim().toLowerCase() : 'test');
const DOCK_TEST_DATABASE = String(process.env.DOCK_TEST_DATABASE || 'HOUSE_TEST').trim().toUpperCase();
const dockRunOn = (database) => async (query, params = {}) => {
  const req = (await getScopedSagePool(database)).request();
  Object.entries(params).forEach(([k, v]) => req.input(k, v));
  return (await req.query(query)).recordset;
};
app.use('/api/dock', createDockRouter({
  dataDir: OFFLINE_CACHE_DIR,
  identify: (req) => campaignsRouter.identify(req),
  log: (entry) => campaignsRouter.log(entry),
  runQuery: DOCK_SAGE_MODE === 'test' ? dockRunOn(DOCK_TEST_DATABASE) : (query, params) => runQuery(query, params),
  depotNames: String(process.env.DOCK_DEPOTS || process.env.INVENTORY_DEPOTS || 'NORMANDIE,MAGENTA,EXPO MA,DEGRIFFES').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean),
  database: () => (DOCK_SAGE_MODE === 'test' ? DOCK_TEST_DATABASE : globalSageDatabase()),
  sage: DOCK_SAGE_MODE === 'demo' ? createDemoTransferClient()
    : DOCK_SAGE_MODE === 'test'
      ? createSageTransferClient({ baseUrl: String(process.env.DOCK_TEST_API_URL || 'http://127.0.0.1:5310'), mode: 'test' })
      : createSageTransferClient({ baseUrl: String(process.env.DOCK_SAGE_API_URL || SAGE_STOCK_API_URL), mode: 'live' }),
  notify: pushService.notify,
}));
// Questions libres sur Sage (/question) : modèle local Ollama, SQL en lecture seule. Prototype : ASK_SAGE_ENABLED=1, administrateurs.
app.use('/api/ask-sage', createAskSageRouter({
  identify: (req) => campaignsRouter.identify(req),
  getPool: () => getPool(),
  dataDir: OFFLINE_CACHE_DIR,
}));
// Caisse (/encaissement) : réglages explicites et sans valeur par défaut pour l'écriture. Sans eux, la page reste en démo.
app.use('/api/encaissement', createCheckoutRouter({
  identify: (req) => campaignsRouter.identify(req),
  log: (entry) => campaignsRouter.log(entry),
  runQueryOn: async (database, query, params = {}) => {
    const req = (await getScopedSagePool(database)).request();
    Object.entries(params).forEach(([k, v]) => req.input(k, v));
    return (await req.query(query)).recordset;
  },
  connector: createCheckoutConnector({ baseUrl: process.env.CHECKOUT_SAGE_API_URL }),
  dataDir: OFFLINE_CACHE_DIR,
  database: process.env.CHECKOUT_DATABASE,
  depot: String(process.env.CHECKOUT_DEPOT || 'MGT').trim(),
  clientCodes: String(process.env.CHECKOUT_CLIENTS || '1000017,1000018').split(',').map((s) => s.trim()).filter(Boolean),
  taxRate: Number(process.env.CHECKOUT_TAX_RATE || 11),
  till: String(process.env.CHECKOUT_TILL || 'C1').trim().slice(0, 3),
}));
// Création d’articles : lectures SQL en lecture seule dans la base choisie (HOUSE ou HOUSE_TEST),
// rapides comparées au pont natif ; les écritures passent toujours par le pont Objets Métiers.
async function articleSqlRequest(database) {
  if (isSageConnectorEnabled()) throw createHttpError(503, 'Lecture SQL Sage indisponible sur ce serveur.');
  return (await getScopedSagePool(database)).request();
}
const articleSage = createArticleSql({ request: articleSqlRequest, tables: { TABLE_PRODUCTS, TABLE_ART_SUPPLIERS, TABLE_SUPPLIERS, TABLE_FAMILIES } });
async function suggestArticleDesignations({ system, user }) {
  const runtime = getAssistantRuntimeSettings();
  if (!runtime.apiKey) throw createHttpError(503, 'Assistant IA non configuré sur le serveur.');
  const result = await runCloudAssistantChat(runtime, { systemPrompt: system, contextText: '', finalMessages: [{ role: 'system', content: system }, { role: 'user', content: user }] });
  return result.text;
}
app.use('/api/articles', createArticlePreparationRouter({ identify: (req) => campaignsRouter.identify(req), dataDir: path.join(OFFLINE_CACHE_DIR, 'article-creation'), nativeClient: createNativeArticleClient({ receiptDir: path.join(OFFLINE_CACHE_DIR, 'article-creation', 'receipts') }), sage: articleSage, suggest: suggestArticleDesignations, log: (entry) => campaignsRouter.log(entry) }));
campaignsAccounts = campaignsRouter;
sageAdminUser = (req) => campaignsRouter.adminUser(req);

// Portail http://house/ : tuiles des outils autorisés pour le compte connecté (session Campagnes).
// H-Flow (port 80, autre adresse donc autre cookie) est ouvert avec un ticket à usage unique qu'il
// échange ici depuis la même machine. PORTAL_HFLOW_URL (server.env) : adresse de H-Flow pour les postes ;
// à défaut, le port 4310 (H-Flow à jour, avec /vendeur) du nom ou de l'adresse utilisé pour ouvrir le
// portail (suit un changement d'IP). Le port 80 sert une ancienne version de H-Flow.
// Une adresse configurée sans port (ex. http://house/) visait le port 80 : elle passe aussi sur le 4310.
const PORTAL_HFLOW_URL = (() => {
  const raw = String(process.env.PORTAL_HFLOW_URL || '').trim();
  if (!raw) return '';
  try { const u = new URL(raw); if (!u.port) u.port = '4310'; return u.href.replace(/\/*$/, '/'); } catch { return ''; }
})();
// Page en https (House Insight sur :4443) : H-Flow en HTTPS (port 4311, même certificat House Store),
// sinon le navigateur bloque l'affichage dans House Insight et la caméra de la tablette.
const PORTAL_HFLOW_HTTPS_PORT = Number(process.env.PORTAL_HFLOW_HTTPS_PORT || 4311);
const portalHflowUrl = (req) => (req.secure
  ? `https://${req.hostname}:${PORTAL_HFLOW_HTTPS_PORT}/`
  : PORTAL_HFLOW_URL || `http://${req.hostname}:4310/`);
const portalTickets = createTicketStore();
app.get('/api/portal/me', (req, res) => {
  const { who, username, status, code, error } = campaignsRouter.identify(req);
  if (status) return res.status(status).json({ code, error });
  // Le portail est la porte d'entrée : un compte qui a au moins une application y entre,
  // même si « Portail » n'est pas coché pour son rôle (il y voit seulement ses applications).
  const apps = who ? appsFor(who) : [];
  if (!who || (!canAccessApp(who, 'portal') && !apps.length)) return res.status(403).json({ code: 'PORTAL_FORBIDDEN', error: `Le compte « ${username} » n’a aucun accès. Demandez-le à l’administrateur.` });
  res.json({
    user: { username: who.username, displayName: who.displayName || '', roleLabel: who.roleLabel },
    apps,
  });
});
app.get('/api/portal/open/hflow', (req, res) => {
  const { who, status } = campaignsRouter.identify(req);
  // Sans session House Insight (ex. application de bureau ouverte sans connexion) : écran de connexion
  // du portail, qui revient ici une fois connecté. « / » afficherait le JSON de l'API dans l'iframe.
  if (status || !who) return res.redirect(302, `/portail/?next=${encodeURIComponent(req.originalUrl)}`);
  if (!canAccessApp(who, 'hflow')) return res.status(403).type('text/plain; charset=utf-8').send('Accès à H-Flow non autorisé pour ce compte.');
  const ticket = portalTickets.issue({ username: who.username, displayName: who.displayName || '', isAdmin: who.permissions.has('admin'), role: who.hflowRole || (who.permissions.has('admin') ? 'admin' : 'vendeur') });
  campaignsRouter.log({ user: who.displayName || who.username, action: 'Ouverture H-Flow depuis le portail' });
  res.redirect(302, `${portalHflowUrl(req)}api/auth/hi-sso?t=${ticket}`);
});
// H-Social (port 4320, 4321 en https) : même nom ou adresse que la page, même protocole.
// Lagora n'a pas de comptes ni de mot de passe : on y entre avec un ticket à usage unique, vérifié ici depuis la même machine.
const PORTAL_HSOCIAL_HTTPS_PORT = Number(process.env.PORTAL_HSOCIAL_HTTPS_PORT || 4321);
const PORTAL_HSOCIAL_HTTP_PORT = Number(process.env.PORTAL_HSOCIAL_HTTP_PORT || 4320);
const LAGORA_LOCAL_URL = `http://127.0.0.1:${PORTAL_HSOCIAL_HTTP_PORT}`;
// Compte autorisé pour une application à ticket ; « serveur » = poste serveur, administrateur sans connexion (voir isServerLocal).
const ticketProfile = (username, appKey) => {
  const profile = campaignsAccounts.profileFor(username)
    || (username === 'serveur' && !campaignsAccounts.hasAccount(username) ? campaignsAccounts.profileFor(username, { serverLocal: true }) : null);
  return profile && canAccessApp(profile, appKey) ? profile : null;
};
const lagoraProfile = (username) => ticketProfile(username, 'hsocial');
const lagoraTicket = (who) => portalTickets.issue({ app: 'hsocial', username: who.username });
app.get('/api/portal/hsocial-ticket/:ticket', (req, res) => {
  if (!isLoopbackIp(getClientIp(req))) return res.status(404).json({ error: 'Introuvable.' });
  const payload = portalTickets.consume(req.params.ticket);
  if (payload?.app !== 'hsocial') return res.status(404).json({ error: 'Ticket inconnu ou expiré.' });
  if (!lagoraProfile(payload.username)) return res.status(403).json({ error: 'Accès à Lagora retiré.' });
  res.json({ username: payload.username });
});
app.get('/api/portal/hsocial-access/:username', (req, res) => {
  if (!isLoopbackIp(getClientIp(req))) return res.status(404).json({ error: 'Introuvable.' });
  const profile = lagoraProfile(req.params.username);
  res.json({ allowed: !!profile, menus: profile ? lagoraMenus(profile) : [] });
});
app.get('/api/portal/open/hsocial', async (req, res) => {
  const { who, status } = campaignsRouter.identify(req);
  if (status || !who) return res.redirect(302, `/portail/?next=${encodeURIComponent(req.originalUrl)}`);
  if (!canAccessApp(who, 'hsocial')) return res.status(403).type('text/plain; charset=utf-8').send('Accès à H-Social non autorisé pour ce compte.');
  // Ancienne version de Lagora (avant redémarrage) : pas d'entrée par ticket, elle demande encore son mot de passe.
  const sso = await fetch(`${LAGORA_LOCAL_URL}/sso`, { redirect: 'manual', signal: AbortSignal.timeout(4000) }).then((r) => r.headers.get('x-lagora-sso') === '1', () => false);
  const target = req.secure ? `https://${req.hostname}:${PORTAL_HSOCIAL_HTTPS_PORT}/` : `http://${req.hostname}:${PORTAL_HSOCIAL_HTTP_PORT}/`;
  res.set('Cache-Control', 'no-store').redirect(302, sso ? `${target}sso?t=${lagoraTicket(who)}` : target);
});
// Cadran (port 4330, 4331 en https) : rapports Sage. Même entrée par ticket que Lagora, sans compte ni mot de passe.
const PORTAL_CADRAN_HTTPS_PORT = Number(process.env.PORTAL_CADRAN_HTTPS_PORT || 4331);
const PORTAL_CADRAN_HTTP_PORT = Number(process.env.PORTAL_CADRAN_HTTP_PORT || 4330);
app.get('/api/portal/cadran-ticket/:ticket', (req, res) => {
  if (!isLoopbackIp(getClientIp(req))) return res.status(404).json({ error: 'Introuvable.' });
  const payload = portalTickets.consume(req.params.ticket);
  if (payload?.app !== 'cadran') return res.status(404).json({ error: 'Ticket inconnu ou expiré.' });
  if (!ticketProfile(payload.username, 'cadran')) return res.status(403).json({ error: 'Accès à Cadran retiré.' });
  res.json({ username: payload.username });
});
app.get('/api/portal/cadran-access/:username', (req, res) => {
  if (!isLoopbackIp(getClientIp(req))) return res.status(404).json({ error: 'Introuvable.' });
  res.json({ allowed: !!ticketProfile(req.params.username, 'cadran') });
});
app.get('/api/portal/open/cadran', (req, res) => {
  const { who, status } = campaignsRouter.identify(req);
  if (status || !who) return res.redirect(302, `/portail/?next=${encodeURIComponent(req.originalUrl)}`);
  if (!canAccessApp(who, 'cadran')) return res.status(403).type('text/plain; charset=utf-8').send('Accès à Cadran non autorisé pour ce compte.');
  const target = req.secure ? `https://${req.hostname}:${PORTAL_CADRAN_HTTPS_PORT}/` : `http://${req.hostname}:${PORTAL_CADRAN_HTTP_PORT}/`;
  res.set('Cache-Control', 'no-store').redirect(302, `${target}sso?t=${portalTickets.issue({ app: 'cadran', username: who.username })}`);
});
// Chiffres affichés dans les tuiles du portail. Les autres tuiles lisent les routes de leur module
// (voir web/portail/index.html). En cas d'échec, la tuile garde sa description.
const PORTAL_FIGURES_TTL_MS = 2 * 60_000;
const portalFigures = new Map();
const cachedPortalFigure = (key, fn) => {
  const now = Date.now();
  for (const [k, v] of portalFigures) if (v.until <= now) portalFigures.delete(k);
  const hit = portalFigures.get(key);
  if (hit) return hit.promise;
  const promise = fn();
  portalFigures.set(key, { promise, until: now + PORTAL_FIGURES_TTL_MS });
  promise.catch(() => portalFigures.delete(key));
  return promise;
};
// Retrait : mêmes commandes que l'écran « Commandes à préparer » de ce compte, lues avec son propre ticket.
async function portalOrdersToPrepare(who) {
  const base = 'http://127.0.0.1:4310/api';
  const ticket = portalTickets.issue({ username: who.username, displayName: who.displayName || '', isAdmin: who.permissions.has('admin'), role: who.hflowRole || (who.permissions.has('admin') ? 'admin' : 'vendeur') });
  const login = await fetch(`${base}/auth/hi-sso?t=${ticket}`, { redirect: 'manual', signal: AbortSignal.timeout(8000) });
  const cookie = (login.headers.getSetCookie?.() || []).map((c) => c.split(';')[0]).find((c) => c.startsWith('hflow_session='));
  if (!cookie) throw new Error('Connexion à Retrait refusée.');
  try {
    const response = await fetch(`${base}/orders`, { headers: { Cookie: cookie }, signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw new Error(`Retrait : HTTP ${response.status}`);
    const { orders } = await response.json();
    return orders.filter((o) => o.status === 'a_preparer' || o.status === 'en_preparation').length;
  } finally {
    fetch(`${base}/auth/logout`, { method: 'POST', headers: { Cookie: cookie }, signal: AbortSignal.timeout(5000) }).catch(() => {});
  }
}
// Lagora : date et heure (Nouméa) de la prochaine publication programmée, toutes marques, 14 jours à venir ; '' sans publication.
async function portalNextPost(who) {
  const login = await fetch(`${LAGORA_LOCAL_URL}/sso?t=${lagoraTicket(who)}`, { redirect: 'manual', signal: AbortSignal.timeout(8000) });
  const cookie = (login.headers.getSetCookie?.() || []).map((c) => c.split(';')[0]).find((c) => c.startsWith('hsocial='));
  if (!cookie) throw new Error('Entrée dans Lagora refusée.');
  const read = async (route) => {
    const response = await fetch(`${LAGORA_LOCAL_URL}${route}`, { headers: { Cookie: cookie }, signal: AbortSignal.timeout(60000) });
    if (!response.ok) throw new Error(`Lagora : HTTP ${response.status}`);
    return response.json();
  };
  // Chaque date est écrite à l'heure de sa marque (Nouméa, Tahiti…) : comparaison en temps réel, réponse en ISO.
  const localIn = (d, timeZone) => new Date(d).toLocaleString('sv-SE', { timeZone }).replace(' ', 'T');
  const toInstant = (text, timeZone) => { const utc = Date.parse(`${text.slice(0, 19)}Z`); return utc - (Date.parse(`${localIn(utc, timeZone)}Z`) - utc); };
  const now = Date.now();
  const { brands } = await read('/api/brands');
  const dates = await Promise.all(brands.map(async (b) => {
    const { posts } = await read(`/api/posts?${new URLSearchParams({ brandId: b.id, from: localIn(now, b.timezone).slice(0, 10), to: localIn(now + 14 * 86400_000, b.timezone).slice(0, 10), timezone: b.timezone })}`);
    return posts.filter((p) => p.status === 'PENDING' && p.date).map((p) => toInstant(p.date, p.raw?.publicationDate?.timezone || b.timezone));
  }));
  const next = Math.min(...dates.flat().filter((t) => t > now));
  return Number.isFinite(next) ? new Date(next).toISOString() : '';
}
app.get('/api/portal/chiffres/:id', async (req, res) => {
  const { who, status, code, error } = campaignsRouter.identify(req);
  if (status || !who) return res.status(status || 403).json({ code, error });
  const id = req.params.id;
  const appKey = { hflow: 'hflow', inventaire: 'store', hsocial: 'hsocial' }[id];
  if (!appKey) return res.status(404).json({ error: 'Chiffre inconnu.' });
  if (!canAccessApp(who, appKey)) return res.status(403).json({ error: 'Outil non autorisé pour ce compte.' });
  // Lagora : date lue dans son planning, réservée aux rôles qui ont l'Accueil ou le Calendrier.
  if (id === 'hsocial' && !lagoraMenus(who).some((m) => m === 'ensemble' || m === 'calendrier')) return res.status(403).json({ error: 'Planning non autorisé pour ce compte.' });
  // Encaissements du jour : mêmes comptes que le point de 12 h / 18 h (administrateurs et rôles réglés, gérants par défaut).
  if (id === 'inventaire' && !cashDigestRecipient(who, cashDigest.config().roles)) return res.status(403).json({ error: 'Réservé à la direction.' });
  try {
    const value = id === 'hflow'
      ? await cachedPortalFigure(`hflow|${who.username}|${who.hflowRole || ''}`, () => portalOrdersToPrepare(who))
      : id === 'hsocial' ? await cachedPortalFigure('hsocial', () => portalNextPost(who))
        : Math.round((await getDayCashPayload()).totalAmount);
    res.set('Cache-Control', 'no-store').json({ value });
  } catch (e) {
    console.error(`[portail] chiffre ${id} :`, e.message);
    res.status(502).json({ error: 'Chiffre indisponible.' });
  }
});
// Droits H-Flow relus pour les sessions nominatives, même après modification de rôle.
app.get('/api/portal/hflow-access/:username', (req,res) => {
  if (!isLoopbackIp(getClientIp(req))) return res.status(404).json({error:'Introuvable.'});
  const profile = campaignsAccounts.profileFor(req.params.username);
  const managed = !!profile || campaignsAccounts.hasAccount(req.params.username);
  res.json({managed,allowed:!!profile && canAccessApp(profile,'hflow'),role:profile?.isAdmin ? 'admin' : (profile?.hflowRole || 'vendeur')});
});
// Connexions H-Flow par les comptes House Insight (uniquement H-Flow sur ce poste) :
// { code } = pavé du quai (le code seul identifie le compte), { username, password | pin } = compte nominatif.
app.post('/api/portal/hflow-login', express.json(), (req, res) => {
  if (!isLoopbackIp(getClientIp(req))) return res.status(404).json({ error: 'Introuvable.' });
  const code = String(req.body?.code ?? '').trim();
  const result = code
    ? campaignsAccounts.authenticateCode(code)
    : (req.body?.pin ? campaignsAccounts.authenticate(req.body?.username, req.body.pin, 'pin') : campaignsAccounts.authenticate(req.body?.username, req.body?.password));
  if (!result.ok) return res.status(result.status === 404 ? 401 : (result.status || 401)).json({ code: result.code, error: result.status === 404 ? 'Identifiants invalides' : result.error });
  const profile = campaignsAccounts.profileFor(result.username);
  if (!profile || !canAccessApp(profile, 'hflow')) return res.status(403).json({ error: 'Accès à H-Flow non autorisé pour ce compte.' });
  res.json({ username: profile.username, displayName: profile.displayName || '', isAdmin: profile.isAdmin, role: profile.isAdmin ? 'admin' : (profile.hflowRole || 'vendeur') });
});
// Échange du ticket : uniquement H-Flow sur ce poste (les requêtes relayées pour http://house portent l'IP réelle).
app.get('/api/portal/hflow-ticket/:ticket', (req, res) => {
  if (!isLoopbackIp(getClientIp(req))) return res.status(404).json({ error: 'Introuvable.' });
  const payload = portalTickets.consume(req.params.ticket);
  if (!payload || payload.app) return res.status(404).json({ error: 'Ticket inconnu ou expiré.' });
  const profile = campaignsAccounts.profileFor(payload.username);
  if (!profile || !canAccessApp(profile,'hflow')) return res.status(403).json({error:'Accès H-Flow retiré.'});
  res.json({...payload, role:profile.isAdmin ? 'admin' : (profile.hflowRole || 'vendeur')});
});
app.use('/api/supplier-images', createSupplierImagesRouter({
  offlineCacheDir: OFFLINE_CACHE_DIR,
  defaultRoot: process.env.SUPPLIER_IMAGES_ROOT || '',
  port: PORT,
}));
app.use('/api/arrivals-selection', createArrivalsSelectionRouter({
  internalApiBase: `http://127.0.0.1:${PORT}`,
  runReportingQuery: (query, params) => runReportingQuery(query, params),
  runQuery: (query, params) => runQuery(query, params),
  isReportingEnabled: () => SAGE_REPORTING_ENABLED,
  tables: { lines: TABLE_SALES_LINES, suppliers: TABLE_SUPPLIERS, products: TABLE_PRODUCTS, families: TABLE_FAMILIES, artSuppliers: TABLE_ART_SUPPLIERS, stock: TABLE_STOCK },
  // Réceptions = BL achat + factures achat (pas les bons de commande encore ouverts).
  receiptDocTypes: [...new Set([...SAGE_PURCHASE_DELIVERY_DOC_TYPES, ...SAGE_PURCHASE_INVOICE_DOC_TYPES])],
}));
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: PS_IMAGE_UPLOAD_MAX_MB * 1024 * 1024,
    files: PS_IMAGE_UPLOAD_MAX_FILES,
  },
});
const uploadAssistantXlsx = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: ASSISTANT_XLSX_UPLOAD_MAX_MB * 1024 * 1024,
    files: 1,
  },
});

app.get('/', (req, res) => {
  // http://house et http://outils.house-store.com (alias DNS -> PCARNAUD2, relayés par H-Flow sur le
  // port 80) : portail des outils.
  // Les anciens noms du planificateur (house-campagne, campagnes:4000) mènent toujours à /campagne.
  const host = String(req.hostname || '');
  if (/^(house|outils)(\.|$)/i.test(host)) return res.sendFile(path.join(PORTAL_PAGE_DIR, 'index.html'));
  if (/^(campagnes|house-campagne)(\.|$)/i.test(host)) return res.redirect(302, '/campagne');
  res.json({
    ok: true,
    service: 'HubMarketing API',
    sageMode: SAGE_CONNECTOR_URL ? 'remote-connector' : 'local-sql',
    webApp: WEB_DIST_AVAILABLE ? '/app/' : null,
    docs: [
      '/api/sage/health',
      '/api/prestashop/health',
      '/api/unified/overview?limit=100',
      '/api/system/offline/status',
    ],
  });
});

// Web app static fallback (mobile/LAN friendly): http://IP:4000/app/
if (WEB_DIST_AVAILABLE) {
  app.use('/app', (req, res, next) => {
    const forwardedProto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
    const isHttpsRequest = req.secure || forwardedProto === 'https';
    if (!httpsRuntimeState.ready || isHttpsRequest) return next();
    // L'appli de bureau (coquille Electron) charge /app en HTTP : pas de redirection
    // vers le certificat local auto-signé. Les navigateurs (scan caméra) restent en HTTPS.
    if (/\bElectron\//.test(String(req.headers['user-agent'] || ''))) return next();
    const hostRaw = String(req.headers.host || '').trim();
    const hostName = hostRaw.includes(':') ? hostRaw.split(':')[0] : hostRaw;
    const safeHost = hostName || 'localhost';
    const target = `https://${safeHost}:${HTTPS_PORT}${req.originalUrl || '/app/'}`;
    return res.redirect(307, target);
  });
  const sendWebIndex = (_req, res) => sendWebDistFile(res, WEB_DIST_INDEX, { cache: false });
  const sendWebAsset = (req, res) => {
    let relPath = '';
    try {
      relPath = decodeURIComponent(String(req.path || '').replace(/^\/app\/+/, '').trim());
    } catch {
      return res.status(400).send('Bad request');
    }
    const absolutePath = safeResolveWebDistFile(relPath);
    if (!absolutePath) return res.status(400).send('Bad request');
    return sendWebDistFile(res, absolutePath, { cache: true });
  };

  const MOVED_TO_STORE = { inventory: '/inventaire/?tab=inventaires', labels: '/inventaire/?tab=etiquettes' };
  app.get('/app/index.html', (_req, res) => {
    sendWebIndex(_req, res);
  });
  // Une seule route pour /app et /app/ : Express les confond, une route « /app » placée avant masquerait la redirection.
  app.get('/app', (req, res) => {
    // Inventaire mobile et Étiquettes ont quitté House Insight : anciens raccourcis renvoyés vers House Store.
    const moved = MOVED_TO_STORE[String(req.query.standalone || '').toLowerCase()];
    if (moved) return res.redirect(302, moved);
    return sendWebIndex(req, res);
  });
  app.get(/^\/inventory(\/.*)?$/, (_req, res) => res.redirect(302, MOVED_TO_STORE.inventory));
  app.get('/app/vite.svg', (req, res) => {
    sendWebAsset(req, res);
  });
  // Appli installable House Insight (PWA) : manifest + icônes (public/manifest.webmanifest, public/pwa/).
  app.get('/app/manifest.webmanifest', (_req, res) => {
    sendWebDistFile(res, path.join(WEB_DIST_DIR, 'manifest.webmanifest'), { cache: false });
  });
  app.get(/^\/app\/pwa\/[\w.-]+\.png$/, (req, res) => {
    sendWebAsset(req, res);
  });
  app.get(/^\/app\/assets\/.+$/, (req, res) => {
    sendWebAsset(req, res);
  });
  // Express 5 / path-to-regexp v8: avoid unnamed wildcard patterns like '/app/*'
  app.get(/^\/app\/.+$/, (_req, res) => {
    sendWebIndex(_req, res);
  });
}

const responseCache = new Map();
const inFlightCache = new Map();
let lastSyncRunAt = 0;
let syncInProgress = false;
let offlineWarmupInProgress = false;
let offlineWarmupLast = null;

function isSageConnectorEnabled() {
  return !!SAGE_CONNECTOR_URL;
}

// Driver, pools (principal, HOUSE_REPORTING, compte de synchro) et runQuery/runReportingQuery/
// runReportingSyncQuery : voir modules/sage-pool.js (créés après dbConfig).

// ===== Synchro incrémentale : HOUSE (SRV-SAGE, source officielle) -> HOUSE_REPORTING =====
// Lecture sur la source via le pool principal (runQuery, déjà utilisé partout ailleurs).
// Écriture sur HOUSE_REPORTING via un compte dédié (reporting_sync), jamais sur HOUSE.

// msnodesqlv8 est peu fiable sur l'inférence/le typage natif des paramètres (NULL,
// precision decimal, binaire...). Plutôt que de lutter contre le driver, on suit le
// même pattern que le reste de cette appli (TRY_CONVERT/CAST partout) : chaque valeur
// est liée comme texte (NVarChar), et convertie vers le vrai type de la colonne côté SQL.
const reportingColumnDataTypesCache = new Map();
const DATE_SQL_TYPES = new Set(['date', 'datetime', 'datetime2', 'smalldatetime', 'time', 'datetimeoffset']);
const BINARY_SQL_TYPES = new Set(['varbinary', 'binary', 'image']);

async function getReportingColumnDataTypes(tableName) {
  if (reportingColumnDataTypesCache.has(tableName)) return reportingColumnDataTypesCache.get(tableName);
  const cols = await runReportingSyncQuery(
    `SELECT COLUMN_NAME, DATA_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME = @tableName`,
    { tableName }
  );
  const map = new Map();
  for (const col of cols) {
    map.set(col.COLUMN_NAME, String(col.DATA_TYPE || '').toLowerCase());
  }
  reportingColumnDataTypesCache.set(tableName, map);
  return map;
}

const INT_SQL_TYPES = new Set(['bigint', 'int', 'smallint', 'tinyint']);
const NUMERIC_SQL_TYPES = new Set(['decimal', 'numeric', 'money', 'smallmoney', 'float', 'real']);

// Après plusieurs impasses avec le système de paramètres liés de msnodesqlv8 (NULL non
// typé, precision decimal, et un bug non élucidé de "variable déjà déclarée" dès qu'une
// table a beaucoup de colonnes), on génère du SQL avec valeurs littérales échappées.
// Sûr ici : la donnée vient de notre propre HOUSE (Sage), jamais d'une entrée utilisateur
// externe — ce n'est pas un endpoint exposé, juste un pipeline interne HOUSE -> HOUSE_REPORTING.
function sqlLiteral(dataType, value) {
  if (value === null || value === undefined) return 'NULL';
  if (BINARY_SQL_TYPES.has(dataType)) {
    const buf = Buffer.isBuffer(value) ? value : Buffer.from(String(value));
    return `0x${buf.toString('hex')}`;
  }
  if (INT_SQL_TYPES.has(dataType) || NUMERIC_SQL_TYPES.has(dataType)) {
    const n = Number(value);
    return Number.isFinite(n) ? String(n) : 'NULL';
  }
  if (dataType === 'bit') return value ? '1' : '0';
  if (DATE_SQL_TYPES.has(dataType)) {
    const d = value instanceof Date ? value : new Date(value);
    return Number.isNaN(d.getTime()) ? 'NULL' : `TRY_CONVERT(datetime2(3), '${d.toISOString()}', 126)`;
  }
  return `N'${String(value).replace(/'/g, "''")}'`;
}

async function runReportingSyncQueryTyped(query, typedParams = {}) {
  const p = await getReportingSyncPool();
  const req = p.request();
  Object.entries(typedParams).forEach(([k, { type, value }]) => {
    if (type) req.input(k, type, value);
    else req.input(k, value);
  });
  const result = await req.query(query);
  return result.recordset;
}

const REPORTING_SYNC_BATCH_SIZE = Number(process.env.REPORTING_SYNC_BATCH_SIZE || 5000);
const REPORTING_SYNC_INTERVAL_MS = Number(process.env.REPORTING_SYNC_INTERVAL_MS || 60_000);

// Tables Sage suivies par cbModification (date posée par les triggers Sage à chaque insertion ET
// modification). cbMarq est une colonne IDENTITY : elle ne bouge jamais quand une ligne est modifiée
// (transformation BC -> BL -> facture, clôture ticket -> facture, changement de prix…), si bien qu'un
// delta sur cbMarq ne captait que les créations (constaté le 15/10/2026 : 53 lignes d'achat restées en
// bon de commande dans le reporting, 56 prix de vente différents). P_REGLEMENT n'a pas de cbModification
// et reste sur cbMarq ; H_PROMO_ARTICLE (table maison) est suivie par SnapshotDate.
// Les suppressions dans Sage sont rattrapées par la réconciliation de nuit (reconcileReportingEntity).
const REPORTING_SYNC_ENTITIES = [
  { name: 'F_DOCLIGNE', keyColumns: ['DL_No'], deltaColumn: 'cbModification' },
  { name: 'F_DOCENTETE', keyColumns: ['DO_Piece', 'DO_Type', 'DO_Domaine'], deltaColumn: 'cbModification' },
  { name: 'F_ARTICLE', keyColumns: ['AR_Ref'], deltaColumn: 'cbModification' },
  { name: 'F_TARIF', keyColumns: ['TF_No'], deltaColumn: 'cbModification' },
  { name: 'F_TARIFSELECT', keyColumns: ['TF_No', 'TS_Ref'], deltaColumn: 'cbModification' },
  { name: 'F_COMPTET', keyColumns: ['CT_Num'], deltaColumn: 'cbModification' },
  { name: 'F_CREGLEMENT', keyColumns: ['RG_No'], deltaColumn: 'cbModification' },
  { name: 'P_REGLEMENT', keyColumns: ['cbIndice'], deltaColumn: 'cbMarq' },
  { name: 'F_ARTFOURNISS', keyColumns: ['AR_Ref', 'CT_Num'], deltaColumn: 'cbModification' },
  { name: 'F_FAMILLE', keyColumns: ['FA_CodeFamille'], deltaColumn: 'cbModification' },
  { name: 'H_PROMO_ARTICLE', keyColumns: ['HPA_Id'], deltaColumn: 'SnapshotDate', deltaIsDate: true },
  // Heure réelle du ticket de caisse (TA_Date/TA_Heure) : cbCreation sur F_DOCLIGNE/F_DOCENTETE ne reflète
  // que le moment où le ticket est transformé en facture (traitement groupé), pas l'heure de vente réelle.
  { name: 'F_TICKETARCHIVE', keyColumns: ['TA_Piece'], deltaColumn: 'cbModification' },
];
const REPORTING_SAGE_ENTITIES = REPORTING_SYNC_ENTITIES.filter((e) => !e.deltaIsDate);
// Relecture des dernières minutes à chaque passage : une transaction peut valider après qu'une autre,
// plus récente, a déjà fait avancer le curseur.
const REPORTING_SYNC_OVERLAP_MS = Number(process.env.REPORTING_SYNC_OVERLAP_MS || 2 * 60 * 1000);
// Au-delà de ce nombre de lignes dans la marge, c'est une modification en masse déjà copiée : pas de relecture
// (constaté le 03/11/2026 : 4 134 articles relus à chaque passage, API figée jusqu'à 2 min).
const REPORTING_SYNC_OVERLAP_MAX_ROWS = Number(process.env.REPORTING_SYNC_OVERLAP_MAX_ROWS || 500);
// Un curseur cbModification est une date en ms (> 2001) ; en dessous, c'est un ancien curseur cbMarq.
const REPORTING_MOD_CURSOR_MIN_MS = Date.UTC(2001, 0, 1);
const REPORTING_NIGHTLY_HOUR = Number(process.env.REPORTING_NIGHTLY_HOUR ?? 2);
// Le pilote renvoie les datetime SQL sans fuseau (heure murale lue comme UTC) : on reformate de même.
const toSqlDateText = (ms) => new Date(ms).toISOString().replace('T', ' ').replace('Z', '');
const sqlKeyLiteral = (value) => (
  typeof value === 'number' && Number.isFinite(value) ? String(value) : `N'${String(value ?? '').replace(/'/g, "''")}'`
);
const reportingKeyOf = (row, keyColumns) => keyColumns.map((k) => String(row[k] ?? '')).join('\u0001');
const reportingKeyWhere = (rows, keyColumns) => rows
  .map((row) => `(${keyColumns.map((k) => `${quoteSqlIdent(k)} = ${sqlKeyLiteral(row[k])}`).join(' AND ')})`)
  .join(' OR ');

async function getSyncState(entityName) {
  const rows = await runReportingSyncQuery(
    'SELECT LastKey, LastSuccess, RowsLastRun FROM dbo.SyncState WHERE EntityName = @name',
    { name: entityName }
  );
  return rows?.[0] || { LastKey: 0, LastSuccess: null, RowsLastRun: 0 };
}

async function setSyncState(entityName, { lastKey, rowsCount, error } = {}) {
  const sqlDriver = await getSqlDriver();
  await runReportingSyncQueryTyped(
    `UPDATE dbo.SyncState
     SET LastSync = SYSDATETIME(),
         LastKey = ISNULL(@lastKey, LastKey),
         LastSuccess = CASE WHEN @error IS NULL THEN SYSDATETIME() ELSE LastSuccess END,
         LastError = @error,
         RowsLastRun = @rowsCount
     WHERE EntityName = @name`,
    {
      name: { type: sqlDriver.VarChar(100), value: entityName },
      lastKey: { type: sqlDriver.BigInt, value: lastKey ?? null },
      error: { type: sqlDriver.NVarChar(sqlDriver.MAX), value: error || null },
      rowsCount: { type: sqlDriver.Int, value: rowsCount ?? 0 },
    }
  );
}

// UPSERT générique (MERGE ligne par ligne) : les volumes de delta incrémental sont
// modestes (quelques dizaines/centaines de lignes par minute), pas besoin de batch bulk.
async function upsertReportingRows(tableName, keyColumns, rows) {
  if (!rows.length) return;
  const columnDataTypes = await getReportingColumnDataTypes(tableName);
  // Une même clé ne doit apparaître qu'une fois par MERGE (sinon erreur SQL) : on garde la dernière version.
  const byKey = new Map();
  for (const row of rows) byKey.set(keyColumns.map((k) => String(row[k] ?? '')).join('\u0001'), row);
  // MERGE par paquets de lignes (une requête pour REPORTING_UPSERT_BATCH lignes au lieu d'une par ligne :
  // le rattrapage du 15/10/2026 portait sur ~80 000 entêtes, à ~5 lignes/s en ligne à ligne).
  const groups = new Map(); // signature de colonnes -> lignes (SELECT * : en pratique une seule)
  for (const row of byKey.values()) {
    const signature = Object.keys(row).join(',');
    if (!groups.has(signature)) groups.set(signature, []);
    groups.get(signature).push(row);
  }
  for (const groupRows of groups.values()) {
    const columns = Object.keys(groupRows[0]);
    const nonKeyColumns = columns.filter((c) => !keyColumns.includes(c));
    const onClause = keyColumns
      .map((k) => `target.${quoteSqlIdent(k)} = src.${quoteSqlIdent(k)}`)
      .join(' AND ');
    const updateSet = nonKeyColumns.map((c) => `${quoteSqlIdent(c)} = src.${quoteSqlIdent(c)}`).join(', ')
      || `${quoteSqlIdent(keyColumns[0])} = src.${quoteSqlIdent(keyColumns[0])}`;
    const insertCols = columns.map((c) => quoteSqlIdent(c)).join(', ');
    const insertVals = columns.map((c) => `src.${quoteSqlIdent(c)}`).join(', ');
    for (const batch of chunk(groupRows, REPORTING_UPSERT_BATCH)) {
      const source = batch
        .map((row) => `SELECT ${columns.map((c) => `${sqlLiteral(columnDataTypes.get(c), row[c])} AS ${quoteSqlIdent(c)}`).join(', ')}`)
        .join('\n UNION ALL ');
      await runReportingSyncQuery(`
        MERGE INTO dbo.${quoteSqlIdent(tableName)} AS target
        USING (${source}) AS src
        ON ${onClause}
        WHEN MATCHED THEN UPDATE SET ${updateSet}
        WHEN NOT MATCHED THEN INSERT (${insertCols}) VALUES (${insertVals});
      `);
    }
  }
}
const REPORTING_UPSERT_BATCH = Math.max(1, Number(process.env.REPORTING_UPSERT_BATCH || 100));

let reportingSyncInProgress = false;
async function syncReportingDeltasOnce() {
  if (!REPORTING_SYNC_ENABLED || reportingSyncInProgress) return;
  reportingSyncInProgress = true;
  try {
    for (const entity of REPORTING_SYNC_ENTITIES) {
      try {
        const state = await getSyncState(entity.name);
        let sourceRows;
        let newLastKey;

        if (entity.deltaColumn === 'cbModification') {
          const lastMs = Number(state.LastKey || 0);
          if (lastMs < REPORTING_MOD_CURSOR_MIN_MS) {
            // Passage de cbMarq à cbModification : rattrapage complet par comparaison avec Sage.
            const result = await reconcileReportingEntity(entity, { deletions: false });
            await setSyncState(entity.name, { lastKey: result.maxModMs, rowsCount: result.upserted, error: null });
            console.log(`[reporting-sync] ${entity.name}: rattrapage initial, ${result.upserted} ligne(s) mise(s) à jour`);
            continue;
          }
          // Curseur à jour (dernier lot incomplet) et dernière modification récente : on relit une marge,
          // pour les transactions validées en retard. Sinon (rattrapage, ou table sans modification
          // récente), on repart strictement après le curseur, sans relire les mêmes lignes à chaque passage.
          // Heure murale lue comme UTC, même convention que les dates renvoyées par le pilote.
          const nowWallMs = Date.now() - new Date().getTimezoneOffset() * 60_000;
          let caughtUp = Number(state.RowsLastRun || 0) < REPORTING_SYNC_BATCH_SIZE
            && nowWallMs - lastMs < REPORTING_SYNC_OVERLAP_MS * 2;
          if (caughtUp) {
            // Marge remplie par une modification en masse, déjà copiée : on ne la relit pas.
            const overlapCount = await runQuery(
              `SELECT COUNT(*) AS n FROM dbo.${quoteSqlIdent(entity.name)}
               WHERE cbModification >= CONVERT(datetime, @fromText, 121) AND cbModification <= CONVERT(datetime, @lastText, 121)`,
              { fromText: toSqlDateText(lastMs - REPORTING_SYNC_OVERLAP_MS), lastText: toSqlDateText(lastMs) }
            );
            if (Number(overlapCount?.[0]?.n || 0) > REPORTING_SYNC_OVERLAP_MAX_ROWS) caughtUp = false;
          }
          const fromMs = caughtUp ? lastMs - REPORTING_SYNC_OVERLAP_MS : lastMs;
          sourceRows = await runQuery(
            `SELECT TOP (${REPORTING_SYNC_BATCH_SIZE}) * FROM dbo.${quoteSqlIdent(entity.name)}
             WHERE cbModification ${caughtUp ? '>=' : '>'} CONVERT(datetime, @fromText, 121)
             ORDER BY cbModification`,
            { fromText: toSqlDateText(fromMs) }
          );
          const maxMs = sourceRows.reduce((max, r) => Math.max(max, new Date(r.cbModification).getTime() || 0), lastMs);
          if (sourceRows.length >= REPORTING_SYNC_BATCH_SIZE) {
            // Lot plein : on complète avec toutes les lignes de la dernière date (modification en masse),
            // pour que le prochain passage puisse repartir strictement après elle.
            const sameDate = await runQuery(
              `SELECT * FROM dbo.${quoteSqlIdent(entity.name)} WHERE cbModification = CONVERT(datetime, @maxText, 121)`,
              { maxText: toSqlDateText(maxMs) }
            );
            const seen = new Set(sourceRows.map((r) => reportingKeyOf(r, entity.keyColumns)));
            sourceRows.push(...sameDate.filter((r) => !seen.has(reportingKeyOf(r, entity.keyColumns))));
          }
          newLastKey = maxMs;
        } else if (entity.deltaIsDate) {
          const lastDate = state.LastKey ? new Date(Number(state.LastKey)) : new Date(0);
          // msnodesqlv8 gère mal un paramètre Date natif non typé ("Type de donnée SQL
          // non valide") : on passe une chaîne ISO et on convertit côté SQL à la place.
          sourceRows = await runQuery(
            `SELECT TOP (${REPORTING_SYNC_BATCH_SIZE}) * FROM dbo.${quoteSqlIdent(entity.name)}
             WHERE ${quoteSqlIdent(entity.deltaColumn)} > CONVERT(datetime2(3), @lastDateIso, 126)
             ORDER BY ${quoteSqlIdent(entity.deltaColumn)}`,
            { lastDateIso: lastDate.toISOString() }
          );
          const maxDate = sourceRows.reduce((max, r) => {
            const d = new Date(r[entity.deltaColumn]);
            return d > max ? d : max;
          }, lastDate);
          newLastKey = maxDate.getTime();
        } else {
          const lastKey = Number(state.LastKey || 0);
          // lastKey est un entier généré en interne (jamais une entrée utilisateur) :
          // on l'inline plutôt que de le binder, msnodesqlv8 étant peu fiable sur les
          // paramètres numériques non typés (même souci que pour les dates ci-dessus).
          sourceRows = await runQuery(
            `SELECT TOP (${REPORTING_SYNC_BATCH_SIZE}) * FROM dbo.${quoteSqlIdent(entity.name)}
             WHERE ${quoteSqlIdent(entity.deltaColumn)} > ${lastKey}
             ORDER BY ${quoteSqlIdent(entity.deltaColumn)}`
          );
          newLastKey = sourceRows.length
            ? Math.max(lastKey, ...sourceRows.map((r) => Number(r[entity.deltaColumn]) || 0))
            : lastKey;
        }

        if (sourceRows.length) {
          await upsertReportingRows(entity.name, entity.keyColumns, sourceRows);
        }
        await setSyncState(entity.name, { lastKey: newLastKey, rowsCount: sourceRows.length, error: null });
        if (sourceRows.length) {
          console.log(`[reporting-sync] ${entity.name}: ${sourceRows.length} ligne(s) synchronisée(s)`);
        }
      } catch (entityError) {
        const message = String(entityError?.message || entityError);
        console.error(`[reporting-sync] ${entity.name}:`, message);
        await setSyncState(entity.name, { error: message }).catch(() => {});
      }
    }
    if (shouldRunNightlyReconcile()) await runNightlyReconcile();
    // reconcileRecentDocTypes() désactivé du cycle automatique : testé le 08/09/2026, un run a pris
    // plus de 4 minutes et fait passer le dashboard à 11s de latence (contre ~150-400ms normalement) —
    // trop coûteux pour tourner toutes les 60s sans plus d'investigation. La fonction reste disponible
    // pour un lancement manuel/ponctuel encadré, mais ne doit pas être rappelée ici sans revoir son coût.
  } finally {
    reportingSyncInProgress = false;
  }
}

// Comparaison complète Sage / reporting d'une table, par clé et date de modification : met à jour les
// lignes absentes ou modifiées et, si demandé, retire du reporting les lignes supprimées dans Sage.
// Sert au rattrapage initial (passage à cbModification) et à la réconciliation de nuit.
async function reconcileReportingEntity(entity, { deletions = true } = {}) {
  const table = `dbo.${quoteSqlIdent(entity.name)}`;
  const keys = entity.keyColumns.map((k) => quoteSqlIdent(k)).join(', ');
  const hasMod = entity.deltaColumn === 'cbModification';
  const versionSql = hasMod ? ', CONVERT(varchar(23), cbModification, 121) AS __v' : '';
  const [prodRows, replRows] = await Promise.all([
    runQuery(`SELECT ${keys}${versionSql} FROM ${table}`),
    runReportingQuery(`SELECT ${keys}${versionSql} FROM ${table}`),
  ]);
  const prodByKey = new Map((prodRows || []).map((r) => [reportingKeyOf(r, entity.keyColumns), r]));
  const replByKey = new Map((replRows || []).map((r) => [reportingKeyOf(r, entity.keyColumns), r]));

  // Sans date de modification (P_REGLEMENT, quelques lignes), on recopie toute la table.
  const toUpsert = [];
  for (const [key, row] of prodByKey) {
    const repl = replByKey.get(key);
    if (!hasMod || !repl || repl.__v !== row.__v) toUpsert.push(row);
  }
  let upserted = 0;
  for (const batch of chunk(toUpsert, 200)) {
    const fullRows = await runQuery(`SELECT * FROM ${table} WHERE ${reportingKeyWhere(batch, entity.keyColumns)}`);
    await upsertReportingRows(entity.name, entity.keyColumns, fullRows || []);
    upserted += (fullRows || []).length;
  }

  let removed = 0;
  if (deletions) {
    const gone = [...replByKey.entries()].filter(([key]) => !prodByKey.has(key)).map(([, row]) => row);
    for (const batch of chunk(gone, 200)) {
      await runReportingSyncQuery(`DELETE FROM ${table} WHERE ${reportingKeyWhere(batch, entity.keyColumns)}`);
      removed += batch.length;
    }
  }

  const maxModMs = hasMod
    ? (prodRows || []).reduce((max, r) => Math.max(max, Date.parse(`${String(r.__v || '').replace(' ', 'T')}Z`) || 0), 0)
    : 0;
  return { upserted, removed, maxModMs };
}

// Réconciliation de nuit (vers REPORTING_NIGHTLY_HOUR, heure du serveur) : rattrape les suppressions
// Sage et toute ligne qui aurait échappé au delta.
let lastNightlyReconcileDay = '';
const reportingDayKey = (d) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
function shouldRunNightlyReconcile() {
  const now = new Date();
  return now.getHours() === REPORTING_NIGHTLY_HOUR && lastNightlyReconcileDay !== reportingDayKey(now);
}
async function runNightlyReconcile() {
  lastNightlyReconcileDay = reportingDayKey(new Date());
  for (const entity of REPORTING_SAGE_ENTITIES) {
    try {
      const { upserted, removed } = await reconcileReportingEntity(entity, { deletions: true });
      if (upserted || removed) {
        console.log(`[reporting-sync] nuit ${entity.name}: ${upserted} ligne(s) mise(s) à jour, ${removed} retirée(s)`);
      }
    } catch (error) {
      console.error(`[reporting-sync] nuit ${entity.name}:`, String(error?.message || error));
    }
  }
}

// Deux dérives distinctes découvertes le 08/09/2026, toutes deux invisibles au sync incrémental basé
// sur cbMarq :
// 1) DO_Type sur F_DOCLIGNE/F_DOCENTETE passe de 6 ("ticket pas encore facturé/clôturé") à 7 ("facture")
//    à la clôture de caisse SANS que cbMarq ne bouge — des lignes restent figées à DO_Type=6 pour toujours.
// 2) cbMarq n'est pas strictement séquentiel sous écriture concurrente (une transaction avec un cbMarq
//    plus petit peut "commiter" après qu'une autre, avec un cbMarq plus grand, ait déjà fait avancer notre
//    curseur de sync) : certaines lignes ne sont alors JAMAIS captées par le delta incrémental — vérifié :
//    14 lignes F_DOCLIGNE manquantes en base sur une seule journée (07/09/2026), cbMarq pourtant bien
//    inférieur au curseur courant.
// On repasse donc périodiquement sur une fenêtre glissante récente, en comparant lignes ET entêtes contre
// la prod indépendamment de cbMarq, et on rattrape aussi bien les valeurs erronées que les lignes absentes.
const DOC_TYPE_RECONCILE_WINDOW_DAYS = Math.max(1, Number(process.env.DOC_TYPE_RECONCILE_WINDOW_DAYS || 14));

const chunk = (arr, size) => {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
};

async function reconcileRecentDocTypes() {
  if (!REPORTING_SYNC_ENABLED) return;
  const since = new Date();
  since.setDate(since.getDate() - DOC_TYPE_RECONCILE_WINDOW_DAYS);
  const sinceIso = since.toISOString();
  let fixedTypes = 0;
  let insertedRows = 0;

  // 1) Comparaison légère (clé + DO_Type seulement) des deux côtés — pas de SELECT * ni de traitement
  // ligne par ligne ici, pour rester rapide même sur une fenêtre de plusieurs milliers de lignes.
  const [lineProd, lineRepl] = await Promise.all([
    runQuery(
      `SELECT DL_No, DO_Type FROM dbo.F_DOCLIGNE WHERE DO_Domaine = 0 AND DO_Date >= TRY_CONVERT(datetime2(3), @since, 126)`,
      { since: sinceIso }
    ),
    runReportingQuery(
      `SELECT DL_No, DO_Type FROM dbo.F_DOCLIGNE WHERE DO_Domaine = 0 AND DO_Date >= TRY_CONVERT(datetime2(3), @since, 126)`,
      { since: sinceIso }
    ),
  ]);
  const replLineTypes = new Map((lineRepl || []).map((r) => [Number(r.DL_No), Number(r.DO_Type)]));
  const lineTypeFixes = [];
  const lineMissingNo = [];
  for (const r of (lineProd || [])) {
    const dlNo = Number(r.DL_No);
    if (!replLineTypes.has(dlNo)) lineMissingNo.push(dlNo);
    else if (replLineTypes.get(dlNo) !== Number(r.DO_Type)) lineTypeFixes.push({ dlNo, type: Number(r.DO_Type) });
  }

  // 2) Corrections de DO_Type existantes : UNE requête groupée par lot (VALUES table), pas une par ligne.
  for (const batch of chunk(lineTypeFixes, 500)) {
    const values = batch.map((r) => `(${r.dlNo}, ${r.type})`).join(',');
    await runReportingSyncQuery(`
      UPDATE t SET DO_Type = v.DO_Type
      FROM dbo.F_DOCLIGNE t JOIN (VALUES ${values}) AS v(DL_No, DO_Type) ON v.DL_No = t.DL_No
    `);
    fixedTypes += batch.length;
  }

  // 3) Lignes réellement absentes (dérive de cbMarq sous écriture concurrente) : peu nombreuses en
  // pratique, on va chercher leur contenu complet et on les insère individuellement (upsert générique
  // sûr ici, DL_No étant une clé stable non affectée par la dérive de DO_Type).
  if (lineMissingNo.length) {
    for (const batch of chunk(lineMissingNo, 500)) {
      const missingRows = await runQuery(`SELECT * FROM dbo.F_DOCLIGNE WHERE DL_No IN (${batch.join(',')})`);
      if (missingRows?.length) {
        await upsertReportingRows('F_DOCLIGNE', ['DL_No'], missingRows);
        insertedRows += missingRows.length;
      }
    }
  }

  // Même logique pour F_DOCENTETE, avec (DO_Piece, DO_Domaine) comme clé stable — DO_Type exclu car
  // c'est justement le champ qui dérive (aucun doublon (DO_Piece, DO_Domaine) vérifié sur DO_Domaine=0).
  const [headProd, headRepl] = await Promise.all([
    runQuery(
      `SELECT DO_Piece, DO_Type FROM dbo.F_DOCENTETE WHERE DO_Domaine = 0 AND DO_Date >= TRY_CONVERT(datetime2(3), @since, 126)`,
      { since: sinceIso }
    ),
    runReportingQuery(
      `SELECT DO_Piece, DO_Type FROM dbo.F_DOCENTETE WHERE DO_Domaine = 0 AND DO_Date >= TRY_CONVERT(datetime2(3), @since, 126)`,
      { since: sinceIso }
    ),
  ]);
  const replHeadTypes = new Map((headRepl || []).map((r) => [String(r.DO_Piece || '').trim(), Number(r.DO_Type)]));
  const headTypeFixes = [];
  const headMissingPiece = [];
  for (const r of (headProd || [])) {
    const piece = String(r.DO_Piece || '').trim();
    if (!piece) continue;
    if (!replHeadTypes.has(piece)) headMissingPiece.push(piece);
    else if (replHeadTypes.get(piece) !== Number(r.DO_Type)) headTypeFixes.push({ piece, type: Number(r.DO_Type) });
  }
  for (const batch of chunk(headTypeFixes, 500)) {
    const values = batch.map((r) => `('${r.piece.replace(/'/g, "''")}', ${r.type})`).join(',');
    await runReportingSyncQuery(`
      UPDATE t SET DO_Type = v.DO_Type
      FROM dbo.F_DOCENTETE t JOIN (VALUES ${values}) AS v(DO_Piece, DO_Type) ON v.DO_Piece = t.DO_Piece
      WHERE t.DO_Domaine = 0
    `);
    fixedTypes += batch.length;
  }
  if (headMissingPiece.length) {
    const columnDataTypes = await getReportingColumnDataTypes('F_DOCENTETE');
    for (const batch of chunk(headMissingPiece, 200)) {
      const pieceList = batch.map((p) => `'${p.replace(/'/g, "''")}'`).join(',');
      const missingRows = await runQuery(`SELECT * FROM dbo.F_DOCENTETE WHERE DO_Domaine = 0 AND DO_Piece IN (${pieceList})`);
      for (const row of (missingRows || [])) {
        const columns = Object.keys(row);
        const selectSrc = columns.map((c) => `${sqlLiteral(columnDataTypes.get(c), row[c])} AS ${quoteSqlIdent(c)}`).join(', ');
        const insertCols = columns.map((c) => quoteSqlIdent(c)).join(', ');
        const insertVals = columns.map((c) => `src.${quoteSqlIdent(c)}`).join(', ');
        await runReportingSyncQuery(`
          MERGE INTO dbo.F_DOCENTETE AS target
          USING (SELECT ${selectSrc}) AS src
          ON target.DO_Piece = src.DO_Piece AND target.DO_Domaine = src.DO_Domaine
          WHEN NOT MATCHED THEN INSERT (${insertCols}) VALUES (${insertVals});
        `);
        insertedRows += 1;
      }
    }
  }

  if (fixedTypes || insertedRows) {
    console.log(`[reporting-sync] reconciliation fenêtre récente: ${fixedTypes} DO_Type corrigé(s), ${insertedRows} ligne(s) manquante(s) rattrapée(s)`);
  }
}

let reportingSyncTimer = null;
function startReportingSync() {
  if (!REPORTING_SYNC_ENABLED) {
    console.log('[reporting-sync] désactivé (SAGE_REPORTING_SYNC_CONNECTION_STRING manquant).');
    return;
  }
  if (reportingSyncTimer) return;
  console.log(`[reporting-sync] démarré, intervalle ${REPORTING_SYNC_INTERVAL_MS}ms`);
  syncReportingDeltasOnce().catch((e) => console.error('[reporting-sync] run initial:', e?.message || e));
  reportingSyncTimer = setInterval(() => {
    syncReportingDeltasOnce().catch((e) => console.error('[reporting-sync] run:', e?.message || e));
  }, REPORTING_SYNC_INTERVAL_MS);
}

function resetSageRuntimeCaches() {
  financeReads.clear();
  responseCache.clear();
  inFlightCache.clear();
  sageFamilyLabelsCache = { at: 0, map: new Map() };
  sageDepotLabelsCache = { at: 0, map: new Map(), labelColumn: '' };
}

async function applySageDevDatabaseSelection(databaseName = '') {
  const cleanDb = sanitizeSageDatabaseName(databaseName);
  if (!SAGE_DEV_SELECTOR_ENABLED) {
    throw new Error('Sélecteur de base Sage désactivé.');
  }
  if (!cleanDb) {
    throw new Error('Nom de base Sage invalide.');
  }
  sageDevRuntimeConfig = { selectedDatabase: cleanDb };
  dbConfig = buildActiveDbConfig();
  await closeSqlPool();
  resetSageRuntimeCaches();
  writeJsonFile(SAGE_DEV_CONFIG_PATH, sageDevRuntimeConfig);
  return cleanDb;
}

async function testSageConnectionForDatabase(databaseName = '') {
  const candidates = buildSageDatabaseCandidates(databaseName);
  if (candidates.length === 0) {
    throw new Error('Nom de base Sage invalide.');
  }
  const sqlDriver = await getSqlDriver();
  let lastError = null;
  for (const candidate of candidates) {
    const testPool = new sqlDriver.ConnectionPool({
      ...buildActiveDbConfig(),
      connectionString: replaceConnectionStringDatabase(DEFAULT_SAGE_CONNECTION_STRING, candidate),
    });
    try {
      await testPool.connect();
      const req = testPool.request();
      const result = await req.query('SELECT DB_NAME() AS dbName');
      return String(result?.recordset?.[0]?.dbName || candidate).trim() || candidate;
    } catch (error) {
      lastError = error;
    } finally {
      try {
        await testPool.close();
      } catch {}
    }
  }
  throw lastError || new Error('Connexion Sage impossible.');
}

async function listAvailableSageDatabases() {
  if (!SAGE_DEV_SELECTOR_ENABLED || isSageConnectorEnabled()) {
    return mergeSageDatabaseChoices(
      SAGE_DEV_PRESET_DATABASES,
      DEFAULT_SAGE_DATABASE ? [{ database: DEFAULT_SAGE_DATABASE, label: DEFAULT_SAGE_DATABASE }] : []
    );
  }
  const sqlDriver = await getSqlDriver();
  const masterPool = new sqlDriver.ConnectionPool({
    ...buildActiveDbConfig(),
    connectionString: replaceConnectionStringDatabase(DEFAULT_SAGE_CONNECTION_STRING, 'master'),
  });
  await masterPool.connect();
  try {
    const req = masterPool.request();
    const result = await req.query(`
      SELECT
        d.name AS databaseName
      FROM sys.databases d
      WHERE d.state_desc = 'ONLINE'
        AND d.name IS NOT NULL
      ORDER BY d.name ASC
    `);
    const includeKeys = new Set(
      (Array.isArray(SAGE_DEV_DB_DISCOVERY_INCLUDE) ? SAGE_DEV_DB_DISCOVERY_INCLUDE : [])
        .map((value) => sanitizeSageDatabaseName(value))
        .filter(Boolean)
        .map((value) => value.toLowerCase())
    );
    const discovered = (result?.recordset || [])
      .map((row) => sanitizeSageDatabaseName(row?.databaseName || ''))
      .filter(Boolean)
      .filter((name) => {
        if (includeKeys.size === 0) return true;
        const lower = name.toLowerCase();
        if (includeKeys.has(lower)) return true;
        return lower.includes('house');
      })
      .map((database) => ({ label: database, database }));
    return mergeSageDatabaseChoices(
      discovered,
      SAGE_DEV_PRESET_DATABASES,
      DEFAULT_SAGE_DATABASE ? [{ database: DEFAULT_SAGE_DATABASE, label: DEFAULT_SAGE_DATABASE }] : []
    );
  } finally {
    try {
      await masterPool.close();
    } catch {}
  }
}

// Pools des bases de session administrateur, getPool/runQuery et quoteSqlIdent : voir modules/sage-pool.js.
const normalizeSageFamilyCode = (value = '') => String(value || '').trim().toUpperCase();
const normalizeSageDepotCode = (value = '') => String(value || '').trim();
const readSageDepotCode = (row = {}) => normalizeSageDepotCode(
  row?.AS_CodeDepot
  ?? row?.AS_Depot
  ?? row?.DepotCode
  ?? row?.CodeDepot
  ?? row?.DE_No
  ?? row?.Depot
  ?? ''
);
const readSageDepotLabel = (row = {}) => String(
  row?.AS_DesignationDepot
  ?? row?.AS_LibDepot
  ?? row?.DepotLabel
  ?? row?.LibDepot
  ?? row?.DesignationDepot
  ?? row?.DescriptionDepot
  ?? row?.DepotDescription
  ?? row?.LIB_DEPOT
  ?? row?.LIBE
  ?? row?.Depot
  ?? ''
).trim();
const readSageFamilyCode = (row = {}) => (
  normalizeSageFamilyCode(
    row?.FA_CodeFamille
    ?? row?.fa_codefamille
    ?? row?.CodeFamille
    ?? row?.codeFamille
    ?? ''
  )
);
const readSageFamilyLabel = (row = {}) => {
  const raw =
    row?.sageFamilyLabel
    ?? row?.FA_Intitule
    ?? row?.FA_Intitulé
    ?? row?.FA_Design
    ?? row?.familyLabel
    ?? row?.famille
    ?? row?.category
    ?? '';
  return String(raw || '').trim();
};
let sageFamilyLabelsCache = { at: 0, map: new Map() };
let sageDepotLabelsCache = { at: 0, map: new Map(), labelColumn: '' };
// Libellés familles / dépôts d'une base de session administrateur : jamais mélangés avec ceux de la base globale.
const sageScopedLabelCaches = new Map();
const scopedLabelCaches = () => {
  const key = scopedSageDatabase().toLowerCase();
  if (!sageScopedLabelCaches.has(key)) {
    sageScopedLabelCaches.set(key, { family: { at: 0, map: new Map() }, depot: { at: 0, map: new Map(), labelColumn: '' } });
  }
  return sageScopedLabelCaches.get(key);
};
const familyLabelsCache = () => (scopedSageDatabase() ? scopedLabelCaches().family : sageFamilyLabelsCache);
const setFamilyLabelsCache = (value) => {
  if (scopedSageDatabase()) scopedLabelCaches().family = value;
  else sageFamilyLabelsCache = value;
};
const depotLabelsCache = () => (scopedSageDatabase() ? scopedLabelCaches().depot : sageDepotLabelsCache);
const setDepotLabelsCache = (value) => {
  if (scopedSageDatabase()) scopedLabelCaches().depot = value;
  else sageDepotLabelsCache = value;
};
async function runOptionalLocalQuery(query, params = {}) {
  const sqlDriver = await getSqlDriver();
  const scopedDb = scopedSageDatabase();
  const localPool = new sqlDriver.ConnectionPool(scopedDb ? buildScopedDbConfig(scopedDb) : dbConfig);
  await localPool.connect();
  try {
    const req = localPool.request();
    Object.entries(params || {}).forEach(([k, v]) => req.input(k, v));
    const result = await req.query(query);
    return result.recordset || [];
  } finally {
    try {
      await localPool.close();
    } catch {}
  }
}
async function loadSageFamilyLabelMap() {
  const now = Date.now();
  if (familyLabelsCache().map.size > 0 && (now - familyLabelsCache().at) < SAGE_FAMILY_LABEL_CACHE_TTL_MS) {
    return familyLabelsCache().map;
  }
  try {
    const rows = await runOptionalLocalQuery(`
      SELECT
        LTRIM(RTRIM(CAST(${quoteSqlIdent(SAGE_FAMILY_CODE_COLUMN)} AS NVARCHAR(64)))) AS code,
        LTRIM(RTRIM(CAST(${quoteSqlIdent(SAGE_FAMILY_LABEL_COLUMN)} AS NVARCHAR(255)))) AS label
      FROM ${quoteSqlIdent(TABLE_FAMILIES)}
      WHERE ISNULL(LTRIM(RTRIM(CAST(${quoteSqlIdent(SAGE_FAMILY_CODE_COLUMN)} AS NVARCHAR(64)))), '') <> ''
    `);
    const out = new Map();
    (rows || []).forEach((row) => {
      const code = normalizeSageFamilyCode(row?.code || '');
      const label = String(row?.label || '').trim();
      if (!code || !label) return;
      out.set(code, label);
    });
    setFamilyLabelsCache({ at: now, map: out });
    return out;
  } catch {
    return familyLabelsCache().map || new Map();
  }
}
async function loadSageDepotLabelMap() {
  const now = Date.now();
  if (depotLabelsCache().map.size > 0 && (now - depotLabelsCache().at) < SAGE_DEPOT_LABEL_CACHE_TTL_MS) {
    return depotLabelsCache().map;
  }
  if (depotLabelsCache().map.size === 0 && depotLabelsCache().at > 0 && (now - depotLabelsCache().at) < SAGE_DEPOT_LABEL_CACHE_TTL_MS) {
    return depotLabelsCache().map;
  }
  try {
    const tableNameParam = String(TABLE_DEPOTS || '').trim();
    if (!tableNameParam) return depotLabelsCache().map || new Map();
    const tableRefSql = quoteSqlMultipartIdent(tableNameParam);
    const columnsRows = await runOptionalLocalQuery(`
      SELECT c.name AS name
      FROM sys.columns c
      WHERE c.object_id = OBJECT_ID(@tableName)
    `, { tableName: tableNameParam });
    const columns = (columnsRows || [])
      .map((row) => String(row?.name || '').trim())
      .filter(Boolean);
    const byLower = new Map(columns.map((name) => [name.toLowerCase(), name]));
    const codeColumn = byLower.get(String(SAGE_DEPOT_CODE_COLUMN || '').trim().toLowerCase()) || '';
    if (!codeColumn) {
      setDepotLabelsCache({ at: now, map: new Map(), labelColumn: '' });
      return depotLabelsCache().map;
    }
    const labelColumn = SAGE_DEPOT_LABEL_COLUMN_CANDIDATES
      .map((name) => byLower.get(String(name || '').trim().toLowerCase()) || '')
      .find(Boolean) || '';
    if (!labelColumn) {
      setDepotLabelsCache({ at: now, map: new Map(), labelColumn: '' });
      return depotLabelsCache().map;
    }
    const rows = await runOptionalLocalQuery(`
      SELECT
        LTRIM(RTRIM(CAST(${quoteSqlIdent(codeColumn)} AS NVARCHAR(64)))) AS code,
        LTRIM(RTRIM(CAST(${quoteSqlIdent(labelColumn)} AS NVARCHAR(255)))) AS label
      FROM ${tableRefSql}
      WHERE ISNULL(LTRIM(RTRIM(CAST(${quoteSqlIdent(codeColumn)} AS NVARCHAR(64)))), '') <> ''
        AND ISNULL(LTRIM(RTRIM(CAST(${quoteSqlIdent(labelColumn)} AS NVARCHAR(255)))), '') <> ''
    `);
    const out = new Map();
    (rows || []).forEach((row) => {
      const code = normalizeSageDepotCode(row?.code || '');
      const label = String(row?.label || '').trim();
      if (!code || !label || code === label) return;
      out.set(code, label);
    });
    setDepotLabelsCache({ at: now, map: out, labelColumn });
    return depotLabelsCache().map;
  } catch {
    setDepotLabelsCache({ at: now, map: depotLabelsCache().map || new Map(), labelColumn: '' });
    return depotLabelsCache().map || new Map();
  }
}
async function enrichSageStockWithDepotLabels(rows = []) {
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) return list;
  const localByCode = new Map();
  list.forEach((row) => {
    const code = readSageDepotCode(row);
    const label = readSageDepotLabel(row);
    if (code && label && code !== label) localByCode.set(code, label);
  });
  const map = await loadSageDepotLabelMap();
  if ((!map || map.size === 0) && localByCode.size === 0) return list;
  return list.map((row) => {
    const code = readSageDepotCode(row);
    const existingLabel = readSageDepotLabel(row);
    if (!code || (existingLabel && existingLabel !== code)) return row;
    const label = String(localByCode.get(code) || map.get(code) || '').trim();
    if (!label || label === code) return row;
    return {
      ...row,
      LIB_DEPOT: label,
      AS_DesignationDepot: row?.AS_DesignationDepot || label,
      DepotLabel: row?.DepotLabel || label,
    };
  });
}
async function enrichSageProductsWithFamilyLabels(rows = []) {
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) return list;
  const localMap = await loadSageFamilyLabelMap();
  if (!localMap || localMap.size === 0) return list;
  return list.map((row) => {
    const code = readSageFamilyCode(row);
    if (!code) return row;
    const existingLabel = readSageFamilyLabel(row);
    if (existingLabel) return row;
    const label = String(localMap.get(code) || '').trim();
    if (!label) return row;
    return { ...row, sageFamilyLabel: label, FA_Intitule: label };
  });
}

app.use('/api/sage', (req, res, next) => {
  if (!SAGE_CONNECTOR_EXPECTED_KEY) return next();
  const provided = String(req.headers['x-hubmarketing-key'] || '').trim();
  try {
    const a = Buffer.from(provided);
    const b = Buffer.from(SAGE_CONNECTOR_EXPECTED_KEY);
    if (a.length > 0 && a.length === b.length && timingSafeEqual(a, b)) return next();
  } catch {}
  return res.status(401).json({ ok: false, source: 'sage', message: 'Unauthorized connector request' });
});

app.use('/api/sage', async (req, res, next) => {
  if (!isSageConnectorEnabled()) return next();
  try {
    const headers = { accept: 'application/json' };
    if (SAGE_CONNECTOR_API_KEY) headers['x-hubmarketing-key'] = SAGE_CONNECTOR_API_KEY;
    const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
    if (hasBody) headers['content-type'] = 'application/json';
    const upstream = await fetchWithTimeout(
      `${SAGE_CONNECTOR_URL}${req.originalUrl}`,
      {
        method: req.method,
        headers,
        body: hasBody ? JSON.stringify(req.body || {}) : undefined,
      },
      SAGE_CONNECTOR_TIMEOUT_MS
    );
    const text = await upstream.text();
    const contentType = upstream.headers.get('content-type');
    const wantsProductsRows =
      req.method === 'GET'
      && /^\/api\/sage\/products(?:\?|$)/i.test(String(req.originalUrl || ''))
      && upstream.ok
      && /application\/json/i.test(String(contentType || ''));
    const wantsStockRows =
      req.method === 'GET'
      && /^\/api\/sage\/stock(?:\?|$)/i.test(String(req.originalUrl || ''))
      && upstream.ok
      && /application\/json/i.test(String(contentType || ''));
    if (wantsProductsRows || wantsStockRows) {
      try {
        const payload = JSON.parse(text);
        if (payload && Array.isArray(payload.rows)) {
          const rows = wantsProductsRows
            ? await enrichSageProductsWithFamilyLabels(payload.rows)
            : await enrichSageStockWithDepotLabels(payload.rows);
          return res.status(upstream.status).json({
            ...payload,
            count: Array.isArray(rows) ? rows.length : Number(payload?.count || 0),
            rows,
          });
        }
      } catch {}
    }
    if (contentType) res.setHeader('Content-Type', contentType);
    return res.status(upstream.status).send(text);
  } catch (error) {
    return res.status(502).json({ ok: false, source: 'sage-connector', message: error.message });
  }
});

function nowMs() {
  return Date.now();
}

function makeCacheKey(prefix, value = '') {
  return `${prefix}:${value}`;
}

function cleanupCache(limit = 2000) {
  if (responseCache.size <= limit) return;
  const entries = [...responseCache.entries()].sort((a, b) => (a[1].expiresAt || 0) - (b[1].expiresAt || 0));
  const toDelete = entries.slice(0, responseCache.size - limit);
  toDelete.forEach(([k]) => responseCache.delete(k));
}

// Chiffres de Gestion : 2 lectures de Sage par jour (voir READ_HOURS), communes à tous les postes.
const financeReads = createReads();
const readFinance = (key, load, refresh = false) => financeReads.read(
  `${scopedSageDatabase() || ''}|${key}`,
  () => withTimeout(load(), CACHE_FETCH_TIMEOUT_MS, `gestion:${key}`),
  refresh,
);

function toStableKey(value) {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return JSON.stringify([...value]);
  if (typeof value === 'object') {
    const sorted = Object.keys(value).sort().reduce((acc, k) => {
      acc[k] = value[k];
      return acc;
    }, {});
    return JSON.stringify(sorted);
  }
  return String(value);
}

function withTimeout(promise, timeoutMs, label = 'operation') {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timeout after ${timeoutMs}ms`));
    }, timeoutMs);
    Promise.resolve(promise)
      .then(resolve)
      .catch(reject)
      .finally(() => clearTimeout(timer));
  });
}

async function cachedFetch({ key: baseKey, ttlMs = CACHE_TTL_MS, skipCache = false, fetcher }) {
  const scopedDb = scopedSageDatabase();
  const key = scopedDb ? `sage-db:${scopedDb.toLowerCase()}|${baseKey}` : baseKey;
  const current = nowMs();
  if (!skipCache) {
    const hit = responseCache.get(key);
    if (hit && hit.expiresAt > current) return hit.value;
  }
  if (inFlightCache.has(key)) return inFlightCache.get(key);
  const promise = (async () => {
    const value = await withTimeout(fetcher(), CACHE_FETCH_TIMEOUT_MS, `cachedFetch:${key}`);
    if (!skipCache && ttlMs > 0) {
      responseCache.set(key, { value, expiresAt: current + ttlMs });
      cleanupCache();
    }
    return value;
  })().finally(() => {
    inFlightCache.delete(key);
  });
  inFlightCache.set(key, promise);
  return promise;
}

async function fetchWithTimeout(url, init = {}, timeoutMs = HTTP_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}
const isPrestaNetworkTransportError = (error) => {
  const msg = String(error?.message || error || '').toLowerCase();
  return (
    error?.name === 'TypeError'
    || msg.includes('fetch failed')
    || msg.includes('terminated')
    || msg.includes('socket')
    || msg.includes('tls')
    || msg.includes('ssl')
    || msg.includes('unexpectedly closed')
    || msg.includes('connexion')
    || msg.includes('connection')
  );
};
const fetchPrestaViaCurl = async (url, init = {}, timeoutMs = HTTP_TIMEOUT_MS) => {
  const method = String(init?.method || 'GET').toUpperCase();
  const headers = init?.headers && typeof init.headers === 'object' ? init.headers : {};
  const args = [
    '--silent',
    '--show-error',
    '--location',
    '--max-time', String(Math.max(5, Math.ceil(Number(timeoutMs || 0) / 1000))),
    '--request', method,
  ];
  Object.entries(headers).forEach(([key, value]) => {
    if (value === undefined || value === null || value === '') return;
    args.push('--header', `${key}: ${value}`);
  });
  if (init?.body !== undefined && init?.body !== null) {
    const bodyValue = Buffer.isBuffer(init.body) ? init.body.toString('utf8') : String(init.body);
    args.push('--data-binary', bodyValue);
  }
  args.push('--write-out', '\n__CURL_STATUS__:%{http_code}');
  args.push(String(url || ''));
  const raw = execFileSync('curl.exe', args, {
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
  });
  const marker = '\n__CURL_STATUS__:';
  const idx = raw.lastIndexOf(marker);
  const body = idx >= 0 ? raw.slice(0, idx) : raw;
  const status = idx >= 0 ? Number(raw.slice(idx + marker.length).trim() || 0) : 0;
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => body,
  };
};
async function fetchPrestaWithFallback(url, init = {}, timeoutMs = HTTP_TIMEOUT_MS) {
  try {
    return await fetchWithTimeout(url, init, timeoutMs);
  } catch (error) {
    if (process.platform === 'win32' && isPrestaNetworkTransportError(error)) {
      return fetchPrestaViaCurl(url, init, timeoutMs);
    }
    throw error;
  }
}

async function fetchSageConnectorJson(pathname, init = {}) {
  if (!isSageConnectorEnabled()) {
    throw new Error('SAGE_CONNECTOR_URL is not configured');
  }
  const headers = {
    accept: 'application/json',
    ...(init.headers || {}),
  };
  if (SAGE_CONNECTOR_API_KEY) headers['x-hubmarketing-key'] = SAGE_CONNECTOR_API_KEY;
  const response = await fetchWithTimeout(
    `${SAGE_CONNECTOR_URL}${pathname}`,
    { ...init, headers },
    SAGE_CONNECTOR_TIMEOUT_MS
  );
  if (!response.ok) {
    const errorText = await response.text().catch(() => '');
    throw new Error(errorText || `HTTP ${response.status} from Sage connector`);
  }
  return response.json();
}

function sanitizeAssistantMessages(messages = []) {
  const allowedRoles = new Set(['system', 'user', 'assistant']);
  return (Array.isArray(messages) ? messages : [])
    .map((m) => {
      const role = allowedRoles.has(String(m?.role || '').toLowerCase()) ? String(m.role).toLowerCase() : 'user';
      const content = String(m?.content || '').trim();
      if (!content) return null;
      return { role, content: content.slice(0, 6_000) };
    })
    .filter(Boolean)
    .slice(-20);
}

function getAssistantRuntimeSettings(preferredProvider = '') {
  const defaultProvider = String(ASSISTANT_PROVIDER || 'openai').trim().toLowerCase() || 'openai';
  const configuredProvider = String(assistantProviderRuntime || defaultProvider).trim().toLowerCase() || defaultProvider;
  const forcedProvider = String(preferredProvider || '').trim().toLowerCase();
  const provider = forcedProvider || configuredProvider;
  const runtimeMatchesProvider = configuredProvider === provider;

  if (provider === 'gemini') {
    return {
      provider: 'gemini',
      apiKey: String((runtimeMatchesProvider ? assistantApiKeyRuntime : '') || GEMINI_API_KEY || '').trim(),
      model: String((runtimeMatchesProvider ? assistantModelRuntime : '') || GEMINI_MODEL || '').trim(),
      baseUrl: String((runtimeMatchesProvider ? assistantBaseUrlRuntime : '') || GEMINI_BASE_URL || '').trim().replace(/\/+$/, ''),
      timeoutMs: OPENAI_TIMEOUT_MS,
    };
  }
  return {
    provider: 'openai',
    apiKey: String((runtimeMatchesProvider ? assistantApiKeyRuntime : '') || OPENAI_API_KEY || '').trim(),
    model: String((runtimeMatchesProvider ? assistantModelRuntime : '') || OPENAI_MODEL || '').trim(),
    baseUrl: String((runtimeMatchesProvider ? assistantBaseUrlRuntime : '') || OPENAI_CHAT_COMPLETIONS_URL || '').trim(),
    timeoutMs: OPENAI_TIMEOUT_MS,
  };
}

function createHttpError(statusCode = 500, message = 'Erreur interne.') {
  const error = new Error(String(message || 'Erreur interne.'));
  error.statusCode = Number(statusCode) || 500;
  return error;
}

function buildAssistantConversationPayload(body = {}) {
  const messagesIn = sanitizeAssistantMessages(body?.messages || []);
  const userMessage = String(body?.message || '').trim();
  const contextObj = body?.context && typeof body.context === 'object' ? body.context : null;
  const strictContextOnly = !!body?.strictContextOnly;
  if (!messagesIn.length && !userMessage) {
    throw createHttpError(400, 'Message vide.');
  }
  let contextText = '';
  let contextTruncated = false;
  if (contextObj) {
    const rawContext = JSON.stringify(contextObj);
    if (rawContext.length > ASSISTANT_CONTEXT_MAX_CHARS) {
      contextText = `${rawContext.slice(0, ASSISTANT_CONTEXT_MAX_CHARS)}\n...[contexte tronqué ${rawContext.length - ASSISTANT_CONTEXT_MAX_CHARS} caractères]`;
      contextTruncated = true;
    } else {
      contextText = rawContext;
    }
  }
  const systemPrompt = [
    'Tu es un assistant marketing retail en français, concret et opérationnel.',
    'Tu es intégré à House Insight et tu reçois les données métier de la session courante sous forme de JSON (catalogue, ventes, promotions, KPI).',
    'Quand ce contexte JSON est fourni, utilise-le comme source principale et ne dis jamais que tu n’as pas accès aux données.',
    'Tu aides à planifier des publications Facebook/Instagram, proposes des angles et poses des questions de clarification quand des paramètres sont manquants (objectif, volume, cadence, visuels par post, période, template).',
    'Réponds de façon détaillée, structurée et utile, avec des propositions concrètes, variantes et prochaines étapes.',
    'Quand la demande est incomplète, pose des questions de clarification avant de conclure.',
    'N’invente pas des chiffres de ventes si non fournis.',
    ...(strictContextOnly ? [
      'Tu dois répondre uniquement à partir du contexte JSON fourni.',
      'Si une information n’est pas présente dans le contexte, dis explicitement "donnée non disponible dans le contexte".',
    ] : []),
  ].join(' ');
  const finalMessages = [
    { role: 'system', content: systemPrompt },
    ...(contextText ? [{ role: 'system', content: `Contexte métier (JSON): ${contextText}` }] : []),
    ...messagesIn,
    ...(userMessage ? [{ role: 'user', content: userMessage.slice(0, 6_000) }] : []),
  ];
  return { contextText, contextTruncated, strictContextOnly, systemPrompt, finalMessages };
}

async function runCloudAssistantChat(runtime, payload) {
  if (!runtime?.model) {
    throw createHttpError(503, 'Modèle assistant cloud manquant côté serveur.');
  }
  if (runtime.provider === 'gemini') {
    const contents = payload.finalMessages
      .filter((m) => m.role !== 'system')
      .map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      }));
    const systemInstructionText = [
      payload.systemPrompt,
      ...(payload.contextText ? [`Contexte métier (JSON): ${payload.contextText}`] : []),
    ].join('\n');
    const endpoint = `${runtime.baseUrl}/models/${encodeURIComponent(runtime.model)}:generateContent`;
    const upstream = await fetchWithTimeout(
      endpoint,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goog-api-key': runtime.apiKey,
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemInstructionText }] },
          contents,
        }),
      },
      runtime.timeoutMs
    );
    const raw = await upstream.text();
    let json = null;
    try { json = JSON.parse(raw); } catch {}
    if (!upstream.ok) {
      throw createHttpError(502, json?.error?.message || raw || `Gemini HTTP ${upstream.status}`);
    }
    const parts = Array.isArray(json?.candidates?.[0]?.content?.parts) ? json.candidates[0].content.parts : [];
    const text = parts
      .map((p) => String(p?.text || '').trim())
      .filter(Boolean)
      .join('\n')
      .trim();
    if (!text) {
      throw createHttpError(502, 'Réponse Gemini vide.');
    }
    return {
      text,
      model: runtime.model,
      usage: json?.usageMetadata || null,
    };
  }

  const upstream = await fetchWithTimeout(
    runtime.baseUrl,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${runtime.apiKey}`,
      },
      body: JSON.stringify({
        model: runtime.model,
        temperature: 0.5,
        messages: payload.finalMessages,
      }),
    },
    runtime.timeoutMs
  );
  const raw = await upstream.text();
  let json = null;
  try { json = JSON.parse(raw); } catch {}
  if (!upstream.ok) {
    throw createHttpError(502, json?.error?.message || raw || `OpenAI HTTP ${upstream.status}`);
  }
  const text = String(json?.choices?.[0]?.message?.content || '').trim();
  if (!text) {
    throw createHttpError(502, 'Réponse OpenAI vide.');
  }
  return {
    text,
    model: json?.model || runtime.model,
    usage: json?.usage || null,
  };
}

function getOllamaRuntimeSettings() {
  return {
    localBaseUrl: OLLAMA_LOCAL_BASE_URL,
    localModel: String(OLLAMA_LOCAL_MODEL || '').trim(),
    cloudApiUrl: OLLAMA_CLOUD_API_URL,
    cloudModel: String(OLLAMA_CLOUD_MODEL || '').trim(),
    cloudApiKey: String(OLLAMA_API_KEY || '').trim(),
    timeoutMs: OLLAMA_TIMEOUT_MS,
  };
}

async function getOllamaLocalStatus(settings = getOllamaRuntimeSettings()) {
  try {
    const endpoint = `${settings.localBaseUrl}/api/tags`;
    const response = await fetchWithTimeout(
      endpoint,
      { method: 'GET', headers: { accept: 'application/json' } },
      OLLAMA_LOCAL_STATUS_TIMEOUT_MS
    );
    if (!response.ok) {
      return { available: false, modelInstalled: false, models: [], message: `HTTP ${response.status}` };
    }
    const json = await response.json().catch(() => ({}));
    const models = (Array.isArray(json?.models) ? json.models : [])
      .map((m) => String(m?.model || m?.name || '').trim())
      .filter(Boolean);
    const normalizeModelId = (value = '') => String(value || '')
      .toLowerCase()
      .normalize('NFKC')
      .replace(/[\u200B-\u200D\uFEFF\s]+/g, '');
    const normalizedConfigured = normalizeModelId(settings.localModel);
    const normalizedModels = models.map((m) => normalizeModelId(m)).filter(Boolean);
    const modelInstalled = normalizedConfigured ? normalizedModels.includes(normalizedConfigured) : normalizedModels.length > 0;
    return { available: true, modelInstalled, models, message: '' };
  } catch (error) {
    return { available: false, modelInstalled: false, models: [], message: error?.message || 'Ollama local indisponible.' };
  }
}

async function runOllamaChatRequest({
  endpoint = '',
  model = '',
  messages = [],
  timeoutMs = OLLAMA_TIMEOUT_MS,
  apiKey = '',
  upstreamLabel = 'Ollama',
}) {
  const headers = { 'content-type': 'application/json' };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  const upstream = await fetchWithTimeout(
    endpoint,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        messages,
        stream: false,
        options: { temperature: 0.5 },
      }),
    },
    timeoutMs
  );
  const raw = await upstream.text();
  let json = null;
  try { json = JSON.parse(raw); } catch {}
  if (!upstream.ok) {
    throw createHttpError(502, json?.error || json?.message || raw || `${upstreamLabel} HTTP ${upstream.status}`);
  }
  const text = String(json?.message?.content || json?.response || '').trim();
  if (!text) {
    throw createHttpError(502, `${upstreamLabel}: réponse vide.`);
  }
  return {
    text,
    model: String(json?.model || model || '').trim(),
    usage: {
      prompt_eval_count: Number(json?.prompt_eval_count || 0),
      eval_count: Number(json?.eval_count || 0),
      total_duration: Number(json?.total_duration || 0),
      eval_duration: Number(json?.eval_duration || 0),
    },
  };
}

function toAssistantNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeAssistantContextText(value = '') {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function truncateAssistantLogValue(value, maxChars = ASSISTANT_CONTEXTUAL_LOG_MAX_CHARS) {
  const max = Math.max(200, Number(maxChars || ASSISTANT_CONTEXTUAL_LOG_MAX_CHARS));
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (!text) return '';
  if (text.length <= max) return text;
  return `${text.slice(0, max)} ...[tronqué ${text.length - max} caractères]`;
}

function logAssistantContextDebug(stage = '', payload = {}) {
  if (!ASSISTANT_CONTEXTUAL_DEBUG_LOGS) return;
  const msg = truncateAssistantLogValue(payload);
  console.log(`[assistant-contextual] ${String(stage || 'log')}: ${msg}`);
}

async function fetchAssistantInternalApiJson(pathname = '', timeoutMs = ASSISTANT_CONTEXTUAL_FETCH_TIMEOUT_MS) {
  const cleanPath = String(pathname || '').trim();
  if (!cleanPath.startsWith('/api/')) {
    throw new Error(`Path assistant invalide: ${cleanPath || '(vide)'}`);
  }
  const headers = { accept: 'application/json' };
  if (SAGE_CONNECTOR_EXPECTED_KEY && cleanPath.startsWith('/api/sage/')) {
    headers['x-hubmarketing-key'] = SAGE_CONNECTOR_EXPECTED_KEY;
  }
  const response = await fetchWithTimeout(
    `http://127.0.0.1:${PORT}${cleanPath}`,
    { method: 'GET', headers },
    timeoutMs
  );
  const raw = await response.text();
  let json = null;
  try { json = JSON.parse(raw); } catch {}
  if (!response.ok) {
    throw new Error((json && (json.message || json.error)) || raw || `HTTP ${response.status}`);
  }
  if (!json || typeof json !== 'object') {
    throw new Error(`JSON assistant invalide pour ${cleanPath}`);
  }
  return json;
}

function detectAssistantContextNeeds(question = '') {
  // Lightweight intent detection to query only relevant business datasets.
  const text = normalizeAssistantContextText(question);
  const needs = {
    sales: /(vente|chiffre|ca|revenue|performance|top|produit|reference|ref|hebdo|semaine|mensuel|mois|jour|ticket)/.test(text),
    promotions: /(promo|promotion|remise|soldes|offre|demarque)/.test(text),
    stock: /(stock|rupture|inventaire|dispo|rotation|surstock|epuise)/.test(text),
    catalog: /(catalogue|categorie|famille|fournisseur|article|produit|reference|ref)/.test(text),
    ecommerce: /(prestashop|web|site|commande|online|ecommerce|panier)/.test(text),
    kpi: /(kpi|indicateur|dashboard|tableau de bord|synthese|resume)/.test(text),
  };
  const anyNeed = Object.values(needs).some(Boolean);
  if (anyNeed) return needs;
  return {
    sales: true,
    promotions: true,
    stock: true,
    catalog: false,
    ecommerce: false,
    kpi: true,
  };
}

function readAssistantRef(row = {}) {
  return String(
    row?.ref
    || row?.AR_Ref
    || row?.reference
    || row?.product_reference
    || ''
  ).trim().toUpperCase();
}

function readAssistantName(row = {}) {
  return String(
    row?.name
    || row?.designation
    || row?.DL_Design
    || row?.AR_Design
    || row?.intitule
    || ''
  ).trim();
}

function readAssistantCategory(row = {}) {
  return String(row?.category || row?.FA_CodeFamille || row?.famille || '').trim();
}

function readAssistantQty(row = {}) {
  return toAssistantNumber(
    row?.qty
    ?? row?.quantity
    ?? row?.DL_Qte
    ?? row?.AS_QteSto
    ?? row?.stock
    ?? row?.qte
    ?? 0
  );
}

function readAssistantAmountHt(row = {}) {
  return toAssistantNumber(
    row?.amountHt
    ?? row?.caHt
    ?? row?.CA_HT
    ?? row?.DL_MontantHT
    ?? row?.totalAmount
    ?? row?.sageAmount
    ?? row?.amount
    ?? 0
  );
}

function readAssistantStockMin(row = {}) {
  return toAssistantNumber(
    row?.stockMin
    ?? row?.AR_StockMini
    ?? row?.stock_min
    ?? 0
  );
}

function trimAssistantContextForModel(contextObj = {}) {
  // Keep a predictable context size before injecting it into the LLM prompt.
  const maxChars = Math.max(10_000, ASSISTANT_CONTEXTUAL_CONTEXT_MAX_CHARS);
  try {
    const base = JSON.parse(JSON.stringify(contextObj || {}));
    const sizeOf = (value) => JSON.stringify(value || {}).length;
    let size = sizeOf(base);
    if (size <= maxChars) return { context: base, truncated: false, chars: size };

    const reducers = [
      () => {
        if (Array.isArray(base?.catalog?.sampleProducts)) {
          base.catalog.sampleProducts = base.catalog.sampleProducts.slice(0, 20);
        }
      },
      () => {
        if (Array.isArray(base?.sales?.topWeekProducts)) {
          base.sales.topWeekProducts = base.sales.topWeekProducts.slice(0, 12);
        }
      },
      () => {
        if (Array.isArray(base?.sales?.topTodayProducts)) {
          base.sales.topTodayProducts = base.sales.topTodayProducts.slice(0, 12);
        }
      },
      () => {
        if (Array.isArray(base?.promotions?.active)) {
          base.promotions.active = base.promotions.active.slice(0, 12);
        }
      },
      () => {
        if (Array.isArray(base?.stock?.highlights)) {
          base.stock.highlights = base.stock.highlights.slice(0, 12);
        }
      },
      () => {
        if (Array.isArray(base?.sales?.monthly)) {
          base.sales.monthly = base.sales.monthly.slice(-6);
        }
        if (Array.isArray(base?.ecommerce?.monthly)) {
          base.ecommerce.monthly = base.ecommerce.monthly.slice(-6);
        }
      },
    ];

    for (const reduce of reducers) {
      reduce();
      size = sizeOf(base);
      if (size <= maxChars) {
        return { context: base, truncated: true, chars: size };
      }
    }

    const raw = JSON.stringify(base);
    const compact = {
      meta: {
        ...(base?.meta || {}),
        contextTruncated: true,
      },
      excerpt: raw.slice(0, maxChars),
    };
    return { context: compact, truncated: true, chars: sizeOf(compact) };
  } catch {
    return {
      context: { meta: { contextError: 'context-trim-failed' } },
      truncated: true,
      chars: 0,
    };
  }
}

function buildAssistantContextFromDatasets({
  question = '',
  needs = {},
  datasets = {},
  errors = {},
}) {
  const productsRows = Array.isArray(datasets?.products?.rows) ? datasets.products.rows : [];
  const stockRows = Array.isArray(datasets?.stock?.rows) ? datasets.stock.rows : [];
  const promotionsRows = Array.isArray(datasets?.promotions?.rows) ? datasets.promotions.rows : [];
  const weekRows = Array.isArray(datasets?.salesWeekProducts?.rows) ? datasets.salesWeekProducts.rows : [];
  const todayRows = Array.isArray(datasets?.salesTodayProducts?.rows) ? datasets.salesTodayProducts.rows : [];
  const salesMonthlyRows = Array.isArray(datasets?.salesMonthly?.rows) ? datasets.salesMonthly.rows : [];
  const prestaMonthlyRows = Array.isArray(datasets?.prestaSalesMonthly?.rows) ? datasets.prestaSalesMonthly.rows : [];
  const salesKpi = datasets?.salesKpi && typeof datasets.salesKpi === 'object' ? datasets.salesKpi : null;
  const salesTodayKpi = datasets?.salesTodayKpi && typeof datasets.salesTodayKpi === 'object' ? datasets.salesTodayKpi : null;

  const productByRef = new Map();
  for (const row of productsRows) {
    const ref = readAssistantRef(row);
    if (!ref) continue;
    if (productByRef.has(ref)) continue;
    productByRef.set(ref, row);
  }

  const stockByRef = new Map();
  for (const row of stockRows) {
    const ref = readAssistantRef(row);
    if (!ref) continue;
    stockByRef.set(ref, (stockByRef.get(ref) || 0) + readAssistantQty(row));
  }

  const allRefs = [...new Set([...productByRef.keys(), ...stockByRef.keys()])];
  const stockSnapshots = allRefs.slice(0, 4000).map((ref) => {
    const product = productByRef.get(ref) || {};
    const qty = stockByRef.has(ref) ? stockByRef.get(ref) : readAssistantQty(product);
    const stockMin = readAssistantStockMin(product);
    return {
      ref,
      name: readAssistantName(product),
      category: readAssistantCategory(product),
      qty: toAssistantNumber(qty),
      stockMin,
    };
  });

  const outOfStock = stockSnapshots
    .filter((row) => row.qty <= 0)
    .slice(0, 40);

  const lowStock = stockSnapshots
    .filter((row) => row.qty > 0 && row.stockMin > 0 && row.qty <= row.stockMin)
    .sort((a, b) => a.qty - b.qty)
    .slice(0, 40);

  const categoriesCount = {};
  for (const row of productsRows) {
    const category = readAssistantCategory(row) || 'Non classé';
    categoriesCount[category] = (categoriesCount[category] || 0) + 1;
  }
  const categoriesTop = Object.entries(categoriesCount)
    .map(([category, products]) => ({ category, products }))
    .sort((a, b) => b.products - a.products)
    .slice(0, 20);

  const weekTopProducts = weekRows
    .map((row) => ({
      ref: readAssistantRef(row),
      name: readAssistantName(row),
      qty: readAssistantQty(row),
      amountHt: readAssistantAmountHt(row),
    }))
    .filter((row) => row.ref || row.name)
    .sort((a, b) => b.qty - a.qty)
    .slice(0, 20);

  const todayTopProducts = todayRows
    .map((row) => ({
      ref: readAssistantRef(row),
      name: readAssistantName(row),
      qty: readAssistantQty(row),
      amountHt: readAssistantAmountHt(row),
    }))
    .filter((row) => row.ref || row.name)
    .sort((a, b) => b.qty - a.qty)
    .slice(0, 20);

  const activePromotions = promotionsRows
    .filter((row) => {
      const status = normalizeAssistantContextText(row?.status || '');
      if (!status) return true;
      return status.includes('en_cours') || status.includes('en cours') || status.includes('actif');
    })
    .map((row) => ({
      id: toAssistantNumber(row?.id || 0),
      title: String(row?.intitule || row?.title || '').trim(),
      status: String(row?.status || '').trim(),
      remisePct: toAssistantNumber(row?.remise || row?.discount || 0),
      articles: toAssistantNumber(row?.articles || 0),
      dateDebut: String(row?.dateDebut || '').trim(),
      dateFin: String(row?.dateFin || '').trim(),
    }))
    .slice(0, 20);

  const salesMonthly = salesMonthlyRows
    .map((row) => ({
      month: String(row?.yearMonth || row?.month || '').trim(),
      qty: readAssistantQty(row),
      amountHt: readAssistantAmountHt(row),
      amountTtc: toAssistantNumber(row?.amountTtc || 0),
      orders: toAssistantNumber(row?.orders || 0),
    }))
    .filter((row) => row.month)
    .slice(-12);

  const ecommerceMonthly = prestaMonthlyRows
    .map((row) => ({
      month: String(row?.month || row?.yearMonth || '').trim(),
      qty: readAssistantQty(row),
      amountHt: readAssistantAmountHt(row),
      orders: toAssistantNumber(row?.orders || 0),
    }))
    .filter((row) => row.month)
    .slice(-12);

  const sampleProducts = productsRows
    .slice(0, 60)
    .map((row) => ({
      ref: readAssistantRef(row),
      name: readAssistantName(row),
      category: readAssistantCategory(row),
      stockMin: readAssistantStockMin(row),
      priceHt: toAssistantNumber(row?.AR_PrixVen || row?.price || row?.priceHt || 0),
      supplier: String(row?.supplierName || row?.supplier || '').trim(),
    }));

  const kpiGlobal = salesKpi ? {
    weekDeltaPct: toAssistantNumber(salesKpi?.weekDeltaPct || 0),
    weekDeltaAmount: toAssistantNumber(salesKpi?.weekDeltaAmount || 0),
    lastDocDate: String(salesKpi?.lastDocDate || '').trim(),
    today: salesKpi?.today || null,
    weekCurrent: salesKpi?.weekCurrent || null,
    weekPrevious: salesKpi?.weekPrevious || null,
  } : null;

  const kpiTodayWindow = salesTodayKpi ? {
    from: String(salesTodayKpi?.from || '').trim(),
    to: String(salesTodayKpi?.to || '').trim(),
    totals: salesTodayKpi?.totals || null,
    days: Array.isArray(salesTodayKpi?.days) ? salesTodayKpi.days.slice(0, 31) : [],
  } : null;

  const sourceCounts = {
    products: productsRows.length,
    stock: stockRows.length,
    promotions: promotionsRows.length,
    salesWeekProducts: weekRows.length,
    salesTodayProducts: todayRows.length,
    salesMonthly: salesMonthlyRows.length,
    prestaSalesMonthly: prestaMonthlyRows.length,
    hasSalesKpi: !!salesKpi,
    hasSalesTodayKpi: !!salesTodayKpi,
  };

  const dataFound = (
    weekTopProducts.length > 0
    || todayTopProducts.length > 0
    || activePromotions.length > 0
    || stockSnapshots.length > 0
    || sampleProducts.length > 0
    || salesMonthly.length > 0
    || ecommerceMonthly.length > 0
    || !!kpiGlobal
    || !!kpiTodayWindow
  );

  const context = {
    meta: {
      generatedAt: new Date().toISOString(),
      question: String(question || '').trim(),
      needs,
      sourceCounts,
      sourceErrors: Object.entries(errors || {})
        .map(([source, message]) => ({ source, message: String(message || '') }))
        .slice(0, 20),
    },
    kpis: {
      global: kpiGlobal,
      salesWindow: kpiTodayWindow,
    },
    sales: {
      monthly: salesMonthly,
      topWeekProducts: weekTopProducts,
      topTodayProducts: todayTopProducts,
    },
    promotions: {
      activeCount: activePromotions.length,
      active: activePromotions,
    },
    stock: {
      scannedRefs: stockSnapshots.length,
      outOfStockCount: outOfStock.length,
      lowStockCount: lowStock.length,
      highlights: [...outOfStock.slice(0, 20), ...lowStock.slice(0, 20)],
    },
    catalog: {
      productsCount: productsRows.length,
      categoriesTop,
      sampleProducts,
    },
    ecommerce: {
      monthly: ecommerceMonthly,
    },
  };

  return { context, dataFound };
}

async function buildAssistantContextFromBackendData({
  question = '',
  requestId = '',
} = {}) {
  // Reuse existing backend endpoints to avoid duplicating business query logic.
  const todayIso = toIsoDateOnly(new Date()) || new Date().toISOString().slice(0, 10);
  const needs = detectAssistantContextNeeds(question);
  const fetchSpecs = [];
  const addSpec = (key, path) => fetchSpecs.push({ key, path });

  if (needs.sales || needs.kpi) {
    addSpec('salesKpi', '/api/sage/sales-kpi?nocache=1');
    addSpec('salesTodayKpi', `/api/sage/sales-today-kpi?from=${encodeURIComponent(todayIso)}&to=${encodeURIComponent(todayIso)}&nocache=1`);
    addSpec('salesMonthly', '/api/sage/sales-monthly?months=12&nocache=1');
    addSpec('salesWeekProducts', '/api/sage/sales-week-products?limit=30&nocache=1');
    addSpec('salesTodayProducts', `/api/sage/sales-today-products?from=${encodeURIComponent(todayIso)}&to=${encodeURIComponent(todayIso)}&limit=30&nocache=1`);
  }
  if (needs.promotions) {
    addSpec('promotions', '/api/sage/promotions?active=1&limit=60&nocache=1');
  }
  if (needs.catalog || needs.stock) {
    addSpec('products', '/api/sage/products?limit=1200&nocache=1');
    addSpec('stock', '/api/sage/stock?limit=5000&nocache=1');
  }
  if (needs.ecommerce) {
    addSpec('prestaSalesMonthly', '/api/prestashop/sales-monthly?months=12&nocache=1');
  }

  const datasets = {};
  const errors = {};
  await Promise.all(fetchSpecs.map(async (spec) => {
    try {
      datasets[spec.key] = await fetchAssistantInternalApiJson(spec.path);
    } catch (error) {
      errors[spec.key] = String(error?.message || 'fetch-error');
    }
  }));

  logAssistantContextDebug('data-retrieved', {
    requestId,
    needs,
    fetched: fetchSpecs.map((spec) => spec.key),
    errors,
  });

  const built = buildAssistantContextFromDatasets({
    question,
    needs,
    datasets,
    errors,
  });
  const trimmed = trimAssistantContextForModel(built.context);
  return {
    needs,
    dataFound: built.dataFound,
    context: trimmed.context,
    contextTruncated: trimmed.truncated,
    contextChars: trimmed.chars,
  };
}

async function runOllamaChatRequestWithRaw({
  endpoint = '',
  model = '',
  messages = [],
  timeoutMs = OLLAMA_TIMEOUT_MS,
  apiKey = '',
  upstreamLabel = 'Ollama',
}) {
  const headers = { 'content-type': 'application/json' };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  const upstream = await fetchWithTimeout(
    endpoint,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        messages,
        stream: false,
        options: { temperature: 0.5 },
      }),
    },
    timeoutMs
  );
  const raw = await upstream.text();
  let json = null;
  try { json = JSON.parse(raw); } catch {}
  if (!upstream.ok) {
    throw createHttpError(502, json?.error || json?.message || raw || `${upstreamLabel} HTTP ${upstream.status}`);
  }
  const text = String(json?.message?.content || json?.response || '').trim();
  if (!text) {
    throw createHttpError(502, `${upstreamLabel}: réponse vide.`);
  }
  return {
    text,
    raw,
    model: String(json?.model || model || '').trim(),
    usage: {
      prompt_eval_count: Number(json?.prompt_eval_count || 0),
      eval_count: Number(json?.eval_count || 0),
      total_duration: Number(json?.total_duration || 0),
      eval_duration: Number(json?.eval_duration || 0),
    },
  };
}

app.get('/api/assistant/status', (_req, res) => {
  const runtime = getAssistantRuntimeSettings();
  res.json({
    ok: true,
    provider: runtime.provider,
    enabled: !!runtime.apiKey,
    model: runtime.model,
  });
});

app.get('/api/assistant/gemini/status', (_req, res) => {
  const runtime = getAssistantRuntimeSettings('gemini');
  res.json({
    ok: true,
    provider: 'gemini',
    enabled: !!runtime.apiKey,
    model: runtime.model,
  });
});

app.post('/api/assistant/table', async (req, res) => {
  try {
    const plan = parseTablePlan(String(req.body?.message || '').slice(0, 6000), req.body?.options || {});
    const result = await createAssistantTable(plan, fetchAssistantInternalApiJson);
    res.json({ ok: true, ...result });
  } catch (error) {
    res.status(502).json({ ok: false, message: `Impossible de construire le tableau : ${error.message}` });
  }
});

app.get('/api/assistant/ollama/status', async (_req, res) => {
  try {
    const settings = getOllamaRuntimeSettings();
    const localStatus = await getOllamaLocalStatus(settings);
    const cloudEnabled = !!settings.cloudApiKey;
    const mode = localStatus.available ? 'local' : (cloudEnabled ? 'cloud' : 'none');
    const localModelResolved = localStatus.modelInstalled
      ? settings.localModel
      : (Array.isArray(localStatus.models) && localStatus.models.length ? String(localStatus.models[0] || '') : settings.localModel);
    const localModelInstalled = !!localStatus.modelInstalled || (
      Array.isArray(localStatus.models)
      && localStatus.models.some((m) => String(m || '').trim().toLowerCase() === String(localModelResolved || '').trim().toLowerCase())
    );
    const activeModel = mode === 'local' ? localModelResolved : settings.cloudModel;
    return res.json({
      ok: true,
      provider: 'ollama',
      enabled: mode !== 'none',
      mode,
      localAvailable: !!localStatus.available,
      localModel: localModelResolved,
      localModelInstalled,
      localModels: Array.isArray(localStatus.models) ? localStatus.models : [],
      cloudEnabled,
      cloudModel: settings.cloudModel,
      model: activeModel,
      localMessage: String(localStatus.message || ''),
    });
  } catch (error) {
    return res.status(500).json({
      ok: false,
      message: error?.message || 'Statut Ollama indisponible.',
    });
  }
});

app.post('/api/assistant/enrich-xlsx-cmup', (req, res) => {
  const handler = uploadAssistantXlsx.single('file');
  handler(req, res, async (err) => {
    if (err) {
      return res.status(400).json({ ok: false, message: err.message || 'Upload fichier impossible.' });
    }
    try {
      const file = req.file;
      if (!file?.buffer || !file?.size) {
        return res.status(400).json({ ok: false, message: 'Fichier XLSX requis (champ "file").' });
      }

      const workbook = XLSX.read(file.buffer, { type: 'buffer', cellDates: false });
      const sheetNames = Array.isArray(workbook?.SheetNames) ? workbook.SheetNames : [];
      if (!sheetNames.length) {
        return res.status(400).json({ ok: false, message: 'Fichier vide ou feuille introuvable.' });
      }

      const sanitizeDownloadName = (name = '') => {
        const base = String(name || '').replace(/\.[^.]+$/, '').trim() || 'catalogue';
        const safe = base.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '');
        return `${safe || 'catalogue'}_cmup.xlsx`;
      };
      const normalizeRefFromSheet = (value = '') => {
        const base = normalizeLabelRef(value);
        if (!base) return '';
        if (/^\d+\.0+$/.test(base)) return base.replace(/\.0+$/, '');
        return base;
      };
      const normalizeSheetHeader = (value = '') => normalizeText(value).replace(/\s+/g, ' ').trim();
      const readCellText = (sheet, rowIdx, colIdx) => {
        const cellAddress = XLSX.utils.encode_cell({ r: rowIdx, c: colIdx });
        const cell = sheet?.[cellAddress];
        if (!cell) return '';
        const raw = cell?.v ?? cell?.w ?? '';
        return String(raw ?? '').trim();
      };
      const findReferenceColumnIndex = (sheet, headerRow, range) => {
        const includeTokens = ['ref', 'reference', 'ar ref', 'ar_ref', 'sku', 'code article', 'reference produit'];
        const excludeTokens = ['fournisseur', 'supplier', 'fabriquant'];
        let best = null;
        for (let c = range.s.c; c <= range.e.c; c += 1) {
          const raw = readCellText(sheet, headerRow, c);
          if (!raw) continue;
          const normalized = normalizeSheetHeader(raw);
          if (!normalized) continue;
          if (excludeTokens.some((token) => normalized.includes(token))) continue;
          const exact = includeTokens.includes(normalized);
          const starts = includeTokens.some((token) => normalized.startsWith(`${token} `));
          const includes = includeTokens.some((token) => normalized.includes(` ${token}`));
          const match = exact || starts || includes;
          if (!match) continue;
          const score = exact ? 3 : (starts ? 2 : 1);
          if (!best || score > best.score) best = { idx: c, score };
        }
        return best ? best.idx : -1;
      };
      const findCmupColumnIndex = (sheet, headerRow, range) => {
        const tokens = ['cmup', 'pmp', 'prix achat', 'cout moyen'];
        for (let c = range.s.c; c <= range.e.c; c += 1) {
          const raw = readCellText(sheet, headerRow, c);
          if (!raw) continue;
          const normalized = normalizeSheetHeader(raw);
          if (tokens.some((token) => normalized.includes(token))) return c;
        }
        return -1;
      };

      const [sageRowsRaw, stockRowsRaw] = await Promise.all([
        (async () => {
          if (isSageConnectorEnabled()) {
            const data = await fetchSageConnectorJson('/api/sage/products?limit=50000&nocache=1');
            return Array.isArray(data?.rows) ? data.rows : [];
          }
          return runQuery(buildSageProductsQuery({ limit: 50000, orderBy: 'AR_Ref DESC' }));
        })(),
        (async () => {
          if (isSageConnectorEnabled()) {
            const data = await fetchSageConnectorJson('/api/sage/stock?limit=100000&nocache=1');
            return Array.isArray(data?.rows) ? data.rows : [];
          }
          return runQuery(`SELECT TOP (100000) * FROM ${TABLE_STOCK} ORDER BY AR_Ref DESC`);
        })(),
      ]);

      const cmupByRef = new Map();
      toArray(sageRowsRaw).forEach((row) => {
        const ref = readSageRefForAssistantCmup(row);
        if (!ref) return;
        const cmup = readAssistantCmupValueFromRow(row);
        if (!(cmup > 0)) return;
        if (!cmupByRef.has(ref)) cmupByRef.set(ref, cmup);
      });
      toArray(stockRowsRaw).forEach((row) => {
        const ref = readSageRefForAssistantCmup(row);
        if (!ref || cmupByRef.has(ref)) return;
        const cmup = readAssistantCmupValueFromRow(row);
        if (!(cmup > 0)) return;
        cmupByRef.set(ref, cmup);
      });

      let updatedRows = 0;
      let matchedRefs = 0;
      let processedSheets = 0;
      sheetNames.forEach((sheetName) => {
        const sheet = workbook.Sheets?.[sheetName];
        if (!sheet || !sheet['!ref']) return;
        const range = XLSX.utils.decode_range(sheet['!ref']);
        const headerRow = range.s.r;
        if (headerRow > range.e.r) return;
        const refCol = findReferenceColumnIndex(sheet, headerRow, range);
        if (refCol < 0) return;
        let cmupCol = findCmupColumnIndex(sheet, headerRow, range);
        if (cmupCol < 0) {
          cmupCol = range.e.c + 1;
          range.e.c = cmupCol;
          const cmupHeaderCell = XLSX.utils.encode_cell({ r: headerRow, c: cmupCol });
          sheet[cmupHeaderCell] = { t: 's', v: 'CMUP Sage' };
          sheet['!ref'] = XLSX.utils.encode_range(range);
        }
        for (let r = headerRow + 1; r <= range.e.r; r += 1) {
          const refRaw = readCellText(sheet, r, refCol);
          const ref = normalizeRefFromSheet(refRaw);
          if (!ref) continue;
          const cmup = cmupByRef.get(ref);
          if (!(cmup > 0)) continue;
          const cellAddress = XLSX.utils.encode_cell({ r, c: cmupCol });
          sheet[cellAddress] = { t: 'n', v: Number(cmup.toFixed(6)) };
          matchedRefs += 1;
          updatedRows += 1;
        }
        processedSheets += 1;
      });

      if (!processedSheets) {
        return res.status(400).json({
          ok: false,
          message: 'Aucune colonne référence détectée. En-tête attendu: Réf / Référence / AR_Ref.',
        });
      }

      const outputBuffer = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
      const fileName = sanitizeDownloadName(file.originalname || 'catalogue.xlsx');
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.setHeader('X-Hub-Cmup-Matched', String(matchedRefs));
      res.setHeader('X-Hub-Cmup-Updated-Rows', String(updatedRows));
      return res.status(200).send(outputBuffer);
    } catch (error) {
      return res.status(500).json({ ok: false, message: error?.message || 'Enrichissement CMUP impossible.' });
    }
  });
});

app.post('/api/assistant/contextual/chat', async (req, res) => {
  const requestId = `ctx-${Date.now()}-${Math.floor(Math.random() * 100000)}`;
  try {
    const body = req.body || {};
    const messages = sanitizeAssistantMessages(body?.messages || []);
    const userMessage = String(body?.message || '').trim();
    if (!messages.length && !userMessage) {
      return res.status(400).json({ ok: false, message: 'Message vide.' });
    }

    const providerInput = String(body?.provider || 'ollama').trim().toLowerCase();
    const provider = providerInput === 'gemini'
      ? 'gemini'
      : (providerInput === 'openai' ? 'openai' : 'ollama');

    const contextualData = await buildAssistantContextFromBackendData({
      question: userMessage,
      requestId,
    });

    if (!contextualData?.dataFound) {
      const fallbackText = [
        'Je ne trouve aucune donnée métier exploitable pour cette question dans les sources backend (Sage/Presta/cache).',
        'Reformule avec un périmètre précis (période, catégorie, référence, type de KPI) et je relance la recherche automatiquement.',
      ].join(' ');
      return res.json({
        ok: true,
        provider,
        mode: 'fallback',
        model: 'none',
        text: fallbackText,
        usage: null,
        contextMeta: {
          dataFound: false,
          needs: contextualData?.needs || {},
          contextTruncated: !!contextualData?.contextTruncated,
          contextChars: Number(contextualData?.contextChars || 0),
        },
      });
    }

    // Context is always built server-side to prevent generic answers and data drift.
    const payload = buildAssistantConversationPayload({
      messages,
      message: userMessage,
      context: contextualData.context,
      strictContextOnly: true,
    });

    const promptForDebug = payload.finalMessages
      .map((m) => `${String(m?.role || 'user').toUpperCase()}: ${String(m?.content || '')}`)
      .join('\n\n');
    logAssistantContextDebug('prompt-final', {
      requestId,
      provider,
      contextChars: contextualData.contextChars,
      contextTruncated: contextualData.contextTruncated,
      prompt: promptForDebug,
    });

    if (provider !== 'ollama') {
      const runtime = provider === 'gemini'
        ? getAssistantRuntimeSettings('gemini')
        : getAssistantRuntimeSettings('openai');
      if (!runtime.apiKey) {
        return res.status(503).json({
          ok: false,
          message: runtime.provider === 'gemini'
            ? 'GEMINI_API_KEY manquante côté serveur.'
            : 'OPENAI_API_KEY manquante côté serveur.',
        });
      }
      const result = await runCloudAssistantChat(runtime, payload);
      return res.json({
        ok: true,
        ...result,
        provider: runtime.provider,
        mode: 'cloud',
        contextMeta: {
          dataFound: true,
          needs: contextualData.needs,
          contextTruncated: !!contextualData.contextTruncated,
          contextChars: Number(contextualData.contextChars || 0),
        },
      });
    }

    const settings = getOllamaRuntimeSettings();
    const ollamaMessages = payload.finalMessages.map((m) => ({
      role: m.role === 'assistant' ? 'assistant' : m.role === 'system' ? 'system' : 'user',
      content: String(m.content || ''),
    }));
    const localStatus = await getOllamaLocalStatus(settings);
    let localError = '';
    let cloudError = '';

    if (localStatus.available) {
      try {
        const localModelResolved = localStatus.modelInstalled
          ? settings.localModel
          : (Array.isArray(localStatus.models) && localStatus.models.length
            ? String(localStatus.models[0] || '')
            : settings.localModel);
        const result = await runOllamaChatRequestWithRaw({
          endpoint: `${settings.localBaseUrl}/api/chat`,
          model: localModelResolved,
          messages: ollamaMessages,
          timeoutMs: settings.timeoutMs,
          upstreamLabel: 'Ollama local',
        });
        logAssistantContextDebug('ollama-raw-response', {
          requestId,
          mode: 'local',
          model: localModelResolved,
          raw: result.raw,
        });
        return res.json({
          ok: true,
          text: result.text,
          model: localModelResolved,
          usage: result.usage,
          provider: 'ollama',
          mode: 'local',
          contextMeta: {
            dataFound: true,
            needs: contextualData.needs,
            contextTruncated: !!contextualData.contextTruncated,
            contextChars: Number(contextualData.contextChars || 0),
          },
        });
      } catch (error) {
        localError = String(error?.message || 'Ollama local indisponible.');
        logAssistantContextDebug('ollama-local-error', { requestId, error: localError });
      }
    } else {
      localError = String(localStatus.message || 'Ollama local indisponible.');
      logAssistantContextDebug('ollama-local-unavailable', { requestId, error: localError });
    }

    if (settings.cloudApiKey) {
      try {
        const result = await runOllamaChatRequestWithRaw({
          endpoint: `${settings.cloudApiUrl}/chat`,
          model: settings.cloudModel,
          messages: ollamaMessages,
          timeoutMs: settings.timeoutMs,
          apiKey: settings.cloudApiKey,
          upstreamLabel: 'Ollama cloud',
        });
        logAssistantContextDebug('ollama-raw-response', {
          requestId,
          mode: 'cloud',
          model: settings.cloudModel,
          raw: result.raw,
        });
        return res.json({
          ok: true,
          text: result.text,
          model: settings.cloudModel,
          usage: result.usage,
          provider: 'ollama',
          mode: 'cloud',
          contextMeta: {
            dataFound: true,
            needs: contextualData.needs,
            contextTruncated: !!contextualData.contextTruncated,
            contextChars: Number(contextualData.contextChars || 0),
          },
        });
      } catch (error) {
        cloudError = String(error?.message || 'Ollama cloud indisponible.');
        logAssistantContextDebug('ollama-cloud-error', { requestId, error: cloudError });
      }
    }

    if (!localStatus.available && !settings.cloudApiKey) {
      return res.status(503).json({
        ok: false,
        message: 'Ollama indisponible: local arrêté et clé cloud absente (OLLAMA_API_KEY).',
      });
    }
    return res.status(502).json({
      ok: false,
      message: `Ollama indisponible. Local: ${localError || 'n/a'}${settings.cloudApiKey ? ` | Cloud: ${cloudError || 'n/a'}` : ''}`,
    });
  } catch (error) {
    const statusCode = Number(error?.statusCode || 500);
    logAssistantContextDebug('contextual-chat-error', { requestId, error: String(error?.message || error) });
    return res.status(statusCode).json({
      ok: false,
      message: error?.message || 'Assistant contextuel indisponible.',
    });
  }
});

app.post('/api/assistant/chat', async (req, res) => {
  try {
    const runtime = getAssistantRuntimeSettings();
    if (!runtime.apiKey) {
      return res.status(503).json({
        ok: false,
        message: runtime.provider === 'gemini' ? 'GEMINI_API_KEY manquante côté serveur.' : 'OPENAI_API_KEY manquante côté serveur.',
      });
    }
    const payload = buildAssistantConversationPayload(req.body || {});
    const result = await runCloudAssistantChat(runtime, payload);
    return res.json({
      ok: true,
      ...result,
      provider: runtime.provider,
    });
  } catch (error) {
    const statusCode = Number(error?.statusCode || 500);
    return res.status(statusCode).json({
      ok: false,
      message: error?.message || 'Assistant cloud indisponible.',
    });
  }
});

app.post('/api/assistant/gemini/chat', async (req, res) => {
  try {
    const runtime = getAssistantRuntimeSettings('gemini');
    if (!runtime.apiKey) {
      return res.status(503).json({
        ok: false,
        message: 'GEMINI_API_KEY manquante côté serveur.',
      });
    }
    const payload = buildAssistantConversationPayload(req.body || {});
    const result = await runCloudAssistantChat(runtime, payload);
    return res.json({
      ok: true,
      ...result,
      provider: 'gemini',
    });
  } catch (error) {
    const statusCode = Number(error?.statusCode || 500);
    return res.status(statusCode).json({
      ok: false,
      message: error?.message || 'Assistant Gemini cloud indisponible.',
    });
  }
});

app.post('/api/assistant/ollama/chat', async (req, res) => {
  try {
    const settings = getOllamaRuntimeSettings();
    const payload = buildAssistantConversationPayload(req.body || {});
    const messages = payload.finalMessages.map((m) => ({
      role: m.role === 'assistant' ? 'assistant' : m.role === 'system' ? 'system' : 'user',
      content: String(m.content || ''),
    }));
    const localStatus = await getOllamaLocalStatus(settings);
    let localError = '';
    let cloudError = '';

    if (localStatus.available) {
      try {
        const localModelResolved = localStatus.modelInstalled
          ? settings.localModel
          : (Array.isArray(localStatus.models) && localStatus.models.length ? String(localStatus.models[0] || '') : settings.localModel);
        const result = await runOllamaChatRequest({
          endpoint: `${settings.localBaseUrl}/api/chat`,
          model: localModelResolved,
          messages,
          timeoutMs: settings.timeoutMs,
          upstreamLabel: 'Ollama local',
        });
        return res.json({
          ok: true,
          ...result,
          provider: 'ollama',
          mode: 'local',
          model: localModelResolved,
        });
      } catch (error) {
        localError = String(error?.message || 'Ollama local indisponible.');
      }
    } else {
      localError = String(localStatus.message || 'Ollama local indisponible.');
    }

    if (settings.cloudApiKey) {
      try {
        const result = await runOllamaChatRequest({
          endpoint: `${settings.cloudApiUrl}/chat`,
          model: settings.cloudModel,
          messages,
          timeoutMs: settings.timeoutMs,
          apiKey: settings.cloudApiKey,
          upstreamLabel: 'Ollama cloud',
        });
        return res.json({
          ok: true,
          ...result,
          provider: 'ollama',
          mode: 'cloud',
        });
      } catch (error) {
        cloudError = String(error?.message || 'Ollama cloud indisponible.');
      }
    }

    if (!localStatus.available && !settings.cloudApiKey) {
      return res.status(503).json({
        ok: false,
        message: 'Ollama indisponible: local arrêté et clé cloud absente (OLLAMA_API_KEY).',
      });
    }
    return res.status(502).json({
      ok: false,
      message: `Ollama indisponible. Local: ${localError || 'n/a'}${settings.cloudApiKey ? ` | Cloud: ${cloudError || 'n/a'}` : ''}`,
    });
  } catch (error) {
    const statusCode = Number(error?.statusCode || 500);
    return res.status(statusCode).json({
      ok: false,
      message: error?.message || 'Assistant Ollama indisponible.',
    });
  }
});

function ensureOfflineStore() {
  fs.mkdirSync(OFFLINE_CACHE_DIR, { recursive: true });
  fs.mkdirSync(OFFLINE_IMAGES_DIR, { recursive: true });
}

ensureOfflineStore();

function previewSecret(secret = '') {
  const raw = String(secret || '').trim();
  if (!raw) return '';
  if (raw.length <= 8) return `${raw.slice(0, 2)}***`;
  return `${raw.slice(0, 6)}...${raw.slice(-4)}`;
}

function loadAssistantRuntimeConfig() {
  try {
    if (!fs.existsSync(ASSISTANT_CONFIG_PATH)) return;
    const raw = fs.readFileSync(ASSISTANT_CONFIG_PATH, 'utf8');
    const json = JSON.parse(raw || '{}');
    if (Object.prototype.hasOwnProperty.call(json, 'provider')) {
      assistantProviderRuntime = String(json.provider || '').trim().toLowerCase() || ASSISTANT_PROVIDER || 'openai';
    }
    if (Object.prototype.hasOwnProperty.call(json, 'apiKey')) {
      assistantApiKeyRuntime = String(json.apiKey || '').trim();
    }
    if (Object.prototype.hasOwnProperty.call(json, 'model')) {
      assistantModelRuntime = String(json.model || '').trim();
    }
    if (Object.prototype.hasOwnProperty.call(json, 'baseUrl')) {
      assistantBaseUrlRuntime = String(json.baseUrl || '').trim();
    } else if (Object.prototype.hasOwnProperty.call(json, 'chatUrl')) {
      assistantBaseUrlRuntime = String(json.chatUrl || '').trim();
    }
    if (Object.prototype.hasOwnProperty.call(json, 'copyPromptTemplate')) {
      const tpl = String(json.copyPromptTemplate || '').trim();
      assistantCopyPromptTemplateRuntime = tpl || DEFAULT_COPY_PROMPT_TEMPLATE;
    }
  } catch (error) {
    console.warn(`[assistant-config] load failed: ${error.message}`);
  }
}

function saveAssistantRuntimeConfig() {
  const payload = {
    provider: String(assistantProviderRuntime || 'openai'),
    apiKey: String(assistantApiKeyRuntime || '').trim(),
    model: String(assistantModelRuntime || '').trim(),
    baseUrl: String(assistantBaseUrlRuntime || '').trim(),
    copyPromptTemplate: String(assistantCopyPromptTemplateRuntime || DEFAULT_COPY_PROMPT_TEMPLATE),
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(ASSISTANT_CONFIG_PATH, JSON.stringify(payload, null, 2), 'utf8');
}

loadAssistantRuntimeConfig();

function loadSalesSegmentsRuntimeConfig() {
  try {
    if (!fs.existsSync(SALES_SEGMENTS_CONFIG_PATH)) return;
    const raw = fs.readFileSync(SALES_SEGMENTS_CONFIG_PATH, 'utf8');
    const json = JSON.parse(raw || '{}');
    if (Object.prototype.hasOwnProperty.call(json, 'proClientCodes')) {
      setProClientCodesRuntime(json.proClientCodes);
    }
  } catch (error) {
    console.warn(`[sales-segments-config] load failed: ${error.message}`);
  }
}

function saveSalesSegmentsRuntimeConfig() {
  const payload = {
    proClientCodes: [...proClientCodesRuntime],
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(SALES_SEGMENTS_CONFIG_PATH, JSON.stringify(payload, null, 2), 'utf8');
}

loadSalesSegmentsRuntimeConfig();

app.get('/api/system/assistant/config', (_req, res) => {
  const runtime = getAssistantRuntimeSettings();
  const hasKey = !!runtime.apiKey;
  return res.json({
    ok: true,
    provider: runtime.provider,
    enabled: hasKey,
    hasKey,
    keyPreview: hasKey ? previewSecret(runtime.apiKey) : '',
    model: runtime.model,
    chatUrl: runtime.provider === 'openai' ? runtime.baseUrl : '',
    baseUrl: runtime.provider === 'gemini' ? runtime.baseUrl : '',
    copyPromptTemplate: String(assistantCopyPromptTemplateRuntime || DEFAULT_COPY_PROMPT_TEMPLATE),
  });
});

app.post('/api/system/assistant/config', (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    if (Object.prototype.hasOwnProperty.call(body, 'provider')) {
      assistantProviderRuntime = String(body.provider || '').trim().toLowerCase() || 'openai';
    }
    if (Object.prototype.hasOwnProperty.call(body, 'apiKey')) {
      assistantApiKeyRuntime = String(body.apiKey || '').trim();
    }
    if (Object.prototype.hasOwnProperty.call(body, 'model')) {
      assistantModelRuntime = String(body.model || '').trim();
    }
    if (Object.prototype.hasOwnProperty.call(body, 'baseUrl')) {
      assistantBaseUrlRuntime = String(body.baseUrl || '').trim();
    } else if (Object.prototype.hasOwnProperty.call(body, 'chatUrl')) {
      assistantBaseUrlRuntime = String(body.chatUrl || '').trim();
    }
    if (Object.prototype.hasOwnProperty.call(body, 'copyPromptTemplate')) {
      const tpl = String(body.copyPromptTemplate || '').trim();
      assistantCopyPromptTemplateRuntime = tpl || DEFAULT_COPY_PROMPT_TEMPLATE;
    }
    saveAssistantRuntimeConfig();
    const runtime = getAssistantRuntimeSettings();
    const hasKey = !!runtime.apiKey;
    return res.json({
      ok: true,
      provider: runtime.provider,
      enabled: hasKey,
      hasKey,
      keyPreview: hasKey ? previewSecret(runtime.apiKey) : '',
      model: runtime.model,
      chatUrl: runtime.provider === 'openai' ? runtime.baseUrl : '',
      baseUrl: runtime.provider === 'gemini' ? runtime.baseUrl : '',
      copyPromptTemplate: String(assistantCopyPromptTemplateRuntime || DEFAULT_COPY_PROMPT_TEMPLATE),
    });
  } catch (error) {
    return res.status(500).json({
      ok: false,
      message: error?.message || 'Impossible de sauvegarder la configuration assistant.',
    });
  }
});

app.get('/api/system/sales-segments/config', (_req, res) => {
  return res.json({
    ok: true,
    proClientCodes: [...proClientCodesRuntime],
    keywords: [...PRO_CLIENT_KEYWORDS_NORMALIZED],
  });
});

app.post('/api/system/sales-segments/config', (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    if (!Object.prototype.hasOwnProperty.call(body, 'proClientCodes')) {
      return res.status(400).json({ ok: false, message: 'Champ proClientCodes manquant.' });
    }
    const nextCodes = setProClientCodesRuntime(body.proClientCodes);
    saveSalesSegmentsRuntimeConfig();
    return res.json({
      ok: true,
      proClientCodes: [...nextCodes],
      count: nextCodes.length,
      message: 'Codes clients pro enregistrés.',
    });
  } catch (error) {
    return res.status(500).json({
      ok: false,
      message: error?.message || 'Impossible de sauvegarder la config clients pro.',
    });
  }
});

// Exclusions manuelles des KPI rupture : partagées entre tous les postes (avant : localStorage par navigateur).
const RUPTURE_EXCLUSIONS_PATH = path.join(OFFLINE_CACHE_DIR, 'rupture-exclusions.json');
const normalizeRuptureExclusionRef = (value) => String(value ?? '').trim().toUpperCase().slice(0, 64);
const readRuptureExclusions = () => {
  const json = readJsonFile(RUPTURE_EXCLUSIONS_PATH, {}) || {};
  const list = Array.isArray(json.refs) ? json.refs : [];
  return new Set(list.map(normalizeRuptureExclusionRef).filter(Boolean));
};

app.get('/api/system/rupture-exclusions', (_req, res) => {
  return res.json({ ok: true, refs: [...readRuptureExclusions()] });
});

// Body : { refs: ["REF", ...], excluded: true|false } — ajoute ou retire ces références.
app.post('/api/system/rupture-exclusions', (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const refs = (Array.isArray(body.refs) ? body.refs : [])
      .map(normalizeRuptureExclusionRef)
      .filter(Boolean);
    if (!refs.length || typeof body.excluded !== 'boolean') {
      return res.status(400).json({ ok: false, message: 'Champs refs (liste) et excluded (booléen) requis.' });
    }
    const set = readRuptureExclusions();
    refs.forEach((ref) => (body.excluded ? set.add(ref) : set.delete(ref)));
    writeJsonFile(RUPTURE_EXCLUSIONS_PATH, { refs: [...set].sort(), updatedAt: new Date().toISOString() });
    return res.json({ ok: true, refs: [...set], count: set.size });
  } catch (error) {
    return res.status(500).json({ ok: false, message: error?.message || 'Impossible d\'enregistrer les exclusions.' });
  }
});

const offlineDb = new DatabaseSync(OFFLINE_DB_PATH);
offlineDb.exec(`
  CREATE TABLE IF NOT EXISTS offline_cache (
    cache_key TEXT PRIMARY KEY,
    payload_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
`);

function saveOfflinePayload(cacheKey, value) {
  // Cache hors ligne partagé = données de la base globale : rien n'y entre depuis une base de session.
  if (scopedSageDatabase()) return;
  try {
    const stmt = offlineDb.prepare(`
      INSERT INTO offline_cache (cache_key, payload_json, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(cache_key) DO UPDATE SET
        payload_json = excluded.payload_json,
        updated_at = excluded.updated_at
    `);
    stmt.run(cacheKey, JSON.stringify(value), nowMs());
  } catch (error) {
    console.warn(`[offline] save failed for ${cacheKey}: ${error.message}`);
  }
}

function deleteOfflinePayload(cacheKey) {
  if (scopedSageDatabase()) return;
  try {
    const stmt = offlineDb.prepare('DELETE FROM offline_cache WHERE cache_key = ?');
    stmt.run(cacheKey);
  } catch (error) {
    console.warn(`[offline] delete failed for ${cacheKey}: ${error.message}`);
  }
}

function readOfflinePayload(cacheKey, maxAgeMs = OFFLINE_MAX_AGE_MS) {
  // Pas de repli silencieux sur les données hors ligne de la base globale.
  if (scopedSageDatabase()) return null;
  try {
    const stmt = offlineDb.prepare('SELECT payload_json, updated_at FROM offline_cache WHERE cache_key = ?');
    const row = stmt.get(cacheKey);
    if (!row?.payload_json) return null;
    const ageMs = nowMs() - Number(row.updated_at || 0);
    if (maxAgeMs > 0 && ageMs > maxAgeMs) return null;
    return {
      value: JSON.parse(row.payload_json),
      updatedAt: new Date(Number(row.updated_at || 0)).toISOString(),
      ageMs,
    };
  } catch (error) {
    console.warn(`[offline] read failed for ${cacheKey}: ${error.message}`);
    return null;
  }
}

async function fetchWithOffline({
  runtimeCacheKey,
  offlineKey,
  ttlMs = CACHE_TTL_MS,
  skipCache = false,
  fetcher,
  maxOfflineAgeMs = OFFLINE_MAX_AGE_MS,
}) {
  try {
    const value = await cachedFetch({
      key: runtimeCacheKey || offlineKey,
      ttlMs,
      skipCache,
      fetcher,
    });
    if (offlineKey) saveOfflinePayload(offlineKey, value);
    return { value, fromOffline: false, offlineUpdatedAt: null };
  } catch (onlineError) {
    const local = offlineKey ? readOfflinePayload(offlineKey, maxOfflineAgeMs) : null;
    if (!local) throw onlineError;
    return {
      value: local.value,
      fromOffline: true,
      offlineUpdatedAt: local.updatedAt,
      offlineError: onlineError.message,
    };
  }
}

function inferImageExtension(contentType = '') {
  const ct = String(contentType).toLowerCase();
  if (ct.includes('png')) return 'png';
  if (ct.includes('webp')) return 'webp';
  if (ct.includes('gif')) return 'gif';
  if (ct.includes('avif')) return 'avif';
  return 'jpg';
}

function parseBase64ImagePayload(payload = '') {
  const raw = String(payload || '').trim();
  if (!raw) return null;
  const dataMatch = raw.match(/^data:([^;]+);base64,(.+)$/i);
  const base64 = dataMatch ? dataMatch[2] : raw;
  const mime = dataMatch ? dataMatch[1] : '';
  try {
    const buffer = Buffer.from(base64, 'base64');
    if (!buffer.length) return null;
    return { buffer, mimeType: mime || 'image/jpeg' };
  } catch {
    return null;
  }
}

function extractPrestaImageId(raw = '') {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  try {
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      const json = JSON.parse(trimmed);
      return Number(
        json?.image?.id
        || json?.prestashop?.image?.id
        || json?.prestashop?.image?.id_image
        || 0
      ) || null;
    }
  } catch {}
  try {
    const parsed = parser.parse(trimmed);
    const candidate =
      parsed?.prestashop?.image?.id
      || parsed?.prestashop?.image?.id_image
      || parsed?.image?.id
      || parsed?.image?.id_image
      || null;
    const n = Number(candidate || 0);
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {}
  return null;
}

function imageFilePath(productId, imageId, ext = 'jpg') {
  const pid = String(productId || '').replace(/[^\dA-Za-z_-]/g, '');
  const iid = String(imageId || '').replace(/[^\dA-Za-z_-]/g, '');
  return path.join(OFFLINE_IMAGES_DIR, `${pid}-${iid}.${ext}`);
}

async function fetchAndCachePrestaImage(productId, imageId, timeoutMs = OFFLINE_IMAGE_TIMEOUT_MS) {
  if (!PS_API_KEY) throw new Error('PS_API_KEY is missing');
  const auth = Buffer.from(`${PS_API_KEY}:`).toString('base64');
  const url = `${PS_BASE_URL}/images/products/${encodeURIComponent(productId)}/${encodeURIComponent(imageId)}`;
  const response = await fetchWithTimeout(url, {
    headers: { Authorization: `Basic ${auth}` },
  }, timeoutMs);

  if (!response.ok) {
    const txt = await response.text();
    throw new Error(`Presta image ${response.status}: ${txt.slice(0, 200)}`);
  }

  const arr = await response.arrayBuffer();
  const buf = Buffer.from(arr);
  const ct = response.headers.get('content-type') || 'image/jpeg';
  const ext = inferImageExtension(ct);
  const targetPath = imageFilePath(productId, imageId, ext);
  fs.writeFileSync(targetPath, buf);
  return { buffer: buf, contentType: ct, path: targetPath };
}

async function uploadPrestaProductImage(productId, file) {
  if (!PS_API_KEY) throw new Error('PS_API_KEY is missing');
  const auth = Buffer.from(`${PS_API_KEY}:`).toString('base64');
  const url = `${PS_BASE_URL}/images/products/${encodeURIComponent(productId)}`;
  const userAgent = 'HubMarketing-PrestaUploader/1.0';

  const tryMultipart = async () => {
    const form = new FormData();
    const blob = new Blob([file.buffer], { type: file.mimetype || 'image/jpeg' });
    form.append('image', blob, file.originalname || `product-${productId}.jpg`);
    return fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: {
          Authorization: `Basic ${auth}`,
          Accept: 'application/xml',
          'User-Agent': userAgent,
        },
        body: form,
      },
      PS_IMAGE_UPLOAD_TIMEOUT_MS
    );
  };

  const tryRaw = async () => fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers: {
        Authorization: `Basic ${auth}`,
        Accept: 'application/xml',
        'User-Agent': userAgent,
        'Content-Type': file.mimetype || 'image/jpeg',
      },
      body: file.buffer,
    },
    PS_IMAGE_UPLOAD_TIMEOUT_MS
  );

  let response = await tryMultipart();
  let raw = await response.text();
  if (!response.ok) {
    // The house-store.com WAF answers raw-body uploads with an Apache 403 page,
    // so the multipart error is the meaningful one when both attempts fail.
    const multipartStatus = response.status;
    const multipartRaw = raw;
    response = await tryRaw();
    raw = await response.text();
    if (!response.ok) {
      const details = extractPrestaErrorExcerpt(multipartRaw, 300);
      throw new Error(`PrestaShop ${multipartStatus}${details ? `: ${details}` : ''}`);
    }
  }

  return {
    raw,
    imageId: extractPrestaImageId(raw),
  };
}

async function warmupProductImages(limit = OFFLINE_IMAGE_PREFETCH_LIMIT) {
  if (limit <= 0) return { cached: 0, attempted: 0 };
  try {
    const data = await psGet('products', {
      output_format: 'JSON',
      display: '[id,id_default_image]',
      limit: `0,${Math.min(limit, 2000)}`,
      sort: '[id_DESC]',
    });
    const rows = toArray(data?.prestashop?.products?.product || data?.products || []);
    let cached = 0;
    let attempted = 0;
    let failed = 0;
    let failStreak = 0;
    for (const p of rows) {
      const imgs = p?.associations?.images;
      const rawImgId = (Array.isArray(imgs) ? imgs[0]?.id : imgs?.id) || p.id_default_image;
      const imageId = Number(rawImgId || 0);
      const productId = Number(p.id || 0);
      if (!imageId || !productId) continue;
      attempted += 1;
      const existing = ['jpg', 'png', 'webp', 'gif', 'avif']
        .map(ext => imageFilePath(productId, imageId, ext))
        .find(fp => fs.existsSync(fp));
      if (existing) {
        cached += 1;
        failStreak = 0;
        continue;
      }
      try {
        await fetchAndCachePrestaImage(productId, imageId, OFFLINE_IMAGE_TIMEOUT_MS);
        cached += 1;
        failStreak = 0;
      } catch {
        failed += 1;
        failStreak += 1;
        if (failStreak >= OFFLINE_IMAGE_FAIL_STREAK_STOP) break;
      }
    }
    return { cached, attempted, failed };
  } catch {
    return { cached: 0, attempted: 0, failed: 0 };
  }
}

function psHeaders() {
  const auth = Buffer.from(`${PS_API_KEY}:`).toString('base64');
  return {
    Authorization: `Basic ${auth}`,
    Accept: 'application/xml',
  };
}

function formatPrestaPrice(value) {
  const n = Number(value || 0);
  const safe = Number.isFinite(n) ? n : 0;
  return safe.toFixed(6);
}

const prestaTaxRateCache = { at: 0, map: {}, mapWithConfiguredFallback: {} };
async function getPrestaTaxRateMap({ includeConfiguredFallback = false } = {}) {
  const now = Date.now();
  const cacheKey = includeConfiguredFallback ? 'mapWithConfiguredFallback' : 'map';
  if (now - prestaTaxRateCache.at < CACHE_TTL_MS && Object.keys(prestaTaxRateCache[cacheKey] || {}).length) {
    return prestaTaxRateCache[cacheKey] || {};
  }
  const [taxRulesRes, taxRatesRes] = await Promise.all([
    psGet('tax_rules', { output_format: 'JSON', display: 'full', limit: '0,5000' }),
    psGet('taxes', { output_format: 'JSON', display: 'full', limit: '0,5000' }),
  ]);
  const taxRules = toArray(taxRulesRes?.prestashop?.tax_rules?.tax_rule || taxRulesRes?.tax_rules || []);
  const taxes = toArray(taxRatesRes?.prestashop?.taxes?.tax || taxRatesRes?.taxes || []);
  const taxById = new Map();
  taxes.forEach(t => {
    const id = String(t?.id || '').trim();
    if (id) taxById.set(id, Number(t?.rate || 0) || 0);
  });
  const resultMap = {};
  taxRules.forEach(r => {
    const gid = String(r?.id_tax_rules_group || '').trim();
    const taxId = String(r?.id_tax || '').trim();
    if (!gid || !taxId) return;
    resultMap[gid] = Math.max(Number(resultMap[gid] || 0), Number(taxById.get(taxId) || 0));
  });
  const mapWithConfiguredFallback = { ...resultMap };
  if (includeConfiguredFallback) {
    // Optional fallback for diagnostics only.
    Object.entries(PS_TAX_RATE_BY_RULES_GROUP || {}).forEach(([gid, rate]) => {
      const mappedRate = normalizeTaxRate(rate);
      if (!(mappedRate > 0)) return;
      const current = normalizeTaxRate(mapWithConfiguredFallback?.[String(gid)] || 0);
      if (!(current > 0)) {
        mapWithConfiguredFallback[String(gid)] = mappedRate;
      }
    });
  }
  prestaTaxRateCache.at = now;
  prestaTaxRateCache.map = resultMap || {};
  prestaTaxRateCache.mapWithConfiguredFallback = mapWithConfiguredFallback || {};
  return prestaTaxRateCache[cacheKey] || {};
}

function normalizeTaxRate(rate) {
  let n = Number(rate || 0);
  if (!Number.isFinite(n) || n <= 0) return 0;
  if (n > 1000) return 0;
  if (n > 100) n = n / 10;
  if (n > 0 && n <= 1) n = n * 100;
  return Math.max(0, Math.min(100, n));
}

function resolvePrestaTaxRulesGroupIdFromRate(rateRaw, taxRateMap = {}) {
  const rate = normalizeTaxRate(rateRaw);
  if (!rate) return 0;
  const rateKey = Number(rate.toFixed(2)).toFixed(2);
  const mappedGroupId = Number(PS_TAX_RULES_GROUP_BY_RATE?.[rateKey] || 0);
  if (Number.isFinite(mappedGroupId) && mappedGroupId > 0) {
    const mappedRateFromPresta = normalizeTaxRate(taxRateMap?.[String(mappedGroupId)] || 0);
    // Never trust configured ids if they are not visible/valid in current Presta tax rules.
    if (Math.abs(mappedRateFromPresta - rate) <= 0.01) {
      return Math.round(mappedGroupId);
    }
  }
  const entries = Object.entries(taxRateMap || {})
    .map(([id, val]) => ({ id: Number(id), rate: normalizeTaxRate(val) }))
    .filter(r => Number.isFinite(r.id) && r.id > 0 && r.rate > 0);
  if (!entries.length) return 0;
  let best = entries[0];
  let bestDiff = Math.abs(best.rate - rate);
  for (const e of entries) {
    const diff = Math.abs(e.rate - rate);
    if (diff < bestDiff) {
      best = e;
      bestDiff = diff;
    }
  }
  // Strict matching: do not silently map 11% to 22%, etc.
  if (bestDiff > 0.01) return 0;
  return best.id || 0;
}

function buildPrestaXml(xmlObj) {
  let built = String(xmlBuilder.build(xmlObj) || '');
  built = built.replace(/^\uFEFF/, '').trimStart();
  built = built.replace(/^<\?xml[^>]*\?>\s*/i, '');
  return `<?xml version="1.0" encoding="UTF-8"?>${built}`;
}

function readXmlText(node) {
  if (node === null || node === undefined) return '';
  if (typeof node === 'string' || typeof node === 'number' || typeof node === 'boolean') return String(node);
  if (typeof node === 'object') {
    if (node['#text'] !== undefined) return String(node['#text']);
    if (node.text !== undefined) return String(node.text);
  }
  return '';
}

function extractPrestaErrors(raw = '') {
  try {
    const parsed = parser.parse(String(raw || '').trim());
    const errNode = parsed?.prestashop?.errors?.error || parsed?.prestashop?.error || null;
    if (!errNode) return '';
    const arr = toArray(errNode);
    const msgs = arr.map(e => readXmlText(e?.message || e?.msg || e || '')).filter(Boolean);
    const codes = arr.map(e => readXmlText(e?.code || e || '')).filter(Boolean);
    const msg = msgs.join(' | ');
    const code = codes.length ? ` (code ${codes.join(',')})` : '';
    return msg ? `${msg}${code}` : 'Erreur PrestaShop';
  } catch {
    return '';
  }
}

function extractPrestaErrorExcerpt(raw = '', maxLen = 420) {
  const text = String(raw || '').trim();
  if (!text) return '';
  const parsedMsg = extractPrestaErrors(text);
  if (parsedMsg) return parsedMsg.slice(0, maxLen);
  return text.replace(/\s+/g, ' ').slice(0, maxLen);
}

function buildPrestaHttpError({
  status = 0,
  raw = '',
  method = 'GET',
  path = '',
  url = '',
  query = {},
  message = '',
}) {
  const statusNum = Number(status || 0) || 0;
  const details = extractPrestaErrorExcerpt(raw);
  const baseMessage = message
    || `PrestaShop ${statusNum || 'ERR'}${details ? `: ${details}` : ''}`;
  const err = new Error(baseMessage);
  err.source = 'prestashop';
  err.status = statusNum;
  err.details = details;
  err.raw = String(raw || '');
  err.request = {
    method: String(method || 'GET').toUpperCase(),
    path: String(path || ''),
    url: String(url || ''),
    query: query && typeof query === 'object' ? query : {},
  };
  return err;
}

function normalizePrestaError(errorLike, fallbackMessage = 'Erreur PrestaShop.') {
  const status = Number(errorLike?.status || 0) || 0;
  const details = String(
    errorLike?.details
      || extractPrestaErrorExcerpt(errorLike?.raw || '')
      || errorLike?.message
      || ''
  ).trim();
  const message = String(
    errorLike?.message
      || (status ? `PrestaShop ${status}${details ? `: ${details}` : ''}` : '')
      || fallbackMessage
  ).trim();
  return {
    source: 'prestashop',
    status: status || null,
    details,
    message: message || fallbackMessage,
    request: errorLike?.request || null,
  };
}

function isPrestaMissingImageError(errorLike) {
  const status = Number(errorLike?.status || 0);
  if (status === 404) return true;
  const text = String(errorLike?.details || errorLike?.message || '').toLowerCase();
  return text.includes('not found')
    || text.includes('n\'existe')
    || text.includes('does not exist')
    || text.includes('already deleted')
    || text.includes('introuvable');
}

function extractVersionFromSetupName(filename = '') {
  const name = String(filename || '');
  const m = name.match(/Setup\s+([0-9]+\.[0-9]+\.[0-9]+(?:\.[0-9]+)?)/i);
  return m?.[1] ? String(m[1]) : '';
}

function findLatestSetup(candidates = []) {
  const files = [];
  candidates.forEach((dir) => {
    try {
      if (!fs.existsSync(dir)) return;
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      entries.forEach((e) => {
        if (!e.isFile()) return;
        const name = String(e.name || '');
        if (!name.toLowerCase().endsWith('.exe')) return;
        if (!name.toLowerCase().includes(UPDATE_SETUP_PREFIX.toLowerCase())) return;
        const full = path.join(dir, name);
        const stat = fs.statSync(full);
        files.push({ path: full, name, mtime: stat.mtimeMs || 0 });
      });
    } catch {}
  });
  files.sort((a, b) => b.mtime - a.mtime);
  return files[0] || null;
}

function toTimestampMs(value = null) {
  if (value === null || value === undefined || value === '') return 0;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

function resolvePublishedBuildArtifacts(progressLike = null) {
  const progress = progressLike && typeof progressLike === 'object' ? progressLike : {};
  const updatesDir = sanitizeUpdateDirValue(progress?.updatesDir || getUpdateDirRuntime()) || getUpdateDirRuntime();
  const manifestPathRequested = String(progress?.manifestPath || getUpdateManifestPath(updatesDir)).trim();
  const manifestPath = resolveExistingManifestPath(manifestPathRequested) || manifestPathRequested;
  const manifest = readJsonFileSafe(manifestPath) || {};
  const setupName = String(manifest?.setup_url || '').trim();
  let setupPath = '';
  if (setupName && manifestPath) {
    const candidate = path.join(path.dirname(manifestPath), setupName);
    if (fs.existsSync(candidate)) setupPath = candidate;
  }
  if (!setupPath) {
    const latest = findLatestSetup([
      updatesDir,
      path.resolve(__dirname, '..', '..', 'releases'),
    ]);
    if (latest?.path) setupPath = latest.path;
  }
  let setupMtime = 0;
  if (setupPath && fs.existsSync(setupPath)) {
    try { setupMtime = Number(fs.statSync(setupPath)?.mtimeMs || 0); } catch {}
  }
  let manifestMtime = 0;
  if (manifestPath && fs.existsSync(manifestPath)) {
    try { manifestMtime = Number(fs.statSync(manifestPath)?.mtimeMs || 0); } catch {}
  }
  const setupVersion = String(
    manifest?.version
    || extractVersionFromSetupName(path.basename(String(setupPath || '')))
    || ''
  ).trim();
  return {
    updatesDir,
    manifestPath,
    setupPath,
    setupVersion,
    publishedAtMs: Math.max(setupMtime, manifestMtime, toTimestampMs(manifest?.published_at), 0),
  };
}

function sha256File(filePath) {
  const hash = createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let bytesRead = 0;
    do {
      bytesRead = fs.readSync(fd, buffer, 0, buffer.length, null);
      if (bytesRead > 0) {
        hash.update(buffer.subarray(0, bytesRead));
      }
    } while (bytesRead > 0);
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex').toUpperCase();
}

function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) fs.mkdirSync(dirPath, { recursive: true });
}

let updateConfigLoaded = false;
const sanitizeUpdateDirValue = (value = '') => {
  const raw = String(value || '').trim();
  if (!raw) return '';
  return path.resolve(raw);
};
const saveUpdateRuntimeConfig = () => {
  const payload = {
    updateDir: getUpdateDirRuntime(),
    updatedAt: new Date().toISOString(),
  };
  saveJsonFileSafe(UPDATE_CONFIG_PATH, payload);
};
const ensureUpdateRuntimeConfigLoaded = () => {
  if (updateConfigLoaded) return;
  updateConfigLoaded = true;
  const json = readJsonFileObjectSafe(UPDATE_CONFIG_PATH) || {};
  const configured = sanitizeUpdateDirValue(json?.updateDir || '');
  if (configured) updateDirRuntime = configured;
};
const getUpdateDirRuntime = () => {
  ensureUpdateRuntimeConfigLoaded();
  return sanitizeUpdateDirValue(updateDirRuntime || DEFAULT_UPDATE_DIR) || DEFAULT_UPDATE_DIR;
};
const getUpdateManifestPath = (updateDir = '') => {
  const dir = sanitizeUpdateDirValue(updateDir) || getUpdateDirRuntime();
  return path.join(dir, 'update-manifest.json');
};
const getUpdateProgressPath = (updateDir = '') => {
  const dir = sanitizeUpdateDirValue(updateDir) || getUpdateDirRuntime();
  return path.join(dir, 'update-progress.json');
};
const setUpdateDirRuntime = (nextDir = '') => {
  const fallback = pickInitialUpdateDir();
  const normalized = sanitizeUpdateDirValue(nextDir);
  updateDirRuntime = normalized || fallback;
  ensureDir(updateDirRuntime);
  saveUpdateRuntimeConfig();
  return updateDirRuntime;
};
const resolveUpdateDirCandidates = () => {
  const out = [];
  const add = (value = '') => {
    const normalized = sanitizeUpdateDirValue(value);
    if (!normalized) return;
    out.push(normalized);
    if (process.platform === 'win32') {
      const m = normalized.match(/^([A-Za-z]):[\\/](.*)$/);
      if (m) {
        const drive = String(m[1] || '').toUpperCase();
        const tail = String(m[2] || '').replace(/[\\/]+/g, '\\');
        const uncRoot = resolveDriveUncRoot(drive);
        if (uncRoot) out.push(path.join(uncRoot, tail));
      }
    }
  };
  add(getUpdateDirRuntime());
  UPDATE_DIR_CANDIDATES.forEach(add);
  const keyFor = (value = '') => (process.platform === 'win32' ? String(value || '').toLowerCase() : String(value || ''));
  const seen = new Set();
  return out.filter((value) => {
    const key = keyFor(value);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

const OPERATION_LOG_SENSITIVE_KEYS = new Set([
  'apikey', 'api_key', 'authorization', 'token', 'password', 'pass', 'secret',
  'smtp', 'auth', 'cookie',
]);
const sanitizeOperationLogPayload = (value, depth = 0) => {
  if (value === null || value === undefined) return value;
  if (depth > 5) return '[truncated-depth]';
  if (typeof value === 'string') {
    if (value.length <= 2000) return value;
    return `${value.slice(0, 2000)}...[truncated]`;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.slice(0, 80).map((item) => sanitizeOperationLogPayload(item, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    const entries = Object.entries(value).slice(0, 120);
    entries.forEach(([key, raw]) => {
      const normalizedKey = String(key || '').toLowerCase();
      if (OPERATION_LOG_SENSITIVE_KEYS.has(normalizedKey) || normalizedKey.includes('password') || normalizedKey.includes('token')) {
        out[key] = '[redacted]';
      } else {
        out[key] = sanitizeOperationLogPayload(raw, depth + 1);
      }
    });
    return out;
  }
  return String(value);
};
const operationLogFilePathForDate = (dateValue = null) => {
  const d = dateValue ? new Date(dateValue) : new Date();
  const y = String(d.getFullYear());
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return path.join(OPERATIONS_LOG_DIR, `operations-${y}-${m}-${day}.jsonl`);
};
const appendOperationLog = (entry = {}) => {
  const record = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    at: new Date().toISOString(),
    scope: String(entry?.scope || 'api'),
    action: String(entry?.action || '').trim(),
    status: String(entry?.status || '').trim() || 'ok',
    method: String(entry?.method || '').trim().toUpperCase(),
    route: String(entry?.route || '').trim(),
    durationMs: Number.isFinite(Number(entry?.durationMs)) ? Math.max(0, Math.round(Number(entry.durationMs))) : 0,
    message: String(entry?.message || '').trim(),
    summary: sanitizeOperationLogPayload(entry?.summary ?? null),
    request: sanitizeOperationLogPayload(entry?.request ?? null),
    response: sanitizeOperationLogPayload(entry?.response ?? null),
  };
  const filePath = operationLogFilePathForDate(record.at);
  ensureDir(path.dirname(filePath));
  fs.appendFileSync(filePath, `${JSON.stringify(record)}\n`, 'utf8');
  return {
    ...record,
    file: filePath,
    url: `/api/system/logs/operations/${encodeURIComponent(record.id)}`,
  };
};
const readOperationLogs = (limit = 100) => {
  const max = Math.max(1, Math.min(Number(limit || 100), 500));
  ensureDir(OPERATIONS_LOG_DIR);
  const files = fs.readdirSync(OPERATIONS_LOG_DIR, { withFileTypes: true })
    .filter((it) => it.isFile() && /^operations-\d{4}-\d{2}-\d{2}\.jsonl$/i.test(String(it.name || '')))
    .map((it) => {
      const fullPath = path.join(OPERATIONS_LOG_DIR, it.name);
      let mtime = 0;
      try { mtime = fs.statSync(fullPath).mtimeMs || 0; } catch {}
      return { name: it.name, fullPath, mtime };
    })
    .sort((a, b) => b.mtime - a.mtime);
  const out = [];
  for (const file of files) {
    if (out.length >= max) break;
    let raw = '';
    try {
      raw = String(fs.readFileSync(file.fullPath, 'utf8') || '');
    } catch {
      raw = '';
    }
    if (!raw.trim()) continue;
    const lines = raw.split(/\r?\n/).filter(Boolean).reverse();
    for (const line of lines) {
      if (out.length >= max) break;
      try {
        const rec = JSON.parse(line);
        out.push({
          ...rec,
          file: file.fullPath,
          url: `/api/system/logs/operations/${encodeURIComponent(String(rec?.id || ''))}`,
        });
      } catch {}
    }
  }
  return out;
};
const findOperationLogById = (id = '') => {
  const needle = String(id || '').trim();
  if (!needle) return null;
  const rows = readOperationLogs(800);
  return rows.find((row) => String(row?.id || '').trim() === needle) || null;
};

const toSqlDateValue = (date = new Date()) => (
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
);
const parseIsoDayValue = (value = '') => {
  const s = String(value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return '';
  const d = new Date(`${s}T00:00:00`);
  if (Number.isNaN(d.getTime())) return '';
  return s;
};
const parseRecipientsList = (value = []) => {
  if (Array.isArray(value)) {
    return [...new Set(value.map((v) => String(v || '').trim()).filter(Boolean))];
  }
  return [...new Set(
    String(value || '')
      .split(/[\r\n,;]+/)
      .map((v) => String(v || '').trim())
      .filter(Boolean)
  )];
};
const parseScheduleTimesList = (value = []) => {
  const raw = Array.isArray(value) ? value : String(value || '').split(/[\r\n,;]+/);
  const out = [];
  raw.forEach((item) => {
    const cleaned = String(item || '').trim();
    const m = cleaned.match(/^(\d{1,2})[:hH]?(\d{2})$/);
    if (!m) return;
    const hh = Math.max(0, Math.min(23, Number(m[1] || 0)));
    const mm = Math.max(0, Math.min(59, Number(m[2] || 0)));
    out.push(`${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`);
  });
  return [...new Set(out)].slice(0, 12);
};
const sanitizeEmailReportConfig = (raw) => {
  const src = raw && typeof raw === 'object' ? raw : {};
  const smtpSrc = src.smtp && typeof src.smtp === 'object' ? src.smtp : {};
  const templateSrc = src.template && typeof src.template === 'object' ? src.template : {};
  const defaults = DEFAULT_EMAIL_REPORT_CONFIG;
  const scheduleSrc = src.schedule && typeof src.schedule === 'object' ? src.schedule : {};
  const timezone = String(scheduleSrc.timezone || defaults.schedule.timezone || resolveDefaultReportTimeZone()).trim() || resolveDefaultReportTimeZone();
  const times = parseScheduleTimesList(scheduleSrc.times || defaults.schedule.times);
  return {
    enabled: src.enabled === true,
    smtp: {
      host: String(smtpSrc.host || '').trim(),
      port: Math.max(1, Math.min(65535, Number(smtpSrc.port || defaults.smtp.port || 587))),
      secure: smtpSrc.secure === true,
      user: String(smtpSrc.user || '').trim(),
      pass: String(smtpSrc.pass || '').trim(),
      rejectUnauthorized: smtpSrc.rejectUnauthorized === true,
    },
    from: String(src.from || '').trim(),
    senderName: String(src.senderName || defaults.senderName || 'HOUSE').trim() || 'HOUSE',
    recipients: parseRecipientsList(src.recipients),
    schedule: {
      enabled: scheduleSrc.enabled === true,
      times: times.length ? times : [...defaults.schedule.times],
      timezone,
    },
    remarks: String(src.remarks || '').trim(),
    ecartCaisse: String(src.ecartCaisse || '').trim(),
    template: {
      subject: String(templateSrc.subject || '').trim().slice(0, 400),
      text: String(templateSrc.text || '').slice(0, 120000),
      html: String(templateSrc.html || '').slice(0, 200000),
    },
  };
};
const toEmailReportConfigView = (cfg = emailReportConfigRuntime) => ({
  ...cfg,
  smtp: {
    host: String(cfg?.smtp?.host || ''),
    port: Number(cfg?.smtp?.port || 587),
    secure: !!cfg?.smtp?.secure,
    user: String(cfg?.smtp?.user || ''),
    pass: '',
    hasPass: !!String(cfg?.smtp?.pass || ''),
    rejectUnauthorized: !!cfg?.smtp?.rejectUnauthorized,
  },
});
const getDateTimePartsInTimeZone = (dateValue = new Date(), timeZone = '') => {
  const safeDate = dateValue instanceof Date ? dateValue : new Date(dateValue);
  const tz = String(timeZone || '').trim();
  try {
    const dtf = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz || undefined,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
    const map = {};
    dtf.formatToParts(safeDate).forEach((part) => { map[part.type] = part.value; });
    return {
      year: String(map.year || ''),
      month: String(map.month || ''),
      day: String(map.day || ''),
      hour: String(map.hour || '00'),
      minute: String(map.minute || '00'),
      second: String(map.second || '00'),
    };
  } catch {
    return {
      year: String(safeDate.getFullYear()),
      month: String(safeDate.getMonth() + 1).padStart(2, '0'),
      day: String(safeDate.getDate()).padStart(2, '0'),
      hour: String(safeDate.getHours()).padStart(2, '0'),
      minute: String(safeDate.getMinutes()).padStart(2, '0'),
      second: String(safeDate.getSeconds()).padStart(2, '0'),
    };
  }
};
const getCurrentReportDaySql = (timeZone = '') => {
  const parts = getDateTimePartsInTimeZone(new Date(), timeZone);
  return `${parts.year}-${parts.month}-${parts.day}`;
};
const getCurrentReportTimeKey = (timeZone = '') => {
  const parts = getDateTimePartsInTimeZone(new Date(), timeZone);
  return { daySql: `${parts.year}-${parts.month}-${parts.day}`, hhmm: `${parts.hour}:${parts.minute}` };
};
const sanitizeEmailReportState = (raw) => {
  const src = raw && typeof raw === 'object' ? raw : {};
  const sentObj = src.sentKeys && typeof src.sentKeys === 'object' ? src.sentKeys : {};
  const sentKeys = {};
  Object.entries(sentObj).slice(-500).forEach(([k, v]) => {
    const key = String(k || '').trim();
    if (!key) return;
    const iso = String(v || '').trim();
    if (!iso) return;
    sentKeys[key] = iso;
  });
  return {
    sentKeys,
    lastSentAt: String(src.lastSentAt || '').trim(),
    lastError: String(src.lastError || '').trim(),
  };
};
const saveEmailReportState = () => {
  saveJsonFileSafe(EMAIL_REPORT_STATE_PATH, {
    ...emailReportStateRuntime,
    updatedAt: new Date().toISOString(),
  });
};
const loadEmailReportState = () => {
  const json = readJsonFileObjectSafe(EMAIL_REPORT_STATE_PATH) || {};
  emailReportStateRuntime = sanitizeEmailReportState(json);
};
const saveEmailReportConfig = () => {
  saveJsonFileSafe(EMAIL_REPORT_CONFIG_PATH, {
    ...emailReportConfigRuntime,
    updatedAt: new Date().toISOString(),
  });
};
const loadEmailReportConfig = () => {
  const json = readJsonFileObjectSafe(EMAIL_REPORT_CONFIG_PATH) || {};
  emailReportConfigRuntime = sanitizeEmailReportConfig({ ...DEFAULT_EMAIL_REPORT_CONFIG, ...json });
};
const getEmailReportStatus = () => {
  const schedule = emailReportConfigRuntime?.schedule || {};
  const now = getCurrentReportTimeKey(schedule.timezone || '');
  return {
    schedulerRunning: !!emailReportSchedulerTimer,
    enabled: !!emailReportConfigRuntime?.enabled,
    scheduleEnabled: !!schedule.enabled,
    times: Array.isArray(schedule.times) ? schedule.times : [],
    timezone: String(schedule.timezone || resolveDefaultReportTimeZone()),
    now,
    lastSentAt: String(emailReportStateRuntime?.lastSentAt || ''),
    lastError: String(emailReportStateRuntime?.lastError || ''),
  };
};
const getEmailSentMapByDay = () => {
  const sentObj = emailReportStateRuntime?.sentKeys && typeof emailReportStateRuntime.sentKeys === 'object'
    ? emailReportStateRuntime.sentKeys
    : {};
  const byDay = new Map();
  Object.entries(sentObj).forEach(([keyRaw, atRaw]) => {
    const key = String(keyRaw || '').trim();
    if (!key) return;
    const dayPart = String(key.split('|')[0] || '').trim();
    const daySql = parseIsoDayValue(dayPart);
    if (!daySql) return;
    const at = String(atRaw || '').trim();
    const prev = byDay.get(daySql);
    const nextTs = toTimestampMs(at);
    const prevTs = toTimestampMs(prev?.sentAt || '');
    if (!prev || (nextTs > prevTs)) {
      byDay.set(daySql, {
        daySql,
        sentAt: at,
        key,
      });
    }
  });
  return byDay;
};
const listEncaissementDailyTotals = async ({ fromSql = '', toSql = '' } = {}) => {
  const startSqlRaw = parseIsoDayValue(fromSql) || toSqlDateValue(new Date(new Date().setDate(new Date().getDate() - 20)));
  const endSqlRaw = parseIsoDayValue(toSql) || toSqlDateValue(new Date());
  const startSql = startSqlRaw <= endSqlRaw ? startSqlRaw : endSqlRaw;
  const endSql = startSqlRaw <= endSqlRaw ? endSqlRaw : startSqlRaw;
  const rows = await runQuery(`
    SELECT
      TRY_CONVERT(date, c.${SAGE_PAYMENTS_DATE_SQL}) AS PayDay,
      SUM(ISNULL(TRY_CONVERT(float, c.${SAGE_PAYMENTS_AMOUNT_SQL}), 0)) AS Amount,
      COUNT(*) AS RegCount
    FROM ${TABLE_PAYMENTS} c
    WHERE TRY_CONVERT(date, c.${SAGE_PAYMENTS_DATE_SQL}) >= TRY_CONVERT(date, '${startSql}', 23)
      AND TRY_CONVERT(date, c.${SAGE_PAYMENTS_DATE_SQL}) <= TRY_CONVERT(date, '${endSql}', 23)
      AND c.RG_TypeReg IN (0, 1)
      AND ISNULL(c.CA_No, 0) > 0
    GROUP BY TRY_CONVERT(date, c.${SAGE_PAYMENTS_DATE_SQL})
    ORDER BY TRY_CONVERT(date, c.${SAGE_PAYMENTS_DATE_SQL}) DESC
  `);
  const toNum = (value) => {
    const n = Number(value || 0);
    return Number.isFinite(n) ? n : 0;
  };
  const list = [];
  (rows || []).forEach((row) => {
    const daySql = row?.PayDay ? toSqlDateValue(new Date(row.PayDay)) : '';
    if (!daySql) return;
    const totalAmount = Math.max(0, toNum(row?.Amount));
    const totalRegs = Math.max(0, Math.round(toNum(row?.RegCount)));
    if (totalAmount <= 0 && totalRegs <= 0) return;
    list.push({
      daySql,
      dateLabel: formatDateFrLong(daySql),
      totalAmount,
      totalRegs,
    });
  });
  return {
    from: startSql,
    to: endSql,
    rows: list,
  };
};
const classifyPaymentModeAmount = (modeLabel = '', amount = 0, target = null) => {
  const out = target || { especes: 0, carte: 0, virement: 0, cheque: 0, autres: 0 };
  const n = normalizeText(modeLabel);
  const value = Math.max(0, Number(amount || 0));
  if (!n) {
    out.autres += value;
    return out;
  }
  if (n.includes('espece') || n.includes('cash')) {
    out.especes += value;
  } else if (n.includes('carte') || n.includes('cb') || n.includes('visa') || n.includes('mastercard') || n.includes('tpe')) {
    out.carte += value;
  } else if (n.includes('virement')) {
    out.virement += value;
  } else if (n.includes('cheque') || n.includes('chq')) {
    out.cheque += value;
  } else {
    out.autres += value;
  }
  return out;
};
const classifyPaymentTimingAmount = (modeLabel = '', amount = 0, target = null) => {
  const out = target || { comptant: 0, differe: 0 };
  const n = normalizeText(modeLabel);
  const value = Math.max(0, Number(amount || 0));
  if (!n) {
    out.comptant += value;
    return out;
  }
  const deferredHints = [
    'differe',
    'differ',
    'terme',
    'echeance',
    'traite',
    'traites',
    'lcr',
    'fin de mois',
    'fin mois',
    '30j',
    '45j',
    '60j',
    '90j',
  ];
  const isDeferred = deferredHints.some((hint) => n.includes(hint));
  if (isDeferred) {
    out.differe += value;
  } else {
    out.comptant += value;
  }
  return out;
};
const formatXpf = (value = 0) => {
  const n = Number(value || 0);
  const rounded = Number.isFinite(n) ? Math.round(n) : 0;
  return `${rounded.toLocaleString('fr-FR')} XPF`;
};
const formatDateFrLong = (sqlDate = '') => {
  const s = parseIsoDayValue(sqlDate);
  if (!s) return sqlDate || '';
  const d = new Date(`${s}T00:00:00`);
  if (Number.isNaN(d.getTime())) return s;
  return d.toLocaleDateString('fr-FR', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' });
};
const buildEncaissementReportForDay = async ({ daySql = '', remarks = '', ecartCaisse = '' } = {}) => {
  const targetDay = parseIsoDayValue(daySql) || toSqlDateValue(new Date());
  const rows = await runQuery(`
    SELECT
      ISNULL(NULLIF(LTRIM(RTRIM(CAST(p.R_Intitule AS NVARCHAR(120)))), ''), '(Sans mode)') AS ModeReglement,
      SUM(ISNULL(TRY_CONVERT(float, c.${SAGE_PAYMENTS_AMOUNT_SQL}), 0)) AS Amount,
      COUNT(*) AS RegCount
    FROM ${TABLE_PAYMENTS} c
    LEFT JOIN P_REGLEMENT p ON p.cbIndice = c.N_Reglement
    WHERE TRY_CONVERT(date, c.${SAGE_PAYMENTS_DATE_SQL}) = TRY_CONVERT(date, '${targetDay}', 23)
      AND c.RG_TypeReg IN (0, 1)
      AND ISNULL(c.CA_No, 0) > 0
    GROUP BY ISNULL(NULLIF(LTRIM(RTRIM(CAST(p.R_Intitule AS NVARCHAR(120)))), ''), '(Sans mode)')
    ORDER BY ISNULL(NULLIF(LTRIM(RTRIM(CAST(p.R_Intitule AS NVARCHAR(120)))), ''), '(Sans mode)') ASC
  `);
  const toNum = (v) => {
    const n = Number(v || 0);
    return Number.isFinite(n) ? n : 0;
  };
  const detailRows = toArray(rows).map((row) => ({
    modeReglement: String(row?.ModeReglement || '(Sans mode)').trim(),
    amount: Math.max(0, toNum(row?.Amount)),
    regs: Math.max(0, toNum(row?.RegCount)),
  }));
  const totalAmount = detailRows.reduce((sum, row) => sum + toNum(row.amount), 0);
  const totalRegs = detailRows.reduce((sum, row) => sum + toNum(row.regs), 0);
  const panierMoyen = totalRegs > 0 ? (totalAmount / totalRegs) : 0;
  const modes = detailRows.reduce((acc, row) => classifyPaymentModeAmount(row.modeReglement, row.amount, acc), {
    especes: 0,
    carte: 0,
    virement: 0,
    cheque: 0,
    autres: 0,
  });
  const settlement = detailRows.reduce((acc, row) => classifyPaymentTimingAmount(row.modeReglement, row.amount, acc), {
    comptant: 0,
    differe: 0,
  });
  return {
    daySql: targetDay,
    dateLabel: formatDateFrLong(targetDay),
    totalAmount,
    totalRegs,
    panierMoyen,
    modes,
    settlement,
    remarks: String(remarks || '').trim(),
    ecartCaisse: String(ecartCaisse || '').trim(),
    rows: detailRows,
  };
};
const createReportAttachments = (report = null) => {
  const rep = report && typeof report === 'object' ? report : {};
  const daySql = String(rep.daySql || toSqlDateValue(new Date()));
  const stamp = String(Date.now());
  ensureDir(EMAIL_REPORT_ATTACHMENTS_DIR);
  const xlsxName = `rapport-encaissement-${daySql}-${stamp}.xlsx`;
  const pdfName = `rapport-encaissement-${daySql}-${stamp}.pdf`;
  const xlsxPath = path.join(EMAIL_REPORT_ATTACHMENTS_DIR, xlsxName);
  const pdfPath = path.join(EMAIL_REPORT_ATTACHMENTS_DIR, pdfName);

  const wb = XLSX.utils.book_new();
  const summaryRows = [
    ['Date', rep.dateLabel || daySql],
    ['Montant total', Number(rep.totalAmount || 0)],
    ['Nombre de règlements', Number(rep.totalRegs || 0)],
    ['Panier moyen', Number(rep.panierMoyen || 0)],
    ['Espèces', Number(rep?.modes?.especes || 0)],
    ['Carte bancaire', Number(rep?.modes?.carte || 0)],
    ['Virement', Number(rep?.modes?.virement || 0)],
    ['Chèque', Number(rep?.modes?.cheque || 0)],
    ['Autres', Number(rep?.modes?.autres || 0)],
    ['Écart de caisse', String(rep.ecartCaisse || '')],
    ['Remarques', String(rep.remarks || '')],
  ];
  const wsSummary = XLSX.utils.aoa_to_sheet([['Champ', 'Valeur'], ...summaryRows]);
  XLSX.utils.book_append_sheet(wb, wsSummary, 'Synthese');
  const detailRows = [
    ['Mode règlement', 'Montant', 'Nombre'],
    ...toArray(rep.rows).map((r) => [String(r?.modeReglement || ''), Number(r?.amount || 0), Number(r?.regs || 0)]),
  ];
  const wsDetails = XLSX.utils.aoa_to_sheet(detailRows);
  XLSX.utils.book_append_sheet(wb, wsDetails, 'Detail');
  const xlsxBuf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  fs.writeFileSync(xlsxPath, xlsxBuf);

  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  let y = 52;
  const line = (txt = '', size = 11, extraGap = 0) => {
    doc.setFontSize(size);
    doc.text(String(txt), 40, y);
    y += (size + 8 + extraGap);
  };
  line(`Rapport d'encaissement du ${rep.dateLabel || daySql}`, 14, 3);
  line(`Chiffre d'affaires: ${formatXpf(rep.totalAmount || 0)}`, 12);
  line(`Nombre de règlements: ${Math.round(Number(rep.totalRegs || 0))}`, 11);
  line(`Panier moyen: ${formatXpf(rep.panierMoyen || 0)}`, 11, 2);
  line(`Espèces: ${formatXpf(rep?.modes?.especes || 0)}`, 11);
  line(`Carte bancaire: ${formatXpf(rep?.modes?.carte || 0)}`, 11);
  line(`Virement: ${formatXpf(rep?.modes?.virement || 0)}`, 11);
  line(`Chèque: ${formatXpf(rep?.modes?.cheque || 0)}`, 11);
  line(`Autres: ${formatXpf(rep?.modes?.autres || 0)}`, 11, 2);
  line(`Écart de caisse: ${String(rep.ecartCaisse || '—')}`, 11);
  line(`Remarques: ${String(rep.remarks || '—')}`, 11, 1);
  const pdfBuf = Buffer.from(doc.output('arraybuffer'));
  fs.writeFileSync(pdfPath, pdfBuf);

  return [
    { filename: xlsxName, path: xlsxPath },
    { filename: pdfName, path: pdfPath },
  ];
};
// Page "Cahier d'encaissement" (Artifact) : CA du jour + cumul du mois, alimentée par une tâche
// planifiée quotidienne (voir scripts\push-encaissement-report.*). Lien inclus dans chaque email.
const ENCAISSEMENT_REPORT_PAGE_URL = process.env.ENCAISSEMENT_REPORT_PAGE_URL
  || `http://127.0.0.1:${PORT}/cahier-encaissement`;
const buildEncaissementEmailContent = (report = null) => {
  const rep = report && typeof report === 'object' ? report : {};
  const subject = `Rapport d'encaissement du ${rep.dateLabel || rep.daySql || ''}`;
  const text = [
    'Bonjour,',
    '',
    `Rapport d'encaissement du ${rep.dateLabel || rep.daySql || ''}`,
    '',
    `CHIFFRE D'AFFAIRES: ${formatXpf(rep.totalAmount || 0)}`,
    `Nombre de règlements: ${Math.round(Number(rep.totalRegs || 0))}`,
    `Panier moyen: ${formatXpf(rep.panierMoyen || 0)}`,
    '',
    'Détail des encaissements',
    `- Espèces: ${formatXpf(rep?.modes?.especes || 0)}`,
    `- Carte bancaire: ${formatXpf(rep?.modes?.carte || 0)}`,
    `- Virement: ${formatXpf(rep?.modes?.virement || 0)}`,
    `- Chèque: ${formatXpf(rep?.modes?.cheque || 0)}`,
    `- Autres: ${formatXpf(rep?.modes?.autres || 0)}`,
    '',
    'Distinction des règlements',
    `- Comptant: ${formatXpf(rep?.settlement?.comptant || 0)}`,
    `- Différé: ${formatXpf(rep?.settlement?.differe || 0)}`,
    '',
    `Écart de caisse: ${String(rep.ecartCaisse || '—')}`,
    `Remarques: ${String(rep.remarks || '—')}`,
    '',
    `Voir le cahier du mois : ${ENCAISSEMENT_REPORT_PAGE_URL}`,
    '',
    'Cordialement,',
    'HOUSE',
  ].join('\n');
  const html = `
    <div style="font-family:Arial,Helvetica,sans-serif;color:#0f172a;line-height:1.45">
      <p>Bonjour,</p>
      <p><b>📊 Rapport d'encaissement du ${rep.dateLabel || rep.daySql || ''}</b></p>
      <p>━━━━━━━━━━━━━━━━━━━<br/>
      <b>💰 CHIFFRE D’AFFAIRES</b><br/>
      <b>${formatXpf(rep.totalAmount || 0)}</b><br/>
      ━━━━━━━━━━━━━━━━━━━</p>
      <p>🧾 <b>Nombre de règlements :</b> ${Math.round(Number(rep.totalRegs || 0))}<br/>
      🛒 <b>Panier moyen :</b> ${formatXpf(rep.panierMoyen || 0)}</p>
      <p><b>💳 Détail des encaissements</b><br/>
      💵 Espèces : <b>${formatXpf(rep?.modes?.especes || 0)}</b><br/>
      💳 Carte bancaire : <b>${formatXpf(rep?.modes?.carte || 0)}</b><br/>
      🏦 Virement : <b>${formatXpf(rep?.modes?.virement || 0)}</b><br/>
      📄 Chèque : <b>${formatXpf(rep?.modes?.cheque || 0)}</b><br/>
      📦 Autres : <b>${formatXpf(rep?.modes?.autres || 0)}</b></p>
      <p><b>⏱️ Distinction comptant / différé</b><br/>
      ✅ Comptant : <b>${formatXpf(rep?.settlement?.comptant || 0)}</b><br/>
      🕒 Différé : <b>${formatXpf(rep?.settlement?.differe || 0)}</b></p>
      <p><b>⚠️ Suivi de caisse</b><br/>
      Écart de caisse : <b>${String(rep.ecartCaisse || '—')}</b><br/>
      Remarques : ${String(rep.remarks || '—')}</p>
      <p style="margin-top:18px;padding-top:14px;border-top:1px solid #e2e8f0;">
      📖 <a href="${ENCAISSEMENT_REPORT_PAGE_URL}" style="color:#b9791f;font-weight:bold;">Voir le cahier du mois en direct →</a></p>
      <p>Cordialement,<br/><b>HOUSE</b></p>
    </div>
  `;
  return { subject, text, html };
};
const sanitizeEmailContentOverride = (raw = null) => {
  const src = raw && typeof raw === 'object' ? raw : {};
  const clean = (value = '', maxLen = 120_000) => String(value || '').trim().slice(0, maxLen);
  const subject = clean(src.subject, 400);
  const text = clean(src.text, 120_000);
  const html = clean(src.html, 200_000);
  return { subject, text, html };
};
const escapeHtml = (value = '') => String(value || '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');
const normalizeEmailContentForSend = (base = null, override = null) => {
  const fallback = base && typeof base === 'object' ? base : { subject: '', text: '', html: '' };
  const custom = sanitizeEmailContentOverride(override);
  const merged = {
    subject: custom.subject || String(fallback.subject || '').trim(),
    text: custom.text || String(fallback.text || '').trim(),
    html: custom.html || String(fallback.html || '').trim(),
  };
  if (!merged.text && merged.html) {
    merged.text = String(merged.html)
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
  if (!merged.html && merged.text) {
    merged.html = `<pre style="font-family:Arial,Helvetica,sans-serif;white-space:pre-wrap;line-height:1.45;margin:0;">${escapeHtml(merged.text)}</pre>`;
  }
  if (!merged.subject) merged.subject = 'Rapport encaissement';
  if (!merged.text) merged.text = 'Rapport encaissement';
  if (!merged.html) merged.html = `<p style="font-family:Arial,Helvetica,sans-serif;">Rapport encaissement</p>`;
  return merged;
};
const buildEmailTemplateVariables = (report = null) => {
  const rep = report && typeof report === 'object' ? report : {};
  const num = (v) => {
    const n = Number(v || 0);
    return Number.isFinite(n) ? n : 0;
  };
  return {
    daySql: String(rep?.daySql || ''),
    dateLabel: String(rep?.dateLabel || ''),
    totalAmountXpf: formatXpf(num(rep?.totalAmount)),
    totalRegs: String(Math.round(num(rep?.totalRegs))),
    panierMoyenXpf: formatXpf(num(rep?.panierMoyen)),
    modesEspecesXpf: formatXpf(num(rep?.modes?.especes)),
    modesCarteXpf: formatXpf(num(rep?.modes?.carte)),
    modesVirementXpf: formatXpf(num(rep?.modes?.virement)),
    modesChequeXpf: formatXpf(num(rep?.modes?.cheque)),
    modesAutresXpf: formatXpf(num(rep?.modes?.autres)),
    settlementComptantXpf: formatXpf(num(rep?.settlement?.comptant)),
    settlementDiffereXpf: formatXpf(num(rep?.settlement?.differe)),
    ecartCaisse: String(rep?.ecartCaisse || '—'),
    remarks: String(rep?.remarks || ''),
  };
};
const hasExplicitReportDate = (value = '') => {
  const s = String(value || '');
  if (!s) return false;
  if (/\b20\d{2}-\d{2}-\d{2}\b/.test(s)) return true;
  if (/\b\d{1,2}\s+(janvier|fevrier|février|mars|avril|mai|juin|juillet|aout|août|septembre|octobre|novembre|decembre|décembre)\s+20\d{2}\b/i.test(s)) return true;
  if (/\b(lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)\b/i.test(s) && /\b20\d{2}\b/.test(s)) return true;
  return false;
};
const hasEmailTemplateTokens = (value = '') => /\{\{\s*[a-zA-Z0-9_]+\s*\}\}/.test(String(value || ''));
const replaceReportDateLabelInBody = (value = '', dateLabel = '') => {
  let result = String(value || '');
  const original = result;

  // Replace the standard pattern
  result = result.replace(
    /(Rapport d['’]encaissement\s+du\s+)([^<\n\r]+)/gi,
    (_m, prefix) => `${prefix}${String(dateLabel || '').trim()}`
  );

  // Also replace any hardcoded French date patterns like "vendredi 24 mars 2026" or similar
  result = result.replace(
    /(lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)\s+\d{1,2}\s+(janvier|février|mars|avril|mai|juin|juillet|août|septembre|octobre|novembre|décembre)\s+\d{4}/gi,
    String(dateLabel || '').trim()
  );

  // Log if something was replaced
  if (result !== original) {
    console.log(`[EMAIL] Date replacement: "${original.match(/(Rapport d['’]encaissement\s+du\s+[^<\n\r]+|(?:lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)\s+\d{1,2}\s+(?:janvier|février|mars|avril|mai|juin|juillet|août|septembre|octobre|novembre|décembre)\s+\d{4})/)?.[0] || 'unknown'}" -> "${dateLabel}"`);
  }

  return result;
};
const enforceDynamicEncaissementContent = (content = null, report = null) => {
  const src = content && typeof content === 'object' ? content : {};
  const reportDaySql = parseIsoDayValue(report?.daySql || '') || getCurrentReportDaySql('');
  const reportDateLabel = String(report?.dateLabel || reportDaySql).trim();
  const defaults = buildEncaissementEmailContent(report);
  const rawSubject = String(src.subject || '').trim();
  const rawText = String(src.text || '');
  const rawHtml = String(src.html || '');
  let subject = rawSubject;
  if (/rapport d['’]encaissement/i.test(rawSubject)) {
    const dashIdx = rawSubject.indexOf(' - ');
    const suffix = dashIdx >= 0 ? rawSubject.slice(dashIdx) : '';
    if (hasExplicitReportDate(rawSubject) || /^rapport d['’]encaissement$/i.test(rawSubject)) {
      subject = `Rapport d'encaissement du ${reportDateLabel}${suffix}`;
    }
  }
  const frozenTextReport = /rapport d['’]encaissement/i.test(rawText) && !hasEmailTemplateTokens(rawText);
  const frozenHtmlReport = /rapport d['’]encaissement/i.test(rawHtml) && !hasEmailTemplateTokens(rawHtml);
  return {
    subject,
    text: frozenTextReport
      ? String(defaults.text || '')
      : replaceReportDateLabelInBody(rawText, reportDateLabel),
    html: frozenHtmlReport
      ? String(defaults.html || '')
      : replaceReportDateLabelInBody(rawHtml, reportDateLabel),
  };
};
const applyEmailTemplateVariables = (content = null, report = null) => {
  const src = content && typeof content === 'object' ? content : {};
  const vars = buildEmailTemplateVariables(report);
  const replaceTokens = (value = '') => String(value || '').replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, key) => {
    const k = String(key || '').trim();
    return Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k] ?? '') : '';
  });
  const tokenized = {
    subject: replaceTokens(src.subject || ''),
    text: replaceTokens(src.text || ''),
    html: replaceTokens(src.html || ''),
  };
  return enforceDynamicEncaissementContent(tokenized, report);
};
const awaitWithTimeout = async (promiseLike, timeoutMs = 30_000, timeoutMessage = 'Timeout') => {
  const ms = Math.max(1_000, Number(timeoutMs || 0));
  let timeoutId = null;
  try {
    return await Promise.race([
      Promise.resolve(promiseLike),
      new Promise((_, reject) => {
        timeoutId = setTimeout(() => {
          reject(new Error(String(timeoutMessage || `Timeout (${ms}ms)`)));
        }, ms);
      }),
    ]);
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
};
const createEmailTransporter = (cfg = emailReportConfigRuntime) => {
  const smtp = cfg?.smtp || {};
  if (!String(smtp.host || '').trim()) throw new Error('SMTP host manquant.');
  if (!Number(smtp.port || 0)) throw new Error('SMTP port manquant.');
  const timeoutMs = Math.max(10_000, Number(EMAIL_REPORT_SEND_TIMEOUT_MS || 120_000));
  return nodemailer.createTransport({
    host: String(smtp.host || '').trim(),
    port: Number(smtp.port || 587),
    secure: !!smtp.secure,
    auth: String(smtp.user || '').trim() ? {
      user: String(smtp.user || '').trim(),
      pass: String(smtp.pass || ''),
    } : undefined,
    tls: { rejectUnauthorized: !!smtp.rejectUnauthorized },
    connectionTimeout: timeoutMs,
    greetingTimeout: Math.max(5_000, Math.min(timeoutMs, 25_000)),
    socketTimeout: timeoutMs,
  });
};
const sendEncaissementReportEmail = async ({ daySql = '', isTest = false, force = false, contentOverride = null } = {}) => {
  const cfg = sanitizeEmailReportConfig(emailReportConfigRuntime);
  const recipients = parseRecipientsList(cfg.recipients);
  if (!force && !cfg.enabled) throw new Error('Module email désactivé.');
  if (!recipients.length) throw new Error('Aucun destinataire email configuré.');
  const reportDay = parseIsoDayValue(daySql) || getCurrentReportDaySql(cfg?.schedule?.timezone || '');
  const report = await buildEncaissementReportForDay({
    daySql: reportDay,
    remarks: cfg.remarks,
    ecartCaisse: cfg.ecartCaisse,
  });
  const defaultContent = buildEncaissementEmailContent(report);
  const templateContent = normalizeEmailContentForSend(defaultContent, cfg?.template || null);
  const content = applyEmailTemplateVariables(
    normalizeEmailContentForSend(templateContent, contentOverride),
    report
  );
  const transporter = createEmailTransporter(cfg);
  const fromAddress = String(cfg.from || cfg?.smtp?.user || '').trim();
  if (!fromAddress) throw new Error('Adresse expéditeur manquante (from).');
  const from = cfg.senderName
    ? `"${String(cfg.senderName).replace(/"/g, '\\"')}" <${fromAddress}>`
    : fromAddress;
  const subject = isTest ? `[TEST] ${content.subject}` : content.subject;
  let info = null;
  try {
    info = await awaitWithTimeout(
      transporter.sendMail({
        from,
        to: recipients.join(','),
        subject,
        text: content.text,
        html: content.html,
      }),
      EMAIL_REPORT_SEND_TIMEOUT_MS,
      `Timeout envoi email SMTP (${Math.round(EMAIL_REPORT_SEND_TIMEOUT_MS / 1000)}s)`
    );
  } finally {
    try { transporter.close(); } catch {}
  }
  return {
    ok: true,
    messageId: String(info?.messageId || ''),
    recipients,
    report,
    content,
    attachments: [],
  };
};
const stopEmailReportScheduler = () => {
  if (emailReportSchedulerTimer) {
    try { clearInterval(emailReportSchedulerTimer); } catch {}
    emailReportSchedulerTimer = null;
  }
};
const pruneEmailReportSentKeys = () => {
  const sent = emailReportStateRuntime?.sentKeys || {};
  const now = Date.now();
  const maxAgeMs = 20 * 24 * 60 * 60 * 1000;
  const next = {};
  Object.entries(sent).forEach(([key, at]) => {
    const ts = new Date(String(at || '')).getTime();
    if (Number.isFinite(ts) && (now - ts) <= maxAgeMs) next[key] = at;
  });
  emailReportStateRuntime.sentKeys = next;
};
const hhmmToMinutes = (value = '') => {
  const m = String(value || '').trim().match(/^(\d{2}):(\d{2})$/);
  if (!m) return Number.NaN;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (!Number.isFinite(hh) || !Number.isFinite(mm)) return Number.NaN;
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return Number.NaN;
  return (hh * 60) + mm;
};
const pickDueScheduleTime = ({ nowHhmm = '', daySql = '', scheduleTimes = [], sentKeys = {} } = {}) => {
  const nowMinutes = hhmmToMinutes(nowHhmm);
  if (!Number.isFinite(nowMinutes) || !String(daySql || '').trim()) return '';
  const times = parseScheduleTimesList(scheduleTimes).sort((a, b) => hhmmToMinutes(a) - hhmmToMinutes(b));
  for (const t of times) {
    const dueMinutes = hhmmToMinutes(t);
    if (!Number.isFinite(dueMinutes) || dueMinutes > nowMinutes) continue;
    const key = `${daySql}|${t}`;
    if (!sentKeys?.[key]) return t;
  }
  return '';
};
const startEmailReportScheduler = () => {
  stopEmailReportScheduler();
  const cfg = sanitizeEmailReportConfig(emailReportConfigRuntime);
  emailReportConfigRuntime = cfg;
  if (!(cfg.enabled && cfg?.schedule?.enabled && Array.isArray(cfg.schedule.times) && cfg.schedule.times.length)) return;
  let inFlight = false;
  const tick = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      const status = getCurrentReportTimeKey(cfg.schedule.timezone || '');
      const dueTime = pickDueScheduleTime({
        nowHhmm: status.hhmm,
        daySql: status.daySql,
        scheduleTimes: cfg.schedule.times || [],
        sentKeys: emailReportStateRuntime?.sentKeys || {},
      });
      if (!dueTime) return;
      const key = `${status.daySql}|${dueTime}`;
      if (emailReportStateRuntime?.sentKeys?.[key]) return;
      try {
        await sendEncaissementReportEmail({ daySql: status.daySql, force: true });
        emailReportStateRuntime.sentKeys = emailReportStateRuntime.sentKeys || {};
        emailReportStateRuntime.sentKeys[key] = new Date().toISOString();
        pruneEmailReportSentKeys();
        emailReportStateRuntime.lastSentAt = new Date().toISOString();
        emailReportStateRuntime.lastError = '';
        saveEmailReportState();
      } catch (error) {
        emailReportStateRuntime.lastError = String(error?.message || 'Envoi email planifié échoué.');
        saveEmailReportState();
      }
    } finally {
      inFlight = false;
    }
  };
  emailReportSchedulerTimer = setInterval(() => { tick().catch(() => {}); }, 30_000);
  setTimeout(() => { tick().catch(() => {}); }, 3_000);
};
const refreshEmailReportScheduler = () => {
  startEmailReportScheduler();
  startArtifactPushScheduler();
  return getEmailReportStatus();
};

// Alimente le Cahier d'encaissement natif de HubMarketing. Planning
// INDÉPENDANT de celui du rapport email (fichier séparé ARTIFACT_PUSH_CONFIG_PATH) : les deux ont
// partagé le même schedule.times un temps, mais l'email doit rester ~1x/jour alors que la page publique
// veut des pushs horaires pendant les heures d'ouverture — les conflater aurait fait partir 9 emails/jour
// dès que l'envoi email serait réactivé.
// Le stockage est un document JSON local avec deux collections logiques : reports/{daySql} et
// months/{monthId}. Le flux est entièrement déterministe et ne dépend d'aucun agent IA.
const ARTIFACT_PUSH_CONFIG_PATH = path.join(OFFLINE_CACHE_DIR, 'artifact-push-config.json');
const ARTIFACT_PUSH_STATE_PATH = path.join(OFFLINE_CACHE_DIR, 'artifact-push-state.json');
const ENCAISSEMENT_CAHIER_DB_PATH = path.join(OFFLINE_CACHE_DIR, 'encaissement-cahier.json');
function loadArtifactPushConfig() {
  const json = readJsonFileObjectSafe(ARTIFACT_PUSH_CONFIG_PATH) || {};
  const times = Array.isArray(json?.times) ? json.times.filter((t) => /^\d{2}:\d{2}$/.test(String(t || ''))) : [];
  return {
    times,
    timezone: String(json?.timezone || 'Pacific/Noumea'),
  };
}
let artifactPushStateRuntime = { sentKeys: {}, lastPushAt: '', lastError: '' };
let artifactPushSchedulerTimer = null;
let encaissementPushInProgress = null;
function loadArtifactPushState() {
  const json = readJsonFileObjectSafe(ARTIFACT_PUSH_STATE_PATH) || {};
  artifactPushStateRuntime = {
    sentKeys: json && typeof json.sentKeys === 'object' ? json.sentKeys : {},
    lastPushAt: String(json?.lastPushAt || ''),
    lastError: String(json?.lastError || ''),
  };
}
function saveArtifactPushState() {
  saveJsonFileSafe(ARTIFACT_PUSH_STATE_PATH, artifactPushStateRuntime);
}
function stopArtifactPushScheduler() {
  if (artifactPushSchedulerTimer) {
    try { clearInterval(artifactPushSchedulerTimer); } catch {}
    artifactPushSchedulerTimer = null;
  }
}
function writeEncaissementCahier({ day, monthId, monthLabel, monthDays = [] }) {
  const current = readJsonFileObjectSafe(ENCAISSEMENT_CAHIER_DB_PATH) || {};
  const next = {
    version: 1,
    updatedAt: new Date().toISOString(),
    reports: current?.reports && typeof current.reports === 'object' ? { ...current.reports } : {},
    months: current?.months && typeof current.months === 'object' ? { ...current.months } : {},
  };
  // Le cumul mensuel fournit aussi les jours précédents. On les conserve sans
  // remplacer un rapport détaillé déjà enregistré localement.
  for (const item of Array.isArray(monthDays) ? monthDays : []) {
    const daySql = String(item?.day || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(daySql)) continue;
    const existingModes = next.reports[daySql]?.modes;
    if (existingModes && Object.values(existingModes).some((value) => Number(value) !== 0)) continue;
    const amount = Number(item?.amount) || 0;
    const regs = Number(item?.regs) || 0;
    const dateLabel = new Intl.DateTimeFormat('fr-FR', {
      weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
    }).format(new Date(`${daySql}T12:00:00Z`));
    next.reports[daySql] = {
      daySql,
      dateLabel,
      totalAmount: amount,
      totalRegs: regs,
      panierMoyen: regs > 0 ? amount / regs : 0,
      modes: item?.modes && typeof item.modes === 'object' ? item.modes : {},
      settlement: item?.settlement && typeof item.settlement === 'object' ? item.settlement : {},
      rows: Array.isArray(item?.rows) ? item.rows : [],
    };
  }
  next.reports[day.daySql] = day;
  next.months[monthId] = { monthLabel };
  if (!saveJsonFileSafe(ENCAISSEMENT_CAHIER_DB_PATH, next)) {
    throw new Error('Impossible d\'enregistrer le Cahier d\'encaissement local.');
  }
  return next;
}
async function pushEncaissementReportToArtifact() {
  if (encaissementPushInProgress) return encaissementPushInProgress;
  encaissementPushInProgress = (async () => {
    const payload = await buildEncaissementReportWithMonth();
    const day = payload?.day;
    const daySql = String(day?.daySql || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(daySql)) {
      throw new Error('Rapport invalide: day.daySql absent ou incorrect.');
    }
    const monthId = daySql.slice(0, 7);
    const monthDate = new Date(`${monthId}-01T12:00:00Z`);
    const monthLabel = new Intl.DateTimeFormat('fr-FR', {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(monthDate);
    const monthDays = Array.isArray(payload?.month?.days) ? payload.month.days : [];
    const enrichedMonthDays = await Promise.all(monthDays.map(async (item) => {
      const historicalDay = String(item?.day || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(historicalDay) || historicalDay === daySql) return item;
      try {
        const detail = await buildEncaissementReportForDay({ daySql: historicalDay });
        return { ...item, ...detail };
      } catch {
        return item;
      }
    }));
    writeEncaissementCahier({ day, monthId, monthLabel, monthDays: enrichedMonthDays });
    return `Cahier mis à jour: reports/${daySql} et months/${monthId}.`;
  })();
  try {
    return await encaissementPushInProgress;
  } finally {
    encaissementPushInProgress = null;
  }
}
// Garde-fous du scheduler : pickDueScheduleTime() renvoie le premier créneau du jour non traité.
// - ARTIFACT_PUSH_STALE_MINUTES : un créneau dû depuis plus longtemps que ça est abandonné (marqué
//   comme géré sans tenter de push) plutôt que rattrapé indéfiniment — inutile d'envoyer un instantané
//   d'il y a 3h quand le créneau suivant arrive bientôt.
// - ARTIFACT_PUSH_RETRY_COOLDOWN_MS : après un échec réseau/API, on ne retente pas à chaque tick.
const ARTIFACT_PUSH_STALE_MINUTES = 20;
const ARTIFACT_PUSH_RETRY_COOLDOWN_MS = 5 * 60 * 1000;
const startArtifactPushScheduler = () => {
  stopArtifactPushScheduler();
  const cfg = loadArtifactPushConfig();
  if (!cfg.times.length) return;
  let inFlight = false;
  let lastAttemptAt = 0;
  const tick = async () => {
    if (inFlight) return;
    inFlight = true;
    let key = '';
    try {
      const status = getCurrentReportTimeKey(cfg.timezone || '');
      const nowMinutes = hhmmToMinutes(status.hhmm);
      const dueTime = pickDueScheduleTime({
        nowHhmm: status.hhmm,
        daySql: status.daySql,
        scheduleTimes: cfg.times,
        sentKeys: artifactPushStateRuntime?.sentKeys || {},
      });
      if (!dueTime) return;
      key = `${status.daySql}|${dueTime}`;
      if (artifactPushStateRuntime?.sentKeys?.[key]) return;
      if (Number.isFinite(nowMinutes) && nowMinutes - hhmmToMinutes(dueTime) > ARTIFACT_PUSH_STALE_MINUTES) {
        artifactPushStateRuntime.sentKeys = artifactPushStateRuntime.sentKeys || {};
        artifactPushStateRuntime.sentKeys[key] = 'skipped-stale';
        saveArtifactPushState();
        console.warn(`[artifact-push] ${key}: créneau périmé (>${ARTIFACT_PUSH_STALE_MINUTES}min), ignoré.`);
        return;
      }
      if (Date.now() - lastAttemptAt < ARTIFACT_PUSH_RETRY_COOLDOWN_MS) return;
      lastAttemptAt = Date.now();
      try {
        const resultText = await pushEncaissementReportToArtifact();
        artifactPushStateRuntime.sentKeys = artifactPushStateRuntime.sentKeys || {};
        artifactPushStateRuntime.sentKeys[key] = new Date().toISOString();
        artifactPushStateRuntime.lastPushAt = new Date().toISOString();
        artifactPushStateRuntime.lastError = '';
        saveArtifactPushState();
        console.log(`[artifact-push] ${key}: ${resultText.slice(0, 300)}`);
      } catch (error) {
        artifactPushStateRuntime.lastError = String(error?.message || 'Push artifact échoué.');
        saveArtifactPushState();
        console.error(`[artifact-push] ${key} échoué:`, artifactPushStateRuntime.lastError);
      }
    } finally {
      inFlight = false;
    }
  };
  artifactPushSchedulerTimer = setInterval(() => { tick().catch(() => {}); }, 30_000);
};

loadEmailReportConfig();
loadEmailReportState();
loadArtifactPushState();
refreshEmailReportScheduler();

function resolveWritableUpdateDir() {
  const unique = resolveUpdateDirCandidates();
  for (const dirPath of unique) {
    try {
      ensureDir(dirPath);
      updateDirRuntime = dirPath;
      saveUpdateRuntimeConfig();
      return dirPath;
    } catch {}
  }
  return '';
}

function prepareUpdateSetupAndManifest() {
  const writableUpdateDir = resolveWritableUpdateDir();
  if (!writableUpdateDir) {
    throw new Error(`Dossier updates inaccessible: ${getUpdateDirRuntime()}`);
  }
  const candidates = [
    writableUpdateDir,
    getUpdateDirRuntime(),
    path.resolve(__dirname, '..', '..', 'releases'),
    path.resolve(__dirname, '..', 'desktop-dist'),
  ];
  const latest = findLatestSetup(candidates);
  if (!latest?.path) return null;

  const targetPath = path.join(writableUpdateDir, latest.name);
  if (!fs.existsSync(targetPath) || fs.statSync(targetPath).mtimeMs < latest.mtime) {
    fs.copyFileSync(latest.path, targetPath);
  }

  const version = extractVersionFromSetupName(latest.name) || '1.0.0';
  const manifest = {
    product: 'House Insight',
    version,
    setup_url: path.basename(targetPath),
    sha256: sha256File(targetPath),
    published_at: new Date().toISOString(),
  };
  const manifestPath = path.join(writableUpdateDir, 'update-manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

  return {
    updatesDir: writableUpdateDir,
    manifestPath: resolveExistingManifestPath(manifestPath) || manifestPath,
    setupPath: targetPath,
    version,
    manifest,
  };
}

function sanitizePrestaProductForUpdate(prod) {
  if (!prod || typeof prod !== 'object') return;
  delete prod.position;
  delete prod.position_in_category;
  delete prod.position_in_category_default;
  delete prod.manufacturer_name;
  delete prod.quantity;
  delete prod.new;
  delete prod.indexed;
  delete prod.cache_default_attribute;
  delete prod.id_default_combination;
  delete prod.id_default_attribute;
  delete prod.date_add;
  delete prod.date_upd;
  delete prod.position_in_category;
  delete prod.position_in_category_default;
  delete prod.position;
  if (prod.associations?.categories?.category) {
    const catsRaw = prod.associations.categories.category;
    const cats = toArray(catsRaw).map((c) => {
      if (c && typeof c === 'object') {
        return { id: xmlText(String(c['@_id'] || c.id || c.ID || c.Id || '')) };
      }
      return { id: xmlText(String(c || '')) };
    }).filter(c => String(c.id?.['#text'] || '').trim());
    prod.associations.categories.category = cats;
  }
}

async function psRequest(path, { method = 'GET', query = {}, body = null, headers = {} } = {}) {
  if (!PS_API_KEY) {
    throw new Error('PS_API_KEY is missing. Add it in server/.env');
  }
  const makeUrl = (extraQuery = {}) => {
    const url = new URL(`${PS_BASE_URL}/${path.replace(/^\/+/, '')}`);
    Object.entries({ ...query, ...extraQuery }).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    });
    return url;
  };

  const doFetch = async (url, fetchMethod) => {
    const response = await fetchPrestaWithFallback(url, {
      method: fetchMethod,
      headers: {
        ...psHeaders(),
        ...headers,
      },
      body,
    });
    const raw = await response.text();
    return { response, raw, url: String(url || '') };
  };

  const firstUrl = makeUrl();
  const first = await doFetch(firstUrl, method);
  if (first.response.ok) return first.raw;

  // Some Apache/hosting setups block real PUT/DELETE on /api.
  // Retry with POST + ps_method=PUT|DELETE (PrestaShop-compatible override).
  const upperMethod = String(method || '').toUpperCase();
  if (['PUT', 'DELETE'].includes(upperMethod) && [403, 405, 501].includes(Number(first.response.status || 0))) {
    const fallbackUrl = makeUrl({ ps_method: upperMethod });
    const fallback = await doFetch(fallbackUrl, 'POST');
    if (fallback.response.ok) return fallback.raw;
    throw buildPrestaHttpError({
      status: fallback.response.status,
      raw: fallback.raw,
      method: upperMethod,
      path,
      url: fallback.url,
      query: { ...query, ps_method: upperMethod },
    });
  }

  throw buildPrestaHttpError({
    status: first.response.status,
    raw: first.raw,
    method: upperMethod || method,
    path,
    url: first.url,
    query,
  });
}

async function psGet(path, query = {}) {
  if (!PS_API_KEY) {
    throw new Error('PS_API_KEY is missing. Add it in server/.env');
  }

  const url = new URL(`${PS_BASE_URL}/${path.replace(/^\/+/, '')}`);
  Object.entries(query).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  });

  const response = await fetchPrestaWithFallback(url, { headers: psHeaders() });
  const raw = await response.text();

  if (!response.ok) {
    throw new Error(`PrestaShop ${response.status}: ${raw.slice(0, 300)}`);
  }

  const trimmed = raw.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return JSON.parse(trimmed);
  }
  return parser.parse(raw);
}

function toArray(value) {
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

function readLocalizedValue(value) {
  if (!value) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    const first = value.find(v => typeof v === 'string') || value.find(v => v?.value) || value[0];
    if (typeof first === 'string') return first;
    if (first?.value) return String(first.value);
    if (first?.['#text']) return String(first['#text']);
    if (first?.['#cdata']) return String(first['#cdata']);
  }
  if (typeof value === 'object') {
    if (value.value) return String(value.value);
    if (value['#text']) return String(value['#text']);
    if (value['#cdata']) return String(value['#cdata']);
    const vals = Object.values(value);
    const first = vals.find(v => typeof v === 'string' && String(v).trim()) || vals.find(v => v?.value || v?.['#text'] || v?.['#cdata']);
    if (typeof first === 'string') return first;
    if (first?.value) return String(first.value);
    if (first?.['#text']) return String(first['#text']);
    if (first?.['#cdata']) return String(first['#cdata']);
  }
  return String(value || '');
}

function normalizeText(value = '') {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function slugify(value = '') {
  const base = normalizeText(value).replace(/\s+/g, '-');
  return base || 'produit';
}

function sanitizeXmlString(value) {
  return String(value ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u0084\u0086-\u009F]/g, '');
}

function localizedField(value, langId) {
  return {
    language: [
      {
        '@_id': Number(langId || 1),
        '#text': sanitizeXmlString(value),
      },
    ],
  };
}

function localizedFieldAll(value, langIds = []) {
  const ids = (Array.isArray(langIds) ? langIds : [])
    .map(v => Number(v))
    .filter(v => Number.isFinite(v) && v > 0);
  const unique = [...new Set(ids)];
  if (!unique.length) return localizedField(value, 1);
  return {
    language: unique.map(id => ({
      '@_id': id,
      '#text': sanitizeXmlString(value),
    })),
  };
}
function localizedFieldAllHtml(value, langIds = []) {
  const ids = (Array.isArray(langIds) ? langIds : [])
    .map(v => Number(v))
    .filter(v => Number.isFinite(v) && v > 0);
  const unique = [...new Set(ids)];
  const text = sanitizeXmlString(value).replaceAll(']]>', ']]]]><![CDATA[>');
  if (!unique.length) {
    return { language: [{ '@_id': 1, '#cdata': text }] };
  }
  return {
    language: unique.map(id => ({
      '@_id': id,
      '#cdata': text,
    })),
  };
}

function xmlText(value) {
  return { '#text': sanitizeXmlString(value) };
}

function parseNumber(value) {
  if (value === null || value === undefined) return 0;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  const match = String(value).replace(',', '.').match(/-?\d+(?:\.\d+)?/);
  if (!match) return 0;
  const n = Number(match[0]);
  return Number.isFinite(n) ? n : 0;
}

function readSageRefForAssistantCmup(row = {}) {
  return normalizeLabelRef(
    readLabelField(row, ['AR_Ref', 'AR_Reference', 'Reference', 'Ref', 'ref'])
      || readLabelFieldByToken(row, 'ref')
  );
}

function readAssistantCmupValueFromRow(row = {}) {
  const priorityKeys = ['CMUP', 'cmup', 'PMP', 'pmp', 'AR_PrixAch', 'AR_PrixAchat', 'PrixAchat', 'PA', 'STK_CMP', 'PRMP'];
  for (const key of priorityKeys) {
    if (!Object.prototype.hasOwnProperty.call(row || {}, key)) continue;
    const value = parseNumber(row?.[key]);
    if (Number.isFinite(value) && value > 0) return value;
  }
  const tokenKeys = ['cmup', 'pmp', 'prix ach', 'prix achat', 'cout moyen', 'cout', 'prmp', 'stk cmp', 'cmp'];
  for (const [rawKey, rawValue] of Object.entries(row || {})) {
    const keyNorm = normalizeText(rawKey).replace(/\s+/g, ' ').trim();
    if (!keyNorm) continue;
    if (!tokenKeys.some((token) => keyNorm.includes(token))) continue;
    const value = parseNumber(rawValue);
    if (Number.isFinite(value) && value > 0) return value;
  }
  return 0;
}

function normalizeLabelRef(value = '') {
  return String(value || '').trim().toUpperCase();
}

function readLabelField(row = {}, keys = []) {
  if (!row || typeof row !== 'object') return '';
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(row, key)) continue;
    const raw = row?.[key];
    if (raw === null || raw === undefined) continue;
    const value = String(raw).trim();
    if (value) return value;
  }
  return '';
}

function readLabelFieldByToken(row = {}, token = '') {
  const tokenLower = String(token || '').trim().toLowerCase();
  if (!tokenLower || !row || typeof row !== 'object') return '';
  for (const [rawKey, rawValue] of Object.entries(row)) {
    if (!String(rawKey || '').toLowerCase().includes(tokenLower)) continue;
    const value = String(rawValue ?? '').trim();
    if (value) return value;
  }
  return '';
}

function readLabelNumberField(row = {}, keys = [], token = '') {
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(row || {}, key)) continue;
    const value = parseNumber(row?.[key]);
    if (Number.isFinite(value) && value > 0) return value;
  }
  if (token) {
    for (const [rawKey, rawValue] of Object.entries(row || {})) {
      if (!String(rawKey || '').toLowerCase().includes(String(token).toLowerCase())) continue;
      const value = parseNumber(rawValue);
      if (Number.isFinite(value) && value > 0) return value;
    }
  }
  return 0;
}

function buildLabelUrl(ref = '', row = {}) {
  const fromRow = readLabelField(row, [
    'URL_FICHE_PRODUIT',
    'URL_Fiche_Produit',
    'urlFicheProduit',
    'productUrl',
    'ProductUrl',
    'urlProduit',
    'URL_Produit',
    'siteUrl',
    'webUrl',
  ]) || readLabelFieldByToken(row, 'url');
  if (fromRow) return fromRow;
  const base = String(LABEL_PRODUCT_URL_BASE || '').trim();
  if (!base) return '';
  const cleanBase = base.endsWith('/') ? base : `${base}/`;
  return `${cleanBase}${encodeURIComponent(String(ref || '').trim())}`;
}

function normalizeLabelProductPayload(row = {}, refFallback = '') {
  const ref = normalizeLabelRef(
    readLabelField(row, ['AR_Ref', 'AR_Reference', 'Reference', 'Ref', 'ref']) || refFallback
  );
  const designation = readLabelField(row, ['AR_Design', 'Designation', 'design', 'name']) || 'Article';
  const family = readLabelField(row, ['sageFamilyLabel', 'FA_Intitule', 'FA_Intitulé', 'Famille', 'collection']) || '';
  const material = readLabelField(row, ['Matiere', 'Matière', 'Revetement', 'Revêtement', 'AR_Compl']) || '';
  const price = readLabelNumberField(row, ['AR_PrixVen', 'AR_PrixVente', 'Prix', 'Price'], 'prix');
  const lengthCm = readLabelNumberField(row, ['Longueur', 'AR_Longueur'], 'longueur');
  const depthCm = readLabelNumberField(row, ['Profondeur', 'AR_Profondeur'], 'profondeur');
  const heightCm = readLabelNumberField(row, ['Hauteur', 'AR_Hauteur'], 'hauteur');
  const widthCm = readLabelNumberField(row, ['Largeur', 'AR_Largeur'], 'largeur');
  const color = readLabelField(row, ['Coloris', 'Couleur', 'AR_Coloris']) || '';
  const url = buildLabelUrl(ref, row);

  return {
    ref,
    designation,
    collection: family || 'Collection House',
    material,
    color,
    price: Number.isFinite(price) ? price : 0,
    lengthCm: Number.isFinite(lengthCm) ? lengthCm : 0,
    depthCm: Number.isFinite(depthCm) ? depthCm : 0,
    heightCm: Number.isFinite(heightCm) ? heightCm : 0,
    widthCm: Number.isFinite(widthCm) ? widthCm : 0,
    url,
  };
}

async function enrichLabelProductWithPrestaUrl(product = null) {
  if (!product || typeof product !== 'object') return product;
  const ref = normalizeLabelRef(product?.ref || '');
  if (!ref) return product;
  const currentUrl = String(product?.url || '').trim();
  const hasCustomUrl = !!currentUrl && !/\/p\/[^/]+\/?$/i.test(currentUrl);
  if (hasCustomUrl) return product;
  try {
    const resolved = await resolvePrestaUrlByReference(ref);
    const nextUrl = String(resolved?.url || '').trim();
    if (!nextUrl) return product;
    return { ...product, url: nextUrl };
  } catch {
    return product;
  }
}

function buildLabelSearchPreviewRows(rows = [], limit = 12) {
  return (Array.isArray(rows) ? rows : [])
    .slice(0, Math.max(1, Math.min(100, Number(limit) || 12)))
    .map((row) => ({
      ref: normalizeLabelRef(readLabelField(row, ['AR_Ref', 'AR_Reference', 'Reference', 'Ref', 'ref'])),
      designation: readLabelField(row, ['AR_Design', 'Designation', 'design', 'name']) || '',
      price: readLabelNumberField(row, ['AR_PrixVen', 'AR_PrixVente', 'Prix', 'Price'], 'prix'),
      collection: readLabelField(row, ['sageFamilyLabel', 'FA_Intitule', 'FA_Intitulé', 'Famille']) || '',
    }))
    .filter((row) => !!row.ref);
}

function sumLabelStockQty(rows = []) {
  return (Array.isArray(rows) ? rows : []).reduce((sum, row) => {
    const qty = readLabelNumberField(
      row,
      ['AS_QteSto', 'QteStock', 'STK_Real', 'STK_Reel', 'Quantity', 'quantity', 'Stock', 'Qte'],
      'stock'
    );
    return sum + (Number.isFinite(qty) ? qty : 0);
  }, 0);
}

function resolvePrestaStoreOrigin() {
  const explicit = String(PRESTASHOP_STORE_BASE_URL || '').trim();
  if (explicit) return explicit.replace(/\/+$/, '');
  const base = String(PS_BASE_URL || '').trim();
  if (!base) return '';
  try {
    const parsed = new URL(base);
    const origin = `${parsed.protocol}//${parsed.host}`;
    return origin.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function sanitizePrestaFriendlyPart(value = '') {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/^\/+|\/+$/g, '')
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9\-_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function buildPrestaFriendlyProductUrl({
  productId = 0,
  combinationId = 0,
  categorySlug = '',
  productSlug = '',
} = {}) {
  const origin = resolvePrestaStoreOrigin();
  const pid = Math.max(0, Number(productId || 0));
  const aid = Math.max(0, Number(combinationId || 0));
  const cat = sanitizePrestaFriendlyPart(categorySlug);
  const slug = sanitizePrestaFriendlyPart(productSlug);
  if (!origin || !pid || !cat || !slug) return '';
  const idPart = aid > 0 ? `${pid}-${aid}` : `${pid}`;
  try {
    const url = new URL(`${cat}/${idPart}-${slug}.html`, `${origin.replace(/\/+$/, '')}/`);
    return url.toString();
  } catch {
    return '';
  }
}

function readLocalizedPrestaText(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string' || typeof value === 'number') return String(value).trim();
  if (Array.isArray(value)) {
    for (const item of value) {
      const nested = readLocalizedPrestaText(item);
      if (nested) return nested;
    }
    return '';
  }
  if (typeof value === 'object') {
    if (Object.prototype.hasOwnProperty.call(value, '#text')) {
      const txt = String(value['#text'] || '').trim();
      if (txt) return txt;
    }
    if (Object.prototype.hasOwnProperty.call(value, 'language')) {
      return readLocalizedPrestaText(value.language);
    }
    const entries = Object.values(value);
    for (const entry of entries) {
      const nested = readLocalizedPrestaText(entry);
      if (nested) return nested;
    }
  }
  return '';
}

function buildPrestaProductUrl({ productId = 0, combinationId = 0, slug = '' } = {}) {
  const origin = resolvePrestaStoreOrigin();
  const pid = Math.max(0, Number(productId || 0));
  const aid = Math.max(0, Number(combinationId || 0));
  if (!origin || !pid) return '';
  try {
    const url = new URL('/index.php', origin);
    url.searchParams.set('controller', 'product');
    url.searchParams.set('id_product', String(pid));
    if (aid > 0) url.searchParams.set('id_product_attribute', String(aid));
    return url.toString();
  } catch {
    return '';
  }
}

async function resolvePrestaUrlByReference(refValue = '') {
  const ref = normalizeLabelRef(refValue);
  if (!ref) return null;

  const productRes = await psGet('products', {
    output_format: 'JSON',
    display: '[id,id_category_default,reference,link_rewrite]',
    'filter[reference]': `[${ref}]`,
    limit: '0,5',
  });
  const productRows = toArray(productRes?.prestashop?.products?.product || productRes?.products || []);
  const exactProduct = productRows.find((row) => normalizeLabelRef(row?.reference || '') === ref)
    || productRows[0]
    || null;
  if (exactProduct?.id) {
    const productId = Number(exactProduct.id || 0);
    const categoryId = Number(exactProduct?.id_category_default || 0);
    const slug = readLocalizedPrestaText(exactProduct?.link_rewrite || '');
    let categorySlug = '';
    if (categoryId > 0) {
      try {
        const categoryRaw = await psGet(`categories/${categoryId}`, {
          output_format: 'JSON',
          display: '[id,link_rewrite]',
        });
        const categoryNode = categoryRaw?.prestashop?.category || categoryRaw?.category || {};
        categorySlug = readLocalizedPrestaText(categoryNode?.link_rewrite || '');
      } catch {
        categorySlug = '';
      }
    }
    const friendlyUrl = buildPrestaFriendlyProductUrl({
      productId,
      combinationId: 0,
      categorySlug,
      productSlug: slug,
    });
    const canonicalUrl = buildPrestaProductUrl({ productId, slug });
    const url = friendlyUrl || canonicalUrl;
    if (url) {
      return {
        found: true,
        matchType: 'product',
        productId,
        combinationId: 0,
        categoryId,
        categorySlug,
        slug,
        friendlyUrl,
        canonicalUrl,
        url,
      };
    }
  }

  const combinationRes = await psGet('combinations', {
    output_format: 'JSON',
    display: '[id,id_product,reference]',
    'filter[reference]': `[${ref}]`,
    limit: '0,5',
  });
  const combinationRows = toArray(
    combinationRes?.prestashop?.combinations?.combination
    || combinationRes?.combinations
    || []
  );
  const exactCombination = combinationRows.find((row) => normalizeLabelRef(row?.reference || '') === ref)
    || combinationRows[0]
    || null;
  if (!exactCombination?.id || !exactCombination?.id_product) return null;

  const combinationId = Number(exactCombination.id || 0);
  const productId = Number(exactCombination.id_product || 0);
  let slug = '';
  let categoryId = 0;
  let categorySlug = '';
  try {
    const productRaw = await psGet(`products/${productId}`, {
      output_format: 'JSON',
      display: '[id,id_category_default,link_rewrite]',
    });
    const productNode = productRaw?.prestashop?.product || productRaw?.product || {};
    slug = readLocalizedPrestaText(productNode?.link_rewrite || '');
    categoryId = Number(productNode?.id_category_default || 0);
    if (categoryId > 0) {
      const categoryRaw = await psGet(`categories/${categoryId}`, {
        output_format: 'JSON',
        display: '[id,link_rewrite]',
      });
      const categoryNode = categoryRaw?.prestashop?.category || categoryRaw?.category || {};
      categorySlug = readLocalizedPrestaText(categoryNode?.link_rewrite || '');
    }
  } catch {
    slug = '';
    categoryId = 0;
    categorySlug = '';
  }
  const friendlyUrl = buildPrestaFriendlyProductUrl({
    productId,
    combinationId,
    categorySlug,
    productSlug: slug,
  });
  const canonicalUrl = buildPrestaProductUrl({ productId, combinationId, slug });
  const url = friendlyUrl || canonicalUrl;
  if (!url) return null;
  return {
    found: true,
    matchType: 'combination',
    productId,
    combinationId,
    categoryId,
    categorySlug,
    slug,
    friendlyUrl,
    canonicalUrl,
    url,
  };
}

async function resolvePrestaLanguageIds() {
  try {
    const data = await psGet('languages', {
      output_format: 'JSON',
      display: '[id,active]',
      limit: '0,50',
    });
    const rows = toArray(data?.prestashop?.languages?.language || data?.languages || []);
    const activeIds = rows
      .filter(r => String(r?.active || '1') === '1')
      .map(r => Number(r?.id || 0))
      .filter(v => Number.isFinite(v) && v > 0);
    const allIds = rows
      .map(r => Number(r?.id || 0))
      .filter(v => Number.isFinite(v) && v > 0);
    const ordered = [...activeIds, ...allIds.filter(id => !activeIds.includes(id))];
    if (ordered.length) return ordered;
    return [1];
  } catch {
    return [1];
  }
}

async function resolvePrestaLanguageId() {
  const ids = await resolvePrestaLanguageIds();
  return ids[0] || 1;
}

async function resolvePrestaCategoryId(categoryName = '') {
  const fallback = PS_DEFAULT_CATEGORY_ID || 2;
  const target = normalizeText(categoryName);
  if (!target) return fallback;
  try {
    const data = await psGet('categories', {
      output_format: 'JSON',
      display: '[id,id_parent,name]',
      limit: '0,5000',
    });
    const rows = toArray(data?.prestashop?.categories?.category || data?.categories || []);
    const byId = new Map();
    const list = rows.map(r => {
      const row = {
        id: Number(r?.id || 0),
        parentId: Number(r?.id_parent || 0),
        name: normalizeText(readLocalizedValue(r?.name)),
      };
      if (row.id > 0) byId.set(row.id, row);
      return row;
    }).filter(r => r.id > 0 && r.name);

    // Prefer a category nested under an existing parent whose "parent + name" matches the
    // target exactly (e.g. Sage family "MEUBLE RANGEMENT" -> category "RANGEMENT" under "MEUBLE").
    // This must run before the flat exact match below, otherwise a legacy flat category literally
    // named "MEUBLE RANGEMENT" would win over the correctly nested one.
    const nested = list.find(r => {
      const parent = byId.get(r.parentId);
      if (!parent?.name) return false;
      return `${parent.name} ${r.name}`.trim() === target;
    });
    if (nested) return nested.id;

    const exact = list.find(r => r.name === target);
    if (exact) return exact.id;
    const partial = list.find(r => r.name.includes(target) || target.includes(r.name));
    return partial?.id || fallback;
  } catch {
    return fallback;
  }
}

async function resolvePrestaSupplierId(supplierName = '') {
  const target = normalizeText(supplierName);
  if (!target) return 0;
  try {
    const data = await psGet('suppliers', {
      output_format: 'JSON',
      display: '[id,name]',
      limit: '0,2000',
    });
    const rows = toArray(data?.prestashop?.suppliers?.supplier || data?.suppliers || []);
    const byName = rows.map(r => ({
      id: Number(r?.id || 0),
      name: normalizeText(readLocalizedValue(r?.name)),
    })).filter(r => r.id > 0 && r.name);
    const exact = byName.find(r => r.name === target);
    if (exact) return exact.id;
    const partial = byName.find(r => r.name.includes(target) || target.includes(r.name));
    return partial?.id || 0;
  } catch {
    return 0;
  }
}

const VARIANT_COLOR_WORDS = new Set([
  'noir', 'noire', 'taupe', 'verte', 'vert', 'blanc', 'blanche', 'beige', 'gris', 'grise',
  'bleu', 'bleue', 'rouge', 'jaune', 'rose', 'violet', 'violette', 'marron', 'orange',
  'anthracite', 'chocolat', 'camel', 'kaki', 'bordeaux', 'bordeau',
]);
const isColorLabel = (label = '') => {
  const norm = normalizeText(label);
  if (!norm) return false;
  if (VARIANT_COLOR_WORDS.has(norm)) return true;
  for (const w of VARIANT_COLOR_WORDS) {
    if (norm.includes(w)) return true;
  }
  return false;
};

const ATTRIBUTE_GROUP_SYNONYMS = [
  ['coloris', 'couleur', 'couleurs', 'color', 'colour', 'colors', 'teinte', 'teintes'],
  ['dimension', 'dimensions', 'taille', 'tailles', 'size', 'format', 'formats'],
  ['declinaison', 'declinaisons', 'modele', 'modeles', 'variante', 'variantes'],
];

async function resolvePrestaAttributeGroupId(groupName, langIds = [], options = {}) {
  const { createIfMissing = true } = options || {};
  const target = normalizeText(groupName);
  if (!target) return 0;
  const data = await psGet('product_options', {
    output_format: 'JSON',
    display: '[id,name,public_name]',
    limit: '0,2000',
  });
  const rows = toArray(data?.prestashop?.product_options?.product_option || data?.product_options || []);
  const exact = rows.find(r => normalizeText(readLocalizedValue(r?.name)) === target
    || normalizeText(readLocalizedValue(r?.public_name)) === target);
  if (exact?.id) return Number(exact.id);
  // Réutilise un attribut équivalent déjà présent (Coloris ↔ Couleur…) avant d'en créer un nouveau.
  const family = ATTRIBUTE_GROUP_SYNONYMS.find(words => words.includes(target));
  if (family) {
    const synonym = rows.find(r => family.includes(normalizeText(readLocalizedValue(r?.name)))
      || family.includes(normalizeText(readLocalizedValue(r?.public_name))));
    if (synonym?.id) return Number(synonym.id);
  }
  if (!createIfMissing) return 0;

  const payload = {
    name: localizedFieldAll(groupName, langIds),
    public_name: localizedFieldAll(groupName, langIds),
    group_type: xmlText('select'),
    is_color_group: xmlText(isColorLabel(groupName) ? '1' : '0'),
  };
  const xml = buildPrestaXml({ prestashop: { product_option: payload } });
  const raw = await psRequest('product_options', {
    method: 'POST',
    body: xml,
    headers: { 'Content-Type': 'application/xml', Accept: 'application/xml' },
  });
  try {
    const parsed = parser.parse(raw || '');
    const id = Number(parsed?.prestashop?.product_option?.id || parsed?.product_option?.id || 0);
    return Number.isFinite(id) ? id : 0;
  } catch {
    return 0;
  }
}

// Retrouve le groupe d'attributs PrestaShop qui contient déjà toutes les valeurs données
// (ex. BEIGE, NOIR dans « Coloris ») quand le groupe demandé ne les a pas. 0 si aucun.
async function findPrestaAttributeGroupHoldingValues(valueLabels = [], preferredGroupId = 0) {
  const targets = [...new Set(valueLabels.map(v => normalizeText(v)).filter(Boolean))];
  if (!targets.length) return 0;
  const data = await psGet('product_option_values', {
    output_format: 'JSON',
    display: '[id,id_attribute_group,name]',
    limit: '0,10000',
  });
  const rows = toArray(data?.prestashop?.product_option_values?.product_option_value || data?.product_option_values || []);
  const valuesByGroup = new Map();
  rows.forEach(r => {
    const gid = Number(r?.id_attribute_group || 0);
    if (!gid) return;
    if (!valuesByGroup.has(gid)) valuesByGroup.set(gid, new Set());
    valuesByGroup.get(gid).add(normalizeText(readLocalizedValue(r?.name)));
  });
  const holdsAll = (gid) => targets.every(t => valuesByGroup.get(gid)?.has(t));
  if (preferredGroupId && holdsAll(Number(preferredGroupId))) return Number(preferredGroupId);
  for (const gid of valuesByGroup.keys()) {
    if (holdsAll(gid)) return gid;
  }
  return 0;
}

async function resolvePrestaAttributeValueId(groupId, valueLabel, langIds = [], options = {}) {
  const { createIfMissing = true } = options || {};
  const gid = Number(groupId || 0);
  const target = normalizeText(valueLabel);
  if (!gid || !target) return 0;
  const data = await psGet('product_option_values', {
    output_format: 'JSON',
    display: '[id,id_attribute_group,name]',
    'filter[id_attribute_group]': `[${gid}]`,
    limit: '0,5000',
  });
  const rows = toArray(data?.prestashop?.product_option_values?.product_option_value || data?.product_option_values || []);
  const exact = rows.find(r => normalizeText(readLocalizedValue(r?.name)) === target);
  if (exact?.id) return Number(exact.id);
  if (!createIfMissing) return 0;

  const payload = {
    id_attribute_group: xmlText(String(gid)),
    name: localizedFieldAll(valueLabel, langIds),
  };
  const xml = buildPrestaXml({ prestashop: { product_option_value: payload } });
  const raw = await psRequest('product_option_values', {
    method: 'POST',
    body: xml,
    headers: { 'Content-Type': 'application/xml', Accept: 'application/xml' },
  });
  try {
    const parsed = parser.parse(raw || '');
    const id = Number(parsed?.prestashop?.product_option_value?.id || parsed?.product_option_value?.id || 0);
    return Number.isFinite(id) ? id : 0;
  } catch {
    return 0;
  }
}

async function resolvePrestaFeatureId(featureName, langIds = [], options = {}) {
  const { createIfMissing = true } = options || {};
  const target = normalizeText(featureName);
  if (!target) return 0;
  const data = await psGet('product_features', {
    output_format: 'JSON',
    display: '[id,name]',
    limit: '0,2000',
  });
  const rows = toArray(data?.prestashop?.product_features?.product_feature || data?.product_features || []);
  const exact = rows.find(r => normalizeText(readLocalizedValue(r?.name)) === target);
  if (exact?.id) return Number(exact.id);
  if (!createIfMissing) return 0;

  const payload = {
    name: localizedFieldAll(featureName, langIds),
  };
  const xml = buildPrestaXml({ prestashop: { product_feature: payload } });
  const raw = await psRequest('product_features', {
    method: 'POST',
    body: xml,
    headers: { 'Content-Type': 'application/xml', Accept: 'application/xml' },
  });
  try {
    const parsed = parser.parse(raw || '');
    const id = Number(parsed?.prestashop?.product_feature?.id || parsed?.product_feature?.id || 0);
    return Number.isFinite(id) ? id : 0;
  } catch {
    return 0;
  }
}

async function resolvePrestaFeatureValueId(featureId, valueLabel, langIds = [], options = {}) {
  const { createIfMissing = true } = options || {};
  const fid = Number(featureId || 0);
  const target = normalizeText(valueLabel);
  if (!fid || !target) return 0;
  const data = await psGet('product_feature_values', {
    output_format: 'JSON',
    display: '[id,id_feature,value]',
    'filter[id_feature]': `[${fid}]`,
    limit: '0,5000',
  });
  const rows = toArray(data?.prestashop?.product_feature_values?.product_feature_value || data?.product_feature_values || []);
  const exact = rows.find(r => normalizeText(readLocalizedValue(r?.value)) === target);
  if (exact?.id) return Number(exact.id);
  if (!createIfMissing) return 0;

  const payload = {
    id_feature: xmlText(String(fid)),
    custom: xmlText('0'),
    value: localizedFieldAll(valueLabel, langIds),
  };
  const xml = buildPrestaXml({ prestashop: { product_feature_value: payload } });
  const raw = await psRequest('product_feature_values', {
    method: 'POST',
    body: xml,
    headers: { 'Content-Type': 'application/xml', Accept: 'application/xml' },
  });
  try {
    const parsed = parser.parse(raw || '');
    const id = Number(parsed?.prestashop?.product_feature_value?.id || parsed?.product_feature_value?.id || 0);
    return Number.isFinite(id) ? id : 0;
  } catch {
    return 0;
  }
}

function toLiteProduct(p = {}) {
  return {
    id: p.id,
    id_category_default: p.id_category_default,
    id_tax_rules_group: p.id_tax_rules_group,
    id_default_combination: p.id_default_combination,
    id_supplier: p.id_supplier,
    id_default_image: p.id_default_image,
    reference: p.reference,
    price: p.price,
    weight: p.weight,
    width: p.width,
    depth: p.depth,
    height: p.height,
    date_add: p.date_add,
    active: p.active,
    online_only: p.online_only,
    visibility: p.visibility,
    name: p.name,
    link_rewrite: p.link_rewrite,
    associations: {
      images: p?.associations?.images || null,
    },
  };
}

function toLiteCombination(c = {}) {
  return {
    id: c.id,
    id_product: c.id_product,
    reference: c.reference,
    quantity: c.quantity,
    price: c.price,
    associations: {
      product_option_values: c?.associations?.product_option_values || null,
    },
  };
}

function toLiteStockAvailable(s = {}) {
  return {
    id: s.id,
    id_product: s.id_product,
    id_product_attribute: s.id_product_attribute,
    quantity: s.quantity,
  };
}

async function applyPrestaProductFeaturesResolved(productId, resolvedFeatures = [], shopId = '') {
  const pid = Number(productId || 0);
  if (!pid || !Array.isArray(resolvedFeatures) || resolvedFeatures.length === 0) return;
  const prodXmlRaw = await psRequest(`products/${pid}`, { method: 'GET' });
  const prodXmlObj = parser.parse(prodXmlRaw);
  const prod = prodXmlObj?.prestashop?.product;
  if (!prod) return;

  if (!prod.associations) prod.associations = {};
  const existingRaw = prod.associations?.product_features?.product_feature;
  const existing = Array.isArray(existingRaw) ? existingRaw : (existingRaw ? [existingRaw] : []);
  const byFeature = new Map();
  existing.forEach(it => {
    const fid = Number(it?.id || it?.id_feature || 0);
    const vid = Number(it?.id_feature_value || 0);
    if (fid && vid) byFeature.set(fid, { featureId: fid, valueId: vid });
  });
  resolvedFeatures.forEach(p => byFeature.set(p.featureId, p));
  const merged = Array.from(byFeature.values()).map(p => ({
    id: xmlText(String(p.featureId)),
    id_feature_value: xmlText(String(p.valueId)),
  }));
  prod.associations.product_features = { product_feature: merged };
  if (shopId) prod.id_shop_default = xmlText(String(shopId));

  const prodXmlBody = buildPrestaXml(prodXmlObj);
  await psRequest(`products/${pid}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/xml' },
    body: prodXmlBody,
  });
}

function monthLabelFromYearMonth(ym) {
  const s = String(ym || '');
  const month = Number(s.split('-')[1] || 0);
  const labels = ['Jan', 'Fev', 'Mar', 'Avr', 'Mai', 'Jun', 'Jul', 'Aou', 'Sep', 'Oct', 'Nov', 'Dec'];
  return labels[Math.max(0, Math.min(11, month - 1))] || s;
}

function scheduleSelfRestartWindows() {
  const cmd = [
    'Start-Sleep -Seconds 1;',
    `Start-Process -FilePath '${process.execPath}' -ArgumentList '${path.join(__dirname, 'index.js')}' -WorkingDirectory '${__dirname}' -WindowStyle Hidden;`
  ].join(' ');
  const child = spawn('powershell.exe', ['-NoProfile', '-Command', cmd], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();
}

async function gracefulShutdown(exitCode = 0) {
  try {
    await closeSqlPool();
    try {
      offlineDb.close();
    } catch {
      // ignore close errors
    }
  } catch {
    // ignore close errors
  } finally {
    process.exit(exitCode);
  }
}

app.get('/api/system/backend/status', (_req, res) => {
  const currentDatabase = resolveConnectionStringDatabase(getActiveSageConnectionString());
  res.json({
    ok: true,
    pid: process.pid,
    uptimeSec: Math.floor(process.uptime()),
    startedAt: new Date(Date.now() - Math.floor(process.uptime() * 1000)).toISOString(),
    platform: process.platform,
    sageMode: isSageConnectorEnabled() ? 'remote-connector' : 'local-sql',
    sageConnectorUrl: isSageConnectorEnabled() ? SAGE_CONNECTOR_URL : null,
    sageDatabase: scopedSageDatabase() || currentDatabase || null,
    sageDevSelectorEnabled: SAGE_DEV_SELECTOR_ENABLED,
  });
});

// Base Sage de la session administrateur (consultation) : seul un administrateur la voit et la change.
const sessionSageDbView = (req) => {
  const admin = sageAdminUser(req);
  const defaultDatabase = globalSageDatabase();
  const active = admin ? (requestedSessionSageDatabase(req) || defaultDatabase) : defaultDatabase;
  return {
    ok: true,
    isAdmin: !!admin,
    defaultDatabase,
    activeDatabase: active,
    scoped: active.toLowerCase() !== defaultDatabase.toLowerCase(),
    readOnly: active.toLowerCase() !== defaultDatabase.toLowerCase(),
    databases: admin && !isSageConnectorEnabled() ? [defaultDatabase, ...SAGE_ADMIN_DATABASES] : [],
  };
};

app.get('/api/system/sage-db/session', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(sessionSageDbView(req));
});

app.post('/api/system/sage-db/session', async (req, res) => {
  const admin = sageAdminUser(req);
  if (!admin) {
    return res.status(403).json({ ok: false, message: 'Choix de la base Sage réservé à l’administrateur.' });
  }
  if (isSageConnectorEnabled()) {
    return res.status(409).json({ ok: false, message: 'Choix de base indisponible : Sage passe par le connecteur distant.' });
  }
  const defaultDatabase = globalSageDatabase();
  const requested = String(req.body?.database || '').trim();
  if (requested.toLowerCase() === defaultDatabase.toLowerCase()) {
    res.setHeader('Set-Cookie', sageDbCookie(''));
    console.log(`[sage-db] ${admin.username} revient sur ${defaultDatabase}`);
    return res.json({
      ok: true,
      isAdmin: true,
      defaultDatabase,
      activeDatabase: defaultDatabase,
      scoped: false,
      readOnly: false,
      databases: [defaultDatabase, ...SAGE_ADMIN_DATABASES],
      message: `Base Sage active : ${defaultDatabase}.`,
    });
  }
  const database = resolveAllowedDatabase(requested, SAGE_ADMIN_DATABASES);
  if (!database) {
    return res.status(400).json({ ok: false, message: `Base Sage non proposée : ${requested || '(vide)'}.` });
  }
  try {
    // Vérifie la connexion (lecture seule) avant de poser le cookie : pas de bascule vers une base injoignable.
    await runInSageDbScope(database, () => runOptionalLocalQuery('SELECT DB_NAME() AS dbName'));
  } catch (error) {
    return res.status(502).json({ ok: false, message: `Connexion à ${database} impossible : ${error?.message || error}` });
  }
  res.setHeader('Set-Cookie', sageDbCookie(database));
  console.log(`[sage-db] ${admin.username} consulte ${database}`);
  return res.json({
    ok: true,
    isAdmin: true,
    defaultDatabase,
    activeDatabase: database,
    scoped: true,
    readOnly: true,
    databases: [defaultDatabase, ...SAGE_ADMIN_DATABASES],
    message: `Base Sage active : ${database} (consultation).`,
  });
});

app.get('/api/system/sage-dev/config', async (_req, res) => {
  const currentDatabase = resolveConnectionStringDatabase(getActiveSageConnectionString());
  try {
    const presets = ensureSageDevPresetIncludes(await listAvailableSageDatabases(), currentDatabase).map((entry) => ({
      label: String(entry?.label || entry?.database || '').trim(),
      database: String(entry?.database || '').trim(),
    }));
    return res.json({
      ok: true,
      enabled: SAGE_DEV_SELECTOR_ENABLED,
      currentDatabase: currentDatabase || '',
      defaultDatabase: DEFAULT_SAGE_DATABASE || '',
      presets,
      configPath: SAGE_DEV_CONFIG_PATH,
    });
  } catch (error) {
    const presets = ensureSageDevPresetIncludes(SAGE_DEV_PRESET_DATABASES, currentDatabase).map((entry) => ({
      label: String(entry?.label || entry?.database || '').trim(),
      database: String(entry?.database || '').trim(),
    }));
    return res.json({
      ok: true,
      enabled: SAGE_DEV_SELECTOR_ENABLED,
      currentDatabase: currentDatabase || '',
      defaultDatabase: DEFAULT_SAGE_DATABASE || '',
      presets,
      configPath: SAGE_DEV_CONFIG_PATH,
      discoveryError: error?.message || 'Découverte SQL impossible.',
    });
  }
});

app.post('/api/system/sage-dev/config', async (req, res) => {
  if (!SAGE_DEV_SELECTOR_ENABLED) {
    return res.status(403).json({
      ok: false,
      message: 'Sélecteur de base Sage désactivé pour cet environnement.',
    });
  }
  const requestedDatabase = sanitizeSageDatabaseName(req.body?.database || '');
  const testOnly = req.body?.testOnly === true;
  if (!requestedDatabase) {
    return res.status(400).json({
      ok: false,
      message: 'Base Sage invalide.',
    });
  }
  try {
    const resolvedDbName = await testSageConnectionForDatabase(requestedDatabase);
    if (!testOnly) {
      await applySageDevDatabaseSelection(resolvedDbName);
    }
    return res.json({
      ok: true,
      tested: true,
      applied: !testOnly,
      database: requestedDatabase,
      resolvedDatabase: resolvedDbName,
      message: testOnly
        ? `Connexion OK sur la base ${resolvedDbName}.`
        : `Base Sage active basculée sur ${resolvedDbName}.`,
    });
  } catch (error) {
    return res.status(500).json({
      ok: false,
      tested: true,
      applied: false,
      database: requestedDatabase,
      message: error?.message || 'Connexion Sage impossible.',
    });
  }
});

async function callSupervisorApi(endpointPath = '/status', method = 'GET', payload = null) {
  let lastError = null;
  for (const base of SUPERVISOR_PROXY_BASES) {
    try {
      const url = `${base}/api/supervisor${endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`}`;
      const init = {
        method: String(method || 'GET').toUpperCase(),
        headers: { Accept: 'application/json' },
      };
      if (payload !== null && payload !== undefined) {
        init.headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(payload);
      }
      const r = await fetchWithTimeout(url, init, 2500);
      const ct = String(r.headers.get('content-type') || '').toLowerCase();
      const body = ct.includes('application/json')
        ? await r.json().catch(() => ({}))
        : { ok: r.ok, message: await r.text().catch(() => '') };
      if (!r.ok) {
        lastError = new Error(body?.message || `HTTP ${r.status}`);
        continue;
      }
      return { ok: true, base, data: body };
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error('Superviseur indisponible');
}

app.get('/api/system/supervisor/status', async (_req, res) => {
  try {
    const out = await callSupervisorApi('/status', 'GET');
    res.json({ ok: true, source: out.base, ...(out.data || {}) });
  } catch (error) {
    // Superviseur absent = cas normal (API lancée par la tâche planifiée, ou poste de dev) : 200 + available:false,
    // sinon chaque interrogation périodique de l'interface laisse une erreur 502 dans la console.
    res.json({
      ok: false,
      available: false,
      message: error?.message || 'Superviseur indisponible.',
      bases: SUPERVISOR_PROXY_BASES,
    });
  }
});

app.post('/api/system/supervisor/:action', async (req, res) => {
  const rawAction = String(req.params?.action || '').trim().toLowerCase();
  const allowed = new Set([
    'start',
    'stop',
    'restart',
    'start-all',
    'stop-all',
    'restart-all',
  ]);
  if (!allowed.has(rawAction)) {
    return res.status(400).json({ ok: false, message: `Action superviseur invalide: ${rawAction}` });
  }
  const endpointPath = `/${rawAction}`;
  try {
    const out = await callSupervisorApi(endpointPath, 'POST', req.body || null);
    return res.json({ ok: true, source: out.base, ...(out.data || {}) });
  } catch (error) {
    return res.status(502).json({
      ok: false,
      message: error?.message || 'Superviseur indisponible.',
      action: rawAction,
      bases: SUPERVISOR_PROXY_BASES,
    });
  }
});

app.post('/api/system/supervisor/ui/:uiAction', async (req, res) => {
  const uiAction = String(req.params?.uiAction || '').trim().toLowerCase();
  const allowed = new Set(['start', 'stop', 'restart']);
  if (!allowed.has(uiAction)) {
    return res.status(400).json({ ok: false, message: `Action superviseur UI invalide: ${uiAction}` });
  }
  try {
    const out = await callSupervisorApi(`/ui/${uiAction}`, 'POST', req.body || null);
    return res.json({ ok: true, source: out.base, ...(out.data || {}) });
  } catch (error) {
    return res.status(502).json({
      ok: false,
      message: error?.message || 'Superviseur indisponible.',
      action: `ui/${uiAction}`,
      bases: SUPERVISOR_PROXY_BASES,
    });
  }
});

app.get('/api/system/cache/status', (_req, res) => {
  const offlineCount = Number(
    offlineDb.prepare('SELECT COUNT(*) AS n FROM offline_cache').get()?.n || 0
  );
  const imageCount = Number(
    offlineDb
      .prepare(
        "SELECT COUNT(*) AS n FROM offline_cache WHERE cache_key LIKE 'presta/image/%'"
      )
      .get()?.n || 0
  );
  res.json({
    ok: true,
    cacheTtlMs: CACHE_TTL_MS,
    shortCacheTtlMs: CACHE_TTL_SHORT_MS,
    entries: responseCache.size,
    inFlight: inFlightCache.size,
    syncInProgress,
    lastSyncRunAt: lastSyncRunAt ? new Date(lastSyncRunAt).toISOString() : null,
    offline: {
      dbPath: OFFLINE_DB_PATH,
      entries: offlineCount,
      imageEntries: imageCount,
    },
  });
});

app.get('/api/system/offline/status', (_req, res) => {
  const total = Number(offlineDb.prepare('SELECT COUNT(*) AS n FROM offline_cache').get()?.n || 0);
  const imageEntries = Number(
    offlineDb
      .prepare("SELECT COUNT(*) AS n FROM offline_cache WHERE cache_key LIKE 'presta/image/%'")
      .get()?.n || 0
  );
  res.json({
    ok: true,
    dbPath: OFFLINE_DB_PATH,
    maxAgeMs: OFFLINE_MAX_AGE_MS,
    entries: total,
    imageEntries,
    imageDir: OFFLINE_IMAGES_DIR,
  });
});

app.post('/api/system/cache/clear', (_req, res) => {
  responseCache.clear();
  inFlightCache.clear();
  res.json({ ok: true, message: 'Cache cleared' });
});

app.post('/api/system/sync/trigger', async (req, res) => {
  try {
    const force = req.query.force === '1' || req.query.force === 'true';
    const current = nowMs();
    if (!force && syncInProgress) {
      return res.status(202).json({ ok: true, skipped: true, reason: 'sync_in_progress' });
    }
    if (!force && current - lastSyncRunAt < SYNC_MIN_INTERVAL_MS) {
      return res.status(202).json({
        ok: true,
        skipped: true,
        reason: 'throttled',
        retryInMs: SYNC_MIN_INTERVAL_MS - (current - lastSyncRunAt),
      });
    }

    syncInProgress = true;
    lastSyncRunAt = current;
    responseCache.clear();

    await Promise.allSettled([
      fetchWithOffline({
        runtimeCacheKey: makeCacheKey('sage', 'health'),
        offlineKey: 'sage/health',
        ttlMs: CACHE_TTL_SHORT_MS,
        fetcher: async () => (
          isSageConnectorEnabled()
            ? fetchSageConnectorJson('/api/sage/health')
            : runQuery('SELECT @@SERVERNAME AS serverName, DB_NAME() AS databaseName')
        ),
      }),
      fetchWithOffline({
        runtimeCacheKey: makeCacheKey('ps', 'health'),
        offlineKey: 'presta/health',
        ttlMs: CACHE_TTL_SHORT_MS,
        fetcher: () => psGet(''),
      }),
      fetchWithOffline({
        runtimeCacheKey: makeCacheKey('sage/products', 'limit=1000'),
        offlineKey: 'sage/products?limit=1000',
        ttlMs: CACHE_TTL_MS,
        fetcher: async () => {
          if (isSageConnectorEnabled()) {
            const data = await fetchSageConnectorJson('/api/sage/products?limit=1000');
            return data?.rows || [];
          }
          return runQuery(buildSageProductsQuery({ limit: 1000, orderBy: 'AR_Ref ASC' }));
        },
      }),
      fetchWithOffline({
        runtimeCacheKey: makeCacheKey('sage/stock', 'limit=2000'),
        offlineKey: 'sage/stock?limit=2000',
        ttlMs: CACHE_TTL_MS,
        fetcher: async () => {
          if (isSageConnectorEnabled()) {
            const data = await fetchSageConnectorJson('/api/sage/stock?limit=2000');
            return data?.rows || [];
          }
          return runQuery(`SELECT TOP (2000) * FROM ${TABLE_STOCK} ORDER BY AR_Ref ASC`);
        },
      }),
      fetchWithOffline({
        runtimeCacheKey: makeCacheKey('ps/products', 'lite=1&limit=3000&batch=1000'),
        offlineKey: 'presta/products?lite=1&limit=3000&batch=1000',
        ttlMs: CACHE_TTL_MS,
        fetcher: async () => {
          const data = await psGet('products', {
            output_format: 'JSON',
            display: '[id,id_category_default,id_tax_rules_group,id_default_combination,id_supplier,id_default_image,reference,price,weight,width,depth,height,date_add,active,online_only,visibility,name,link_rewrite]',
            limit: '0,3000',
            sort: '[id_DESC]',
          });
          return toArray(data?.prestashop?.products?.product || data?.products || []).map(toLiteProduct);
        },
      }),
      warmupProductImages(OFFLINE_IMAGE_PREFETCH_LIMIT),
    ]);

    return res.json({ ok: true, startedAt: new Date(current).toISOString() });
  } catch (error) {
    return res.status(500).json({ ok: false, message: error.message });
  } finally {
    syncInProgress = false;
  }
});

async function performOfflineWarmup({ quick = true, includeSage = true, imageLimit = OFFLINE_IMAGE_PREFETCH_LIMIT } = {}) {
  const limit = Math.max(0, Math.min(Number(imageLimit || OFFLINE_IMAGE_PREFETCH_LIMIT), 2000));
  const taskDefs = [
    {
      name: 'psProducts',
      run: () =>
        fetchWithOffline({
          offlineKey: 'presta/products?limit=1500&batch=1000&lite=1',
          runtimeCacheKey: makeCacheKey('ps/products', 'lite=1&limit=1500&batch=1000'),
          ttlMs: CACHE_TTL_MS,
          fetcher: async () => {
            const data = await psGet('products', {
              output_format: 'JSON',
              display: '[id,id_category_default,id_tax_rules_group,id_default_combination,id_supplier,id_default_image,reference,price,weight,width,depth,height,date_add,active,online_only,visibility,name,link_rewrite]',
              limit: '0,1500',
              sort: '[id_DESC]',
            });
            return toArray(data?.prestashop?.products?.product || data?.products || []).map(toLiteProduct);
          },
        }),
    },
    {
      name: 'psCombinations',
      run: () =>
        fetchWithOffline({
          offlineKey: 'presta/combinations?limit=6000&batch=1000&lite=1',
          runtimeCacheKey: makeCacheKey('ps/combinations', 'lite=1&limit=6000&batch=1000'),
          ttlMs: CACHE_TTL_MS,
          fetcher: async () => {
            const data = await psGet('combinations', {
              output_format: 'JSON',
              display: '[id,id_product,reference,price]',
              limit: '0,6000',
              sort: '[id_DESC]',
            });
            return toArray(data?.prestashop?.combinations?.combination || data?.combinations || []).map(toLiteCombination);
          },
        }),
    },
  ];

  if (includeSage) {
    taskDefs.unshift(
      {
        name: 'sageStock',
        run: () =>
          fetchWithOffline({
            offlineKey: 'sage/stock?limit=3000',
            runtimeCacheKey: makeCacheKey('sage/stock', 'limit=3000'),
            ttlMs: CACHE_TTL_MS,
            fetcher: async () => {
              if (isSageConnectorEnabled()) {
                const data = await fetchSageConnectorJson('/api/sage/stock?limit=3000');
                return data?.rows || [];
              }
              return runQuery(`SELECT TOP (3000) * FROM ${TABLE_STOCK} ORDER BY AR_Ref ASC`);
            },
          }),
      },
      {
        name: 'sageProducts',
        run: () =>
          fetchWithOffline({
            offlineKey: 'sage/products?limit=5000',
            runtimeCacheKey: makeCacheKey('sage/products', 'limit=5000'),
            ttlMs: CACHE_TTL_MS,
            fetcher: async () => {
              if (isSageConnectorEnabled()) {
                const data = await fetchSageConnectorJson('/api/sage/products?limit=5000');
                return data?.rows || [];
              }
              return runQuery(buildSageProductsQuery({ limit: 5000, orderBy: 'AR_Ref ASC' }));
            },
          }),
      }
    );
    taskDefs.push(
      {
        name: 'salesKpi',
        run: async () => {
          const r = await fetch(`http://127.0.0.1:${PORT}/api/sage/sales-kpi`);
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return r.json();
        },
      },
      {
        name: 'salesMonthly',
        run: async () => {
          const r = await fetch(`http://127.0.0.1:${PORT}/api/sage/sales-monthly?months=60`);
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return r.json();
        },
      },
      {
        name: 'promotions',
        run: async () => {
          const r = await fetch(`http://127.0.0.1:${PORT}/api/sage/promotions?active=0&limit=500`);
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return r.json();
        },
      }
    );
  }

  if (!quick) {
    taskDefs.push(
      {
        name: 'psStock',
        run: () =>
          fetchWithOffline({
            offlineKey: 'presta/stock-availables?limit=50000&lite=1',
            runtimeCacheKey: makeCacheKey('ps/stock-availables', 'lite=1&limit=50000'),
            ttlMs: CACHE_TTL_SHORT_MS,
            fetcher: async () => {
              const data = await psGet('stock_availables', {
                output_format: 'JSON',
                display: '[id,id_product,id_product_attribute,quantity]',
                limit: '0,50000',
                sort: '[id_ASC]',
              });
              const raw = toArray(data?.prestashop?.stock_availables?.stock_available || data?.stock_availables || []);
              return raw.map(toLiteStockAvailable);
            },
          }),
      },
      {
        name: 'psCategories',
        run: () =>
          fetchWithOffline({
            offlineKey: 'presta/categories?limit=3000&lite=1',
            runtimeCacheKey: makeCacheKey('ps/categories', 'lite=1&limit=3000'),
            ttlMs: CACHE_TTL_MS,
            fetcher: async () => {
              const data = await psGet('categories', {
                output_format: 'JSON',
                display: '[id,name]',
                limit: '0,3000',
                sort: '[id_ASC]',
              });
              return toArray(data?.prestashop?.categories?.category || data?.categories || []);
            },
          }),
      },
      {
        name: 'psSuppliers',
        run: () =>
          fetchWithOffline({
            offlineKey: 'presta/suppliers?limit=2000&lite=1',
            runtimeCacheKey: makeCacheKey('ps/suppliers', 'lite=1&limit=2000'),
            ttlMs: CACHE_TTL_MS,
            fetcher: async () => {
              const data = await psGet('suppliers', {
                output_format: 'JSON',
                display: '[id,name]',
                limit: '0,2000',
                sort: '[id_ASC]',
              });
              return toArray(data?.prestashop?.suppliers?.supplier || data?.suppliers || []);
            },
          }),
      },
      {
        name: 'psOptionValues',
        run: () =>
          fetchWithOffline({
            offlineKey: 'presta/product-option-values?limit=10000&lite=1',
            runtimeCacheKey: makeCacheKey('ps/product-option-values', 'lite=1&limit=10000'),
            ttlMs: CACHE_TTL_MS,
            fetcher: async () => {
              const data = await psGet('product_option_values', {
                output_format: 'JSON',
                display: '[id,name]',
                limit: '0,10000',
                sort: '[id_ASC]',
              });
              return toArray(data?.prestashop?.product_option_values?.product_option_value || data?.product_option_values || []);
            },
          }),
      },
      {
        name: 'psTaxRates',
        run: () =>
          fetchWithOffline({
            offlineKey: 'presta/tax-rates?limit=5000',
            runtimeCacheKey: makeCacheKey('ps/tax-rates', 'limit=5000'),
            ttlMs: CACHE_TTL_MS,
            fetcher: async () => {
              const [taxRulesRes, taxRatesRes] = await Promise.all([
                psGet('tax_rules', { output_format: 'JSON', display: 'full', limit: '0,5000' }),
                psGet('taxes', { output_format: 'JSON', display: 'full', limit: '0,5000' }),
              ]);
              const taxRules = toArray(taxRulesRes?.prestashop?.tax_rules?.tax_rule || taxRulesRes?.tax_rules || []);
              const taxes = toArray(taxRatesRes?.prestashop?.taxes?.tax || taxRatesRes?.taxes || []);
              const taxById = new Map();
              taxes.forEach(t => {
                const id = String(t?.id || '').trim();
                if (id) taxById.set(id, Number(t?.rate || 0) || 0);
              });
              const resultMap = {};
              taxRules.forEach(r => {
                const gid = String(r?.id_tax_rules_group || '').trim();
                const taxId = String(r?.id_tax || '').trim();
                if (!gid || !taxId) return;
                resultMap[gid] = Math.max(Number(resultMap[gid] || 0), Number(taxById.get(taxId) || 0));
              });
              Object.entries(PS_TAX_RATE_BY_RULES_GROUP || {}).forEach(([gid, rate]) => {
                const mappedRate = normalizeTaxRate(rate);
                if (!(mappedRate > 0)) return;
                const current = normalizeTaxRate(resultMap?.[String(gid)] || 0);
                if (!(current > 0)) resultMap[String(gid)] = mappedRate;
              });
              return resultMap;
            },
          }),
      }
    );
  }

  const settled = await Promise.allSettled(
    taskDefs.map(t => withTimeout(t.run(), OFFLINE_WARMUP_TASK_TIMEOUT_MS, `warmup:${t.name}`))
  );
  const images = await warmupProductImages(limit);
  const statuses = Object.fromEntries(
    settled.map((r, i) => [taskDefs[i].name, r.status === 'fulfilled' ? 'ok' : 'error'])
  );
  return { quickMode: quick, includeSage, status: statuses, images };
}

app.get('/api/system/offline/warmup-status', (_req, res) => {
  res.json({
    ok: true,
    inProgress: offlineWarmupInProgress,
    last: offlineWarmupLast,
  });
});

app.post('/api/system/offline/warmup/reset', (_req, res) => {
  offlineWarmupInProgress = false;
  offlineWarmupLast = {
    state: 'reset',
    resetAt: new Date().toISOString(),
  };
  inFlightCache.clear();
  res.json({ ok: true, message: 'Offline warmup state reset', last: offlineWarmupLast });
});

app.post('/api/system/offline/warmup', async (req, res) => {
  try {
    const quick = req.query.quick !== '0';
    const includeSage = !(req.query.sage === '0' || req.query.source === 'prestashop');
    const imageLimit = Math.max(0, Math.min(Number(req.query.imageLimit || OFFLINE_IMAGE_PREFETCH_LIMIT), 2000));
    const runAsync = req.query.async !== '0';

    if (offlineWarmupInProgress) {
      return res.status(202).json({ ok: true, started: false, inProgress: true, last: offlineWarmupLast });
    }

    const startMeta = { startedAt: new Date().toISOString(), quickMode: quick, includeSage, imageLimit };
    offlineWarmupInProgress = true;
    offlineWarmupLast = { ...startMeta, state: 'running' };

    const execute = async () => {
      try {
        const result = await withTimeout(
          performOfflineWarmup({ quick, includeSage, imageLimit }),
          OFFLINE_WARMUP_TOTAL_TIMEOUT_MS,
          'offlineWarmupTotal'
        );
        offlineWarmupLast = {
          ...startMeta,
          finishedAt: new Date().toISOString(),
          state: 'done',
          ...result,
        };
      } catch (error) {
        offlineWarmupLast = {
          ...startMeta,
          finishedAt: new Date().toISOString(),
          state: 'error',
          error: error.message,
        };
      } finally {
        offlineWarmupInProgress = false;
      }
    };

    if (runAsync) {
      execute();
      return res.status(202).json({ ok: true, started: true, async: true, ...startMeta });
    }

    await execute();
    return res.json({ ok: true, started: true, async: false, result: offlineWarmupLast });
  } catch (error) {
    offlineWarmupInProgress = false;
    res.status(500).json({ ok: false, message: error.message });
  }
});

app.post('/api/system/backend/stop', (_req, res) => {
  res.json({ ok: true, action: 'stop', message: 'Backend stopping...' });
  setTimeout(() => gracefulShutdown(0), 250);
});

app.post('/api/system/backend/restart', (_req, res) => {
  if (process.platform !== 'win32') {
    res.status(400).json({ ok: false, action: 'restart', message: 'Auto-restart endpoint is only enabled on Windows.' });
    return;
  }

  try {
    scheduleSelfRestartWindows();
    res.json({ ok: true, action: 'restart', message: 'Backend restarting...' });
    setTimeout(() => gracefulShutdown(0), 300);
  } catch (error) {
    res.status(500).json({ ok: false, action: 'restart', message: error.message });
  }
});

function readJsonFileSafe(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    const raw = String(fs.readFileSync(filePath, 'utf8') || '');
    const cleaned = raw.replace(/^\uFEFF/, '').trim();
    if (!cleaned) return null;
    return JSON.parse(cleaned);
  } catch {
    return null;
  }
}

function normalizeUpdateProgress(payload = null) {
  const src = payload && typeof payload === 'object' ? payload : {};
  const statusRaw = String(src.status || '').trim().toLowerCase();
  const status = ['idle', 'starting', 'running', 'completed', 'failed'].includes(statusRaw)
    ? statusRaw
    : 'idle';
  const percentRaw = Number(src.percent || 0);
  const percent = Number.isFinite(percentRaw)
    ? Math.max(0, Math.min(100, Math.round(percentRaw)))
    : 0;
  return {
    status,
    percent,
    step: String(src.step || '').trim(),
    message: String(src.message || '').trim(),
    error: String(src.error || '').trim(),
    startedAt: src.startedAt ? new Date(src.startedAt).toISOString() : null,
    updatedAt: src.updatedAt ? new Date(src.updatedAt).toISOString() : null,
    completedAt: src.completedAt ? new Date(src.completedAt).toISOString() : null,
  };
}

function readUpdateProgress() {
  const parsed = readJsonFileSafe(getUpdateProgressPath());
  return normalizeUpdateProgress(parsed);
}

function writeUpdateProgress(next = {}) {
  try {
    const updateDir = getUpdateDirRuntime();
    const progressPath = getUpdateProgressPath(updateDir);
    ensureDir(updateDir);
    const prev = readJsonFileSafe(progressPath) || {};
    const nowIso = new Date().toISOString();
    const merged = {
      ...prev,
      ...next,
      updatedAt: nowIso,
    };
    const nextStatus = String(next?.status || '').trim().toLowerCase();
    if (nextStatus === 'starting') {
      merged.startedAt = nowIso;
      merged.completedAt = null;
    }
    if (!merged.startedAt && (merged.status === 'starting' || merged.status === 'running')) {
      merged.startedAt = nowIso;
    }
    if (merged.status === 'completed' || merged.status === 'failed') {
      merged.completedAt = nowIso;
      if (typeof merged.percent !== 'number') {
        merged.percent = merged.status === 'completed' ? 100 : Math.max(0, Math.min(99, Number(prev.percent || 0)));
      }
    } else {
      delete merged.completedAt;
    }
    const normalized = normalizeUpdateProgress(merged);
    fs.writeFileSync(progressPath, JSON.stringify(normalized, null, 2), 'utf8');
    return normalized;
  } catch {
    return normalizeUpdateProgress(next);
  }
}

function normalizeUpdateBuildProgress(payload = null) {
  const src = payload && typeof payload === 'object' ? payload : {};
  const statusRaw = String(src.status || '').trim().toLowerCase();
  const status = ['idle', 'starting', 'running', 'completed', 'failed'].includes(statusRaw)
    ? statusRaw
    : 'idle';
  const percentRaw = Number(src.percent || 0);
  const percent = Number.isFinite(percentRaw)
    ? Math.max(0, Math.min(100, Math.round(percentRaw)))
    : 0;
  const pidRaw = Number(src.pid || 0);
  return {
    status,
    percent,
    step: String(src.step || '').trim(),
    message: String(src.message || '').trim(),
    error: String(src.error || '').trim(),
    startedAt: src.startedAt ? new Date(src.startedAt).toISOString() : null,
    updatedAt: src.updatedAt ? new Date(src.updatedAt).toISOString() : null,
    completedAt: src.completedAt ? new Date(src.completedAt).toISOString() : null,
    pid: Number.isFinite(pidRaw) && pidRaw > 0 ? Math.round(pidRaw) : null,
    updatesDir: String(src.updatesDir || '').trim(),
    manifestPath: String(src.manifestPath || '').trim(),
    setupPath: String(src.setupPath || '').trim(),
    setupVersion: String(src.setupVersion || '').trim(),
  };
}

function readUpdateBuildProgress() {
  const parsed = readJsonFileSafe(UPDATE_BUILD_PROGRESS_PATH);
  return normalizeUpdateBuildProgress(parsed);
}

function writeUpdateBuildProgress(next = {}) {
  try {
    ensureDir(path.dirname(UPDATE_BUILD_PROGRESS_PATH));
    const prev = readJsonFileSafe(UPDATE_BUILD_PROGRESS_PATH) || {};
    const nowIso = new Date().toISOString();
    const merged = {
      ...prev,
      ...next,
      updatedAt: nowIso,
    };
    const nextStatus = String(next?.status || '').trim().toLowerCase();
    if (nextStatus === 'starting') {
      merged.startedAt = nowIso;
      merged.completedAt = null;
    }
    if (!merged.startedAt && (merged.status === 'starting' || merged.status === 'running')) {
      merged.startedAt = nowIso;
    }
    if (merged.status === 'completed' || merged.status === 'failed') {
      merged.completedAt = nowIso;
      if (typeof merged.percent !== 'number') {
        merged.percent = merged.status === 'completed' ? 100 : Math.max(0, Math.min(99, Number(prev.percent || 0)));
      }
    } else {
      delete merged.completedAt;
    }
    const normalized = normalizeUpdateBuildProgress(merged);
    fs.writeFileSync(UPDATE_BUILD_PROGRESS_PATH, JSON.stringify(normalized, null, 2), 'utf8');
    return normalized;
  } catch {
    return normalizeUpdateBuildProgress(next);
  }
}

let updateBuildProcess = null;
let updateBuildHeartbeatTimer = null;
const isUpdateBuildProcessRunning = () => !!updateBuildProcess && updateBuildProcess.exitCode === null && !updateBuildProcess.killed;
const clearUpdateBuildHeartbeat = () => {
  if (updateBuildHeartbeatTimer) {
    clearInterval(updateBuildHeartbeatTimer);
    updateBuildHeartbeatTimer = null;
  }
};
const startUpdateBuildHeartbeat = () => {
  clearUpdateBuildHeartbeat();
  updateBuildHeartbeatTimer = setInterval(() => {
    if (!isUpdateBuildProcessRunning()) {
      clearUpdateBuildHeartbeat();
      return;
    }
    const current = readUpdateBuildProgress();
    const elapsedMs = current?.startedAt ? Date.now() - new Date(current.startedAt).getTime() : 0;
    const elapsedMin = Number.isFinite(elapsedMs) && elapsedMs > 0 ? Math.max(1, Math.round(elapsedMs / 60_000)) : 0;
    writeUpdateBuildProgress({
      ...current,
      status: 'running',
      percent: Math.max(12, Math.min(92, Number(current?.percent || 12))),
      step: String(current?.step || 'build'),
      message: elapsedMin
        ? `Compilation standalone en cours... (${elapsedMin} min)`
        : 'Compilation standalone en cours...',
      error: String(current?.error || ''),
    });
  }, 8_000);
};

app.get('/api/system/update/build/progress', (_req, res) => {
  try {
    let progress = readUpdateBuildProgress();
    const processRunning = isUpdateBuildProcessRunning();
    const artifacts = resolvePublishedBuildArtifacts(progress);
    const progressUpdatedMs = toTimestampMs(progress?.updatedAt);
    const hasPublishedBuild = !!artifacts?.setupPath && Number(artifacts?.publishedAtMs || 0) > 0;
    const artifactIsNewer = hasPublishedBuild && (!progressUpdatedMs || Number(artifacts.publishedAtMs) >= (progressUpdatedMs + 1500));
    if (!processRunning && artifactIsNewer) {
      progress = writeUpdateBuildProgress({
        ...progress,
        status: 'completed',
        percent: 100,
        step: 'done',
        message: artifacts?.setupVersion
          ? `Compilation terminée. Setup ${artifacts.setupVersion} publié.`
          : 'Compilation terminée. Setup publié.',
        error: '',
        pid: null,
        updatesDir: artifacts?.updatesDir || progress?.updatesDir || getUpdateDirRuntime(),
        manifestPath: artifacts?.manifestPath || progress?.manifestPath || getUpdateManifestPath(),
        setupPath: artifacts?.setupPath || progress?.setupPath || '',
        setupVersion: artifacts?.setupVersion || progress?.setupVersion || '',
      });
    }
    const status = String(progress?.status || '').toLowerCase();
    const runningLike = status === 'starting' || status === 'running';
    if (runningLike && !processRunning) {
      const ageMs = progress?.updatedAt ? (Date.now() - new Date(progress.updatedAt).getTime()) : 0;
      if (!Number.isFinite(ageMs) || ageMs > 25_000) {
        progress = writeUpdateBuildProgress({
          ...progress,
          status: 'failed',
          step: 'process-lost',
          percent: Math.max(5, Number(progress?.percent || 0)),
          message: 'Compilation interrompue.',
          error: progress?.error || 'Le processus de build ne répond plus.',
        });
      }
    }
    res.json({
      ok: true,
      progressPath: UPDATE_BUILD_PROGRESS_PATH,
      logPath: UPDATE_BUILD_LOG_PATH,
      progress,
      updatesDir: progress?.updatesDir || artifacts?.updatesDir || getUpdateDirRuntime(),
      manifestPath: progress?.manifestPath || artifacts?.manifestPath || getUpdateManifestPath(progress?.updatesDir || artifacts?.updatesDir || getUpdateDirRuntime()),
      setupPath: progress?.setupPath || artifacts?.setupPath || '',
      setupVersion: progress?.setupVersion || artifacts?.setupVersion || '',
      windows: process.platform === 'win32',
    });
  } catch (error) {
    res.status(500).json({ ok: false, message: error?.message || 'Progression build indisponible.' });
  }
});

app.post('/api/system/update/build/run', (req, res) => {
  try {
    if (process.platform !== 'win32') {
      res.status(400).json({ ok: false, message: 'Compilation standalone disponible uniquement sur Windows.' });
      return;
    }
    if (isUpdateBuildProcessRunning()) {
      res.status(409).json({
        ok: false,
        message: 'Une compilation est déjà en cours.',
        progressPath: UPDATE_BUILD_PROGRESS_PATH,
        logPath: UPDATE_BUILD_LOG_PATH,
        progress: readUpdateBuildProgress(),
      });
      return;
    }

    const scriptPath = path.resolve(__dirname, '..', '..', 'scripts', 'build-desktop-installers.ps1');
    if (!fs.existsSync(scriptPath)) {
      res.status(404).json({ ok: false, message: `Script introuvable: ${scriptPath}` });
      return;
    }
    const repoRoot = path.resolve(__dirname, '..', '..');
    const updateDir = resolveWritableUpdateDir() || getUpdateDirRuntime();
    ensureDir(updateDir);

    writeUpdateBuildProgress({
      status: 'starting',
      percent: 3,
      step: 'init',
      message: `Démarrage de la compilation standalone... (log: ${UPDATE_BUILD_LOG_PATH})`,
      error: '',
      pid: null,
      updatesDir: updateDir,
      manifestPath: getUpdateManifestPath(updateDir),
      setupPath: '',
      setupVersion: '',
    });

    const args = [
      '-NoProfile',
      '-ExecutionPolicy', 'Bypass',
      '-File', scriptPath,
      '-Target', 'win',
      '-UpdateDir', updateDir,
    ];
    const child = spawn('powershell.exe', args, {
      cwd: repoRoot,
      detached: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    updateBuildProcess = child;
    startUpdateBuildHeartbeat();

    let stderrTail = '';
    const appendTail = (prev = '', next = '') => {
      const joined = `${String(prev || '')}\n${String(next || '')}`.trim();
      if (joined.length <= 1200) return joined;
      return joined.slice(joined.length - 1200);
    };
    const handleOutputLine = (lineRaw = '', isErr = false) => {
      const line = String(lineRaw || '').trim();
      if (!line) return;
      const prev = readUpdateBuildProgress();
      const nextPercent = Math.max(12, Math.min(92, Number(prev?.percent || 10) + (isErr ? 1 : 2)));
      writeUpdateBuildProgress({
        ...prev,
        status: 'running',
        percent: nextPercent,
        step: 'build',
        message: line.slice(0, 220),
        error: isErr ? line.slice(0, 320) : String(prev?.error || ''),
        pid: child?.pid || null,
      });
      if (isErr) stderrTail = appendTail(stderrTail, line);
    };
    const handleChunk = (chunk = '', isErr = false) => {
      const text = String(chunk || '');
      if (!text) return;
      text
        .split(/\r?\n/)
        .map((line) => String(line || '').trim())
        .filter(Boolean)
        .forEach((line) => handleOutputLine(line, isErr));
    };
    child.stdout?.on('data', (chunk) => handleChunk(chunk, false));
    child.stderr?.on('data', (chunk) => handleChunk(chunk, true));

    child.on('error', (err) => {
      clearUpdateBuildHeartbeat();
      updateBuildProcess = null;
      writeUpdateBuildProgress({
        status: 'failed',
        percent: Math.max(5, Number(readUpdateBuildProgress()?.percent || 0)),
        step: 'spawn',
        message: 'Impossible de lancer la compilation standalone.',
        error: err?.message || 'Erreur processus build.',
        pid: null,
      });
    });

    child.on('close', (code) => {
      clearUpdateBuildHeartbeat();
      updateBuildProcess = null;
      const prev = readUpdateBuildProgress();
      if (Number(code) === 0) {
        const updatesDir = String(prev?.updatesDir || getUpdateDirRuntime());
        const manifestPath = resolveExistingManifestPath(getUpdateManifestPath(updatesDir)) || getUpdateManifestPath(updatesDir);
        const manifest = readJsonFileSafe(manifestPath) || {};
        let setupPath = '';
        const setupName = String(manifest?.setup_url || '').trim();
        if (setupName) {
          const candidate = path.join(updatesDir, setupName);
          if (fs.existsSync(candidate)) setupPath = candidate;
        }
        if (!setupPath) {
          const latest = findLatestSetup([updatesDir, path.resolve(__dirname, '..', '..', 'releases')]);
          if (latest?.path) setupPath = latest.path;
        }
        const setupVersion = String(
          manifest?.version
          || extractVersionFromSetupName(path.basename(String(setupPath || '')))
          || ''
        ).trim();
        writeUpdateBuildProgress({
          ...prev,
          status: 'completed',
          percent: 100,
          step: 'done',
          message: setupVersion
            ? `Compilation terminée. Setup ${setupVersion} publié.`
            : 'Compilation terminée. Setup publié.',
          error: '',
          pid: null,
          updatesDir,
          manifestPath,
          setupPath,
          setupVersion,
        });
      } else {
        writeUpdateBuildProgress({
          ...prev,
          status: 'failed',
          percent: Math.max(10, Number(prev?.percent || 0)),
          step: 'build',
          message: 'Compilation standalone en échec.',
          error: stderrTail || `Le script de build a retourné le code ${Number(code) || -1}.`,
          pid: null,
        });
      }
    });

    const started = writeUpdateBuildProgress({
      status: 'running',
      percent: 10,
      step: 'spawn',
      message: 'Processus de compilation démarré.',
      error: '',
      pid: child?.pid || null,
    });
    res.json({
      ok: true,
      message: 'Compilation standalone lancée.',
      pid: child?.pid || null,
      progressPath: UPDATE_BUILD_PROGRESS_PATH,
      logPath: UPDATE_BUILD_LOG_PATH,
      progress: started,
      updatesDir: updateDir,
      manifestPath: getUpdateManifestPath(updateDir),
    });
  } catch (error) {
    writeUpdateBuildProgress({
      status: 'failed',
      step: 'init',
      message: 'Impossible de lancer la compilation standalone.',
      error: error?.message || 'Erreur inconnue',
    });
    res.status(500).json({ ok: false, message: error?.message || 'Lancement build impossible.' });
  }
});

app.get('/api/system/update/config', (_req, res) => {
  try {
    const updateDir = getUpdateDirRuntime();
    const manifestPath = getUpdateManifestPath(updateDir);
    const progressPath = getUpdateProgressPath(updateDir);
    res.json({
      ok: true,
      updateDir,
      manifestPath,
      progressPath,
      configPath: UPDATE_CONFIG_PATH,
      candidates: resolveUpdateDirCandidates(),
    });
  } catch (error) {
    res.status(500).json({ ok: false, message: error?.message || 'Configuration update indisponible.' });
  }
});

app.post('/api/system/update/config', (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const nextDirRaw = String(body?.updateDir || '').trim();
    const nextDir = setUpdateDirRuntime(nextDirRaw);
    const manifestPath = getUpdateManifestPath(nextDir);
    const progressPath = getUpdateProgressPath(nextDir);
    res.json({
      ok: true,
      message: 'Dossier updates enregistré.',
      updateDir: nextDir,
      manifestPath,
      progressPath,
      configPath: UPDATE_CONFIG_PATH,
    });
  } catch (error) {
    res.status(500).json({ ok: false, message: error?.message || 'Enregistrement du dossier updates impossible.' });
  }
});

const AUTOPILOT_BASE_DIR = path.join(OFFLINE_CACHE_DIR, 'autopilot-orchestrator');
app.use('/api/autopilot', createAutopilotRouter({
  baseDir: AUTOPILOT_BASE_DIR,
  offlineCacheDir: OFFLINE_CACHE_DIR,
  operationsLogDir: OPERATIONS_LOG_DIR,
  repoRoot: path.resolve(__dirname, '..', '..'),
  getUpdateDirRuntime,
  getUpdateManifestPath,
  resolveExistingManifestPath,
  readOperationLogs,
}));

app.get('/api/system/logs/operations', (req, res) => {
  try {
    const limit = Math.max(1, Math.min(Number(req.query.limit || 120), 500));
    const rows = readOperationLogs(limit);
    res.json({
      ok: true,
      count: rows.length,
      rows,
      logDir: OPERATIONS_LOG_DIR,
    });
  } catch (error) {
    res.status(500).json({ ok: false, message: error?.message || 'Lecture des logs impossible.' });
  }
});

app.get('/api/system/logs/operations/:id', (req, res) => {
  try {
    const id = String(req.params?.id || '').trim();
    const row = findOperationLogById(id);
    if (!row) {
      return res.status(404).json({ ok: false, message: `Log introuvable: ${id}` });
    }
    return res.json({ ok: true, row });
  } catch (error) {
    return res.status(500).json({ ok: false, message: error?.message || 'Lecture du log impossible.' });
  }
});

app.get('/api/system/email-report/config', (_req, res) => {
  try {
    res.json({
      ok: true,
      config: toEmailReportConfigView(emailReportConfigRuntime),
      status: getEmailReportStatus(),
      configPath: EMAIL_REPORT_CONFIG_PATH,
      statePath: EMAIL_REPORT_STATE_PATH,
    });
  } catch (error) {
    res.status(500).json({ ok: false, message: error?.message || 'Configuration email indisponible.' });
  }
});

app.post('/api/system/email-report/config', (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const prevCfg = sanitizeEmailReportConfig(emailReportConfigRuntime);
    const smtpBody = body?.smtp && typeof body.smtp === 'object' ? body.smtp : {};
    const hasPassField = Object.prototype.hasOwnProperty.call(smtpBody, 'pass');
    const wantsClearPass = body?.clearSmtpPass === true;
    const nextPass = wantsClearPass
      ? ''
      : (hasPassField && String(smtpBody.pass || '').trim()
          ? String(smtpBody.pass || '')
          : String(prevCfg?.smtp?.pass || ''));
    const mergedRaw = {
      ...prevCfg,
      ...body,
      smtp: {
        ...(prevCfg.smtp || {}),
        ...smtpBody,
        pass: nextPass,
      },
      schedule: {
        ...(prevCfg.schedule || {}),
        ...(body?.schedule && typeof body.schedule === 'object' ? body.schedule : {}),
      },
    };
    emailReportConfigRuntime = sanitizeEmailReportConfig(mergedRaw);
    saveEmailReportConfig();
    const status = refreshEmailReportScheduler();
    res.json({
      ok: true,
      message: 'Configuration email enregistrée.',
      config: toEmailReportConfigView(emailReportConfigRuntime),
      status,
      configPath: EMAIL_REPORT_CONFIG_PATH,
    });
  } catch (error) {
    res.status(500).json({ ok: false, message: error?.message || 'Enregistrement configuration email impossible.' });
  }
});

app.post('/api/system/email-report/preview', async (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const cfg = sanitizeEmailReportConfig(emailReportConfigRuntime);
    const daySql = parseIsoDayValue(body?.day || '') || getCurrentReportDaySql(emailReportConfigRuntime?.schedule?.timezone || '');
    const report = await buildEncaissementReportForDay({
      daySql,
      remarks: emailReportConfigRuntime?.remarks,
      ecartCaisse: emailReportConfigRuntime?.ecartCaisse,
    });
    const defaultContent = buildEncaissementEmailContent(report);
    const templateContent = normalizeEmailContentForSend(defaultContent, cfg?.template || null);
    const editableContent = normalizeEmailContentForSend(templateContent, body?.content);
    const content = applyEmailTemplateVariables(editableContent, report);
    res.json({
      ok: true,
      daySql,
      report,
      template: editableContent,
      content,
      recipients: parseRecipientsList(emailReportConfigRuntime?.recipients || []),
      tokens: buildEmailTemplateVariables(report),
      status: getEmailReportStatus(),
    });
  } catch (error) {
    res.status(500).json({ ok: false, message: error?.message || 'Prévisualisation email impossible.' });
  }
});

app.post('/api/system/email-report/template', (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const prevCfg = sanitizeEmailReportConfig(emailReportConfigRuntime);
    const nextTemplate = sanitizeEmailContentOverride(body?.content || body?.template || null);
    emailReportConfigRuntime = sanitizeEmailReportConfig({
      ...prevCfg,
      template: {
        subject: String(nextTemplate.subject || ''),
        text: String(nextTemplate.text || ''),
        html: String(nextTemplate.html || ''),
      },
    });
    saveEmailReportConfig();
    res.json({
      ok: true,
      message: 'Modèle email enregistré.',
      template: { ...emailReportConfigRuntime.template },
      configPath: EMAIL_REPORT_CONFIG_PATH,
      status: getEmailReportStatus(),
    });
  } catch (error) {
    res.status(500).json({ ok: false, message: error?.message || 'Enregistrement du modèle email impossible.' });
  }
});

app.post('/api/system/email-report/send-test', async (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const daySql = parseIsoDayValue(body?.day || '') || getCurrentReportDaySql(emailReportConfigRuntime?.schedule?.timezone || '');
    const result = await sendEncaissementReportEmail({
      daySql,
      isTest: true,
      force: true,
      contentOverride: body?.content || null,
    });
    emailReportStateRuntime.lastSentAt = new Date().toISOString();
    emailReportStateRuntime.lastError = '';
    saveEmailReportState();
    res.json({
      ok: true,
      message: `Email test envoyé (${result.recipients.length} destinataire(s)).`,
      daySql,
      recipients: result.recipients,
      report: {
        totalAmount: result?.report?.totalAmount || 0,
        totalRegs: result?.report?.totalRegs || 0,
      },
      content: result?.content || null,
      status: getEmailReportStatus(),
    });
  } catch (error) {
    emailReportStateRuntime.lastError = String(error?.message || 'Test email échoué.');
    saveEmailReportState();
    res.status(500).json({ ok: false, message: error?.message || 'Envoi test impossible.', status: getEmailReportStatus() });
  }
});

app.post('/api/system/email-report/send-now', async (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const daySql = parseIsoDayValue(body?.day || '') || getCurrentReportDaySql(emailReportConfigRuntime?.schedule?.timezone || '');
    const result = await sendEncaissementReportEmail({
      daySql,
      isTest: false,
      force: true,
      contentOverride: body?.content || null,
    });
    emailReportStateRuntime.sentKeys = emailReportStateRuntime.sentKeys || {};
    emailReportStateRuntime.sentKeys[`${daySql}|manual`] = new Date().toISOString();
    pruneEmailReportSentKeys();
    emailReportStateRuntime.lastSentAt = new Date().toISOString();
    emailReportStateRuntime.lastError = '';
    saveEmailReportState();
    res.json({
      ok: true,
      message: `Rapport envoyé (${result.recipients.length} destinataire(s)).`,
      daySql,
      recipients: result.recipients,
      report: {
        totalAmount: result?.report?.totalAmount || 0,
        totalRegs: result?.report?.totalRegs || 0,
      },
      content: result?.content || null,
      status: getEmailReportStatus(),
    });
  } catch (error) {
    emailReportStateRuntime.lastError = String(error?.message || 'Envoi manuel email échoué.');
    saveEmailReportState();
    res.status(500).json({ ok: false, message: error?.message || 'Envoi rapport impossible.', status: getEmailReportStatus() });
  }
});

app.get('/api/system/email-report/pending', async (req, res) => {
  try {
    const limit = Math.max(1, Math.min(Number(req.query.limit || 60), 240));
    const lookbackDays = Math.max(1, Math.min(Number(req.query.days || 30), 180));
    const includeSent = String(req.query.includeSent || '').trim() === '1';
    const toSqlRaw = parseIsoDayValue(req.query.to || '') || toSqlDateValue(new Date());
    const fromDate = new Date(`${toSqlRaw}T00:00:00`);
    if (!Number.isNaN(fromDate.getTime())) {
      fromDate.setDate(fromDate.getDate() - (lookbackDays - 1));
    }
    const fromSqlRaw = parseIsoDayValue(req.query.from || '') || toSqlDateValue(fromDate);
    const startSql = fromSqlRaw <= toSqlRaw ? fromSqlRaw : toSqlRaw;
    const endSql = fromSqlRaw <= toSqlRaw ? toSqlRaw : fromSqlRaw;
    const totals = await listEncaissementDailyTotals({ fromSql: startSql, toSql: endSql });
    const sentByDay = getEmailSentMapByDay();
    const allRows = (totals?.rows || []).map((row) => {
      const sent = sentByDay.get(row.daySql) || null;
      return {
        daySql: row.daySql,
        dateLabel: row.dateLabel,
        totalAmount: row.totalAmount,
        totalRegs: row.totalRegs,
        sent: !!sent,
        sentAt: sent?.sentAt || '',
        sentKey: sent?.key || '',
      };
    });
    const pendingRows = allRows.filter((row) => !row.sent);
    const rows = includeSent ? allRows.slice(0, limit) : pendingRows.slice(0, limit);
    res.json({
      ok: true,
      from: startSql,
      to: endSql,
      lookbackDays,
      pendingCount: pendingRows.length,
      sentCount: Math.max(0, allRows.length - pendingRows.length),
      totalDaysWithEncaissement: allRows.length,
      rows,
    });
  } catch (error) {
    res.status(500).json({ ok: false, message: error?.message || 'Liste des encaissements non envoyés indisponible.' });
  }
});

app.get('/api/system/update/status', (_req, res) => {
  try {
    const preferred = resolvePreferredUpdateSource();
    const updateDir = preferred?.updatesDir || getUpdateDirRuntime();
    const manifestPath = String(preferred?.manifestPath || getUpdateManifestPath(updateDir)).trim();
    const progressPath = getUpdateProgressPath(updateDir);
    const manifest = preferred?.manifestResolved ? (readJsonFileSafe(manifestPath) || null) : null;
    res.json({
      ok: true,
      manifestPath,
      manifest: manifest || (preferred?.setupVersion ? {
        product: 'House Insight',
        version: preferred.setupVersion,
        setup_url: preferred?.setupPath ? path.basename(preferred.setupPath) : '',
        published_at: preferred?.progress?.completedAt || preferred?.progress?.updatedAt || '',
      } : null),
      updatesDir: updateDir,
      progressPath,
      source: preferred?.source || 'runtime',
      windows: process.platform === 'win32',
    });
  } catch (error) {
    res.status(500).json({ ok: false, message: error.message });
  }
});

app.get('/api/system/update/progress', (_req, res) => {
  try {
    let progress = readUpdateProgress();
    const status = String(progress?.status || '').toLowerCase();
    const step = String(progress?.step || '').toLowerCase();
    const runningLike = status === 'starting' || status === 'running';
    const ageMs = progress?.updatedAt ? (Date.now() - new Date(progress.updatedAt).getTime()) : 0;
    if (runningLike && Number.isFinite(ageMs) && ageMs > 0) {
      if (step === 'spawn' && ageMs > 25_000) {
        progress = writeUpdateProgress({
          status: 'running',
          step: 'waiting-admin',
          percent: Math.max(4, Number(progress.percent || 0)),
          message: 'Attente validation admin (UAC)...',
          error: '',
        });
      } else if (step === 'waiting-admin' && ageMs > 900_000) {
        progress = writeUpdateProgress({
          status: 'failed',
          step: 'waiting-admin-timeout',
          percent: Math.max(4, Number(progress.percent || 0)),
          message: 'Demande admin (UAC) non validee ou expiree apres 15 min. Relancez la mise a jour.',
          error: progress.error || 'Aucune progression detectee apres attente UAC.',
        });
      } else if (ageMs > 1_800_000) {
        progress = writeUpdateProgress({
          status: 'failed',
          step: 'stale-timeout',
          percent: Math.max(5, Number(progress.percent || 0)),
          message: 'Progression stale detectee. Relancez la mise a jour.',
          error: progress.error || 'Le processus update ne donne plus de nouvelles.',
        });
      }
    }
    res.json({
      ok: true,
      progressPath: getUpdateProgressPath(),
      progress,
    });
  } catch (error) {
    res.status(500).json({ ok: false, message: error.message });
  }
});

app.post('/api/system/update/setup', (req, res) => {
  try {
    if (process.platform !== 'win32') {
      res.status(400).json({ ok: false, message: 'Auto-update disponible uniquement sur Windows.' });
      return;
    }
    const prepared = prepareUpdateSetupAndManifest();
    if (!prepared?.setupPath) {
      const updateDir = getUpdateDirRuntime();
      res.status(404).json({
        ok: false,
        message: `Setup introuvable. Copiez "House Insight Setup X.Y.Z.exe" dans ${updateDir}.`,
        updatesDir: updateDir,
      });
      return;
    }

    let task = { ok: false, message: 'Tache non installee.' };
    const installTask = req.body?.installTask !== false;
    if (installTask) {
      const scriptPath = path.resolve(__dirname, '..', '..', 'scripts', 'install-update-task.ps1');
      if (fs.existsSync(scriptPath)) {
        const args = [
          '-NoProfile',
          '-ExecutionPolicy', 'Bypass',
          '-File', scriptPath,
          '-ManifestUrl', prepared.manifestPath || getUpdateManifestPath(prepared.updatesDir || getUpdateDirRuntime()),
          '-Schedule', 'Daily',
          '-At', '03:00',
        ];
        const out = spawnSync('powershell.exe', args, { windowsHide: true });
        const stderr = out.stderr ? String(out.stderr) : '';
        if (out.status === 0) {
          task = { ok: true, message: 'Tache planifiee installee.' };
        } else {
          task = { ok: false, message: stderr || 'Impossible d installer la tache planifiee (droits admin ?).' };
        }
      } else {
        task = { ok: false, message: `Script introuvable: ${scriptPath}` };
      }
    }

    res.json({
      ok: true,
      updatesDir: prepared.updatesDir || getUpdateDirRuntime(),
      manifestPath: prepared.manifestPath || getUpdateManifestPath(prepared.updatesDir || getUpdateDirRuntime()),
      setupPath: prepared.setupPath,
      version: prepared.version,
      task,
    });
  } catch (error) {
    res.status(500).json({ ok: false, message: error.message });
  }
});

app.post('/api/system/update/run', (req, res) => {
  try {
    if (process.platform !== 'win32') {
      res.status(400).json({ ok: false, message: 'Auto-update disponible uniquement sur Windows.' });
      return;
    }
    const preferred = resolvePreferredUpdateSource();
    const manifestPathRequested = String(req.body?.manifestPath || preferred?.manifestPath || getUpdateManifestPath()).trim();
    let manifestPath = resolveExistingManifestPath(manifestPathRequested);
    if (!manifestPath) {
      if (preferred?.source === 'build-progress' && String(preferred?.manifestPath || '').trim()) {
        manifestPath = String(preferred.manifestPath || '').trim();
      }
    }
    if (!manifestPath) {
      try {
        const prepared = prepareUpdateSetupAndManifest();
        manifestPath = prepared?.manifestPath || resolveExistingManifestPath(getUpdateManifestPath(prepared?.updatesDir || getUpdateDirRuntime()));
      } catch {}
    }
    if (!manifestPath) {
      res.status(404).json({ ok: false, message: `Manifest introuvable: ${manifestPathRequested}` });
      return;
    }
    const scriptPath = path.resolve(__dirname, '..', '..', 'scripts', 'update-hubmarketing-remote.ps1');
    if (!fs.existsSync(scriptPath)) {
      res.status(404).json({ ok: false, message: `Script introuvable: ${scriptPath}` });
      return;
    }
    const manifest = readJsonFileSafe(manifestPath) || {};
    const started = writeUpdateProgress({
      status: 'starting',
      percent: 2,
      step: 'init',
      message: 'Demarrage de la mise a jour...',
      error: '',
      setupVersion: String(manifest?.version || '').trim(),
      manifestPath,
      pid: null,
    });
    const args = [
      '-NoProfile',
      '-ExecutionPolicy', 'Bypass',
      '-File', scriptPath,
      '-ManifestUrl', manifestPath,
      '-StatusPath', getUpdateProgressPath(),
      '-Silent',
    ];
    if (req.body?.force === true || String(req.body?.force || '').toLowerCase() === 'true') {
      args.push('-Force');
    }
    const child = spawn('powershell.exe', args, {
      detached: true,
      windowsHide: false,
      stdio: 'ignore',
    });
    child.unref();
    const spawnProgress = writeUpdateProgress({
      ...started,
      status: 'running',
      percent: Math.max(3, Number(started?.percent || 2)),
      step: 'waiting-admin',
      message: 'Demande admin (UAC) envoyee...',
      pid: child?.pid || null,
    });
    // If no progress heartbeat arrives quickly, retry with a visible cmd/start launch.
    const spawnHeartbeatAt = String(spawnProgress?.updatedAt || '');
    setTimeout(() => {
      try {
        const current = readUpdateProgress();
        const isStillStuckOnSpawn = current.status === 'running'
          && (current.step === 'spawn' || current.step === 'waiting-admin')
          && String(current.updatedAt || '') === String(spawnHeartbeatAt);
        if (!isStillStuckOnSpawn) return;
        writeUpdateProgress({
          status: 'running',
          percent: 4,
          step: 'retry-visible',
          message: 'Relance visible de la demande admin...',
          error: '',
        });
        const cmdArgs = [
          '/c',
          'start',
          '""',
          'powershell.exe',
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          scriptPath,
          '-ManifestUrl',
          manifestPath,
          '-StatusPath',
          getUpdateProgressPath(),
          '-Silent',
        ];
        const retryChild = spawn('cmd.exe', cmdArgs, {
          detached: true,
          windowsHide: false,
          stdio: 'ignore',
        });
        retryChild.unref();
      } catch {
        // no-op: progress endpoint already exposes stuck/failed state.
      }
    }, 7000);
    res.json({ ok: true, manifestPath, progressPath: getUpdateProgressPath(), pid: child?.pid || null });
  } catch (error) {
    writeUpdateProgress({
      status: 'failed',
      step: 'init',
      message: 'Impossible de lancer la mise a jour.',
      error: error?.message || 'Erreur inconnue',
    });
    res.status(500).json({ ok: false, message: error.message });
  }
});

app.get('/api/sage/health', async (_req, res) => {
  try {
    const rows = await runQuery('SELECT @@SERVERNAME AS serverName, DB_NAME() AS databaseName');
    res.json({ ok: true, ...rows[0] });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'sage', message: error.message });
  }
});

app.get('/api/sage/taxes', async (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit || 2000), 5000);
    const skipCache = req.query.nocache === '1';
    const cacheKey = makeCacheKey('sage/taxes', req.originalUrl);
    const rows = await cachedFetch({
      key: cacheKey,
      ttlMs: CACHE_TTL_MS,
      skipCache,
      fetcher: async () => runQuery(`SELECT TOP (${limit}) * FROM ${TABLE_TAXES} ORDER BY TA_Code ASC`),
    });
    const map = {};
    const normalizeRate = (val) => {
      if (val === null || val === undefined) return 0;
      const raw = String(val);
      const pct = raw.match(/(\d+(?:[.,]\d+)?)\s*%/);
      if (pct && pct[1]) return normalizeTaxRate(pct[1]);
      const slash = raw.match(/\/\s*(\d+(?:[.,]\d+)?)\s*%?/);
      if (slash && slash[1]) return normalizeTaxRate(slash[1]);
      return normalizeTaxRate(parseNumber(raw));
    };
    (rows || []).forEach(r => {
      const codeRaw =
        r?.TA_Code ||
        r?.TA_CodeTaxe ||
        r?.TaxCode ||
        r?.Code ||
        r?.TA_No ||
        '';
      const code = String(codeRaw || '').trim().toUpperCase();
      if (!code) return;
      const rate = normalizeRate(r?.TA_Taux || r?.TA_Rate || r?.Rate || r?.TA_Tva || r?.Taux || r?.TAUX || r?.TA_TauxTva || r?.TA_TauxTVA || r?.TA_Taux1 || '');
      if (!rate) return;
      map[code] = rate;
      const noLead = code.replace(/^0+/, '');
      if (noLead && !map[noLead]) map[noLead] = rate;
      const digits = code.replace(/[^0-9]/g, '');
      if (digits && !map[digits]) map[digits] = rate;
      const codeNum = String(r?.TA_No || '').trim();
      if (codeNum && !map[codeNum]) map[codeNum] = rate;
    });
    res.json({ ok: true, count: Object.keys(map).length, map, rows });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'sage', message: error.message, map: {} });
  }
});

app.get('/api/labels/products/search', async (req, res) => {
  try {
    const qRaw = String(req.query.q || req.query.query || '').trim();
    const qNorm = normalizeLabelRef(qRaw);
    const limit = Math.max(1, Math.min(Number(req.query.limit || 12), 100));
    if (!qNorm || qNorm.length < 2) {
      return res.json({ ok: true, count: 0, rows: [] });
    }

    if (isSageConnectorEnabled()) {
      try {
        const remote = await fetchSageConnectorJson(`/api/labels/products/search?q=${encodeURIComponent(qNorm)}&limit=${limit}`);
        if (remote?.ok && Array.isArray(remote?.rows)) {
          return res.json({
            ok: true,
            count: remote.rows.length,
            rows: remote.rows,
            source: 'remote-connector',
          });
        }
      } catch {}
      const remoteData = await fetchSageConnectorJson('/api/sage/products?limit=12000&nocache=1');
      const rows = Array.isArray(remoteData?.rows) ? remoteData.rows : [];
      const filtered = rows.filter((row) => {
        const ref = normalizeLabelRef(readLabelField(row, ['AR_Ref', 'AR_Reference', 'Reference', 'Ref', 'ref']));
        const design = normalizeLabelRef(readLabelField(row, ['AR_Design', 'Designation', 'design', 'name']));
        return ref.includes(qNorm) || design.includes(qNorm);
      });
      const outRows = buildLabelSearchPreviewRows(filtered, limit);
      return res.json({
        ok: true,
        count: outRows.length,
        rows: outRows,
        source: 'remote-connector-fallback',
      });
    }

    const whereSql = `
      (
        UPPER(LTRIM(RTRIM(CAST(p.AR_Ref AS NVARCHAR(120))))) LIKE @q
        OR UPPER(LTRIM(RTRIM(CAST(p.AR_Design AS NVARCHAR(255))))) LIKE @q
        OR ${SAGE_BARCODE_MATCH_SQL}
      )
    `;
    const like = `%${qNorm}%`;
    const rowsRaw = await runQuery(
      buildSageProductsQuery({ limit: Math.max(100, limit * 5), orderBy: 'AR_Ref ASC', whereSql }),
      { q: like, code: await canonicalScanCode(String(qNorm || '').trim().toUpperCase().slice(0, 64), runQuery) }
    );
    const rows = await enrichSageProductsWithFamilyLabels(rowsRaw || []);
    const outRows = buildLabelSearchPreviewRows(rows, limit);
    return res.json({ ok: true, count: outRows.length, rows: outRows, source: 'local-sql' });
  } catch (error) {
    return res.status(500).json({ ok: false, source: 'labels', message: error.message || 'Recherche impossible.' });
  }
});

app.get('/api/labels/product/:ref', async (req, res) => {
  try {
    const ref = normalizeLabelRef(req.params?.ref || '');
    if (!ref) {
      return res.status(400).json({ ok: false, source: 'labels', message: 'Référence article requise.' });
    }

    if (isSageConnectorEnabled()) {
      try {
        const remote = await fetchSageConnectorJson(`/api/labels/product/${encodeURIComponent(ref)}`);
        if (remote?.ok && remote?.product) {
          return res.json({ ...remote, source: 'remote-connector' });
        }
      } catch {}

      const remoteData = await fetchSageConnectorJson('/api/sage/products?limit=25000&nocache=1');
      const rows = Array.isArray(remoteData?.rows) ? remoteData.rows : [];
      const targetRow = rows.find((row) => (
        normalizeLabelRef(readLabelField(row, ['AR_Ref', 'AR_Reference', 'Reference', 'Ref', 'ref'])) === ref
      ));
      if (!targetRow) {
        return res.status(404).json({ ok: false, source: 'labels', message: `Référence ${ref} introuvable dans Sage.` });
      }
      const baseProduct = normalizeLabelProductPayload(targetRow, ref);
      const product = await enrichLabelProductWithPrestaUrl(baseProduct);
      return res.json({
        ok: true,
        source: 'remote-connector-fallback',
        product: { ...product, stockQty: null },
      });
    }

    const rowsRaw = await runQuery(
      buildSageProductsQuery({
        limit: 5,
        orderBy: 'AR_Ref ASC',
        whereSql: `UPPER(LTRIM(RTRIM(CAST(p.AR_Ref AS NVARCHAR(120))))) = @ref`,
      }),
      { ref }
    );
    const rows = await enrichSageProductsWithFamilyLabels(rowsRaw || []);
    const row = Array.isArray(rows) ? rows[0] : null;
    if (!row) {
      return res.status(404).json({ ok: false, source: 'labels', message: `Référence ${ref} introuvable dans Sage.` });
    }
    let stockQty = 0;
    try {
      const stockRows = await runQuery(`
        SELECT *
        FROM ${TABLE_STOCK}
        WHERE UPPER(LTRIM(RTRIM(CAST(AR_Ref AS NVARCHAR(120))))) = @ref
      `, { ref });
      stockQty = sumLabelStockQty(stockRows || []);
    } catch {
      stockQty = 0;
    }
    const baseProduct = normalizeLabelProductPayload(row, ref);
    const product = await enrichLabelProductWithPrestaUrl(baseProduct);
    return res.json({
      ok: true,
      source: 'local-sql',
      product: { ...product, stockQty },
    });
  } catch (error) {
    return res.status(500).json({ ok: false, source: 'labels', message: error.message || 'Lecture article impossible.' });
  }
});

app.get('/api/sage/products', async (req, res) => {
  try {
    // Fetch a larger slice by default so high references are included without needing a custom limit.
    const limit = Math.min(Number(req.query.limit || 20000), 50000);
    const skipCache = req.query.nocache === '1';
    const cacheKey = makeCacheKey('sage/products', req.originalUrl);
    const offlineKey = `sage/products?limit=${limit}`;
    const result = await fetchWithOffline({
      runtimeCacheKey: cacheKey,
      offlineKey,
      ttlMs: CACHE_TTL_MS,
      skipCache,
      fetcher: () => runQuery(buildSageProductsQuery({ limit, orderBy: 'AR_Ref DESC' })),
    });
    const rowsRaw = result.value || [];
    const rows = await enrichSageProductsWithFamilyLabels(rowsRaw);
    res.json({ ok: true, count: rows.length, rows, fromOffline: result.fromOffline, offlineUpdatedAt: result.offlineUpdatedAt || null });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'sage', message: error.message });
  }
});

// Code scanné → référence article : référence, code-barres de la fiche (Paramètres › Logistique),
// code-barres fournisseur ou code-barres d'un coloris (énuméré de gamme).
const SAGE_BARCODE_MATCH_SQL = `(
  UPPER(LTRIM(RTRIM(CAST(p.AR_CodeBarre AS NVARCHAR(64))))) = @code
  OR EXISTS (SELECT 1 FROM F_ARTFOURNISS af2 WHERE af2.AR_Ref = p.AR_Ref AND UPPER(LTRIM(RTRIM(CAST(af2.AF_CodeBarre AS NVARCHAR(64))))) = @code)
  OR EXISTS (SELECT 1 FROM F_ARTENUMREF en2 WHERE en2.AR_Ref = p.AR_Ref AND UPPER(LTRIM(RTRIM(CAST(en2.AE_CodeBarre AS NVARCHAR(64))))) = @code)
)`;
app.get('/api/sage/resolve-code', async (req, res) => {
  try {
    const code = String(req.query.code || '').trim().toUpperCase().slice(0, 64);
    if (!code) return res.status(400).json({ ok: false, message: 'Code manquant.' });
    if (isSageConnectorEnabled()) return res.status(404).json({ ok: false, message: 'Résolution des codes-barres indisponible via le connecteur distant.' });
    // Carton (GTIN-14) ou UPC/EAN avec 0 en tête : on cherche l'équivalent connu de Sage.
    {
      const candidate = await canonicalScanCode(code, runQuery);
      const rows = await runQuery(`
        SELECT TOP 1 UPPER(LTRIM(RTRIM(CAST(p.AR_Ref AS NVARCHAR(64))))) AS ref,
          LTRIM(RTRIM(CAST(p.AR_Design AS NVARCHAR(255)))) AS name
        FROM ${TABLE_PRODUCTS} p
        WHERE UPPER(LTRIM(RTRIM(CAST(p.AR_Ref AS NVARCHAR(64))))) = @code OR ${SAGE_BARCODE_MATCH_SQL}
        ORDER BY CASE WHEN UPPER(LTRIM(RTRIM(CAST(p.AR_Ref AS NVARCHAR(64))))) = @code THEN 0 ELSE 1 END, ISNULL(p.AR_Sommeil, 0)`, { code: candidate });
      const row = rows?.[0];
      if (row) return res.json({ ok: true, code, matchedCode: candidate, ref: row.ref, name: row.name });
    }
    return res.status(404).json({ ok: false, message: `Aucun article Sage pour le code ${code}.` });
  } catch (error) {
    return res.status(500).json({ ok: false, source: 'sage', message: error.message });
  }
});

app.get('/api/sage/stock', async (req, res) => {
  try {
    // Stock is critical: pull a wide window by default and sort by descending ref to cover recent articles.
    const limit = Math.min(Number(req.query.limit || 100000), 100000);
    const skipCache = req.query.nocache === '1';
    const cacheKey = makeCacheKey('sage/stock', req.originalUrl);
    const offlineKey = `sage/stock?limit=${limit}`;
    const result = await fetchWithOffline({
      runtimeCacheKey: cacheKey,
      offlineKey,
      ttlMs: CACHE_TTL_MS,
      skipCache,
      fetcher: () => runQuery(`SELECT TOP (${limit}) * FROM ${TABLE_STOCK} ORDER BY AR_Ref DESC`),
    });
    const rows = await enrichSageStockWithDepotLabels(result.value || []);
    res.json({ ok: true, count: rows.length, rows, fromOffline: result.fromOffline, offlineUpdatedAt: result.offlineUpdatedAt || null });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'sage', message: error.message });
  }
});

// Déclinaisons "Gamme" natives Sage (ex: couleur) pour une ou plusieurs références.
// Distinct des déclinaisons taille, qui n'existent pas nativement dans Sage (références séparées).
app.get('/api/sage/article-colors', async (req, res) => {
  try {
    const refsRaw = String(req.query.refs || '').split(',').map((r) => r.trim()).filter(Boolean);
    const refs = [...new Set(refsRaw)].slice(0, 200);
    if (!refs.length) return res.json({ ok: true, byRef: {} });

    const sqlDriver = await getSqlDriver();
    const poolConn = await getPool();
    const reqSql = poolConn.request();
    const whereParts = refs.map((ref, idx) => {
      const key = `ref${idx}`;
      reqSql.input(key, sqlDriver.VarChar(120), ref);
      return `@${key}`;
    });
    const result = await reqSql.query(`
      SELECT
        ag.AR_Ref AS ref,
        ag.AG_No AS colorCode,
        LTRIM(RTRIM(CAST(ag.EG_Enumere AS NVARCHAR(255)))) AS colorLabel,
        ISNULL(SUM(gs.GS_QteSto), 0) AS qty,
        ISNULL(SUM(gs.GS_MontSto), 0) AS value,
        MAX(v.AE_CodeBarre) AS barcode
      FROM ${quoteSqlIdent(TABLE_ARTGAMME)} ag
      LEFT JOIN ${quoteSqlIdent(TABLE_GAMSTOCK)} gs ON gs.AR_Ref = ag.AR_Ref AND gs.AG_No1 = ag.AG_No
      LEFT JOIN ${quoteSqlIdent(VIEW_ARTGAMME_DETAILS)} v ON v.AR_Ref = ag.AR_Ref AND v.EG_Enumere = ag.EG_Enumere
      WHERE ag.AR_Ref IN (${whereParts.join(',')})
      GROUP BY ag.AR_Ref, ag.AG_No, ag.EG_Enumere
      ORDER BY ag.AR_Ref, ag.EG_Enumere
    `);
    const byRef = {};
    (result?.recordset || []).forEach((row) => {
      const ref = String(row?.ref || '').trim();
      if (!ref) return;
      if (!byRef[ref]) byRef[ref] = [];
      byRef[ref].push({
        colorCode: Number(row?.colorCode || 0),
        colorLabel: String(row?.colorLabel || '').trim(),
        qty: Math.max(0, Number(row?.qty || 0)),
        value: Math.max(0, Number(row?.value || 0)),
        barcode: String(row?.barcode || '').trim(),
      });
    });
    res.json({ ok: true, byRef });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'sage', message: error.message });
  }
});

app.post('/api/sage/bulk-update-prices', async (req, res) => {
  try {
    const inputRows = Array.isArray(req.body?.updates) ? req.body.updates : [];
    if (!inputRows.length) {
      return res.status(400).json({ ok: false, source: 'sage', message: 'Aucune ligne prix a traiter.' });
    }
    if (inputRows.length > 5000) {
      return res.status(400).json({ ok: false, source: 'sage', message: 'Fichier trop volumineux (max 5000 lignes).' });
    }

    const sqlDriver = await getSqlDriver();
    const poolConn = await getPool();
    const normalizedRows = inputRows.map((row, idx) => ({
      sheet: String(row?.sheet || ''),
      rowNumber: Number(row?.rowNumber || idx + 2),
      ref: normalizeLabelRef(row?.ref || ''),
      designation: String(row?.designation || '').trim(),
      newPriceHt: Number(parseNumber(row?.newPriceHt || row?.priceHt || row?.price || 0).toFixed(6)),
    }));

    const refs = [...new Set(normalizedRows.map((row) => row.ref).filter(Boolean))];
    const existingByRef = new Map();
    const chunkSize = 900;
    for (let offset = 0; offset < refs.length; offset += chunkSize) {
      const chunk = refs.slice(offset, offset + chunkSize);
      if (!chunk.length) continue;
      const reqSql = poolConn.request();
      const whereParts = chunk.map((ref, idx) => {
        const key = `ref${offset + idx}`;
        reqSql.input(key, sqlDriver.VarChar(120), ref);
        return `@${key}`;
      });
      const result = await reqSql.query(`
        SELECT
          UPPER(LTRIM(RTRIM(CAST(AR_Ref AS NVARCHAR(120))))) AS ref,
          LTRIM(RTRIM(CAST(AR_Design AS NVARCHAR(255)))) AS designation,
          TRY_CONVERT(decimal(24,6), AR_PrixVen) AS oldPriceHt
        FROM ${TABLE_PRODUCTS}
        WHERE UPPER(LTRIM(RTRIM(CAST(AR_Ref AS NVARCHAR(120))))) IN (${whereParts.join(',')})
      `);
      (result?.recordset || []).forEach((row) => {
        const ref = normalizeLabelRef(row?.ref || '');
        if (!ref) return;
        existingByRef.set(ref, {
          designation: String(row?.designation || '').trim(),
          oldPriceHt: Number(row?.oldPriceHt || 0),
        });
      });
    }

    const seenRefs = new Set();
    const reportRows = [];
    const executableRows = [];
    normalizedRows.forEach((row) => {
      const existing = row.ref ? existingByRef.get(row.ref) : null;
      const base = {
        sheet: row.sheet,
        rowNumber: row.rowNumber,
        ref: row.ref,
        designation: String(existing?.designation || row.designation || '').trim(),
        oldPriceHt: Number(existing?.oldPriceHt || 0),
        newPriceHt: row.newPriceHt,
        status: 'pending',
        message: '',
      };
      if (!row.ref) {
        reportRows.push({ ...base, status: 'invalid_ref', message: 'Reference vide.' });
        return;
      }
      if (!(row.newPriceHt > 0)) {
        reportRows.push({ ...base, status: 'invalid_price', message: 'Nouveau prix HT invalide.' });
        return;
      }
      if (seenRefs.has(row.ref)) {
        reportRows.push({ ...base, status: 'duplicate_ref', message: 'Reference dupliquee dans le fichier.' });
        return;
      }
      seenRefs.add(row.ref);
      if (!existing) {
        reportRows.push({ ...base, status: 'not_found', message: 'Reference introuvable dans Sage.' });
        return;
      }
      if (Math.abs(Number(existing.oldPriceHt || 0) - row.newPriceHt) < 0.000001) {
        reportRows.push({ ...base, status: 'unchanged', message: 'Prix deja identique dans Sage.' });
        return;
      }
      executableRows.push(base);
    });

    if (executableRows.length) {
      const tx = new sqlDriver.Transaction(poolConn);
      await tx.begin();
      try {
        for (const row of executableRows) {
          const reqSql = tx.request();
          reqSql.input('ref', sqlDriver.VarChar(120), row.ref);
          reqSql.input('priceHt', sqlDriver.Decimal(24, 6), row.newPriceHt);
          await reqSql.query(`
            UPDATE ${TABLE_PRODUCTS}
            SET AR_PrixVen = @priceHt
            WHERE UPPER(LTRIM(RTRIM(CAST(AR_Ref AS NVARCHAR(120))))) = @ref
          `);
          reportRows.push({ ...row, status: 'updated', message: 'Prix mis a jour.' });
        }
        await tx.commit();
      } catch (error) {
        try { await tx.rollback(); } catch {}
        executableRows.forEach((row) => {
          reportRows.push({ ...row, status: 'failed', message: String(error?.message || 'Mise a jour SQL impossible.') });
        });
      }
    }

    reportRows.sort((a, b) => {
      const aRow = Number(a?.rowNumber || 0);
      const bRow = Number(b?.rowNumber || 0);
      if (aRow !== bRow) return aRow - bRow;
      return String(a?.ref || '').localeCompare(String(b?.ref || ''));
    });

    const summary = reportRows.reduce((acc, row) => {
      acc.total += 1;
      if (row.status === 'updated') acc.updated += 1;
      else if (row.status === 'unchanged') acc.unchanged += 1;
      else if (row.status === 'not_found') acc.notFound += 1;
      else if (row.status === 'duplicate_ref') acc.duplicates += 1;
      else if (row.status === 'failed') acc.failed += 1;
      else acc.invalid += 1;
      return acc;
    }, { total: 0, updated: 0, unchanged: 0, notFound: 0, invalid: 0, duplicates: 0, failed: 0 });

    return res.json({ ok: true, source: 'sage', summary, rows: reportRows });
  } catch (error) {
    return res.status(500).json({ ok: false, source: 'sage', message: error?.message || 'Mise a jour prix Sage impossible.' });
  }
});

app.post('/api/sage/first-arrivals', async (req, res) => {
  try {
    const refsInput = Array.isArray(req.body?.refs) ? req.body.refs : [];
    const limit = Math.min(Math.max(1, Number(req.body?.limit || refsInput.length || 12000)), 20000);
    const refs = [...new Set(
      refsInput
        .map((value) => String(value || '').trim().toUpperCase())
        .filter(Boolean)
    )].slice(0, limit);
    if (!refs.length) {
      return res.status(400).json({ ok: false, source: 'sage', message: 'Aucune référence fournie.' });
    }

    const skipCache = req.query.nocache === '1' || req.body?.nocache === 1 || req.body?.nocache === '1';
    // Arrivée = ligne qui fait réellement entrer du stock (DL_MvtStock = 1) :
    // réception / facture achat (domaine 1) ou mouvement d'entrée (2/20).
    // Les bons de commande (1/12, DL_MvtStock = 0) ne sont pas des arrivées.
    // À défaut, le premier transfert reçu (2/23) prouve la présence physique.
    const docTypes = [13, 16, 17, 20];
    const refsHash = createHash('sha1').update(refs.join('|')).digest('hex').slice(0, 24);
    const cacheKey = makeCacheKey('sage/first-arrivals', `stock-in-v2|${refs.length}|${refsHash}`);

    const payload = await cachedFetch({
      key: cacheKey,
      ttlMs: CACHE_TTL_SHORT_MS,
      skipCache,
      fetcher: async () => {
        const chunkSize = 1200;
        const allRows = [];
        for (let i = 0; i < refs.length; i += chunkSize) {
          const chunk = refs.slice(i, i + chunkSize);
          if (!chunk.length) continue;
          const inClause = chunk.map((ref) => `'${ref.replace(/'/g, "''")}'`).join(',');
          // Basculé sur HOUSE_REPORTING (synchro ~60s) — voir /api/sage/promotions.
          const rows = await runReportingQuery(`
            SELECT
              x.ref,
              COALESCE(MIN(CASE WHEN x.kind = 'in' THEN x.d END), MIN(CASE WHEN x.kind = 'xfer' THEN x.d END)) AS firstArrivalDate,
              COALESCE(MAX(CASE WHEN x.kind = 'in' THEN x.d END), MIN(CASE WHEN x.kind = 'xfer' THEN x.d END)) AS lastArrivalDate,
              SUM(CASE WHEN x.kind = 'in' THEN 1 ELSE 0 END) AS lines
            FROM (
              SELECT
                UPPER(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64))))) AS ref,
                CASE
                  WHEN TRY_CONVERT(int, l.DO_Domaine) = 1
                    OR (TRY_CONVERT(int, l.DO_Domaine) = 2 AND TRY_CONVERT(int, l.DO_Type) = 20) THEN 'in'
                  ELSE 'xfer'
                END AS kind,
                COALESCE(
                  NULLIF(TRY_CONVERT(datetime, l.DL_DateBL), '1753-01-01'),
                  NULLIF(TRY_CONVERT(datetime, l.DO_Date), '1753-01-01')
                ) AS d
              FROM ${TABLE_SALES_LINES} l
              WHERE TRY_CONVERT(int, l.DL_MvtStock) = 1
                AND (
                  TRY_CONVERT(int, l.DO_Domaine) = 1
                  OR (TRY_CONVERT(int, l.DO_Domaine) = 2 AND TRY_CONVERT(int, l.DO_Type) IN (20, 23))
                )
                AND TRY_CONVERT(float, l.DL_Qte) > 0
                AND ISNULL(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64)))), '') <> ''
                AND UPPER(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64))))) IN (${inClause})
            ) x
            WHERE x.d IS NOT NULL
            GROUP BY x.ref
          `);
          allRows.push(...(Array.isArray(rows) ? rows : []));
        }

        const byRef = new Map();
        (allRows || []).forEach((row) => {
          const ref = String(row?.ref || '').trim().toUpperCase();
          if (!ref) return;
          const firstArrivalDate = toIsoDateOnly(row?.firstArrivalDate || '');
          const lastArrivalDate = toIsoDateOnly(row?.lastArrivalDate || '');
          const incoming = {
            ref,
            firstArrivalDate,
            lastArrivalDate,
            lines: (() => {
              const n = Number(row?.lines || 0);
              return Number.isFinite(n) ? Math.max(0, n) : 0;
            })(),
          };
          const existing = byRef.get(ref);
          if (!existing) {
            byRef.set(ref, incoming);
            return;
          }
          if (incoming.firstArrivalDate && (!existing.firstArrivalDate || incoming.firstArrivalDate < existing.firstArrivalDate)) {
            existing.firstArrivalDate = incoming.firstArrivalDate;
          }
          if (incoming.lastArrivalDate && (!existing.lastArrivalDate || incoming.lastArrivalDate > existing.lastArrivalDate)) {
            existing.lastArrivalDate = incoming.lastArrivalDate;
          }
          existing.lines += incoming.lines;
          byRef.set(ref, existing);
        });

        const rows = [...byRef.values()]
          .sort((a, b) => String(a.ref || '').localeCompare(String(b.ref || '')));
        const map = {};
        const lastMap = {};
        rows.forEach((row) => {
          if (row?.ref && row?.firstArrivalDate) map[row.ref] = row.firstArrivalDate;
          if (row?.ref && row?.lastArrivalDate) lastMap[row.ref] = row.lastArrivalDate;
        });
        return { rows, map, lastMap };
      },
    });

    return res.json({
      ok: true,
      source: 'sage',
      count: refs.length,
      matched: Array.isArray(payload?.rows) ? payload.rows.length : 0,
      docTypes,
      rows: Array.isArray(payload?.rows) ? payload.rows : [],
      map: payload?.map && typeof payload.map === 'object' ? payload.map : {},
      lastMap: payload?.lastMap && typeof payload.lastMap === 'object' ? payload.lastMap : {},
    });
  } catch (error) {
    return res.status(500).json({ ok: false, source: 'sage', message: error.message });
  }
});

app.get('/api/sage/sales', async (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit || 20000), 200000);
    const months = Math.max(1, Math.min(Number(req.query.months || SALES_MONTHS_DEFAULT), 60));
    const skipCache = req.query.nocache === '1';
    const cacheKey = makeCacheKey('sage/sales', req.originalUrl);
    const rows = await cachedFetch({
      key: cacheKey,
      ttlMs: CACHE_TTL_SHORT_MS,
      skipCache,
      // Basculé sur HOUSE_REPORTING (synchro ~60s) — voir /api/sage/promotions.
      fetcher: () => runReportingQuery(`
        SELECT TOP (${limit}) *
        FROM ${TABLE_SALES_LINES}
        WHERE ISNULL(LTRIM(RTRIM(CAST(AR_Ref AS NVARCHAR(64)))), '') <> ''
          AND TRY_CONVERT(datetime, ${SAGE_SALES_DATE_SQL}) >= DATEADD(month, -${months}, GETDATE())
          AND ${SAGE_SALES_FILTER}
        ORDER BY TRY_CONVERT(datetime, ${SAGE_SALES_DATE_SQL}) DESC, DL_No DESC
      `),
    });
    res.json({ ok: true, count: rows.length, rows });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'sage', message: error.message });
  }
});

app.get('/api/sage/purchase-orders-open', async (req, res) => {
  try {
    const limit = Math.min(Math.max(20, Number(req.query.limit || 400)), 3000);
    const months = Math.min(Math.max(1, Number(req.query.months || 18)), 120);
    const skipCache = req.query.nocache === '1';
    const includeLines = !['0', 'false', 'no', 'off'].includes(String(req.query.includeLines ?? '1').trim().toLowerCase());
    const docTypes = [...new Set(
      ([
        ...(SAGE_PURCHASE_WORKFLOW_DOC_TYPES.length ? SAGE_PURCHASE_WORKFLOW_DOC_TYPES : [12, 13, 16, 17]),
      ])
        .map(v => Number(v))
        .filter(v => Number.isFinite(v))
        .map(v => Math.trunc(v))
    )];
    const docTypesSql = docTypes.length ? docTypes.join(',') : '12';
    const fromDateObj = new Date();
    fromDateObj.setMonth(fromDateObj.getMonth() - months);
    const fromDate = toIsoDateOnly(fromDateObj) || '1900-01-01';
    const cacheKey = makeCacheKey('sage/purchase-orders-open', `${fromDate}|${limit}|${docTypesSql}|${includeLines ? 1 : 0}`);
    const payload = await cachedFetch({
      key: cacheKey,
      ttlMs: CACHE_TTL_SHORT_MS,
      skipCache,
      fetcher: async () => {
        // Basculé sur HOUSE_REPORTING (synchro ~60s) — voir /api/sage/promotions.
        const rows = await runReportingQuery(`
          SELECT
            UPPER(LTRIM(RTRIM(CAST(l.DO_Piece AS NVARCHAR(64))))) AS piece,
            TRY_CONVERT(int, l.DO_Type) AS docType,
            TRY_CONVERT(datetime, l.DO_Date) AS docDate,
            NULLIF(LTRIM(RTRIM(CAST(l.DO_Ref AS NVARCHAR(255)))), '') AS docRef,
            TRY_CONVERT(datetime, h.DO_DateLivr) AS headerDeliveryDate,
            TRY_CONVERT(datetime, h.DO_DateLivrRealisee) AS headerDeliveryDoneDate,
            TRY_CONVERT(datetime, h.DO_DateExpedition) AS headerShipDate,
            UPPER(LTRIM(RTRIM(CAST(l.CT_Num AS NVARCHAR(64))))) AS supplierCode,
            NULLIF(LTRIM(RTRIM(CAST(ct.CT_Intitule AS NVARCHAR(255)))), '') AS supplierName,
            UPPER(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64))))) AS ref,
            COALESCE(
              NULLIF(LTRIM(RTRIM(CAST(l.DL_Design AS NVARCHAR(255)))), ''),
              NULLIF(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(255)))), '')
            ) AS designation,
            TRY_CONVERT(float, l.DL_Qte) AS qty,
            TRY_CONVERT(float, l.DL_QteBC) AS qtyBc,
            TRY_CONVERT(float, l.DL_QteBL) AS qtyBl,
            TRY_CONVERT(float, h.DO_TotalHT) AS invoiceHeaderHt,
            TRY_CONVERT(float, l.DL_MontantHT) AS lineAmountHt,
            TRY_CONVERT(float, l.DL_PrixUnitaire) AS unitPriceHt,
            TRY_CONVERT(datetime, l.DL_DateBC) AS lineBcDate,
            TRY_CONVERT(datetime, l.DL_DatePL) AS linePlDate,
            TRY_CONVERT(datetime, l.DL_DateBL) AS lineBlDate,
            NULLIF(LTRIM(RTRIM(CAST(l.DL_PieceBC AS NVARCHAR(64)))), '') AS pieceBc,
            NULLIF(LTRIM(RTRIM(CAST(l.DL_PieceBL AS NVARCHAR(64)))), '') AS pieceBl
          FROM ${TABLE_SALES_LINES} l
          LEFT JOIN ${TABLE_SUPPLIERS} ct
            ON ct.CT_Num = l.CT_Num
          LEFT JOIN ${TABLE_DOC_HEADERS} h
            ON h.DO_Domaine = l.DO_Domaine
            AND h.DO_Type = l.DO_Type
            AND h.DO_Piece = l.DO_Piece
          WHERE TRY_CONVERT(int, l.DO_Domaine) = 1
            AND TRY_CONVERT(int, l.DO_Type) IN (${docTypesSql})
            AND TRY_CONVERT(date, l.DO_Date) >= TRY_CONVERT(date, @fromDate, 23)
            AND ISNULL(LTRIM(RTRIM(CAST(l.DO_Piece AS NVARCHAR(64)))), '') <> ''
          ORDER BY TRY_CONVERT(datetime, l.DO_Date) DESC, TRY_CONVERT(int, l.DL_No) DESC
        `, { fromDate });

        const toNum = (value) => {
          const n = Number(value || 0);
          return Number.isFinite(n) ? n : 0;
        };
        const docsMap = new Map();
        const cleanText = (value = '') => String(value || '').trim();
        (rows || []).forEach((row) => {
          const piece = cleanText(row?.piece).toUpperCase();
          const supplierCode = cleanText(row?.supplierCode).toUpperCase();
          if (!piece) return;
          const docType = toDocTypeInt(row?.docType) ?? (docTypes[0] ?? 12);
          const docTypeMeta = resolvePurchaseWorkflowTypeMeta(docType);
          const qty = Math.max(0, toNum(row?.qty));
          const qtyBc = Math.max(0, toNum(row?.qtyBc));
          const qtyBl = Math.max(0, toNum(row?.qtyBl));
          const qtyOrdered = qtyBc > 0 ? qtyBc : qty;
          const qtyRemaining = Math.max(0, qtyOrdered - qtyBl);
          const blPiece = cleanText(row?.pieceBl);
          const blDateIso = toIsoDateOnly(row?.lineBlDate || null);
          const hasBlDate = !!blDateIso && blDateIso > '1900-01-01';
          const hasBlPiece = !!blPiece;
          const headerDeliveryDoneIso = toIsoDateOnly(row?.headerDeliveryDoneDate || null);
          const headerDeliveryIso = toIsoDateOnly(row?.headerDeliveryDate || null);
          const headerShipIso = toIsoDateOnly(row?.headerShipDate || null);
          const headerDeliveryDoneDate = (headerDeliveryDoneIso && headerDeliveryDoneIso > '1900-01-01') ? row?.headerDeliveryDoneDate : null;
          const headerDeliveryDate = (headerDeliveryIso && headerDeliveryIso > '1900-01-01') ? row?.headerDeliveryDate : null;
          const headerShipDate = (headerShipIso && headerShipIso > '1900-01-01') ? row?.headerShipDate : null;
          const noDeliveryMarker = !hasBlDate && !hasBlPiece;
          const qtyOpen = docTypeMeta.key === 'purchase_order'
            ? (qtyRemaining > 0 ? qtyRemaining : (noDeliveryMarker ? qtyOrdered : 0))
            : Math.max(0, qtyBl || qtyOrdered || qty);
          if (qtyOpen <= 0 && Math.max(0, toNum(row?.lineAmountHt || 0)) <= 0) return;

          const lineAmountHtRaw = Math.max(0, toNum(row?.lineAmountHt));
          const unitPriceHt = Math.max(0, toNum(row?.unitPriceHt));
          let amountOpenHt = 0;
          if (docTypeMeta.key !== 'purchase_order') {
            amountOpenHt = lineAmountHtRaw > 0
              ? lineAmountHtRaw
              : (unitPriceHt > 0 ? unitPriceHt * qtyOpen : 0);
          } else if (lineAmountHtRaw > 0 && qtyOrdered > 0) {
            amountOpenHt = lineAmountHtRaw * (qtyOpen / qtyOrdered);
          } else if (unitPriceHt > 0) {
            amountOpenHt = unitPriceHt * qtyOpen;
          } else {
            amountOpenHt = lineAmountHtRaw;
          }

          const key = `${supplierCode || 'N/A'}::${docType}::${piece}`;
          const current = docsMap.get(key) || {
            piece,
            docType,
            docTypeLabel: docTypeMeta.label,
            docDate: row?.docDate || null,
            docRef: cleanText(row?.docRef),
            supplierCode: supplierCode || 'N/A',
            supplierName: cleanText(row?.supplierName) || supplierCode || 'Fournisseur',
            linesOpen: 0,
            qtyOpen: 0,
            amountOpenHt: 0,
            refsSet: new Set(),
            lines: includeLines ? [] : null,
            firstBcDate: null,
            firstPlDate: null,
            lastPlDate: null,
            lastBlDate: null,
            headerDeliveryDate: null,
            headerDeliveryDoneDate: null,
            headerShipDate: null,
          };

          if (!current.docDate || new Date(row?.docDate || 0).getTime() > new Date(current.docDate || 0).getTime()) {
            current.docDate = row?.docDate || current.docDate;
          }
          const ref = cleanText(row?.ref).toUpperCase();
          if (ref) current.refsSet.add(ref);
          const bcDate = row?.lineBcDate || null;
          const plDate = row?.linePlDate || null;
          const blDate = row?.lineBlDate || null;
          if (bcDate && (!current.firstBcDate || new Date(bcDate).getTime() < new Date(current.firstBcDate).getTime())) {
            current.firstBcDate = bcDate;
          }
          const plIso = toIsoDateOnly(plDate);
          if (plIso && plIso > '1900-01-01') {
            if (!current.firstPlDate || new Date(plDate).getTime() < new Date(current.firstPlDate).getTime()) {
              current.firstPlDate = plDate;
            }
            if (!current.lastPlDate || new Date(plDate).getTime() > new Date(current.lastPlDate).getTime()) {
              current.lastPlDate = plDate;
            }
          }
          const blIso = toIsoDateOnly(blDate);
          if (blIso && blIso > '1900-01-01') {
            if (!current.lastBlDate || new Date(blDate).getTime() > new Date(current.lastBlDate).getTime()) {
              current.lastBlDate = blDate;
            }
          }
          if (headerDeliveryDate && !current.headerDeliveryDate) current.headerDeliveryDate = headerDeliveryDate;
          if (headerDeliveryDoneDate && !current.headerDeliveryDoneDate) current.headerDeliveryDoneDate = headerDeliveryDoneDate;
          if (headerShipDate && !current.headerShipDate) current.headerShipDate = headerShipDate;
          const deliveryDate = (blIso && blIso > '1900-01-01')
            ? blDate
            : (
              (plIso && plIso > '1900-01-01')
                ? plDate
                : (headerDeliveryDoneDate || headerDeliveryDate || headerShipDate || null)
            );
          current.linesOpen += 1;
          current.qtyOpen += qtyOpen;
          const invoiceHt = row?.invoiceHeaderHt;
          if (docTypeMeta.key === 'purchase_invoice' && Number.isFinite(invoiceHt)) {
            current.amountOpenHt = invoiceHt;
          } else {
            current.amountOpenHt += amountOpenHt;
          }
          if (includeLines && Array.isArray(current.lines)) {
            current.lines.push({
              ref: ref || 'N/A',
              designation: cleanText(row?.designation) || ref || 'Article',
              qtyOrdered,
              qtyDelivered: qtyBl,
              qtyOpen,
              unitPriceHt,
              amountOpenHt,
              bcDate,
              plDate,
              blDate: hasBlDate ? blDate : null,
              deliveryDate,
              pieceBc: cleanText(row?.pieceBc),
              pieceBl: hasBlPiece ? blPiece : '',
            });
          }
          docsMap.set(key, current);
        });

        const workflowDocTypes = [...new Set([
          ...SAGE_PURCHASE_WORKFLOW_DOC_TYPES,
        ].map(v => Number(v)).filter(v => Number.isFinite(v)).map(v => Math.trunc(v)))];
        const workflowTypesSql = workflowDocTypes.length ? workflowDocTypes.join(',') : '12';
        const workflowLookbackDateObj = new Date(`${fromDate}T00:00:00`);
        if (!Number.isNaN(workflowLookbackDateObj.getTime())) {
          workflowLookbackDateObj.setMonth(workflowLookbackDateObj.getMonth() - 6);
        }
        const workflowFromDate = toIsoDateOnly(workflowLookbackDateObj) || fromDate;
        const workflowRawRows = workflowTypesSql
          ? await runQuery(`
            SELECT
              UPPER(LTRIM(RTRIM(CAST(l.DO_Piece AS NVARCHAR(64))))) AS docPiece,
              TRY_CONVERT(int, l.DO_Type) AS docType,
              TRY_CONVERT(datetime, l.DO_Date) AS docDate,
              NULLIF(LTRIM(RTRIM(CAST(l.DO_Ref AS NVARCHAR(255)))), '') AS docRef,
              NULLIF(LTRIM(RTRIM(CAST(l.DL_PieceBC AS NVARCHAR(64)))), '') AS pieceBc,
              NULLIF(LTRIM(RTRIM(CAST(l.DL_PiecePL AS NVARCHAR(64)))), '') AS piecePl,
              NULLIF(LTRIM(RTRIM(CAST(l.DL_PieceBL AS NVARCHAR(64)))), '') AS pieceBl
            FROM ${TABLE_SALES_LINES} l
            WHERE TRY_CONVERT(int, l.DO_Domaine) = 1
              AND TRY_CONVERT(int, l.DO_Type) IN (${workflowTypesSql})
              AND TRY_CONVERT(date, l.DO_Date) >= TRY_CONVERT(date, @workflowFromDate, 23)
              AND ISNULL(LTRIM(RTRIM(CAST(l.DO_Piece AS NVARCHAR(64)))), '') <> ''
          `, { workflowFromDate })
          : [];
        const workflowRowsMap = new Map();
        (workflowRawRows || []).forEach((row) => {
          const docPiece = cleanText(row?.docPiece).toUpperCase();
          const docType = toDocTypeInt(row?.docType);
          if (!docPiece || docType === null) return;
          const docKey = `${docPiece}::${docType}`;
          const current = workflowRowsMap.get(docKey) || {
            docPiece,
            docType,
            docDate: null,
            docRef: '',
            pieceBc: '',
            piecePl: '',
            pieceBl: '',
          };
          if (!current.docDate || new Date(row?.docDate || 0).getTime() > new Date(current.docDate || 0).getTime()) {
            current.docDate = row?.docDate || current.docDate;
          }
          if (!current.docRef) current.docRef = cleanText(row?.docRef);
          if (!current.pieceBc) current.pieceBc = cleanText(row?.pieceBc).toUpperCase();
          if (!current.piecePl) current.piecePl = cleanText(row?.piecePl).toUpperCase();
          if (!current.pieceBl) current.pieceBl = cleanText(row?.pieceBl).toUpperCase();
          workflowRowsMap.set(docKey, current);
        });
        const workflowRows = [...workflowRowsMap.values()];        const workflowDocMap = new Map();
        const workflowDocsByPiece = new Map();
        const workflowDocsBySourcePiece = new Map();
        const pushWorkflowIndex = (map, piece, docKey) => {
          const token = String(piece || '').trim().toUpperCase();
          if (!token) return;
          const rows = map.get(token) || new Set();
          rows.add(docKey);
          map.set(token, rows);
        };
        (workflowRows || []).forEach((row) => {
          const docPiece = cleanText(row?.docPiece).toUpperCase();
          const docType = toDocTypeInt(row?.docType);
          if (!docPiece || docType === null) return;
          const docKey = `${docPiece}::${docType}`;
          const meta = resolvePurchaseWorkflowTypeMeta(docType);
          const doc = {
            key: docKey,
            docPiece,
            docType,
            docTypeKey: meta.key,
            docTypeLabel: meta.label,
            docDate: row?.docDate || null,
            docRef: cleanText(row?.docRef),
            pieceBc: cleanText(row?.pieceBc).toUpperCase(),
            piecePl: cleanText(row?.piecePl).toUpperCase(),
            pieceBl: cleanText(row?.pieceBl).toUpperCase(),
          };
          workflowDocMap.set(docKey, doc);
          pushWorkflowIndex(workflowDocsByPiece, doc.docPiece, docKey);
          [doc.pieceBc, doc.piecePl, doc.pieceBl].forEach((piece) => {
            pushWorkflowIndex(workflowDocsBySourcePiece, piece, docKey);
          });
        });
        const buildWorkflowSummaryForPiece = (piece = '') => {
          const rootPiece = cleanText(piece).toUpperCase();
          if (!rootPiece) {
            return {
              workflowTypes: [],
              workflowTypeKeys: [],
              purchaseInvoices: [],
              purchaseInvoiceCount: 0,
              latestPurchaseInvoicePiece: '',
              latestPurchaseInvoiceDate: null,
            };
          }
          const visitedPieces = new Set();
          const visitedDocKeys = new Set();
          const queue = [rootPiece];
          while (queue.length) {
            const currentPiece = queue.shift();
            if (!currentPiece || visitedPieces.has(currentPiece)) continue;
            visitedPieces.add(currentPiece);
            const linkedDocKeys = [
              ...(workflowDocsByPiece.get(currentPiece) || []),
              ...(workflowDocsBySourcePiece.get(currentPiece) || []),
            ];
            linkedDocKeys.forEach((docKey) => {
              if (visitedDocKeys.has(docKey)) return;
              visitedDocKeys.add(docKey);
              const doc = workflowDocMap.get(docKey);
              if (!doc) return;
              [doc.docPiece, doc.pieceBc, doc.piecePl, doc.pieceBl].forEach((linkedPiece) => {
                const pieceToken = cleanText(linkedPiece).toUpperCase();
                if (pieceToken && !visitedPieces.has(pieceToken)) queue.push(pieceToken);
              });
            });
          }
          const workflowTypeMap = new Map();
          const purchaseInvoiceDocs = [];
          [...visitedDocKeys]
            .map((docKey) => workflowDocMap.get(docKey))
            .filter(Boolean)
            .forEach((doc) => {
              if (!workflowTypeMap.has(doc.docTypeKey)) {
                workflowTypeMap.set(doc.docTypeKey, {
                  key: doc.docTypeKey,
                  label: doc.docTypeLabel,
                  docType: doc.docType,
                });
              }
              if (doc.docTypeKey === 'purchase_invoice') {
                purchaseInvoiceDocs.push({
                  piece: doc.docPiece,
                  docRef: doc.docRef || '',
                  docDate: doc.docDate || null,
                });
              }
            });
          const workflowStageOrder = ['purchase_order', 'order', 'delivery', 'purchase_invoice', 'ticket', 'unknown'];
          const workflowTypes = [...workflowTypeMap.values()].sort((a, b) => {
            const indexA = workflowStageOrder.indexOf(a.key);
            const indexB = workflowStageOrder.indexOf(b.key);
            if (indexA !== indexB) return (indexA === -1 ? 999 : indexA) - (indexB === -1 ? 999 : indexB);
            return String(a.label || '').localeCompare(String(b.label || ''));
          });
          const purchaseInvoices = purchaseInvoiceDocs
            .sort((a, b) => new Date(b.docDate || 0).getTime() - new Date(a.docDate || 0).getTime() || String(a.piece || '').localeCompare(String(b.piece || '')))
            .filter((doc, index, list) => (
              list.findIndex((candidate) => String(candidate.piece || '').trim().toUpperCase() === String(doc.piece || '').trim().toUpperCase()) === index
            ));
          return {
            workflowTypes,
            workflowTypeKeys: workflowTypes.map((row) => row.key),
            purchaseInvoices,
            purchaseInvoiceCount: purchaseInvoices.length,
            latestPurchaseInvoicePiece: purchaseInvoices[0]?.piece || '',
            latestPurchaseInvoiceDate: purchaseInvoices[0]?.docDate || null,
          };
        };

        const docsAll = [...docsMap.values()]
          .map((doc) => {
            const workflow = buildWorkflowSummaryForPiece(doc.piece);
            const rootDocTypeMeta = resolvePurchaseWorkflowTypeMeta(doc.docType);
            const workflowTypes = Array.isArray(workflow.workflowTypes) ? [...workflow.workflowTypes] : [];
            if (!workflowTypes.some((row) => String(row?.key || '').trim() === rootDocTypeMeta.key)) {
              workflowTypes.push({
                key: rootDocTypeMeta.key,
                label: rootDocTypeMeta.label,
                docType: doc.docType,
              });
            }
            workflowTypes.sort((a, b) => {
              const workflowStageOrder = ['purchase_order', 'order', 'delivery', 'purchase_invoice', 'ticket', 'unknown'];
              const indexA = workflowStageOrder.indexOf(a.key);
              const indexB = workflowStageOrder.indexOf(b.key);
              if (indexA !== indexB) return (indexA === -1 ? 999 : indexA) - (indexB === -1 ? 999 : indexB);
              return String(a.label || '').localeCompare(String(b.label || ''));
            });
            return {
              docKey: `${doc.docType || 0}::${doc.piece}`,
              piece: doc.piece,
              displayPiece: normalizePurchasePieceDisplay(doc.piece, doc.docType),
              docType: doc.docType,
              docTypeLabel: doc.docTypeLabel || 'Bon de commande achat',
              primaryWorkflowTypeKey: rootDocTypeMeta.key,
              primaryWorkflowTypeLabel: rootDocTypeMeta.label,
              docDate: doc.docDate,
              docRef: doc.docRef || '',
              supplierCode: doc.supplierCode,
              supplierName: doc.supplierName,
              refs: doc.refsSet.size,
              linesOpen: doc.linesOpen,
              qtyOpen: doc.qtyOpen,
              amountOpenHt: doc.amountOpenHt,
              firstBcDate: doc.firstBcDate || null,
              firstPlDate: doc.firstPlDate || null,
              lastPlDate: doc.lastPlDate || null,
              lastBlDate: doc.lastBlDate || null,
              headerDeliveryDate: doc.headerDeliveryDate || null,
              headerDeliveryDoneDate: doc.headerDeliveryDoneDate || null,
              headerShipDate: doc.headerShipDate || null,
              deliveryDate: doc.lastBlDate || doc.firstPlDate || doc.headerDeliveryDoneDate || doc.headerDeliveryDate || doc.headerShipDate || null,
              workflowTypes,
              workflowTypeKeys: workflowTypes.map((row) => row.key),
              purchaseInvoices: workflow.purchaseInvoices,
              purchaseInvoiceCount: workflow.purchaseInvoiceCount,
              latestPurchaseInvoicePiece: workflow.latestPurchaseInvoicePiece,
              latestPurchaseInvoiceDate: workflow.latestPurchaseInvoiceDate,
              ...(includeLines ? {
                lines: (doc.lines || [])
                  .sort((a, b) => b.qtyOpen - a.qtyOpen || b.amountOpenHt - a.amountOpenHt || a.ref.localeCompare(b.ref)),
              } : {}),
            };
          })
          .sort((a, b) => {
            const byDate = new Date(b.docDate || 0).getTime() - new Date(a.docDate || 0).getTime();
            if (byDate !== 0) return byDate;
            return b.amountOpenHt - a.amountOpenHt;
          });

        const docs = docsAll.slice(0, Math.max(1, limit));
        const totals = docs.reduce((acc, doc) => {
          acc.docs += 1;
          acc.linesOpen += Math.max(0, Math.round(toNum(doc.linesOpen)));
          acc.qtyOpen += Math.max(0, toNum(doc.qtyOpen));
          acc.amountOpenHt += Math.max(0, toNum(doc.amountOpenHt));
          return acc;
        }, { docs: 0, linesOpen: 0, qtyOpen: 0, amountOpenHt: 0 });
        const suppliersMap = new Map();
        docs.forEach((doc) => {
          const key = doc.supplierCode || 'N/A';
          const current = suppliersMap.get(key) || {
            supplierCode: key,
            supplierName: doc.supplierName || key,
            docs: 0,
            linesOpen: 0,
            qtyOpen: 0,
            amountOpenHt: 0,
          };
          current.docs += 1;
          current.linesOpen += Math.max(0, Math.round(toNum(doc.linesOpen)));
          current.qtyOpen += Math.max(0, toNum(doc.qtyOpen));
          current.amountOpenHt += Math.max(0, toNum(doc.amountOpenHt));
          suppliersMap.set(key, current);
        });
        const suppliers = [...suppliersMap.values()]
          .sort((a, b) => b.amountOpenHt - a.amountOpenHt || b.qtyOpen - a.qtyOpen)
          .slice(0, 120);
        const arrivalsMap = new Map();
        docs.forEach((doc) => {
          const dateIso = toIsoDateOnly(doc?.deliveryDate || doc?.lastBlDate || doc?.firstPlDate || null);
          if (!dateIso || dateIso <= '1900-01-01') return;
          const current = arrivalsMap.get(dateIso) || {
            date: dateIso,
            docs: 0,
            linesOpen: 0,
            qtyOpen: 0,
            amountOpenHt: 0,
            suppliersSet: new Set(),
          };
          current.docs += 1;
          current.linesOpen += Math.max(0, Math.round(toNum(doc?.linesOpen || 0)));
          current.qtyOpen += Math.max(0, toNum(doc?.qtyOpen || 0));
          current.amountOpenHt += Math.max(0, toNum(doc?.amountOpenHt || 0));
          const supplierCode = cleanText(doc?.supplierCode).toUpperCase();
          if (supplierCode) current.suppliersSet.add(supplierCode);
          arrivalsMap.set(dateIso, current);
        });
        const arrivals = [...arrivalsMap.values()]
          .map((row) => ({
            date: row.date,
            docs: row.docs,
            linesOpen: row.linesOpen,
            qtyOpen: row.qtyOpen,
            amountOpenHt: row.amountOpenHt,
            suppliers: row.suppliersSet.size,
          }))
          .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
        const arrivalTotals = arrivals.reduce((acc, row, idx) => {
          acc.dates += 1;
          acc.docs += Math.max(0, Math.round(toNum(row?.docs || 0)));
          acc.qtyOpen += Math.max(0, toNum(row?.qtyOpen || 0));
          acc.amountOpenHt += Math.max(0, toNum(row?.amountOpenHt || 0));
          if (idx === 0) acc.latestDate = row?.date || '';
          return acc;
        }, { dates: 0, docs: 0, qtyOpen: 0, amountOpenHt: 0, latestDate: '' });

        return {
          fromDate,
          months,
          docTypes,
          totals,
          suppliers,
          arrivals,
          arrivalTotals,
          docs,
        };
      },
    });

    return res.json({
      ok: true,
      fromDate: payload.fromDate,
      months: payload.months,
      docTypes: payload.docTypes || [],
      totals: payload.totals || { docs: 0, linesOpen: 0, qtyOpen: 0, amountOpenHt: 0 },
      suppliers: Array.isArray(payload.suppliers) ? payload.suppliers : [],
      arrivals: Array.isArray(payload.arrivals) ? payload.arrivals : [],
      arrivalTotals: payload.arrivalTotals || { dates: 0, docs: 0, qtyOpen: 0, amountOpenHt: 0, latestDate: '' },
      docs: Array.isArray(payload.docs) ? payload.docs : [],
    });
  } catch (error) {
    return res.status(500).json({ ok: false, source: 'sage', message: error.message });
  }
});

app.get('/api/sage/sales-segments', async (req, res) => {
  try {
    const fromRaw = String(req.query.from || '').trim().slice(0, 10);
    const toRaw = String(req.query.to || '').trim().slice(0, 10);
    const from = /^\d{4}-\d{2}-\d{2}$/.test(fromRaw) ? fromRaw : '';
    const to = /^\d{4}-\d{2}-\d{2}$/.test(toRaw) ? toRaw : '';
    if (!from || !to) {
      return res.status(400).json({ ok: false, source: 'sage', message: 'Paramètres from/to invalides (YYYY-MM-DD attendu).' });
    }
    if (from > to) {
      return res.status(400).json({ ok: false, source: 'sage', message: 'Période invalide: from > to.' });
    }
    const skipCache = req.query.nocache === '1';
    const cacheKey = makeCacheKey('sage/sales-segments', `${from}|${to}`);
    const payload = await cachedFetch({
      key: cacheKey,
      ttlMs: CACHE_TTL_SHORT_MS,
      skipCache,
      fetcher: async () => {
        const toNum = (v) => {
          const n = Number(v || 0);
          return Number.isFinite(n) ? n : 0;
        };
        const makeDocCustomerKey = (customerCode, docId) => `${String(customerCode || '').trim().toUpperCase()}::${String(docId || '').trim().toUpperCase()}`;

        // Basculé sur HOUSE_REPORTING (synchro ~60s) — voir /api/sage/promotions.
        const rows = await runReportingQuery(`
          SELECT
            UPPER(LTRIM(RTRIM(CAST(l.DO_Piece AS NVARCHAR(64))))) AS docId,
            MAX(TRY_CONVERT(datetime, l.${SAGE_SALES_DATE_SQL})) AS docDate,
            UPPER(LTRIM(RTRIM(CAST(l.CT_Num AS NVARCHAR(64))))) AS customerCode,
            MAX(NULLIF(LTRIM(RTRIM(CAST(ct.CT_Intitule AS NVARCHAR(255)))), '')) AS customerName,
            MAX(NULLIF(LTRIM(RTRIM(CAST(l.DO_Ref AS NVARCHAR(255)))), '')) AS docRef,
            MAX(NULLIF(LTRIM(RTRIM(CAST(l.AC_RefClient AS NVARCHAR(255)))), '')) AS customerRef,
            SUM(CASE WHEN TRY_CONVERT(float, l.DL_Qte) IS NULL THEN 0 ELSE TRY_CONVERT(float, l.DL_Qte) END) AS qty,
            SUM(
              CASE
                WHEN TRY_CONVERT(float, l.DL_MontantHT) IS NOT NULL THEN TRY_CONVERT(float, l.DL_MontantHT)
                WHEN TRY_CONVERT(float, l.DL_PrixUnitaire) IS NOT NULL AND TRY_CONVERT(float, l.DL_Qte) IS NOT NULL
                  THEN TRY_CONVERT(float, l.DL_PrixUnitaire) * TRY_CONVERT(float, l.DL_Qte)
                WHEN TRY_CONVERT(float, l.DL_MontantTTC) IS NOT NULL THEN TRY_CONVERT(float, l.DL_MontantTTC)
                WHEN TRY_CONVERT(float, l.DL_PUTTC) IS NOT NULL AND TRY_CONVERT(float, l.DL_Qte) IS NOT NULL
                  THEN TRY_CONVERT(float, l.DL_PUTTC) * TRY_CONVERT(float, l.DL_Qte)
                ELSE 0
              END
            ) AS amountHt
          FROM ${TABLE_SALES_LINES} l
          LEFT JOIN ${TABLE_SUPPLIERS} ct
            ON ct.CT_Num = l.CT_Num
          WHERE ISNULL(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64)))), '') <> ''
            AND TRY_CONVERT(date, l.${SAGE_SALES_DATE_SQL}) >= TRY_CONVERT(date, @fromDate, 23)
            AND TRY_CONVERT(date, l.${SAGE_SALES_DATE_SQL}) < DATEADD(day, 1, TRY_CONVERT(date, @toDate, 23))
            AND ${SAGE_SALES_FILTER}
          GROUP BY
            UPPER(LTRIM(RTRIM(CAST(l.DO_Piece AS NVARCHAR(64))))),
            UPPER(LTRIM(RTRIM(CAST(l.CT_Num AS NVARCHAR(64)))))
          ORDER BY MAX(TRY_CONVERT(datetime, l.${SAGE_SALES_DATE_SQL})) DESC
        `, {
          fromDate: from,
          toDate: to,
        });
        const docLineRows = await runReportingQuery(`
          SELECT
            UPPER(LTRIM(RTRIM(CAST(l.DO_Piece AS NVARCHAR(64))))) AS docId,
            UPPER(LTRIM(RTRIM(CAST(l.CT_Num AS NVARCHAR(64))))) AS customerCode,
            UPPER(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64))))) AS ref,
            MAX(COALESCE(
              NULLIF(LTRIM(RTRIM(CAST(l.DL_Design AS NVARCHAR(255)))), ''),
              NULLIF(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(255)))), '')
            )) AS refName,
            SUM(CASE WHEN TRY_CONVERT(float, l.DL_Qte) IS NULL THEN 0 ELSE TRY_CONVERT(float, l.DL_Qte) END) AS qty,
            SUM(
              CASE
                WHEN TRY_CONVERT(float, l.DL_MontantHT) IS NOT NULL THEN TRY_CONVERT(float, l.DL_MontantHT)
                WHEN TRY_CONVERT(float, l.DL_PrixUnitaire) IS NOT NULL AND TRY_CONVERT(float, l.DL_Qte) IS NOT NULL
                  THEN TRY_CONVERT(float, l.DL_PrixUnitaire) * TRY_CONVERT(float, l.DL_Qte)
                WHEN TRY_CONVERT(float, l.DL_MontantTTC) IS NOT NULL THEN TRY_CONVERT(float, l.DL_MontantTTC)
                WHEN TRY_CONVERT(float, l.DL_PUTTC) IS NOT NULL AND TRY_CONVERT(float, l.DL_Qte) IS NOT NULL
                  THEN TRY_CONVERT(float, l.DL_PUTTC) * TRY_CONVERT(float, l.DL_Qte)
                ELSE 0
              END
            ) AS amountHt
          FROM ${TABLE_SALES_LINES} l
          WHERE ISNULL(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64)))), '') <> ''
            AND TRY_CONVERT(date, l.${SAGE_SALES_DATE_SQL}) >= TRY_CONVERT(date, @fromDate, 23)
            AND TRY_CONVERT(date, l.${SAGE_SALES_DATE_SQL}) < DATEADD(day, 1, TRY_CONVERT(date, @toDate, 23))
            AND ${SAGE_SALES_FILTER}
          GROUP BY
            UPPER(LTRIM(RTRIM(CAST(l.DO_Piece AS NVARCHAR(64))))),
            UPPER(LTRIM(RTRIM(CAST(l.CT_Num AS NVARCHAR(64))))),
            UPPER(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64)))))
        `, {
          fromDate: from,
          toDate: to,
        });
        const docLinesByKey = new Map();
        (docLineRows || []).forEach((line) => {
          const docId = String(line?.docId || '').trim().toUpperCase();
          const customerCode = String(line?.customerCode || '').trim().toUpperCase();
          const ref = String(line?.ref || '').trim().toUpperCase();
          if (!docId || !customerCode || !ref) return;
          const key = makeDocCustomerKey(customerCode, docId);
          const cur = docLinesByKey.get(key) || [];
          cur.push({
            ref,
            name: String(line?.refName || ref || '').trim(),
            qty: toNum(line?.qty),
            amountHt: toNum(line?.amountHt),
          });
          docLinesByKey.set(key, cur);
        });
        docLinesByKey.forEach((lines, key) => {
          lines.sort((a, b) => b.qty - a.qty || b.amountHt - a.amountHt || a.ref.localeCompare(b.ref));
          docLinesByKey.set(key, lines);
        });

        const totals = {
          amountHt: 0,
          qty: 0,
          docs: 0,
          pro: { amountHt: 0, qty: 0, docs: 0 },
          retail: { amountHt: 0, qty: 0, docs: 0 },
          proSharePct: 0,
        };
        const proClientsMap = new Map();
        const proDocs = [];

        (rows || []).forEach((r, idx) => {
          const amountHt = toNum(r?.amountHt);
          const qty = toNum(r?.qty);
          const customerCode = String(r?.customerCode || r?.CT_Num || '').trim().toUpperCase();
          const customerName = String(r?.customerName || '').trim();
          const docRef = String(r?.docRef || '').trim();
          const customerRef = String(r?.customerRef || '').trim();
          const docId = String(r?.docId || `DOC-${idx}`).trim();
          const dateRaw = r?.docDate || null;
          const markerFields = { customerCode, customerName, docRef, customerRef };
          const isPro = isProfessionalCustomerMarker(markerFields);

          totals.amountHt += amountHt;
          totals.qty += qty;
          totals.docs += 1;
          if (isPro) {
            totals.pro.amountHt += amountHt;
            totals.pro.qty += qty;
            totals.pro.docs += 1;
          } else {
            totals.retail.amountHt += amountHt;
            totals.retail.qty += qty;
            totals.retail.docs += 1;
          }

          if (isPro) {
            const k = `${customerCode}::${customerName || ''}`.trim();
            const cur = proClientsMap.get(k) || {
              customerCode: customerCode || 'N/A',
              customerName: customerName || 'Client pro',
              amountHt: 0,
              qty: 0,
              docs: 0,
              articlesQty: 0,
              refsSet: new Set(),
            };
            const docKey = makeDocCustomerKey(customerCode, docId);
            const docLines = docLinesByKey.get(docKey) || [];
            const articlesQty = docLines.length
              ? docLines.reduce((sum, line) => sum + toNum(line?.qty), 0)
              : qty;
            docLines.forEach((line) => {
              const ref = String(line?.ref || '').trim().toUpperCase();
              if (ref) cur.refsSet.add(ref);
            });
            cur.amountHt += amountHt;
            cur.qty += qty;
            cur.docs += 1;
            cur.articlesQty += articlesQty;
            proClientsMap.set(k, cur);
            proDocs.push({
              docId,
              date: dateRaw,
              customerCode: customerCode || 'N/A',
              customerName: customerName || 'Client pro',
              docRef: docRef || '',
              customerRef: customerRef || '',
              qty,
              amountHt,
              refsCount: docLines.length,
              lines: docLines,
            });
          }
        });

        totals.proSharePct = totals.amountHt > 0 ? (totals.pro.amountHt / totals.amountHt) * 100 : 0;

        const proClients = [...proClientsMap.values()]
          .map((client) => ({
            customerCode: client.customerCode,
            customerName: client.customerName,
            amountHt: client.amountHt,
            qty: client.qty,
            docs: client.docs,
            articlesQty: client.articlesQty,
            distinctRefs: client.refsSet.size,
            avgRefsPerDoc: client.docs > 0 ? client.refsSet.size / client.docs : 0,
          }))
          .sort((a, b) => b.amountHt - a.amountHt || b.docs - a.docs)
          .slice(0, 120);
        const docs = proDocs
          .sort((a, b) => new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime())
          .slice(0, 600);

        return {
          from,
          to,
          count: (rows || []).length,
          totals,
          proClients,
          proDocs: docs,
        };
      },
    });

    return res.json({
      ok: true,
      from: payload.from,
      to: payload.to,
      count: payload.count || 0,
      totals: payload.totals || null,
      proClients: Array.isArray(payload.proClients) ? payload.proClients : [],
      proDocs: Array.isArray(payload.proDocs) ? payload.proDocs : [],
      markers: {
        keywords: [...PRO_CLIENT_KEYWORDS_NORMALIZED],
        codes: [...proClientCodesRuntime],
      },
    });
  } catch (error) {
    return res.status(500).json({ ok: false, source: 'sage', message: error.message });
  }
});

// ── Recherche client + tous les documents de vente d'un client (devis, BC, livraisons, factures) ──
const CUSTOMER_DOC_TYPES = {
  0: { kind: 'devis', label: 'Devis' },
  1: { kind: 'bc', label: 'Bon de commande' },
  2: { kind: 'livraison', label: 'Préparation livraison' },
  3: { kind: 'livraison', label: 'Bon de livraison' },
  4: { kind: 'retour', label: 'Bon de retour' },
  5: { kind: 'retour', label: "Bon d'avoir" },
  6: { kind: 'facture', label: 'Facture' },
  7: { kind: 'facture', label: 'Facture comptabilisée' },
};
const CUSTOMER_AMOUNT_HT_SQL = `SUM(
              CASE
                WHEN TRY_CONVERT(float, l.DL_MontantHT) IS NOT NULL THEN TRY_CONVERT(float, l.DL_MontantHT)
                WHEN TRY_CONVERT(float, l.DL_PrixUnitaire) IS NOT NULL AND TRY_CONVERT(float, l.DL_Qte) IS NOT NULL
                  THEN TRY_CONVERT(float, l.DL_PrixUnitaire) * TRY_CONVERT(float, l.DL_Qte)
                ELSE 0
              END
            )`;

app.get('/api/sage/customers/search', async (req, res) => {
  try {
    const q = String(req.query.q || '').trim().slice(0, 60);
    if (q.length < 2) return res.json({ ok: true, customers: [] });
    const like = `%${q.toUpperCase().replace(/[%_[\]]/g, (c) => `[${c}]`)}%`;
    const rows = await runReportingQuery(`
      SELECT TOP 40
        UPPER(LTRIM(RTRIM(CAST(ct.CT_Num AS NVARCHAR(64))))) AS customerCode,
        NULLIF(LTRIM(RTRIM(CAST(ct.CT_Intitule AS NVARCHAR(255)))), '') AS customerName,
        NULLIF(LTRIM(RTRIM(CAST(ct.CT_Ville AS NVARCHAR(128)))), '') AS city,
        NULLIF(LTRIM(RTRIM(CAST(ct.CT_Telephone AS NVARCHAR(64)))), '') AS phone,
        (SELECT COUNT(DISTINCT e.DO_Piece) FROM ${TABLE_DOC_HEADERS} e
          WHERE e.DO_Domaine = 0 AND e.DO_Tiers = ct.CT_Num AND e.DO_Type IN (0, 1, 2, 3, 6, 7)) AS docs,
        (SELECT MAX(TRY_CONVERT(datetime, e.DO_Date)) FROM ${TABLE_DOC_HEADERS} e
          WHERE e.DO_Domaine = 0 AND e.DO_Tiers = ct.CT_Num AND e.DO_Type IN (0, 1, 2, 3, 6, 7)) AS lastDocDate
      FROM ${TABLE_SUPPLIERS} ct
      WHERE ct.CT_Type = 0
        AND (UPPER(CAST(ct.CT_Num AS NVARCHAR(64))) LIKE @like
          OR UPPER(CAST(ct.CT_Intitule AS NVARCHAR(255))) LIKE @like
          OR UPPER(CAST(ct.CT_Classement AS NVARCHAR(255))) LIKE @like
          OR REPLACE(CAST(ct.CT_Telephone AS NVARCHAR(64)), ' ', '') LIKE REPLACE(@like, ' ', ''))
      ORDER BY
        CASE WHEN UPPER(LTRIM(RTRIM(CAST(ct.CT_Num AS NVARCHAR(64))))) = @exact THEN 0 ELSE 1 END,
        CASE WHEN (SELECT MAX(e.DO_Date) FROM ${TABLE_DOC_HEADERS} e WHERE e.DO_Domaine = 0 AND e.DO_Tiers = ct.CT_Num) IS NULL THEN 1 ELSE 0 END,
        ct.CT_Intitule
    `, { like, exact: q.toUpperCase() });
    const customers = (rows || []).map((r) => {
      const customerCode = String(r.customerCode || '').trim();
      const customerName = String(r.customerName || '').trim();
      return {
        customerCode,
        customerName: customerName || customerCode,
        city: r.city || '',
        phone: r.phone || '',
        docs: Number(r.docs) || 0,
        lastDocDate: r.lastDocDate || null,
        isPro: isProfessionalCustomerMarker({ customerCode, customerName }),
      };
    });
    return res.json({ ok: true, customers });
  } catch (error) {
    return res.status(500).json({ ok: false, source: 'sage', message: error.message });
  }
});

app.get('/api/sage/customers/:code/documents', async (req, res) => {
  try {
    const customerCode = String(req.params.code || '').trim().toUpperCase().slice(0, 40);
    if (!customerCode) return res.status(400).json({ ok: false, message: 'Code client requis.' });
    const monthsRaw = Number(req.query.months || 36);
    const months = Number.isFinite(monthsRaw) ? Math.min(Math.max(Math.round(monthsRaw), 1), 120) : 36;
    const payload = await cachedFetch({
      key: makeCacheKey('sage/customers/documents', `${customerCode}|${months}`),
      ttlMs: CACHE_TTL_SHORT_MS,
      skipCache: req.query.nocache === '1',
      fetcher: async () => {
        const params = { customerCode, months };
        const where = `l.DO_Domaine = 0
            AND TRY_CONVERT(int, l.DO_Type) IN (0, 1, 2, 3, 4, 5, 6, 7)
            AND UPPER(LTRIM(RTRIM(CAST(l.CT_Num AS NVARCHAR(64))))) = @customerCode
            AND TRY_CONVERT(date, l.DO_Date) >= DATEADD(month, -@months, CAST(GETDATE() AS date))`;
        const [docRows, lineRows, ctRows] = await Promise.all([
          runReportingQuery(`
            SELECT
              UPPER(LTRIM(RTRIM(CAST(l.DO_Piece AS NVARCHAR(64))))) AS docId,
              TRY_CONVERT(int, l.DO_Type) AS docType,
              MAX(TRY_CONVERT(datetime, l.DO_Date)) AS docDate,
              MAX(NULLIF(LTRIM(RTRIM(CAST(l.DO_Ref AS NVARCHAR(255)))), '')) AS docRef,
              MAX(NULLIF(LTRIM(RTRIM(CAST(l.AC_RefClient AS NVARCHAR(255)))), '')) AS customerRef,
              SUM(CASE WHEN TRY_CONVERT(float, l.DL_Qte) IS NULL THEN 0 ELSE TRY_CONVERT(float, l.DL_Qte) END) AS qty,
              ${CUSTOMER_AMOUNT_HT_SQL} AS amountHt
            FROM ${TABLE_SALES_LINES} l
            WHERE ${where}
            GROUP BY UPPER(LTRIM(RTRIM(CAST(l.DO_Piece AS NVARCHAR(64))))), TRY_CONVERT(int, l.DO_Type)
            ORDER BY MAX(TRY_CONVERT(datetime, l.DO_Date)) DESC
          `, params),
          runReportingQuery(`
            SELECT
              UPPER(LTRIM(RTRIM(CAST(l.DO_Piece AS NVARCHAR(64))))) AS docId,
              TRY_CONVERT(int, l.DO_Type) AS docType,
              UPPER(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64))))) AS ref,
              MAX(COALESCE(NULLIF(LTRIM(RTRIM(CAST(l.DL_Design AS NVARCHAR(255)))), ''), CAST(l.AR_Ref AS NVARCHAR(255)))) AS refName,
              SUM(CASE WHEN TRY_CONVERT(float, l.DL_Qte) IS NULL THEN 0 ELSE TRY_CONVERT(float, l.DL_Qte) END) AS qty,
              ${CUSTOMER_AMOUNT_HT_SQL} AS amountHt
            FROM ${TABLE_SALES_LINES} l
            WHERE ${where}
              AND ISNULL(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64)))), '') <> ''
            GROUP BY UPPER(LTRIM(RTRIM(CAST(l.DO_Piece AS NVARCHAR(64))))), TRY_CONVERT(int, l.DO_Type),
              UPPER(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64)))))
          `, params),
          runReportingQuery(`
            SELECT TOP 1 NULLIF(LTRIM(RTRIM(CAST(CT_Intitule AS NVARCHAR(255)))), '') AS customerName
            FROM ${TABLE_SUPPLIERS} WHERE UPPER(LTRIM(RTRIM(CAST(CT_Num AS NVARCHAR(64))))) = @customerCode
          `, { customerCode }),
        ]);
        const linesByDoc = new Map();
        (lineRows || []).forEach((r) => {
          const key = `${r.docType}::${r.docId}`;
          const list = linesByDoc.get(key) || [];
          list.push({ ref: String(r.ref || ''), name: String(r.refName || r.ref || '').trim(), qty: Number(r.qty) || 0, amountHt: Number(r.amountHt) || 0 });
          linesByDoc.set(key, list);
        });
        const customerName = String(ctRows?.[0]?.customerName || '').trim() || customerCode;
        const docs = (docRows || []).map((r) => {
          const docType = Number(r.docType);
          const meta = CUSTOMER_DOC_TYPES[docType] || { kind: 'autre', label: `Type ${docType}` };
          const lines = (linesByDoc.get(`${r.docType}::${r.docId}`) || [])
            .sort((a, b) => b.qty - a.qty || b.amountHt - a.amountHt);
          return {
            docId: String(r.docId || ''),
            date: r.docDate || null,
            docType,
            docKind: meta.kind,
            docTypeLabel: meta.label,
            customerCode,
            customerName,
            docRef: r.docRef || '',
            customerRef: r.customerRef || '',
            qty: Number(r.qty) || 0,
            amountHt: Number(r.amountHt) || 0,
            refsCount: lines.length,
            lines,
          };
        });
        return { customerCode, customerName, months, docs };
      },
    });
    return res.json({ ok: true, ...payload });
  } catch (error) {
    return res.status(500).json({ ok: false, source: 'sage', message: error.message });
  }
});

app.get('/api/sage/sales-segments/customer-ref-details', async (req, res) => {
  try {
    const customerRefRaw = String(req.query.customerRef || '');
    const customerRef = normalizeCustomerRefToken(customerRefRaw);
    const customerRefLookup = normalizeCustomerRefLookupToken(customerRefRaw);
    const customerCode = normalizeClientCode(req.query.customerCode || '');
    const fromRaw = String(req.query.from || '').trim().slice(0, 10);
    const toRaw = String(req.query.to || '').trim().slice(0, 10);
    const from = /^\d{4}-\d{2}-\d{2}$/.test(fromRaw) ? fromRaw : '';
    const to = /^\d{4}-\d{2}-\d{2}$/.test(toRaw) ? toRaw : '';
    const hasRange = !!(from && to);
    if (!customerRefLookup) {
      return res.status(400).json({ ok: false, source: 'sage', message: 'customerRef requis.' });
    }
    if ((from && !to) || (!from && to)) {
      return res.status(400).json({ ok: false, source: 'sage', message: 'Paramètres from/to invalides (les deux sont requis).' });
    }
    if (hasRange && from > to) {
      return res.status(400).json({ ok: false, source: 'sage', message: 'Période invalide: from > to.' });
    }
    const skipCache = req.query.nocache === '1';
    const cacheKey = makeCacheKey(
      'sage/sales-segments/customer-ref-details',
      `${customerRefLookup}|${customerCode || '-'}|${from || '-'}|${to || '-'}`
    );
    const payload = await cachedFetch({
      key: cacheKey,
      ttlMs: CACHE_TTL_SHORT_MS,
      skipCache,
      fetcher: async () => {
        const customerRefLookupSql = buildCustomerRefLookupSql('l');
        const params = { customerRefLookup };
        const docsWhere = [
          `${customerRefLookupSql} <> ''`,
          `${customerRefLookupSql} = @customerRefLookup`,
          `${SAGE_SALES_TODAY_BASE_FILTER}`,
        ];
        if (customerCode) {
          params.customerCode = customerCode;
          docsWhere.push("UPPER(LTRIM(RTRIM(CAST(l.CT_Num AS NVARCHAR(64))))) = @customerCode");
        }
        if (hasRange) {
          params.fromDate = from;
          params.toDate = to;
          docsWhere.push(`TRY_CONVERT(date, l.${SAGE_SALES_DATE_SQL}) >= TRY_CONVERT(date, @fromDate, 23)`);
          docsWhere.push(`TRY_CONVERT(date, l.${SAGE_SALES_DATE_SQL}) < DATEADD(day, 1, TRY_CONVERT(date, @toDate, 23))`);
        }
        const docsWhereSql = docsWhere.join('\n            AND ');

        // Basculé sur HOUSE_REPORTING (synchro ~60s) — voir /api/sage/promotions.
        const docsRows = await runReportingQuery(`
          SELECT
            UPPER(LTRIM(RTRIM(CAST(l.DO_Piece AS NVARCHAR(64))))) AS docId,
            MAX(TRY_CONVERT(datetime, l.${SAGE_SALES_DATE_SQL})) AS docDate,
            MAX(TRY_CONVERT(int, l.DO_Type)) AS docType,
            UPPER(LTRIM(RTRIM(CAST(l.CT_Num AS NVARCHAR(64))))) AS customerCode,
            MAX(NULLIF(LTRIM(RTRIM(CAST(ct.CT_Intitule AS NVARCHAR(255)))), '')) AS customerName,
            MAX(NULLIF(LTRIM(RTRIM(CAST(l.DO_Ref AS NVARCHAR(255)))), '')) AS docRef,
            MAX(COALESCE(
              NULLIF(LTRIM(RTRIM(CAST(l.AC_RefClient AS NVARCHAR(255)))), ''),
              NULLIF(LTRIM(RTRIM(CAST(l.DO_Ref AS NVARCHAR(255)))), '')
            )) AS customerRef,
            MAX(NULLIF(LTRIM(RTRIM(CAST(l.DL_PieceBC AS NVARCHAR(64)))), '')) AS bcPiece,
            MAX(NULLIF(LTRIM(RTRIM(CAST(l.DL_PiecePL AS NVARCHAR(64)))), '')) AS plPiece,
            MAX(NULLIF(LTRIM(RTRIM(CAST(l.DL_PieceBL AS NVARCHAR(64)))), '')) AS blPiece,
            MIN(TRY_CONVERT(datetime, l.DL_DateBC)) AS bcDate,
            MIN(TRY_CONVERT(datetime, l.DL_DatePL)) AS plDate,
            MIN(TRY_CONVERT(datetime, l.DL_DateBL)) AS blDate,
            SUM(CASE WHEN TRY_CONVERT(float, l.DL_Qte) IS NULL THEN 0 ELSE TRY_CONVERT(float, l.DL_Qte) END) AS qty,
            SUM(
              CASE
                WHEN TRY_CONVERT(float, l.DL_MontantHT) IS NOT NULL THEN TRY_CONVERT(float, l.DL_MontantHT)
                WHEN TRY_CONVERT(float, l.DL_PrixUnitaire) IS NOT NULL AND TRY_CONVERT(float, l.DL_Qte) IS NOT NULL
                  THEN TRY_CONVERT(float, l.DL_PrixUnitaire) * TRY_CONVERT(float, l.DL_Qte)
                WHEN TRY_CONVERT(float, l.DL_MontantTTC) IS NOT NULL THEN TRY_CONVERT(float, l.DL_MontantTTC)
                WHEN TRY_CONVERT(float, l.DL_PUTTC) IS NOT NULL AND TRY_CONVERT(float, l.DL_Qte) IS NOT NULL
                  THEN TRY_CONVERT(float, l.DL_PUTTC) * TRY_CONVERT(float, l.DL_Qte)
                ELSE 0
              END
            ) AS amountHt
          FROM ${TABLE_SALES_LINES} l
          LEFT JOIN ${TABLE_SUPPLIERS} ct
            ON ct.CT_Num = l.CT_Num
          WHERE ${docsWhereSql}
          GROUP BY
            UPPER(LTRIM(RTRIM(CAST(l.DO_Piece AS NVARCHAR(64))))),
            UPPER(LTRIM(RTRIM(CAST(l.CT_Num AS NVARCHAR(64)))))
          ORDER BY MAX(TRY_CONVERT(datetime, l.${SAGE_SALES_DATE_SQL})) DESC
        `, params);

        const lineRows = await runReportingQuery(`
          SELECT
            UPPER(LTRIM(RTRIM(CAST(l.DO_Piece AS NVARCHAR(64))))) AS docId,
            UPPER(LTRIM(RTRIM(CAST(l.CT_Num AS NVARCHAR(64))))) AS customerCode,
            UPPER(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64))))) AS ref,
            MAX(COALESCE(
              NULLIF(LTRIM(RTRIM(CAST(l.DL_Design AS NVARCHAR(255)))), ''),
              NULLIF(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(255)))), '')
            )) AS refName,
            SUM(CASE WHEN TRY_CONVERT(float, l.DL_Qte) IS NULL THEN 0 ELSE TRY_CONVERT(float, l.DL_Qte) END) AS qty,
            SUM(
              CASE
                WHEN TRY_CONVERT(float, l.DL_MontantHT) IS NOT NULL THEN TRY_CONVERT(float, l.DL_MontantHT)
                WHEN TRY_CONVERT(float, l.DL_PrixUnitaire) IS NOT NULL AND TRY_CONVERT(float, l.DL_Qte) IS NOT NULL
                  THEN TRY_CONVERT(float, l.DL_PrixUnitaire) * TRY_CONVERT(float, l.DL_Qte)
                WHEN TRY_CONVERT(float, l.DL_MontantTTC) IS NOT NULL THEN TRY_CONVERT(float, l.DL_MontantTTC)
                WHEN TRY_CONVERT(float, l.DL_PUTTC) IS NOT NULL AND TRY_CONVERT(float, l.DL_Qte) IS NOT NULL
                  THEN TRY_CONVERT(float, l.DL_PUTTC) * TRY_CONVERT(float, l.DL_Qte)
                ELSE 0
              END
            ) AS amountHt
          FROM ${TABLE_SALES_LINES} l
          WHERE ${docsWhereSql}
            AND ISNULL(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64)))), '') <> ''
          GROUP BY
            UPPER(LTRIM(RTRIM(CAST(l.DO_Piece AS NVARCHAR(64))))),
            UPPER(LTRIM(RTRIM(CAST(l.CT_Num AS NVARCHAR(64))))),
            UPPER(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64)))))
        `, params);

        const kpiTypesSql = (SAGE_DOC_TYPES_KPI.length ? SAGE_DOC_TYPES_KPI : [7])
          .map(v => Number(v))
          .filter(v => Number.isFinite(v))
          .map(v => Math.trunc(v))
          .join(',');
        const workflowParams = {
          customerRefLookup,
        };
        const workflowWhere = [
          `${customerRefLookupSql} <> ''`,
          `${customerRefLookupSql} = @customerRefLookup`,
          `${SAGE_SALES_TODAY_BASE_FILTER}`,
          `TRY_CONVERT(int, l.DO_Type) IN (${kpiTypesSql || '7'})`,
        ];
        if (customerCode) {
          workflowParams.customerCode = customerCode;
          workflowWhere.push("UPPER(LTRIM(RTRIM(CAST(l.CT_Num AS NVARCHAR(64))))) = @customerCode");
        }
        if (hasRange) {
          workflowParams.workflowFromDate = shiftIsoDate(from, -180) || from;
          workflowParams.workflowToDate = shiftIsoDate(to, 30) || to;
          workflowWhere.push(`TRY_CONVERT(date, l.${SAGE_SALES_DATE_SQL}) >= TRY_CONVERT(date, @workflowFromDate, 23)`);
          workflowWhere.push(`TRY_CONVERT(date, l.${SAGE_SALES_DATE_SQL}) < DATEADD(day, 1, TRY_CONVERT(date, @workflowToDate, 23))`);
        }
        const workflowRows = await runReportingQuery(`
          SELECT
            TRY_CONVERT(int, l.DO_Type) AS docType,
            MIN(TRY_CONVERT(datetime, l.${SAGE_SALES_DATE_SQL})) AS firstDate,
            MAX(TRY_CONVERT(datetime, l.${SAGE_SALES_DATE_SQL})) AS lastDate,
            COUNT(DISTINCT UPPER(LTRIM(RTRIM(CAST(l.DO_Piece AS NVARCHAR(64)))))) AS docs
          FROM ${TABLE_SALES_LINES} l
          WHERE ${workflowWhere.join('\n            AND ')}
          GROUP BY TRY_CONVERT(int, l.DO_Type)
          ORDER BY MIN(TRY_CONVERT(datetime, l.${SAGE_SALES_DATE_SQL})) ASC
        `, workflowParams);

        const toNum = (value) => {
          const n = Number(value || 0);
          return Number.isFinite(n) ? n : 0;
        };
        const linesByDoc = new Map();
        const articlesMap = new Map();
        (lineRows || []).forEach((line) => {
          const docId = String(line?.docId || '').trim().toUpperCase();
          const docCustomerCode = normalizeClientCode(line?.customerCode || '');
          const ref = String(line?.ref || '').trim().toUpperCase();
          if (!docId || !docCustomerCode || !ref) return;
          const key = `${docCustomerCode}::${docId}`;
          const rows = linesByDoc.get(key) || [];
          const qty = toNum(line?.qty);
          const amountHt = toNum(line?.amountHt);
          rows.push({
            ref,
            name: String(line?.refName || ref || '').trim(),
            qty,
            amountHt,
          });
          linesByDoc.set(key, rows);
          const current = articlesMap.get(ref) || {
            ref,
            name: String(line?.refName || ref || '').trim(),
            qty: 0,
            amountHt: 0,
            docsSet: new Set(),
          };
          current.qty += qty;
          current.amountHt += amountHt;
          current.docsSet.add(key);
          articlesMap.set(ref, current);
        });
        const docs = (docsRows || []).map((row) => {
          const docId = String(row?.docId || '').trim().toUpperCase();
          const docCustomerCode = normalizeClientCode(row?.customerCode || '');
          const key = `${docCustomerCode}::${docId}`;
          const lines = (linesByDoc.get(key) || [])
            .sort((a, b) => b.qty - a.qty || b.amountHt - a.amountHt || a.ref.localeCompare(b.ref));
          const docType = toDocTypeInt(row?.docType);
          const bcDate = row?.bcDate || null;
          const plDate = row?.plDate || null;
          const blDate = row?.blDate || null;
          const bcPiece = String(row?.bcPiece || '').trim().toUpperCase() || null;
          const plPiece = String(row?.plPiece || '').trim().toUpperCase() || null;
          const blPiece = String(row?.blPiece || '').trim().toUpperCase() || null;
          const livraisonDate = blDate || plDate || null;
          const factureDate = row?.docDate || null;
          const docTimeline = {
            bcDate,
            plDate,
            blDate: livraisonDate,
            livraisonDate,
            factureDate,
            bcPiece,
            plPiece,
            blPiece,
            bcToBlDays: diffDaysBetween(bcDate, livraisonDate),
            blToFactureDays: diffDaysBetween(livraisonDate, factureDate),
            bcToFactureDays: diffDaysBetween(bcDate, factureDate),
          };
          return {
            docId,
            docDate: row?.docDate || null,
            docType,
            docTypeLabel: resolveSageDocTypeLabel(docType),
            customerCode: docCustomerCode || 'N/A',
            customerName: String(row?.customerName || '').trim() || 'Client pro',
            customerRef: normalizeCustomerRefToken(row?.customerRef || row?.docRef || customerRef),
            docRef: String(row?.docRef || '').trim(),
            bcPiece,
            plPiece,
            blPiece,
            qty: toNum(row?.qty),
            amountHt: toNum(row?.amountHt),
            refsCount: lines.length,
            lines,
            timeline: docTimeline,
          };
        });
        const workflowByType = (workflowRows || []).map((row) => {
          const docType = toDocTypeInt(row?.docType);
          return {
            docType,
            label: resolveSageDocTypeLabel(docType),
            firstDate: row?.firstDate || null,
            lastDate: row?.lastDate || null,
            docs: Math.max(0, Math.round(toNum(row?.docs))),
          };
        }).filter(row => row.docType !== null);

        const firstDateFor = (set) => {
          const candidates = workflowByType
            .filter(row => set.has(Number(row.docType)) && row.firstDate)
            .sort((a, b) => new Date(a.firstDate || 0).getTime() - new Date(b.firstDate || 0).getTime());
          return candidates[0]?.firstDate || null;
        };
        const bcDate = firstDateFor(SAGE_DOC_TYPES_BON_COMMANDE_SET);
        const blDate = firstDateFor(SAGE_DOC_TYPES_PREPA_LIVRAISON_SET);
        const factureDate = firstDateFor(SAGE_DOC_TYPES_FACTURE_COMPTA_SET);
        const timeline = {
          bcDate,
          blDate,
          factureDate,
          livraisonDate: blDate,
          bcToBlDays: diffDaysBetween(bcDate, blDate),
          blToFactureDays: diffDaysBetween(blDate, factureDate),
          bcToFactureDays: diffDaysBetween(bcDate, factureDate),
          byType: workflowByType,
        };
        const articles = [...articlesMap.values()]
          .map((row) => ({
            ref: row.ref,
            name: row.name,
            qty: row.qty,
            amountHt: row.amountHt,
            docs: row.docsSet.size,
          }))
          .sort((a, b) => b.qty - a.qty || b.amountHt - a.amountHt || a.ref.localeCompare(b.ref))
          .slice(0, 2000);
        const totals = docs.reduce((acc, row) => {
          acc.docs += 1;
          acc.qty += toNum(row.qty);
          acc.amountHt += toNum(row.amountHt);
          return acc;
        }, { docs: 0, qty: 0, amountHt: 0, distinctRefs: articles.length });
        return {
          customerRef,
          customerCode: customerCode || null,
          from: hasRange ? from : null,
          to: hasRange ? to : null,
          docs: docs
            .sort((a, b) => new Date(b.docDate || 0).getTime() - new Date(a.docDate || 0).getTime())
            .slice(0, 2000),
          articles,
          timeline,
          totals,
        };
      },
    });

    return res.json({
      ok: true,
      customerRef: payload.customerRef,
      customerCode: payload.customerCode,
      from: payload.from,
      to: payload.to,
      docs: Array.isArray(payload.docs) ? payload.docs : [],
      articles: Array.isArray(payload.articles) ? payload.articles : [],
      timeline: payload.timeline || null,
      totals: payload.totals || { docs: 0, qty: 0, amountHt: 0, distinctRefs: 0 },
    });
  } catch (error) {
    return res.status(500).json({ ok: false, source: 'sage', message: error.message });
  }
});

app.get('/api/sage/sales-week-products', async (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit || 200), 2000);
    const skipCache = req.query.nocache === '1';
    const clientType = String(req.query.clientType || '').trim().toLowerCase();
    const validClientTypes = ['all', 'pro', 'retail'];
    const filterClientType = validClientTypes.includes(clientType) ? clientType : 'all';
    const cacheKey = makeCacheKey('sage/sales-week-products', req.originalUrl);
    const result = await cachedFetch({
      key: cacheKey,
      ttlMs: CACHE_TTL_SHORT_MS,
      skipCache,
      fetcher: async () => {
        const now = new Date();
        const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const weekDay = (dayStart.getDay() + 6) % 7; // lundi=0
        const weekStart = new Date(dayStart);
        weekStart.setDate(weekStart.getDate() - weekDay);
        const nextWeekStart = new Date(weekStart);
        nextWeekStart.setDate(nextWeekStart.getDate() + 7);
        const toSqlDate = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        const weekStartSql = toSqlDate(weekStart);
        const weekEndSql = toSqlDate(nextWeekStart);
        // Basculé sur HOUSE_REPORTING (synchro ~60s) — voir /api/sage/promotions.
        const detailRows = await runReportingQuery(`
          SELECT
            UPPER(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64))))) AS ref,
            UPPER(LTRIM(RTRIM(CAST(l.CT_Num AS NVARCHAR(64))))) AS customerCode,
            MAX(NULLIF(LTRIM(RTRIM(CAST(ct.CT_Intitule AS NVARCHAR(255)))), '')) AS customerName,
            MAX(COALESCE(
              NULLIF(LTRIM(RTRIM(CAST(l.DL_Design AS NVARCHAR(255)))), ''),
              NULLIF(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(255)))), '')
            )) AS name,
            SUM(CASE WHEN TRY_CONVERT(float, l.DL_Qte) IS NULL THEN 0 ELSE TRY_CONVERT(float, l.DL_Qte) END) AS qty,
            SUM(
              CASE
                WHEN TRY_CONVERT(float, l.DL_MontantHT) IS NOT NULL THEN TRY_CONVERT(float, l.DL_MontantHT)
                WHEN TRY_CONVERT(float, l.DL_PrixUnitaire) IS NOT NULL AND TRY_CONVERT(float, l.DL_Qte) IS NOT NULL
                  THEN TRY_CONVERT(float, l.DL_PrixUnitaire) * TRY_CONVERT(float, l.DL_Qte)
                WHEN TRY_CONVERT(float, l.DL_MontantTTC) IS NOT NULL THEN TRY_CONVERT(float, l.DL_MontantTTC)
                WHEN TRY_CONVERT(float, l.DL_PUTTC) IS NOT NULL AND TRY_CONVERT(float, l.DL_Qte) IS NOT NULL
                  THEN TRY_CONVERT(float, l.DL_PUTTC) * TRY_CONVERT(float, l.DL_Qte)
                ELSE 0
              END
            ) AS amountHt
          FROM ${TABLE_SALES_LINES} l
          LEFT JOIN ${TABLE_SUPPLIERS} ct ON ct.CT_Num = l.CT_Num
          WHERE ISNULL(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64)))), '') <> ''
            AND TRY_CONVERT(date, l.${SAGE_SALES_DATE_SQL}) >= TRY_CONVERT(date, @weekStart, 23)
            AND TRY_CONVERT(date, l.${SAGE_SALES_DATE_SQL}) < TRY_CONVERT(date, @weekEnd, 23)
            AND ${SAGE_SALES_FILTER}
          GROUP BY
            UPPER(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64))))),
            UPPER(LTRIM(RTRIM(CAST(l.CT_Num AS NVARCHAR(64)))))
          ORDER BY SUM(CASE WHEN TRY_CONVERT(float, l.DL_Qte) IS NULL THEN 0 ELSE TRY_CONVERT(float, l.DL_Qte) END) DESC
        `, { weekStart: weekStartSql, weekEnd: weekEndSql });

        // Aggregate by product and client type
        const productMap = new Map();
        const toNum = (v) => {
          const n = Number(v || 0);
          return Number.isFinite(n) ? n : 0;
        };

        (detailRows || []).forEach((row) => {
          const ref = String(row?.ref || '').trim().toUpperCase();
          const customerCode = String(row?.customerCode || '').trim().toUpperCase();
          const customerName = String(row?.customerName || '').trim();
          const qty = toNum(row?.qty);
          const amountHt = toNum(row?.amountHt);

          if (!ref) return;

          const isPro = isProfessionalCustomerMarker({ customerCode, customerName });
          const product = productMap.get(ref) || {
            ref,
            name: String(row?.name || '').trim(),
            qty: 0,
            amountHt: 0,
            qtyPro: 0,
            amountHtPro: 0,
            qtyRetail: 0,
            amountHtRetail: 0,
          };

          product.qty += qty;
          product.amountHt += amountHt;

          if (isPro) {
            product.qtyPro += qty;
            product.amountHtPro += amountHt;
          } else {
            product.qtyRetail += qty;
            product.amountHtRetail += amountHt;
          }

          productMap.set(ref, product);
        });

        // Filter by client type and sort
        let rows = Array.from(productMap.values());
        if (filterClientType === 'pro') {
          rows = rows.filter(p => p.qtyPro > 0);
          rows.sort((a, b) => b.qtyPro - a.qtyPro || b.amountHtPro - a.amountHtPro);
        } else if (filterClientType === 'retail') {
          rows = rows.filter(p => p.qtyRetail > 0);
          rows.sort((a, b) => b.qtyRetail - a.qtyRetail || b.amountHtRetail - a.amountHtRetail);
        } else {
          rows.sort((a, b) => b.qty - a.qty || b.amountHt - a.amountHt);
        }

        rows = rows.slice(0, limit);

        return { weekStart: weekStartSql, weekEnd: weekEndSql, rows, clientType: filterClientType };
      },
    });
    const payload = result.value || { weekStart: null, weekEnd: null, rows: [], clientType: 'all' };
    res.json({
      ok: true,
      weekStart: payload.weekStart,
      weekEnd: payload.weekEnd,
      clientType: payload.clientType,
      count: Array.isArray(payload.rows) ? payload.rows.length : 0,
      rows: Array.isArray(payload.rows) ? payload.rows : [],
    });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'sage', message: error.message });
  }
});

// Ventes par jour (7 derniers jours) ou par semaine (12 dernières semaines), avec le détail
// complet des produits vendus par période — pour la section "Ventes du jour/semaine" de l'onglet Ventes.
app.get('/api/sage/sales-by-period', async (req, res) => {
  try {
    const granularity = String(req.query.granularity || 'day').trim().toLowerCase() === 'week' ? 'week' : 'day';
    const defaultPeriods = granularity === 'week' ? 12 : 7;
    const periods = Math.max(1, Math.min(Number(req.query.periods || defaultPeriods), granularity === 'week' ? 52 : 31));
    const skipCache = req.query.nocache === '1';

    const toSqlDate = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());

    let rangeStart;
    if (granularity === 'week') {
      const weekDay = (todayStart.getDay() + 6) % 7; // lundi=0
      const currentWeekStart = new Date(todayStart);
      currentWeekStart.setDate(currentWeekStart.getDate() - weekDay);
      rangeStart = new Date(currentWeekStart);
      rangeStart.setDate(rangeStart.getDate() - (periods - 1) * 7);
    } else {
      rangeStart = new Date(todayStart);
      rangeStart.setDate(rangeStart.getDate() - (periods - 1));
    }
    const fromSql = toSqlDate(rangeStart);
    const toSql = toSqlDate(todayStart);

    const cacheKey = makeCacheKey('sage/sales-by-period', `${granularity}|${periods}|${fromSql}|${toSql}`);
    const payload = await cachedFetch({
      key: cacheKey,
      ttlMs: CACHE_TTL_SHORT_MS,
      skipCache,
      fetcher: async () => {
        // Basculé sur HOUSE_REPORTING (synchro ~60s) — voir /api/sage/promotions.
        const rows = await runReportingQuery(`
          SELECT
            CAST(l.${SAGE_SALES_DATE_SQL} AS date) AS saleDate,
            UPPER(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64))))) AS ref,
            MAX(COALESCE(
              NULLIF(LTRIM(RTRIM(CAST(l.DL_Design AS NVARCHAR(255)))), ''),
              NULLIF(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(255)))), '')
            )) AS designation,
            SUM(CASE WHEN TRY_CONVERT(float, l.DL_Qte) IS NULL THEN 0 ELSE TRY_CONVERT(float, l.DL_Qte) END) AS qty,
            COUNT(DISTINCT UPPER(LTRIM(RTRIM(CAST(l.DO_Piece AS NVARCHAR(64)))))) AS docs,
            SUM(
              CASE
                WHEN TRY_CONVERT(float, l.DL_MontantHT) IS NOT NULL THEN TRY_CONVERT(float, l.DL_MontantHT)
                WHEN TRY_CONVERT(float, l.DL_PrixUnitaire) IS NOT NULL AND TRY_CONVERT(float, l.DL_Qte) IS NOT NULL
                  THEN TRY_CONVERT(float, l.DL_PrixUnitaire) * TRY_CONVERT(float, l.DL_Qte)
                WHEN TRY_CONVERT(float, l.DL_MontantTTC) IS NOT NULL THEN TRY_CONVERT(float, l.DL_MontantTTC)
                WHEN TRY_CONVERT(float, l.DL_PUTTC) IS NOT NULL AND TRY_CONVERT(float, l.DL_Qte) IS NOT NULL
                  THEN TRY_CONVERT(float, l.DL_PUTTC) * TRY_CONVERT(float, l.DL_Qte)
                ELSE 0
              END
            ) AS amountHt
          FROM ${TABLE_SALES_LINES} l
          WHERE ISNULL(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64)))), '') <> ''
            AND l.${SAGE_SALES_DATE_SQL} >= @fromDate
            AND l.${SAGE_SALES_DATE_SQL} < DATEADD(day, 1, @toDate)
            AND ${SAGE_SALES_TODAY_BASE_FILTER}
          GROUP BY
            CAST(l.${SAGE_SALES_DATE_SQL} AS date),
            UPPER(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64)))))
        `, { fromDate: fromSql, toDate: toSql });

        const toNum = (v) => {
          const n = Number(v || 0);
          return Number.isFinite(n) ? n : 0;
        };
        const dayFmt = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: '2-digit', month: '2-digit' });
        const shortFmt = new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: '2-digit' });
        const capitalize = (s) => s ? s.charAt(0).toUpperCase() + s.slice(1) : s;

        const bucketOf = (saleDate) => {
          if (granularity === 'day') {
            const key = toIsoDateOnly(saleDate) || toSqlDate(new Date(saleDate));
            return { key, from: key, to: key };
          }
          const d = new Date(saleDate);
          const weekDay = (d.getDay() + 6) % 7;
          const weekStart = new Date(d.getFullYear(), d.getMonth(), d.getDate() - weekDay);
          const weekEnd = new Date(weekStart);
          weekEnd.setDate(weekEnd.getDate() + 6);
          const key = toSqlDate(weekStart);
          return { key, from: key, to: toSqlDate(weekEnd) };
        };

        const buckets = new Map();
        (rows || []).forEach((row) => {
          const saleDate = row?.saleDate;
          if (!saleDate) return;
          const { key, from, to } = bucketOf(saleDate);
          let bucket = buckets.get(key);
          if (!bucket) {
            bucket = { key, from, to, totals: { qty: 0, docs: 0, amountHt: 0 }, products: [] };
            buckets.set(key, bucket);
          }
          const qty = toNum(row?.qty);
          const docs = toNum(row?.docs);
          const amountHt = toNum(row?.amountHt);
          bucket.totals.qty += qty;
          bucket.totals.docs += docs;
          bucket.totals.amountHt += amountHt;
          const ref = String(row?.ref || '').trim().toUpperCase();
          if (!ref) return;
          const existingProduct = bucket.products.find((p) => p.ref === ref);
          if (existingProduct) {
            existingProduct.qty += qty;
            existingProduct.docs += docs;
            existingProduct.amountHt += amountHt;
          } else {
            bucket.products.push({
              ref,
              designation: String(row?.designation || ref).trim(),
              qty,
              docs,
              amountHt,
            });
          }
        });

        // Génère la liste complète des périodes (même sans ventes), la plus récente en premier.
        const orderedKeys = [];
        if (granularity === 'day') {
          for (let i = 0; i < periods; i += 1) {
            const d = new Date(todayStart);
            d.setDate(d.getDate() - i);
            orderedKeys.push(toSqlDate(d));
          }
        } else {
          const weekDay = (todayStart.getDay() + 6) % 7;
          const currentWeekStart = new Date(todayStart);
          currentWeekStart.setDate(currentWeekStart.getDate() - weekDay);
          for (let i = 0; i < periods; i += 1) {
            const d = new Date(currentWeekStart);
            d.setDate(d.getDate() - i * 7);
            orderedKeys.push(toSqlDate(d));
          }
        }

        const periodsOut = orderedKeys.map((key) => {
          const bucket = buckets.get(key) || { key, from: key, to: key, totals: { qty: 0, docs: 0, amountHt: 0 }, products: [] };
          const products = [...bucket.products].sort((a, b) => b.qty - a.qty || b.amountHt - a.amountHt);
          const fromDateObj = new Date(`${bucket.from}T00:00:00`);
          const toDateObj = new Date(`${bucket.to}T00:00:00`);
          const label = granularity === 'day'
            ? capitalize(dayFmt.format(fromDateObj))
            : `Semaine du ${shortFmt.format(fromDateObj)} au ${shortFmt.format(toDateObj)}`;
          return {
            key: bucket.key,
            label,
            from: bucket.from,
            to: bucket.to,
            totals: {
              qty: Math.max(0, bucket.totals.qty),
              docs: Math.max(0, bucket.totals.docs),
              amountHt: Math.max(0, bucket.totals.amountHt),
            },
            productCount: products.length,
            products,
          };
        });

        return {
          generatedAt: new Date().toISOString(),
          granularity,
          from: fromSql,
          to: toSql,
          periods: periodsOut,
        };
      },
    });

    res.json({ ok: true, ...payload });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'sage', message: error.message });
  }
});

// Tableau de bord "en direct" du jour : KPI vs hier, courbe horaire (basée sur
// cbCreation, DO_Date n'ayant pas d'heure), répartition par catégorie, dernières
// commandes et top produits — tout en un seul appel, sur HOUSE_REPORTING.
const toSqlDateOnly = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// Bornes de la période courante + période de comparaison précédente, selon la granularité.
function computeDashboardPeriodBounds(granularity, refDateSql) {
  const ref = new Date(`${refDateSql}T00:00:00`);
  if (Number.isNaN(ref.getTime())) return computeDashboardPeriodBounds(granularity, toSqlDateOnly(new Date()));
  const yearAgoOf = (d) => { const y = new Date(d); y.setFullYear(y.getFullYear() - 1); return y; };
  if (granularity === 'month') {
    const from = new Date(ref.getFullYear(), ref.getMonth(), 1);
    const to = new Date(ref.getFullYear(), ref.getMonth() + 1, 0);
    const prevFrom = new Date(ref.getFullYear(), ref.getMonth() - 1, 1);
    const prevTo = new Date(ref.getFullYear(), ref.getMonth(), 0);
    return { from, to, prevFrom, prevTo, yearAgoFrom: yearAgoOf(from), yearAgoTo: yearAgoOf(to) };
  }
  if (granularity === 'week') {
    const weekDay = (ref.getDay() + 6) % 7; // lundi=0
    const from = new Date(ref.getFullYear(), ref.getMonth(), ref.getDate() - weekDay);
    const to = new Date(from); to.setDate(to.getDate() + 6);
    const prevFrom = new Date(from); prevFrom.setDate(prevFrom.getDate() - 7);
    const prevTo = new Date(to); prevTo.setDate(prevTo.getDate() - 7);
    return { from, to, prevFrom, prevTo, yearAgoFrom: yearAgoOf(from), yearAgoTo: yearAgoOf(to) };
  }
  const from = ref;
  const to = ref;
  const prevFrom = new Date(ref); prevFrom.setDate(prevFrom.getDate() - 1);
  const prevTo = prevFrom;
  return { from, to, prevFrom, prevTo, yearAgoFrom: yearAgoOf(from), yearAgoTo: yearAgoOf(to) };
}

app.get('/api/sage/sales-live-dashboard', async (req, res) => {
  try {
    const skipCache = req.query.nocache === '1';
    const recentLimit = Math.max(1, Math.min(Number(req.query.recentLimit || 8), 50));
    const topLimit = Math.max(1, Math.min(Number(req.query.topLimit || 8), 50));
    const granularity = ['day', 'week', 'month'].includes(String(req.query.granularity || '').trim())
      ? String(req.query.granularity).trim()
      : 'day';
    const refDateSql = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.refDate || '').trim())
      ? String(req.query.refDate).trim()
      : toSqlDateOnly(new Date());

    const bounds = computeDashboardPeriodBounds(granularity, refDateSql);
    const currentFromSql = toSqlDateOnly(bounds.from);
    const currentToSql = toSqlDateOnly(bounds.to);
    const prevFromSql = toSqlDateOnly(bounds.prevFrom);
    const prevToSql = toSqlDateOnly(bounds.prevTo);
    const yearAgoFromSql = toSqlDateOnly(bounds.yearAgoFrom);
    const yearAgoToSql = toSqlDateOnly(bounds.yearAgoTo);
    const todaySql = toSqlDateOnly(new Date());
    const isToday = granularity === 'day' && currentFromSql === todaySql;

    const monthLabelFmt = new Intl.DateTimeFormat('fr-FR', { month: 'long', year: 'numeric' });
    const dayLabelFmt = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' });
    const shortFmt = new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: '2-digit' });
    const capitalize = (s) => s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
    const periodLabel = (fromSql, toSql) => {
      if (granularity === 'month') return capitalize(monthLabelFmt.format(new Date(`${fromSql}T00:00:00`)));
      if (granularity === 'week') return `Semaine du ${shortFmt.format(new Date(`${fromSql}T00:00:00`))} au ${shortFmt.format(new Date(`${toSql}T00:00:00`))}`;
      return capitalize(dayLabelFmt.format(new Date(`${fromSql}T00:00:00`)));
    };
    // Le libellé "semaine" n'affiche pas l'année (ambigu d'une année sur l'autre) : on la rajoute pour N-1.
    const periodLabelWithYear = (fromSql, toSql) => {
      if (granularity === 'week') return `${periodLabel(fromSql, toSql)} ${new Date(`${fromSql}T00:00:00`).getFullYear()}`;
      return periodLabel(fromSql, toSql);
    };

    const cacheKey = makeCacheKey('sage/sales-live-dashboard', `${granularity}|${currentFromSql}|${recentLimit}|${topLimit}`);
    const payload = await cachedFetch({
      key: cacheKey,
      ttlMs: CACHE_TTL_SHORT_MS,
      skipCache,
      fetcher: async () => {
        const toNum = (v) => {
          const n = Number(v || 0);
          return Number.isFinite(n) ? n : 0;
        };
        const amountHtExpr = `
          CASE
            WHEN TRY_CONVERT(float, l.DL_MontantHT) IS NOT NULL THEN TRY_CONVERT(float, l.DL_MontantHT)
            WHEN TRY_CONVERT(float, l.DL_PrixUnitaire) IS NOT NULL AND TRY_CONVERT(float, l.DL_Qte) IS NOT NULL
              THEN TRY_CONVERT(float, l.DL_PrixUnitaire) * TRY_CONVERT(float, l.DL_Qte)
            WHEN TRY_CONVERT(float, l.DL_MontantTTC) IS NOT NULL THEN TRY_CONVERT(float, l.DL_MontantTTC)
            WHEN TRY_CONVERT(float, l.DL_PUTTC) IS NOT NULL AND TRY_CONVERT(float, l.DL_Qte) IS NOT NULL
              THEN TRY_CONVERT(float, l.DL_PUTTC) * TRY_CONVERT(float, l.DL_Qte)
            ELSE 0
          END
        `;

        // 1) KPI + courbe (période courante vs période précédente) en une seule requête groupée.
        // Jour -> group par heure RÉELLE de vente (ticket de caisse, F_TICKETARCHIVE.TA_Heure).
        // F_TICKETARCHIVE n'est alimenté qu'en différé (archivage) : pour AUJOURD'HUI, aucun ticket
        // n'existe encore alors même que des ventes ont déjà eu lieu (vérifié le 08/09/2026 : 8 documents
        // du jour, 0 ligne d'archive). Pour le jour courant uniquement, on retombe donc sur cbCreation
        // (raisonnablement proche du réel pour une saisie du jour même) plutôt que de tout classer "sans
        // heure" — ce qui viderait complètement la courbe "en direct". Pour un jour passé, si aucun ticket
        // n'est trouvé, on sait qu'il n'y en aura jamais (vente comptant/directe) : on laisse NULL, exclu
        // de la courbe et affiché à part comme "sans ticket".
        // Semaine/mois -> group par jour calendaire.
        const seriesRows = await runReportingQuery(`
          SELECT
            CAST(l.${SAGE_SALES_DATE_SQL} AS date) AS saleDate,
            COALESCE(
              ta.hourOfDay,
              CASE WHEN CAST(l.${SAGE_SALES_DATE_SQL} AS date) = @todaySql THEN DATEPART(hour, l.cbCreation) END
            ) AS hourOfDay,
            COUNT(DISTINCT UPPER(LTRIM(RTRIM(CAST(l.DO_Piece AS NVARCHAR(64)))))) AS docs,
            SUM(CASE WHEN TRY_CONVERT(float, l.DL_Qte) IS NULL THEN 0 ELSE TRY_CONVERT(float, l.DL_Qte) END) AS qty,
            SUM(${amountHtExpr}) AS amountHt
          FROM ${TABLE_SALES_LINES} l
          LEFT JOIN (
            SELECT DO_Piece, MIN(CAST(TA_Heure AS bigint) / 10000) AS hourOfDay
            FROM ${TABLE_TICKETS}
            GROUP BY DO_Piece
          ) ta ON ta.DO_Piece = l.DO_Piece
          WHERE ISNULL(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64)))), '') <> ''
            AND l.${SAGE_SALES_DATE_SQL} >= @prevFrom
            AND l.${SAGE_SALES_DATE_SQL} < DATEADD(day, 1, @currentTo)
            AND ${SAGE_SALES_TODAY_BASE_FILTER}
          GROUP BY
            CAST(l.${SAGE_SALES_DATE_SQL} AS date),
            COALESCE(
              ta.hourOfDay,
              CASE WHEN CAST(l.${SAGE_SALES_DATE_SQL} AS date) = @todaySql THEN DATEPART(hour, l.cbCreation) END
            )
        `, { prevFrom: prevFromSql, currentTo: currentToSql, todaySql });

        // Fenêtre horaire par défaut (couvre les horaires magasin habituels), mais JAMAIS figée : si une
        // vente réelle tombe hors de cette plage (fermeture différente le dimanche, facturation tardive...),
        // on étend la plage pour l'inclure. Sans ça, buildHourly() ignorait silencieusement toute heure hors
        // [HOUR_MIN, HOUR_MAX] et le total affiché en fin de courbe pouvait être inférieur au vrai total du jour.
        const HOUR_MIN_DEFAULT = 6;
        const HOUR_MAX_DEFAULT = 20;
        const seriesHours = (seriesRows || [])
          .filter((r) => r?.hourOfDay !== null && r?.hourOfDay !== undefined)
          .map((r) => Number(r.hourOfDay))
          .filter((h) => Number.isFinite(h));
        const HOUR_MIN = seriesHours.length ? Math.max(0, Math.min(HOUR_MIN_DEFAULT, ...seriesHours)) : HOUR_MIN_DEFAULT;
        const HOUR_MAX = seriesHours.length ? Math.min(23, Math.max(HOUR_MAX_DEFAULT, ...seriesHours)) : HOUR_MAX_DEFAULT;
        const inRange = (dateSql, fromSql, toSql) => dateSql >= fromSql && dateSql <= toSql;

        const kpiOfRange = (fromSql, toSql) => {
          const rows = (seriesRows || []).filter((r) => inRange(toIsoDateOnly(r?.saleDate), fromSql, toSql));
          const docs = rows.reduce((s, r) => s + toNum(r?.docs), 0);
          const qty = rows.reduce((s, r) => s + toNum(r?.qty), 0);
          const amountHt = rows.reduce((s, r) => s + toNum(r?.amountHt), 0);
          return {
            amountHt: Math.max(0, amountHt),
            qty: Math.max(0, qty),
            docs: Math.max(0, docs),
            panierMoyen: docs > 0 ? amountHt / docs : 0,
          };
        };
        const pctDelta = (curr, prev) => (prev > 0 ? ((curr - prev) / prev) * 100 : null);
        const kpiCurrent = kpiOfRange(currentFromSql, currentToSql);
        const kpiPrevious = kpiOfRange(prevFromSql, prevToSql);

        // Comparaison N-1 (même jour / même semaine / même mois, un an plus tôt) : agrégat seul, pas besoin de la série horaire.
        const yearAgoRows = await runReportingQuery(`
          SELECT
            COUNT(DISTINCT UPPER(LTRIM(RTRIM(CAST(l.DO_Piece AS NVARCHAR(64)))))) AS docs,
            SUM(CASE WHEN TRY_CONVERT(float, l.DL_Qte) IS NULL THEN 0 ELSE TRY_CONVERT(float, l.DL_Qte) END) AS qty,
            SUM(${amountHtExpr}) AS amountHt
          FROM ${TABLE_SALES_LINES} l
          WHERE ISNULL(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64)))), '') <> ''
            AND l.${SAGE_SALES_DATE_SQL} >= @yearAgoFrom
            AND l.${SAGE_SALES_DATE_SQL} < DATEADD(day, 1, @yearAgoTo)
            AND ${SAGE_SALES_TODAY_BASE_FILTER}
        `, { yearAgoFrom: yearAgoFromSql, yearAgoTo: yearAgoToSql });
        const yaRow = (yearAgoRows || [])[0] || {};
        const yaDocs = Math.max(0, toNum(yaRow.docs));
        const yaAmountHt = Math.max(0, toNum(yaRow.amountHt));
        const kpiYearAgo = {
          amountHt: yaAmountHt,
          qty: Math.max(0, toNum(yaRow.qty)),
          docs: yaDocs,
          panierMoyen: yaDocs > 0 ? yaAmountHt / yaDocs : 0,
        };

        // Montant sans ticket de caisse (facture directe/comptant) sur la période : on ne connaît pas
        // l'heure réelle de ces ventes (cbCreation reflète juste la saisie admin, parfois après fermeture -
        // ex: dimanche fermé à 12h mais facturation à 15h). Plutôt que d'inventer une heure fausse, on les
        // exclut de la courbe horaire et on affiche le montant à part, de façon transparente.
        const untimedOfRange = (fromSql, toSql) => (seriesRows || [])
          .filter((r) => inRange(toIsoDateOnly(r?.saleDate), fromSql, toSql) && (r?.hourOfDay === null || r?.hourOfDay === undefined))
          .reduce((s, r) => s + toNum(r?.amountHt), 0);

        // Construction de la courbe : par heure pour un jour (cumulatif, "montée en direct"),
        // par jour pour une semaine/mois (non cumulatif, un point par jour de la période).
        let chart;
        if (granularity === 'day') {
          const buildHourly = (dateSql) => {
            const rows = (seriesRows || []).filter((r) => toIsoDateOnly(r?.saleDate) === dateSql && r?.hourOfDay !== null && r?.hourOfDay !== undefined);
            const byHour = new Map();
            rows.forEach((r) => byHour.set(toNum(r?.hourOfDay), toNum(r?.amountHt)));
            let cumulative = 0;
            const points = [];
            for (let h = HOUR_MIN; h <= HOUR_MAX; h += 1) {
              cumulative += byHour.get(h) || 0;
              points.push({ x: h, label: `${h}h`, amountHt: Math.round(cumulative) });
            }
            return points;
          };
          chart = {
            unit: 'hour',
            current: buildHourly(currentFromSql),
            previous: buildHourly(prevFromSql),
            untimedAmountHt: {
              current: Math.round(untimedOfRange(currentFromSql, currentToSql)),
              previous: Math.round(untimedOfRange(prevFromSql, prevToSql)),
            },
          };
        } else {
          const dailyTotals = new Map();
          (seriesRows || []).forEach((r) => {
            const dateSql = toIsoDateOnly(r?.saleDate);
            dailyTotals.set(dateSql, (dailyTotals.get(dateSql) || 0) + toNum(r?.amountHt));
          });
          const buildDaily = (fromSql, offsetDays) => {
            const points = [];
            const fromDate = new Date(`${fromSql}T00:00:00`);
            const dayCount = Math.round((new Date(`${currentToSql}T00:00:00`) - new Date(`${currentFromSql}T00:00:00`)) / 86400000) + 1;
            for (let i = 0; i < dayCount; i += 1) {
              const d = new Date(fromDate); d.setDate(d.getDate() + i);
              const dateSql = toSqlDateOnly(d);
              points.push({
                x: i,
                label: granularity === 'week' ? capitalize(new Intl.DateTimeFormat('fr-FR', { weekday: 'short' }).format(d)) : String(d.getDate()),
                amountHt: Math.round(dailyTotals.get(dateSql) || 0),
              });
            }
            return points;
          };
          chart = { unit: 'day', current: buildDaily(currentFromSql), previous: buildDaily(prevFromSql) };
        }

        // 2) Répartition par catégorie (période courante).
        const categoryRows = await runReportingQuery(`
          SELECT
            NULLIF(LTRIM(RTRIM(CAST(ar.FA_CodeFamille AS NVARCHAR(11)))), '') AS familyCode,
            SUM(${amountHtExpr}) AS amountHt
          FROM ${TABLE_SALES_LINES} l
          LEFT JOIN ${TABLE_PRODUCTS} ar ON ar.AR_Ref = l.AR_Ref
          WHERE ISNULL(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64)))), '') <> ''
            AND l.${SAGE_SALES_DATE_SQL} >= @currentFrom
            AND l.${SAGE_SALES_DATE_SQL} < DATEADD(day, 1, @currentTo)
            AND ${SAGE_SALES_TODAY_BASE_FILTER}
          GROUP BY ar.FA_CodeFamille
        `, { currentFrom: currentFromSql, currentTo: currentToSql });
        const familyLabelRows = await runReportingQuery(`SELECT FA_CodeFamille, FA_Intitule FROM F_FAMILLE`);
        const familyLabelByCode = new Map(
          (familyLabelRows || []).map((r) => [String(r?.FA_CodeFamille || '').trim(), String(r?.FA_Intitule || '').trim()])
        );
        const categoryTotal = (categoryRows || []).reduce((s, r) => s + toNum(r?.amountHt), 0);
        const categories = (categoryRows || [])
          .map((r) => {
            const code = String(r?.familyCode || '').trim();
            const amountHt = Math.max(0, toNum(r?.amountHt));
            return {
              code: code || 'AUTRE',
              label: (code && familyLabelByCode.get(code)) || code || 'Autre / non classé',
              amountHt,
              pct: categoryTotal > 0 ? (amountHt / categoryTotal) * 100 : 0,
            };
          })
          .sort((a, b) => b.amountHt - a.amountHt);

        // 3) Commandes de la période (les plus récentes en premier).
        // Heure = ticket de caisse réel (F_TICKETARCHIVE.TA_Heure, entier HHMMSS), pas cbCreation :
        // cbCreation (ligne ou entête) marque le moment où le ticket est transformé en facture, un
        // traitement groupé fait après coup — pas l'heure à laquelle le client est passé en caisse
        // (vérifié en base le 08/09/2026 : plusieurs tickets à heures réelles différentes partagent le
        // même cbCreation de facturation). Repli sur cbCreation de l'entête si pas de ticket (rare : web/EDI).
        const recentRows = await runReportingQuery(`
          SELECT
            UPPER(LTRIM(RTRIM(CAST(l.DO_Piece AS NVARCHAR(64))))) AS piece,
            UPPER(LTRIM(RTRIM(CAST(l.CT_Num AS NVARCHAR(64))))) AS customerCode,
            MAX(NULLIF(LTRIM(RTRIM(CAST(ct.CT_Intitule AS NVARCHAR(255)))), '')) AS customerName,
            MAX(h.cbCreation) AS invoiceCreatedAt,
            MIN(ta.TA_Date) AS ticketDate,
            MIN(ta.ticketHeureNum) AS ticketHeureNum,
            SUM(${amountHtExpr}) AS amountHt
          FROM ${TABLE_SALES_LINES} l
          LEFT JOIN ${TABLE_SUPPLIERS} ct ON ct.CT_Num = l.CT_Num
          LEFT JOIN ${TABLE_DOC_HEADERS} h
            ON h.DO_Domaine = l.DO_Domaine
            AND h.DO_Type = l.DO_Type
            AND h.DO_Piece = l.DO_Piece
          LEFT JOIN (
            SELECT DO_Piece, MIN(TA_Date) AS TA_Date, MIN(CAST(TA_Heure AS bigint)) AS ticketHeureNum
            FROM ${TABLE_TICKETS}
            GROUP BY DO_Piece
          ) ta ON ta.DO_Piece = l.DO_Piece
          WHERE ISNULL(LTRIM(RTRIM(CAST(l.DO_Piece AS NVARCHAR(64)))), '') <> ''
            AND l.${SAGE_SALES_DATE_SQL} >= @currentFrom
            AND l.${SAGE_SALES_DATE_SQL} < DATEADD(day, 1, @currentTo)
            AND ${SAGE_SALES_TODAY_BASE_FILTER.replace(/\bDO_Domaine\b/g, 'l.DO_Domaine').replace(/\bDO_Type\b/g, 'l.DO_Type')}
          GROUP BY
            UPPER(LTRIM(RTRIM(CAST(l.DO_Piece AS NVARCHAR(64))))),
            UPPER(LTRIM(RTRIM(CAST(l.CT_Num AS NVARCHAR(64)))))
        `, { currentFrom: currentFromSql, currentTo: currentToSql });
        // ticketHeureNum est un entier HHMMSS brut (ex: 171506) : on en extrait "HH:mm" par simple
        // arithmétique, sans jamais passer par un objet Date — donc aucun souci de fuseau possible.
        // Le tri utilise TA_Date+heure quand dispo (ordre réel des ventes), sinon la date de facturation.
        const recentOrders = (recentRows || [])
          .map((r) => {
            const heureNum = r?.ticketHeureNum !== null && r?.ticketHeureNum !== undefined ? Number(r.ticketHeureNum) : null;
            const hasTicket = Number.isFinite(heureNum);
            const hh = hasTicket ? Math.floor(heureNum / 10000) % 24 : null;
            const mm = hasTicket ? Math.floor(heureNum / 100) % 100 : null;
            const createdAtLabel = hasTicket ? `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}` : null;
            const sortDateSql = hasTicket && r?.ticketDate ? toSqlDateOnly(new Date(r.ticketDate)) : null;
            const sortKey = sortDateSql
              ? new Date(`${sortDateSql}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00`).getTime()
              : (r?.invoiceCreatedAt ? new Date(r.invoiceCreatedAt).getTime() : 0);
            // Pas de ticket (facture directe/comptant, sans passage caisse) : cbCreation de l'entête est
            // alors la seule info dispo et reflète bien la saisie réelle — on l'affiche en "≈HH:mm" pour
            // signaler que ce n'est pas une heure de ticket de caisse. Extraction via accesseurs UTC
            // (même précaution que pour ticketHeureNum : jamais de conversion de fuseau ici).
            let fallbackLabel = null;
            if (!hasTicket && r?.invoiceCreatedAt) {
              const invD = new Date(r.invoiceCreatedAt);
              if (!Number.isNaN(invD.getTime())) {
                fallbackLabel = `≈${String(invD.getUTCHours()).padStart(2, '0')}:${String(invD.getUTCMinutes()).padStart(2, '0')}`;
              }
            }
            return {
              piece: String(r?.piece || ''),
              customerName: String(r?.customerName || '').trim() || String(r?.customerCode || '').trim() || 'Client comptoir',
              createdAtLabel: createdAtLabel || fallbackLabel,
              amountHt: Math.max(0, toNum(r?.amountHt)),
              _sortKey: sortKey,
            };
          })
          .sort((a, b) => b._sortKey - a._sortKey)
          .slice(0, recentLimit)
          .map(({ _sortKey, ...o }) => o);

        // 4) Top produits (période courante).
        const productRows = await runReportingQuery(`
          SELECT
            UPPER(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64))))) AS ref,
            MAX(COALESCE(
              NULLIF(LTRIM(RTRIM(CAST(l.DL_Design AS NVARCHAR(255)))), ''),
              NULLIF(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(255)))), '')
            )) AS designation,
            MAX(NULLIF(LTRIM(RTRIM(CAST(ar.FA_CodeFamille AS NVARCHAR(11)))), '')) AS familyCode,
            SUM(CASE WHEN TRY_CONVERT(float, l.DL_Qte) IS NULL THEN 0 ELSE TRY_CONVERT(float, l.DL_Qte) END) AS qty,
            SUM(${amountHtExpr}) AS amountHt
          FROM ${TABLE_SALES_LINES} l
          LEFT JOIN ${TABLE_PRODUCTS} ar ON ar.AR_Ref = l.AR_Ref
          WHERE ISNULL(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64)))), '') <> ''
            AND l.${SAGE_SALES_DATE_SQL} >= @currentFrom
            AND l.${SAGE_SALES_DATE_SQL} < DATEADD(day, 1, @currentTo)
            AND ${SAGE_SALES_TODAY_BASE_FILTER}
          GROUP BY UPPER(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64)))))
        `, { currentFrom: currentFromSql, currentTo: currentToSql });
        const topProducts = (productRows || [])
          .map((r) => {
            const code = String(r?.familyCode || '').trim();
            return {
              ref: String(r?.ref || ''),
              designation: String(r?.designation || r?.ref || '').trim(),
              familyLabel: (code && familyLabelByCode.get(code)) || code || 'Autre',
              qty: Math.max(0, toNum(r?.qty)),
              amountHt: Math.max(0, toNum(r?.amountHt)),
            };
          })
          .sort((a, b) => b.qty - a.qty || b.amountHt - a.amountHt)
          .slice(0, topLimit);

        // Bons de Commande (DO_Type=1) et Préparations de Livraison (DO_Type=2) du jour : ni l'un ni
        // l'autre n'est une vente (donc hors CA/KPI), mais utile de les voir comme activité en cours.
        // Devis (DO_Type=0) volontairement exclu de cet aperçu aussi (demande explicite : pas de devis).
        let pendingDocsToday = null;
        if (isToday) {
          const pendingRows = await runReportingQuery(`
            SELECT DO_Type, COUNT(DISTINCT UPPER(LTRIM(RTRIM(CAST(DO_Piece AS NVARCHAR(64)))))) AS n
            FROM ${TABLE_SALES_LINES}
            WHERE DO_Domaine = 0 AND DO_Type IN (1, 2)
              AND ${SAGE_SALES_DATE_SQL} >= @todaySql AND ${SAGE_SALES_DATE_SQL} < DATEADD(day, 1, @todaySql)
            GROUP BY DO_Type
          `, { todaySql });
          const byType = new Map((pendingRows || []).map((r) => [Number(r.DO_Type), Number(r.n) || 0]));
          pendingDocsToday = {
            commandes: byType.get(1) || 0,
            livraisons: byType.get(2) || 0,
          };
        }

        // Estimation caisse en direct (TTC) pour AUJOURD'HUI uniquement : F_CREGLEMENT est alimenté en
        // temps réel (paiement au moment du passage en caisse), contrairement à F_DOCLIGNE dont le
        // document de vente n'est créé qu'à la clôture de caisse — vérifié le 08/09/2026 : 21 tickets
        // payés dans la journée, seulement 5 documents de vente créés à ce moment-là. C'est une
        // ESTIMATION TTC (les règlements ne portent pas le détail HT) affichée à part du CA HT officiel,
        // qui reste la seule source fiable une fois la clôture passée.
        let cashRegisterToday = null;
        if (isToday) {
          const cregRows = await runReportingQuery(`
            SELECT
              CAST(${SAGE_PAYMENTS_TIME_SQL} AS bigint) / 10000 AS hourOfDay,
              CAST(${SAGE_PAYMENTS_TIME_SQL} AS bigint) AS heureNum,
              ${SAGE_PAYMENTS_AMOUNT_SQL} AS montant,
              c.RG_Piece AS piece,
              c.RG_Libelle AS libelle,
              ISNULL(NULLIF(LTRIM(RTRIM(CAST(p.R_Intitule AS NVARCHAR(120)))), ''), 'Autre') AS mode
            FROM ${TABLE_PAYMENTS} c
            LEFT JOIN P_REGLEMENT p ON p.cbIndice = c.N_Reglement
            WHERE c.${SAGE_PAYMENTS_DATE_SQL} >= @todaySql
              AND c.${SAGE_PAYMENTS_DATE_SQL} < DATEADD(day, 1, @todaySql)
              AND c.RG_TypeReg = 0
          `, { todaySql });
          const byHour = new Map();
          let totalTtc = 0;
          (cregRows || []).forEach((r) => {
            const h = Number(r.hourOfDay);
            const amt = toNum(r.montant);
            totalTtc += amt;
            if (Number.isFinite(h)) byHour.set(h, (byHour.get(h) || 0) + amt);
          });
          let cumulative = 0;
          const hourly = [];
          for (let h = HOUR_MIN; h <= HOUR_MAX; h += 1) {
            cumulative += byHour.get(h) || 0;
            hourly.push({ x: h, label: `${h}h`, amountTtc: Math.round(cumulative) });
          }
          // N° de ticket : extrait du libellé "Règlt ticket 61521 du 08/09/26" (pas de colonne dédiée
          // avant clôture). Certains règlements n'ont pas ce libellé (ex: RC000207665, RC000207658) —
          // dans ce cas on n'a PAS de numéro de ticket, juste le n° du règlement (RC...) : isTicket
          // permet au front de ne pas afficher ça comme si c'était un ticket.
          const ticketNoRe = /ticket\s+(\d+)/i;
          const tickets = (cregRows || [])
            .map((r) => {
              const heureNum = Number(r.heureNum);
              const hh = Math.floor(heureNum / 10000) % 24;
              const mm = Math.floor(heureNum / 100) % 100;
              const m = ticketNoRe.exec(String(r.libelle || ''));
              return {
                isTicket: !!m,
                ticketNo: m ? m[1] : '',
                reglementRef: String(r.piece || '').trim(),
                heureLabel: `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`,
                heureNum,
                amountTtc: Math.max(0, toNum(r.montant)),
                mode: String(r.mode || '').trim(),
              };
            })
            .sort((a, b) => b.heureNum - a.heureNum);
          cashRegisterToday = {
            amountTtc: Math.round(totalTtc),
            ticketCount: (cregRows || []).length,
            hourly,
            tickets,
          };
        }

        return {
          generatedAt: new Date().toISOString(),
          granularity,
          isToday,
          cashRegisterToday,
          pendingDocsToday,
          current: { from: currentFromSql, to: currentToSql, label: periodLabel(currentFromSql, currentToSql) },
          previous: { from: prevFromSql, to: prevToSql, label: periodLabel(prevFromSql, prevToSql) },
          previousYear: { from: yearAgoFromSql, to: yearAgoToSql, label: periodLabelWithYear(yearAgoFromSql, yearAgoToSql) },
          kpi: {
            current: kpiCurrent,
            previous: kpiPrevious,
            previousYear: kpiYearAgo,
            trend: {
              amountHtPct: pctDelta(kpiCurrent.amountHt, kpiPrevious.amountHt),
              docsPct: pctDelta(kpiCurrent.docs, kpiPrevious.docs),
              qtyPct: pctDelta(kpiCurrent.qty, kpiPrevious.qty),
              panierMoyenPct: pctDelta(kpiCurrent.panierMoyen, kpiPrevious.panierMoyen),
            },
            trendYoy: {
              amountHtPct: pctDelta(kpiCurrent.amountHt, kpiYearAgo.amountHt),
              docsPct: pctDelta(kpiCurrent.docs, kpiYearAgo.docs),
              qtyPct: pctDelta(kpiCurrent.qty, kpiYearAgo.qty),
              panierMoyenPct: pctDelta(kpiCurrent.panierMoyen, kpiYearAgo.panierMoyen),
            },
          },
          chart,
          categories,
          recentOrders,
          topProducts,
        };
      },
    });

    res.json({ ok: true, ...payload });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'sage', message: error.message });
  }
});

const cashPaymentScope = (alias) => `${alias}.RG_TypeReg IN (0, 1) AND ISNULL(${alias}.CA_No, 0) > 0`;

app.get('/api/sage/sales-kpi', async (req, res) => {
  try {
    const skipCache = req.query.nocache === '1';
    const cacheKey = makeCacheKey('sage/sales-kpi', req.originalUrl);
    const payload = await cachedFetch({
      key: cacheKey,
      ttlMs: CACHE_TTL_KPI_MS,
      skipCache,
      fetcher: async () => {
        const now = new Date();
        const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const dayEnd = new Date(dayStart);
        dayEnd.setDate(dayEnd.getDate() + 1);
        const weekDay = (dayStart.getDay() + 6) % 7; // lundi=0
        const weekStart = new Date(dayStart);
        weekStart.setDate(weekStart.getDate() - weekDay);
        const nextWeekStart = new Date(weekStart);
        nextWeekStart.setDate(nextWeekStart.getDate() + 7);
        const prevWeekStart = new Date(weekStart);
        prevWeekStart.setDate(prevWeekStart.getDate() - 7);
        const toSqlDate = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        const dayStartSql = toSqlDate(dayStart);
        const weekStartSql = toSqlDate(weekStart);
        const nextWeekStartSql = toSqlDate(nextWeekStart);
        const prevWeekStartSql = toSqlDate(prevWeekStart);

        // Basculé sur HOUSE_REPORTING (synchro ~60s) — voir /api/sage/promotions.
        const aggRows = await runReportingQuery(`
          ;WITH base AS (
            SELECT
              TRY_CONVERT(date, c.${SAGE_PAYMENTS_DATE_SQL}) AS DocDay,
              0 AS Qty,
              ISNULL(TRY_CONVERT(float, c.${SAGE_PAYMENTS_AMOUNT_SQL}), 0) AS Amount
            FROM ${TABLE_PAYMENTS} c
            WHERE TRY_CONVERT(date, c.${SAGE_PAYMENTS_DATE_SQL}) >= TRY_CONVERT(date, '${prevWeekStartSql}', 23)
              AND TRY_CONVERT(date, c.${SAGE_PAYMENTS_DATE_SQL}) < TRY_CONVERT(date, '${nextWeekStartSql}', 23)
              AND ${cashPaymentScope('c')}
          )
          SELECT
            SUM(CASE WHEN DocDay = TRY_CONVERT(date, '${dayStartSql}', 23) THEN Amount ELSE 0 END) AS todayAmount,
            SUM(CASE WHEN DocDay = TRY_CONVERT(date, '${dayStartSql}', 23) THEN Qty ELSE 0 END) AS todayQty,
            COUNT(CASE WHEN DocDay = TRY_CONVERT(date, '${dayStartSql}', 23) THEN 1 END) AS todayDocs,
            SUM(CASE WHEN DocDay >= TRY_CONVERT(date, '${weekStartSql}', 23) AND DocDay < TRY_CONVERT(date, '${nextWeekStartSql}', 23) THEN Amount ELSE 0 END) AS weekAmount,
            SUM(CASE WHEN DocDay >= TRY_CONVERT(date, '${weekStartSql}', 23) AND DocDay < TRY_CONVERT(date, '${nextWeekStartSql}', 23) THEN Qty ELSE 0 END) AS weekQty,
            COUNT(CASE WHEN DocDay >= TRY_CONVERT(date, '${weekStartSql}', 23) AND DocDay < TRY_CONVERT(date, '${nextWeekStartSql}', 23) THEN 1 END) AS weekDocs,
            SUM(CASE WHEN DocDay >= TRY_CONVERT(date, '${prevWeekStartSql}', 23) AND DocDay < TRY_CONVERT(date, '${weekStartSql}', 23) THEN Amount ELSE 0 END) AS prevWeekAmount,
            SUM(CASE WHEN DocDay >= TRY_CONVERT(date, '${prevWeekStartSql}', 23) AND DocDay < TRY_CONVERT(date, '${weekStartSql}', 23) THEN Qty ELSE 0 END) AS prevWeekQty,
            COUNT(CASE WHEN DocDay >= TRY_CONVERT(date, '${prevWeekStartSql}', 23) AND DocDay < TRY_CONVERT(date, '${weekStartSql}', 23) THEN 1 END) AS prevWeekDocs,
            MAX(DocDay) AS lastDocDay
          FROM base
        `);

        const a = aggRows?.[0] || {};
        const toNum = v => {
          const n = Number(v || 0);
          return Number.isFinite(n) ? n : 0;
        };
        const dayAgg = {
          amountHt: toNum(a.todayAmount),
          qty: toNum(a.todayQty),
          docs: toNum(a.todayDocs),
        };
        const weekAgg = {
          amountHt: toNum(a.weekAmount),
          qty: toNum(a.weekQty),
          docs: toNum(a.weekDocs),
        };
        const prevWeekAgg = {
          amountHt: toNum(a.prevWeekAmount),
          qty: toNum(a.prevWeekQty),
          docs: toNum(a.prevWeekDocs),
        };
        const weekDeltaAmount = weekAgg.amountHt - prevWeekAgg.amountHt;
        const weekDeltaPct = prevWeekAgg.amountHt > 0 ? (weekDeltaAmount / prevWeekAgg.amountHt) * 100 : null;
        const lastDocDate = a?.lastDocDay ? new Date(a.lastDocDay).toISOString() : null;

        return {
          generatedAt: new Date().toISOString(),
          periods: {
            dayStart: dayStart.toISOString(),
            dayEnd: new Date(dayEnd.getTime() - 1).toISOString(),
            weekStart: weekStart.toISOString(),
            weekEnd: new Date(nextWeekStart.getTime() - 1).toISOString(),
            prevWeekStart: prevWeekStart.toISOString(),
            prevWeekEnd: new Date(weekStart.getTime() - 1).toISOString(),
          },
          today: dayAgg,
          weekCurrent: weekAgg,
          weekPrevious: prevWeekAgg,
          weekDeltaAmount,
          weekDeltaPct,
          lastDocDate,
        };
      },
    });
    res.json({ ok: true, ...payload });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'sage', message: error.message });
  }
});

app.get('/api/sage/sales-today-kpi', async (req, res) => {
  try {
    const skipCache = req.query.nocache === '1';
    const toSqlDate = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const parseIsoDay = value => {
      const s = String(value || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
      const d = new Date(`${s}T00:00:00`);
      if (Number.isNaN(d.getTime())) return null;
      return s;
    };
    const now = new Date();
    const todaySql = toSqlDate(now);
    const fromSql = parseIsoDay(req.query.from) || todaySql;
    const toSql = parseIsoDay(req.query.to) || todaySql;
    const startSql = fromSql <= toSql ? fromSql : toSql;
    const endSql = fromSql <= toSql ? toSql : fromSql;

    const cacheKey = makeCacheKey('sage/sales-today-kpi', `${startSql}|${endSql}|${req.originalUrl}`);
    const payload = await cachedFetch({
      key: cacheKey,
      ttlMs: CACHE_TTL_KPI_MS,
      skipCache,
      fetcher: async () => {
        // Scan complet de F_DOCLIGNE à chaque appel (filtre de date non-sargable) :
        // basculé sur HOUSE_REPORTING pour ne plus charger SRV-SAGE (voir /api/sage/promotions).
        const rows = await runReportingQuery(`
          SELECT
            COUNT(DISTINCT UPPER(LTRIM(RTRIM(CAST(l.DO_Piece AS NVARCHAR(64)))))) AS docs,
            SUM(CASE WHEN TRY_CONVERT(float, l.DL_Qte) IS NULL THEN 0 ELSE TRY_CONVERT(float, l.DL_Qte) END) AS qty,
            SUM(
              CASE
                WHEN TRY_CONVERT(float, l.DL_MontantHT) IS NOT NULL THEN TRY_CONVERT(float, l.DL_MontantHT)
                WHEN TRY_CONVERT(float, l.DL_PrixUnitaire) IS NOT NULL AND TRY_CONVERT(float, l.DL_Qte) IS NOT NULL
                  THEN TRY_CONVERT(float, l.DL_PrixUnitaire) * TRY_CONVERT(float, l.DL_Qte)
                WHEN TRY_CONVERT(float, l.DL_MontantTTC) IS NOT NULL THEN TRY_CONVERT(float, l.DL_MontantTTC)
                WHEN TRY_CONVERT(float, l.DL_PUTTC) IS NOT NULL AND TRY_CONVERT(float, l.DL_Qte) IS NOT NULL
                  THEN TRY_CONVERT(float, l.DL_PUTTC) * TRY_CONVERT(float, l.DL_Qte)
                ELSE 0
              END
            ) AS amountHt,
            MAX(TRY_CONVERT(datetime, l.${SAGE_SALES_DATE_SQL})) AS lastDocDate
          FROM ${TABLE_SALES_LINES} l
          WHERE ISNULL(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64)))), '') <> ''
            AND TRY_CONVERT(date, l.${SAGE_SALES_DATE_SQL}) >= TRY_CONVERT(date, '${startSql}', 23)
            AND TRY_CONVERT(date, l.${SAGE_SALES_DATE_SQL}) <= TRY_CONVERT(date, '${endSql}', 23)
            AND ${SAGE_SALES_TODAY_BASE_FILTER}
        `);
        const r = rows?.[0] || {};
        const toNum = (v) => {
          const n = Number(v || 0);
          return Number.isFinite(n) ? n : 0;
        };
        return {
          generatedAt: new Date().toISOString(),
          from: startSql,
          to: endSql,
          totals: {
            amountHt: Math.max(0, toNum(r?.amountHt)),
            qty: Math.max(0, toNum(r?.qty)),
            docs: Math.max(0, toNum(r?.docs)),
          },
          lastDocDate: r?.lastDocDate ? new Date(r.lastDocDate).toISOString() : null,
        };
      },
    });
    res.json({ ok: true, ...payload });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'sage', message: error.message });
  }
});

app.get('/api/sage/sales-today-products', async (req, res) => {
  try {
    const skipCache = req.query.nocache === '1';
    const clientType = String(req.query.clientType || '').trim().toLowerCase();
    const validClientTypes = ['all', 'pro', 'retail'];
    const filterClientType = validClientTypes.includes(clientType) ? clientType : 'all';
    const toSqlDate = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const parseIsoDay = value => {
      const s = String(value || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
      const d = new Date(`${s}T00:00:00`);
      if (Number.isNaN(d.getTime())) return null;
      return s;
    };
    const now = new Date();
    const todaySql = toSqlDate(now);
    const fromSql = parseIsoDay(req.query.from) || todaySql;
    const toSql = parseIsoDay(req.query.to) || todaySql;
    const limit = Math.max(1, Math.min(Number(req.query.limit || 200), 1000));
    const startSql = fromSql <= toSql ? fromSql : toSql;
    const endSql = fromSql <= toSql ? toSql : fromSql;

    const cacheKey = makeCacheKey('sage/sales-today-products', `${startSql}|${endSql}|${limit}|${filterClientType}|${req.originalUrl}`);
    const payload = await cachedFetch({
      key: cacheKey,
      ttlMs: CACHE_TTL_SHORT_MS,
      skipCache,
      fetcher: async () => {
        // Scan complet de F_DOCLIGNE + jointure F_COMPTET à chaque appel : basculé sur
        // HOUSE_REPORTING (voir /api/sage/promotions et /api/sage/sales-today-kpi).
        const detailRows = await runReportingQuery(`
          SELECT
            UPPER(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64))))) AS ref,
            UPPER(LTRIM(RTRIM(CAST(l.CT_Num AS NVARCHAR(64))))) AS customerCode,
            MAX(NULLIF(LTRIM(RTRIM(CAST(ct.CT_Intitule AS NVARCHAR(255)))), '')) AS customerName,
            MAX(
              COALESCE(
                NULLIF(LTRIM(RTRIM(CAST(l.DL_Design AS NVARCHAR(255)))), ''),
                NULLIF(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(255)))), ''),
                NULLIF(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(255)))), '')
              )
            ) AS designation,
            SUM(CASE WHEN TRY_CONVERT(float, l.DL_Qte) IS NULL THEN 0 ELSE TRY_CONVERT(float, l.DL_Qte) END) AS qty,
            COUNT(DISTINCT UPPER(LTRIM(RTRIM(CAST(l.DO_Piece AS NVARCHAR(64)))))) AS docs,
            SUM(
              CASE
                WHEN TRY_CONVERT(float, l.DL_MontantHT) IS NOT NULL THEN TRY_CONVERT(float, l.DL_MontantHT)
                WHEN TRY_CONVERT(float, l.DL_PrixUnitaire) IS NOT NULL AND TRY_CONVERT(float, l.DL_Qte) IS NOT NULL
                  THEN TRY_CONVERT(float, l.DL_PrixUnitaire) * TRY_CONVERT(float, l.DL_Qte)
                WHEN TRY_CONVERT(float, l.DL_MontantTTC) IS NOT NULL THEN TRY_CONVERT(float, l.DL_MontantTTC)
                WHEN TRY_CONVERT(float, l.DL_PUTTC) IS NOT NULL AND TRY_CONVERT(float, l.DL_Qte) IS NOT NULL
                  THEN TRY_CONVERT(float, l.DL_PUTTC) * TRY_CONVERT(float, l.DL_Qte)
                ELSE 0
              END
            ) AS amountHt,
            MAX(TRY_CONVERT(datetime, l.${SAGE_SALES_DATE_SQL})) AS lastDocDate
          FROM ${TABLE_SALES_LINES} l
          LEFT JOIN ${TABLE_SUPPLIERS} ct ON ct.CT_Num = l.CT_Num
          WHERE ISNULL(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64)))), '') <> ''
            AND TRY_CONVERT(date, l.${SAGE_SALES_DATE_SQL}) >= TRY_CONVERT(date, '${startSql}', 23)
            AND TRY_CONVERT(date, l.${SAGE_SALES_DATE_SQL}) <= TRY_CONVERT(date, '${endSql}', 23)
            AND ${SAGE_SALES_TODAY_BASE_FILTER}
          GROUP BY
            UPPER(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64))))),
            UPPER(LTRIM(RTRIM(CAST(l.CT_Num AS NVARCHAR(64)))))
          ORDER BY SUM(CASE WHEN TRY_CONVERT(float, l.DL_Qte) IS NULL THEN 0 ELSE TRY_CONVERT(float, l.DL_Qte) END) DESC
        `);

        const toNum = (v) => {
          const n = Number(v || 0);
          return Number.isFinite(n) ? n : 0;
        };

        // Aggregate by product and client type
        const productMap = new Map();
        (detailRows || []).forEach((row) => {
          const ref = String(row?.ref || '').trim().toUpperCase();
          const customerCode = String(row?.customerCode || '').trim().toUpperCase();
          const customerName = String(row?.customerName || '').trim();
          const qty = toNum(row?.qty);
          const docs = toNum(row?.docs);
          const amountHt = toNum(row?.amountHt);

          if (!ref) return;

          const isPro = isProfessionalCustomerMarker({ customerCode, customerName });
          const product = productMap.get(ref) || {
            ref,
            designation: String(row?.designation || row?.ref || '').trim(),
            qty: 0,
            docs: 0,
            amountHt: 0,
            qtyPro: 0,
            docsPro: 0,
            amountHtPro: 0,
            qtyRetail: 0,
            docsRetail: 0,
            amountHtRetail: 0,
            lastDocDate: null,
          };

          product.qty += qty;
          product.docs += docs;
          product.amountHt += amountHt;

          if (isPro) {
            product.qtyPro += qty;
            product.docsPro += docs;
            product.amountHtPro += amountHt;
          } else {
            product.qtyRetail += qty;
            product.docsRetail += docs;
            product.amountHtRetail += amountHt;
          }

          // Keep the most recent date
          const currentDate = row?.lastDocDate ? new Date(row.lastDocDate).getTime() : 0;
          const existingDate = product.lastDocDate ? new Date(product.lastDocDate).getTime() : 0;
          if (currentDate > existingDate) {
            product.lastDocDate = row?.lastDocDate;
          }

          productMap.set(ref, product);
        });

        // Filter by client type and sort
        let rows = Array.from(productMap.values());
        if (filterClientType === 'pro') {
          rows = rows.filter(p => p.qtyPro > 0);
          rows.sort((a, b) => b.qtyPro - a.qtyPro || b.amountHtPro - a.amountHtPro);
        } else if (filterClientType === 'retail') {
          rows = rows.filter(p => p.qtyRetail > 0);
          rows.sort((a, b) => b.qtyRetail - a.qtyRetail || b.amountHtRetail - a.amountHtRetail);
        } else {
          rows.sort((a, b) => b.qty - a.qty || b.amountHt - a.amountHt);
        }

        // Apply report filters and ordering before the limit, across all products.
        const selection = selectSalesTableRows(rows, { ref: req.query.ref, sort: req.query.sort, direction: req.query.direction, limit });
        const totalCount = selection.totalCount;
        rows = selection.rows;

        const list = rows.map((r) => ({
          ref: String(r?.ref || '').trim(),
          designation: String(r?.designation || r?.ref || '').trim(),
          qty: Math.max(0, r.qty),
          docs: Math.max(0, r.docs),
          amountHt: Math.max(0, r.amountHt),
          lastDocDate: r?.lastDocDate ? new Date(r.lastDocDate).toISOString() : null,
          qtyPro: Math.max(0, r.qtyPro),
          docsPro: Math.max(0, r.docsPro),
          amountHtPro: Math.max(0, r.amountHtPro),
          qtyRetail: Math.max(0, r.qtyRetail),
          docsRetail: Math.max(0, r.docsRetail),
          amountHtRetail: Math.max(0, r.amountHtRetail),
        }));

        return {
          generatedAt: new Date().toISOString(),
          from: startSql,
          to: endSql,
          clientType: filterClientType,
          totalCount,
          totals: {
            qty: list.reduce((s, r) => s + toNum(r.qty), 0),
            docs: list.reduce((s, r) => s + toNum(r.docs), 0),
            amountHt: list.reduce((s, r) => s + toNum(r.amountHt), 0),
            qtyPro: list.reduce((s, r) => s + toNum(r.qtyPro), 0),
            docsPro: list.reduce((s, r) => s + toNum(r.docsPro), 0),
            amountHtPro: list.reduce((s, r) => s + toNum(r.amountHtPro), 0),
            qtyRetail: list.reduce((s, r) => s + toNum(r.qtyRetail), 0),
            docsRetail: list.reduce((s, r) => s + toNum(r.docsRetail), 0),
            amountHtRetail: list.reduce((s, r) => s + toNum(r.amountHtRetail), 0),
          },
          count: list.length,
          rows: list,
        };
      },
    });
    res.json({ ok: true, ...payload });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'sage', message: error.message });
  }
});

// Rapport du jour (même logique/chiffres que l'email d'encaissement) + cumul du mois en cours,
// pour alimenter la page "House Insight" (Artifact) liée depuis l'email. Lecture jour = prod (léger,
// même requête que l'email existant) ; cumul mois = HOUSE_REPORTING (scan plus large, cf. leçons de
// cette session sur ne pas taper la prod pour des requêtes multi-jours).
async function buildEncaissementReportWithMonth(dayValue = '') {
  const toSqlDate = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const now = new Date();
  const daySql = parseIsoDayValue(dayValue) || toSqlDate(now);
  const dayDate = new Date(`${daySql}T00:00:00`);
  const monthStartSql = `${dayDate.getFullYear()}-${String(dayDate.getMonth() + 1).padStart(2, '0')}-01`;

  const report = await buildEncaissementReportForDay({ daySql });

  const monthRows = await runReportingQuery(`
    SELECT
      TRY_CONVERT(date, c.${SAGE_PAYMENTS_DATE_SQL}) AS PayDay,
      SUM(ISNULL(TRY_CONVERT(float, c.${SAGE_PAYMENTS_AMOUNT_SQL}), 0)) AS Amount,
      COUNT(*) AS RegCount
    FROM ${TABLE_PAYMENTS} c
    WHERE c.${SAGE_PAYMENTS_DATE_SQL} >= CONVERT(date, @monthStart, 23)
      AND c.${SAGE_PAYMENTS_DATE_SQL} < DATEADD(day, 1, CONVERT(date, @daySql, 23))
      AND c.RG_TypeReg IN (0, 1)
      AND ISNULL(c.CA_No, 0) > 0
    GROUP BY TRY_CONVERT(date, c.${SAGE_PAYMENTS_DATE_SQL})
    ORDER BY PayDay
  `, { monthStart: monthStartSql, daySql });

  const toNum = (v) => { const n = Number(v || 0); return Number.isFinite(n) ? n : 0; };
  const days = (monthRows || []).map((r) => ({
    day: toIsoDateOnly(r?.PayDay),
    amount: Math.max(0, toNum(r?.Amount)),
    regs: Math.max(0, toNum(r?.RegCount)),
  }));
  const monthTotalAmount = days.reduce((s, d) => s + d.amount, 0);
  const monthTotalRegs = days.reduce((s, d) => s + d.regs, 0);

  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    day: {
      daySql: report.daySql,
      dateLabel: report.dateLabel,
      totalAmount: report.totalAmount,
      totalRegs: report.totalRegs,
      panierMoyen: report.panierMoyen,
      modes: report.modes,
      settlement: report.settlement,
    },
    month: {
      monthSql: monthStartSql.slice(0, 7),
      monthLabel: dayDate.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' }),
      totalAmount: monthTotalAmount,
      totalRegs: monthTotalRegs,
      days,
    },
  };
}

app.get('/api/sage/encaissement-report-with-month', async (req, res) => {
  try {
    res.json(await buildEncaissementReportWithMonth(req.query.day || ''));
  } catch (error) {
    res.status(500).json({ ok: false, source: 'sage', message: error.message });
  }
});

app.get('/api/sage/encaissement-cahier', (req, res) => {
  const store = readJsonFileObjectSafe(ENCAISSEMENT_CAHIER_DB_PATH) || { reports: {}, months: {} };
  const requestedMonth = String(req.query.month || '').trim();
  const reports = Object.values(store?.reports && typeof store.reports === 'object' ? store.reports : {})
    .filter((report) => !requestedMonth || String(report?.daySql || '').startsWith(requestedMonth))
    .sort((a, b) => String(b?.daySql || '').localeCompare(String(a?.daySql || '')));
  const months = Object.entries(store?.months && typeof store.months === 'object' ? store.months : {})
    .map(([monthId, data]) => ({ monthId, monthLabel: String(data?.monthLabel || monthId) }))
    .sort((a, b) => b.monthId.localeCompare(a.monthId));
  res.json({ ok: true, updatedAt: store?.updatedAt || null, months, reports });
});

// Planificateur de campagnes : page web autonome (hors application), servie par le serveur central
// (mise à jour du code serveur sans installeur : npm run deploy:64:fast).
// En dev la page est dans public/ ; dans l'installeur, seul dist/ (copie de public/ par Vite) est embarqué.
// Sur le serveur central, WEB_DIST_DIR (dossier web du partage, alimenté par npm run deploy:64:ui) passe
// avant le dist/ de l'installeur : campagnes, portail, /sw.js, chat, inventaire… se mettent à jour
// en ~20 s sans installeur ni redémarrage. Toutes ces pages sont rangées à côté de campagnes/.
const CAMPAIGNS_PAGE_DIR = [
  path.join(__dirname, '..', 'public', 'campagnes'),
  path.join(WEB_DIST_DIR, 'campagnes'),
  path.join(__dirname, '..', 'dist', 'campagnes'),
].find((dir) => fs.existsSync(path.join(dir, 'index.html'))) || path.join(__dirname, '..', 'dist', 'campagnes');
// /campagne (adresse donnée aux utilisateurs : http://house/campagne) et /campagnes servent la même page.
app.get(['/campagne', '/campagne/', '/campagnes', '/campagnes/'], (_req, res) => {
  res.sendFile(path.join(CAMPAIGNS_PAGE_DIR, 'index.html'));
});
app.use('/campagnes', express.static(CAMPAIGNS_PAGE_DIR, { index: false, maxAge: 0 }));
// Inventaires magasin : /inventaire (vendeurs, mobile) et /inventaire/direction (contrôle et validation Sage).
const INVENTORY_PAGE_DIR = path.join(CAMPAIGNS_PAGE_DIR, '..', 'inventaire');
app.get(['/inventaire', '/inventaire/'], (_req, res) => res.sendFile(path.join(INVENTORY_PAGE_DIR, 'index.html')));
app.get(['/inventaire/direction', '/inventaire/direction/'], (_req, res) => res.sendFile(path.join(INVENTORY_PAGE_DIR, 'direction.html')));
app.use('/inventaire', express.static(INVENTORY_PAGE_DIR, { index: false, maxAge: 0 }));
app.use('/question', express.static(path.join(CAMPAIGNS_PAGE_DIR, '..', 'question'), { maxAge: 0 }));
// Encaissement hors ligne (démo) : page autonome, données fictives et Sage simulé dans le navigateur.
app.use('/encaissement', express.static(path.join(CAMPAIGNS_PAGE_DIR, '..', 'encaissement'), { maxAge: 0 }));
// Portail (page d'accueil de http://house, aussi /portail sur toute adresse) et sélecteur d'outils
// /portail/appbar.js inclus dans Campagnes et Inventaire.
// Création d’articles : application autonome, mêmes sessions et droits que le portail.
const ARTICLES_PAGE_DIR = path.join(CAMPAIGNS_PAGE_DIR, '..', 'articles');
app.use('/articles', (req, res, next) => {
  const identity = campaignsRouter.identify(req);
  if (identity.status === 401 || !identity.who && !identity.status) return res.redirect(302, '/');
  if (!articleIdentity(() => identity, req, res)) return;
  next();
}, express.static(ARTICLES_PAGE_DIR, { maxAge: 0 }));
const PORTAL_PAGE_DIR = path.join(CAMPAIGNS_PAGE_DIR, '..', 'portail');
app.get(['/portail', '/portail/'], (_req, res) => res.sendFile(path.join(PORTAL_PAGE_DIR, 'index.html')));
app.use('/portail', express.static(PORTAL_PAGE_DIR, { index: false, maxAge: 0 }));
// Appli installable : service worker à la racine (portée / : portail, Magasin, Campagnes) et manifest.
app.get('/sw.js', (_req, res) => {
  res.set({ 'Service-Worker-Allowed': '/', 'Cache-Control': 'no-cache' });
  res.type('application/javascript').sendFile(path.join(PORTAL_PAGE_DIR, 'sw.js'));
});
app.get('/manifest.webmanifest', (_req, res) => res.type('application/manifest+json').sendFile(path.join(PORTAL_PAGE_DIR, 'manifest.webmanifest')));
// Autorité de certification locale House Store (public/house-store-ca.crt), à installer une fois sur chaque
// téléphone ou PC pour que le HTTPS du serveur soit reconnu (appli installable). Marche à suivre : /certificat.
// Les deux adresses restent ouvertes en HTTP, port 80 compris (voir CERTIFICATE_PATHS).
app.get(['/certificat', '/certificat/'], (_req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.sendFile(path.join(CAMPAIGNS_PAGE_DIR, '..', 'certificat', 'index.html'));
});
app.get('/ca.crt', (req, res) => {
  // iPhone et iPad (qui se présente comme un Mac) : en pièce jointe, Safari rangerait le fichier dans
  // Téléchargements au lieu de proposer d'installer le profil.
  const disposition = /iPhone|iPad|iPod|Macintosh/.test(String(req.headers['user-agent'] || '')) ? 'inline' : 'attachment';
  res.setHeader('Content-Disposition', `${disposition}; filename="house-store-ca.crt"`);
  sendWebDistFile(res, path.join(WEB_DIST_DIR, 'house-store-ca.crt'), { cache: false });
});
// Messagerie interne (page /chat et bulle /chat/widget.js incluse dans Campagnes et House Insight).
app.use('/chat', express.static(path.join(CAMPAIGNS_PAGE_DIR, '..', 'chat'), { maxAge: 0 }));
// Studio Canva : volet produits (le volet Canva est ouvert à côté par House Insight).
app.use('/studio', express.static(path.join(CAMPAIGNS_PAGE_DIR, '..', 'studio'), { maxAge: 0 }));
// Icônes servies en local (pas de dépendance à un CDN sur le réseau du magasin).
app.use('/campagnes/vendor/fontawesome', express.static(
  path.join(__dirname, '..', 'node_modules', '@fortawesome', 'fontawesome-free'),
  { index: false, maxAge: '7d' }
));
// Codes-barres des étiquettes magasin (onglet Étiquettes & PLV).
app.use('/campagnes/vendor/jsbarcode', express.static(
  path.join(__dirname, '..', 'node_modules', 'jsbarcode', 'dist'),
  { index: false, maxAge: '7d' }
));

app.get('/cahier-encaissement', (_req, res) => {
  return res.sendFile(path.join(__dirname, '..', 'public', 'cahier-encaissement.html'));
  res.type('html').send(`<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Cahier d'encaissement HOUSE</title>
<style>
body{margin:0;background:#f4f1ed;color:#231f20;font-family:Inter,Arial,sans-serif}.wrap{max-width:1180px;margin:auto;padding:28px 18px 48px}
header{background:#231f20;color:#fff;border-radius:22px;padding:24px 26px;display:flex;justify-content:space-between;gap:18px;align-items:flex-end;flex-wrap:wrap}
h1{margin:0;font:800 34px Georgia,serif}.sub{color:#cbd5e1;margin-top:7px;font-size:13px}.controls{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
select,button{height:38px;border-radius:11px;border:1px solid #d7dce3;background:#fff;padding:0 12px;font-weight:700;color:#231f20}button{cursor:pointer;background:#ad813f;color:#fff;border-color:#ad813f}
.summary{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px;margin:16px 0}.card{background:#fff;border:1px solid #dde2e8;border-radius:16px;padding:14px}.label{font-size:10px;text-transform:uppercase;letter-spacing:.1em;color:#7b8794;font-weight:800}.value{font-size:24px;font-weight:900;margin-top:6px}.table{background:#fff;border:1px solid #dde2e8;border-radius:18px;overflow:auto}table{width:100%;border-collapse:collapse;min-width:840px}th,td{padding:12px 14px;text-align:left;border-bottom:1px solid #edf0f3;font-size:12px}th{font-size:10px;text-transform:uppercase;letter-spacing:.08em;color:#7b8794;background:#f8fafc}.amount{font-weight:900;color:#159669}.muted{color:#7b8794}.empty{text-align:center;padding:34px;color:#7b8794}.error{color:#b91c1c;background:#fef2f2;border:1px solid #fecaca;border-radius:12px;padding:12px;margin-top:14px}
</style></head><body><main class="wrap"><header><div><h1>Cahier d'encaissement</h1><div class="sub">Historique déterministe HubMarketing · sans agent IA</div></div><div class="controls"><select id="month"></select><button id="refresh">Actualiser</button></div></header><div id="status"></div><section id="summary" class="summary"></section><section class="table"><table><thead><tr><th>Date</th><th>CA</th><th>Règlements</th><th>Panier moyen</th><th>Espèces</th><th>Carte</th><th>Virement</th><th>Chèque</th></tr></thead><tbody id="rows"></tbody></table></section></main>
<script>
const fmt=new Intl.NumberFormat('fr-FR',{style:'currency',currency:'XPF',maximumFractionDigits:0});
const esc=(v)=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
async function load(){const month=document.querySelector('#month').value;const url='/api/sage/encaissement-cahier'+(month?'?month='+encodeURIComponent(month):'');try{const r=await fetch(url,{cache:'no-store'});const j=await r.json();if(!r.ok||!j.ok)throw new Error(j.message||('HTTP '+r.status));const select=document.querySelector('#month');const selected=month;if(!select.options.length){select.innerHTML='<option value="">Tous les mois</option>'+j.months.map(m=>'<option value="'+esc(m.monthId)+'">'+esc(m.monthLabel)+'</option>').join('');if(selected)select.value=selected;}const total=j.reports.reduce((s,x)=>s+Number(x.totalAmount||0),0);const regs=j.reports.reduce((s,x)=>s+Number(x.totalRegs||0),0);document.querySelector('#summary').innerHTML=[['Jours',j.reports.length],['Encaissements',fmt.format(total)],['Règlements',regs],['Mise à jour',j.updatedAt?new Date(j.updatedAt).toLocaleString('fr-FR'):'—']].map(x=>'<div class="card"><div class="label">'+esc(x[0])+'</div><div class="value">'+esc(x[1])+'</div></div>').join('');document.querySelector('#rows').innerHTML=j.reports.length?j.reports.map(x=>'<tr><td><b>'+esc(x.dateLabel||x.daySql)+'</b><div class="muted">'+esc(x.daySql)+'</div></td><td class="amount">'+fmt.format(Number(x.totalAmount||0))+'</td><td>'+esc(x.totalRegs||0)+'</td><td>'+fmt.format(Number(x.panierMoyen||0))+'</td><td>'+fmt.format(Number(x.modes?.especes||0))+'</td><td>'+fmt.format(Number(x.modes?.carte||0))+'</td><td>'+fmt.format(Number(x.modes?.virement||0))+'</td><td>'+fmt.format(Number(x.modes?.cheque||0))+'</td></tr>').join(''):'<tr><td colspan="8" class="empty">Aucun rapport enregistré.</td></tr>';document.querySelector('#status').innerHTML='';}catch(e){document.querySelector('#status').innerHTML='<div class="error">'+esc(e.message||e)+'</div>';}}
document.querySelector('#refresh').addEventListener('click',load);document.querySelector('#month').addEventListener('change',load);load();
</script></body></html>`);
});

app.post('/api/sage/encaissement-artifact-push-now', async (req, res) => {
  try {
    const resultText = await pushEncaissementReportToArtifact();
    res.json({ ok: true, result: resultText.slice(0, 500) });
  } catch (error) {
    res.status(500).json({ ok: false, message: String(error?.message || 'Push artifact échoué.') });
  }
});

app.get('/api/sage/payments-daily', async (req, res) => {
  try {
    const skipCache = req.query.nocache === '1';
    const toSqlDate = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const parseIsoDay = value => {
      const s = String(value || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
      const d = new Date(`${s}T00:00:00`);
      if (Number.isNaN(d.getTime())) return null;
      return s;
    };
    const now = new Date();
    const todaySql = toSqlDate(now);
    const defaultFrom = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 13);
    const fromSql = parseIsoDay(req.query.from) || toSqlDate(defaultFrom);
    const toSql = parseIsoDay(req.query.to) || todaySql;
    const startSql = fromSql <= toSql ? fromSql : toSql;
    const endSql = fromSql <= toSql ? toSql : fromSql;

    const cacheKey = makeCacheKey('sage/payments-daily', `${startSql}|${endSql}|${req.originalUrl}`);
    const payload = await cachedFetch({
      key: cacheKey,
      ttlMs: CACHE_TTL_SHORT_MS,
      skipCache,
      fetcher: async () => {
        // Basculé sur HOUSE_REPORTING (synchro ~60s, largement suffisant pour ce
        // dashboard) — voir /api/sage/promotions et /api/sage/sales-today-kpi.
        const rows = await runReportingQuery(`
          SELECT
            TRY_CONVERT(date, c.${SAGE_PAYMENTS_DATE_SQL}) AS PayDay,
            ISNULL(NULLIF(LTRIM(RTRIM(CAST(p.R_Intitule AS NVARCHAR(120)))), ''), '(Sans mode)') AS ModeReglement,
            SUM(ISNULL(TRY_CONVERT(float, c.${SAGE_PAYMENTS_AMOUNT_SQL}), 0)) AS Amount,
            COUNT(*) AS RegCount
          FROM ${TABLE_PAYMENTS} c
          LEFT JOIN P_REGLEMENT p ON p.cbIndice = c.N_Reglement
          WHERE TRY_CONVERT(date, c.${SAGE_PAYMENTS_DATE_SQL}) >= TRY_CONVERT(date, '${startSql}', 23)
            AND TRY_CONVERT(date, c.${SAGE_PAYMENTS_DATE_SQL}) <= TRY_CONVERT(date, '${endSql}', 23)
            AND ${cashPaymentScope('c')}
          GROUP BY
            TRY_CONVERT(date, c.${SAGE_PAYMENTS_DATE_SQL}),
            ISNULL(NULLIF(LTRIM(RTRIM(CAST(p.R_Intitule AS NVARCHAR(120)))), ''), '(Sans mode)')
          ORDER BY
            TRY_CONVERT(date, c.${SAGE_PAYMENTS_DATE_SQL}) DESC,
            ISNULL(NULLIF(LTRIM(RTRIM(CAST(p.R_Intitule AS NVARCHAR(120)))), ''), '(Sans mode)') ASC
        `);

        const toNum = v => {
          const n = Number(v || 0);
          return Number.isFinite(n) ? n : 0;
        };
        const byDay = new Map();
        (rows || []).forEach(r => {
          const d = r?.PayDay ? toSqlDate(new Date(r.PayDay)) : null;
          if (!d) return;
          const cur = byDay.get(d) || { day: d, totalAmount: 0, regs: 0, modes: [] };
          const amount = toNum(r?.Amount);
          const regs = toNum(r?.RegCount);
          cur.totalAmount += amount;
          cur.regs += regs;
          cur.modes.push({
            modeReglement: String(r?.ModeReglement || '(Sans mode)'),
            amount,
            regs,
          });
          byDay.set(d, cur);
        });

        const days = [...byDay.values()]
          .map(d => ({
            ...d,
            modes: (d.modes || []).sort((a, b) => b.amount - a.amount),
          }))
          .sort((a, b) => String(b.day).localeCompare(String(a.day)));
        const totalAmount = days.reduce((s, d) => s + toNum(d.totalAmount), 0);
        const totalRegs = days.reduce((s, d) => s + toNum(d.regs), 0);
        return {
          generatedAt: new Date().toISOString(),
          from: startSql,
          to: endSql,
          dayCount: days.length,
          totalAmount,
          totalRegs,
          days,
        };
      },
    });

    res.json({ ok: true, ...payload });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'sage', message: error.message });
  }
});

// Page « Encaissement du jour » : un jour (défaut aujourd'hui), même périmètre que le badge de la barre du
// haut (cashPaymentScope), avec le détail règlement par règlement, la courbe horaire et la comparaison
// avec le même jour de la semaine précédente.
app.get('/api/sage/day-cash', async (req, res) => {
  try {
    const payload = await getDayCashPayload(String(req.query.day || '').trim(), { skipCache: req.query.nocache === '1' });
    res.json({ ok: true, ...payload });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'sage', message: error.message });
  }
});
// Aussi utilisé par le point des encaissements de 12 h / 18 h (modules/push/cash-digest.js).
// Connecteur Sage distant : on lui demande les chiffres, comme le ferait le proxy /api/sage.
async function getDayCashPayload(raw = '', { skipCache = false } = {}) {
    if (isSageConnectorEnabled()) {
      const headers = { accept: 'application/json' };
      if (SAGE_CONNECTOR_API_KEY) headers['x-hubmarketing-key'] = SAGE_CONNECTOR_API_KEY;
      const upstream = await fetchWithTimeout(
        `${SAGE_CONNECTOR_URL}/api/sage/day-cash?day=${encodeURIComponent(raw)}${skipCache ? '&nocache=1' : ''}`,
        { headers },
        SAGE_CONNECTOR_TIMEOUT_MS,
      );
      const json = await upstream.json().catch(() => ({}));
      if (!upstream.ok || !json?.ok) throw new Error(json?.message || `Connecteur Sage : HTTP ${upstream.status}`);
      return json;
    }
    const toSqlDate = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const daySql = /^\d{4}-\d{2}-\d{2}$/.test(raw) && !Number.isNaN(new Date(`${raw}T00:00:00`).getTime()) ? raw : toSqlDate(new Date());
    const d0 = new Date(`${daySql}T00:00:00`);
    const weekAgoSql = toSqlDate(new Date(d0.getFullYear(), d0.getMonth(), d0.getDate() - 7));

    return cachedFetch({
      key: makeCacheKey('sage/day-cash', daySql),
      ttlMs: CACHE_TTL_SHORT_MS,
      skipCache,
      fetcher: async () => {
        const toNum = v => { const n = Number(v || 0); return Number.isFinite(n) ? n : 0; };
        const rows = await runReportingQuery(`
          SELECT
            TRY_CONVERT(date, c.${SAGE_PAYMENTS_DATE_SQL}) AS PayDay,
            CAST(ISNULL(c.${SAGE_PAYMENTS_TIME_SQL}, 0) AS bigint) AS heureNum,
            ISNULL(TRY_CONVERT(float, c.${SAGE_PAYMENTS_AMOUNT_SQL}), 0) AS montant,
            LTRIM(RTRIM(CAST(c.RG_Piece AS NVARCHAR(64)))) AS piece,
            LTRIM(RTRIM(CAST(c.RG_Libelle AS NVARCHAR(120)))) AS libelle,
            c.RG_TypeReg AS typeReg,
            c.CA_No AS caisseNo,
            ISNULL(NULLIF(LTRIM(RTRIM(CAST(p.R_Intitule AS NVARCHAR(120)))), ''), '(Sans mode)') AS mode
          FROM ${TABLE_PAYMENTS} c
          LEFT JOIN P_REGLEMENT p ON p.cbIndice = c.N_Reglement
          -- Plage directe sur la colonne (index utilisable) ; on ne garde ensuite que J et J-7.
          WHERE c.${SAGE_PAYMENTS_DATE_SQL} >= CONVERT(date, @weekAgoSql, 23)
            AND c.${SAGE_PAYMENTS_DATE_SQL} < DATEADD(day, 1, CONVERT(date, @daySql, 23))
            AND ${cashPaymentScope('c')}
        `, { daySql, weekAgoSql });

        const dayRows = [];
        const weekAgoRows = [];
        (rows || []).forEach((r) => {
          const d = r?.PayDay ? toSqlDate(new Date(r.PayDay)) : '';
          if (d === daySql) dayRows.push(r);
          else if (d === weekAgoSql) weekAgoRows.push(r);
        });

        const ticketNoRe = /ticket\s+(\d+)/i;
        const hourOf = (n) => Math.floor(toNum(n) / 10000) % 24;
        const payments = dayRows.map((r) => {
          const heureNum = toNum(r.heureNum);
          const hh = hourOf(heureNum);
          const mm = Math.floor(heureNum / 100) % 100;
          const m = ticketNoRe.exec(String(r.libelle || ''));
          return {
            heureNum,
            heureLabel: heureNum ? `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}` : '',
            ticketNo: m ? m[1] : '',
            reglementRef: String(r.piece || ''),
            libelle: String(r.libelle || ''),
            amount: toNum(r.montant),
            mode: String(r.mode || '(Sans mode)'),
            caisseNo: toNum(r.caisseNo),
            typeReg: toNum(r.typeReg),
          };
        }).sort((a, b) => b.heureNum - a.heureNum);

        const modeMap = new Map();
        payments.forEach((p) => {
          const cur = modeMap.get(p.mode) || { mode: p.mode, amount: 0, regs: 0 };
          cur.amount += p.amount;
          cur.regs += 1;
          modeMap.set(p.mode, cur);
        });
        const totalAmount = payments.reduce((s, p) => s + p.amount, 0);
        const modes = [...modeMap.values()]
          .sort((a, b) => b.amount - a.amount)
          .map((m) => ({ ...m, sharePct: totalAmount ? (m.amount / totalAmount) * 100 : 0 }));

        // Courbe horaire de 7 h à 20 h (élargie si des règlements tombent en dehors).
        // Règlement sans heure (RG_Heure = 0) : compté dans la première tranche affichée, sans étirer l'axe à 0 h.
        const timedHours = [...payments, ...weekAgoRows].filter((r) => toNum(r.heureNum) > 0).map((r) => hourOf(r.heureNum));
        const hMin = Math.min(7, ...timedHours);
        const hMax = Math.max(20, ...timedHours);
        const hourAmounts = (list) => {
          const map = new Map();
          list.forEach((r) => {
            const h = toNum(r.heureNum) > 0 ? hourOf(r.heureNum) : hMin;
            map.set(h, (map.get(h) || 0) + toNum(r.montant ?? r.amount));
          });
          return map;
        };
        const todayByHour = hourAmounts(payments);
        const weekAgoByHour = hourAmounts(weekAgoRows);
        let cum = 0;
        let cumPrev = 0;
        const hourly = [];
        for (let h = hMin; h <= hMax; h += 1) {
          const amount = todayByHour.get(h) || 0;
          const prev = weekAgoByHour.get(h) || 0;
          cum += amount;
          cumPrev += prev;
          hourly.push({ hour: h, amount, cumulative: cum, weekAgoAmount: prev, weekAgoCumulative: cumPrev });
        }

        const caisses = [...new Set(payments.map((p) => p.caisseNo).filter(Boolean))].sort((a, b) => a - b);
        const weekAgoTotal = weekAgoRows.reduce((s, r) => s + toNum(r.montant), 0);
        return {
          generatedAt: new Date().toISOString(),
          day: daySql,
          isToday: daySql === toSqlDate(new Date()),
          totalAmount,
          regs: payments.length,
          averageAmount: payments.length ? totalAmount / payments.length : 0,
          biggest: payments.reduce((best, p) => (!best || p.amount > best.amount ? p : best), null),
          lastPaymentAt: payments[0]?.heureLabel || '',
          caisses,
          weekAgo: {
            day: weekAgoSql,
            totalAmount: weekAgoTotal,
            regs: weekAgoRows.length,
            deltaPct: weekAgoTotal ? ((totalAmount - weekAgoTotal) / weekAgoTotal) * 100 : null,
          },
          modes,
          hourly,
          payments,
        };
      },
    });
}

// Point des encaissements de 12 h et 18 h : push sur les téléphones abonnés + popup dans House Insight.
const cashDigest = createCashDigest({
  dataDir: OFFLINE_CACHE_DIR,
  fetchDayCash: (daySql) => getDayCashPayload(daySql, { skipCache: true }),
  notify: (match, payload) => pushService.notify(match, payload),
});
cashDigest.start();
// Lu par House Insight à l'heure d'un créneau pour afficher le popup (même accès que /api/sage/day-cash).
app.get('/api/cash-digest', async (req, res) => {
  const cfg = cashDigest.config();
  if (req.query.config === '1') return res.json({ ok: true, enabled: cfg.enabled, times: cfg.times, timezone: cfg.timezone });
  try {
    const slot = cfg.times.includes(String(req.query.slot || '')) ? String(req.query.slot) : '';
    res.json({ ok: true, enabled: cfg.enabled, times: cfg.times, digest: await cashDigest.build(slot, String(req.query.day || '')) });
  } catch (error) {
    res.status(500).json({ ok: false, message: error?.message || 'Encaissements indisponibles' });
  }
});

// Sage enregistre « sans date » au 01/01/1753 : une promo sans date de début/fin est permanente, pas terminée.
const promoSqlDate = (column) => `CASE WHEN TRY_CONVERT(datetime, ${column}) < '1900-01-01' THEN NULL ELSE TRY_CONVERT(datetime, ${column}) END`;
app.get('/api/sage/promotions', async (req, res) => {
  try {
    const limit = Math.max(1, Math.min(Number(req.query.limit || 200), 2000));
    const activeOnly = req.query.active !== '0';
    const skipCache = req.query.nocache === '1';
    const cacheKey = makeCacheKey('sage/promotions', req.originalUrl);
    const rows = await cachedFetch({
      key: cacheKey,
      ttlMs: CACHE_TTL_KPI_MS,
      skipCache,
      fetcher: async () => {
        const activeWhere = activeOnly
          ? `
            AND (
              ${promoSqlDate('TF_Debut')} IS NULL
              OR ${promoSqlDate('TF_Debut')} <= GETDATE()
            )
            AND (
              ${promoSqlDate('TF_Fin')} IS NULL
              OR ${promoSqlDate('TF_Fin')} >= GETDATE()
            )
          `
          : '';
        const primaryQuery = `
          SELECT TOP (${limit})
            TF_No AS promoId,
            MAX(LTRIM(RTRIM(CAST(TF_Intitule AS NVARCHAR(255))))) AS intitule,
            MIN(${promoSqlDate('TF_Debut')}) AS dateDebut,
            MAX(${promoSqlDate('TF_Fin')}) AS dateFin,
            MAX(TRY_CONVERT(float, TF_Remise01REM_Valeur)) AS remise,
            COUNT(DISTINCT NULLIF(LTRIM(RTRIM(CAST(AR_Ref AS NVARCHAR(64)))), '')) AS articles,
            MAX(TRY_CONVERT(datetime, SnapshotDate)) AS snapshotDate
          FROM H_PROMO_ARTICLE
          WHERE ISNULL(LTRIM(RTRIM(CAST(TF_Intitule AS NVARCHAR(255)))), '') <> ''
            ${activeWhere}
          GROUP BY TF_No
          ORDER BY
            CASE WHEN MAX(${promoSqlDate('TF_Fin')}) IS NULL THEN 1 ELSE 0 END,
            MAX(${promoSqlDate('TF_Fin')}) DESC,
            MIN(${promoSqlDate('TF_Debut')}) DESC
        `;
        let primaryRows = [];
        try {
          primaryRows = await runReportingQuery(primaryQuery);
        } catch {
          primaryRows = [];
        }

        const fallbackActiveWhere = activeOnly
          ? `
            AND (
              ${promoSqlDate('TF_Debut')} IS NULL
              OR ${promoSqlDate('TF_Debut')} <= GETDATE()
            )
            AND (
              ${promoSqlDate('TF_Fin')} IS NULL
              OR ${promoSqlDate('TF_Fin')} >= GETDATE()
            )
          `
          : '';
        let fallbackRows = [];
        try {
          fallbackRows = await runReportingQuery(`
          SELECT TOP (${limit})
            TF_No AS promoId,
            LTRIM(RTRIM(CAST(TF_Intitule AS NVARCHAR(255)))) AS intitule,
            ${promoSqlDate('TF_Debut')} AS dateDebut,
            ${promoSqlDate('TF_Fin')} AS dateFin,
            TRY_CONVERT(float, TF_Remise01REM_Valeur) AS remise,
            (SELECT COUNT(DISTINCT s.TS_Ref) FROM F_TARIFSELECT s WHERE s.TF_No = F_TARIF.TF_No) AS articles,
            TRY_CONVERT(datetime, cbModification) AS snapshotDate
          FROM F_TARIF
          WHERE ISNULL(LTRIM(RTRIM(CAST(TF_Intitule AS NVARCHAR(255)))), '') <> ''
            ${fallbackActiveWhere}
          ORDER BY ${promoSqlDate('TF_Fin')} DESC, ${promoSqlDate('TF_Debut')} DESC
        `);
        } catch {
          fallbackRows = [];
        }

        if (!primaryRows.length && !fallbackRows.length) {
          return { source: 'H_PROMO_ARTICLE', rows: [] };
        }
        if (primaryRows.length && !fallbackRows.length) {
          return { source: 'H_PROMO_ARTICLE', rows: primaryRows };
        }
        if (!primaryRows.length && fallbackRows.length) {
          return { source: 'F_TARIF', rows: fallbackRows };
        }

        const toNum = v => {
          const n = Number(v);
          return Number.isFinite(n) ? n : null;
        };
        const mergeRow = (base, incoming) => {
          const out = { ...base };
          const hasText = v => String(v || "").trim().length > 0;
          if (!hasText(out.intitule) && hasText(incoming.intitule)) out.intitule = incoming.intitule;
          if (!out.dateDebut && incoming.dateDebut) out.dateDebut = incoming.dateDebut;
          if (!out.dateFin && incoming.dateFin) out.dateFin = incoming.dateFin;
          const curRemise = toNum(out.remise) || 0;
          const incRemise = toNum(incoming.remise) || 0;
          if (curRemise <= 0 && incRemise > 0) out.remise = incRemise;
          const curArticles = toNum(out.articles) || 0;
          const incArticles = toNum(incoming.articles) || 0;
          if (incArticles > curArticles) out.articles = incArticles;
          const curSnap = out.snapshotDate ? new Date(out.snapshotDate) : null;
          const incSnap = incoming.snapshotDate ? new Date(incoming.snapshotDate) : null;
          if (!curSnap && incSnap) out.snapshotDate = incoming.snapshotDate;
          if (curSnap && incSnap && incSnap > curSnap) out.snapshotDate = incoming.snapshotDate;
          return out;
        };

        const byId = new Map();
        primaryRows.forEach(r => {
          const key = String(r?.promoId || "").trim();
          if (key) byId.set(key, { ...r });
        });
        fallbackRows.forEach(r => {
          const key = String(r?.promoId || "").trim();
          if (!key) return;
          if (!byId.has(key)) {
            byId.set(key, { ...r });
            return;
          }
          byId.set(key, mergeRow(byId.get(key), r));
        });
        return { source: 'H_PROMO_ARTICLE+F_TARIF', rows: [...byId.values()] };
      },
    });

    const normalized = (rows?.rows || []).map((r, idx) => {
      const start = r?.dateDebut ? new Date(r.dateDebut) : null;
      const end = r?.dateFin ? new Date(r.dateFin) : null;
      const now = new Date();
      const status =
        start && start > now ? 'a_venir'
          : end && end < now ? 'terminee'
            : 'en_cours';
      return {
        id: Number(r?.promoId || idx + 1),
        intitule: String(r?.intitule || '').trim() || `Promo #${r?.promoId || idx + 1}`,
        dateDebut: start && !Number.isNaN(start.getTime()) ? start.toISOString() : null,
        dateFin: end && !Number.isNaN(end.getTime()) ? end.toISOString() : null,
        remise: Number(r?.remise || 0),
        articles: Number(r?.articles || 0),
        snapshotDate: r?.snapshotDate ? new Date(r.snapshotDate).toISOString() : null,
        status,
      };
    });

    res.json({
      ok: true,
      activeOnly,
      count: normalized.length,
      sourceTable: rows?.source || 'H_PROMO_ARTICLE',
      rows: normalized,
    });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'sage', message: error.message });
  }
});

const PROMO_REF_TABLE_TTL_MS = 6 * 60 * 60 * 1000;
let promoRefTablesCache = { ts: 0, tables: [] };
const quoteIdent = (v) => `[${String(v || '').replace(/]/g, ']]')}]`;
const resolvePromoRefTables = async () => {
  const now = Date.now();
  if (promoRefTablesCache.tables.length && (now - promoRefTablesCache.ts) < PROMO_REF_TABLE_TTL_MS) {
    return promoRefTablesCache.tables;
  }
  try {
    const refCandidates = ['AR_Ref', 'AR_Reference', 'Reference', 'Ref'];
    const rows = await runQuery(`
      SELECT TABLE_SCHEMA, TABLE_NAME, COLUMN_NAME
      FROM INFORMATION_SCHEMA.COLUMNS
      WHERE COLUMN_NAME IN ('TF_No', 'AR_Ref', 'AR_Reference', 'Reference', 'Ref')
    `);
    const byTable = new Map();
    (rows || []).forEach(r => {
      const schema = String(r?.TABLE_SCHEMA || 'dbo');
      const name = String(r?.TABLE_NAME || '');
      const col = String(r?.COLUMN_NAME || '');
      if (!name || !col) return;
      const key = `${schema}.${name}`;
      const cur = byTable.get(key) || { schema, name, cols: new Set() };
      cur.cols.add(col);
      byTable.set(key, cur);
    });
    const tables = [...byTable.values()]
      .filter(t => t.name && t.cols.has('TF_No'))
      .map(t => {
        const cols = [...t.cols];
        const refCol = refCandidates.find(c => cols.includes(c)) || '';
        return {
          schema: t.schema,
          name: t.name,
          refCol,
        };
      })
      .filter(t => t.refCol)
      .filter(t => `${t.schema}.${t.name}`.toUpperCase() !== 'DBO.H_PROMO_ARTICLE')
      .map(t => ({
        ...t,
        full: `${quoteIdent(t.schema)}.${quoteIdent(t.name)}`,
        refColIdent: quoteIdent(t.refCol),
      }))
      .sort((a, b) => {
        const rank = (n) => {
          const up = String(n || '').toUpperCase();
          if (up.includes('PROMO')) return 0;
          if (up.includes('TARIF')) return 1;
          return 2;
        };
        return rank(a.name) - rank(b.name);
      });
    promoRefTablesCache = { ts: now, tables };
    return tables;
  } catch {
    promoRefTablesCache = { ts: now, tables: [] };
    return [];
  }
};

const PROMO_CREATE_MAX_REFS = 10000;
const PROMO_CREATE_MAX_BATCH = 200;
const normalizePromotionRefList = (value = []) => {
  const src = Array.isArray(value) ? value : String(value || '').split(/[\s,;|\r\n\t]+/);
  return [...new Set(
    src
      .map((v) => String(v || '').trim().toUpperCase())
      .filter(Boolean)
  )].slice(0, PROMO_CREATE_MAX_REFS);
};
const parsePromotionDateInput = (value, { endOfDay = false } = {}) => {
  const raw = String(value || '').trim();
  if (!raw) return null;
  const onlyDate = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  let d = null;
  if (onlyDate) {
    d = new Date(Number(onlyDate[1]), Number(onlyDate[2]) - 1, Number(onlyDate[3]));
  } else {
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) {
      d = new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate());
    }
  }
  if (!d || Number.isNaN(d.getTime())) return null;
  if (endOfDay) d.setHours(23, 59, 59, 0);
  else d.setHours(0, 0, 0, 0);
  return d;
};
const formatSqlDateTime120 = (value) => {
  const d = value instanceof Date ? value : new Date(value);
  if (!d || Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${y}-${m}-${day} ${hh}:${mm}:${ss}`;
};
const invalidatePromotionCaches = () => {
  const prefixes = ['sage/promotions:', 'sage/promotion-details:'];
  for (const key of responseCache.keys()) {
    if (prefixes.some((prefix) => String(key || '').startsWith(prefix))) {
      responseCache.delete(key);
    }
  }
  for (const key of inFlightCache.keys()) {
    if (prefixes.some((prefix) => String(key || '').startsWith(prefix))) {
      inFlightCache.delete(key);
    }
  }
};
const promotionError = (status = 400, message = 'Promotion invalide.', extra = {}) => {
  const err = new Error(String(message || 'Promotion invalide.'));
  err.status = Number(status || 400);
  Object.assign(err, extra || {});
  return err;
};
const fetchActivePromotionConflictsByRefsTx = async (tx, refs = [], windowStartSql = '', windowEndSql = '') => {
  if (!tx || !Array.isArray(refs) || refs.length === 0) return [];
  const out = [];
  const chunkSize = 900;
  for (let offset = 0; offset < refs.length; offset += chunkSize) {
    const chunk = refs.slice(offset, offset + chunkSize);
    if (!chunk.length) continue;
    const request = tx.request();
    request.input('windowStart', windowStartSql);
    request.input('windowEnd', windowEndSql);
    const placeholders = chunk.map((ref, i) => {
      const key = `ref${i}`;
      request.input(key, ref);
      return `@${key}`;
    });
    const rows = await request.query(`
      SELECT DISTINCT
        UPPER(LTRIM(RTRIM(CAST(s.TS_Ref AS NVARCHAR(64))))) AS ref,
        TRY_CONVERT(int, t.TF_No) AS promoId,
        LTRIM(RTRIM(CAST(t.TF_Intitule AS NVARCHAR(255)))) AS intitule,
        TRY_CONVERT(datetime, t.TF_Debut) AS dateDebut,
        TRY_CONVERT(datetime, t.TF_Fin) AS dateFin
      FROM F_TARIFSELECT s
      INNER JOIN F_TARIF t ON TRY_CONVERT(int, t.TF_No) = TRY_CONVERT(int, s.TF_No)
      WHERE UPPER(LTRIM(RTRIM(CAST(s.TS_Ref AS NVARCHAR(64))))) IN (${placeholders.join(',')})
        AND (
          TRY_CONVERT(datetime, t.TF_Debut) IS NULL
          OR TRY_CONVERT(datetime, t.TF_Debut) <= CONVERT(datetime, @windowEnd, 120)
        )
        AND (
          TRY_CONVERT(datetime, t.TF_Fin) IS NULL
          OR TRY_CONVERT(datetime, t.TF_Fin) >= CONVERT(datetime, @windowStart, 120)
        )
    `);
    out.push(...(rows?.recordset || []));
  }
  const byRef = new Map();
  (out || []).forEach((row) => {
    const ref = String(row?.ref || '').trim().toUpperCase();
    if (!ref || byRef.has(ref)) return;
    byRef.set(ref, {
      ref,
      promoId: Number(row?.promoId || 0) || null,
      intitule: String(row?.intitule || '').trim() || null,
      dateDebut: toIsoDateOnly(row?.dateDebut || ''),
      dateFin: toIsoDateOnly(row?.dateFin || ''),
    });
  });
  return [...byRef.values()];
};
// Références déjà en promotion Sage sur une période (catalogue campagnes : « Tout cocher » les exclut).
// Date Sage vide (< 1900) = promotion sans borne, comme dans /api/sage/promotions.
app.get('/api/sage/promotions/refs-in-window', async (req, res) => {
  try {
    const ymd = /^\d{4}-\d{2}-\d{2}$/;
    const from = String(req.query.from || '');
    const to = String(req.query.to || '');
    if (!ymd.test(from) || !ymd.test(to)) return res.status(400).json({ ok: false, error: 'Paramètres from/to (AAAA-MM-JJ) requis.' });
    // Une ligne par article : la promotion « gagnante » (déstockage sans date de fin d'abord, sinon la
    // plus récente), avec permanent = sans date de fin et debut = début de cette promotion.
    const byRef = new Map();
    for (const r of await fetchPromoRowsInWindow(from, to)) {
      const prev = byRef.get(r.ref);
      const rank = (x) => (x.fin ? 0 : 1); // sans fin = prioritaire
      if (!prev || rank(r) > rank(prev) || (rank(r) === rank(prev) && String(r.debut || '') > String(prev.debut || ''))) byRef.set(r.ref, r);
    }
    res.json({
      ok: true, from, to,
      rows: [...byRef.values()].map((r) => ({ ref: r.ref, promoId: r.promoId, intitule: r.intitule, debut: r.debut, fin: r.fin, permanent: !r.fin, remisePct: r.remisePct })),
    });
  } catch (error) {
    res.status(500).json({ ok: false, error: String(error?.message || error) });
  }
});
// Lignes article × promotion Sage dont la période chevauche [from, to] (dates AAAA-MM-JJ, null = sans date).
async function fetchPromoRowsInWindow(from, to) {
  const ymd = /^\d{4}-\d{2}-\d{2}$/;
  if (!ymd.test(String(from)) || !ymd.test(String(to))) throw new Error('Période invalide.');
  const day = (col) => `CONVERT(char(10), ${promoSqlDate(col)}, 23)`;
  const rows = await runReportingQuery(`
    SELECT DISTINCT
      UPPER(LTRIM(RTRIM(CAST(s.TS_Ref AS NVARCHAR(64))))) AS ref,
      TRY_CONVERT(int, t.TF_No) AS promoId,
      LTRIM(RTRIM(CAST(t.TF_Intitule AS NVARCHAR(255)))) AS intitule,
      ${day('t.TF_Debut')} AS debut,
      ${day('t.TF_Fin')} AS fin,
      TRY_CONVERT(float, t.TF_Remise01REM_Valeur) AS remise
    FROM F_TARIFSELECT s
    INNER JOIN F_TARIF t ON TRY_CONVERT(int, t.TF_No) = TRY_CONVERT(int, s.TF_No)
    WHERE ISNULL(LTRIM(RTRIM(CAST(s.TS_Ref AS NVARCHAR(64)))), '') <> ''
      AND (${promoSqlDate('t.TF_Debut')} IS NULL OR ${promoSqlDate('t.TF_Debut')} <= CONVERT(datetime, '${to} 23:59:59', 120))
      AND (${promoSqlDate('t.TF_Fin')} IS NULL OR ${promoSqlDate('t.TF_Fin')} >= CONVERT(datetime, '${from} 00:00:00', 120))
  `);
  return (rows || []).map((r) => ({
    ref: String(r.ref || '').trim().toUpperCase(),
    promoId: Number(r.promoId) || null,
    intitule: r.intitule || '',
    debut: r.debut ? String(r.debut).slice(0, 10) : null,
    fin: r.fin ? String(r.fin).slice(0, 10) : null,
    remisePct: Number.isFinite(Number(r.remise)) && r.remise !== null ? Math.round(Number(r.remise) * 100) / 100 : null,
  })).filter((r) => r.ref && r.promoId);
}
const fetchPromotionOverlapsByRefsWindow = async (refs = [], windowStartSql = '', windowEndSql = '') => {
  const src = Array.isArray(refs) ? refs : [];
  if (!src.length || !windowStartSql || !windowEndSql) return [];
  const out = [];
  const chunkSize = 900;
  for (let offset = 0; offset < src.length; offset += chunkSize) {
    const chunk = src.slice(offset, offset + chunkSize);
    if (!chunk.length) continue;
    const placeholders = chunk.map((ref, i) => {
      const safe = String(ref || '').trim().toUpperCase().replace(/'/g, "''");
      return `'${safe}'`;
    });
    // Basculé sur HOUSE_REPORTING (synchro ~60s) — utilisé pour diagnostic après échec/
    // rollback d'écriture, pas comme garde-fou avant l'écriture elle-même (le trigger SQL
    // sur HOUSE reste la seule source de vérité pour les conflits) — voir /api/sage/promotions.
    const rows = await runReportingQuery(`
      SELECT DISTINCT
        UPPER(LTRIM(RTRIM(CAST(s.TS_Ref AS NVARCHAR(64))))) AS ref,
        TRY_CONVERT(int, t.TF_No) AS promoId,
        LTRIM(RTRIM(CAST(t.TF_Intitule AS NVARCHAR(255)))) AS intitule,
        TRY_CONVERT(datetime, t.TF_Debut) AS dateDebut,
        TRY_CONVERT(datetime, t.TF_Fin) AS dateFin
      FROM F_TARIFSELECT s
      INNER JOIN F_TARIF t ON TRY_CONVERT(int, t.TF_No) = TRY_CONVERT(int, s.TF_No)
      WHERE UPPER(LTRIM(RTRIM(CAST(s.TS_Ref AS NVARCHAR(64))))) IN (${placeholders.join(',')})
        AND (
          TRY_CONVERT(datetime, t.TF_Debut) IS NULL
          OR TRY_CONVERT(datetime, t.TF_Debut) <= CONVERT(datetime, '${String(windowEndSql).replace(/'/g, "''")}', 120)
        )
        AND (
          TRY_CONVERT(datetime, t.TF_Fin) IS NULL
          OR TRY_CONVERT(datetime, t.TF_Fin) >= CONVERT(datetime, '${String(windowStartSql).replace(/'/g, "''")}', 120)
        )
    `);
    out.push(...(Array.isArray(rows) ? rows : []));
  }
  const byRef = new Map();
  (out || []).forEach((row) => {
    const ref = String(row?.ref || '').trim().toUpperCase();
    if (!ref || byRef.has(ref)) return;
    byRef.set(ref, {
      ref,
      promoId: Number(row?.promoId || 0) || null,
      intitule: String(row?.intitule || '').trim() || null,
      dateDebut: toIsoDateOnly(row?.dateDebut || ''),
      dateFin: toIsoDateOnly(row?.dateFin || ''),
    });
  });
  return [...byRef.values()];
};
const fetchMissingSageProductRefs = async (refs = []) => {
  const src = Array.isArray(refs) ? refs : [];
  if (!src.length) return [];
  const wanted = [...new Set(src.map((ref) => String(ref || '').trim().toUpperCase()).filter(Boolean))];
  if (!wanted.length) return [];
  const existing = new Set();
  const chunkSize = 900;
  for (let offset = 0; offset < wanted.length; offset += chunkSize) {
    const chunk = wanted.slice(offset, offset + chunkSize);
    if (!chunk.length) continue;
    const inClause = chunk.map((ref) => `'${ref.replace(/'/g, "''")}'`).join(',');
    // Basculé sur HOUSE_REPORTING (synchro ~60s) — voir /api/sage/promotions.
    const rows = await runReportingQuery(`
      SELECT DISTINCT UPPER(LTRIM(RTRIM(CAST(AR_Ref AS NVARCHAR(64))))) AS ref
      FROM ${TABLE_PRODUCTS}
      WHERE UPPER(LTRIM(RTRIM(CAST(AR_Ref AS NVARCHAR(64))))) IN (${inClause})
    `);
    (rows || []).forEach((row) => {
      const ref = String(row?.ref || '').trim().toUpperCase();
      if (ref) existing.add(ref);
    });
  }
  return wanted.filter((ref) => !existing.has(ref));
};
const formatPromotionTriggerDiagnosticMessage = ({
  overlaps = [],
  missingRefs = [],
  rawSqlMessage = '',
} = {}) => {
  const overlapCount = Array.isArray(overlaps) ? overlaps.length : 0;
  const missingCount = Array.isArray(missingRefs) ? missingRefs.length : 0;
  const bits = [];
  if (overlapCount > 0) bits.push(`${overlapCount} ref(s) déjà en promo sur la période`);
  if (missingCount > 0) bits.push(`${missingCount} ref(s) introuvable(s) dans Sage`);
  const diag = bits.length ? `Diagnostic: ${bits.join(' · ')}.` : '';
  const sampleOverlap = overlapCount > 0
    ? ` Exemple conflit: ${String(overlaps[0]?.ref || '')}${overlaps[0]?.promoId ? ` (promo #${overlaps[0].promoId})` : ''}.`
    : '';
  const sampleMissing = missingCount > 0
    ? ` Exemple ref manquante: ${String(missingRefs[0] || '')}.`
    : '';
  const sqlPart = rawSqlMessage ? ` SQL: ${rawSqlMessage}` : '';
  return (`Échec trigger SQL lors de la création promotion. ${diag}${sampleOverlap}${sampleMissing}${sqlPart}`).trim();
};
const createSagePromotion = async (input = {}, { allowConflict = false } = {}) => {
  const intitule = String(input?.intitule || '').trim();
  const inputRefs = normalizePromotionRefList(input?.refs || []);
  const remiseRaw = Number(input?.remisePct ?? input?.remise ?? 0);
  const remisePct = Number.isFinite(remiseRaw) ? remiseRaw : 0;
  const dateDebut = parsePromotionDateInput(input?.dateDebut || input?.from || input?.debut || '', { endOfDay: false });
  const dateFin = parsePromotionDateInput(input?.dateFin || input?.to || input?.fin || '', { endOfDay: true });
  const dateDebutSql = formatSqlDateTime120(dateDebut);
  const dateFinSql = formatSqlDateTime120(dateFin);

  if (!intitule) throw promotionError(400, 'intitule requis.');
  if (!inputRefs.length) throw promotionError(400, 'refs requis (au moins une référence).');
  if (!(remisePct > 0) || remisePct > 100) throw promotionError(400, 'remisePct invalide (0 < remisePct <= 100).');
  if (!dateDebut || !dateFin) throw promotionError(400, 'dateDebut/dateFin invalides.');
  if (!dateDebutSql || !dateFinSql) throw promotionError(400, 'dateDebut/dateFin invalides (format SQL).');
  if (dateDebut.getTime() > dateFin.getTime()) throw promotionError(400, 'Période invalide: dateDebut > dateFin.');

  let droppedRefs = [];
  let refs = [...inputRefs];
  try {
    droppedRefs = await fetchMissingSageProductRefs(inputRefs);
    if (droppedRefs.length) {
      const droppedSet = new Set(droppedRefs);
      refs = inputRefs.filter((ref) => !droppedSet.has(ref));
    }
  } catch {}
  if (!refs.length) {
    throw promotionError(
      400,
      'Aucune référence exploitable dans Sage pour cette promotion.',
      {
        missingRefs: droppedRefs,
        droppedRefs,
      }
    );
  }

  const sqlDriver = await getSqlDriver();
  const poolConn = await getPool();
  const tx = new sqlDriver.Transaction(poolConn);
  await tx.begin();
  try {
    const conflicts = allowConflict ? [] : await fetchActivePromotionConflictsByRefsTx(tx, refs, dateDebutSql, dateFinSql);
    if (conflicts.length) {
      throw promotionError(
        409,
        `Conflit: ${conflicts.length} référence(s) déjà en promotion active.`,
        {
          blockedRefs: conflicts.map((x) => x.ref),
          conflicts,
        }
      );
    }

    const promoIdReq = tx.request();
    const promoIdRs = await promoIdReq.query(`
      SELECT ISNULL(MAX(TRY_CONVERT(int, TF_No)), 0) + 1 AS nextPromoId
      FROM F_TARIF WITH (UPDLOCK, HOLDLOCK)
    `);
    const promoId = Number(promoIdRs?.recordset?.[0]?.nextPromoId || 0);
    if (!promoId) throw promotionError(500, 'Impossible de générer TF_No.');

    const insertHead = tx.request();
    insertHead.input('promoId', sqlDriver.Int, promoId);
    insertHead.input('intitule', sqlDriver.VarChar(35), String(intitule || '').slice(0, 35));
    insertHead.input('dateDebut', sqlDriver.VarChar(19), dateDebutSql);
    insertHead.input('dateFin', sqlDriver.VarChar(19), dateFinSql);
    insertHead.input('remise', sqlDriver.Numeric(24, 6), Number(remisePct));
    await insertHead.query(`
      INSERT INTO F_TARIF (
        TF_No,
        TF_Intitule,
        TF_Interes,
        TF_Debut,
        TF_Fin,
        TF_Objectif,
        TF_Domaine,
        TF_Base,
        TF_Calcul,
        AR_Ref,
        TF_Remise01REM_Valeur,
        TF_Remise01REM_Type,
        TF_Type,
        CT_Num
      )
      VALUES (
        @promoId,
        @intitule,
        3,
        CONVERT(datetime, @dateDebut, 120),
        CONVERT(datetime, @dateFin, 120),
        0,
        0,
        0,
        0,
        NULL,
        @remise,
        1,
        2,
        NULL
      )
    `);

    const chunkSize = 900;
    for (let offset = 0; offset < refs.length; offset += chunkSize) {
      const chunk = refs.slice(offset, offset + chunkSize);
      if (!chunk.length) continue;
      const insertRefs = tx.request();
      insertRefs.input('promoId', sqlDriver.Int, promoId);
      const values = chunk.map((ref, i) => {
        const key = `rf${i}`;
        insertRefs.input(key, sqlDriver.VarChar(19), String(ref || '').trim().toUpperCase().slice(0, 19));
        return `(@promoId, 1, @${key})`;
      });
      await insertRefs.query(`
        INSERT INTO F_TARIFSELECT (TF_No, TS_Interes, TS_Ref)
        VALUES ${values.join(',')}
      `);
    }

    await tx.commit();
    return {
      ok: true,
      promoId,
      intitule,
      dateDebut: dateDebut.toISOString(),
      dateFin: dateFin.toISOString(),
      remisePct: Number(remisePct),
      refs,
      createdRefs: refs.length,
      inputRefsCount: inputRefs.length,
      droppedRefs,
    };
  } catch (error) {
    try { await tx.rollback(); } catch {}
    const status = Number(error?.status || 0);
    if (status >= 400 && status < 600) throw error;
    const rawMessage = String(error?.message || '').trim();
    const lower = rawMessage.toLowerCase();
    const looksLikeTriggerFailure =
      lower.includes('trigger')
      || lower.includes('declencheur')
      || lower.includes('dclencheur')
      || lower.includes('transaction s');
    if (looksLikeTriggerFailure) {
      let overlaps = [];
      let missingRefs = [];
      try {
        overlaps = await fetchPromotionOverlapsByRefsWindow(refs, dateDebutSql, dateFinSql);
      } catch {}
      try {
        missingRefs = await fetchMissingSageProductRefs(refs);
      } catch {}
      throw promotionError(
        overlaps.length > 0 ? 409 : 500,
        formatPromotionTriggerDiagnosticMessage({
          overlaps,
          missingRefs,
          rawSqlMessage: rawMessage,
        }),
        {
          blockedRefs: overlaps.map((x) => x.ref),
          conflicts: overlaps,
          missingRefs,
          sqlError: rawMessage,
        }
      );
    }
    throw error;
  }
};
const syncPromotionToPrestaFromServer = async ({
  promoId = 0,
  remisePct = 0,
  refs = [],
  dateDebut = '',
  dateFin = '',
} = {}) => {
  const body = {
    promoId: Math.max(0, Math.trunc(Number(promoId || 0))),
    remisePct: Number(remisePct || 0),
    refs: Array.isArray(refs) ? refs : [],
    from: String(dateDebut || ''),
    to: String(dateFin || ''),
    applySpecificPrice: true,
    syncStock: false,
    replaceExistingSpecificPrice: true,
  };
  const refsCount = Array.isArray(refs) ? refs.length : 0;
  const timeoutMs = Math.min(
    PROMO_SYNC_TIMEOUT_MAX_MS,
    PROMO_SYNC_TIMEOUT_BASE_MS + refsCount * PROMO_SYNC_TIMEOUT_PER_REF_MS
  );
  const response = await fetchWithTimeout(
    `http://127.0.0.1:${PORT}/api/prestashop/sync-promotion`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
    },
    timeoutMs
  );
  const json = await response.json().catch(() => ({}));
  return {
    ok: !!(response.ok && json?.ok),
    status: response.status,
    message: String(json?.message || '').trim(),
    summary: json?.summary || null,
    operationLog: json?.operationLog || null,
    payload: json,
  };
};

app.post('/api/sage/promotions/create', async (req, res) => {
  try {
    const created = await createSagePromotion(req.body || {});
    invalidatePromotionCaches();
    return res.status(201).json({
      ok: true,
      source: 'sage',
      message: `Promotion créée (#${created.promoId}).`,
      ...created,
    });
  } catch (error) {
    const status = Number(error?.status || 500);
    return res.status(status).json({
      ok: false,
      source: 'sage',
      message: String(error?.message || 'Création promotion impossible.'),
      blockedRefs: Array.isArray(error?.blockedRefs) ? error.blockedRefs : [],
      conflicts: Array.isArray(error?.conflicts) ? error.conflicts : [],
    });
  }
});

app.post('/api/sage/promotions/create-batch', async (req, res) => {
  try {
    const srcPromotions = Array.isArray(req.body?.promotions) ? req.body.promotions : [];
    const promotions = srcPromotions.slice(0, PROMO_CREATE_MAX_BATCH);
    if (!promotions.length) {
      return res.status(400).json({
        ok: false,
        source: 'sage',
        message: 'promotions requis (tableau non vide).',
      });
    }

    const results = [];
    for (let i = 0; i < promotions.length; i += 1) {
      const candidate = promotions[i] && typeof promotions[i] === 'object' ? promotions[i] : {};
      const lineLabel = String(candidate?.intitule || `Promotion #${i + 1}`).trim() || `Promotion #${i + 1}`;
      try {
        const created = await createSagePromotion(candidate || {});
        let sync = { ok: false, skipped: true, message: 'Sync non exécutée.', summary: null, operationLog: null };
        try {
          sync = {
            skipped: false,
            ...(await syncPromotionToPrestaFromServer({
              promoId: created.promoId,
              remisePct: created.remisePct,
              refs: created.refs,
              dateDebut: created.dateDebut,
              dateFin: created.dateFin,
            })),
          };
          if (!sync.ok && !sync.message) sync.message = 'Synchro Presta prix en erreur.';
        } catch (syncError) {
          sync = {
            ok: false,
            skipped: false,
            message: String(syncError?.message || 'Synchro Presta prix en erreur.'),
            summary: null,
            operationLog: null,
          };
        }
        results.push({
          index: i,
          ok: sync.ok,
          created: true,
          syncOk: !!sync.ok,
          sync,
          droppedRefs: Array.isArray(created?.droppedRefs) ? created.droppedRefs : [],
          message: sync.ok
            ? `Promotion créée (#${created.promoId})${Array.isArray(created?.droppedRefs) && created.droppedRefs.length ? ` · ${created.droppedRefs.length} ref(s) hors Sage ignorée(s)` : ''} + synchro Presta OK.`
            : `Promotion créée (#${created.promoId})${Array.isArray(created?.droppedRefs) && created.droppedRefs.length ? ` · ${created.droppedRefs.length} ref(s) hors Sage ignorée(s)` : ''} mais synchro Presta en erreur.`,
          ...created,
        });
      } catch (error) {
        results.push({
          index: i,
          ok: false,
          created: false,
          syncOk: false,
          sync: { ok: false, skipped: true, message: 'Non exécutée (création en échec).' },
          message: String(error?.message || `Création impossible pour ${lineLabel}.`),
          intitule: lineLabel,
          blockedRefs: Array.isArray(error?.blockedRefs) ? error.blockedRefs : [],
          conflicts: Array.isArray(error?.conflicts) ? error.conflicts : [],
          missingRefs: Array.isArray(error?.missingRefs) ? error.missingRefs : [],
          sqlError: String(error?.sqlError || '').trim(),
          errorCode: Number(error?.status || 500),
        });
      }
    }

    invalidatePromotionCaches();
    const createdCount = results.filter((r) => r.created).length;
    const failedCount = results.length - createdCount;
    const syncOkCount = results.filter((r) => r.created && r.syncOk).length;
    const syncFailedCount = createdCount - syncOkCount;
    const overallOk = failedCount === 0 && syncFailedCount === 0;
    const firstCreationFailure = results.find((r) => !r.created);
    const firstCreationFailureMessage = String(firstCreationFailure?.message || '').trim();
    const firstSyncFailure = results.find((r) => r.created && !r.syncOk);
    const firstSyncFailureMessage = String(firstSyncFailure?.sync?.message || firstSyncFailure?.message || '').trim();
    const summaryMessage = overallOk
      ? `Traitement terminé: ${createdCount}/${results.length} promotion(s) créée(s) et synchronisée(s).`
      : `Traitement partiel: ${createdCount}/${results.length} promotion(s) créée(s), ${failedCount} échec(s), ${syncFailedCount} synchro(s) en erreur.`
        + (firstCreationFailureMessage ? ` Exemple échec: ${firstCreationFailureMessage}` : '')
        + (firstSyncFailureMessage ? ` Exemple synchro: ${firstSyncFailureMessage}` : '');
    return res.status(overallOk ? 200 : 207).json({
      ok: overallOk,
      source: 'sage',
      count: results.length,
      summary: {
        total: results.length,
        created: createdCount,
        failed: failedCount,
        syncOk: syncOkCount,
        syncFailed: syncFailedCount,
      },
      message: summaryMessage,
      results,
    });
  } catch (error) {
    return res.status(500).json({
      ok: false,
      source: 'sage',
      message: String(error?.message || 'Création batch promotions impossible.'),
    });
  }
});

const PROMO_REMOVE_REFS_MAX_ITEMS = 200;
const removeRefsFromPromotion = async (promoIdInput = 0, refsInput = []) => {
  const promoId = Math.max(0, Math.trunc(Number(promoIdInput || 0)));
  const refs = normalizePromotionRefList(refsInput);
  if (!promoId) throw promotionError(400, 'promoId requis.');
  if (!refs.length) throw promotionError(400, 'refs requis (au moins une référence).');

  const poolConn = await getPool();
  let removed = 0;
  const chunkSize = 900;
  for (let offset = 0; offset < refs.length; offset += chunkSize) {
    const chunk = refs.slice(offset, offset + chunkSize);
    if (!chunk.length) continue;
    const request = poolConn.request();
    request.input('promoId', promoId);
    const placeholders = chunk.map((ref, i) => {
      const key = `rf${i}`;
      request.input(key, ref);
      return `@${key}`;
    });
    const result = await request.query(`
      DELETE FROM F_TARIFSELECT
      WHERE TF_No = @promoId
        AND UPPER(LTRIM(RTRIM(CAST(TS_Ref AS NVARCHAR(64))))) IN (${placeholders.join(',')})
    `);
    removed += Number(result?.rowsAffected?.[0] || 0);
  }
  return { promoId, refs, removed };
};

const addRefsToPromotion = async (promoIdInput = 0, refsInput = []) => {
  const promoId = Math.max(0, Math.trunc(Number(promoIdInput || 0)));
  const refs = normalizePromotionRefList(refsInput);
  if (!promoId) throw promotionError(400, 'promoId requis.');
  if (!refs.length) throw promotionError(400, 'refs requis (au moins une référence).');

  const poolConn = await getPool();
  let added = 0;
  const chunkSize = 900;
  for (let offset = 0; offset < refs.length; offset += chunkSize) {
    const chunk = refs.slice(offset, offset + chunkSize);
    if (!chunk.length) continue;
    const request = poolConn.request();
    request.input('promoId', promoId);
    const values = chunk.map((ref, i) => {
      const key = `rf${i}`;
      request.input(key, ref.slice(0, 19));
      return `(@promoId, 1, @${key})`;
    });
    const result = await request.query(`
      INSERT INTO F_TARIFSELECT (TF_No, TS_Interes, TS_Ref)
      SELECT v.TF_No, v.TS_Interes, v.TS_Ref
      FROM (VALUES ${values.join(',')}) AS v(TF_No, TS_Interes, TS_Ref)
      WHERE NOT EXISTS (
        SELECT 1 FROM F_TARIFSELECT ex
        WHERE ex.TF_No = v.TF_No
          AND UPPER(LTRIM(RTRIM(CAST(ex.TS_Ref AS NVARCHAR(64))))) = UPPER(LTRIM(RTRIM(CAST(v.TS_Ref AS NVARCHAR(64)))))
      )
    `);
    added += Number(result?.rowsAffected?.[0] || 0);
  }
  return { promoId, refs, added };
};

app.post('/api/sage/promotions/add-refs', async (req, res) => {
  try {
    const result = await addRefsToPromotion(req.body?.promoId, req.body?.refs);
    invalidatePromotionCaches();
    return res.json({
      ok: true,
      source: 'sage',
      message: `${result.added} référence(s) ajoutée(s) à la promotion #${result.promoId}.`,
      ...result,
    });
  } catch (error) {
    const status = Number(error?.status || 500);
    return res.status(status).json({
      ok: false,
      source: 'sage',
      message: String(error?.message || 'Ajout des références impossible.'),
    });
  }
});

// Une fois une référence retirée d'une promo Sage, un prix spécifique PrestaShop hérité
// de cette promo peut rester actif (la logique de remplacement du sync ne supprime que
// les prix spécifiques dont les dates from/to sont identiques à celles de la NOUVELLE
// promo — pas ceux d'une ancienne promo à des dates différentes). PrestaShop ne sait pas
// prioriser deux prix spécifiques qui se chevauchent sur un même article: on les supprime
// donc explicitement ici, dès le retrait côté Sage, pour éviter tout chevauchement.
const deletePrestaSpecificPricesForRefs = async (refsInput = []) => {
  const refs = [...new Set(
    (Array.isArray(refsInput) ? refsInput : [])
      .map((r) => String(r || '').trim().toUpperCase())
      .filter(Boolean)
  )];
  if (!refs.length) return { total: 0, matched: 0, deleted: 0, unmatchedRefs: [], errors: [] };

  const refsSet = new Set(refs);
  const [productsRes, combinationsRes] = await Promise.all([
    cachedFetch({
      key: 'prestashop/catalog/products-min',
      ttlMs: PRESTA_CATALOG_CACHE_TTL_MS,
      fetcher: () => psGet('products', {
        output_format: 'JSON',
        display: '[id,reference]',
        limit: '0,50000',
        sort: '[id_ASC]',
      }),
    }),
    cachedFetch({
      key: 'prestashop/catalog/combinations-min',
      ttlMs: PRESTA_CATALOG_CACHE_TTL_MS,
      fetcher: () => psGet('combinations', {
        output_format: 'JSON',
        display: '[id,id_product,reference]',
        limit: '0,50000',
        sort: '[id_ASC]',
      }),
    }),
  ]);
  const productRows = toArray(productsRes?.prestashop?.products?.product || productsRes?.products || []);
  const comboRows = toArray(combinationsRes?.prestashop?.combinations?.combination || combinationsRes?.combinations || []);

  const productByRef = new Map();
  productRows.forEach((p) => {
    const ref = String(p?.reference || '').trim().toUpperCase();
    const id = Number(p?.id || 0);
    if (!ref || !id || !refsSet.has(ref) || productByRef.has(ref)) return;
    productByRef.set(ref, { productId: id, combinationId: 0 });
  });
  const comboByRef = new Map();
  comboRows.forEach((c) => {
    const ref = String(c?.reference || '').trim().toUpperCase();
    const cid = Number(c?.id || 0);
    const pid = Number(c?.id_product || 0);
    if (!ref || !cid || !pid || !refsSet.has(ref) || comboByRef.has(ref)) return;
    comboByRef.set(ref, { productId: pid, combinationId: cid });
  });

  const targets = [];
  const unmatchedRefs = [];
  refs.forEach((ref) => {
    const combo = comboByRef.get(ref);
    if (combo) { targets.push({ ref, ...combo }); return; }
    const product = productByRef.get(ref);
    if (product) { targets.push({ ref, ...product }); return; }
    unmatchedRefs.push(ref);
  });

  let deleted = 0;
  const errors = [];
  for (const target of targets) {
    const attrId = Math.max(0, Number(target.combinationId || 0));
    try {
      const existingRes = await psGet('specific_prices', {
        output_format: 'JSON',
        display: '[id,id_product,id_product_attribute,id_specific_price_rule,from,to]',
        'filter[id_product]': `[${Number(target.productId)}]`,
        'filter[id_product_attribute]': `[${attrId}]`,
        limit: '0,500',
      });
      const existingRows = toArray(
        existingRes?.prestashop?.specific_prices?.specific_price
        || existingRes?.specific_prices
        || []
      );
      // On ne touche qu'aux prix spécifiques créés manuellement par ce module
      // (id_specific_price_rule=0), jamais ceux générés par une règle catalogue Presta.
      const toDelete = existingRows.filter((row) => Number(row?.id_specific_price_rule || 0) === 0);
      for (const row of toDelete) {
        const spId = Number(row?.id || 0);
        if (!spId) continue;
        try {
          await psRequest(`specific_prices/${spId}`, { method: 'DELETE' });
          deleted += 1;
        } catch (error) {
          errors.push(`${target.ref}: ${String(error?.message || 'DELETE specific_price échoué')}`);
        }
      }
    } catch (error) {
      errors.push(`${target.ref}: ${String(error?.message || 'Lecture specific_prices échouée')}`);
    }
  }
  return { total: refs.length, matched: targets.length, deleted, unmatchedRefs, errors };
};

app.post('/api/sage/promotions/remove-refs', async (req, res) => {
  try {
    const result = await removeRefsFromPromotion(req.body?.promoId, req.body?.refs);
    invalidatePromotionCaches();
    let prestaCleanup = null;
    if (req.body?.cleanupPrestaSpecificPrices !== false) {
      try { prestaCleanup = await deletePrestaSpecificPricesForRefs(result.refs); } catch (e) {
        prestaCleanup = { total: result.refs.length, matched: 0, deleted: 0, unmatchedRefs: [], errors: [String(e?.message || e)] };
      }
    }
    return res.json({
      ok: true,
      source: 'sage',
      message: `${result.removed} référence(s) retirée(s) de la promotion #${result.promoId}.`,
      ...result,
      prestaCleanup,
    });
  } catch (error) {
    const status = Number(error?.status || 500);
    return res.status(status).json({
      ok: false,
      source: 'sage',
      message: String(error?.message || 'Retrait des références impossible.'),
    });
  }
});

app.post('/api/sage/promotions/remove-refs-batch', async (req, res) => {
  try {
    const srcItems = Array.isArray(req.body?.items) ? req.body.items : [];
    const items = srcItems.slice(0, PROMO_REMOVE_REFS_MAX_ITEMS);
    if (!items.length) {
      return res.status(400).json({
        ok: false,
        source: 'sage',
        message: 'items requis (tableau non vide).',
      });
    }
    const cleanupPresta = req.body?.cleanupPrestaSpecificPrices !== false;
    const results = [];
    for (let i = 0; i < items.length; i += 1) {
      const candidate = items[i] && typeof items[i] === 'object' ? items[i] : {};
      try {
        const result = await removeRefsFromPromotion(candidate?.promoId, candidate?.refs);
        let prestaCleanup = null;
        if (cleanupPresta) {
          try { prestaCleanup = await deletePrestaSpecificPricesForRefs(result.refs); } catch (e) {
            prestaCleanup = { total: result.refs.length, matched: 0, deleted: 0, unmatchedRefs: [], errors: [String(e?.message || e)] };
          }
        }
        results.push({
          index: i,
          ok: true,
          promoId: result.promoId,
          refs: result.refs,
          removed: result.removed,
          prestaCleanup,
          message: `${result.removed} référence(s) retirée(s) de la promotion #${result.promoId}.`,
        });
      } catch (error) {
        results.push({
          index: i,
          ok: false,
          promoId: Math.max(0, Math.trunc(Number(candidate?.promoId || 0))),
          removed: 0,
          prestaCleanup: null,
          message: String(error?.message || `Retrait impossible pour la promotion #${candidate?.promoId}.`),
        });
      }
    }
    invalidatePromotionCaches();
    const removedTotal = results.reduce((s, r) => s + Number(r?.removed || 0), 0);
    const prestaDeletedTotal = results.reduce((s, r) => s + Number(r?.prestaCleanup?.deleted || 0), 0);
    const failedCount = results.filter((r) => !r.ok).length;
    return res.status(failedCount ? 207 : 200).json({
      ok: failedCount === 0,
      source: 'sage',
      count: results.length,
      summary: {
        total: results.length,
        removedTotal,
        prestaDeletedTotal,
        failed: failedCount,
      },
      message: failedCount
        ? `${removedTotal} référence(s) retirée(s) (+ ${prestaDeletedTotal} prix spécifique(s) Presta supprimé(s)), ${failedCount} échec(s) sur ${results.length} promotion(s).`
        : `${removedTotal} référence(s) retirée(s) (+ ${prestaDeletedTotal} prix spécifique(s) Presta supprimé(s)) sur ${results.length} promotion(s).`,
      results,
    });
  } catch (error) {
    return res.status(500).json({
      ok: false,
      source: 'sage',
      message: String(error?.message || 'Retrait par lot impossible.'),
    });
  }
});

app.get('/api/sage/promotion-details', async (req, res) => {
  try {
    const promoIdRaw = Number(req.query.promoId || 0);
    const promoId = Number.isFinite(promoIdRaw) ? Math.trunc(promoIdRaw) : 0;
    if (!promoId) return res.status(400).json({ ok: false, source: 'sage', message: 'promoId requis' });

    const skipCache = req.query.nocache === '1';
    const cacheKey = makeCacheKey('sage/promotion-details', req.originalUrl);
    const payload = await cachedFetch({
      key: cacheKey,
      ttlMs: CACHE_TTL_SHORT_MS,
      skipCache,
      fetcher: async () => {
        // Basculé sur HOUSE_REPORTING (synchro ~60s) — voir /api/sage/promotions.
        const metaRows = await runReportingQuery(`
          SELECT
            TF_No AS promoId,
            MAX(LTRIM(RTRIM(CAST(TF_Intitule AS NVARCHAR(255))))) AS intitule,
            MIN(${promoSqlDate('TF_Debut')}) AS dateDebut,
            MAX(${promoSqlDate('TF_Fin')}) AS dateFin
          FROM H_PROMO_ARTICLE
          WHERE TRY_CONVERT(int, TF_No) = @promoId
          GROUP BY TF_No
        `, { promoId });
        let meta = metaRows[0] || null;
        if (!meta) {
          const fallbackMetaRows = await runReportingQuery(`
            SELECT
              TF_No AS promoId,
              LTRIM(RTRIM(CAST(TF_Intitule AS NVARCHAR(255)))) AS intitule,
              ${promoSqlDate('TF_Debut')} AS dateDebut,
              ${promoSqlDate('TF_Fin')} AS dateFin
            FROM F_TARIF
            WHERE TRY_CONVERT(int, TF_No) = @promoId
          `, { promoId });
          meta = fallbackMetaRows[0] || null;
        }
        const refsRows = await runReportingQuery(`
          SELECT DISTINCT
            UPPER(LTRIM(RTRIM(CAST(AR_Ref AS NVARCHAR(64))))) AS ref
          FROM H_PROMO_ARTICLE
          WHERE TRY_CONVERT(int, TF_No) = @promoId
            AND ISNULL(LTRIM(RTRIM(CAST(AR_Ref AS NVARCHAR(64)))), '') <> ''
        `, { promoId });
        const refSet = new Set((refsRows || []).map(r => String(r?.ref || '').trim().toUpperCase()).filter(Boolean));
        const refSources = new Set();
        if (refSet.size > 0) refSources.add('H_PROMO_ARTICLE');
        const tables = await resolvePromoRefTables();
        for (const t of tables) {
          try {
            const altRows = await runQuery(`
              SELECT DISTINCT
                UPPER(LTRIM(RTRIM(CAST(${t.refColIdent} AS NVARCHAR(64))))) AS ref
              FROM ${t.full}
              WHERE TRY_CONVERT(int, TF_No) = @promoId
                AND ISNULL(LTRIM(RTRIM(CAST(${t.refColIdent} AS NVARCHAR(64)))), '') <> ''
            `, { promoId });
            const beforeSize = refSet.size;
            (altRows || []).forEach((r) => {
              const ref = String(r?.ref || '').trim().toUpperCase();
              if (ref) refSet.add(ref);
            });
            if (refSet.size > beforeSize) {
              refSources.add(`${t.full}.${t.refCol}`);
            }
          } catch {
            // ignore and try next
          }
        }
        const refs = [...refSet];
        const refSource = refSources.size > 0 ? [...refSources].join(' + ') : 'H_PROMO_ARTICLE';
        const pickDesignation = row => {
          if (!row || typeof row !== 'object') return '';
          const keys = ['AR_Design', 'AR_Designation', 'Designation', 'design', 'DESIGNATION', 'Libelle', 'Intitule', 'DL_Design'];
          for (const k of keys) {
            const v = row[k];
            if (v !== null && v !== undefined) {
              const s = String(v).trim();
              if (s) return s;
            }
          }
          return '';
        };
        const designationMap = {};
        if (refs.length > 0) {
          const pDes = await getPool();
          const chunkSizeDes = 1000;
          for (let offset = 0; offset < refs.length; offset += chunkSizeDes) {
            const chunk = refs.slice(offset, offset + chunkSizeDes);
            const request = pDes.request();
            const placeholders = chunk.map((ref, i) => {
              const key = `dr${i}`;
              request.input(key, sql.NVarChar(64), ref);
              return `@${key}`;
            });
            const rowsProducts = await request.query(`
              SELECT *
              FROM ${TABLE_PRODUCTS}
              WHERE UPPER(LTRIM(RTRIM(CAST(AR_Ref AS NVARCHAR(64))))) IN (${placeholders.join(',')})
            `);
            (rowsProducts.recordset || []).forEach(r => {
              const ref = String(r?.AR_Ref || '').trim().toUpperCase();
              if (!ref) return;
              if (!designationMap[ref]) designationMap[ref] = pickDesignation(r);
            });
          }
        }
        if (!meta || refs.length === 0) {
          return {
            meta: {
              promoId,
              intitule: meta?.intitule || `Promo #${promoId}`,
              dateDebut: meta?.dateDebut || null,
              dateFin: meta?.dateFin || null,
            },
            rows: [],
            refSource,
            periods: null,
          };
        }

        const start = meta?.dateDebut ? new Date(meta.dateDebut) : null;
        const end = meta?.dateFin ? new Date(meta.dateFin) : null;
        if (!start || Number.isNaN(start.getTime()) || !end || Number.isNaN(end.getTime()) || start > end) {
          return {
            meta: {
              promoId,
              intitule: meta?.intitule || `Promo #${promoId}`,
              dateDebut: start && !Number.isNaN(start.getTime()) ? start.toISOString() : null,
              dateFin: end && !Number.isNaN(end.getTime()) ? end.toISOString() : null,
            },
            rows: refs.map(ref => ({ ref, qtyBefore: null, qtyDuring: null })),
            refSource,
            periods: null,
          };
        }

        const duringStart = new Date(start.getFullYear(), start.getMonth(), start.getDate());
        const duringEndExclusive = new Date(end.getFullYear(), end.getMonth(), end.getDate() + 1);
        const durationDays = Math.max(1, Math.round((duringEndExclusive.getTime() - duringStart.getTime()) / 86400000));
        const beforeEnd = new Date(duringStart);
        const beforeStart = new Date(duringStart);
        beforeStart.setDate(beforeStart.getDate() - durationDays);
        const toSqlDateTime = d => {
          const y = d.getFullYear();
          const m = String(d.getMonth() + 1).padStart(2, '0');
          const day = String(d.getDate()).padStart(2, '0');
          const hh = String(d.getHours()).padStart(2, '0');
          const mm = String(d.getMinutes()).padStart(2, '0');
          const ss = String(d.getSeconds()).padStart(2, '0');
          return `${y}-${m}-${day} ${hh}:${mm}:${ss}`;
        };
        const beforeStartSql = toSqlDateTime(beforeStart);
        const beforeEndSql = toSqlDateTime(beforeEnd);
        const duringStartSql = toSqlDateTime(duringStart);
        const duringEndSql = toSqlDateTime(duringEndExclusive);

        const mapBefore = {};
        const mapDuring = {};
        const chunkSize = 1000;
        // Basculé sur HOUSE_REPORTING (synchro ~60s) — voir /api/sage/promotions.
        const p = await getReportingPool();
        for (let offset = 0; offset < refs.length; offset += chunkSize) {
          const chunk = refs.slice(offset, offset + chunkSize);
          const request = p.request();
          request.input('beforeStart', sql.NVarChar(19), beforeStartSql);
          request.input('beforeEnd', sql.NVarChar(19), beforeEndSql);
          request.input('duringStart', sql.NVarChar(19), duringStartSql);
          request.input('duringEnd', sql.NVarChar(19), duringEndSql);
          const placeholders = chunk.map((ref, i) => {
            const key = `r${i}`;
            request.input(key, sql.NVarChar(64), ref);
            return `@${key}`;
          });
          const resultRows = await request.query(`
            SELECT
              UPPER(LTRIM(RTRIM(CAST(AR_Ref AS NVARCHAR(64))))) AS Ref,
              SUM(
                CASE
                  WHEN TRY_CONVERT(datetime, ${SAGE_SALES_DATE_SQL}) >= TRY_CONVERT(datetime, @beforeStart, 120)
                    AND TRY_CONVERT(datetime, ${SAGE_SALES_DATE_SQL}) < TRY_CONVERT(datetime, @beforeEnd, 120)
                  THEN ISNULL(TRY_CONVERT(float, DL_Qte), 0)
                  ELSE 0
                END
              ) AS QtyBefore,
              SUM(
                CASE
                  WHEN TRY_CONVERT(datetime, ${SAGE_SALES_DATE_SQL}) >= TRY_CONVERT(datetime, @duringStart, 120)
                    AND TRY_CONVERT(datetime, ${SAGE_SALES_DATE_SQL}) < TRY_CONVERT(datetime, @duringEnd, 120)
                  THEN ISNULL(TRY_CONVERT(float, DL_Qte), 0)
                  ELSE 0
                END
              ) AS QtyDuring
            FROM ${TABLE_SALES_LINES}
            WHERE UPPER(LTRIM(RTRIM(CAST(AR_Ref AS NVARCHAR(64))))) IN (${placeholders.join(',')})
              AND TRY_CONVERT(datetime, ${SAGE_SALES_DATE_SQL}) >= TRY_CONVERT(datetime, @beforeStart, 120)
              AND TRY_CONVERT(datetime, ${SAGE_SALES_DATE_SQL}) < TRY_CONVERT(datetime, @duringEnd, 120)
              AND ${SAGE_SALES_FILTER}
            GROUP BY UPPER(LTRIM(RTRIM(CAST(AR_Ref AS NVARCHAR(64)))))
          `);
          (resultRows.recordset || []).forEach(r => {
            const key = String(r.Ref || '').trim().toUpperCase();
            if (!key) return;
            mapBefore[key] = (mapBefore[key] || 0) + Number(r.QtyBefore || 0);
            mapDuring[key] = (mapDuring[key] || 0) + Number(r.QtyDuring || 0);
          });
        }

        const rows = refs.map(ref => ({
          ref,
          designation: designationMap[ref] || null,
          qtyBefore: Math.round(Number(mapBefore[ref] || 0)),
          qtyDuring: Math.round(Number(mapDuring[ref] || 0)),
        })).sort((a, b) => {
          const d = Number(b.qtyDuring || 0) - Number(a.qtyDuring || 0);
          if (d !== 0) return d;
          return String(a.ref || '').localeCompare(String(b.ref || ''));
        });

        return {
          meta: {
            promoId,
            intitule: String(meta?.intitule || '').trim() || `Promo #${promoId}`,
            dateDebut: duringStart.toISOString(),
            dateFin: new Date(duringEndExclusive.getTime() - 1).toISOString(),
          },
          periods: {
            beforeStart: beforeStart.toISOString(),
            beforeEnd: new Date(beforeEnd.getTime() - 1).toISOString(),
            duringStart: duringStart.toISOString(),
            duringEnd: new Date(duringEndExclusive.getTime() - 1).toISOString(),
            durationDays,
          },
          rows,
          refSource,
        };
      },
    });

    res.json({
      ok: true,
      promoId,
      meta: payload?.meta || null,
      periods: payload?.periods || null,
      count: Array.isArray(payload?.rows) ? payload.rows.length : 0,
      rows: Array.isArray(payload?.rows) ? payload.rows : [],
      refSource: payload?.refSource || null,
    });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'sage', message: error.message });
  }
});

app.get('/api/sage/sales-monthly', async (req, res) => {
  try {
    const months = Math.max(1, Math.min(Number(req.query.months || SALES_MONTHS_DEFAULT), 60));
    const skipCache = req.query.nocache === '1';
    const cacheKey = makeCacheKey('sage/sales-monthly', req.originalUrl);
    const offlineKey = `sage/sales-monthly?months=${months}`;
    const result = await fetchWithOffline({
      runtimeCacheKey: cacheKey,
      offlineKey,
      ttlMs: CACHE_TTL_MONTHLY_MS,
      skipCache,
      // Basculé sur HOUSE_REPORTING (synchro ~60s) — voir /api/sage/promotions.
      fetcher: () => runReportingQuery(`
        SELECT
          CONCAT(
            DATEPART(year, TRY_CONVERT(datetime, ${SAGE_SALES_DATE_SQL})),
            '-',
            RIGHT('0' + CAST(DATEPART(month, TRY_CONVERT(datetime, ${SAGE_SALES_DATE_SQL})) AS VARCHAR(2)), 2)
          ) AS yearMonth,
          SUM(CASE WHEN TRY_CONVERT(float, DL_Qte) IS NULL THEN 0 ELSE TRY_CONVERT(float, DL_Qte) END) AS qty,
          SUM(
            CASE
              WHEN TRY_CONVERT(float, DL_MontantHT) IS NOT NULL THEN TRY_CONVERT(float, DL_MontantHT)
              WHEN TRY_CONVERT(float, DL_PrixUnitaire) IS NOT NULL AND TRY_CONVERT(float, DL_Qte) IS NOT NULL
                THEN TRY_CONVERT(float, DL_PrixUnitaire) * TRY_CONVERT(float, DL_Qte)
              WHEN TRY_CONVERT(float, DL_MontantTTC) IS NOT NULL THEN TRY_CONVERT(float, DL_MontantTTC)
              WHEN TRY_CONVERT(float, DL_PUTTC) IS NOT NULL AND TRY_CONVERT(float, DL_Qte) IS NOT NULL
                THEN TRY_CONVERT(float, DL_PUTTC) * TRY_CONVERT(float, DL_Qte)
              ELSE 0
            END
          ) AS amountHt,
          SUM(CASE WHEN UPPER(LTRIM(RTRIM(CAST(AR_Ref AS NVARCHAR(64))))) = '${SAGE_DISPOSAL_REF}'
            THEN ISNULL(TRY_CONVERT(float, DL_MontantHT), 0) ELSE 0 END) AS disposalsHt
        FROM ${TABLE_SALES_LINES}
        -- Toujours depuis le 1er d'un mois (mois en cours compris) : un premier mois coupé fausserait le N-1.
        WHERE TRY_CONVERT(datetime, ${SAGE_SALES_DATE_SQL}) >= DATEADD(month, DATEDIFF(month, 0, GETDATE()) - ${months - 1}, 0)
          AND ${SAGE_SALES_FILTER}
        GROUP BY
          DATEPART(year, TRY_CONVERT(datetime, ${SAGE_SALES_DATE_SQL})),
          DATEPART(month, TRY_CONVERT(datetime, ${SAGE_SALES_DATE_SQL}))
        ORDER BY yearMonth ASC
      `),
    });

    const normalized = (result.value || []).map(r => {
      const yearMonth = String(r.yearMonth || '');
      return {
        yearMonth,
        monthLabel: monthLabelFromYearMonth(yearMonth),
        qty: Number(r.qty || 0),
        amountHt: Number(r.amountHt || 0),
        disposalsHt: Number(r.disposalsHt || 0),
      };
    });
    res.json({
      ok: true,
      months,
      count: normalized.length,
      rows: normalized,
      fromOffline: result.fromOffline,
      offlineUpdatedAt: result.offlineUpdatedAt || null,
    });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'sage', message: error.message });
  }
});

// Classement global des ventes Sage (filtre ventes strict) sur une période :
// rang de chaque article parmi tous les articles vendus, par quantité puis CA HT.
app.get('/api/sage/sales-rank', async (req, res) => {
  try {
    const from = parseIsoDayValue(req.query.from || '');
    const to = parseIsoDayValue(req.query.to || '');
    if (!from || !to || from > to) {
      return res.status(400).json({ ok: false, source: 'sage', message: 'Période from/to invalide.' });
    }
    const skipCache = req.query.nocache === '1';
    const payload = await cachedFetch({
      key: makeCacheKey('sage/sales-rank', `from=${from}|to=${to}`),
      ttlMs: CACHE_TTL_SHORT_MS,
      skipCache,
      fetcher: async () => {
        const p = await getReportingPool();
        const request = p.request();
        request.input('fromDate', from);
        request.input('toDate', to);
        const result = await request.query(`
          SELECT ref, qty,
                 RANK() OVER (ORDER BY qty DESC, amountHt DESC) AS rnk
          FROM (
            SELECT UPPER(LTRIM(RTRIM(CAST(AR_Ref AS NVARCHAR(64))))) AS ref,
                   SUM(ISNULL(TRY_CONVERT(float, DL_Qte), 0)) AS qty,
                   SUM(ISNULL(TRY_CONVERT(float, DL_MontantHT), 0)) AS amountHt
            FROM ${TABLE_SALES_LINES}
            WHERE ISNULL(LTRIM(RTRIM(CAST(AR_Ref AS NVARCHAR(64)))), '') <> ''
              AND TRY_CONVERT(date, ${SAGE_SALES_DATE_SQL}) >= TRY_CONVERT(date, @fromDate, 23)
              AND TRY_CONVERT(date, ${SAGE_SALES_DATE_SQL}) < DATEADD(day, 1, TRY_CONVERT(date, @toDate, 23))
              AND (${SAGE_SALES_FILTER})
            GROUP BY UPPER(LTRIM(RTRIM(CAST(AR_Ref AS NVARCHAR(64)))))
          ) s
          WHERE qty > 0
            -- Exclut les articles non suivis en stock (DIVERS, frais, services).
            AND NOT EXISTS (
              SELECT 1 FROM ${TABLE_PRODUCTS} a
              WHERE UPPER(LTRIM(RTRIM(CAST(a.AR_Ref AS NVARCHAR(64))))) = s.ref
                AND TRY_CONVERT(int, a.AR_SuiviStock) = 0
            )
        `);
        const rankMap = {};
        (result.recordset || []).forEach((row) => {
          const ref = String(row?.ref || '').trim().toUpperCase();
          if (ref) rankMap[ref] = Number(row?.rnk || 0);
        });
        return { rankMap, total: Object.keys(rankMap).length };
      },
    });
    return res.json({ ok: true, source: 'sage', from, to, total: payload?.total || 0, rankMap: payload?.rankMap || {} });
  } catch (error) {
    return res.status(500).json({ ok: false, source: 'sage', message: error?.message || 'Classement ventes indisponible.' });
  }
});

// Page d'aide destinée à Claude (extension Chrome) : décrit les API de lecture utilisables pour répondre
// aux questions sur les données. À tenir à jour quand une API de données change.
const CLAUDE_HELP_HTML = `<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Aide pour Claude · House Insight</title>
<style>body{font:15px/1.55 Arial,sans-serif;max-width:900px;margin:24px auto;padding:0 16px;color:#231f20}
h1{font-size:26px}h2{margin-top:28px;border-bottom:2px solid #FBBA00;padding-bottom:4px}code,pre{background:#f4f1ed;border-radius:4px}
code{padding:1px 4px}pre{padding:10px;overflow-x:auto}td,th{border-bottom:1px solid #ddd;padding:5px 8px;text-align:left;vertical-align:top}table{border-collapse:collapse;width:100%}</style>
</head><body>
<h1>Aide pour Claude : répondre aux questions sur les données House Store</h1>
<p>Tu es sur House Insight, l'outil interne de House Store (magasin de meubles et literie, Nouvelle-Calédonie).
Pour répondre à une question sur les ventes, les marges ou le stock, appelle les API ci-dessous <strong>depuis cette page</strong>
avec <code>fetch('/api/…').then(r =&gt; r.json())</code> (même site, la session est déjà ouverte), puis présente le résultat en tableau.</p>

<h2>Règles</h2>
<ul>
<li>Lecture seule : n'appelle que des requêtes <code>GET</code> listées ici. N'appelle jamais d'autre méthode ni d'autre API.</li>
<li>Montants <strong>HT en francs CFP (XPF)</strong>, sans décimales. Dates au format <code>AAAA-MM-JJ</code>, heure de Nouméa.</li>
<li>Données issues de Sage 100 (base reporting, mise à jour chaque minute). Une vente = une facture (document).</li>
<li>Avant de conclure sur une marge, vérifie <code>costCoveragePct</code> : en dessous de 90 %, signale que la marge est incomplète.</li>
<li>Indique toujours la période utilisée et l'API appelée sous le tableau. Si aucune API ne permet de répondre, dis-le plutôt que d'estimer.</li>
<li>Ajoute <code>nocache=1</code> seulement si l'utilisateur veut des chiffres à la minute près.</li>
</ul>

<h2>1. Marge et CA par article ou par famille</h2>
<p><code>GET /api/sage/margin</code> — la plus utile pour les questions de marge, de CA par famille ou de classement d'articles.</p>
<table><tr><th>Paramètre</th><th>Valeurs</th></tr>
<tr><td>from, to</td><td>Période (défaut : 90 derniers jours)</td></tr>
<tr><td>groupBy</td><td><code>article</code> (défaut) ou <code>family</code></td></tr>
<tr><td>family</td><td>Code famille Sage, ex. <code>LITMAT</code> (matelas), <code>SALOUT</code> (salons outdoor). Obtiens la liste avec <code>groupBy=family</code>.</td></tr>
<tr><td>q</td><td>Recherche dans la référence ou la désignation, ex. <code>q=LEGIO</code></td></tr>
<tr><td>sort</td><td><code>amount</code> (défaut), <code>margin</code>, <code>marginPct</code>, <code>qty</code></td></tr>
<tr><td>limit</td><td>Nombre de lignes (défaut 200, max 5000)</td></tr></table>
<p>Réponse : <code>totals</code> {qty, amountHt, costHt, marginHt, marginPct, costCoveragePct} et <code>rows[]</code> {ref, designation, familyCode, familyLabel, qty, docs, amountHt, costHt, marginHt, marginPct, costCoveragePct}.</p>
<pre>/api/sage/margin?groupBy=family&amp;from=2026-09-01&amp;to=2026-11-30
/api/sage/margin?family=SALOUT&amp;sort=marginPct&amp;limit=50</pre>

<h2>2. Ventes par article sur une période (pros / particuliers)</h2>
<p><code>GET /api/sage/sales-today-products</code> — malgré son nom, accepte n'importe quelle période.</p>
<table><tr><th>Paramètre</th><th>Valeurs</th></tr>
<tr><td>from, to</td><td>Période (défaut : aujourd'hui)</td></tr>
<tr><td>clientType</td><td><code>all</code> (défaut), <code>pro</code>, <code>retail</code> (particuliers)</td></tr>
<tr><td>limit</td><td>Défaut 200, max 1000</td></tr></table>
<p>Réponse : <code>totals</code> et <code>rows[]</code> {ref, designation, qty, docs, amountHt, lastDocDate, qtyPro, amountHtPro, qtyRetail, amountHtRetail}.</p>

<h2>3. Évolution par jour ou par semaine</h2>
<p><code>GET /api/sage/sales-by-period?granularity=week&amp;periods=8</code> — <code>granularity</code> = <code>day</code> (max 31) ou <code>week</code> (max 52).
Réponse : <code>periods[]</code> {label, from, to, totals {qty, docs, amountHt}, productCount, products[]}. La période en cours est la première et est incomplète.</p>

<h2>4. Évolution mensuelle</h2>
<p><code>GET /api/sage/sales-monthly?months=12</code> — <code>rows[]</code> {yearMonth, monthLabel, qty, amountHt, disposalsHt} ; <code>disposalsHt</code> = cessions d'immobilisations, incluses dans <code>amountHt</code>.</p>

<h2>5. Tableau de bord d'une période (comparaisons N-1)</h2>
<p><code>GET /api/sage/sales-live-dashboard?granularity=day|week|month&amp;refDate=AAAA-MM-JJ&amp;topLimit=20</code> —
<code>kpi</code> {current, previous, previousYear, trend, trendYoy} avec amountHt, docs, qty, panierMoyen ; <code>categories[]</code> (CA par famille) ; <code>topProducts[]</code>.
À utiliser pour « ce mois-ci par rapport au mois dernier / à l'an dernier » et le panier moyen.</p>

<h2>6. Clients professionnels</h2>
<p><code>GET /api/sage/sales-segments?from=…&amp;to=…</code> — <code>totals</code> {amountHt, pro, retail, proSharePct} et <code>proClients[]</code> {customerName, amountHt, qty, docs}.</p>

<h2>7. Indicateurs du jour et de la semaine</h2>
<p><code>GET /api/sage/sales-kpi</code> — today, weekCurrent, weekPrevious (amountHt, docs), weekDeltaPct.</p>

<h2>8. Stock</h2>
<p><code>GET /api/sage/stock</code> — une ligne par article et par dépôt (volumineux, filtre côté navigateur) :
<code>AR_Ref</code>, <code>DE_No</code> (dépôt), <code>AS_QteSto</code> (quantité en stock), <code>AS_MontSto</code> (valeur du stock au coût), <code>AS_QteRes</code> (réservé), <code>AS_QteCom</code> (en commande).
Pour la rotation ou le stock dormant, croise avec <code>/api/sage/margin</code> sur la même référence (ventes de la période).</p>

<h2>Exemples de questions</h2>
<ul>
<li>« Marge par famille sur le dernier trimestre » → n°1 avec <code>groupBy=family</code>.</li>
<li>« Articles outdoor les moins rentables » → n°1 avec <code>family=SALOUT&amp;sort=marginPct</code>, puis inverser l'ordre.</li>
<li>« Part des pros en novembre » → n°6.</li>
<li>« Matelas en stock qui ne se vendent pas » → n°8 + n°1 (<code>family=LITMAT</code>, 6 derniers mois).</li>
</ul>
</body></html>`;
app.get(['/aide-claude', '/aide-claude/'], (_req, res) => res.type('html').send(CLAUDE_HELP_HTML));

const localIsoDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// Vendeurs, activité par jour et heure, rotation et ruptures de l'écran Ventes (lecture seule).
app.get('/api/sage/sales-insights', async (req, res) => {
  try {
    const from = parseIsoDayValue(req.query.from || '');
    const to = parseIsoDayValue(req.query.to || '');
    if (!from || !to || from > to) return res.status(400).json({ ok: false, source: 'sage', message: 'Période from/to invalide.' });
    const todayIso = localIsoDay();
    const payload = await cachedFetch({
      key: makeCacheKey('sage/sales-insights', `${from}|${to}|${todayIso}`),
      ttlMs: CACHE_TTL_MS,
      skipCache: req.query.nocache === '1',
      fetcher: () => loadSalesInsights({
        runQuery,
        runReportingQuery,
        tables: { lines: TABLE_SALES_LINES, headers: TABLE_DOC_HEADERS, payments: TABLE_PAYMENTS, stock: TABLE_STOCK, products: TABLE_PRODUCTS, families: TABLE_FAMILIES },
        payments: { date: SAGE_PAYMENTS_DATE_SQL, time: SAGE_PAYMENTS_TIME_SQL, amount: SAGE_PAYMENTS_AMOUNT_SQL, scope: cashPaymentScope('c') },
        salesFilter: SAGE_SALES_FILTER,
        dateColumn: SAGE_SALES_DATE_SQL,
        from,
        to,
        today: todayIso,
      }),
    });
    return res.json({ ok: true, source: 'sage', from, to, ...payload });
  } catch (error) {
    return res.status(500).json({ ok: false, source: 'sage', message: error?.message || 'Analyse des ventes indisponible.' });
  }
});

// Gestion (comptabilité) : lecture seule, droit finance.view exigé par modules/insight-rights.js.
const financeRoute = (load) => async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    return res.json({ ok: true, source: 'sage', ...(await load(req, localIsoDay())) });
  } catch (error) {
    return res.status(error?.status || 500).json({ ok: false, source: 'sage', message: error?.message || 'Comptabilité indisponible.' });
  }
};
const readResult = (exerciseKey, today, refresh) => readFinance(`resultat:${exerciseKey}`, () => loadFinance({ runQuery, tables: { lines: TABLE_SALES_LINES, products: TABLE_PRODUCTS }, exerciseKey, today }), refresh);
const readTreasury = (today, refresh) => readFinance('tresorerie', () => loadTreasury({ runQuery, today }), refresh);
// Serveur central seulement : lit Sage à la mi-journée et en fin de journée, même si personne n'ouvre Gestion.
if (STANDARD_PORTS) {
  const tick = readOnTime(async () => {
    const today = localIsoDay();
    await readResult('', today);
    await readTreasury(today);
  });
  setInterval(() => tick().catch((error) => console.warn(`[gestion] lecture de Sage impossible: ${error?.message || error}`)), 60_000).unref();
}
// ?refresh=1 : bouton Actualiser.
app.get('/api/sage/finance', financeRoute((req, today) => {
  const exerciseKey = /^\d{4}$/.test(String(req.query.exercise || '')) ? String(req.query.exercise) : '';
  return readResult(exerciseKey, today, req.query.refresh === '1');
}));
app.get('/api/sage/finance/treasury', financeRoute((req, today) => readTreasury(today, req.query.refresh === '1')));
app.get('/api/sage/finance/entries', financeRoute((req) => {
  const from = parseIsoDayValue(req.query.from || '');
  const to = parseIsoDayValue(req.query.to || '');
  const account = String(req.query.account || '');
  if (!from || !to || from > to || !canDetail(account)) throw Object.assign(new Error('Compte ou période invalide.'), { status: 400 });
  return loadEntries({ runQuery, account, from, to });
}));

// Fiche d'un vendeur : familles, articles et mois, comparés à la même période N-1 (lecture seule).
app.get('/api/sage/sales-seller', async (req, res) => {
  try {
    const from = parseIsoDayValue(req.query.from || '');
    const to = parseIsoDayValue(req.query.to || '');
    const sellerId = Number(req.query.seller);
    if (!from || !to || from > to || !Number.isInteger(sellerId) || sellerId < 0) {
      return res.status(400).json({ ok: false, source: 'sage', message: 'Vendeur ou période invalide.' });
    }
    const todayIso = localIsoDay();
    const payload = await cachedFetch({
      key: makeCacheKey('sage/sales-seller', `${sellerId}|${from}|${to}|${todayIso}`),
      ttlMs: CACHE_TTL_MS,
      fetcher: () => loadSellerDetail({
        runQuery,
        runReportingQuery,
        tables: { lines: TABLE_SALES_LINES, headers: TABLE_DOC_HEADERS, products: TABLE_PRODUCTS, families: TABLE_FAMILIES },
        salesFilter: SAGE_SALES_FILTER,
        dateColumn: SAGE_SALES_DATE_SQL,
        sellerId,
        from,
        to,
        today: todayIso,
      }),
    });
    return res.json({ ok: true, source: 'sage', ...payload });
  } catch (error) {
    return res.status(500).json({ ok: false, source: 'sage', message: error?.message || 'Fiche vendeur indisponible.' });
  }
});

// CA, coût de revient et marge HT par article ou par famille, sur une période (lecture seule, base reporting).
// Coût d'une ligne : prix de revient figé sur la ligne de vente (DL_PrixRU), sinon CMUP de la ligne (DL_CMUP),
// sinon prix d'achat de la fiche article (AR_PrixAch). costCoveragePct = part du CA dont le coût est connu :
// une marge calculée sur une faible couverture n'est pas fiable.
// GET /api/sage/margin?from=YYYY-MM-DD&to=YYYY-MM-DD&groupBy=article|family&family=CODE&q=texte&sort=amount|margin|marginPct|qty&limit=200
app.get('/api/sage/margin', async (req, res) => {
  try {
    const today = new Date();
    const defaultFrom = new Date(today); defaultFrom.setDate(defaultFrom.getDate() - 90);
    const from = parseIsoDayValue(req.query.from || '') || toSqlDateOnly(defaultFrom);
    const to = parseIsoDayValue(req.query.to || '') || toSqlDateOnly(today);
    if (from > to) return res.status(400).json({ ok: false, source: 'sage', message: 'Période invalide : from > to.' });
    const groupBy = String(req.query.groupBy || 'article').trim().toLowerCase() === 'family' ? 'family' : 'article';
    const family = String(req.query.family || '').trim().toUpperCase().slice(0, 20);
    const search = String(req.query.q || '').trim().slice(0, 80);
    const sortKey = ['amount', 'margin', 'marginPct', 'qty'].includes(String(req.query.sort || '')) ? String(req.query.sort) : 'amount';
    const limit = Math.max(1, Math.min(Number(req.query.limit) || 200, 5000));
    const skipCache = req.query.nocache === '1';
    const payload = await cachedFetch({
      key: makeCacheKey('sage/margin', `${from}|${to}|${groupBy}|${family}|${search}`),
      ttlMs: CACHE_TTL_MS,
      skipCache,
      fetcher: async () => {
        const p = await getReportingPool();
        const request = p.request();
        request.input('fromDate', from);
        request.input('toDate', to);
        request.input('family', family);
        request.input('search', `%${search}%`);
        const refExpr = 'UPPER(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64)))))';
        const famExpr = "ISNULL(NULLIF(LTRIM(RTRIM(CAST(a.FA_CodeFamille AS NVARCHAR(20)))), ''), 'AUTRE')";
        const qtyExpr = 'ISNULL(TRY_CONVERT(float, l.DL_Qte), 0)';
        const unitCostExpr = `COALESCE(
          NULLIF(TRY_CONVERT(float, l.DL_PrixRU), 0),
          NULLIF(TRY_CONVERT(float, l.DL_CMUP), 0),
          NULLIF(TRY_CONVERT(float, a.AR_PrixAch), 0))`;
        const result = await request.query(`
          SELECT ${groupBy === 'family' ? `${famExpr} AS code` : `${refExpr} AS code`},
                 ${groupBy === 'family' ? 'NULL' : "MAX(LTRIM(RTRIM(CAST(COALESCE(a.AR_Design, l.DL_Design) AS NVARCHAR(255)))))"} AS designation,
                 MAX(${famExpr}) AS familyCode,
                 SUM(${qtyExpr}) AS qty,
                 SUM(ISNULL(TRY_CONVERT(float, l.DL_MontantHT), 0)) AS amountHt,
                 SUM(ISNULL(${unitCostExpr}, 0) * ${qtyExpr}) AS costHt,
                 SUM(CASE WHEN ${unitCostExpr} IS NULL THEN 0 ELSE ISNULL(TRY_CONVERT(float, l.DL_MontantHT), 0) END) AS amountWithCostHt,
                 COUNT(DISTINCT l.DO_Piece) AS docs
          FROM ${TABLE_SALES_LINES} l
          LEFT JOIN ${TABLE_PRODUCTS} a ON a.AR_Ref = l.AR_Ref
          WHERE ISNULL(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64)))), '') <> ''
            AND TRY_CONVERT(date, l.${SAGE_SALES_DATE_SQL}) >= TRY_CONVERT(date, @fromDate, 23)
            AND TRY_CONVERT(date, l.${SAGE_SALES_DATE_SQL}) < DATEADD(day, 1, TRY_CONVERT(date, @toDate, 23))
            AND (${SAGE_SALES_FILTER.replace(/\bDO_Domaine\b/g, 'l.DO_Domaine').replace(/\bDO_Type\b/g, 'l.DO_Type')})
            AND (@family = '' OR ${famExpr} = @family)
            AND (@search = '%%' OR l.AR_Ref LIKE @search OR a.AR_Design LIKE @search OR l.DL_Design LIKE @search)
          GROUP BY ${groupBy === 'family' ? famExpr : refExpr}
        `);
        const labelRows = await runReportingQuery(`SELECT ${quoteSqlIdentSimple(SAGE_FAMILY_CODE_COLUMN)} AS code, ${quoteSqlIdentSimple(SAGE_FAMILY_LABEL_COLUMN)} AS label FROM ${TABLE_FAMILIES}`);
        const labels = new Map((labelRows || []).map((r) => [String(r?.code || '').trim().toUpperCase(), String(r?.label || '').trim()]));
        const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
        return (result.recordset || []).map((r) => {
          const amountHt = num(r.amountHt);
          const costHt = num(r.costHt);
          const marginHt = amountHt - costHt;
          const familyCode = String(r.familyCode || 'AUTRE').trim().toUpperCase();
          return {
            ...(groupBy === 'family' ? { family: familyCode } : { ref: String(r.code || ''), designation: String(r.designation || '').trim() }),
            familyCode,
            familyLabel: labels.get(familyCode) || (familyCode === 'AUTRE' ? 'Autre / non classé' : familyCode),
            qty: Math.round(num(r.qty) * 100) / 100,
            docs: num(r.docs),
            amountHt: Math.round(amountHt),
            costHt: Math.round(costHt),
            marginHt: Math.round(marginHt),
            marginPct: amountHt > 0 ? Math.round((marginHt / amountHt) * 1000) / 10 : null,
            costCoveragePct: amountHt > 0 ? Math.round((num(r.amountWithCostHt) / amountHt) * 1000) / 10 : null,
          };
        });
      },
    });
    const rows = Array.isArray(payload) ? payload : [];
    const sortField = { amount: 'amountHt', margin: 'marginHt', marginPct: 'marginPct', qty: 'qty' }[sortKey];
    const sorted = [...rows].sort((x, y) => (y[sortField] ?? -Infinity) - (x[sortField] ?? -Infinity));
    const totals = rows.reduce((t, r) => {
      t.qty += r.qty; t.amountHt += r.amountHt; t.costHt += r.costHt; t.marginHt += r.marginHt;
      t.amountWithCostHt += r.amountHt * ((r.costCoveragePct ?? 0) / 100);
      return t;
    }, { qty: 0, amountHt: 0, costHt: 0, marginHt: 0, amountWithCostHt: 0 });
    return res.json({
      ok: true,
      source: 'sage',
      from,
      to,
      groupBy,
      filters: { family: family || null, q: search || null },
      sort: sortKey,
      count: rows.length,
      totals: {
        qty: Math.round(totals.qty * 100) / 100,
        amountHt: totals.amountHt,
        costHt: totals.costHt,
        marginHt: totals.marginHt,
        marginPct: totals.amountHt > 0 ? Math.round((totals.marginHt / totals.amountHt) * 1000) / 10 : null,
        costCoveragePct: totals.amountHt > 0 ? Math.round((totals.amountWithCostHt / totals.amountHt) * 1000) / 10 : null,
      },
      rows: sorted.slice(0, limit),
    });
  } catch (error) {
    return res.status(500).json({ ok: false, source: 'sage', message: error?.message || 'Marges indisponibles.' });
  }
});

app.post('/api/sage/sales-by-refs', async (req, res) => {
  try {
    const refsRaw = Array.isArray(req.body?.refs) ? req.body.refs : [];
    const refs = [...new Set(refsRaw.map(r => String(r || '').trim().toUpperCase()).filter(Boolean))].slice(0, 20000);
    const months = Math.max(1, Math.min(Number(req.query.months || req.body?.months || SALES_MONTHS_DEFAULT), 60));
    const yearRaw = Number(req.query.year || req.body?.year || 0);
    const year = Number.isFinite(yearRaw) && yearRaw >= 2000 && yearRaw <= 2100 ? Math.trunc(yearRaw) : 0;
    const from = parseIsoDayValue(req.query.from || req.body?.from || '');
    const to = parseIsoDayValue(req.query.to || req.body?.to || '');
    const strictFilter = req.query.strict !== '0' && req.body?.strict !== false;
    if ((from && !to) || (!from && to)) {
      return res.status(400).json({ ok: false, source: 'sage', message: 'Paramètres from/to invalides (les deux sont requis).' });
    }
    if (from && to && from > to) {
      return res.status(400).json({ ok: false, source: 'sage', message: 'Période invalide: from > to.' });
    }
    if (refs.length === 0) return res.json({ ok: true, count: 0, map: {}, amountMap: {} });

    const skipCache = req.query.nocache === '1';
    const rangeToken = from && to ? `from=${from}|to=${to}` : `months=${months}|year=${year || 0}`;
    const cacheKey = makeCacheKey(
      'sage/sales-by-refs',
      `${rangeToken}|strict=${strictFilter ? 1 : 0}|refs=${toStableKey(refs)}`
    );
    const offlineKey = `sage/sales-by-refs?${from && to ? `from=${from}&to=${to}` : `months=${months}&year=${year || 0}`}&strict=${strictFilter ? 1 : 0}&refs=${toStableKey(refs)}`;
    const result = await fetchWithOffline({
      runtimeCacheKey: cacheKey,
      offlineKey,
      ttlMs: CACHE_TTL_SHORT_MS,
      skipCache,
      fetcher: async () => {
        const queryMap = async (whereFilter = '') => {
          const resultMap = {};
          const amountMap = {};
          const chunkSize = 1000; // keep under SQL parameter limits
          // Basculé sur HOUSE_REPORTING (synchro ~60s) — voir /api/sage/promotions.
          const p = await getReportingPool();
          const dateWhere = from && to
            ? `TRY_CONVERT(date, ${SAGE_SALES_DATE_SQL}) >= TRY_CONVERT(date, @fromDate, 23) AND TRY_CONVERT(date, ${SAGE_SALES_DATE_SQL}) < DATEADD(day, 1, TRY_CONVERT(date, @toDate, 23))`
            : (year > 0
              ? `DATEPART(year, TRY_CONVERT(datetime, ${SAGE_SALES_DATE_SQL})) = @year`
              : `TRY_CONVERT(datetime, ${SAGE_SALES_DATE_SQL}) >= DATEADD(month, -${months}, GETDATE())`);
          // Gros lot (catalogue entier) : le IN (...) découpé par 1000 relit toute la table
          // à chaque paquet et dépasse le délai SQL (~4600 réfs). Une seule lecture groupée
          // sur la période, puis filtrage en mémoire, répond en < 1 s.
          const bulkMode = refs.length > 200;
          const refSet = bulkMode ? new Set(refs) : null;
          for (let offset = 0; offset < refs.length; offset += (bulkMode ? refs.length : chunkSize)) {
            const chunk = bulkMode ? [] : refs.slice(offset, offset + chunkSize);
            const request = p.request();
            if (from && to) {
              request.input('fromDate', from);
              request.input('toDate', to);
            } else if (year > 0) {
              request.input('year', year);
            }
            const placeholders = chunk.map((ref, i) => {
              const key = `r${i}`;
              request.input(key, ref);
              return `@${key}`;
            });
            const q = `
              SELECT UPPER(LTRIM(RTRIM(CAST(AR_Ref AS NVARCHAR(64))))) AS Ref,
                     SUM(CASE WHEN TRY_CONVERT(float, DL_Qte) IS NULL THEN 0 ELSE TRY_CONVERT(float, DL_Qte) END) AS Qty,
                     SUM(
                       CASE
                         WHEN TRY_CONVERT(float, DL_MontantHT) IS NOT NULL THEN TRY_CONVERT(float, DL_MontantHT)
                         WHEN TRY_CONVERT(float, DL_PrixUnitaire) IS NOT NULL AND TRY_CONVERT(float, DL_Qte) IS NOT NULL
                           THEN TRY_CONVERT(float, DL_PrixUnitaire) * TRY_CONVERT(float, DL_Qte)
                         WHEN TRY_CONVERT(float, DL_MontantTTC) IS NOT NULL THEN TRY_CONVERT(float, DL_MontantTTC)
                         WHEN TRY_CONVERT(float, DL_PUTTC) IS NOT NULL AND TRY_CONVERT(float, DL_Qte) IS NOT NULL
                           THEN TRY_CONVERT(float, DL_PUTTC) * TRY_CONVERT(float, DL_Qte)
                         ELSE 0
                       END
                     ) AS AmountHt
              FROM ${TABLE_SALES_LINES}
              WHERE ${bulkMode
                ? `ISNULL(LTRIM(RTRIM(CAST(AR_Ref AS NVARCHAR(64)))), '') <> ''`
                : `UPPER(LTRIM(RTRIM(CAST(AR_Ref AS NVARCHAR(64))))) IN (${placeholders.join(',')})`}
                AND ${dateWhere}
                ${whereFilter ? `AND (${whereFilter})` : ''}
              GROUP BY UPPER(LTRIM(RTRIM(CAST(AR_Ref AS NVARCHAR(64)))))
            `;
            const resultRows = await request.query(q);
            (resultRows.recordset || []).forEach(r => {
              const key = String(r.Ref || '').toUpperCase();
              if (refSet && !refSet.has(key)) return;
              resultMap[key] = (resultMap[key] || 0) + Number(r.Qty || 0);
              amountMap[key] = (amountMap[key] || 0) + Number(r.AmountHt || 0);
            });
          }
          return { qtyMap: resultMap, amountMap };
        };

        const mapCount = (mapObj = {}) => Object.keys(mapObj || {}).length;
        const mapQtyTotal = (mapObj = {}) => Object.values(mapObj || {}).reduce((sum, value) => sum + Number(value || 0), 0);

        // Filtre Sage configuré (source de vérité)
        if (strictFilter) {
          const filteredMap = await queryMap(SAGE_SALES_FILTER);
          const strictQtyMap = filteredMap.qtyMap || {};
          const strictAmountMap = filteredMap.amountMap || {};
          // Le filtre ventes strict fait foi. Pas de repli automatique vers le mode
          // élargi : il compte transferts / BL internes comme des ventes et gonfle le CA.
          return { map: strictQtyMap, amountMap: strictAmountMap, mode: 'filtered_strict' };
        }

        // Mode non strict: élargit la recherche sans filtre documentaire.
        const broadMap = await queryMap('');
        const broadCount = Object.keys(broadMap?.qtyMap || {}).length;
        if (broadCount > 0) {
          return { map: broadMap.qtyMap || {}, amountMap: broadMap.amountMap || {}, mode: 'all_docs' };
        }

        // Fallback défensif si aucune donnée en mode élargi.
        const filteredMap = await queryMap(SAGE_SALES_FILTER);
        return { map: filteredMap.qtyMap || {}, amountMap: filteredMap.amountMap || {}, mode: 'filtered_fallback' };
      },
    });
    res.json({
      ok: true,
      months,
      year: year || null,
      from: from || null,
      to: to || null,
      strictFilter,
      mode: result?.value?.mode || 'filtered',
      count: Object.keys(result?.value?.map || {}).length,
      map: result?.value?.map || {},
      amountMap: result?.value?.amountMap || {},
      fromOffline: result.fromOffline,
      offlineUpdatedAt: result.offlineUpdatedAt || null,
    });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'sage', message: error.message });
  }
});

app.post('/api/sage/sales-by-refs-segments', async (req, res) => {
  try {
    const refsRaw = Array.isArray(req.body?.refs) ? req.body.refs : [];
    const refs = [...new Set(refsRaw.map(r => String(r || '').trim().toUpperCase()).filter(Boolean))].slice(0, 20000);
    const months = Math.max(1, Math.min(Number(req.query.months || req.body?.months || SALES_MONTHS_DEFAULT), 60));
    const yearRaw = Number(req.query.year || req.body?.year || 0);
    const year = Number.isFinite(yearRaw) && yearRaw >= 2000 && yearRaw <= 2100 ? Math.trunc(yearRaw) : 0;
    const from = parseIsoDayValue(req.query.from || req.body?.from || '');
    const to = parseIsoDayValue(req.query.to || req.body?.to || '');
    const strictFilter = req.query.strict !== '0' && req.body?.strict !== false;
    if ((from && !to) || (!from && to)) {
      return res.status(400).json({ ok: false, source: 'sage', message: 'Paramètres from/to invalides (les deux sont requis).' });
    }
    if (from && to && from > to) {
      return res.status(400).json({ ok: false, source: 'sage', message: 'Période invalide: from > to.' });
    }
    if (refs.length === 0) {
      return res.json({
        ok: true,
        count: 0,
        map: {},
        amountMap: {},
        proQtyMap: {},
        proAmountMap: {},
        retailQtyMap: {},
        retailAmountMap: {},
      });
    }

    const skipCache = req.query.nocache === '1';
    const rangeToken = from && to ? `from=${from}|to=${to}` : `months=${months}|year=${year || 0}`;
    const cacheKey = makeCacheKey(
      'sage/sales-by-refs-segments',
      `${rangeToken}|strict=${strictFilter ? 1 : 0}|refs=${toStableKey(refs)}`
    );
    const payload = await cachedFetch({
      key: cacheKey,
      ttlMs: CACHE_TTL_SHORT_MS,
      skipCache,
      fetcher: async () => {
        const dateWhere = from && to
          ? `TRY_CONVERT(date, l.${SAGE_SALES_DATE_SQL}) >= TRY_CONVERT(date, @fromDate, 23) AND TRY_CONVERT(date, l.${SAGE_SALES_DATE_SQL}) < DATEADD(day, 1, TRY_CONVERT(date, @toDate, 23))`
          : (year > 0
            ? `DATEPART(year, TRY_CONVERT(datetime, l.${SAGE_SALES_DATE_SQL})) = @year`
            : `TRY_CONVERT(datetime, l.${SAGE_SALES_DATE_SQL}) >= DATEADD(month, -${months}, GETDATE())`);
        const mapCount = (mapObj = {}) => Object.keys(mapObj || {}).length;
        const mapQtyTotal = (mapObj = {}) => Object.values(mapObj || {}).reduce((sum, value) => sum + Number(value || 0), 0);
        const queryRows = async (whereFilter = '') => {
          const totalQtyMap = {};
          const totalAmountMap = {};
          const proQtyMap = {};
          const proAmountMap = {};
          const retailQtyMap = {};
          const retailAmountMap = {};
          const chunkSize = 1000;
          // Basculé sur HOUSE_REPORTING (synchro ~60s) — voir /api/sage/promotions.
          const p = await getReportingPool();
          for (let offset = 0; offset < refs.length; offset += chunkSize) {
            const chunk = refs.slice(offset, offset + chunkSize);
            const request = p.request();
            if (from && to) {
              request.input('fromDate', from);
              request.input('toDate', to);
            } else if (year > 0) {
              request.input('year', year);
            }
            const placeholders = chunk.map((ref, i) => {
              const key = `r${i}`;
              request.input(key, ref);
              return `@${key}`;
            });
            const query = `
              SELECT
                UPPER(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64))))) AS ref,
                UPPER(LTRIM(RTRIM(CAST(l.CT_Num AS NVARCHAR(64))))) AS customerCode,
                MAX(NULLIF(LTRIM(RTRIM(CAST(ct.CT_Intitule AS NVARCHAR(255)))), '')) AS customerName,
                SUM(CASE WHEN TRY_CONVERT(float, l.DL_Qte) IS NULL THEN 0 ELSE TRY_CONVERT(float, l.DL_Qte) END) AS qty,
                SUM(
                  CASE
                    WHEN TRY_CONVERT(float, l.DL_MontantHT) IS NOT NULL THEN TRY_CONVERT(float, l.DL_MontantHT)
                    WHEN TRY_CONVERT(float, l.DL_PrixUnitaire) IS NOT NULL AND TRY_CONVERT(float, l.DL_Qte) IS NOT NULL
                      THEN TRY_CONVERT(float, l.DL_PrixUnitaire) * TRY_CONVERT(float, l.DL_Qte)
                    WHEN TRY_CONVERT(float, l.DL_MontantTTC) IS NOT NULL THEN TRY_CONVERT(float, l.DL_MontantTTC)
                    WHEN TRY_CONVERT(float, l.DL_PUTTC) IS NOT NULL AND TRY_CONVERT(float, l.DL_Qte) IS NOT NULL
                      THEN TRY_CONVERT(float, l.DL_PUTTC) * TRY_CONVERT(float, l.DL_Qte)
                    ELSE 0
                  END
                ) AS amountHt
              FROM ${TABLE_SALES_LINES} l
              LEFT JOIN ${TABLE_SUPPLIERS} ct
                ON ct.CT_Num = l.CT_Num
              WHERE UPPER(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64))))) IN (${placeholders.join(',')})
                AND ${dateWhere}
                ${whereFilter ? `AND (${whereFilter})` : ''}
              GROUP BY
                UPPER(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64))))),
                UPPER(LTRIM(RTRIM(CAST(l.CT_Num AS NVARCHAR(64)))))
            `;
            const resultRows = await request.query(query);
            (resultRows.recordset || []).forEach((row) => {
              const ref = String(row?.ref || '').trim().toUpperCase();
              if (!ref) return;
              const qty = Math.max(0, Number(row?.qty || 0));
              const amountHt = Math.max(0, Number(row?.amountHt || 0));
              totalQtyMap[ref] = (totalQtyMap[ref] || 0) + qty;
              totalAmountMap[ref] = (totalAmountMap[ref] || 0) + amountHt;
              const markerFields = {
                customerCode: String(row?.customerCode || '').trim().toUpperCase(),
                customerName: String(row?.customerName || '').trim(),
              };
              if (isProfessionalCustomerMarker(markerFields)) {
                proQtyMap[ref] = (proQtyMap[ref] || 0) + qty;
                proAmountMap[ref] = (proAmountMap[ref] || 0) + amountHt;
              } else {
                retailQtyMap[ref] = (retailQtyMap[ref] || 0) + qty;
                retailAmountMap[ref] = (retailAmountMap[ref] || 0) + amountHt;
              }
            });
          }
          return {
            map: totalQtyMap,
            amountMap: totalAmountMap,
            proQtyMap,
            proAmountMap,
            retailQtyMap,
            retailAmountMap,
          };
        };

        if (strictFilter) {
          const strictRows = await queryRows(SAGE_SALES_FILTER);
          const strictCoverage = refs.length > 0 ? (mapCount(strictRows.map) / refs.length) : 0;
          const strictQty = mapQtyTotal(strictRows.map);
          const shouldProbeBroad = refs.length >= 25 && strictCoverage < 0.35;
          if (shouldProbeBroad) {
            const broadRows = await queryRows('');
            const broadCount = mapCount(broadRows.map);
            const broadQty = mapQtyTotal(broadRows.map);
            const broadHasMoreRows = broadCount > (mapCount(strictRows.map) + Math.max(4, Math.floor(refs.length * 0.05)));
            const broadHasMoreQty = broadQty > (strictQty * 1.35);
            if (broadHasMoreRows || broadHasMoreQty) {
              return { ...broadRows, mode: 'all_docs_sparse_fallback' };
            }
          }
          return { ...strictRows, mode: 'filtered_strict' };
        }
        const broadRows = await queryRows('');
        if (mapCount(broadRows.map) > 0) {
          return { ...broadRows, mode: 'all_docs' };
        }
        const strictRows = await queryRows(SAGE_SALES_FILTER);
        return { ...strictRows, mode: 'filtered_fallback' };
      },
    });
    const value = payload || {};
    const designationMap = {};
    const refsForLabels = [...new Set(Object.keys(value?.map || {}).map((ref) => String(ref || '').trim().toUpperCase()).filter(Boolean))];
    if (refsForLabels.length > 0) {
      // Basculé sur HOUSE_REPORTING (synchro ~60s) — voir /api/sage/promotions.
      const p = await getReportingPool();
      const chunkSize = 1000;
      for (let offset = 0; offset < refsForLabels.length; offset += chunkSize) {
        const chunk = refsForLabels.slice(offset, offset + chunkSize);
        if (!chunk.length) continue;
        const request = p.request();
        const placeholders = chunk.map((ref, idx) => {
          const key = `d${offset}_${idx}`;
          request.input(key, ref);
          return `@${key}`;
        });
        const q = `
          SELECT
            UPPER(LTRIM(RTRIM(CAST(AR_Ref AS NVARCHAR(64))))) AS Ref,
            NULLIF(LTRIM(RTRIM(CAST(AR_Design AS NVARCHAR(255)))), '') AS Designation
          FROM ${TABLE_PRODUCTS}
          WHERE UPPER(LTRIM(RTRIM(CAST(AR_Ref AS NVARCHAR(64))))) IN (${placeholders.join(',')})
        `;
        const rows = await request.query(q);
        (rows.recordset || []).forEach((row) => {
          const ref = String(row?.Ref || '').trim().toUpperCase();
          if (!ref) return;
          const designation = String(row?.Designation || '').trim();
          if (designation) designationMap[ref] = designation;
        });
      }
    }
    res.json({
      ok: true,
      months,
      year: year || null,
      from: from || null,
      to: to || null,
      strictFilter,
      mode: value?.mode || 'filtered_strict',
      count: Object.keys(value?.map || {}).length,
      map: value?.map || {},
      amountMap: value?.amountMap || {},
      proQtyMap: value?.proQtyMap || {},
      proAmountMap: value?.proAmountMap || {},
      retailQtyMap: value?.retailQtyMap || {},
      retailAmountMap: value?.retailAmountMap || {},
      designationMap,
    });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'sage', message: error.message });
  }
});

// N° de pièce Sage (documents d'achat : demande, BC, BL, facture, avoir…) contenant
// les références d'un fournisseur. Sert au filtre « N° de pièce » de la fiche fournisseur.
app.post('/api/sage/supplier-pieces', async (req, res) => {
  try {
    const refsRaw = Array.isArray(req.body?.refs) ? req.body.refs : [];
    const refs = [...new Set(
      refsRaw.map((value) => String(value || '').trim().toUpperCase()).filter(Boolean)
    )].slice(0, 20000);
    if (!refs.length) return res.json({ ok: true, pieces: [] });
    const months = Math.min(Math.max(1, Number(req.body?.months || req.query.months || 36)), 240);
    const fromDateObj = new Date();
    fromDateObj.setMonth(fromDateObj.getMonth() - months);
    const fromDate = toIsoDateOnly(fromDateObj) || '1900-01-01';
    const skipCache = req.query.nocache === '1';
    const cacheKey = makeCacheKey('sage/supplier-pieces', `${fromDate}|${refs.length}|${toStableKey(refs)}`);
    const payload = await cachedFetch({
      key: cacheKey,
      ttlMs: CACHE_TTL_SHORT_MS,
      skipCache,
      fetcher: async () => {
        const p = await getReportingPool();
        const docsMap = new Map();
        const chunkSize = 1000;
        for (let offset = 0; offset < refs.length; offset += chunkSize) {
          const chunk = refs.slice(offset, offset + chunkSize);
          const request = p.request();
          request.input('fromDate', fromDate);
          const placeholders = chunk.map((ref, idx) => {
            request.input(`r${idx}`, ref);
            return `@r${idx}`;
          });
          const result = await request.query(`
            SELECT
              UPPER(LTRIM(RTRIM(CAST(l.DO_Piece AS NVARCHAR(64))))) AS piece,
              TRY_CONVERT(int, l.DO_Type) AS docType,
              MAX(TRY_CONVERT(datetime, l.DO_Date)) AS docDate,
              MAX(NULLIF(LTRIM(RTRIM(CAST(l.DO_Ref AS NVARCHAR(255)))), '')) AS docRef,
              MAX(UPPER(LTRIM(RTRIM(CAST(l.CT_Num AS NVARCHAR(64)))))) AS supplierCode,
              MAX(NULLIF(LTRIM(RTRIM(CAST(ct.CT_Intitule AS NVARCHAR(255)))), '')) AS supplierName,
              UPPER(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64))))) AS ref,
              SUM(CASE WHEN TRY_CONVERT(float, l.DL_Qte) IS NULL THEN 0 ELSE TRY_CONVERT(float, l.DL_Qte) END) AS qty
            FROM ${TABLE_SALES_LINES} l
            LEFT JOIN ${TABLE_SUPPLIERS} ct ON ct.CT_Num = l.CT_Num
            WHERE TRY_CONVERT(int, l.DO_Domaine) = 1
              AND UPPER(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64))))) IN (${placeholders.join(',')})
              AND TRY_CONVERT(date, l.DO_Date) >= TRY_CONVERT(date, @fromDate, 23)
              AND ISNULL(LTRIM(RTRIM(CAST(l.DO_Piece AS NVARCHAR(64)))), '') <> ''
            GROUP BY UPPER(LTRIM(RTRIM(CAST(l.DO_Piece AS NVARCHAR(64))))), TRY_CONVERT(int, l.DO_Type),
              UPPER(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64)))))
          `);
          (result.recordset || []).forEach((row) => {
            const piece = String(row?.piece || '').trim().toUpperCase();
            const ref = String(row?.ref || '').trim().toUpperCase();
            if (!piece || !ref) return;
            const docType = toDocTypeInt(row?.docType);
            const key = `${docType}::${piece}`;
            const current = docsMap.get(key) || {
              piece,
              pieceDisplay: normalizePurchasePieceDisplay(piece, docType),
              docType,
              docTypeLabel: resolvePurchaseWorkflowTypeMeta(docType).label,
              docDate: row?.docDate || null,
              docRef: String(row?.docRef || '').trim(),
              supplierCode: String(row?.supplierCode || '').trim(),
              supplierName: String(row?.supplierName || '').trim(),
              qty: 0,
              refs: [],
            };
            if (row?.docDate && (!current.docDate || new Date(row.docDate) > new Date(current.docDate))) current.docDate = row.docDate;
            current.qty += Number(row?.qty || 0) || 0;
            current.refs.push(ref);
            docsMap.set(key, current);
          });
        }
        const pieces = [...docsMap.values()].sort((a, b) => (
          new Date(b.docDate || 0).getTime() - new Date(a.docDate || 0).getTime()
        ));
        return { ok: true, fromDate, pieces };
      },
    });
    res.json(payload);
  } catch (error) {
    console.error('[sage/supplier-pieces]', error);
    res.status(500).json({ ok: false, source: 'sage', message: error?.message || 'Lecture des pièces Sage impossible.' });
  }
});

app.post('/api/sage/supplier-top-articles', async (req, res) => {
  try {
    const from = parseIsoDayValue(req.query.from || req.body?.from || '');
    const to = parseIsoDayValue(req.query.to || req.body?.to || '');
    const strictFilter = req.query.strict !== '0' && req.body?.strict !== false;
    const limit = Math.max(1, Math.min(Number(req.query.limit || req.body?.limit || 12), 200));
    const supplierName = String(req.body?.supplierName || req.query.supplierName || '').trim();
    const supplierCode = String(req.body?.supplierCode || req.query.supplierCode || '').trim().toUpperCase();
    const supplierKey = String(req.body?.supplierKey || req.query.supplierKey || '').trim();
    const refsRaw = Array.isArray(req.body?.refs) ? req.body.refs : [];
    const requestRefs = [...new Set(
      refsRaw
        .map((value) => String(value || '').trim().toUpperCase())
        .filter(Boolean)
    )].slice(0, 20000);
    if ((from && !to) || (!from && to)) {
      return res.status(400).json({ ok: false, source: 'sage', message: 'Paramètres from/to invalides (les deux sont requis).' });
    }
    if (!from || !to) {
      return res.status(400).json({ ok: false, source: 'sage', message: 'Paramètres from/to requis.' });
    }
    if (from > to) {
      return res.status(400).json({ ok: false, source: 'sage', message: 'Période invalide: from > to.' });
    }
    if (!supplierName && !supplierCode && requestRefs.length === 0) {
      return res.status(400).json({ ok: false, source: 'sage', message: 'Fournisseur ou refs requis.' });
    }

    const skipCache = req.query.nocache === '1';
    const supplierToken = [
      supplierCode || '-',
      normalizeText(supplierName || ''),
      normalizeText(supplierKey || ''),
      toStableKey(requestRefs.slice(0, 250)),
    ].join('|');
    const cacheKey = makeCacheKey(
      'sage/supplier-top-articles',
      `${from}|${to}|strict=${strictFilter ? 1 : 0}|limit=${limit}|${supplierToken}`
    );

    const payload = await cachedFetch({
      key: cacheKey,
      ttlMs: CACHE_TTL_SHORT_MS,
      skipCache,
      fetcher: async () => {
        // Basculé sur HOUSE_REPORTING (synchro ~60s) — voir /api/sage/promotions.
        const p = await getReportingPool();
        const refsSet = new Set();
        const supplierMatches = new Map();

        if (supplierName || supplierCode) {
          const request = p.request();
          request.input('supplierName', supplierName);
          request.input('supplierCode', supplierCode);
          const supplierWhere = [];
          if (supplierCode) {
            supplierWhere.push(`UPPER(LTRIM(RTRIM(CAST(af.CT_Num AS NVARCHAR(64))))) = @supplierCode`);
          }
          if (supplierName) {
            supplierWhere.push(`UPPER(LTRIM(RTRIM(CAST(ct.CT_Intitule AS NVARCHAR(255))))) COLLATE Latin1_General_CI_AI = UPPER(@supplierName) COLLATE Latin1_General_CI_AI`);
          }
          const query = `
            SELECT
              UPPER(LTRIM(RTRIM(CAST(af.AR_Ref AS NVARCHAR(64))))) AS ref,
              UPPER(LTRIM(RTRIM(CAST(af.CT_Num AS NVARCHAR(64))))) AS supplierCode,
              NULLIF(LTRIM(RTRIM(CAST(ct.CT_Intitule AS NVARCHAR(255)))), '') AS supplierName
            FROM ${TABLE_ART_SUPPLIERS} af
            LEFT JOIN ${TABLE_SUPPLIERS} ct
              ON ct.CT_Num = af.CT_Num
            WHERE af.AR_Ref IS NOT NULL
              AND LTRIM(RTRIM(CAST(af.AR_Ref AS NVARCHAR(64)))) <> ''
              AND (${supplierWhere.join(' OR ')})
          `;
          const supplierRows = await request.query(query);
          (supplierRows.recordset || []).forEach((row) => {
            const ref = String(row?.ref || '').trim().toUpperCase();
            if (!ref) return;
            refsSet.add(ref);
            const code = String(row?.supplierCode || '').trim().toUpperCase();
            const name = String(row?.supplierName || '').trim();
            const key = `${code}::${name}`;
            if (!supplierMatches.has(key)) {
              supplierMatches.set(key, { code, name });
            }
          });
        }

        requestRefs.forEach((ref) => refsSet.add(ref));
        const refs = [...refsSet].slice(0, 20000);

        const makeMapCount = (mapObj = {}) => Object.keys(mapObj || {}).length;
        const makeMapQtyTotal = (mapObj = {}) => (
          Object.values(mapObj || {}).reduce((sum, value) => sum + Number(value || 0), 0)
        );

        const querySales = async (whereFilter = '') => {
          const qtyMap = {};
          const amountMap = {};
          const chunkSize = 1000;
          for (let offset = 0; offset < refs.length; offset += chunkSize) {
            const chunk = refs.slice(offset, offset + chunkSize);
            if (!chunk.length) continue;
            const request = p.request();
            request.input('fromDate', from);
            request.input('toDate', to);
            const placeholders = chunk.map((ref, idx) => {
              const key = `r${idx}`;
              request.input(key, ref);
              return `@${key}`;
            });
            const q = `
              SELECT
                UPPER(LTRIM(RTRIM(CAST(AR_Ref AS NVARCHAR(64))))) AS Ref,
                SUM(CASE WHEN TRY_CONVERT(float, DL_Qte) IS NULL THEN 0 ELSE TRY_CONVERT(float, DL_Qte) END) AS Qty,
                SUM(
                  CASE
                    WHEN TRY_CONVERT(float, DL_MontantHT) IS NOT NULL THEN TRY_CONVERT(float, DL_MontantHT)
                    WHEN TRY_CONVERT(float, DL_PrixUnitaire) IS NOT NULL AND TRY_CONVERT(float, DL_Qte) IS NOT NULL
                      THEN TRY_CONVERT(float, DL_PrixUnitaire) * TRY_CONVERT(float, DL_Qte)
                    WHEN TRY_CONVERT(float, DL_MontantTTC) IS NOT NULL THEN TRY_CONVERT(float, DL_MontantTTC)
                    WHEN TRY_CONVERT(float, DL_PUTTC) IS NOT NULL AND TRY_CONVERT(float, DL_Qte) IS NOT NULL
                      THEN TRY_CONVERT(float, DL_PUTTC) * TRY_CONVERT(float, DL_Qte)
                    ELSE 0
                  END
                ) AS AmountHt
              FROM ${TABLE_SALES_LINES}
              WHERE UPPER(LTRIM(RTRIM(CAST(AR_Ref AS NVARCHAR(64))))) IN (${placeholders.join(',')})
                AND TRY_CONVERT(date, ${SAGE_SALES_DATE_SQL}) >= TRY_CONVERT(date, @fromDate, 23)
                AND TRY_CONVERT(date, ${SAGE_SALES_DATE_SQL}) < DATEADD(day, 1, TRY_CONVERT(date, @toDate, 23))
                ${whereFilter ? `AND (${whereFilter})` : ''}
              GROUP BY UPPER(LTRIM(RTRIM(CAST(AR_Ref AS NVARCHAR(64)))))
            `;
            const rows = await request.query(q);
            (rows.recordset || []).forEach((row) => {
              const key = String(row?.Ref || '').trim().toUpperCase();
              if (!key) return;
              qtyMap[key] = (qtyMap[key] || 0) + Number(row?.Qty || 0);
              amountMap[key] = (amountMap[key] || 0) + Number(row?.AmountHt || 0);
            });
          }
          return { qtyMap, amountMap };
        };

        if (refs.length === 0) {
          return {
            rows: [],
            map: {},
            amountMap: {},
            meta: {
              mode: 'no_refs',
              fallbackUsed: false,
              strictRequested: strictFilter,
              period: { from, to },
              supplier: {
                name: supplierName || null,
                code: supplierCode || null,
                supplierKey: supplierKey || null,
                refsFromSupplier: 0,
                refsFromRequest: requestRefs.length,
                refsUsed: 0,
                matchedSuppliers: supplierMatches.size,
              },
              computedAt: new Date().toISOString(),
            },
          };
        }

        let selected = { qtyMap: {}, amountMap: {} };
        let mode = 'strict';
        let fallbackUsed = false;

        if (strictFilter) {
          const strictResult = await querySales(SAGE_SALES_FILTER);
          selected = strictResult;
          const strictCount = makeMapCount(strictResult.qtyMap);
          const strictQty = makeMapQtyTotal(strictResult.qtyMap);
          const probeBroad = strictCount === 0 || strictQty <= 0 || strictCount < Math.max(3, Math.floor(refs.length * 0.08));
          if (probeBroad) {
            const broadResult = await querySales('');
            const broadCount = makeMapCount(broadResult.qtyMap);
            const broadQty = makeMapQtyTotal(broadResult.qtyMap);
            const broadBetter = broadCount > (strictCount + 2) || broadQty > (strictQty * 1.35);
            if (broadBetter) {
              selected = broadResult;
              mode = 'all_docs_sparse_fallback';
              fallbackUsed = true;
            }
          }
        } else {
          const broadResult = await querySales('');
          if (makeMapCount(broadResult.qtyMap) > 0) {
            selected = broadResult;
            mode = 'all_docs';
          } else {
            selected = await querySales(SAGE_SALES_FILTER);
            mode = 'filtered_fallback';
          }
        }

        const rankedRefs = Object.keys(selected.qtyMap || {})
          .sort((a, b) => {
            const qtyDiff = Number(selected.qtyMap[b] || 0) - Number(selected.qtyMap[a] || 0);
            if (qtyDiff !== 0) return qtyDiff;
            const amountDiff = Number(selected.amountMap[b] || 0) - Number(selected.amountMap[a] || 0);
            if (amountDiff !== 0) return amountDiff;
            return String(a).localeCompare(String(b));
          });

        const topRefsForLabels = rankedRefs.slice(0, Math.max(limit * 3, 50));
        const labelMap = {};
        if (topRefsForLabels.length > 0) {
          const chunkSize = 1000;
          for (let offset = 0; offset < topRefsForLabels.length; offset += chunkSize) {
            const chunk = topRefsForLabels.slice(offset, offset + chunkSize);
            const request = p.request();
            const placeholders = chunk.map((ref, idx) => {
              const key = `p${offset}_${idx}`;
              request.input(key, ref);
              return `@${key}`;
            });
            const q = `
              SELECT
                UPPER(LTRIM(RTRIM(CAST(AR_Ref AS NVARCHAR(64))))) AS Ref,
                NULLIF(LTRIM(RTRIM(CAST(AR_Design AS NVARCHAR(255)))), '') AS Designation
              FROM ${TABLE_PRODUCTS}
              WHERE UPPER(LTRIM(RTRIM(CAST(AR_Ref AS NVARCHAR(64))))) IN (${placeholders.join(',')})
            `;
            const rows = await request.query(q);
            (rows.recordset || []).forEach((row) => {
              const ref = String(row?.Ref || '').trim().toUpperCase();
              if (!ref) return;
              labelMap[ref] = String(row?.Designation || '').trim();
            });
          }
        }

        const rows = rankedRefs.slice(0, limit).map((ref, idx) => ({
          rank: idx + 1,
          ref,
          designation: labelMap[ref] || ref,
          qty: Number(selected.qtyMap?.[ref] || 0),
          amountHt: Number(selected.amountMap?.[ref] || 0),
        }));

        return {
          rows,
          map: selected.qtyMap || {},
          amountMap: selected.amountMap || {},
          meta: {
            mode,
            fallbackUsed,
            strictRequested: strictFilter,
            period: { from, to },
            supplier: {
              name: supplierName || null,
              code: supplierCode || null,
              supplierKey: supplierKey || null,
              refsFromSupplier: Math.max(0, refs.length - requestRefs.length),
              refsFromRequest: requestRefs.length,
              refsUsed: refs.length,
              matchedSuppliers: supplierMatches.size,
            },
            computedAt: new Date().toISOString(),
          },
        };
      },
    });

    const value = payload || {};
    res.json({
      ok: true,
      source: 'sage',
      from,
      to,
      strictFilter,
      count: Array.isArray(value?.rows) ? value.rows.length : 0,
      rows: Array.isArray(value?.rows) ? value.rows : [],
      map: value?.map || {},
      amountMap: value?.amountMap || {},
      meta: value?.meta || null,
      fromOffline: false,
      cachedAt: new Date().toISOString(),
    });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'sage', message: error.message });
  }
});

app.post('/api/sage/sales-doc-lines', async (req, res) => {
  try {
    const refsRaw = Array.isArray(req.body?.refs) ? req.body.refs : [];
    const refs = [...new Set(refsRaw.map(r => String(r || '').trim().toUpperCase()).filter(Boolean))].slice(0, 20000);
    const from = parseIsoDayValue(req.query.from || req.body?.from || '');
    const to = parseIsoDayValue(req.query.to || req.body?.to || '');
    const segmentRaw = String(req.query.segment || req.body?.segment || 'all').trim().toLowerCase();
    const segment = segmentRaw === 'b2b' || segmentRaw === 'b2c' ? segmentRaw : 'all';
    const includeDocContextRaw = String(req.query.includeDocContext ?? req.body?.includeDocContext ?? '0').trim().toLowerCase();
    const includeDocContext = includeDocContextRaw === '1' || includeDocContextRaw === 'true' || includeDocContextRaw === 'yes';
    const hasRange = !!(from && to);
    const limitDocs = Math.max(1, Math.min(Number(req.query.limitDocs || req.body?.limitDocs || 240), 1200));
    if ((from && !to) || (!from && to)) {
      return res.status(400).json({ ok: false, source: 'sage', message: 'Paramètres from/to invalides (les deux sont requis).' });
    }
    if (hasRange && from > to) {
      return res.status(400).json({ ok: false, source: 'sage', message: 'Période invalide: from > to.' });
    }
    if (refs.length === 0) {
      return res.json({
        ok: true,
        from: from || null,
        to: to || null,
        count: 0,
        totals: { docs: 0, lines: 0, qty: 0, amountHt: 0 },
        docs: [],
      });
    }
    const skipCache = req.query.nocache === '1';
    const rangeToken = hasRange ? `${from}|${to}` : 'rolling_12m';
    const cacheKey = makeCacheKey('sage/sales-doc-lines', `${rangeToken}|docs=${limitDocs}|segment=${segment}|context=${includeDocContext ? 1 : 0}|refs=${toStableKey(refs)}`);
    const payload = await cachedFetch({
      key: cacheKey,
      ttlMs: CACHE_TTL_SHORT_MS,
      skipCache,
      fetcher: async () => {
        const targetRefsSet = new Set(refs);
        const docsMap = new Map();
        const chunkSize = 1000;
        // Basculé sur HOUSE_REPORTING (synchro ~60s) — voir /api/sage/promotions.
        const p = await getReportingPool();
        for (let offset = 0; offset < refs.length; offset += chunkSize) {
          const chunk = refs.slice(offset, offset + chunkSize);
          const request = p.request();
          if (hasRange) {
            request.input('fromDate', from);
            request.input('toDate', to);
          }
          const placeholders = chunk.map((ref, i) => {
            const key = `r${i}`;
            request.input(key, ref);
            return `@${key}`;
          });
          const dateWhereSql = hasRange
            ? `TRY_CONVERT(date, l.${SAGE_SALES_DATE_SQL}) >= TRY_CONVERT(date, @fromDate, 23)
               AND TRY_CONVERT(date, l.${SAGE_SALES_DATE_SQL}) < DATEADD(day, 1, TRY_CONVERT(date, @toDate, 23))`
            : `TRY_CONVERT(datetime, l.${SAGE_SALES_DATE_SQL}) >= DATEADD(month, -12, GETDATE())`;
          const q = `
            SELECT
              UPPER(LTRIM(RTRIM(CAST(l.DO_Piece AS NVARCHAR(64))))) AS docId,
              MAX(TRY_CONVERT(datetime, l.${SAGE_SALES_DATE_SQL})) AS docDate,
              UPPER(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64))))) AS ref,
              UPPER(LTRIM(RTRIM(CAST(l.CT_Num AS NVARCHAR(64))))) AS customerCode,
              MAX(NULLIF(LTRIM(RTRIM(CAST(ct.CT_Intitule AS NVARCHAR(255)))), '')) AS customerName,
              MAX(COALESCE(
                NULLIF(LTRIM(RTRIM(CAST(l.DL_Design AS NVARCHAR(255)))), ''),
                NULLIF(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(255)))), '')
              )) AS designation,
              SUM(CASE WHEN TRY_CONVERT(float, l.DL_Qte) IS NULL THEN 0 ELSE TRY_CONVERT(float, l.DL_Qte) END) AS qty,
              SUM(
                CASE
                  WHEN TRY_CONVERT(float, l.DL_MontantHT) IS NOT NULL THEN TRY_CONVERT(float, l.DL_MontantHT)
                  WHEN TRY_CONVERT(float, l.DL_PrixUnitaire) IS NOT NULL AND TRY_CONVERT(float, l.DL_Qte) IS NOT NULL
                    THEN TRY_CONVERT(float, l.DL_PrixUnitaire) * TRY_CONVERT(float, l.DL_Qte)
                  WHEN TRY_CONVERT(float, l.DL_MontantTTC) IS NOT NULL THEN TRY_CONVERT(float, l.DL_MontantTTC)
                  WHEN TRY_CONVERT(float, l.DL_PUTTC) IS NOT NULL AND TRY_CONVERT(float, l.DL_Qte) IS NOT NULL
                    THEN TRY_CONVERT(float, l.DL_PUTTC) * TRY_CONVERT(float, l.DL_Qte)
                  ELSE 0
                END
              ) AS amountHt
            FROM ${TABLE_SALES_LINES} l
            LEFT JOIN ${TABLE_SUPPLIERS} ct
              ON ct.CT_Num = l.CT_Num
            WHERE UPPER(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64))))) IN (${placeholders.join(',')})
              AND ISNULL(LTRIM(RTRIM(CAST(l.DO_Piece AS NVARCHAR(64)))), '') <> ''
              AND ${dateWhereSql}
              AND ${SAGE_SALES_FILTER}
            GROUP BY
              UPPER(LTRIM(RTRIM(CAST(l.DO_Piece AS NVARCHAR(64))))),
              UPPER(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64))))),
              UPPER(LTRIM(RTRIM(CAST(l.CT_Num AS NVARCHAR(64)))))
          `;
          const resultRows = await request.query(q);
          (resultRows.recordset || []).forEach((row) => {
            const docId = String(row?.docId || '').trim().toUpperCase();
            const ref = String(row?.ref || '').trim().toUpperCase();
            if (!docId || !ref) return;
            const customerCode = String(row?.customerCode || '').trim().toUpperCase();
            const customerName = String(row?.customerName || '').trim();
            const isPro = isProfessionalCustomerMarker({ customerCode, customerName });
            if (segment === 'b2b' && !isPro) return;
            if (segment === 'b2c' && isPro) return;
            const qty = Math.max(0, Number(row?.qty || 0));
            const amountHt = Math.max(0, Number(row?.amountHt || 0));
            const designation = String(row?.designation || ref || '').trim();
            const docDateIso = row?.docDate
              ? (() => {
                  const d = new Date(row.docDate);
                  return Number.isNaN(d.getTime()) ? '' : d.toISOString();
                })()
              : '';
            const cur = docsMap.get(docId) || { docId, docDate: '', qty: 0, amountHt: 0, customerCode: '', customerName: '', lines: [] };
            if (docDateIso && (!cur.docDate || docDateIso > cur.docDate)) cur.docDate = docDateIso;
            if (!cur.customerCode && customerCode) cur.customerCode = customerCode;
            if (!cur.customerName && customerName) cur.customerName = customerName;
            cur.qty += qty;
            cur.amountHt += amountHt;
            cur.lines.push({ ref, designation, qty, amountHt, isTargetRef: true });
            docsMap.set(docId, cur);
          });
        }
        if (includeDocContext && docsMap.size > 0) {
          const docIds = [...docsMap.keys()];
          const docChunkSize = 500;
          for (let offset = 0; offset < docIds.length; offset += docChunkSize) {
            const chunk = docIds.slice(offset, offset + docChunkSize);
            const request = p.request();
            if (hasRange) {
              request.input('fromDate', from);
              request.input('toDate', to);
            }
            const placeholders = chunk.map((docId, i) => {
              const key = `d${i}`;
              request.input(key, docId);
              return `@${key}`;
            });
            const dateWhereSql = hasRange
              ? `TRY_CONVERT(date, l.${SAGE_SALES_DATE_SQL}) >= TRY_CONVERT(date, @fromDate, 23)
                 AND TRY_CONVERT(date, l.${SAGE_SALES_DATE_SQL}) < DATEADD(day, 1, TRY_CONVERT(date, @toDate, 23))`
              : `TRY_CONVERT(datetime, l.${SAGE_SALES_DATE_SQL}) >= DATEADD(month, -12, GETDATE())`;
            const q = `
              SELECT
                UPPER(LTRIM(RTRIM(CAST(l.DO_Piece AS NVARCHAR(64))))) AS docId,
                MAX(TRY_CONVERT(datetime, l.${SAGE_SALES_DATE_SQL})) AS docDate,
                UPPER(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64))))) AS ref,
                UPPER(LTRIM(RTRIM(CAST(l.CT_Num AS NVARCHAR(64))))) AS customerCode,
                MAX(NULLIF(LTRIM(RTRIM(CAST(ct.CT_Intitule AS NVARCHAR(255)))), '')) AS customerName,
                MAX(COALESCE(
                  NULLIF(LTRIM(RTRIM(CAST(l.DL_Design AS NVARCHAR(255)))), ''),
                  NULLIF(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(255)))), '')
                )) AS designation,
                SUM(CASE WHEN TRY_CONVERT(float, l.DL_Qte) IS NULL THEN 0 ELSE TRY_CONVERT(float, l.DL_Qte) END) AS qty,
                SUM(
                  CASE
                    WHEN TRY_CONVERT(float, l.DL_MontantHT) IS NOT NULL THEN TRY_CONVERT(float, l.DL_MontantHT)
                    WHEN TRY_CONVERT(float, l.DL_PrixUnitaire) IS NOT NULL AND TRY_CONVERT(float, l.DL_Qte) IS NOT NULL
                      THEN TRY_CONVERT(float, l.DL_PrixUnitaire) * TRY_CONVERT(float, l.DL_Qte)
                    WHEN TRY_CONVERT(float, l.DL_MontantTTC) IS NOT NULL THEN TRY_CONVERT(float, l.DL_MontantTTC)
                    WHEN TRY_CONVERT(float, l.DL_PUTTC) IS NOT NULL AND TRY_CONVERT(float, l.DL_Qte) IS NOT NULL
                      THEN TRY_CONVERT(float, l.DL_PUTTC) * TRY_CONVERT(float, l.DL_Qte)
                    ELSE 0
                  END
                ) AS amountHt
              FROM ${TABLE_SALES_LINES} l
              LEFT JOIN ${TABLE_SUPPLIERS} ct
                ON ct.CT_Num = l.CT_Num
              WHERE UPPER(LTRIM(RTRIM(CAST(l.DO_Piece AS NVARCHAR(64))))) IN (${placeholders.join(',')})
                AND ISNULL(LTRIM(RTRIM(CAST(l.DO_Piece AS NVARCHAR(64)))), '') <> ''
                AND ${dateWhereSql}
                AND ${SAGE_SALES_FILTER}
              GROUP BY
                UPPER(LTRIM(RTRIM(CAST(l.DO_Piece AS NVARCHAR(64))))),
                UPPER(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64))))),
                UPPER(LTRIM(RTRIM(CAST(l.CT_Num AS NVARCHAR(64)))))
            `;
            const resultRows = await request.query(q);
            (resultRows.recordset || []).forEach((row) => {
              const docId = String(row?.docId || '').trim().toUpperCase();
              const ref = String(row?.ref || '').trim().toUpperCase();
              if (!docId || !ref) return;
              const doc = docsMap.get(docId);
              if (!doc) return;
              const customerCode = String(row?.customerCode || '').trim().toUpperCase();
              const customerName = String(row?.customerName || '').trim();
              const isPro = isProfessionalCustomerMarker({ customerCode, customerName });
              if (segment === 'b2b' && !isPro) return;
              if (segment === 'b2c' && isPro) return;
              const qty = Math.max(0, Number(row?.qty || 0));
              const amountHt = Math.max(0, Number(row?.amountHt || 0));
              const designation = String(row?.designation || ref || '').trim();
              const docDateIso = row?.docDate
                ? (() => {
                    const d = new Date(row.docDate);
                    return Number.isNaN(d.getTime()) ? '' : d.toISOString();
                  })()
                : '';
              if (docDateIso && (!doc.docDate || docDateIso > doc.docDate)) doc.docDate = docDateIso;
              if (!doc.customerCode && customerCode) doc.customerCode = customerCode;
              if (!doc.customerName && customerName) doc.customerName = customerName;
              if (!doc._contextLineMap) doc._contextLineMap = new Map();
              const current = doc._contextLineMap.get(ref) || {
                ref,
                designation,
                qty: 0,
                amountHt: 0,
                isTargetRef: targetRefsSet.has(ref),
              };
              current.qty += qty;
              current.amountHt += amountHt;
              if (!current.designation && designation) current.designation = designation;
              if (targetRefsSet.has(ref)) current.isTargetRef = true;
              doc._contextLineMap.set(ref, current);
              docsMap.set(docId, doc);
            });
          }
          docsMap.forEach((doc, docId) => {
            const contextMap = doc?._contextLineMap instanceof Map ? doc._contextLineMap : null;
            if (!contextMap || contextMap.size === 0) return;
            const contextLines = [...contextMap.values()].sort((a, b) => (
              (b.isTargetRef ? 1 : 0) - (a.isTargetRef ? 1 : 0)
              || b.qty - a.qty
              || b.amountHt - a.amountHt
              || String(a.ref || '').localeCompare(String(b.ref || ''))
            ));
            const totalQty = contextLines.reduce((sum, line) => sum + Math.max(0, Number(line?.qty || 0)), 0);
            const totalAmountHt = contextLines.reduce((sum, line) => sum + Math.max(0, Number(line?.amountHt || 0)), 0);
            const matchedLines = contextLines.filter((line) => !!line?.isTargetRef);
            docsMap.set(docId, {
              ...doc,
              lines: contextLines,
              totalQty,
              totalAmountHt,
              matchedLinesCount: matchedLines.length,
            });
          });
        }
        const docs = [...docsMap.values()]
          .map((doc) => ({
            ...doc,
            lines: (doc.lines || []).sort((a, b) => (
              (b.isTargetRef ? 1 : 0) - (a.isTargetRef ? 1 : 0)
              || b.qty - a.qty
              || b.amountHt - a.amountHt
              || String(a.ref || '').localeCompare(String(b.ref || ''))
            )),
            matchedQty: Math.max(0, Number(doc?.qty || 0)),
            matchedAmountHt: Math.max(0, Number(doc?.amountHt || 0)),
            matchedLinesCount: Number.isFinite(Number(doc?.matchedLinesCount))
              ? Math.max(0, Math.round(Number(doc?.matchedLinesCount || 0)))
              : Math.max(0, (Array.isArray(doc?.lines) ? doc.lines.filter((line) => !!line?.isTargetRef).length : 0)),
            totalQty: Number.isFinite(Number(doc?.totalQty))
              ? Math.max(0, Number(doc.totalQty))
              : Math.max(0, Number(doc?.qty || 0)),
            totalAmountHt: Number.isFinite(Number(doc?.totalAmountHt))
              ? Math.max(0, Number(doc.totalAmountHt))
              : Math.max(0, Number(doc?.amountHt || 0)),
          }))
          .sort((a, b) => new Date(b.docDate || 0).getTime() - new Date(a.docDate || 0).getTime() || b.amountHt - a.amountHt)
          .slice(0, limitDocs);
        const totals = docs.reduce((acc, doc) => {
          acc.docs += 1;
          acc.lines += Math.max(0, Math.round(Number(doc?.matchedLinesCount || 0)));
          acc.qty += Math.max(0, Number(doc?.matchedQty ?? doc?.qty ?? 0));
          acc.amountHt += Math.max(0, Number(doc?.matchedAmountHt ?? doc?.amountHt ?? 0));
          return acc;
        }, { docs: 0, lines: 0, qty: 0, amountHt: 0 });
        const sanitizedDocs = docs.map((doc) => {
          const next = { ...doc };
          delete next._contextLineMap;
          return next;
        });
        return {
          from: from || null,
          to: to || null,
          segment,
          count: sanitizedDocs.length,
          totals,
          docs: sanitizedDocs,
          includeDocContext,
        };
      },
    });
    return res.json({
      ok: true,
      from: payload?.from || (from || null),
      to: payload?.to || (to || null),
      segment: payload?.segment || segment,
      count: Number(payload?.count || 0),
      totals: payload?.totals || { docs: 0, lines: 0, qty: 0, amountHt: 0 },
      docs: Array.isArray(payload?.docs) ? payload.docs : [],
      includeDocContext: !!payload?.includeDocContext,
    });
  } catch (error) {
    return res.status(500).json({ ok: false, source: 'sage', message: error.message });
  }
});

// Documents Sage (ventes ou achats) contenant un article — alimente le panneau "fiche produit"
// accessible depuis n'importe quel écran. Lu sur HOUSE_REPORTING comme les autres rapports.
const SAGE_SALES_DOC_TYPE_LABELS = {
  0: 'Devis',
  1: 'Bon de commande',
  2: 'Préparation livraison',
  3: 'Bon de livraison',
  4: 'Bon de retour',
  5: "Bon d'avoir",
  6: 'Ticket / facture en cours',
  7: 'Facture',
};
app.get('/api/sage/product-documents', async (req, res) => {
  try {
    const refs = [...new Set(String(req.query.refs || req.query.ref || '')
      .split(/[,;\s]+/)
      .map(r => r.trim().toUpperCase())
      .filter(Boolean))].slice(0, 60);
    const kind = String(req.query.kind || 'sales').trim().toLowerCase() === 'purchases' ? 'purchases' : 'sales';
    const months = Math.min(Math.max(1, Number(req.query.months || 24)), 120);
    const limit = Math.min(Math.max(20, Number(req.query.limit || 600)), 3000);
    if (!refs.length) return res.status(400).json({ ok: false, source: 'sage', message: 'Paramètre ref requis.' });
    const skipCache = req.query.nocache === '1';
    const cacheKey = makeCacheKey('sage/product-documents-v2', `${kind}|${months}|${limit}|${toStableKey(refs)}`);
    const payload = await cachedFetch({
      key: cacheKey,
      ttlMs: CACHE_TTL_SHORT_MS,
      skipCache,
      fetcher: async () => {
        const fromDateObj = new Date();
        fromDateObj.setMonth(fromDateObj.getMonth() - months);
        const params = { fromDate: toIsoDateOnly(fromDateObj) || '1900-01-01' };
        const placeholders = refs.map((ref, i) => {
          params[`r${i}`] = ref;
          return `@r${i}`;
        });
        const domainSql = kind === 'purchases'
          ? 'l.DO_Domaine = 1'
          // Devis (DO_Type 0) exclus : non facturés, ce ne sont pas des ventes.
          : '((l.DO_Domaine = 0 AND l.DO_Type <> 0) OR (l.DO_Domaine = 3 AND l.DO_Type = 30))';
        const rows = await runReportingQuery(`
          SELECT TOP (${limit})
            UPPER(LTRIM(RTRIM(CAST(l.DO_Piece AS NVARCHAR(64))))) AS piece,
            TRY_CONVERT(int, l.DO_Domaine) AS domain,
            TRY_CONVERT(int, l.DO_Type) AS docType,
            TRY_CONVERT(datetime, l.DO_Date) AS docDate,
            NULLIF(LTRIM(RTRIM(CAST(l.DO_Ref AS NVARCHAR(255)))), '') AS docRef,
            UPPER(LTRIM(RTRIM(CAST(l.CT_Num AS NVARCHAR(64))))) AS partyCode,
            NULLIF(LTRIM(RTRIM(CAST(ct.CT_Intitule AS NVARCHAR(255)))), '') AS partyName,
            UPPER(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64))))) AS ref,
            NULLIF(LTRIM(RTRIM(CAST(l.DL_Design AS NVARCHAR(255)))), '') AS designation,
            TRY_CONVERT(float, l.DL_Qte) AS qty,
            TRY_CONVERT(float, l.DL_PrixUnitaire) AS unitPriceHt,
            TRY_CONVERT(float, l.DL_MontantHT) AS amountHt,
            TRY_CONVERT(float, l.DL_MontantTTC) AS amountTtc${kind === 'purchases' ? `,
            COALESCE(
              NULLIF(LTRIM(RTRIM(CAST(l.AF_RefFourniss AS NVARCHAR(64)))), ''),
              NULLIF(LTRIM(RTRIM(CAST(af.AF_RefFourniss AS NVARCHAR(64)))), '')
            ) AS supplierRef` : ''}
          FROM ${TABLE_SALES_LINES} l
          LEFT JOIN ${TABLE_SUPPLIERS} ct ON ct.CT_Num = l.CT_Num
          ${kind === 'purchases' ? `LEFT JOIN ${TABLE_ART_SUPPLIERS} af ON af.AR_Ref = l.AR_Ref AND af.CT_Num = l.CT_Num` : ''}
          WHERE l.AR_Ref IN (${placeholders.join(',')})
            AND ${domainSql}
            AND l.DO_Date >= TRY_CONVERT(date, @fromDate, 23)
            AND ISNULL(LTRIM(RTRIM(CAST(l.DO_Piece AS NVARCHAR(64)))), '') <> ''
          ORDER BY l.DO_Date DESC, l.DL_No DESC
        `, params);
        const toNum = (value) => {
          const n = Number(value || 0);
          return Number.isFinite(n) ? n : 0;
        };
        const lines = (rows || []).map((row) => {
          const docType = toDocTypeInt(row?.docType);
          const domain = toDocTypeInt(row?.domain);
          const typeLabel = kind === 'purchases'
            ? resolvePurchaseWorkflowTypeMeta(docType).label
            : (domain === 3 ? 'Ticket caisse' : (SAGE_SALES_DOC_TYPE_LABELS[docType] || `Type ${docType}`));
          return {
            piece: kind === 'purchases' ? normalizePurchasePieceDisplay(row?.piece, docType) : String(row?.piece || ''),
            docType,
            typeLabel,
            docDate: toIsoDateOnly(row?.docDate || null),
            docRef: row?.docRef || '',
            partyCode: row?.partyCode || '',
            partyName: row?.partyName || row?.partyCode || '',
            ref: row?.ref || '',
            designation: row?.designation || '',
            qty: toNum(row?.qty),
            unitPriceHt: toNum(row?.unitPriceHt),
            amountHt: toNum(row?.amountHt),
            amountTtc: toNum(row?.amountTtc),
            supplierRef: row?.supplierRef || '',
          };
        });
        const partiesMap = new Map();
        lines.forEach((line) => {
          const key = line.partyCode || line.partyName || '—';
          const cur = partiesMap.get(key) || {
            code: line.partyCode,
            name: line.partyName,
            docs: new Set(),
            qty: 0,
            amountHt: 0,
            lastDate: '',
            lastUnitPriceHt: 0,
            supplierRefs: new Set(),
          };
          cur.docs.add(line.piece);
          cur.qty += line.qty;
          cur.amountHt += line.amountHt;
          if (line.supplierRef) cur.supplierRefs.add(line.supplierRef);
          if (!cur.lastDate || line.docDate > cur.lastDate) {
            cur.lastDate = line.docDate;
            if (line.unitPriceHt) cur.lastUnitPriceHt = line.unitPriceHt;
          }
          partiesMap.set(key, cur);
        });
        const parties = [...partiesMap.values()]
          .map(p => ({ ...p, docs: p.docs.size, supplierRefs: [...p.supplierRefs] }))
          .sort((a, b) => b.amountHt - a.amountHt);
        return {
          kind,
          refs,
          months,
          truncated: lines.length >= limit,
          count: lines.length,
          docs: new Set(lines.map(l => l.piece)).size,
          lines,
          parties,
        };
      },
    });
    return res.json({ ok: true, source: 'sage', ...payload });
  } catch (error) {
    return res.status(500).json({ ok: false, source: 'sage', message: error.message });
  }
});

// Stock Sage d'un article (et de ses déclinaisons) ventilé par dépôt — modale "Stock Sage" de la fiche rapide.
app.get('/api/sage/product-stock-depots', async (req, res) => {
  try {
    const refs = [...new Set(String(req.query.refs || req.query.ref || '')
      .split(/[,;\s]+/)
      .map(r => r.trim().toUpperCase())
      .filter(Boolean))].slice(0, 60);
    if (!refs.length) return res.status(400).json({ ok: false, source: 'sage', message: 'Paramètre ref requis.' });
    const params = {};
    const placeholders = refs.map((ref, i) => { params[`r${i}`] = ref; return `@r${i}`; });
    const [rows, labels, articles] = await Promise.all([
      runQuery(`
        SELECT
          UPPER(LTRIM(RTRIM(CAST(AR_Ref AS NVARCHAR(64))))) AS ref,
          LTRIM(RTRIM(CAST(DE_No AS NVARCHAR(64)))) AS depot,
          TRY_CONVERT(float, AS_QteSto) AS qty,
          TRY_CONVERT(float, AS_QteRes) AS reserved,
          TRY_CONVERT(float, AS_QteCom) AS ordered
        FROM ${TABLE_STOCK}
        WHERE UPPER(LTRIM(RTRIM(CAST(AR_Ref AS NVARCHAR(64))))) IN (${placeholders.join(',')})
      `, params),
      loadSageDepotLabelMap().catch(() => new Map()),
      // Sans désignation, l'interface retombe sur la référence.
      runQuery(`
        SELECT
          UPPER(LTRIM(RTRIM(CAST(AR_Ref AS NVARCHAR(64))))) AS ref,
          LTRIM(RTRIM(CAST(AR_Design AS NVARCHAR(255)))) AS designation
        FROM ${TABLE_PRODUCTS}
        WHERE UPPER(LTRIM(RTRIM(CAST(AR_Ref AS NVARCHAR(64))))) IN (${placeholders.join(',')})
      `, params).catch(() => []),
    ]);
    const designations = new Map((articles || []).map(row => [row.ref, row.designation || '']));
    const num = (v) => { const n = Number(v || 0); return Number.isFinite(n) ? n : 0; };
    const byDepot = new Map();
    (rows || []).forEach((row) => {
      const code = normalizeSageDepotCode(row?.depot || '');
      const cur = byDepot.get(code) || { code, label: labels.get(code) || (code ? `Dépôt ${code}` : 'Sans dépôt'), qty: 0, reserved: 0, ordered: 0, refs: [] };
      const qty = num(row?.qty);
      cur.qty += qty; cur.reserved += num(row?.reserved); cur.ordered += num(row?.ordered);
      if (qty) cur.refs.push({ ref: row?.ref || '', designation: designations.get(row?.ref) || '', qty });
      byDepot.set(code, cur);
    });
    const depots = [...byDepot.values()]
      .filter(d => d.qty || d.reserved || d.ordered)
      .sort((a, b) => b.qty - a.qty || a.label.localeCompare(b.label, 'fr'));
    const total = depots.reduce((s, d) => s + d.qty, 0);
    return res.json({ ok: true, source: 'sage', refs, total, depots });
  } catch (error) {
    return res.status(500).json({ ok: false, source: 'sage', message: error.message });
  }
});

// Recherche globale (barre du haut) : clients et documents de vente / achat, lus sur HOUSE_REPORTING.
// Les articles et fournisseurs sont cherchés côté interface dans le catalogue déjà chargé.
const sageDocumentTypeLabel = (domain, docType) => {
  if (domain === 1) return resolvePurchaseWorkflowTypeMeta(docType).label;
  if (domain === 3) return 'Ticket caisse';
  return SAGE_SALES_DOC_TYPE_LABELS[docType] || `Type ${docType}`;
};
const sqlLikeEscape = (value) => String(value || '').replace(/[[%_]/g, (c) => `[${c}]`);
const numOrZero = (value) => {
  const n = Number(value || 0);
  return Number.isFinite(n) ? n : 0;
};
const mapSageDocumentHeader = (row) => {
  const domain = toDocTypeInt(row?.domain);
  const docType = toDocTypeInt(row?.docType);
  const piece = String(row?.piece || '').trim().toUpperCase();
  return {
    piece,
    pieceDisplay: domain === 1 ? normalizePurchasePieceDisplay(piece, docType) : piece,
    domain,
    docType,
    typeLabel: sageDocumentTypeLabel(domain, docType),
    kind: domain === 1 ? 'purchase' : 'sale',
    docDate: toIsoDateOnly(row?.docDate || null),
    docRef: String(row?.docRef || '').trim(),
    partyCode: String(row?.partyCode || '').trim().toUpperCase(),
    partyName: String(row?.partyName || '').trim() || String(row?.partyCode || '').trim(),
    totalHt: numOrZero(row?.totalHt),
    totalTtc: numOrZero(row?.totalTtc),
  };
};

app.get('/api/sage/global-search', async (req, res) => {
  try {
    const q = String(req.query.q || '').trim().slice(0, 60);
    if (q.length < 2) return res.json({ ok: true, source: 'sage', clients: [], documents: [] });
    const qUpper = q.toUpperCase();
    // BC d'achat : selon l'ancienneté, Sage les stocke "FIBC…" ou "BC…" (l'app affiche toujours "FIBC…").
    const pieceQ = /^FIBC/.test(qUpper) ? qUpper.slice(2) : (/^BC/.test(qUpper) ? `FI${qUpper}` : qUpper);
    const payload = await cachedFetch({
      key: makeCacheKey('sage/global-search', qUpper),
      ttlMs: CACHE_TTL_SHORT_MS,
      skipCache: req.query.nocache === '1',
      fetcher: async () => {
        const params = {
          exact: qUpper,
          prefix: `${sqlLikeEscape(qUpper)}%`,
          like: `%${sqlLikeEscape(q)}%`,
          pieceExact: pieceQ,
          piecePrefix: `${sqlLikeEscape(pieceQ)}%`,
        };
        const clientRows = await runReportingQuery(`
          SELECT TOP (6)
            UPPER(LTRIM(RTRIM(CAST(CT_Num AS NVARCHAR(64))))) AS code,
            NULLIF(LTRIM(RTRIM(CAST(CT_Intitule AS NVARCHAR(255)))), '') AS name,
            NULLIF(LTRIM(RTRIM(CAST(CT_Ville AS NVARCHAR(128)))), '') AS city,
            TRY_CONVERT(int, CT_Sommeil) AS dormant
          FROM ${TABLE_SUPPLIERS}
          WHERE CT_Type = 0
            AND (CT_Num LIKE @prefix OR CT_Intitule LIKE @like OR CT_Telephone LIKE @like)
          ORDER BY CASE WHEN CT_Num = @exact THEN 0 WHEN CT_Intitule LIKE @prefix THEN 1 ELSE 2 END, CT_Intitule
        `, params);
        // Documents : à partir de 3 caractères (n° de pièce ou référence du document).
        const docRows = q.length < 3 ? [] : await runReportingQuery(`
          SELECT TOP (8)
            TRY_CONVERT(int, h.DO_Domaine) AS domain,
            TRY_CONVERT(int, h.DO_Type) AS docType,
            UPPER(LTRIM(RTRIM(CAST(h.DO_Piece AS NVARCHAR(64))))) AS piece,
            TRY_CONVERT(datetime, h.DO_Date) AS docDate,
            NULLIF(LTRIM(RTRIM(CAST(h.DO_Ref AS NVARCHAR(255)))), '') AS docRef,
            UPPER(LTRIM(RTRIM(CAST(h.DO_Tiers AS NVARCHAR(64))))) AS partyCode,
            NULLIF(LTRIM(RTRIM(CAST(ct.CT_Intitule AS NVARCHAR(255)))), '') AS partyName,
            TRY_CONVERT(float, h.DO_TotalHT) AS totalHt,
            TRY_CONVERT(float, h.DO_TotalTTC) AS totalTtc
          FROM ${TABLE_DOC_HEADERS} h
          LEFT JOIN ${TABLE_SUPPLIERS} ct ON ct.CT_Num = h.DO_Tiers
          WHERE h.DO_Domaine IN (0, 1, 3)
            AND (h.DO_Piece LIKE @prefix OR h.DO_Piece LIKE @piecePrefix OR h.DO_Ref LIKE @like)
          ORDER BY CASE WHEN h.DO_Piece IN (@exact, @pieceExact) THEN 0 ELSE 1 END, h.DO_Date DESC
        `, params);
        // Ticket passé en facture (type 6 -> 7, même n° de pièce) : le reporting garde l'ancien en-tête
        // jusqu'à la réconciliation de nuit. On ne garde que le type le plus avancé par pièce.
        const docsByPiece = new Map();
        (docRows || []).map(mapSageDocumentHeader).forEach((doc) => {
          const key = `${doc.domain}|${doc.piece}`;
          const prev = docsByPiece.get(key);
          if (!prev || numOrZero(doc.docType) > numOrZero(prev.docType)) docsByPiece.set(key, doc);
        });
        return {
          clients: (clientRows || []).map((r) => ({
            code: r?.code || '',
            name: r?.name || r?.code || '',
            city: r?.city || '',
            dormant: toDocTypeInt(r?.dormant) === 1,
          })),
          documents: [...docsByPiece.values()],
        };
      },
    });
    return res.json({ ok: true, source: 'sage', ...payload });
  } catch (error) {
    return res.status(500).json({ ok: false, source: 'sage', message: error.message });
  }
});

// Libellés de gamme (AG_No -> EG_Enumere, ex. 110 -> "BLANC"). F_ARTGAMME n'est pas synchronisée dans
// HOUSE_REPORTING : lecture ponctuelle sur la base Sage (comme /api/sage/article-colors), mise en cache.
// En cas d'échec, le document s'affiche sans gamme plutôt que de tomber en erreur.
const sageGammeLabelCache = new Map();
async function resolveSageGammeLabels(gammeNos = []) {
  const wanted = [...new Set(gammeNos.map((n) => Math.trunc(numOrZero(n))).filter((n) => n > 0))];
  const missing = wanted.filter((n) => !sageGammeLabelCache.has(n));
  if (missing.length) {
    try {
      const rows = await runQuery(`
        SELECT TRY_CONVERT(int, AG_No) AS no, LTRIM(RTRIM(CAST(EG_Enumere AS NVARCHAR(255)))) AS label
        FROM ${quoteSqlIdent(TABLE_ARTGAMME)}
        WHERE AG_No IN (${missing.join(',')})
      `);
      (rows || []).forEach((r) => sageGammeLabelCache.set(Math.trunc(numOrZero(r?.no)), String(r?.label || '').trim()));
    } catch (error) {
      console.warn('[sage/document] gammes indisponibles :', error.message);
    }
  }
  return new Map(wanted.map((n) => [n, sageGammeLabelCache.get(n) || '']));
}

// Détail d'un document Sage (en-tête + lignes) pour la vue "document" ouverte depuis la recherche.
app.get('/api/sage/document', async (req, res) => {
  try {
    const piece = String(req.query.piece || '').trim().toUpperCase();
    const domain = toDocTypeInt(req.query.domain);
    const docType = toDocTypeInt(req.query.type);
    if (!piece || domain === null || docType === null) {
      return res.status(400).json({ ok: false, source: 'sage', message: 'Paramètres piece, domain et type requis.' });
    }
    const params = { piece, domain, docType };
    const [headerRows, lineRows] = await Promise.all([
      runReportingQuery(`
        SELECT TOP (1)
          TRY_CONVERT(int, h.DO_Domaine) AS domain,
          TRY_CONVERT(int, h.DO_Type) AS docType,
          UPPER(LTRIM(RTRIM(CAST(h.DO_Piece AS NVARCHAR(64))))) AS piece,
          TRY_CONVERT(datetime, h.DO_Date) AS docDate,
          NULLIF(LTRIM(RTRIM(CAST(h.DO_Ref AS NVARCHAR(255)))), '') AS docRef,
          UPPER(LTRIM(RTRIM(CAST(h.DO_Tiers AS NVARCHAR(64))))) AS partyCode,
          NULLIF(LTRIM(RTRIM(CAST(ct.CT_Intitule AS NVARCHAR(255)))), '') AS partyName,
          TRY_CONVERT(float, h.DO_TotalHT) AS totalHt,
          TRY_CONVERT(float, h.DO_TotalTTC) AS totalTtc,
          TRY_CONVERT(float, h.DO_NetAPayer) AS netToPay
        FROM ${TABLE_DOC_HEADERS} h
        LEFT JOIN ${TABLE_SUPPLIERS} ct ON ct.CT_Num = h.DO_Tiers
        WHERE h.DO_Piece = @piece AND h.DO_Domaine = @domain AND h.DO_Type = @docType
      `, params),
      runReportingQuery(`
        SELECT TOP (500)
          UPPER(LTRIM(RTRIM(CAST(l.AR_Ref AS NVARCHAR(64))))) AS ref,
          NULLIF(LTRIM(RTRIM(CAST(l.DL_Design AS NVARCHAR(255)))), '') AS designation,
          NULLIF(LTRIM(RTRIM(CAST(l.AF_RefFourniss AS NVARCHAR(64)))), '') AS supplierRef,
          TRY_CONVERT(float, l.DL_Qte) AS qty,
          TRY_CONVERT(float, l.DL_PrixUnitaire) AS unitPriceHt,
          TRY_CONVERT(float, l.DL_MontantHT) AS amountHt,
          TRY_CONVERT(float, l.DL_MontantTTC) AS amountTtc,
          TRY_CONVERT(datetime, l.DO_Date) AS docDate,
          UPPER(LTRIM(RTRIM(CAST(l.CT_Num AS NVARCHAR(64))))) AS partyCode,
          TRY_CONVERT(int, l.AG_No1) AS gamme1,
          TRY_CONVERT(int, l.AG_No2) AS gamme2,
          TRY_CONVERT(float, l.DL_Remise01REM_Valeur) AS discountValue,
          TRY_CONVERT(int, l.DL_Remise01REM_Type) AS discountType
        FROM ${TABLE_SALES_LINES} l
        WHERE l.DO_Piece = @piece AND l.DO_Domaine = @domain AND l.DO_Type = @docType
        ORDER BY l.DL_No
      `, params),
    ]);
    const gammeLabels = await resolveSageGammeLabels(
      (lineRows || []).flatMap((r) => [r?.gamme1, r?.gamme2]),
    );
    const lines = (lineRows || []).map((r) => {
      const discountValue = numOrZero(r?.discountValue);
      const discountType = toDocTypeInt(r?.discountType);
      return {
        ref: r?.ref || '',
        designation: r?.designation || '',
        supplierRef: r?.supplierRef || '',
        gamme: [r?.gamme1, r?.gamme2].map((no) => gammeLabels.get(numOrZero(no)) || '').filter(Boolean).join(' / '),
        // Sage : type 0 = montant, 1 = pourcentage, 2 = unité.
        discount: discountValue ? (discountType === 1 ? `${discountValue}%` : discountType === 2 ? `${discountValue} u.` : `${Math.round(discountValue)}`) : '',
        qty: numOrZero(r?.qty),
        unitPriceHt: numOrZero(r?.unitPriceHt),
        amountHt: numOrZero(r?.amountHt),
        amountTtc: numOrZero(r?.amountTtc),
      };
    });
    let header = headerRows?.[0] ? mapSageDocumentHeader(headerRows[0]) : null;
    // Tickets de caisse décentralisés : pas toujours d'en-tête synchronisé, on le reconstitue depuis les lignes.
    if (!header && lineRows?.length) {
      header = mapSageDocumentHeader({
        domain, docType, piece,
        docDate: lineRows[0]?.docDate,
        partyCode: lineRows[0]?.partyCode,
        totalHt: lines.reduce((s, l) => s + l.amountHt, 0),
        totalTtc: lines.reduce((s, l) => s + l.amountTtc, 0),
      });
    }
    if (!header) return res.status(404).json({ ok: false, source: 'sage', message: 'Document introuvable.' });
    if (headerRows?.[0]) header.netToPay = numOrZero(headerRows[0]?.netToPay);
    return res.json({ ok: true, source: 'sage', document: header, lines });
  } catch (error) {
    return res.status(500).json({ ok: false, source: 'sage', message: error.message });
  }
});

// Fiche client : coordonnées, CA 12 mois et derniers documents de vente.
app.get('/api/sage/client', async (req, res) => {
  try {
    const code = String(req.query.code || '').trim().toUpperCase();
    if (!code) return res.status(400).json({ ok: false, source: 'sage', message: 'Paramètre code requis.' });
    const payload = await cachedFetch({
      key: makeCacheKey('sage/client', code),
      ttlMs: CACHE_TTL_SHORT_MS,
      skipCache: req.query.nocache === '1',
      fetcher: async () => {
        const fromDateObj = new Date();
        fromDateObj.setMonth(fromDateObj.getMonth() - 12);
        const params = { code, fromDate: toIsoDateOnly(fromDateObj) };
        const [infoRows, kpiRows, docRows] = await Promise.all([
          runReportingQuery(`
            SELECT TOP (1)
              UPPER(LTRIM(RTRIM(CAST(CT_Num AS NVARCHAR(64))))) AS code,
              NULLIF(LTRIM(RTRIM(CAST(CT_Intitule AS NVARCHAR(255)))), '') AS name,
              NULLIF(LTRIM(RTRIM(CAST(CT_Adresse AS NVARCHAR(255)))), '') AS address,
              NULLIF(LTRIM(RTRIM(CAST(CT_Complement AS NVARCHAR(255)))), '') AS address2,
              NULLIF(LTRIM(RTRIM(CAST(CT_CodePostal AS NVARCHAR(32)))), '') AS zip,
              NULLIF(LTRIM(RTRIM(CAST(CT_Ville AS NVARCHAR(128)))), '') AS city,
              NULLIF(LTRIM(RTRIM(CAST(CT_Telephone AS NVARCHAR(64)))), '') AS phone,
              NULLIF(LTRIM(RTRIM(CAST(CT_EMail AS NVARCHAR(128)))), '') AS email,
              TRY_CONVERT(int, CT_Sommeil) AS dormant
            FROM ${TABLE_SUPPLIERS}
            WHERE CT_Num = @code AND CT_Type = 0
          `, params),
          // Une seule table interrogée : le filtre ventes (colonnes non préfixées) s'applique tel quel.
          runReportingQuery(`
            SELECT
              SUM(CASE WHEN DO_Date >= TRY_CONVERT(date, @fromDate, 23) THEN TRY_CONVERT(float, DL_MontantHT) ELSE 0 END) AS amountHt12m,
              COUNT(DISTINCT CASE WHEN DO_Date >= TRY_CONVERT(date, @fromDate, 23) THEN DO_Piece END) AS docs12m,
              SUM(TRY_CONVERT(float, DL_MontantHT)) AS amountHtAll,
              COUNT(DISTINCT DO_Piece) AS docsAll,
              MIN(DO_Date) AS firstDate,
              MAX(DO_Date) AS lastDate
            FROM ${TABLE_SALES_LINES}
            WHERE CT_Num = @code AND ${SAGE_SALES_TODAY_BASE_FILTER}
          `, params),
          runReportingQuery(`
            SELECT TOP (40)
              TRY_CONVERT(int, h.DO_Domaine) AS domain,
              TRY_CONVERT(int, h.DO_Type) AS docType,
              UPPER(LTRIM(RTRIM(CAST(h.DO_Piece AS NVARCHAR(64))))) AS piece,
              TRY_CONVERT(datetime, h.DO_Date) AS docDate,
              NULLIF(LTRIM(RTRIM(CAST(h.DO_Ref AS NVARCHAR(255)))), '') AS docRef,
              UPPER(LTRIM(RTRIM(CAST(h.DO_Tiers AS NVARCHAR(64))))) AS partyCode,
              TRY_CONVERT(float, h.DO_TotalHT) AS totalHt,
              TRY_CONVERT(float, h.DO_TotalTTC) AS totalTtc
            FROM ${TABLE_DOC_HEADERS} h
            WHERE h.DO_Tiers = @code AND h.DO_Domaine IN (0, 3)
            ORDER BY h.DO_Date DESC, h.DO_Piece DESC
          `, params),
        ]);
        const info = infoRows?.[0];
        if (!info) return null;
        const k = kpiRows?.[0] || {};
        return {
          client: {
            code: info.code,
            name: info.name || info.code,
            address: info.address || '',
            address2: info.address2 || '',
            zip: info.zip || '',
            city: info.city || '',
            phone: info.phone || '',
            email: info.email || '',
            dormant: toDocTypeInt(info.dormant) === 1,
          },
          kpi: {
            amountHt12m: numOrZero(k.amountHt12m),
            docs12m: numOrZero(k.docs12m),
            amountHtAll: numOrZero(k.amountHtAll),
            docsAll: numOrZero(k.docsAll),
            firstDate: toIsoDateOnly(k.firstDate || null),
            lastDate: toIsoDateOnly(k.lastDate || null),
          },
          documents: [...(docRows || []).reduce((map, r) => {
            // Même dédoublonnage que la recherche (ticket 6 -> facture 7 sur le même n° de pièce).
            const doc = { ...mapSageDocumentHeader(r), partyName: info.name || info.code };
            const key = `${doc.domain}|${doc.piece}`;
            if (!map.has(key) || numOrZero(doc.docType) > numOrZero(map.get(key).docType)) map.set(key, doc);
            return map;
          }, new Map()).values()],
        };
      },
    });
    if (!payload) return res.status(404).json({ ok: false, source: 'sage', message: 'Client introuvable.' });
    return res.json({ ok: true, source: 'sage', ...payload });
  } catch (error) {
    return res.status(500).json({ ok: false, source: 'sage', message: error.message });
  }
});

app.get('/api/prestashop/health', async (_req, res) => {
  try {
    const data = await psGet('');
    const resources = toArray(data?.prestashop?.api?.children?.api || data?.api || []);
    res.json({ ok: true, baseUrl: PS_BASE_URL, resources: resources.length || null });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

app.get('/api/prestashop/url-by-reference', async (req, res) => {
  try {
    const ref = normalizeLabelRef(req.query.ref || req.query.reference || '');
    if (!ref) {
      return res.status(400).json({ ok: false, source: 'prestashop', message: 'Paramètre ref requis.' });
    }
    const cacheKey = makeCacheKey('ps/url-by-reference', ref);
    const payload = await cachedFetch({
      key: cacheKey,
      ttlMs: CACHE_TTL_MS,
      skipCache: req.query.nocache === '1',
      fetcher: async () => {
        const match = await resolvePrestaUrlByReference(ref);
        if (!match?.url) return null;
        return match;
      },
    });
    if (!payload?.url) {
      return res.status(404).json({ ok: false, source: 'prestashop', message: `Aucune URL PrestaShop trouvée pour ${ref}.` });
    }
    return res.json({
      ok: true,
      ref,
      url: payload.url,
      friendlyUrl: String(payload.friendlyUrl || ''),
      canonicalUrl: String(payload.canonicalUrl || ''),
      matchType: payload.matchType || '',
      productId: Number(payload.productId || 0),
      combinationId: Number(payload.combinationId || 0),
      categoryId: Number(payload.categoryId || 0),
      categorySlug: String(payload.categorySlug || ''),
      slug: String(payload.slug || ''),
    });
  } catch (error) {
    return res.status(500).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

app.get('/api/prestashop/products', async (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit || 300), 20000);
    const batchSize = Math.min(Number(req.query.batch || 1000), 1000);
    const lite = req.query.lite === '1';
    const shopId = PS_SHOP_ID ? String(PS_SHOP_ID).trim() : '';
    const skipCache = req.query.nocache === '1';
    const cacheKey = makeCacheKey('ps/products', req.originalUrl, `shop=${shopId || '-'}`);
    const offlineKey = `presta/products?limit=${limit}&batch=${batchSize}&lite=${lite ? 1 : 0}&shop=${shopId || '-'}`;
    const result = await fetchWithOffline({
      runtimeCacheKey: cacheKey,
      offlineKey,
      ttlMs: CACHE_TTL_MS,
      skipCache,
      fetcher: async () => {
        const list = [];
        let offset = 0;
        while (list.length < limit) {
          const take = Math.min(batchSize, limit - list.length);
          const query = {
            output_format: 'JSON',
            display: lite
              ? '[id,id_category_default,id_tax_rules_group,id_default_combination,id_supplier,id_default_image,reference,price,weight,width,depth,height,date_add,active,online_only,visibility,name,link_rewrite]'
              : 'full',
            limit: `${offset},${take}`,
            sort: '[id_DESC]',
          };
          if (shopId) query.id_shop = shopId;
          const data = await psGet('products', query);
          const rows = toArray(data?.prestashop?.products?.product || data?.products || []);
          if (!rows.length) break;
          list.push(...(lite ? rows.map(toLiteProduct) : rows));
          if (rows.length < take) break;
          offset += take;
        }
        return list;
      },
    });
    const products = result.value || [];
    res.json({ ok: true, count: products.length, rows: products });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

// Endpoint léger dédié: description_short/description ne sont pas inclus dans le
// fetch "lite" principal (payload trop lourd pour un usage général), donc les
// fonctionnalités qui ont besoin de savoir si une fiche a une description
// (ex: détection "sans description") doivent passer par cette route séparée.
app.get('/api/prestashop/products-descriptions', async (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit || 300), 20000);
    const batchSize = Math.min(Number(req.query.batch || 1000), 1000);
    const shopId = PS_SHOP_ID ? String(PS_SHOP_ID).trim() : '';
    const skipCache = req.query.nocache === '1';
    const cacheKey = makeCacheKey('ps/products-descriptions', req.originalUrl, `shop=${shopId || '-'}`);
    const offlineKey = `presta/products-descriptions?limit=${limit}&batch=${batchSize}&shop=${shopId || '-'}`;
    const result = await fetchWithOffline({
      runtimeCacheKey: cacheKey,
      offlineKey,
      ttlMs: CACHE_TTL_MS,
      skipCache,
      fetcher: async () => {
        const stripHtmlLocal = (s) => String(s || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
        // Anciennes fiches auto-creees avec un texte de substitution ("Fiche issue de Sage...")
        // au lieu d'une vraie description -- a traiter comme une absence de description.
        const isPlaceholderDescription = (s) => /^fiche issue de sage/i.test(String(s || '').trim());
        const mapRow = (p) => {
          const shortText = stripHtmlLocal(readLocalizedValue(p?.description_short));
          const longText = stripHtmlLocal(readLocalizedValue(p?.description));
          return {
            id: Number(p?.id || 0) || 0,
            hasShort: !!shortText && !isPlaceholderDescription(shortText),
            hasLong: !!longText && !isPlaceholderDescription(longText),
          };
        };
        const fetchBatch = async (off, take) => {
          const query = {
            output_format: 'JSON',
            display: '[id,description_short,description]',
            limit: `${off},${take}`,
            sort: '[id_DESC]',
          };
          if (shopId) query.id_shop = shopId;
          const data = await psGet('products', query);
          return toArray(data?.prestashop?.products?.product || data?.products || []);
        };
        const list = [];
        let offset = 0;
        let reachedEnd = false;
        const concurrency = 4;
        // Batches indépendants par plage d'offset: on en lance plusieurs en parallèle
        // par vague plutôt qu'un par un, ce qui réduit fortement le temps total.
        while (!reachedEnd && list.length < limit) {
          const waveOffsets = [];
          for (let i = 0; i < concurrency && (offset + i * batchSize) < limit; i++) {
            waveOffsets.push(offset + i * batchSize);
          }
          if (!waveOffsets.length) break;
          const waveResults = await Promise.all(waveOffsets.map(async (off) => {
            const take = Math.min(batchSize, limit - off);
            const rows = await fetchBatch(off, take);
            return { take, rows };
          }));
          for (const { take, rows } of waveResults) {
            if (!rows.length) { reachedEnd = true; continue; }
            list.push(...rows.map(mapRow));
            if (rows.length < take) reachedEnd = true;
          }
          offset += waveOffsets.length * batchSize;
        }
        return list;
      },
    });
    const rows = result.value || [];
    res.json({ ok: true, count: rows.length, rows });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

app.post('/api/prestashop/products-by-ids', async (req, res) => {
  try {
    const shopId = PS_SHOP_ID ? String(PS_SHOP_ID).trim() : '';
    const idsRaw = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const ids = [...new Set(idsRaw.map(v => Number(v)).filter(v => Number.isFinite(v) && v > 0))].slice(0, 2000);
    if (!ids.length) return res.json({ ok: true, count: 0, rows: [] });

    const rows = [];
    for (const id of ids) {
      try {
        const query = {
          output_format: 'JSON',
          display: 'full',
          'filter[id]': `[${id}]`,
          limit: '0,1',
        };
        if (shopId) query.id_shop = shopId;
        const data = await psGet('products', query);
        const arr = toArray(data?.prestashop?.products?.product || data?.products || []);
        if (arr[0]) rows.push(arr[0]);
      } catch {
        // skip invalid/inaccessible product ids
      }
    }

    res.json({ ok: true, count: rows.length, rows });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

app.get('/api/prestashop/combinations', async (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit || 1000), 50000);
    const batchSize = Math.min(Number(req.query.batch || 1000), 1000);
    const lite = req.query.lite === '1';
    const skipCache = req.query.nocache === '1';
    const cacheKey = makeCacheKey('ps/combinations', req.originalUrl);
    const offlineKey = `presta/combinations?limit=${limit}&batch=${batchSize}&lite=${lite ? 1 : 0}`;
    const result = await fetchWithOffline({
      runtimeCacheKey: cacheKey,
      offlineKey,
      ttlMs: CACHE_TTL_MS,
      skipCache,
      fetcher: async () => {
        const list = [];
        let offset = 0;
        while (list.length < limit) {
          const take = Math.min(batchSize, limit - list.length);
          const data = await psGet('combinations', {
            output_format: 'JSON',
            display: lite ? '[id,id_product,reference,price]' : 'full',
            limit: `${offset},${take}`,
            sort: '[id_DESC]',
          });
          const rows = toArray(data?.prestashop?.combinations?.combination || data?.combinations || []);
          if (!rows.length) break;
          list.push(...(lite ? rows.map(toLiteCombination) : rows));
          if (rows.length < take) break;
          offset += take;
        }
        return list;
      },
    });
    const combinations = result.value || [];
    res.json({ ok: true, count: combinations.length, rows: combinations });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

async function setPrestaCombinationStock(comboId, idProduct, qty, shopId) {
  const cid = Number(comboId || 0);
  const pid = Number(idProduct || 0);
  if (!cid || !pid || !Number.isFinite(qty)) return;
  const stockRes = await psGet('stock_availables', {
    output_format: 'JSON',
    display: 'full',
    'filter[id_product]': `[${pid}]`,
    'filter[id_product_attribute]': `[${cid}]`,
    limit: '0,1',
  });
  const stockRow = toArray(stockRes?.prestashop?.stock_availables?.stock_available || stockRes?.stock_availables || [])[0];
  const stockId = Number(stockRow?.id || 0);
  if (!stockId) return;
  const stockXmlRaw = await psRequest(`stock_availables/${stockId}`, { method: 'GET' });
  const stockXmlObj = parser.parse(stockXmlRaw);
  if (stockXmlObj?.prestashop?.stock_available) {
    stockXmlObj.prestashop.stock_available.quantity = xmlText(String(Math.max(0, qty)));
    stockXmlObj.prestashop.stock_available.out_of_stock = xmlText('0');
    if (shopId) stockXmlObj.prestashop.stock_available.id_shop = xmlText(shopId);
    const stockXmlBody = buildPrestaXml(stockXmlObj);
    await psRequest(`stock_availables/${stockId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/xml' },
      body: stockXmlBody,
    });
  }
}

app.put('/api/prestashop/combinations/:id', async (req, res) => {
  try {
    const comboId = Math.max(0, Number(req.params.id || 0));
    if (!comboId) return res.status(400).json({ ok: false, message: 'Invalid combination id' });
    const priceImpactHt = req.body?.priceImpactHt !== undefined ? parseNumber(req.body.priceImpactHt) : null;
    const quantity = req.body?.quantity !== undefined ? parseNumber(req.body.quantity) : null;
    const shopId = PS_SHOP_ID ? String(PS_SHOP_ID).trim() : '';

    const xmlRaw = await psRequest(`combinations/${comboId}`, { method: 'GET' });
    const xmlObj = parser.parse(xmlRaw);
    const combo = xmlObj?.prestashop?.combination;
    if (!combo) return res.status(404).json({ ok: false, message: 'Combinaison introuvable.' });
    const idProduct = Number(readXmlText(combo.id_product) || 0);

    if (priceImpactHt !== null && Number.isFinite(priceImpactHt)) {
      combo.price = xmlText(formatPrestaPrice(priceImpactHt));
      await psRequest(`combinations/${comboId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/xml' },
        body: buildPrestaXml(xmlObj),
      });
    }

    if (quantity !== null && Number.isFinite(quantity)) {
      await setPrestaCombinationStock(comboId, idProduct, quantity, shopId);
    }

    res.json({ ok: true, id: comboId, idProduct });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

// Photos attribuées à chaque déclinaison d'un produit (lecture directe : la liste "lite" ne les porte pas).
app.get('/api/prestashop/combination-images/:productId', async (req, res) => {
  try {
    const productId = Math.max(0, Number(req.params.productId || 0));
    if (!productId) return res.status(400).json({ ok: false, message: 'Invalid productId' });
    const data = await psGet('combinations', {
      output_format: 'JSON',
      display: 'full',
      'filter[id_product]': `[${productId}]`,
      limit: '0,500',
    });
    const rows = toArray(data?.prestashop?.combinations?.combination || data?.combinations || []).map(c => ({
      id: Number(c?.id || 0),
      imageIds: toArray(c?.associations?.images?.image || c?.associations?.images || [])
        .map(x => Number(x?.id || 0))
        .filter(Boolean),
    }));
    res.json({ ok: true, productId, rows });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

app.put('/api/prestashop/combinations/:id/images', async (req, res) => {
  try {
    const comboId = Math.max(0, Number(req.params.id || 0));
    if (!comboId) return res.status(400).json({ ok: false, message: 'Invalid combination id' });
    if (!Array.isArray(req.body?.imageIds)) return res.status(400).json({ ok: false, message: 'Liste de photos manquante.' });
    const imageIds = [...new Set(req.body.imageIds.map(Number).filter(n => Number.isInteger(n) && n > 0))];

    const xmlRaw = await psRequest(`combinations/${comboId}`, { method: 'GET' });
    const xmlObj = parser.parse(xmlRaw);
    const combo = xmlObj?.prestashop?.combination;
    if (!combo) return res.status(404).json({ ok: false, message: 'Combinaison introuvable.' });

    // Un bloc <images/> vide retire toutes les photos de la déclinaison.
    const associations = combo.associations && typeof combo.associations === 'object' ? combo.associations : {};
    associations.images = imageIds.length ? { image: imageIds.map(id => ({ id: xmlText(id) })) } : xmlText('');
    combo.associations = associations;

    await psRequest(`combinations/${comboId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/xml' },
      body: buildPrestaXml(xmlObj),
    });
    const productId = Number(readXmlText(combo.id_product) || 0);

    res.json({ ok: true, id: comboId, idProduct: productId, imageIds });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

app.post('/api/prestashop/combinations/:id/set-default', async (req, res) => {
  try {
    const comboId = Math.max(0, Number(req.params.id || 0));
    if (!comboId) return res.status(400).json({ ok: false, message: 'Invalid combination id' });

    const xmlRaw = await psRequest(`combinations/${comboId}`, { method: 'GET' });
    const xmlObj = parser.parse(xmlRaw);
    const combo = xmlObj?.prestashop?.combination;
    if (!combo) return res.status(404).json({ ok: false, message: 'Combinaison introuvable.' });
    const idProduct = Number(readXmlText(combo.id_product) || 0);
    if (!idProduct) return res.status(400).json({ ok: false, message: 'Combinaison sans produit associé.' });

    const siblingsRes = await psGet('combinations', {
      output_format: 'JSON',
      display: '[id,default_on]',
      'filter[id_product]': `[${idProduct}]`,
      limit: '0,1000',
    });
    const siblings = toArray(siblingsRes?.prestashop?.combinations?.combination || siblingsRes?.combinations || []);
    const currentDefault = siblings.find(s => String(s?.default_on || '0') === '1' && Number(s?.id) !== comboId);
    if (currentDefault?.id) {
      const oldXmlRaw = await psRequest(`combinations/${Number(currentDefault.id)}`, { method: 'GET' });
      const oldXmlObj = parser.parse(oldXmlRaw);
      if (oldXmlObj?.prestashop?.combination) {
        oldXmlObj.prestashop.combination.default_on = xmlText('0');
        await psRequest(`combinations/${Number(currentDefault.id)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/xml' },
          body: buildPrestaXml(oldXmlObj),
        });
      }
    }

    combo.default_on = xmlText('1');
    await psRequest(`combinations/${comboId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/xml' },
      body: buildPrestaXml(xmlObj),
    });

    res.json({ ok: true, id: comboId, idProduct });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

app.delete('/api/prestashop/combinations/:id', async (req, res) => {
  try {
    const comboId = Math.max(0, Number(req.params.id || 0));
    if (!comboId) return res.status(400).json({ ok: false, message: 'Invalid combination id' });
    await psRequest(`combinations/${comboId}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/xml' },
      body: '<?xml version="1.0" encoding="UTF-8"?><prestashop/>',
    });
    res.json({ ok: true, id: comboId });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

app.post('/api/prestashop/combinations', async (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const productId = Math.max(0, Number(body.productId || 0));
    const explicitGroupId = Math.max(0, Number(body.groupId || 0));
    const explicitValueId = Math.max(0, Number(body.valueId || 0));
    const attributeGroupName = String(body.attributeGroupName || 'Declinaison').trim();
    const attributeValue = String(body.attributeValue || '').trim();
    const priceImpactHt = parseNumber(body.priceImpactHt || 0);
    const quantity = parseNumber(body.quantity || 0);
    const reference = String(body.reference || '').trim();
    if (!productId) return res.status(400).json({ ok: false, message: 'productId manquant.' });
    if (!explicitValueId && !attributeValue) return res.status(400).json({ ok: false, message: 'Valeur de déclinaison manquante.' });

    const shopId = PS_SHOP_ID ? String(PS_SHOP_ID).trim() : '';

    let groupId = explicitGroupId;
    let valueId = explicitValueId;
    if (!groupId || !valueId) {
      const langIds = await resolvePrestaLanguageIds();
      groupId = await resolvePrestaAttributeGroupId(attributeGroupName, langIds, { createIfMissing: true });
      if (!groupId) return res.status(400).json({ ok: false, message: `Attribut Presta introuvable/impossible à créer: ${attributeGroupName}` });
      valueId = await resolvePrestaAttributeValueId(groupId, attributeValue, langIds, { createIfMissing: true });
      if (!valueId) return res.status(400).json({ ok: false, message: `Valeur d'attribut introuvable/impossible à créer: ${attributeValue}` });
    }

    const existingCombosRes = await psGet('combinations', {
      output_format: 'JSON',
      display: 'full',
      'filter[id_product]': `[${productId}]`,
      limit: '0,1000',
    });
    const existingCombos = toArray(existingCombosRes?.prestashop?.combinations?.combination || existingCombosRes?.combinations || []);
    const alreadyExists = existingCombos.some((combo) => {
      const optionValues = toArray(combo?.associations?.product_option_values?.product_option_value || []);
      const ids = optionValues.map(v => Number(v?.id || v)).filter(Boolean);
      return ids.includes(valueId);
    });
    if (alreadyExists) {
      return res.status(400).json({ ok: false, message: 'Une déclinaison avec cette valeur existe déjà pour ce produit.' });
    }
    const isFirstCombo = existingCombos.length === 0;

    const comboPayload = {
      id_product: xmlText(String(productId)),
      reference: xmlText(reference || `${productId}-${valueId}`),
      price: xmlText(formatPrestaPrice(priceImpactHt)),
      minimal_quantity: xmlText('1'),
      default_on: xmlText(isFirstCombo ? '1' : '0'),
      associations: {
        product_option_values: {
          product_option_value: [{ id: xmlText(String(valueId)) }],
        },
      },
    };
    const comboXml = buildPrestaXml({ prestashop: { combination: comboPayload } });
    const comboRaw = await psRequest('combinations', {
      method: 'POST',
      query: shopId ? { id_shop: shopId } : {},
      body: comboXml,
      headers: { 'Content-Type': 'application/xml', Accept: 'application/xml' },
    });
    const parsed = parser.parse(comboRaw || '');
    const comboId = Number(parsed?.prestashop?.combination?.id || parsed?.combination?.id || 0);
    if (!comboId) return res.status(500).json({ ok: false, message: 'Création de la combinaison échouée.' });

    try {
      await setPrestaCombinationStock(comboId, productId, quantity, shopId);
    } catch {}

    try {
      const prodXmlRaw = await psRequest(`products/${productId}`, { method: 'GET' });
      const prodXmlObj = parser.parse(prodXmlRaw);
      const prod = prodXmlObj?.prestashop?.product;
      if (prod && prod.product_type !== undefined && readXmlText(prod.product_type) !== 'combinations') {
        prod.product_type = xmlText('combinations');
        if (prod.type !== undefined) prod.type = xmlText('1');
        if (shopId) prod.id_shop_default = xmlText(shopId);
        await psRequest(`products/${productId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/xml' },
          body: buildPrestaXml(prodXmlObj),
        });
      }
    } catch {}

    res.json({ ok: true, id: comboId, productId, groupId, valueId });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

app.get('/api/prestashop/currencies', async (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit || 20), 200);
    const data = await psGet('currencies', {
      output_format: 'JSON',
      display: 'full',
      limit: `0,${limit}`,
      sort: '[id_DESC]',
    });

    const currencies = toArray(data?.prestashop?.currencies?.currency || data?.currencies || []);
    res.json({ ok: true, count: currencies.length, rows: currencies });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

app.get('/api/prestashop/categories', async (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit || 2000), 10000);
    const lite = req.query.lite === '1';
    const skipCache = req.query.nocache === '1';
    const cacheKey = makeCacheKey('ps/categories', req.originalUrl);
    const offlineKey = `presta/categories?limit=${limit}&lite=${lite ? 1 : 0}`;
    const result = await fetchWithOffline({
      runtimeCacheKey: cacheKey,
      offlineKey,
      ttlMs: CACHE_TTL_MS,
      skipCache,
      fetcher: async () => {
        const data = await psGet('categories', {
          output_format: 'JSON',
          display: lite ? '[id,name]' : 'full',
          limit: `0,${limit}`,
          sort: '[id_ASC]',
        });
        return toArray(data?.prestashop?.categories?.category || data?.categories || []);
      },
    });
    const rows = result.value || [];
    res.json({ ok: true, count: rows.length, rows });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

app.get('/api/prestashop/suppliers', async (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit || 1000), 5000);
    const lite = req.query.lite === '1';
    const skipCache = req.query.nocache === '1';
    const cacheKey = makeCacheKey('ps/suppliers', req.originalUrl);
    const offlineKey = `presta/suppliers?limit=${limit}&lite=${lite ? 1 : 0}`;
    const result = await fetchWithOffline({
      runtimeCacheKey: cacheKey,
      offlineKey,
      ttlMs: CACHE_TTL_MS,
      skipCache,
      fetcher: async () => {
        const data = await psGet('suppliers', {
          output_format: 'JSON',
          display: lite ? '[id,name]' : 'full',
          limit: `0,${limit}`,
          sort: '[id_ASC]',
        });
        return toArray(data?.prestashop?.suppliers?.supplier || data?.suppliers || []);
      },
    });
    const rows = result.value || [];
    res.json({ ok: true, count: rows.length, rows });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

app.get('/api/prestashop/product-option-values', async (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit || 5000), 20000);
    const lite = req.query.lite === '1';
    const skipCache = req.query.nocache === '1';
    const cacheKey = makeCacheKey('ps/product-option-values', req.originalUrl);
    const offlineKey = `presta/product-option-values?limit=${limit}&lite=${lite ? 1 : 0}`;
    const result = await fetchWithOffline({
      runtimeCacheKey: cacheKey,
      offlineKey,
      ttlMs: CACHE_TTL_MS,
      skipCache,
      fetcher: async () => {
        const data = await psGet('product_option_values', {
          output_format: 'JSON',
          display: lite ? '[id,id_attribute_group,name]' : 'full',
          limit: `0,${limit}`,
          sort: '[id_ASC]',
        });
        return toArray(data?.prestashop?.product_option_values?.product_option_value || data?.product_option_values || []);
      },
    });
    const rows = result.value || [];
    res.json({ ok: true, count: rows.length, rows });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

app.get('/api/prestashop/product-options', async (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit || 2000), 5000);
    const lite = req.query.lite === '1';
    const skipCache = req.query.nocache === '1';
    const cacheKey = makeCacheKey('ps/product-options', req.originalUrl);
    const offlineKey = `presta/product-options?limit=${limit}&lite=${lite ? 1 : 0}`;
    const result = await fetchWithOffline({
      runtimeCacheKey: cacheKey,
      offlineKey,
      ttlMs: CACHE_TTL_MS,
      skipCache,
      fetcher: async () => {
        const data = await psGet('product_options', {
          output_format: 'JSON',
          display: lite ? '[id,name,public_name,is_color_group,group_type]' : 'full',
          limit: `0,${limit}`,
          sort: '[id_ASC]',
        });
        return toArray(data?.prestashop?.product_options?.product_option || data?.product_options || []);
      },
    });
    const rows = result.value || [];
    res.json({ ok: true, count: rows.length, rows });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

app.get('/api/prestashop/product-features', async (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit || 2000), 5000);
    const lite = req.query.lite === '1';
    const skipCache = req.query.nocache === '1';
    const cacheKey = makeCacheKey('ps/product-features', req.originalUrl);
    const offlineKey = `presta/product-features?limit=${limit}&lite=${lite ? 1 : 0}`;
    const result = await fetchWithOffline({
      runtimeCacheKey: cacheKey,
      offlineKey,
      ttlMs: CACHE_TTL_MS,
      skipCache,
      fetcher: async () => {
        const data = await psGet('product_features', {
          output_format: 'JSON',
          display: lite ? '[id,name]' : 'full',
          limit: `0,${limit}`,
          sort: '[id_ASC]',
        });
        return toArray(data?.prestashop?.product_features?.product_feature || data?.product_features || []);
      },
    });
    const rows = result.value || [];
    res.json({ ok: true, count: rows.length, rows });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

app.get('/api/prestashop/product-feature-values', async (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit || 10000), 50000);
    const lite = req.query.lite === '1';
    const skipCache = req.query.nocache === '1';
    const cacheKey = makeCacheKey('ps/product-feature-values', req.originalUrl);
    const offlineKey = `presta/product-feature-values?limit=${limit}&lite=${lite ? 1 : 0}`;
    const result = await fetchWithOffline({
      runtimeCacheKey: cacheKey,
      offlineKey,
      ttlMs: CACHE_TTL_MS,
      skipCache,
      fetcher: async () => {
        const data = await psGet('product_feature_values', {
          output_format: 'JSON',
          display: lite ? '[id,id_feature,value]' : 'full',
          limit: `0,${limit}`,
          sort: '[id_ASC]',
        });
        return toArray(data?.prestashop?.product_feature_values?.product_feature_value || data?.product_feature_values || []);
      },
    });
    const rows = result.value || [];
    res.json({ ok: true, count: rows.length, rows });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

app.get('/api/prestashop/stock-availables', async (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit || 10000), 50000);
    const lite = req.query.lite === '1';
    const skipCache = req.query.nocache === '1';
    const cacheKey = makeCacheKey('ps/stock-availables', req.originalUrl);
    const offlineKey = `presta/stock-availables?limit=${limit}&lite=${lite ? 1 : 0}`;
    const result = await fetchWithOffline({
      runtimeCacheKey: cacheKey,
      offlineKey,
      ttlMs: CACHE_TTL_SHORT_MS,
      skipCache,
      fetcher: async () => {
        const data = await psGet('stock_availables', {
          output_format: 'JSON',
          display: lite ? '[id,id_product,id_product_attribute,quantity]' : 'full',
          limit: `0,${limit}`,
          sort: '[id_ASC]',
        });
        const raw = toArray(data?.prestashop?.stock_availables?.stock_available || data?.stock_availables || []);
        return lite ? raw.map(toLiteStockAvailable) : raw;
      },
    });
    const rows = result.value || [];
    res.json({ ok: true, count: rows.length, rows });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

// Cherche les fiches PrestaShop qui correspondent déjà à un groupe de déclinaisons Sage,
// avant de créer quoi que ce soit : par référence de déclinaison, par référence produit, puis par nom.
app.get('/api/prestashop/find-matches', async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    const refs = String(req.query.refs || '')
      .split(',')
      .map(s => s.trim())
      .filter(s => s && !/[\[\]|%]/.test(s))
      .slice(0, 50);
    const found = new Map();
    const note = (id, matchedBy, extra = {}) => {
      const pid = Number(id || 0);
      if (!pid) return;
      const prev = found.get(pid) || { id: pid, matchedBy: [], matchedRefs: [] };
      if (!prev.matchedBy.includes(matchedBy)) prev.matchedBy.push(matchedBy);
      if (extra.ref && !prev.matchedRefs.includes(extra.ref)) prev.matchedRefs.push(extra.ref);
      found.set(pid, prev);
    };
    if (refs.length) {
      try {
        const combos = await psGet('combinations', {
          output_format: 'JSON',
          display: '[id,id_product,reference]',
          'filter[reference]': `[${refs.join('|')}]`,
          limit: '0,200',
        });
        toArray(combos?.prestashop?.combinations?.combination || combos?.combinations || [])
          .forEach(c => note(c?.id_product, 'combination', { ref: String(c?.reference || '').trim() }));
      } catch {}
      try {
        const prods = await psGet('products', {
          output_format: 'JSON',
          display: '[id,reference]',
          'filter[reference]': `[${refs.join('|')}]`,
          limit: '0,200',
        });
        toArray(prods?.prestashop?.products?.product || prods?.products || [])
          .forEach(p => note(p?.id, 'reference', { ref: String(p?.reference || '').trim() }));
      } catch {}
    }
    const safeQ = q.replace(/[\[\]|%]/g, ' ').trim();
    if (safeQ.length >= 3) {
      try {
        const prods = await psGet('products', {
          output_format: 'JSON',
          display: '[id]',
          'filter[name]': `%[${safeQ}]%`,
          limit: '0,20',
        });
        toArray(prods?.prestashop?.products?.product || prods?.products || []).forEach(p => note(p?.id, 'name'));
      } catch {}
    }
    const ids = [...found.keys()].slice(0, 30);
    let details = [];
    if (ids.length) {
      const data = await psGet('products', {
        output_format: 'JSON',
        display: '[id,reference,name,active]',
        'filter[id]': `[${ids.join('|')}]`,
        limit: `0,${ids.length}`,
      });
      details = toArray(data?.prestashop?.products?.product || data?.products || []);
    }
    const comboCounts = new Map();
    if (ids.length) {
      try {
        const combos = await psGet('combinations', {
          output_format: 'JSON',
          display: '[id,id_product]',
          'filter[id_product]': `[${ids.join('|')}]`,
          limit: '0,2000',
        });
        toArray(combos?.prestashop?.combinations?.combination || combos?.combinations || []).forEach(c => {
          const pid = Number(c?.id_product || 0);
          comboCounts.set(pid, (comboCounts.get(pid) || 0) + 1);
        });
      } catch {}
    }
    const rank = (m) => (m.matchedBy.includes('combination') ? 0 : m.matchedBy.includes('reference') ? 1 : 2);
    const rows = details
      .map(d => {
        const meta = found.get(Number(d?.id || 0)) || { matchedBy: [], matchedRefs: [] };
        return {
          id: Number(d?.id || 0),
          reference: String(d?.reference || '').trim(),
          name: readLocalizedValue(d?.name),
          active: String(d?.active || '0') === '1',
          combinations: comboCounts.get(Number(d?.id || 0)) || 0,
          matchedBy: meta.matchedBy,
          matchedRefs: meta.matchedRefs,
        };
      })
      .filter(r => r.id > 0)
      .sort((a, b) => rank(a) - rank(b) || b.matchedRefs.length - a.matchedRefs.length || a.id - b.id);
    res.json({ ok: true, rows });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

// Taxe de vente Sage d'un article : compte article (F_ARTCOMPTA, vente, catégorie 1),
// sinon celui de sa famille (F_FAMCOMPTA). Taux lu dans F_TAXE (TC1 3%, TC2 6%, TC3 11%, TC4 22%).
const PS_TAX_GROUP_BY_RATE = (() => {
  const map = new Map();
  String(process.env.PS_TAX_GROUP_BY_RATE || '22:20,11:19,6:8,3:13')
    .split(',')
    .forEach((pair) => {
      const [rate, group] = pair.split(':').map((v) => Number(String(v || '').trim()));
      if (Number.isFinite(rate) && group > 0) map.set(rate, group);
    });
  return map;
})();
async function resolveSageSaleTaxForRefs(refs = []) {
  const list = [...new Set((refs || []).map((r) => String(r || '').trim().toUpperCase()).filter(Boolean))].slice(0, 500);
  const out = new Map();
  if (!list.length) return out;
  const params = {};
  const placeholders = list.map((ref, i) => { params[`r${i}`] = ref; return `@r${i}`; });
  const rows = await runQuery(`
    SELECT UPPER(LTRIM(RTRIM(a.AR_Ref))) AS ref,
           COALESCE(NULLIF(ac.ACP_ComptaCPT_Taxe1, ''), NULLIF(fc.FCP_ComptaCPT_Taxe1, '')) AS code,
           CASE WHEN NULLIF(ac.ACP_ComptaCPT_Taxe1, '') IS NOT NULL THEN 'article'
                WHEN NULLIF(fc.FCP_ComptaCPT_Taxe1, '') IS NOT NULL THEN 'famille' ELSE '' END AS source,
           t.TA_Taux AS rate
    FROM ${TABLE_PRODUCTS} a
    LEFT JOIN ${TABLE_ART_COMPTA} ac ON ac.AR_Ref = a.AR_Ref AND ac.ACP_Type = 0 AND ac.ACP_Champ = 1
    LEFT JOIN ${TABLE_FAM_COMPTA} fc ON fc.FA_CodeFamille = a.FA_CodeFamille AND fc.FCP_Type = 0 AND fc.FCP_Champ = 1
    LEFT JOIN ${TABLE_TAXES} t ON t.TA_Code = COALESCE(NULLIF(ac.ACP_ComptaCPT_Taxe1, ''), NULLIF(fc.FCP_ComptaCPT_Taxe1, ''))
    WHERE UPPER(LTRIM(RTRIM(a.AR_Ref))) IN (${placeholders.join(',')})
  `, params);
  (rows || []).forEach((row) => {
    const rate = row?.rate === null || row?.rate === undefined ? null : Number(row.rate);
    out.set(String(row.ref || '').trim().toUpperCase(), {
      code: String(row?.code || '').trim(),
      source: String(row?.source || ''),
      rate,
      groupId: rate === null ? 0 : (PS_TAX_GROUP_BY_RATE.get(rate) || 0),
    });
  });
  return out;
}

app.post('/api/prestashop/sync-product', async (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const product = body.product && typeof body.product === 'object' ? body.product : body;
    const name = String(product?.name || product?.designation || product?.label || '').trim();
    const ref = String(product?.ref || product?.displayRef || product?.reference || '').trim();
    const variantsRaw = Array.isArray(product?.variants) ? product.variants : [];
    const variants = [];
    const variantRefSet = new Set();
    const parseAttributePair = (entry) => {
      if (!entry) return null;
      if (typeof entry === 'string') {
        const raw = String(entry).trim();
        if (!raw) return null;
        const idx = raw.indexOf(':') >= 0 ? raw.indexOf(':') : raw.indexOf('=');
        if (idx < 0) return null;
        const group = raw.slice(0, idx).trim();
        const value = raw.slice(idx + 1).trim();
        if (!group || !value) return null;
        return { group, value };
      }
      if (typeof entry === 'object') {
        const group = String(entry.group || entry.groupName || entry.attribute || entry.name || '').trim();
        let value = String(entry.value || entry.val || entry.valueName || '').trim();
        if (!value) {
          const label = String(entry.label || '').trim();
          const idx = label.indexOf(':') >= 0 ? label.indexOf(':') : label.indexOf('=');
          if (idx >= 0) value = label.slice(idx + 1).trim();
        }
        if (!group || !value) return null;
        return { group, value };
      }
      return null;
    };
    const parseAttributesList = (rawList) => {
      const arr = Array.isArray(rawList) ? rawList : [];
      const out = [];
      const seen = new Set();
      arr.forEach(entry => {
        const parsed = parseAttributePair(entry);
        if (!parsed) return;
        const key = `${parsed.group.toLowerCase()}::${parsed.value.toLowerCase()}`;
        if (seen.has(key)) return;
        seen.add(key);
        out.push(parsed);
      });
      return out;
    };
    variantsRaw.forEach(v => {
      const vref = String(v?.ref || v?.reference || '').trim();
      if (!vref) return;
      const key = vref.toUpperCase();
      if (variantRefSet.has(key)) return;
      variantRefSet.add(key);
      const attrs = parseAttributesList(v?.attributes || v?.attributeValues || []);
      variants.push({
        ref: vref,
        label: String(v?.label || v?.name || vref).trim() || vref,
        priceHt: parseNumber(v?.priceHt || v?.price || 0),
        stock: parseNumber(v?.stock || 0),
        attributes: attrs,
      });
    });
    const featuresRaw = Array.isArray(product?.features) ? product.features : [];
    const features = [];
    const featureKeySet = new Set();
    featuresRaw.forEach(f => {
      const fname = String(f?.name || f?.feature || '').trim();
      const fval = String(f?.value || f?.val || '').trim();
      if (!fname || !fval) return;
      const key = `${fname.toLowerCase()}::${fval.toLowerCase()}`;
      if (featureKeySet.has(key)) return;
      featureKeySet.add(key);
      features.push({ name: fname, value: fval });
    });
    const strictExisting = !!(product?.strictExisting || product?.strictPrestaExisting);
    const strictAttributes = product?.strictAttributes !== undefined ? !!product.strictAttributes : strictExisting;
    const strictFeatures = product?.strictFeatures !== undefined ? !!product.strictFeatures : strictExisting;
    const hasVariants = variants.length > 1;
    if (!name) return res.status(400).json({ ok: false, message: 'Nom produit manquant.' });
    if (!ref) return res.status(400).json({ ok: false, message: 'Référence produit manquante.' });

    const priceRaw = parseNumber(product?.price || 0);
    const priceShop = parseNumber(product?.priceShop || product?.priceTTC || 0);
    const priceHt = priceRaw > 0 ? priceRaw : priceShop;
    if (!Number.isFinite(priceHt) || priceHt <= 0) {
      return res.status(400).json({ ok: false, message: 'Prix HT invalide.' });
    }

    const langIds = await resolvePrestaLanguageIds();
    const langId = langIds[0] || 1;
    const categoryId = Number(product?.categoryId || 0) > 0
      ? Number(product.categoryId)
      : await resolvePrestaCategoryId(product?.category || '');
    const supplierId = Number(product?.supplierId || 0) > 0
      ? Number(product.supplierId)
      : await resolvePrestaSupplierId(product?.supplier || '');
    // La taxe Sage de l'article fait foi (référence, sinon ses déclinaisons) : l'interface ne la
    // connaît pas et envoyait 0, ce qui créait des produits sans taxe / au groupe par défaut (0 %).
    let taxRulesGroupId = 0;
    let sageTax = null;
    try {
      const taxByRef = await resolveSageSaleTaxForRefs([ref, ...variants.map((v) => v?.ref)]);
      sageTax = taxByRef.get(String(ref || '').toUpperCase())
        || [...taxByRef.values()].find((t) => t.groupId > 0)
        || null;
      taxRulesGroupId = Number(sageTax?.groupId || 0);
    } catch {}
    if (!taxRulesGroupId) {
      const clientGroup = Number(product?.taxRulesGroupId || 0);
      const clientRate = parseNumber(product?.taxRate || 0);
      if (clientRate > 0 && PS_TAX_GROUP_BY_RATE.get(clientRate)) taxRulesGroupId = PS_TAX_GROUP_BY_RATE.get(clientRate);
      else if ([...PS_TAX_GROUP_BY_RATE.values()].includes(clientGroup)) taxRulesGroupId = clientGroup;
    }
    if (!taxRulesGroupId) {
      return res.status(400).json({
        ok: false,
        message: sageTax && sageTax.rate !== null
          ? `Taux de taxe Sage ${sageTax.rate}% sans groupe PrestaShop associé (PS_TAX_GROUP_BY_RATE) pour ${ref}. Produit non envoyé.`
          : `Aucune taxe de vente trouvée dans Sage pour ${ref} (article ni famille). Renseigner la taxe dans Sage avant l'envoi.`,
      });
    }

    const desc = String(product?.description || '').trim();
    const descShortInput = String(product?.descriptionShort || product?.description_short || '').trim();
    const descShort = descShortInput || (desc ? desc.slice(0, 800) : '');
    const linkRewrite = slugify(name);
    const shopId = PS_SHOP_ID ? String(PS_SHOP_ID).trim() : '';
    const publish = product?.publish !== undefined ? !!product.publish : true;
    const publishActive = publish ? '1' : '0';
    // Non publié = seulement désactivé : visibilité/commande/prix restent normaux, sinon activer
    // la fiche dans le back-office PrestaShop la laisse invisible sur le site (visibility = none).
    const publishVisibility = 'both';

    let resolvedFeaturePairs = [];
    if (features.length > 0) {
      const missing = [];
      for (const f of features) {
        const fid = await resolvePrestaFeatureId(f.name, langIds, { createIfMissing: !strictFeatures });
        if (!fid) {
          missing.push(`${f.name}`);
          continue;
        }
        const vid = await resolvePrestaFeatureValueId(fid, f.value, langIds, { createIfMissing: !strictFeatures });
        if (!vid) {
          missing.push(`${f.name}: ${f.value}`);
          continue;
        }
        resolvedFeaturePairs.push({ featureId: fid, valueId: vid });
      }
      if (strictFeatures && missing.length > 0) {
        return res.status(400).json({
          ok: false,
          message: `Caractéristiques Presta introuvables: ${missing.slice(0, 6).join(', ')}${missing.length > 6 ? '…' : ''}`,
        });
      }
    }

    const variantGroupIdByKey = new Map();
    const variantValueIdByKey = new Map();
    const variantAttrIdsByRef = new Map();
    if (hasVariants) {
      const fallbackGroupName = String(product?.attributeGroupName || product?.attributeGroup || '').trim()
        || (variants.every(v => isColorLabel(v.label)) ? 'Coloris' : 'Declinaison');
      variants.forEach(v => {
        if (!Array.isArray(v.attributes) || v.attributes.length === 0) {
          v.attributes = [{ group: fallbackGroupName, value: String(v.label || v.ref || '').trim() || v.ref }];
        }
      });
      const groupNames = [...new Set(
        variants
          .flatMap(v => (Array.isArray(v.attributes) ? v.attributes : []))
          .map(a => String(a?.group || '').trim())
          .filter(Boolean)
      )];
      const missingGroups = [];
      for (const name of groupNames) {
        const key = normalizeText(name);
        if (!key || variantGroupIdByKey.has(key)) continue;
        const gid = await resolvePrestaAttributeGroupId(name, langIds, { createIfMissing: !strictAttributes });
        if (!gid) {
          missingGroups.push(name);
          continue;
        }
        variantGroupIdByKey.set(key, Number(gid));
      }
      // Le groupe choisi par défaut (ex. « Declinaison ») peut ne pas contenir les valeurs alors
      // qu'un autre groupe les a toutes (BEIGE, NOIR dans « Coloris ») : on bascule sur celui-là.
      if (strictAttributes) {
        for (const [key, gid] of [...variantGroupIdByKey.entries()]) {
          const valueLabels = variants
            .flatMap(v => (Array.isArray(v.attributes) ? v.attributes : []))
            .filter(a => normalizeText(String(a?.group || '').trim()) === key)
            .map(a => String(a?.value || '').trim());
          try {
            const holder = await findPrestaAttributeGroupHoldingValues(valueLabels, gid);
            const usedElsewhere = [...variantGroupIdByKey.entries()].some(([k, id]) => k !== key && id === holder);
            if (holder && holder !== gid && !usedElsewhere) variantGroupIdByKey.set(key, holder);
          } catch {}
        }
      }
      if (strictAttributes && missingGroups.length > 0) {
        return res.status(400).json({
          ok: false,
          message: `Attribut Presta introuvable: ${missingGroups.slice(0, 6).join(', ')}${missingGroups.length > 6 ? '…' : ''}`,
        });
      }
      const missingValues = [];
      for (const v of variants) {
        const attrs = Array.isArray(v.attributes) ? v.attributes : [];
        for (const attr of attrs) {
          const groupName = String(attr?.group || '').trim();
          const valueName = String(attr?.value || '').trim();
          if (!groupName || !valueName) continue;
          const groupKey = normalizeText(groupName);
          const groupId = variantGroupIdByKey.get(groupKey);
          if (!groupId) {
            missingValues.push(`${groupName}: ${valueName}`);
            continue;
          }
          const valueKey = `${groupId}|${normalizeText(valueName)}`;
          if (variantValueIdByKey.has(valueKey)) continue;
          const vid = await resolvePrestaAttributeValueId(groupId, valueName, langIds, { createIfMissing: !strictAttributes });
          if (!vid) {
            missingValues.push(`${groupName}: ${valueName}`);
            continue;
          }
          variantValueIdByKey.set(valueKey, Number(vid));
        }
      }
      if (strictAttributes && missingValues.length > 0) {
        return res.status(400).json({
          ok: false,
          message: `Valeurs d'attribut Presta introuvables: ${missingValues.slice(0, 8).join(', ')}${missingValues.length > 8 ? '…' : ''}`,
        });
      }

      const requiredGroupKeys = [...variantGroupIdByKey.keys()];
      const missingGroupsByRef = [];
      const duplicateCombos = new Set();
      const comboKeys = new Set();
      for (const v of variants) {
        const refKey = String(v.ref || '').trim().toUpperCase();
        const attrs = Array.isArray(v.attributes) ? v.attributes : [];
        const groupKeySet = new Set(attrs.map(a => normalizeText(a?.group || '')).filter(Boolean));
        const missingGroups = requiredGroupKeys.filter(k => !groupKeySet.has(k));
        if (missingGroups.length > 0 && strictAttributes) {
          missingGroupsByRef.push(`${v.ref}: ${missingGroups.join(', ')}`);
        }
        const valueIds = [];
        const seen = new Set();
        attrs.forEach(attr => {
          const groupKey = normalizeText(attr?.group || '');
          const valueName = String(attr?.value || '').trim();
          if (!groupKey || !valueName) return;
          const groupId = variantGroupIdByKey.get(groupKey);
          if (!groupId) return;
          const valueKey = `${groupId}|${normalizeText(valueName)}`;
          const valueId = variantValueIdByKey.get(valueKey);
          if (!valueId || seen.has(valueId)) return;
          seen.add(valueId);
          valueIds.push(valueId);
        });
        const comboKey = valueIds.slice().sort((a, b) => a - b).join('|');
        if (comboKey) {
          if (comboKeys.has(comboKey)) duplicateCombos.add(comboKey);
          comboKeys.add(comboKey);
        }
        if (refKey) variantAttrIdsByRef.set(refKey, valueIds);
      }
      if (strictAttributes && missingGroupsByRef.length > 0) {
        return res.status(400).json({
          ok: false,
          message: `Attribut manquant par référence: ${missingGroupsByRef.slice(0, 6).join(' · ')}${missingGroupsByRef.length > 6 ? '…' : ''}`,
        });
      }
      if (strictAttributes && duplicateCombos.size > 0) {
        return res.status(400).json({
          ok: false,
          message: `Déclinaisons en doublon (mêmes attributs). Vérifie que chaque référence a des valeurs uniques.`,
        });
      }
    }

    const shouldIncludeShopAssociations = !!(shopId && !PS_DISABLE_SHOPS_ASSOC);
    const isShopAssociationError = (err) => {
      const msg = String(err?.message || '');
      return /association\s+"shops"\s+does\s+not\s+exist/i.test(msg)
        || /association\s+"shops"\s+does\s+not\s+exists/i.test(msg)
        || /<code>\s*<!\[CDATA\[86\]\]>\s*<\/code>/i.test(msg);
    };
    const buildProductPayload = (includeShops) => {
      const payload = {
        name: localizedFieldAll(name, langIds),
        link_rewrite: localizedFieldAll(linkRewrite, langIds),
        reference: xmlText(ref),
        price: xmlText(formatPrestaPrice(priceHt)),
        unit_price: xmlText(formatPrestaPrice(priceHt)),
        id_category_default: xmlText(String(categoryId || PS_DEFAULT_CATEGORY_ID || 2)),
        id_tax_rules_group: xmlText(String(taxRulesGroupId || 1)),
        type: xmlText('1'),
        state: xmlText('1'),
        product_type: xmlText(hasVariants ? 'combinations' : 'standard'),
        active: xmlText(publishActive),
        available_for_order: xmlText('1'),
        show_price: xmlText('1'),
        visibility: xmlText(publishVisibility),
        minimal_quantity: xmlText('1'),
        associations: {
          categories: {
            category: [{ id: xmlText(String(categoryId || PS_DEFAULT_CATEGORY_ID || 2)) }],
          },
        },
      };

    if (desc) payload.description = localizedFieldAllHtml(desc, langIds);
    if (descShort) payload.description_short = localizedFieldAllHtml(descShort, langIds);
      if (product?.weight) payload.weight = xmlText(String(product.weight).replace(',', '.'));
      if (product?.width) payload.width = xmlText(String(product.width).replace(',', '.'));
      if (product?.height) payload.height = xmlText(String(product.height).replace(',', '.'));
      if (product?.depth) payload.depth = xmlText(String(product.depth).replace(',', '.'));
      if (supplierId > 0) payload.id_supplier = xmlText(String(supplierId));
      if (shopId) payload.id_shop_default = xmlText(shopId);
      if (includeShops && shopId) {
        payload.associations.shops = { shop: [{ id: xmlText(shopId) }] };
      }
      return payload;
    };
    const createProduct = async (includeShops) => {
      const xml = buildPrestaXml({ prestashop: { product: buildProductPayload(includeShops) } });
      return psRequest('products', {
        method: 'POST',
        query: shopId ? { id_shop: shopId } : {},
        body: xml,
        headers: { 'Content-Type': 'application/xml', Accept: 'application/xml' },
      });
    };

    const reuseExistingByRef = !!(product?.reuseExistingByRef);
    let raw = null;
    let usedShopAssociations = false;
    let prestaId = null;
    let reusedExistingProduct = false;

    const targetPrestaId = Number(product?.targetPrestaId || 0);
    if (targetPrestaId > 0) {
      // Fiche PrestaShop existante choisie explicitement : on y ajoute les déclinaisons au lieu d'en créer une.
      const check = await psGet('products', {
        output_format: 'JSON',
        display: '[id]',
        'filter[id]': `[${targetPrestaId}]`,
        limit: '0,1',
      });
      const exists = toArray(check?.prestashop?.products?.product || check?.products || []).some(r => Number(r?.id || 0) === targetPrestaId);
      if (!exists) return res.status(404).json({ ok: false, message: `Fiche PrestaShop #${targetPrestaId} introuvable.` });
      prestaId = targetPrestaId;
      reusedExistingProduct = true;
    }

    if (!prestaId && reuseExistingByRef) {
      try {
        const existingRes = await psGet('products', {
          output_format: 'JSON',
          display: '[id,reference]',
          'filter[reference]': `[${ref}]`,
          limit: '0,5',
        });
        const existingRows = toArray(existingRes?.prestashop?.products?.product || existingRes?.products || []);
        const existingMatch = existingRows.find(r => normalizeLabelRef(r?.reference || '') === normalizeLabelRef(ref));
        if (existingMatch?.id) {
          prestaId = Number(existingMatch.id);
          reusedExistingProduct = true;
        }
      } catch {}
    }

    if (!prestaId) {
      try {
        raw = await createProduct(shouldIncludeShopAssociations);
        usedShopAssociations = shouldIncludeShopAssociations;
      } catch (error) {
        if (shouldIncludeShopAssociations && isShopAssociationError(error)) {
          raw = await createProduct(false);
          usedShopAssociations = false;
        } else {
          throw error;
        }
      }
      try {
        const parsed = parser.parse(raw || '');
        const pid = Number(parsed?.prestashop?.product?.id || parsed?.product?.id || 0);
        if (pid > 0) prestaId = pid;
      } catch {}
    }

    if (prestaId && hasVariants) {
      try {
        const prodXmlRaw = await psRequest(`products/${prestaId}`, { method: 'GET' });
        const prodXmlObj = parser.parse(prodXmlRaw);
        const prod = prodXmlObj?.prestashop?.product;
        if (prod) {
          if (prod.product_type !== undefined) prod.product_type = xmlText('combinations');
          if (prod.type !== undefined) prod.type = xmlText('1');
          if (shopId) prod.id_shop_default = xmlText(shopId);
          const prodXmlBody = buildPrestaXml(prodXmlObj);
          await psRequest(`products/${prestaId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/xml' },
            body: prodXmlBody,
          });
        }
      } catch {}
    }

    if (prestaId && !hasVariants && Number.isFinite(parseNumber(product?.stock || 0))) {
      try {
        const stockQty = Math.max(0, parseNumber(product?.stock || 0));
        const stockRes = await psGet('stock_availables', {
          output_format: 'JSON',
          display: 'full',
          'filter[id_product]': `[${prestaId}]`,
          limit: '0,1',
        });
        const stockRow = toArray(stockRes?.prestashop?.stock_availables?.stock_available || stockRes?.stock_availables || [])[0];
        const stockId = Number(stockRow?.id || 0);
        if (stockId > 0) {
          const stockXmlRaw = await psRequest(`stock_availables/${stockId}`, { method: 'GET' });
          const stockXmlObj = parser.parse(stockXmlRaw);
          if (stockXmlObj?.prestashop?.stock_available) {
            stockXmlObj.prestashop.stock_available.quantity = xmlText(String(stockQty));
            stockXmlObj.prestashop.stock_available.out_of_stock = xmlText('0');
            if (shopId) stockXmlObj.prestashop.stock_available.id_shop = xmlText(shopId);
            const stockXmlBody = buildPrestaXml(stockXmlObj);
            await psRequest(`stock_availables/${stockId}`, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/xml' },
              body: stockXmlBody,
            });
          }
        }
      } catch {}
    }

    let combinationSummary = null;
    if (prestaId && hasVariants) {
      try {
        const rows = [];
        let defaultSet = false;

        const existingComboKeys = new Set();
        const existingComboRefs = new Set();
        try {
          const existingCombosRes = await psGet('combinations', {
            output_format: 'JSON',
            display: 'full',
            'filter[id_product]': `[${prestaId}]`,
            limit: '0,1000',
          });
          const existingCombos = toArray(
            existingCombosRes?.prestashop?.combinations?.combination
            || existingCombosRes?.combinations
            || []
          );
          existingCombos.forEach((combo) => {
            const optionValues = toArray(combo?.associations?.product_option_values?.product_option_value || []);
            const ids = optionValues.map(v => Number(v?.id || 0)).filter(Boolean).sort((a, b) => a - b);
            if (ids.length) existingComboKeys.add(ids.join('|'));
            const comboRef = normalizeLabelRef(combo?.reference || '');
            if (comboRef) existingComboRefs.add(comboRef);
            if (!defaultSet && String(combo?.default_on || '0') === '1') defaultSet = true;
          });
        } catch {}

        const updateCombinationStock = async (comboId, qty) => {
          if (!comboId || !Number.isFinite(qty)) return;
          const stockRes = await psGet('stock_availables', {
            output_format: 'JSON',
            display: 'full',
            'filter[id_product]': `[${prestaId}]`,
            'filter[id_product_attribute]': `[${comboId}]`,
            limit: '0,1',
          });
          const stockRow = toArray(stockRes?.prestashop?.stock_availables?.stock_available || stockRes?.stock_availables || [])[0];
          const stockId = Number(stockRow?.id || 0);
          if (!stockId) return;
          const stockXmlRaw = await psRequest(`stock_availables/${stockId}`, { method: 'GET' });
          const stockXmlObj = parser.parse(stockXmlRaw);
          if (stockXmlObj?.prestashop?.stock_available) {
            stockXmlObj.prestashop.stock_available.quantity = xmlText(String(Math.max(0, qty)));
            stockXmlObj.prestashop.stock_available.out_of_stock = xmlText('0');
            if (shopId) stockXmlObj.prestashop.stock_available.id_shop = xmlText(shopId);
            const stockXmlBody = buildPrestaXml(stockXmlObj);
            await psRequest(`stock_availables/${stockId}`, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/xml' },
              body: stockXmlBody,
            });
          }
        };

        for (const v of variants) {
          const attrs = Array.isArray(v.attributes) ? v.attributes : [];
          const refKey = String(v.ref || '').trim().toUpperCase();
          const valueIds = variantAttrIdsByRef.get(refKey) || [];
          if (!valueIds.length) {
            rows.push({ ref: v.ref, ok: false, error: 'Option value missing' });
            continue;
          }

          const comboKey = valueIds.slice().sort((a, b) => a - b).join('|');
          const refNormalized = normalizeLabelRef(v.ref || '');
          if ((comboKey && existingComboKeys.has(comboKey)) || (refNormalized && existingComboRefs.has(refNormalized))) {
            rows.push({ ref: v.ref, ok: true, skipped: true, message: 'Déclinaison déjà existante sur PrestaShop' });
            continue;
          }

          const priceImpact = Number.isFinite(v.priceHt) && Number.isFinite(priceHt)
            ? (v.priceHt - priceHt)
            : 0;
          const comboPayload = {
            id_product: xmlText(String(prestaId)),
            reference: xmlText(String(v.ref)),
            price: xmlText(formatPrestaPrice(priceImpact)),
            minimal_quantity: xmlText('1'),
            default_on: xmlText(defaultSet ? '0' : '1'),
            associations: {
              product_option_values: {
                product_option_value: valueIds.map(id => ({ id: xmlText(String(id)) })),
              },
            },
          };
          const comboXml = buildPrestaXml({ prestashop: { combination: comboPayload } });
          let comboId = 0;
          try {
            const comboRaw = await psRequest('combinations', {
              method: 'POST',
              query: shopId ? { id_shop: shopId } : {},
              body: comboXml,
              headers: { 'Content-Type': 'application/xml', Accept: 'application/xml' },
            });
            const parsed = parser.parse(comboRaw || '');
            comboId = Number(parsed?.prestashop?.combination?.id || parsed?.combination?.id || 0);
            if (comboId > 0) defaultSet = true;
          } catch (e) {
            let errMsg = String(e?.message || 'Combination create failed');
            if (/PrestaShop\s*405/i.test(errMsg)) {
              errMsg = 'PrestaShop 405: Webservice combinations non autorisé. Active le droit "Ajouter" sur la ressource combinations.';
            }
            rows.push({ ref: v.ref, ok: false, error: errMsg });
            continue;
          }
          if (comboId > 0) {
            if (comboKey) existingComboKeys.add(comboKey);
            if (refNormalized) existingComboRefs.add(refNormalized);
            let stockWarning = '';
            try {
              await updateCombinationStock(comboId, v.stock || 0);
            } catch (stockErr) {
              stockWarning = String(stockErr?.message || 'Stock update failed');
            }
            rows.push(stockWarning
              ? { ref: v.ref, ok: true, id: comboId, warning: stockWarning }
              : { ref: v.ref, ok: true, id: comboId });
          }
        }

        const created = rows.filter(r => r.ok && !r.skipped).length;
        const skipped = rows.filter(r => r.skipped).length;
        const failed = rows.filter(r => !r.ok).length;
        combinationSummary = { created, skipped, failed, rows };
      } catch (e) {
        combinationSummary = { created: 0, failed: variants.length, error: e?.message || 'Combination creation failed' };
      }
    }

    if (prestaId && combinationSummary?.created > 0) {
      try {
        const firstComboId = Number(combinationSummary.rows.find(r => r.ok && r.id)?.id || 0);
        if (firstComboId > 0) {
          const prodXmlRaw = await psRequest(`products/${prestaId}`, { method: 'GET' });
          const prodXmlObj = parser.parse(prodXmlRaw);
          const prod = prodXmlObj?.prestashop?.product;
          if (prod) {
            if (prod.product_type !== undefined) prod.product_type = xmlText('combinations');
            if (prod.type !== undefined) prod.type = xmlText('1');
            if (prod.cache_default_attribute !== undefined) prod.cache_default_attribute = xmlText(String(firstComboId));
            if (prod.id_default_combination !== undefined) prod.id_default_combination = xmlText(String(firstComboId));
            if (prod.id_default_attribute !== undefined) prod.id_default_attribute = xmlText(String(firstComboId));
            if (shopId) prod.id_shop_default = xmlText(shopId);
            const prodXmlBody = buildPrestaXml(prodXmlObj);
            await psRequest(`products/${prestaId}`, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/xml' },
              body: prodXmlBody,
            });
          }
        }
      } catch {}
    }

    if (prestaId && resolvedFeaturePairs.length > 0) {
      try {
        await applyPrestaProductFeaturesResolved(prestaId, resolvedFeaturePairs, shopId);
      } catch {}
    }

    return res.json({
      ok: true,
      ref,
      name,
      prestaId,
      productId: prestaId,
      reusedExistingProduct,
      shopId: usedShopAssociations && shopId ? shopId : null,
      combinations: combinationSummary,
    });
  } catch (error) {
    return res.status(500).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

app.post('/api/prestashop/sync-technical-features', async (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const targetsRaw = Array.isArray(body?.targets) ? body.targets : [];
    const strictFeatures = body?.strictFeatures !== undefined ? !!body.strictFeatures : true;
    const createMissingFeatures = body?.createMissingFeatures === true;
    const shopId = PS_SHOP_ID ? String(PS_SHOP_ID).trim() : '';

    const normalizedTargets = targetsRaw
      .map((entry) => {
        const productId = Math.max(0, Number(entry?.productId || entry?.id || 0));
        const refs = [
          ...(Array.isArray(entry?.refs) ? entry.refs : []),
          entry?.ref,
          entry?.reference,
          entry?.displayRef,
        ]
          .map((value) => normalizeLabelRef(value))
          .filter(Boolean);
        return {
          productId,
          refs: [...new Set(refs)],
        };
      })
      .filter((entry) => entry.productId > 0);

    if (!normalizedTargets.length) {
      return res.status(400).json({ ok: false, source: 'prestashop', message: 'Aucune cible valide.' });
    }

    const refsWanted = [...new Set(normalizedTargets.flatMap((entry) => entry.refs).filter(Boolean))];
    const sageByRef = new Map();
    if (refsWanted.length > 0) {
      if (isSageConnectorEnabled()) {
        const limit = Math.max(12000, Math.min(50000, refsWanted.length * 40));
        const data = await fetchSageConnectorJson(`/api/sage/products?limit=${limit}&nocache=1`);
        toArray(data?.rows).forEach((row) => {
          const ref = normalizeLabelRef(
            readLabelField(row, ['AR_Ref', 'AR_Reference', 'Reference', 'Ref', 'ref'])
          );
          if (!ref || !refsWanted.includes(ref) || sageByRef.has(ref)) return;
          sageByRef.set(ref, row);
        });
      } else {
        const chunkSize = 500;
        for (let i = 0; i < refsWanted.length; i += chunkSize) {
          const chunk = refsWanted.slice(i, i + chunkSize);
          if (!chunk.length) continue;
          const whereParts = chunk.map((_, idx) => `@ref${idx}`);
          const whereSql = `UPPER(LTRIM(RTRIM(CAST(p.AR_Ref AS NVARCHAR(120))))) IN (${whereParts.join(',')})`;
          const params = {};
          chunk.forEach((ref, idx) => {
            params[`ref${idx}`] = ref;
          });
          const rows = await runQuery(
            buildSageProductsQuery({ limit: Math.max(500, chunk.length * 4), orderBy: 'AR_Ref ASC', whereSql }),
            params
          );
          toArray(rows).forEach((row) => {
            const ref = normalizeLabelRef(
              readLabelField(row, ['AR_Ref', 'AR_Reference', 'Reference', 'Ref', 'ref'])
            );
            if (!ref || !chunk.includes(ref) || sageByRef.has(ref)) return;
            sageByRef.set(ref, row);
          });
    }
  }
}

    const fieldDefs = [
      { feature: 'Longueur [cm]', type: 'number', keys: ['Longueur', 'AR_Longueur'], tokens: ['longueur'] },
      { feature: 'Profondeur [cm]', type: 'number', keys: ['Profondeur', 'AR_Profondeur', 'Profondeur Largeur'], tokens: ['profondeur'] },
      { feature: 'Hauteur [cm]', type: 'number', keys: ['Hauteur', 'AR_Hauteur'], tokens: ['hauteur'] },
      { feature: 'Largeur [cm]', type: 'number', keys: ['Largeur', 'AR_Largeur'], tokens: ['largeur'] },
      { feature: 'Cubage', type: 'number', keys: ['CBM', 'Cbm', 'cbm', 'AR_CBM'], tokens: ['cbm', 'cubage'], decimals: 3 },
      { feature: 'NB Colis', type: 'text', keys: ['NB COLIS', 'Nb Colis', 'NbColis'], tokens: ['nb colis'] },
      { feature: 'Temps de montage', type: 'text', keys: ['Temps de montage', 'Temps Montage'], tokens: ['temps de montage', 'montage'] },
    ];
    const normalizeCompact = (value = '') => normalizeText(value || '').replace(/\s+/g, ' ').trim();
    const formatNumberLabel = (value, decimals = 2) => {
      const n = Number(value || 0);
      if (!Number.isFinite(n) || n <= 0) return '';
      const rounded = Number(n.toFixed(Math.max(0, Math.min(6, decimals))));
      if (!Number.isFinite(rounded) || rounded <= 0) return '';
      const text = Number.isInteger(rounded) ? String(rounded) : String(rounded);
      return text.replace('.', ',');
    };
    const findNumberFromRows = (rows = [], def = {}) => {
      const list = Array.isArray(rows) ? rows : [];
      const keys = Array.isArray(def?.keys) ? def.keys : [];
      const tokens = (Array.isArray(def?.tokens) ? def.tokens : []).map((token) => normalizeCompact(token));
      for (const row of list) {
        for (const key of keys) {
          if (!Object.prototype.hasOwnProperty.call(row || {}, key)) continue;
          const value = parseNumber(row?.[key]);
          if (Number.isFinite(value) && value > 0) return value;
        }
      }
      for (const row of list) {
        for (const [rawKey, rawVal] of Object.entries(row || {})) {
          const keyNorm = normalizeCompact(rawKey);
          if (!keyNorm) continue;
          const tokenMatch = tokens.some((token) => !!token && keyNorm.includes(token));
          if (!tokenMatch) continue;
          const value = parseNumber(rawVal);
          if (Number.isFinite(value) && value > 0) return value;
        }
      }
      return 0;
    };
    const findTextFromRows = (rows = [], def = {}) => {
      const list = Array.isArray(rows) ? rows : [];
      const keys = Array.isArray(def?.keys) ? def.keys : [];
      const tokens = (Array.isArray(def?.tokens) ? def.tokens : []).map((token) => normalizeCompact(token));
      for (const row of list) {
        const value = readLabelField(row, keys);
        if (value) return value;
      }
      for (const row of list) {
        for (const [rawKey, rawVal] of Object.entries(row || {})) {
          const keyNorm = normalizeCompact(rawKey);
          if (!keyNorm) continue;
          const tokenMatch = tokens.some((token) => !!token && keyNorm.includes(token));
          if (!tokenMatch) continue;
          const value = String(rawVal ?? '').trim();
          if (value) return value;
        }
      }
      return '';
    };
    const buildFeatureValuesFromSageRows = (rows = []) => {
      const out = [];
      fieldDefs.forEach((def) => {
        if (def.type === 'number') {
          const raw = findNumberFromRows(rows, def);
          if (!(raw > 0)) return;
          const formatted = formatNumberLabel(raw, Number(def?.decimals ?? 2));
          if (!formatted) return;
          out.push({ name: def.feature, value: formatted });
          return;
        }
        const value = findTextFromRows(rows, def);
        if (!value) return;
        out.push({ name: def.feature, value });
      });
      const uniqueByKey = new Set();
      return out.filter((entry) => {
        const key = `${normalizeCompact(entry?.name)}::${normalizeCompact(entry?.value)}`;
        if (!key || uniqueByKey.has(key)) return false;
        uniqueByKey.add(key);
        return true;
      });
    };

    const langIds = await resolvePrestaLanguageIds();
    const results = [];
    let updated = 0;
    let skippedNoSage = 0;
    let skippedNoData = 0;
    let skippedNoFeatureMatch = 0;
    let failed = 0;

    for (const target of normalizedTargets) {
      try {
        const targetRefs = Array.isArray(target?.refs) ? target.refs : [];
        const sageRows = targetRefs.map((ref) => sageByRef.get(ref)).filter(Boolean);
        if (sageRows.length === 0) {
          skippedNoSage += 1;
          results.push({ ok: true, productId: target.productId, refs: targetRefs, updated: false, reason: 'no_sage_ref' });
          continue;
        }
        const features = buildFeatureValuesFromSageRows(sageRows);
        if (!features.length) {
          skippedNoData += 1;
          results.push({ ok: true, productId: target.productId, refs: targetRefs, updated: false, reason: 'no_sage_technical_data' });
          continue;
        }

        const resolvedFeaturePairs = [];
        const missing = [];
        for (const feature of features) {
          const featureId = await resolvePrestaFeatureId(feature.name, langIds, {
            createIfMissing: createMissingFeatures && !strictFeatures,
          });
          if (!featureId) {
            missing.push(feature.name);
            continue;
          }
          const valueId = await resolvePrestaFeatureValueId(featureId, feature.value, langIds, {
            createIfMissing: createMissingFeatures && !strictFeatures,
          });
          if (!valueId) {
            missing.push(`${feature.name}: ${feature.value}`);
            continue;
          }
          resolvedFeaturePairs.push({ featureId, valueId });
        }
        if (!resolvedFeaturePairs.length) {
          skippedNoFeatureMatch += 1;
          const miss = missing.slice(0, 5).join(', ');
          results.push({
            ok: true,
            productId: target.productId,
            refs: targetRefs,
            updated: false,
            reason: 'no_matching_presta_feature',
            warning: miss || '',
          });
          continue;
        }

        await applyPrestaProductFeaturesResolved(target.productId, resolvedFeaturePairs, shopId);
        updated += 1;
        results.push({
          ok: true,
          productId: target.productId,
          refs: targetRefs,
          updated: true,
          featuresApplied: resolvedFeaturePairs.length,
          missing: missing.length > 0 ? missing : undefined,
        });
      } catch (error) {
        failed += 1;
        results.push({
          ok: false,
          productId: target.productId,
          refs: Array.isArray(target?.refs) ? target.refs : [],
          error: String(error?.message || 'Synchronisation fiche technique échouée.'),
        });
      }
    }

    return res.json({
      ok: true,
      source: 'prestashop',
      count: normalizedTargets.length,
      summary: {
        total: normalizedTargets.length,
        updated,
        skippedNoSage,
        skippedNoData,
        skippedNoFeatureMatch,
        failed,
      },
      results,
    });
  } catch (error) {
    return res.status(500).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

app.post('/api/prestashop/update-descriptions', async (req, res) => {
  try {
    const productId = Math.max(0, Number(req.body?.productId || 0));
    const description = String(req.body?.description || '').trim();
    const descriptionShortRaw = String(req.body?.descriptionShort || req.body?.description_short || '').trim();
    if (!productId) return res.status(400).json({ ok: false, message: 'Invalid productId' });
    if (!description && !descriptionShortRaw) {
      return res.status(400).json({ ok: false, message: 'Description manquante.' });
    }

    const langIds = await resolvePrestaLanguageIds();
    const xmlRaw = await psRequest(`products/${productId}`, { method: 'GET' });
    const xmlObj = parser.parse(xmlRaw);
    const prod = xmlObj?.prestashop?.product;
    if (!prod) return res.status(400).json({ ok: false, message: 'Invalid product payload' });
    sanitizePrestaProductForUpdate(prod);

    const descriptionShort = descriptionShortRaw || (description ? description.slice(0, 800) : '');
    if (description) prod.description = localizedFieldAllHtml(description, langIds);
    if (descriptionShort) prod.description_short = localizedFieldAllHtml(descriptionShort, langIds);

    const xmlBody = buildPrestaXml(xmlObj);
    await psRequest(`products/${productId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/xml' },
      body: xmlBody,
    });

    res.json({ ok: true, productId });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

app.post('/api/prestashop/update-designation', async (req, res) => {
  try {
    const productId = Math.max(0, Number(req.body?.productId || 0));
    const designation = String(req.body?.designation || req.body?.name || '').trim();
    if (!productId) return res.status(400).json({ ok: false, message: 'Invalid productId' });
    if (!designation) return res.status(400).json({ ok: false, message: 'Désignation manquante.' });
    const shopId = PS_SHOP_ID ? String(PS_SHOP_ID).trim() : '';

    const langIds = await resolvePrestaLanguageIds();
    const xmlRaw = await psRequest(`products/${productId}`, { method: 'GET', query: shopId ? { id_shop: shopId } : {} });
    const xmlObj = parser.parse(xmlRaw);
    const prod = xmlObj?.prestashop?.product;
    if (!prod) return res.status(400).json({ ok: false, message: 'Invalid product payload' });
    sanitizePrestaProductForUpdate(prod);

    const nextName = designation;
    const nextRewrite = slugify(nextName);
    prod.id = xmlText(String(productId));
    prod.name = localizedFieldAll(nextName, langIds);
    prod.link_rewrite = localizedFieldAll(nextRewrite, langIds);
    if (shopId) prod.id_shop_default = xmlText(shopId);

    const xmlBody = buildPrestaXml(xmlObj);
    await psRequest(`products/${productId}`, {
      method: 'PUT',
      query: shopId ? { id_shop: shopId } : {},
      headers: { 'Content-Type': 'application/xml' },
      body: xmlBody,
    });

    res.json({
      ok: true,
      source: 'prestashop',
      status: 200,
      details: 'Désignation mise à jour sur PrestaShop.',
      message: 'Désignation synchronisée avec succès.',
      productId,
      designation: nextName,
      linkRewrite: nextRewrite,
      shopId: shopId || null,
    });
  } catch (error) {
    const normalized = normalizePrestaError(error, 'Synchronisation désignation échouée.');
    res.status(Number(normalized.status || 500)).json({
      ok: false,
      source: normalized.source,
      status: normalized.status,
      details: normalized.details,
      message: normalized.message,
      request: normalized.request,
    });
  }
});

app.post('/api/prestashop/update-category', async (req, res) => {
  try {
    const productId = Math.max(0, Number(req.body?.productId || 0));
    const categoryId = Math.max(0, Number(req.body?.categoryId || 0));
    if (!productId || !categoryId) return res.status(400).json({ ok: false, message: 'Invalid product/category id' });
    const shopId = PS_SHOP_ID ? String(PS_SHOP_ID).trim() : '';

    const xmlRaw = await psRequest(`products/${productId}`, { method: 'GET', query: shopId ? { id_shop: shopId } : {} });
    const xmlObj = parser.parse(xmlRaw);
    const prod = xmlObj?.prestashop?.product;
    if (!prod) return res.status(400).json({ ok: false, message: 'Invalid product payload' });
    sanitizePrestaProductForUpdate(prod);

    const priceRaw = readXmlText(prod.price);
    const priceNum = Number.isFinite(parseNumber(priceRaw)) ? parseNumber(priceRaw) : 0;
    prod.price = xmlText(formatPrestaPrice(priceNum));
    if (prod.unit_price !== undefined) {
      prod.unit_price = xmlText(formatPrestaPrice(priceNum));
    }

    prod.id = xmlText(String(productId));
    prod.id_category_default = xmlText(String(categoryId));
    if (!prod.associations) prod.associations = {};
    prod.associations.categories = { category: [{ id: xmlText(String(categoryId)) }] };
    if (shopId) prod.id_shop_default = xmlText(shopId);

    const xmlBody = buildPrestaXml(xmlObj);
    await psRequest(`products/${productId}`, {
      method: 'PUT',
      query: shopId ? { id_shop: shopId } : {},
      headers: { 'Content-Type': 'application/xml' },
      body: xmlBody,
    });

    res.json({ ok: true, productId, categoryId, shopId: shopId || null });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

// --- Gestion des catégories PrestaShop (afficher/masquer, supprimer) ---------------------
// Racine (1) et Accueil (2) sont protégées : PrestaShop en a besoin pour fonctionner.
const PS_PROTECTED_CATEGORY_IDS = new Set([1, 2]);

async function readPrestaCategoryXml(categoryId) {
  const xmlRaw = await psRequest(`categories/${categoryId}`, { method: 'GET' });
  const xmlObj = parser.parse(xmlRaw);
  const cat = xmlObj?.prestashop?.category;
  if (!cat) throw Object.assign(new Error('Catégorie introuvable.'), { status: 404 });
  return { xmlObj, cat };
}

function countPrestaCategoryProducts(cat) {
  const node = cat?.associations?.products?.product;
  if (!node) return 0;
  return toArray(node).length;
}

async function countPrestaSubcategories(categoryId) {
  const data = await psGet('categories', {
    output_format: 'JSON',
    display: '[id]',
    'filter[id_parent]': `[${categoryId}]`,
    limit: '0,1',
  });
  return toArray(data?.prestashop?.categories?.category || data?.categories || []).length;
}

function invalidatePrestaCategoryCaches() {
  try {
    for (const key of [...responseCache.keys()]) {
      if (String(key).includes('ps/categories')) responseCache.delete(key);
    }
  } catch {}
}

app.post('/api/prestashop/category-active', async (req, res) => {
  try {
    const categoryId = Math.max(0, Number(req.body?.categoryId || 0));
    const active = req.body?.active !== undefined ? !!req.body.active : true;
    if (!categoryId) return res.status(400).json({ ok: false, message: 'Catégorie invalide.' });
    if (PS_PROTECTED_CATEGORY_IDS.has(categoryId)) {
      return res.status(400).json({ ok: false, message: 'Les catégories Racine et Accueil ne peuvent pas être masquées.' });
    }
    const { xmlObj, cat } = await readPrestaCategoryXml(categoryId);
    // Champs calculés / en lecture seule côté webservice.
    delete cat.level_depth;
    delete cat.nb_products_recursive;
    delete cat.date_add;
    delete cat.date_upd;
    delete cat.associations;
    cat.id = xmlText(String(categoryId));
    cat.active = xmlText(active ? '1' : '0');
    await psRequest(`categories/${categoryId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/xml' },
      body: buildPrestaXml(xmlObj),
    });
    invalidatePrestaCategoryCaches();
    res.json({ ok: true, categoryId, active });
  } catch (error) {
    res.status(Number(error?.status || 500)).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

app.post('/api/prestashop/delete-category', async (req, res) => {
  try {
    const categoryId = Math.max(0, Number(req.body?.categoryId || 0));
    if (!categoryId) return res.status(400).json({ ok: false, message: 'Catégorie invalide.' });
    if (PS_PROTECTED_CATEGORY_IDS.has(categoryId)) {
      return res.status(400).json({ ok: false, message: 'Les catégories Racine et Accueil ne peuvent pas être supprimées.' });
    }
    // Vérifications côté serveur, sur l'état réel de PrestaShop (pas sur le cache de l'interface) :
    // PrestaShop supprime aussi les sous-catégories et déplace les produits, on refuse donc
    // toute suppression qui ne porte pas sur une catégorie vide.
    const { cat } = await readPrestaCategoryXml(categoryId);
    const products = countPrestaCategoryProducts(cat);
    if (products > 0) {
      return res.status(409).json({ ok: false, message: `Catégorie non vide : ${products} produit(s) y sont encore associés. Déplacez-les d'abord.` });
    }
    const children = await countPrestaSubcategories(categoryId);
    if (children > 0) {
      return res.status(409).json({ ok: false, message: 'Cette catégorie contient des sous-catégories : supprimez-les ou déplacez-les d\'abord.' });
    }
    await psRequest(`categories/${categoryId}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/xml' },
      body: '<?xml version="1.0" encoding="UTF-8"?><prestashop/>',
    });
    invalidatePrestaCategoryCaches();
    res.json({ ok: true, categoryId });
  } catch (error) {
    res.status(Number(error?.status || 500)).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

app.get('/api/prestashop/product-text', async (req, res) => {
  try {
    const productId = Math.max(0, Number(req.query?.productId || 0));
    if (!productId) return res.status(400).json({ ok: false, message: 'Invalid productId' });
    const data = await psGet('products', {
      output_format: 'JSON',
      display: '[id,description,description_short]',
      'filter[id]': `[${productId}]`,
      limit: '0,1',
    });
    const row = toArray(data?.prestashop?.products?.product || data?.products || [])[0] || null;
    if (!row) return res.status(404).json({ ok: false, message: 'Produit introuvable.' });
    const description = readLocalizedValue(row?.description || '');
    const descriptionShort = readLocalizedValue(row?.description_short || '');
    res.json({ ok: true, productId, description, descriptionShort });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

// Caractéristiques boutique d'un produit (« Soutien : Ferme », « Garantie : 5 ans »…), dans l'ordre
// de la fiche : utilisées par les étiquettes 7 × 20 cm. Noms et valeurs en cache (listes complètes).
app.get('/api/prestashop/product-label-features', async (req, res) => {
  try {
    const productId = Math.max(0, Number(req.query?.productId || 0));
    if (!productId) return res.status(400).json({ ok: false, message: 'Invalid productId' });
    const [product, names, values] = await Promise.all([
      cachedFetch({
        key: makeCacheKey('ps/product-label-features', String(productId)),
        fetcher: async () => {
          const data = await psGet('products', { output_format: 'JSON', display: 'full', 'filter[id]': `[${productId}]`, limit: '0,1' });
          return toArray(data?.prestashop?.products?.product || data?.products || [])[0] || null;
        },
      }),
      cachedFetch({
        key: makeCacheKey('ps/label-feature-names', 'all'),
        fetcher: async () => {
          const data = await psGet('product_features', { output_format: 'JSON', display: '[id,name,position]', limit: '0,5000' });
          return toArray(data?.prestashop?.product_features?.product_feature || data?.product_features || []);
        },
      }),
      cachedFetch({
        key: makeCacheKey('ps/label-feature-values', 'all'),
        fetcher: async () => {
          const data = await psGet('product_feature_values', { output_format: 'JSON', display: '[id,id_feature,value]', limit: '0,50000' });
          return toArray(data?.prestashop?.product_feature_values?.product_feature_value || data?.product_feature_values || []);
        },
      }),
    ]);
    if (!product) return res.status(404).json({ ok: false, message: 'Produit introuvable.' });
    const nameById = new Map((names || []).map((f) => [String(f.id), { name: readLocalizedValue(f.name), position: Number(f.position) || 0 }]));
    const valueById = new Map((values || []).map((v) => [String(v.id), readLocalizedValue(v.value)]));
    const links = toArray(product?.associations?.product_features?.product_feature || product?.associations?.product_features || []);
    const features = links
      .map((l) => ({ feature: nameById.get(String(l.id)), value: String(valueById.get(String(l.id_feature_value)) || '').trim() }))
      .filter((f) => f.feature?.name && f.value)
      .sort((a, b) => a.feature.position - b.feature.position)
      .map((f) => ({ name: String(f.feature.name).trim(), value: f.value }));
    const descriptionShort = String(readLocalizedValue(product?.description_short || '')).replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
    res.json({ ok: true, productId, features, descriptionShort });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

app.post('/api/prestashop/update-publication', async (req, res) => {
  try {
    const productId = Math.max(0, Number(req.body?.productId || 0));
    const publish = req.body?.publish !== undefined ? !!req.body.publish : true;
    if (!productId) return res.status(400).json({ ok: false, message: 'Invalid productId' });
    const shopId = PS_SHOP_ID ? String(PS_SHOP_ID).trim() : '';

    const xmlRaw = await psRequest(`products/${productId}`, { method: 'GET', query: shopId ? { id_shop: shopId } : {} });
    const xmlObj = parser.parse(xmlRaw);
    const prod = xmlObj?.prestashop?.product;
    if (!prod) return res.status(400).json({ ok: false, message: 'Invalid product payload' });
    sanitizePrestaProductForUpdate(prod);

    const priceRaw = readXmlText(prod.price);
    const priceNum = Number.isFinite(parseNumber(priceRaw)) ? parseNumber(priceRaw) : 0;
    prod.price = xmlText(formatPrestaPrice(priceNum));
    if (prod.unit_price !== undefined) {
      prod.unit_price = xmlText(formatPrestaPrice(priceNum));
    }

    prod.id = xmlText(String(productId));
    prod.active = xmlText(publish ? '1' : '0');
    // Dépublier = désactiver uniquement, pour qu'une réactivation dans le back-office suffise.
    prod.available_for_order = xmlText('1');
    prod.show_price = xmlText('1');
    prod.visibility = xmlText('both');
    if (shopId) prod.id_shop_default = xmlText(shopId);

    const xmlBody = buildPrestaXml(xmlObj);
    await psRequest(`products/${productId}`, {
      method: 'PUT',
      query: shopId ? { id_shop: shopId } : {},
      headers: { 'Content-Type': 'application/xml' },
      body: xmlBody,
    });

    res.json({ ok: true, productId, publish, shopId: shopId || null });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

app.post('/api/prestashop/delete-product', async (req, res) => {
  try {
    const productId = Math.max(0, Number(req.body?.productId || 0));
    if (!productId) return res.status(400).json({ ok: false, message: 'Invalid productId' });
    const shopId = PS_SHOP_ID ? String(PS_SHOP_ID).trim() : '';
    const xmlBody = '<?xml version="1.0" encoding="UTF-8"?><prestashop/>';

    await psRequest(`products/${productId}`, {
      method: 'DELETE',
      query: shopId ? { id_shop: shopId } : {},
      headers: { 'Content-Type': 'application/xml' },
      body: xmlBody,
    });

    try {
      deleteOfflinePayload(`presta/product-gallery/${productId}`);
      responseCache.delete(makeCacheKey('ps/product-gallery', String(productId)));
    } catch {}

    res.json({ ok: true, productId, shopId: shopId || null });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

app.post('/api/prestashop/image/:productId', (req, res) => {
  const handler = upload.any();
  handler(req, res, async (err) => {
    if (err) {
      return res.status(400).json({ ok: false, source: 'prestashop', message: err.message });
    }
    try {
      const productId = Math.max(0, Number(req.params.productId || 0));
      if (!productId) return res.status(400).json({ ok: false, message: 'Invalid productId' });

      const filesRaw = Array.isArray(req.files) ? req.files : (req.file ? [req.file] : []);
      const files = filesRaw.map(f => ({
        buffer: f.buffer,
        mimetype: f.mimetype,
        originalname: f.originalname,
        size: f.size,
      }));

      if (!files.length) {
        const base64 = req.body?.imageBase64 || req.body?.image || '';
        const parsed = parseBase64ImagePayload(base64);
        if (parsed?.buffer) {
          files.push({
            buffer: parsed.buffer,
            mimetype: parsed.mimeType || 'image/jpeg',
            originalname: 'upload.jpg',
            size: parsed.buffer.length,
          });
        }
      }

      if (!files.length) {
        return res.status(400).json({ ok: false, message: 'No image payload received' });
      }

      // Drag&drop can sometimes submit the same binary twice; keep one copy only.
      const dedupeMap = new Map();
      for (const file of files) {
        const buf = Buffer.isBuffer(file?.buffer) ? file.buffer : Buffer.from(file?.buffer || []);
        const digest = createHash('sha1').update(buf).digest('hex');
        const key = `${String(file?.mimetype || '').toLowerCase()}|${buf.length}|${digest}`;
        if (!dedupeMap.has(key)) {
          dedupeMap.set(key, {
            ...file,
            buffer: buf,
            size: Number(file?.size || buf.length || 0),
          });
        }
      }
      const uniqueFiles = [...dedupeMap.values()];
      const duplicateFilesRemoved = Math.max(0, files.length - uniqueFiles.length);
      if (!uniqueFiles.length) {
        return res.status(400).json({ ok: false, message: 'No valid image payload received' });
      }

      const results = [];
      for (const file of uniqueFiles) {
        try {
          if (!String(file.mimetype || '').startsWith('image/')) {
            throw new Error(`Unsupported mime type: ${file.mimetype || 'unknown'}`);
          }
          const uploaded = await uploadPrestaProductImage(productId, file);
          const imageId = uploaded.imageId;
          if (imageId) {
            try {
              const cached = await fetchAndCachePrestaImage(productId, imageId, OFFLINE_IMAGE_TIMEOUT_MS);
              saveOfflinePayload(`presta/image/${productId}/${imageId}`, {
                path: cached.path,
                contentType: cached.contentType,
                productId: String(productId),
                imageId: String(imageId),
              });
            } catch {}
          }
          results.push({
            ok: true,
            imageId: imageId || null,
            filename: file.originalname || 'image',
            size: file.size || 0,
            contentType: file.mimetype || 'image/jpeg',
          });
        } catch (uploadError) {
          results.push({
            ok: false,
            error: uploadError.message,
            filename: file.originalname || 'image',
            size: file.size || 0,
            contentType: file.mimetype || 'image/jpeg',
          });
        }
      }

      deleteOfflinePayload(`presta/product-gallery/${productId}`);
      responseCache.delete(makeCacheKey('ps/product-gallery', String(productId)));

      const successCount = results.filter(r => r.ok).length;
      const ok = successCount > 0;
      const failMessages = results.filter(r => !r.ok).map(r => r.error).filter(Boolean);
      const message = ok
        ? (failMessages.length ? `Upload partiel: ${failMessages[0]}` : '')
        : (failMessages[0] || 'Upload PrestaShop échoué.');
      return res.status(ok ? 200 : 502).json({
        ok,
        productId,
        uploaded: successCount,
        count: results.length,
        receivedCount: files.length,
        duplicateFilesRemoved,
        message,
        results,
      });
    } catch (error) {
      return res.status(500).json({ ok: false, source: 'prestashop', message: error.message });
    }
  });
});

app.delete('/api/prestashop/image/:productId/:imageId', async (req, res) => {
  try {
    const productId = Math.max(0, Number(req.params.productId || 0));
    const imageId = Math.max(0, Number(req.params.imageId || 0));
    if (!productId || !imageId) {
      return res.status(400).json({ ok: false, message: 'Invalid productId/imageId' });
    }
    const shopId = PS_SHOP_ID ? String(PS_SHOP_ID).trim() : '';
    const xmlBody = '<?xml version="1.0" encoding="UTF-8"?><prestashop/>';
    let logicalSuccess = false;
    let logicalMessage = '';
    try {
      await psRequest(`images/products/${productId}/${imageId}`, {
        method: 'DELETE',
        query: shopId ? { id_shop: shopId } : {},
        headers: { 'Content-Type': 'application/xml' },
        body: xmlBody,
      });
      logicalSuccess = true;
      logicalMessage = 'Image supprimée sur PrestaShop.';
    } catch (error) {
      if (isPrestaMissingImageError(error)) {
        logicalSuccess = true;
        logicalMessage = 'Image déjà absente sur PrestaShop (succès logique).';
      } else {
        throw error;
      }
    }

    try {
      deleteOfflinePayload(`presta/image/${productId}/${imageId}`);
      deleteOfflinePayload(`presta/product-gallery/${productId}`);
      responseCache.delete(makeCacheKey('ps/product-gallery', String(productId)));
      ['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif'].forEach((ext) => {
        try {
          const fp = imageFilePath(productId, imageId, ext === 'jpeg' ? 'jpg' : ext);
          if (fs.existsSync(fp)) fs.unlinkSync(fp);
        } catch {}
      });
    } catch {}

    res.json({
      ok: !!logicalSuccess,
      source: 'prestashop',
      status: 200,
      details: logicalMessage,
      message: logicalMessage,
      productId,
      imageId,
      shopId: shopId || null,
      alreadyMissing: logicalMessage.toLowerCase().includes('déjà absente'),
    });
  } catch (error) {
    const normalized = normalizePrestaError(error, 'Suppression image impossible.');
    res.status(Number(normalized.status || 500)).json({
      ok: false,
      source: normalized.source,
      status: normalized.status,
      details: normalized.details,
      message: normalized.message,
      request: normalized.request,
    });
  }
});

app.get('/api/prestashop/image/:productId/:imageId', async (req, res) => {
  try {
    const { productId, imageId } = req.params;
    const offlineKey = `presta/image/${productId}/${imageId}`;
    const cachedMeta = readOfflinePayload(offlineKey, 0)?.value;
    if (cachedMeta?.path && fs.existsSync(cachedMeta.path)) {
      const buf = fs.readFileSync(cachedMeta.path);
      res.setHeader('Content-Type', cachedMeta.contentType || 'image/jpeg');
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.setHeader('X-Image-Source', 'offline-cache');
      return res.send(buf);
    }

    const fetched = await fetchAndCachePrestaImage(productId, imageId);
    const buf = fetched.buffer;
    const ct = fetched.contentType;
    saveOfflinePayload(offlineKey, {
      path: fetched.path,
      contentType: ct,
      productId: String(productId),
      imageId: String(imageId),
    });
    res.setHeader('Content-Type', ct);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.setHeader('X-Image-Source', 'live');
    res.send(buf);
  } catch (error) {
    const { productId, imageId } = req.params;
    const offlineKey = `presta/image/${productId}/${imageId}`;
    const cachedMeta = readOfflinePayload(offlineKey, 0)?.value;
    if (cachedMeta?.path && fs.existsSync(cachedMeta.path)) {
      const buf = fs.readFileSync(cachedMeta.path);
      res.setHeader('Content-Type', cachedMeta.contentType || 'image/jpeg');
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.setHeader('X-Image-Source', 'offline-cache-error-fallback');
      return res.send(buf);
    }
    res.status(500).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

app.get('/api/prestashop/product-gallery/:productId', async (req, res) => {
  try {
    const productId = Math.max(0, Number(req.params.productId || 0));
    if (!productId) return res.status(400).json({ ok: false, message: 'Invalid productId' });

    const skipCache = req.query.nocache === '1';
    const cacheKey = makeCacheKey('ps/product-gallery', String(productId));
    const offlineKey = `presta/product-gallery/${productId}`;
    const result = await fetchWithOffline({
      runtimeCacheKey: cacheKey,
      offlineKey,
      ttlMs: CACHE_TTL_MS,
      skipCache,
      fetcher: async () => {
        const imageIds = new Set();
        const addImageId = v => {
          const n = Number(v || 0);
          if (Number.isFinite(n) && n > 0) imageIds.add(n);
        };
        const productRes = await psGet('products', {
          output_format: 'JSON',
          display: 'full',
          'filter[id]': `[${productId}]`,
          limit: '0,1',
        });
        const product = toArray(productRes?.prestashop?.products?.product || productRes?.products || [])[0] || {};
        addImageId(product?.id_default_image);
        const productImgsRaw = product?.associations?.images?.image;
        const productImgs = Array.isArray(productImgsRaw) ? productImgsRaw : (productImgsRaw ? [productImgsRaw] : []);
        productImgs.forEach(x => addImageId(x?.id || x));

        try {
          const combRes = await psGet('combinations', {
            output_format: 'JSON',
            display: 'full',
            'filter[id_product]': `[${productId}]`,
            limit: '0,500',
          });
          const combinations = toArray(combRes?.prestashop?.combinations?.combination || combRes?.combinations || []);
          combinations.forEach(c => {
            addImageId(c?.id_image);
            const imgsRaw = c?.associations?.images?.image;
            const imgs = Array.isArray(imgsRaw) ? imgsRaw : (imgsRaw ? [imgsRaw] : []);
            imgs.forEach(x => addImageId(x?.id || x));
          });
        } catch {
          // combination gallery can be unavailable depending on API permissions/schema
        }

        // Fallback: read product image index directly from Presta image endpoint.
        // Some shops do not expose all image IDs via products/combinations associations.
        try {
          if (!PS_API_KEY) throw new Error('PS_API_KEY is missing');
          const auth = Buffer.from(`${PS_API_KEY}:`).toString('base64');
          const indexUrl = `${PS_BASE_URL}/images/products/${encodeURIComponent(productId)}`;
          const idxResp = await fetch(indexUrl, {
            headers: { Authorization: `Basic ${auth}` },
          });
          if (idxResp.ok) {
            const idxText = await idxResp.text();
            // Match common patterns: id="123", <id>123</id>, /products/{pid}/{id}
            const patterns = [
              /id\s*=\s*["'](\d+)["']/gi,
              /<id>\s*(\d+)\s*<\/id>/gi,
              new RegExp(`/products/${productId}/(\\d+)`, 'gi'),
            ];
            patterns.forEach(rx => {
              let m = rx.exec(idxText);
              while (m) {
                addImageId(m[1]);
                m = rx.exec(idxText);
              }
            });
          }
        } catch {
          // keep best-effort behavior
        }

        const sortedRaw = [...imageIds].sort((a, b) => a - b);
        // Some Presta responses can echo the product ID in image slots.
        // If we already have other image IDs, ignore this noisy candidate.
        const sorted = sortedRaw.length > 1
          ? sortedRaw.filter((id) => Number(id) !== Number(productId))
          : sortedRaw;

        return {
          productId,
          imageIds: sorted,
        };
      },
    });

    const payload = result.value || { productId, imageIds: [] };
    const rows = (payload.imageIds || []).map(id => ({
      id,
      src: `/api/prestashop/image/${productId}/${id}`,
    }));
    res.json({
      ok: true,
      productId,
      count: rows.length,
      rows,
      fromOffline: result.fromOffline,
      offlineUpdatedAt: result.offlineUpdatedAt || null,
    });
  } catch (error) {
    const normalized = normalizePrestaError(error, 'Lecture galerie PrestaShop impossible.');
    res.status(Number(normalized.status || 500)).json({
      ok: false,
      source: normalized.source,
      status: normalized.status,
      details: normalized.details,
      message: normalized.message,
      request: normalized.request,
    });
  }
});

app.get('/api/prestashop/product-cover/:productId', async (req, res) => {
  try {
    const productId = Math.max(0, Number(req.params.productId || 0));
    if (!productId) return res.status(400).json({ ok: false, message: 'Invalid productId' });

    const skipCache = req.query.nocache === '1';
    const cacheKey = makeCacheKey('ps/product-gallery', String(productId));
    const offlineKey = `presta/product-gallery/${productId}`;
    const result = await fetchWithOffline({
      runtimeCacheKey: cacheKey,
      offlineKey,
      ttlMs: CACHE_TTL_MS,
      skipCache,
      fetcher: async () => {
        const imageIds = new Set();
        const addImageId = v => {
          const n = Number(v || 0);
          if (Number.isFinite(n) && n > 0) imageIds.add(n);
        };
        const productRes = await psGet('products', {
          output_format: 'JSON',
          display: 'full',
          'filter[id]': `[${productId}]`,
          limit: '0,1',
        });
        const product = toArray(productRes?.prestashop?.products?.product || productRes?.products || [])[0] || {};
        addImageId(product?.id_default_image);
        const productImgsRaw = product?.associations?.images?.image;
        const productImgs = Array.isArray(productImgsRaw) ? productImgsRaw : (productImgsRaw ? [productImgsRaw] : []);
        productImgs.forEach(x => addImageId(x?.id || x));

        try {
          const combRes = await psGet('combinations', {
            output_format: 'JSON',
            display: 'full',
            'filter[id_product]': `[${productId}]`,
            limit: '0,500',
          });
          const combinations = toArray(combRes?.prestashop?.combinations?.combination || combRes?.combinations || []);
          combinations.forEach(c => {
            addImageId(c?.id_image);
            const imgsRaw = c?.associations?.images?.image;
            const imgs = Array.isArray(imgsRaw) ? imgsRaw : (imgsRaw ? [imgsRaw] : []);
            imgs.forEach(x => addImageId(x?.id || x));
          });
        } catch {
          // combination gallery can be unavailable depending on API permissions/schema
        }

        try {
          if (!PS_API_KEY) throw new Error('PS_API_KEY is missing');
          const auth = Buffer.from(`${PS_API_KEY}:`).toString('base64');
          const indexUrl = `${PS_BASE_URL}/images/products/${encodeURIComponent(productId)}`;
          const idxResp = await fetch(indexUrl, {
            headers: { Authorization: `Basic ${auth}` },
          });
          if (idxResp.ok) {
            const idxText = await idxResp.text();
            const patterns = [
              /id\s*=\s*["'](\d+)["']/gi,
              /<id>\s*(\d+)\s*<\/id>/gi,
              new RegExp(`/products/${productId}/(\\d+)`, 'gi'),
            ];
            patterns.forEach(rx => {
              let m = rx.exec(idxText);
              while (m) {
                addImageId(m[1]);
                m = rx.exec(idxText);
              }
            });
          }
        } catch {
          // keep best-effort behavior
        }

        const sortedRaw = [...imageIds].sort((a, b) => a - b);
        const sorted = sortedRaw.length > 1
          ? sortedRaw.filter((id) => Number(id) !== Number(productId))
          : sortedRaw;

        return {
          productId,
          imageIds: sorted,
        };
      },
    });

    const payload = result.value || { productId, imageIds: [] };
    const coverId = Number((payload.imageIds || [])[0] || 0);
    if (!coverId) {
      return res.status(404).json({ ok: false, message: 'No PrestaShop cover image found', productId });
    }

    return res.redirect(302, `/api/prestashop/image/${productId}/${coverId}`);
  } catch (error) {
    const normalized = normalizePrestaError(error, 'Lecture visuel PrestaShop impossible.');
    res.status(Number(normalized.status || 500)).json({
      ok: false,
      source: normalized.source,
      status: normalized.status,
      details: normalized.details,
      message: normalized.message,
      request: normalized.request,
    });
  }
});

app.get('/api/prestashop/webservice-capabilities', async (_req, res) => {
  try {
    const rootRaw = await psRequest('', { method: 'GET' });
    const parsed = parser.parse(String(rootRaw || '').trim() || '<prestashop/>');
    const resources = toArray(parsed?.prestashop?.api?.children?.api || parsed?.api || []);
    const normalizeResource = (entry) => {
      const obj = entry && typeof entry === 'object' ? entry : {};
      const href = String(obj?.['@_xlink:href'] || obj?.['@_href'] || obj?.href || '').trim();
      const name = String(obj?.['@_name'] || obj?.name || (href.split('/').pop() || '')).trim().toLowerCase();
      const asBool = (value) => ['1', 'true', 'yes', 'on'].includes(String(value || '').trim().toLowerCase());
      const permissions = {
        get: asBool(obj?.['@_get'] ?? obj?.get ?? obj?.['@_can_get']),
        post: asBool(obj?.['@_post'] ?? obj?.post ?? obj?.['@_can_post']),
        put: asBool(obj?.['@_put'] ?? obj?.put ?? obj?.['@_can_put']),
        delete: asBool(obj?.['@_delete'] ?? obj?.delete ?? obj?.['@_can_delete']),
        head: asBool(obj?.['@_head'] ?? obj?.head ?? obj?.['@_can_head']),
      };
      return {
        name,
        href,
        permissions,
      };
    };
    const normalizedResources = resources.map(normalizeResource).filter((x) => x.name || x.href);
    const focusNames = new Set(['products', 'images']);
    const focus = normalizedResources.filter((x) => focusNames.has(String(x.name || '').toLowerCase()));
    res.json({
      ok: true,
      source: 'prestashop',
      status: 200,
      message: 'Diagnostic Webservice PrestaShop.',
      baseUrl: PS_BASE_URL,
      resources: normalizedResources.length,
      focus,
      rows: normalizedResources,
    });
  } catch (error) {
    const normalized = normalizePrestaError(error, 'Diagnostic Webservice PrestaShop impossible.');
    res.status(Number(normalized.status || 500)).json({
      ok: false,
      source: normalized.source,
      status: normalized.status,
      details: normalized.details,
      message: normalized.message,
      request: normalized.request,
    });
  }
});

app.get('/api/prestashop/orders', async (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit || 5000), 50000);
    const skipCache = req.query.nocache === '1';
    const cacheKey = makeCacheKey('ps/orders', req.originalUrl);
    const orders = await cachedFetch({
      key: cacheKey,
      ttlMs: CACHE_TTL_SHORT_MS,
      skipCache,
      fetcher: async () => {
        const data = await psGet('orders', {
          output_format: 'JSON',
          display: 'full',
          limit: `0,${limit}`,
          sort: '[id_DESC]',
        });
        return toArray(data?.prestashop?.orders?.order || data?.orders || []);
      },
    });
    res.json({ ok: true, count: orders.length, rows: orders });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

app.get('/api/prestashop/sales-summary', async (req, res) => {
  const from = String(req.query.from || '');
  const to = String(req.query.to || '');
  if (![from, to].every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))) return res.status(400).json({ ok: false, message: 'Période invalide' });
  try {
    const orders = await cachedFetch({
      key: makeCacheKey('ps/orders-summary', 'all'),
      ttlMs: CACHE_TTL_SHORT_MS,
      skipCache: req.query.nocache === '1',
      fetcher: async () => {
        const data = await psGet('orders', { output_format: 'JSON', display: 'full', limit: '0,50000', sort: '[id_DESC]' });
        return toArray(data?.prestashop?.orders?.order || data?.orders || []);
      },
    });
    res.json({ ok: true, ...summarizeWebOrders(orders, { from, to, shopId: PS_SHOP_ID }) });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

app.get('/api/prestashop/sales-monthly', async (req, res) => {
  try {
    const months = Math.max(1, Math.min(Number(req.query.months || SALES_MONTHS_DEFAULT), 60));
    const limit = Math.min(Number(req.query.limit || 50000), 100000);
    const skipCache = req.query.nocache === '1';
    const cacheKey = makeCacheKey('ps/sales-monthly', `${req.originalUrl}|limit=${limit}`);
    const offlineKey = `presta/sales-monthly?months=${months}&limit=${limit}`;
    const result = await fetchWithOffline({
      runtimeCacheKey: cacheKey,
      offlineKey,
      ttlMs: CACHE_TTL_SHORT_MS,
      skipCache,
      fetcher: async () => {
        const data = await psGet('orders', {
          output_format: 'JSON',
          display: 'full',
          limit: `0,${limit}`,
          sort: '[id_DESC]',
        });
        const orders = toArray(data?.prestashop?.orders?.order || data?.orders || []);
        const now = new Date();
        const minDate = new Date(now.getFullYear(), now.getMonth() - (months - 1), 1);
        const map = new Map();

        orders.forEach(o => {
          const d = new Date(o?.date_add || o?.date_upd || '');
          if (Number.isNaN(d.getTime()) || d < minDate) return;
          if (String(o?.valid || '0') !== '1') return;
          if (PS_SHOP_ID && String(o?.id_shop || '').trim() !== PS_SHOP_ID) return;
          const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
          const rows = toArray(o?.associations?.order_rows?.order_row || o?.associations?.order_rows || []);
          const qty = rows.reduce((sum, r) => sum + (Number(r?.product_quantity || r?.quantity || 0) || 0), 0);
          const amountHt = Number(o?.total_paid_tax_excl || o?.total_products || o?.total_paid_tax_incl || o?.total_paid || 0) || 0;
          const cur = map.get(ym) || { qty: 0, amountHt: 0 };
          cur.qty += Math.max(0, qty);
          cur.amountHt += Math.max(0, amountHt);
          map.set(ym, cur);
        });

        return [...map.entries()]
          .sort((a, b) => String(a[0]).localeCompare(String(b[0])))
          .map(([yearMonth, v]) => ({
            yearMonth,
            monthLabel: monthLabelFromYearMonth(yearMonth),
            qty: Number(v?.qty || 0),
            amountHt: Number(v?.amountHt || 0),
          }));
      },
    });
    const rows = result.value || [];
    res.json({ ok: true, months, count: rows.length, rows });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

app.post('/api/prestashop/sales-by-refs', async (req, res) => {
  try {
    const refsRaw = Array.isArray(req.body?.refs) ? req.body.refs : [];
    const refs = [...new Set(refsRaw.map(r => String(r || '').trim().toUpperCase()).filter(Boolean))].slice(0, 20000);
    if (refs.length === 0) return res.json({ ok: true, count: 0, map: {}, amountMap: {} });

    const skipCache = req.query.nocache === '1';
    const cacheKey = makeCacheKey('ps/sales-by-refs', toStableKey(refs));
    const offlineKey = `presta/sales-by-refs?refs=${toStableKey(refs)}`;
    const result = await fetchWithOffline({
      runtimeCacheKey: cacheKey,
      offlineKey,
      ttlMs: CACHE_TTL_SHORT_MS,
      skipCache,
      fetcher: async () => {
        const resultMap = {};
        const amountMap = {};
        const chunkSize = 250; // avoid overly long query strings to Presta
        for (let offset = 0; offset < refs.length; offset += chunkSize) {
          const chunk = refs.slice(offset, offset + chunkSize);
          const filter = `[${chunk.join('|')}]`;
          const data = await psGet('order_details', {
            output_format: 'JSON',
            display: 'full',
            'filter[product_reference]': filter,
            limit: '0,50000',
          });
          const rows = toArray(data?.prestashop?.order_details?.order_detail || data?.order_details || []);
          rows.forEach(r => {
            const ref = String(r.product_reference || '').trim().toUpperCase();
            if (!ref) return;
            const qty = Number(r.product_quantity || r.quantity || 0) || 0;
            const amountHt =
              Number(r.total_price_tax_excl || 0) ||
              (Number(r.unit_price_tax_excl || r.product_price || 0) * qty) ||
              Number(r.total_price_tax_incl || 0) ||
              0;
            resultMap[ref] = (resultMap[ref] || 0) + qty;
            amountMap[ref] = (amountMap[ref] || 0) + amountHt;
          });
        }
        return { map: resultMap, amountMap };
      },
    });
    const map = result?.value?.map || {};
    const amountMap = result?.value?.amountMap || {};

    res.json({ ok: true, count: Object.keys(map).length, map, amountMap });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

app.post('/api/prestashop/update-prices', async (req, res) => {
  try {
    const shopId = PS_SHOP_ID ? String(PS_SHOP_ID).trim() : '';
    const parsePublishedFlag = (value) => {
      const raw = String(value ?? '').trim().toLowerCase();
      if (!raw) return null;
      if (['1', 'true', 'vrai', 'oui', 'yes', 'y'].includes(raw)) return true;
      if (['0', 'false', 'faux', 'non', 'no', 'n'].includes(raw)) return false;
      const n = Number(raw.replace(',', '.'));
      return Number.isFinite(n) ? n > 0 : null;
    };
    const itemsRaw = Array.isArray(req.body?.items) ? req.body.items : [];
    const items = itemsRaw
      .map(it => ({
        productId: Number(it?.productId || 0),
        combinationId: Number(it?.combinationId || 0),
        targetTtc: Number(it?.targetTtc || 0),
        targetHt: Number(it?.targetHt || 0),
        taxRate: normalizeTaxRate(it?.taxRate || 0),
      }))
      .filter(it => it.productId > 0 && (it.targetHt > 0 || it.targetTtc > 0));
    if (!items.length) return res.status(400).json({ ok: false, message: 'No valid items to update' });
    const missingTaxItems = items.filter((it) => !(Number(it?.taxRate || 0) > 0));
    if (missingTaxItems.length > 0) {
      const sample = missingTaxItems
        .slice(0, 6)
        .map((it) => `${it.productId}${it.combinationId > 0 ? `/${it.combinationId}` : ''}`)
        .join(', ');
      return res.status(400).json({
        ok: false,
        source: 'prestashop',
        message: `Taux taxe Sage manquant (0%) pour ${missingTaxItems.length} ligne(s): ${sample}${missingTaxItems.length > 6 ? ', …' : ''}.`,
      });
    }

    const uniqueByKey = new Map();
    items.forEach(it => {
      const key = `${it.productId}:${it.combinationId || 0}`;
      uniqueByKey.set(key, it);
    });
    const uniqueItems = [...uniqueByKey.values()];
    const touchedVariantProductIds = new Set(
      uniqueItems
        .filter((it) => Number(it?.productId || 0) > 0 && Number(it?.combinationId || 0) > 0)
        .map((it) => Number(it.productId || 0))
    );

    const productCtxCache = new Map();
    const taxRateMap = await getPrestaTaxRateMap().catch(() => ({}));
    const fetchProductMeta = async (pid = 0, idShop = '') => {
      const query = {
        output_format: 'JSON',
        display: '[id,price,active,id_tax_rules_group]',
        'filter[id]': `[${pid}]`,
        limit: '0,1',
      };
      if (idShop) query.id_shop = idShop;
      const pJson = await psGet('products', query);
      const pRows = toArray(pJson?.prestashop?.products?.product || pJson?.products || []);
      const pRow = pRows[0] || {};
      const gid = String(pRow?.id_tax_rules_group || '').trim();
      const taxRate = Number(taxRateMap?.[gid] || 0) || 0;
      return {
        gid,
        baseHt: Number(pRow?.price || 0) || 0,
        published: parsePublishedFlag(pRow?.active),
        taxRate: normalizeTaxRate(taxRate),
      };
    };
    const resolveProductCtx = async (productId = 0, { force = false } = {}) => {
      const pid = Number(productId || 0);
      if (!pid) return { baseHt: 0, taxRate: 0, published: null, taxRulesGroupId: 0 };
      if (!force && productCtxCache.has(pid)) return productCtxCache.get(pid);
      const globalMeta = await fetchProductMeta(pid, '');
      const shopMeta = shopId ? await fetchProductMeta(pid, shopId) : null;
      const effectiveMeta = (shopMeta && (shopMeta.gid || shopMeta.baseHt > 0))
        ? shopMeta
        : globalMeta;
      const ctx = {
        baseHt: Number(effectiveMeta?.baseHt || 0) || 0,
        taxRate: normalizeTaxRate(effectiveMeta?.taxRate || 0),
        published: effectiveMeta?.published ?? null,
        taxRulesGroupId: String(effectiveMeta?.gid || '').trim(),
        shopTaxRulesGroupId: String(shopMeta?.gid || '').trim(),
        globalTaxRulesGroupId: String(globalMeta?.gid || '').trim(),
      };
      productCtxCache.set(pid, ctx);
      return ctx;
    };
    const pickTaxRulesGroupIdForWrite = (ctx = {}, fallback = 0) => {
      const candidates = [
        Number(ctx?.shopTaxRulesGroupId || 0),
        Number(ctx?.globalTaxRulesGroupId || 0),
        Number(ctx?.taxRulesGroupId || 0),
        Number(fallback || 0),
      ];
      const match = candidates.find((n) => Number.isFinite(n) && n > 0);
      return Number.isFinite(match) && match > 0 ? Math.round(match) : 0;
    };
    const alignProductTaxRateToSage = async (productId = 0, sageTaxRateRaw = 0) => {
      const pid = Number(productId || 0);
      if (!pid) return { adjusted: false, desiredTaxRate: 0, appliedTaxRate: 0, ctx: await resolveProductCtx(pid) };
      const desiredTaxRate = normalizeTaxRate(sageTaxRateRaw);
      if (!(desiredTaxRate > 0)) {
        throw new Error(`Taux taxe Sage invalide pour le produit ${pid} (0%).`);
      }
      const targetTaxGroupId = resolvePrestaTaxRulesGroupIdFromRate(desiredTaxRate, taxRateMap);
      if (!(targetTaxGroupId > 0)) {
        throw new Error(`Aucun groupe de taxe Presta correspondant au taux Sage ${desiredTaxRate}%`);
      }
      let ctx = await resolveProductCtx(pid);
      const currentTaxRate = normalizeTaxRate(ctx?.taxRate || 0);
      const targetGroupInt = Math.max(1, Number(targetTaxGroupId || 0));
      const shopGroupInt = Number(ctx?.shopTaxRulesGroupId || 0);
      const globalGroupInt = Number(ctx?.globalTaxRulesGroupId || 0);
      const needsRateAdjust = Math.abs(currentTaxRate - desiredTaxRate) > 0.01;
      const needsGroupAdjust = (shopId && shopGroupInt !== targetGroupInt) || globalGroupInt !== targetGroupInt;
      if (!needsRateAdjust && !needsGroupAdjust) {
        return { adjusted: false, desiredTaxRate, appliedTaxRate: currentTaxRate, ctx };
      }

      const applyTaxGroup = async (scopeQuery = {}) => {
        const xmlRaw = await psRequest(`products/${pid}`, { method: 'GET', query: scopeQuery });
        const xmlObj = parser.parse(xmlRaw);
        const prod = xmlObj?.prestashop?.product;
        if (!prod) throw new Error('Produit introuvable pour alignement taxe');
        sanitizePrestaProductForUpdate(prod);
        prod.id = xmlText(String(pid));
        prod.id_tax_rules_group = xmlText(String(targetGroupInt));
        if (shopId) prod.id_shop_default = xmlText(shopId);
        const xmlBody = buildPrestaXml(xmlObj);
        const updateRaw = await psRequest(`products/${pid}`, {
          method: 'PUT',
          query: scopeQuery,
          headers: { 'Content-Type': 'application/xml' },
          body: xmlBody,
        });
        const updateErr = extractPrestaErrors(updateRaw);
        if (updateErr) throw new Error(updateErr);
      };

      await applyTaxGroup({});
      if (shopId) {
        await applyTaxGroup({ id_shop: shopId });
      }

      // Hard check using the same "full product" read path as back-office list/edit APIs.
      const readFullTaxGroup = async (idShop = '') => {
        const fullQuery = {
          output_format: 'JSON',
          display: 'full',
          'filter[id]': `[${pid}]`,
          limit: '0,1',
        };
        if (idShop) fullQuery.id_shop = idShop;
        const fullJson = await psGet('products', fullQuery);
        const fullRows = toArray(fullJson?.prestashop?.products?.product || fullJson?.products || []);
        return Number(fullRows?.[0]?.id_tax_rules_group || 0) || 0;
      };
      const fullGlobalGroup = await readFullTaxGroup('');
      const fullShopGroup = shopId ? await readFullTaxGroup(shopId) : 0;

      ctx = await resolveProductCtx(pid, { force: true });
      const appliedTaxRate = normalizeTaxRate(ctx?.taxRate || 0);
      const finalShopGroup = Number(ctx?.shopTaxRulesGroupId || 0);
      const finalGlobalGroup = Number(ctx?.globalTaxRulesGroupId || 0);
      const hasAtLeastOneFullMatch = fullGlobalGroup === targetGroupInt || (shopId && fullShopGroup === targetGroupInt);
      if (!hasAtLeastOneFullMatch) {
        throw new Error(`Taxe Presta non appliquée (full read global=${fullGlobalGroup || 0}, shop=${fullShopGroup || 0}, attendu=${targetGroupInt})`);
      }
      if ((shopId && finalShopGroup !== targetGroupInt) || finalGlobalGroup !== targetGroupInt) {
        throw new Error(`Groupe taxe Presta ${finalShopGroup || finalGlobalGroup || 0} différent du groupe Sage attendu ${targetGroupInt}`);
      }
      if (Math.abs(appliedTaxRate - desiredTaxRate) > 0.01) {
        throw new Error(`Taux taxe Presta ${appliedTaxRate}% différent du taux Sage ${desiredTaxRate}%`);
      }
      return { adjusted: true, desiredTaxRate, appliedTaxRate, ctx };
    };
    const results = [];
    const parentCleanup = [];

    for (const it of uniqueItems) {
      try {
        const taxSync = await alignProductTaxRateToSage(it.productId, it.taxRate);
        const productCtx = taxSync?.ctx || await resolveProductCtx(it.productId);
        const appliedTaxRate = normalizeTaxRate(productCtx?.taxRate || 0);
        const sageTaxRate = normalizeTaxRate(it.taxRate || 0);
        const targetHt = it.targetTtc > 0
          ? (it.targetTtc / (1 + appliedTaxRate / 100))
          : (it.targetHt > 0 ? it.targetHt : 0);
        if (!(targetHt > 0)) throw new Error('Invalid target HT');

        if (it.combinationId > 0) {
          const baseProductHt = Number(productCtx?.baseHt || 0);
          const published = productCtx?.published ?? null;
          const impactHt = targetHt - (baseProductHt || 0);

          const xmlRaw = await psRequest(`combinations/${it.combinationId}`, { method: 'GET' });
          const xmlObj = parser.parse(xmlRaw);
          if (!xmlObj?.prestashop?.combination) throw new Error('Invalid combination payload');
          xmlObj.prestashop.combination.price = xmlText(formatPrestaPrice(impactHt));
          const xmlBody = buildPrestaXml(xmlObj);
          const updateRaw = await psRequest(`combinations/${it.combinationId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/xml' },
            body: xmlBody,
          });
          const updateErr = extractPrestaErrors(updateRaw);
          if (updateErr) throw new Error(updateErr);
          const verifyRaw = await psRequest(`combinations/${it.combinationId}`, { method: 'GET' });
          const verifyObj = parser.parse(verifyRaw);
          const verifyCombo = verifyObj?.prestashop?.combination;
          if (!verifyCombo) throw new Error('Verification combination failed');
          const actualImpact = parseNumber(readXmlText(verifyCombo?.price));
          const actualTarget = Number.isFinite(actualImpact) ? (actualImpact + (baseProductHt || 0)) : 0;
          if (Math.abs(actualTarget - targetHt) > 0.01) {
            throw new Error(`Prix non appliqué (attendu ${formatPrestaPrice(targetHt)} HT, obtenu ${formatPrestaPrice(actualTarget)} HT)`);
          }
          results.push({
            productId: it.productId,
            combinationId: it.combinationId,
            ok: true,
            targetHt: Number(targetHt.toFixed(6)),
            impactHt: Number(impactHt.toFixed(6)),
            published,
            appliedTaxRate,
            sageTaxRate,
            taxAdjusted: !!taxSync?.adjusted,
          });
        } else {
          const xmlRaw = await psRequest(`products/${it.productId}`, {
            method: 'GET',
            query: shopId ? { id_shop: shopId } : {},
          });
          const xmlObj = parser.parse(xmlRaw);
          const prod = xmlObj?.prestashop?.product;
          if (!prod) throw new Error('Invalid product payload');
          const published = productCtx?.published ?? parsePublishedFlag(readXmlText(prod?.active));
          sanitizePrestaProductForUpdate(prod);

          prod.id = xmlText(String(it.productId));
          prod.price = xmlText(formatPrestaPrice(targetHt));
          if (prod.unit_price !== undefined) {
            prod.unit_price = xmlText(formatPrestaPrice(targetHt));
          }
          const productTaxGroupId = pickTaxRulesGroupIdForWrite(productCtx);
          if (productTaxGroupId > 0) {
            prod.id_tax_rules_group = xmlText(String(productTaxGroupId));
          }
          if (shopId) {
            prod.id_shop_default = xmlText(shopId);
          }

          const xmlBody = buildPrestaXml(xmlObj);
          const updateRaw = await psRequest(`products/${it.productId}`, {
            method: 'PUT',
            query: shopId ? { id_shop: shopId } : {},
            headers: { 'Content-Type': 'application/xml' },
            body: xmlBody,
          });
          const updateErr = extractPrestaErrors(updateRaw);
          if (updateErr) throw new Error(updateErr);
          const verifyRaw = await psRequest(`products/${it.productId}`, {
            method: 'GET',
            query: shopId ? { id_shop: shopId } : {},
          });
          const verifyObj = parser.parse(verifyRaw);
          const verifyProd = verifyObj?.prestashop?.product;
          if (!verifyProd) throw new Error('Verification product failed');
          const actualPrice = parseNumber(readXmlText(verifyProd?.price));
          if (Math.abs(actualPrice - targetHt) > 0.01) {
            throw new Error(`Prix non appliqué (attendu ${formatPrestaPrice(targetHt)} HT, obtenu ${formatPrestaPrice(actualPrice)} HT)`);
          }
          results.push({
            productId: it.productId,
            combinationId: 0,
            ok: true,
            targetHt: Number(targetHt.toFixed(6)),
            published,
            appliedTaxRate,
            sageTaxRate,
            taxAdjusted: !!taxSync?.adjusted,
          });
        }
      } catch (e) {
        results.push({ productId: it.productId, combinationId: it.combinationId || 0, ok: false, error: e?.message || 'Update failed' });
      }
    }

    // Produits avec déclinaisons:
    // 1) supprimer prix/référence parent
    // 2) convertir tous les impacts déclinaisons en prix absolus HT (parent à 0),
    //    pour éviter les doubles comptages de prix.
    let parentCleanupGlobalError = '';
    try {
      for (const productId of touchedVariantProductIds) {
        try {
          const prodRaw = await psRequest(`products/${productId}`, {
            method: 'GET',
            query: shopId ? { id_shop: shopId } : {},
          });
        const prodObj = parser.parse(prodRaw);
        const prod = prodObj?.prestashop?.product;
        if (!prod) throw new Error('Produit parent introuvable');

        const parentBaseHt = parseNumber(readXmlText(prod?.price));
        const parentRef = String(readXmlText(prod?.reference || '')).trim();

        const combJson = await psGet('combinations', {
          output_format: 'JSON',
          display: '[id,id_product,price]',
          'filter[id_product]': `[${productId}]`,
          limit: '0,5000',
        });
        const combRows = toArray(combJson?.prestashop?.combinations?.combination || combJson?.combinations || []);
        if (!combRows.length) {
          parentCleanup.push({ productId, ok: true, skipped: 'no-combinations' });
          continue;
        }

        const needParentReset = Math.abs(parentBaseHt) > 0.000001 || parentRef.length > 0;
        const comboTargets = combRows
          .map((row) => {
            const cid = Number(row?.id || 0);
            const impact = Number(row?.price || 0) || 0;
            if (!cid) return null;
            // prix absolu HT actuel de la déclinaison
            const absoluteHt = Math.max(0, parentBaseHt + impact);
            return { combinationId: cid, targetImpactHt: absoluteHt };
          })
          .filter(Boolean);

        if (needParentReset) {
          const cleanupCtx = await resolveProductCtx(productId);
          const existingGroup = Number(readXmlText(prod?.id_tax_rules_group || '')) || 0;
          const cleanupTaxGroupId = pickTaxRulesGroupIdForWrite(cleanupCtx, existingGroup);
          sanitizePrestaProductForUpdate(prod);
          prod.id = xmlText(String(productId));
          prod.price = xmlText(formatPrestaPrice(0));
          if (prod.unit_price !== undefined) {
            prod.unit_price = xmlText(formatPrestaPrice(0));
          }
          if (cleanupTaxGroupId > 0) {
            prod.id_tax_rules_group = xmlText(String(cleanupTaxGroupId));
          }
          prod.reference = xmlText('');
          if (shopId) {
            prod.id_shop_default = xmlText(shopId);
          }

          const prodXml = buildPrestaXml(prodObj);
          const prodUpdateRaw = await psRequest(`products/${productId}`, {
            method: 'PUT',
            query: shopId ? { id_shop: shopId } : {},
            headers: { 'Content-Type': 'application/xml' },
            body: prodXml,
          });
          const prodErr = extractPrestaErrors(prodUpdateRaw);
          if (prodErr) throw new Error(prodErr);
        }

        for (const combo of comboTargets) {
          const comboRaw = await psRequest(`combinations/${combo.combinationId}`, { method: 'GET' });
          const comboObj = parser.parse(comboRaw);
          if (!comboObj?.prestashop?.combination) continue;
          comboObj.prestashop.combination.price = xmlText(formatPrestaPrice(combo.targetImpactHt));
          const comboXml = buildPrestaXml(comboObj);
          const comboUpdateRaw = await psRequest(`combinations/${combo.combinationId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/xml' },
            body: comboXml,
          });
          const comboErr = extractPrestaErrors(comboUpdateRaw);
          if (comboErr) throw new Error(comboErr);
        }

        parentCleanup.push({
          productId,
          ok: true,
          parentReset: needParentReset,
          combinations: comboTargets.length,
        });
      } catch (e) {
          parentCleanup.push({
            productId,
            ok: false,
            error: e?.message || 'Parent cleanup failed',
          });
        }
      }
    } catch (e) {
      parentCleanupGlobalError = e?.message || 'Parent cleanup global failure';
      parentCleanup.push({
        productId: 0,
        ok: false,
        error: parentCleanupGlobalError,
      });
    }

    const success = results.filter(r => r.ok).length;
    const failed = results.length - success;
    const cleanupFailed = parentCleanup.filter((x) => !x?.ok).length;
    res.json({
      ok: failed === 0 && cleanupFailed === 0,
      count: results.length,
      success,
      failed,
      results,
      parentCleanup,
      parentCleanupGlobalError,
    });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

app.post('/api/prestashop/verify-prices', async (req, res) => {
  try {
    const shopId = PS_SHOP_ID ? String(PS_SHOP_ID).trim() : '';
    const itemsRaw = Array.isArray(req.body?.items) ? req.body.items : [];
    const items = itemsRaw
      .map(it => ({
        productId: Number(it?.productId || 0),
        combinationId: Number(it?.combinationId || 0),
        targetTtc: Number(it?.targetTtc || 0),
        targetHt: Number(it?.targetHt || 0),
      }))
      .filter(it => it.productId > 0 && (it.targetTtc > 0 || it.targetHt > 0));
    if (!items.length) {
      return res.status(400).json({ ok: false, message: 'No valid items to verify' });
    }

    const uniqueByKey = new Map();
    items.forEach(it => uniqueByKey.set(`${it.productId}:${it.combinationId || 0}`, it));
    const uniqueItems = [...uniqueByKey.values()];
    const taxRateMap = await getPrestaTaxRateMap().catch(() => ({}));
    const productCtxCache = new Map();
    const fetchProductMeta = async (pid = 0, idShop = '') => {
      const query = {
        output_format: 'JSON',
        display: '[id,price,id_tax_rules_group]',
        'filter[id]': `[${pid}]`,
        limit: '0,1',
      };
      if (idShop) query.id_shop = idShop;
      const pJson = await psGet('products', query);
      const pRows = toArray(pJson?.prestashop?.products?.product || pJson?.products || []);
      const pRow = pRows[0] || {};
      const gid = String(pRow?.id_tax_rules_group || '').trim();
      const taxRate = Number(taxRateMap?.[gid] || 0) || 0;
      return {
        gid,
        baseHt: Number(pRow?.price || 0) || 0,
        taxRate: normalizeTaxRate(taxRate),
      };
    };
    const resolveProductCtx = async (productId = 0, { force = false } = {}) => {
      const pid = Number(productId || 0);
      if (!pid) return { baseHt: 0, taxRate: 0 };
      if (!force && productCtxCache.has(pid)) return productCtxCache.get(pid);
      const globalMeta = await fetchProductMeta(pid, '');
      const shopMeta = shopId ? await fetchProductMeta(pid, shopId) : null;
      const effectiveMeta = (shopMeta && (shopMeta.gid || shopMeta.baseHt > 0))
        ? shopMeta
        : globalMeta;
      const ctx = {
        baseHt: Number(effectiveMeta?.baseHt || 0) || 0,
        taxRate: normalizeTaxRate(effectiveMeta?.taxRate || 0),
      };
      productCtxCache.set(pid, ctx);
      return ctx;
    };

    const results = [];
    for (const it of uniqueItems) {
      try {
        const ctx = await resolveProductCtx(it.productId);
        const appliedTaxRate = normalizeTaxRate(ctx?.taxRate || 0);
        let currentHt = 0;
        if (it.combinationId > 0) {
          const comboRaw = await psRequest(`combinations/${it.combinationId}`, { method: 'GET' });
          const comboObj = parser.parse(comboRaw);
          const combo = comboObj?.prestashop?.combination;
          if (!combo) throw new Error('Combination not found');
          const impactHt = parseNumber(readXmlText(combo?.price));
          currentHt = Math.max(0, Number(ctx.baseHt || 0) + Number(impactHt || 0));
        } else {
          const prodRaw = await psRequest(`products/${it.productId}`, {
            method: 'GET',
            query: shopId ? { id_shop: shopId } : {},
          });
          const prodObj = parser.parse(prodRaw);
          const prod = prodObj?.prestashop?.product;
          if (!prod) throw new Error('Product not found');
          currentHt = Math.max(0, parseNumber(readXmlText(prod?.price)));
        }
        const currentTtc = currentHt * (1 + appliedTaxRate / 100);
        const expectedTtc = it.targetTtc > 0
          ? it.targetTtc
          : (Math.max(0, it.targetHt) * (1 + appliedTaxRate / 100));
        const deltaTtc = currentTtc - expectedTtc;
        const samePrice = Math.abs(deltaTtc) <= 1;
        results.push({
          productId: it.productId,
          combinationId: it.combinationId || 0,
          ok: true,
          samePrice,
          currentHt: Number(currentHt.toFixed(6)),
          currentTtc: Number(currentTtc.toFixed(6)),
          expectedTtc: Number(expectedTtc.toFixed(6)),
          deltaTtc: Number(deltaTtc.toFixed(6)),
          appliedTaxRate,
        });
      } catch (e) {
        results.push({
          productId: it.productId,
          combinationId: it.combinationId || 0,
          ok: false,
          samePrice: false,
          error: e?.message || 'Verify failed',
        });
      }
    }

    const okCount = results.filter(r => r.ok).length;
    const sameCount = results.filter(r => r.ok && r.samePrice).length;
    const mismatchCount = results.filter(r => r.ok && !r.samePrice).length;
    const failed = results.length - okCount;
    res.json({
      ok: true,
      count: results.length,
      verified: okCount,
      samePrice: sameCount,
      mismatches: mismatchCount,
      failed,
      results,
    });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

app.post('/api/prestashop/sync-promotion', async (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const promoId = Math.max(0, Math.trunc(Number(body?.promoId || 0)));
    let remisePct = Number(body?.remisePct ?? body?.remise ?? 0);
    const applySpecificPrice = body?.applySpecificPrice !== false;
    const syncStock = body?.syncStock !== false;
    const replaceExistingSpecificPrice = body?.replaceExistingSpecificPrice !== false;
    let refs = toArray(body?.refs)
      .map((v) => String(v || '').trim().toUpperCase())
      .filter(Boolean);

    if (!promoId && refs.length === 0) {
      return res.status(400).json({ ok: false, source: 'prestashop', message: 'promoId ou refs requis.' });
    }
    if (!applySpecificPrice && !syncStock) {
      return res.status(400).json({ ok: false, source: 'prestashop', message: 'Aucune action demandée (prix/stock).' });
    }

    const shopId = PS_SHOP_ID ? String(PS_SHOP_ID).trim() : '';
    const callLocalApi = async (path = '', timeoutMs = 60000) => {
      const url = `http://127.0.0.1:${PORT}${String(path || '').startsWith('/') ? path : `/${path}`}`;
      const response = await fetchWithTimeout(url, { headers: { Accept: 'application/json' } }, timeoutMs);
      const json = await response.json().catch(() => ({}));
      if (!response.ok || !json?.ok) {
        throw new Error(json?.message || `HTTP ${response.status}`);
      }
      return json;
    };

    let promoMeta = null;
    if (promoId > 0) {
      const details = await callLocalApi(`/api/sage/promotion-details?promoId=${promoId}&nocache=1`, 90000);
      promoMeta = details?.meta || null;
      if (!refs.length) {
        refs = toArray(details?.rows)
          .map((r) => String(r?.ref || '').trim().toUpperCase())
          .filter(Boolean);
      }
      if (!(remisePct > 0)) {
        try {
          const promos = await callLocalApi('/api/sage/promotions?active=0&limit=2000&nocache=1', 45000);
          const found = toArray(promos?.rows).find((p) => Math.trunc(Number(p?.id || 0)) === promoId);
          if (found) remisePct = Number(found?.remise || 0);
        } catch {
          // keep provided remise
        }
      }
    }

    remisePct = Math.max(0, Math.min(100, Number.isFinite(remisePct) ? remisePct : 0));
    if (applySpecificPrice && !(remisePct > 0)) {
      return res.status(400).json({
        ok: false,
        source: 'prestashop',
        message: 'Remise promotion invalide. Renseigner remisePct (>0).',
      });
    }

    refs = [...new Set(refs)];
    if (!refs.length) {
      return res.json({
        ok: true,
        promoId,
        count: 0,
        summary: {
          total: 0,
          success: 0,
          failed: 0,
          unmatched: 0,
          specificPriceApplied: 0,
          stockUpdated: 0,
        },
        results: [],
      });
    }

    const toPrestaDateTime = (value, endOfDay = false) => {
      const raw = String(value || '').trim();
      if (!raw) return '';
      const dt = new Date(raw);
      if (Number.isNaN(dt.getTime())) return '';
      if (endOfDay) dt.setHours(23, 59, 59, 0);
      else dt.setHours(0, 0, 0, 0);
      const y = dt.getFullYear();
      const m = String(dt.getMonth() + 1).padStart(2, '0');
      const d = String(dt.getDate()).padStart(2, '0');
      const hh = String(dt.getHours()).padStart(2, '0');
      const mm = String(dt.getMinutes()).padStart(2, '0');
      const ss = String(dt.getSeconds()).padStart(2, '0');
      return `${y}-${m}-${d} ${hh}:${mm}:${ss}`;
    };

    const rangeFrom = toPrestaDateTime(body?.from || promoMeta?.dateDebut || '', false);
    const rangeTo = toPrestaDateTime(body?.to || promoMeta?.dateFin || '', true);
    if (applySpecificPrice && (!rangeFrom || !rangeTo)) {
      return res.status(400).json({
        ok: false,
        source: 'prestashop',
        message: 'Période promotion invalide (date début/fin manquante).',
      });
    }

    const refsSet = new Set(refs);
    const [productsRes, combinationsRes] = await Promise.all([
      cachedFetch({
        key: 'prestashop/catalog/products-min',
        ttlMs: PRESTA_CATALOG_CACHE_TTL_MS,
        fetcher: () => psGet('products', {
          output_format: 'JSON',
          display: '[id,reference]',
          limit: '0,50000',
          sort: '[id_ASC]',
        }),
      }),
      cachedFetch({
        key: 'prestashop/catalog/combinations-min',
        ttlMs: PRESTA_CATALOG_CACHE_TTL_MS,
        fetcher: () => psGet('combinations', {
          output_format: 'JSON',
          display: '[id,id_product,reference]',
          limit: '0,50000',
          sort: '[id_ASC]',
        }),
      }),
    ]);
    const productRows = toArray(productsRes?.prestashop?.products?.product || productsRes?.products || []);
    const comboRows = toArray(combinationsRes?.prestashop?.combinations?.combination || combinationsRes?.combinations || []);

    const productByRef = new Map();
    productRows.forEach((p) => {
      const ref = String(p?.reference || '').trim().toUpperCase();
      const id = Number(p?.id || 0);
      if (!ref || !id || !refsSet.has(ref) || productByRef.has(ref)) return;
      productByRef.set(ref, { productId: id, combinationId: 0 });
    });
    const comboByRef = new Map();
    comboRows.forEach((c) => {
      const ref = String(c?.reference || '').trim().toUpperCase();
      const cid = Number(c?.id || 0);
      const pid = Number(c?.id_product || 0);
      if (!ref || !cid || !pid || !refsSet.has(ref) || comboByRef.has(ref)) return;
      comboByRef.set(ref, { productId: pid, combinationId: cid });
    });

    const targets = [];
    const unmatchedRefs = [];
    refs.forEach((ref) => {
      const combo = comboByRef.get(ref);
      if (combo) {
        targets.push({ ref, productId: combo.productId, combinationId: combo.combinationId });
        return;
      }
      const product = productByRef.get(ref);
      if (product) {
        targets.push({ ref, productId: product.productId, combinationId: 0 });
        return;
      }
      unmatchedRefs.push(ref);
    });

    const readStockRef = (row = {}) => {
      const keys = ['AR_Ref', 'AR_Reference', 'Reference', 'Ref', 'ref', 'reference'];
      for (const key of keys) {
        const value = String(row?.[key] || '').trim().toUpperCase();
        if (value) return value;
      }
      return '';
    };
    const readStockQty = (row = {}) => {
      const keys = ['AS_QteSto', 'QteStock', 'STK_Real', 'STK_Reel', 'Quantity', 'quantity', 'Qte', 'Stock'];
      for (const key of keys) {
        if (Object.prototype.hasOwnProperty.call(row || {}, key)) return parseNumber(row?.[key]);
      }
      for (const [rawKey, rawVal] of Object.entries(row || {})) {
        const key = String(rawKey || '').toLowerCase();
        if (!key) continue;
        if (key.includes('min') || key.includes('seuil')) continue;
        if (key.includes('qte') || key.includes('stock') || key.includes('quantity')) {
          return parseNumber(rawVal);
        }
      }
      return 0;
    };
    const simplifyPrestaSyncError = (errorValue = '') => {
      const raw = String(errorValue || '').trim();
      if (!raw) return '';
      if (/specific_prices/i.test(raw) && /method\s+post\s+is\s+not\s+allowed/i.test(raw)) {
        return 'La cle Webservice Presta refuse la creation des prix specifiques (specific_prices: POST interdit).';
      }
      const xmlPos = raw.indexOf('<?xml');
      if (xmlPos >= 0) {
        const xmlRaw = raw.slice(xmlPos);
        const extracted = extractPrestaErrors(xmlRaw);
        if (extracted) return extracted;
      }
      return raw.replace(/\s+/g, ' ').slice(0, 260);
    };

    const stockByRef = new Map();
    if (syncStock && refs.length > 0) {
      try {
        const stockRes = await callLocalApi('/api/sage/stock?limit=50000&nocache=1', 90000);
        toArray(stockRes?.rows).forEach((row) => {
          const ref = readStockRef(row);
          if (!ref || !refsSet.has(ref)) return;
          const qty = Math.max(0, readStockQty(row));
          stockByRef.set(ref, (stockByRef.get(ref) || 0) + qty);
        });
      } catch {
        // stock update can still proceed per-line when qty is available
      }
    }

    const findExistingSpecificPriceId = async ({ productId, combinationId }) => {
      const attrId = Math.max(0, Number(combinationId || 0));
      const existingRes = await psGet('specific_prices', {
        output_format: 'JSON',
        display: '[id,id_product,id_product_attribute,from,to]',
        'filter[id_product]': `[${Number(productId)}]`,
        'filter[id_product_attribute]': `[${attrId}]`,
        limit: '0,500',
      });
      const existingRows = toArray(
        existingRes?.prestashop?.specific_prices?.specific_price
        || existingRes?.specific_prices
        || []
      );
      const existingMatch = existingRows.find((row) => (
        String(row?.from || '').trim() === String(rangeFrom).trim()
        && String(row?.to || '').trim() === String(rangeTo).trim()
      ));
      return Number(existingMatch?.id || 0) || 0;
    };
    const upsertSpecificPrice = async ({ productId, combinationId }) => {
      const attrId = Math.max(0, Number(combinationId || 0));
      const isSpecificPriceMethodDenied = (error) => (
        /specific_prices/i.test(String(error?.message || ''))
        && /method\s+(post|delete)\s+is\s+not\s+allowed/i.test(String(error?.message || ''))
      );
      const isSpecificPriceDuplicate = (error) => {
        const msg = String(error?.message || '');
        return /unable\s+to\s+save\s+resource/i.test(msg)
          || /code\s*46/i.test(msg)
          || /already\s+exists/i.test(msg)
          || /duplicate/i.test(msg);
      };
      if (replaceExistingSpecificPrice) {
        try {
          const existingRes = await psGet('specific_prices', {
            output_format: 'JSON',
            display: '[id,id_product,id_product_attribute,from,to]',
            'filter[id_product]': `[${Number(productId)}]`,
            'filter[id_product_attribute]': `[${attrId}]`,
            limit: '0,500',
          });
          const existingRows = toArray(
            existingRes?.prestashop?.specific_prices?.specific_price
            || existingRes?.specific_prices
            || []
          );
          const toDelete = existingRows.filter((row) => (
            String(row?.from || '').trim() === String(rangeFrom).trim()
            && String(row?.to || '').trim() === String(rangeTo).trim()
          ));
          for (const row of toDelete) {
            const spId = Number(row?.id || 0);
            if (!spId) continue;
            try {
              await psRequest(`specific_prices/${spId}`, { method: 'DELETE' });
            } catch (error) {
              if (!isSpecificPriceMethodDenied(error)) throw error;
              break;
            }
          }
        } catch (error) {
          if (!isSpecificPriceMethodDenied(error)) throw error;
        }
      }

      const specificPricePayload = {
        id_shop_group: xmlText('0'),
        id_shop: xmlText(shopId || '0'),
        id_currency: xmlText('0'),
        id_country: xmlText('0'),
        id_group: xmlText('0'),
        id_customer: xmlText('0'),
        id_product: xmlText(String(Number(productId))),
        id_product_attribute: xmlText(String(attrId)),
        id_cart: xmlText('0'),
        id_specific_price_rule: xmlText('0'),
        price: xmlText('-1.000000'),
        from_quantity: xmlText('1'),
        reduction: xmlText(formatPrestaPrice(remisePct / 100)),
        reduction_tax: xmlText('1'),
        reduction_type: xmlText('percentage'),
        from: xmlText(rangeFrom),
        to: xmlText(rangeTo),
      };
      const xmlBody = buildPrestaXml({ prestashop: { specific_price: specificPricePayload } });
      try {
        const raw = await psRequest('specific_prices', {
          method: 'POST',
          headers: { 'Content-Type': 'application/xml', Accept: 'application/xml' },
          body: xmlBody,
        });
        const parsed = parser.parse(raw || '');
        const specificPriceId = Number(parsed?.prestashop?.specific_price?.id || parsed?.specific_price?.id || 0);
        if (specificPriceId > 0) return specificPriceId;
        const existingId = await findExistingSpecificPriceId({ productId, combinationId: attrId });
        if (existingId > 0) return existingId;
        throw new Error('Prix spécifique non retourné par PrestaShop.');
      } catch (error) {
        if (isSpecificPriceMethodDenied(error) || isSpecificPriceDuplicate(error)) {
          const existingId = await findExistingSpecificPriceId({ productId, combinationId: attrId });
          if (existingId > 0) return existingId;
        }
        throw error;
      }
    };

    const updatePrestaStock = async ({ productId, combinationId, qty }) => {
      const attrId = Math.max(0, Number(combinationId || 0));
      const stockRes = await psGet('stock_availables', {
        output_format: 'JSON',
        display: 'full',
        'filter[id_product]': `[${Number(productId)}]`,
        'filter[id_product_attribute]': `[${attrId}]`,
        limit: '0,1',
      });
      const stockRow = toArray(stockRes?.prestashop?.stock_availables?.stock_available || stockRes?.stock_availables || [])[0];
      const stockId = Number(stockRow?.id || 0);
      if (!stockId) throw new Error('Stock Presta introuvable.');
      const stockXmlRaw = await psRequest(`stock_availables/${stockId}`, { method: 'GET' });
      const stockXmlObj = parser.parse(stockXmlRaw);
      if (!stockXmlObj?.prestashop?.stock_available) throw new Error('Payload stock invalide.');
      stockXmlObj.prestashop.stock_available.quantity = xmlText(String(Math.max(0, Math.round(Number(qty || 0)))));
      stockXmlObj.prestashop.stock_available.out_of_stock = xmlText('0');
      if (shopId) stockXmlObj.prestashop.stock_available.id_shop = xmlText(shopId);
      const stockXmlBody = buildPrestaXml(stockXmlObj);
      await psRequest(`stock_availables/${stockId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/xml' },
        body: stockXmlBody,
      });
      return stockId;
    };

    const results = [];
    for (const target of targets) {
      const row = {
        ref: target.ref,
        productId: target.productId,
        combinationId: target.combinationId || 0,
        ok: true,
        specificPrice: { applied: false, id: 0, skipped: !applySpecificPrice, error: '' },
        stock: { updated: false, id: 0, qty: null, skipped: !syncStock, error: '' },
      };
      const errors = [];

      if (applySpecificPrice) {
        try {
          const id = await upsertSpecificPrice(target);
          row.specificPrice = { applied: true, id, skipped: false, error: '' };
        } catch (error) {
          row.specificPrice = { applied: false, id: 0, skipped: false, error: simplifyPrestaSyncError(error?.message || 'Specific price failed') };
          errors.push(`Prix spécifique: ${row.specificPrice.error}`);
        }
      }

      if (syncStock) {
        const qty = stockByRef.has(target.ref) ? Number(stockByRef.get(target.ref) || 0) : null;
        row.stock.qty = qty;
        if (qty === null) {
          row.stock = { updated: false, id: 0, qty: null, skipped: true, error: 'Stock Sage introuvable pour cette référence.' };
        } else {
          try {
            const stockId = await updatePrestaStock({ ...target, qty });
            row.stock = { updated: true, id: stockId, qty, skipped: false, error: '' };
          } catch (error) {
            row.stock = { updated: false, id: 0, qty, skipped: false, error: simplifyPrestaSyncError(error?.message || 'Stock update failed') };
            errors.push(`Stock: ${row.stock.error}`);
          }
        }
      }

      if (errors.length > 0) {
        row.ok = false;
        row.error = errors.join(' | ');
      }
      results.push(row);
    }

    const success = results.filter((r) => r.ok).length;
    const failed = results.length - success;
    const specificPriceApplied = results.filter((r) => r.specificPrice?.applied).length;
    const stockUpdated = results.filter((r) => r.stock?.updated).length;
    const matchedCombinations = results.filter((r) => Number(r?.combinationId || 0) > 0).length;
    const matchedProducts = results.filter((r) => Number(r?.combinationId || 0) <= 0).length;
    const firstFailedRow = results.find((r) => !r.ok) || null;
    const firstFailedError = String(
      firstFailedRow?.specificPrice?.error
      || firstFailedRow?.stock?.error
      || firstFailedRow?.error
      || ''
    ).trim();
    const unmatchedPreview = unmatchedRefs.slice(0, 8);
    const syncMessage = failed > 0
      ? `Synchronisation partielle: ${failed} erreur(s) sur ${results.length} reference(s).${firstFailedError ? ` ${firstFailedError}` : ''}${unmatchedRefs.length ? ` Refs introuvables: ${unmatchedPreview.join(', ')}${unmatchedRefs.length > unmatchedPreview.length ? ', ...' : ''}` : ''}`
      : (unmatchedRefs.length ? `Synchronisation terminee avec ${unmatchedRefs.length} reference(s) introuvable(s): ${unmatchedPreview.join(', ')}${unmatchedRefs.length > unmatchedPreview.length ? ', ...' : ''}` : '');

    return res.json({
      ok: failed === 0,
      message: syncMessage,
      promoId: promoId || null,
      remisePct,
      period: applySpecificPrice ? { from: rangeFrom, to: rangeTo } : null,
      summary: {
        total: results.length,
        success,
        failed,
        unmatched: unmatchedRefs.length,
        matchedProducts,
        matchedCombinations,
        specificPriceApplied,
        stockUpdated,
      },
      unmatchedRefs,
      unmatchedRefsPreview: unmatchedPreview,
      count: results.length,
      results,
    });
  } catch (error) {
    return res.status(500).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

app.get('/api/prestashop/tax-rates', async (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit || 5000), 20000);
    const includeConfiguredFallback = req.query.include_config_fallback === '1';
    const skipCache = req.query.nocache === '1';
    const cacheKey = makeCacheKey('ps/tax-rates', req.originalUrl);
    const offlineKey = `presta/tax-rates?limit=${limit}`;
    const result = await fetchWithOffline({
      runtimeCacheKey: cacheKey,
      offlineKey,
      ttlMs: CACHE_TTL_MS,
      skipCache,
      fetcher: async () => {
        const [taxRulesRes, taxRatesRes] = await Promise.all([
          psGet('tax_rules', {
            output_format: 'JSON',
            display: 'full',
            limit: `0,${limit}`,
          }),
          psGet('taxes', {
            output_format: 'JSON',
            display: 'full',
            limit: `0,${Math.min(limit, 5000)}`,
          }),
        ]);

        const taxRules = toArray(taxRulesRes?.prestashop?.tax_rules?.tax_rule || taxRulesRes?.tax_rules || []);
        const taxes = toArray(taxRatesRes?.prestashop?.taxes?.tax || taxRatesRes?.taxes || []);
        const taxById = new Map();
        taxes.forEach(t => {
          const id = String(t?.id || '').trim();
          if (!id) return;
          const rate = Number(t?.rate || 0);
          taxById.set(id, Number.isFinite(rate) ? rate : 0);
        });

        // id_tax_rules_group -> max tax rate found in rules for that group.
        const resultMap = {};
        taxRules.forEach(r => {
          const gid = String(r?.id_tax_rules_group || '').trim();
          const taxId = String(r?.id_tax || '').trim();
          if (!gid || !taxId) return;
          const rate = taxById.get(taxId) || 0;
          resultMap[gid] = Math.max(Number(resultMap[gid] || 0), rate);
        });
        if (includeConfiguredFallback) {
          Object.entries(PS_TAX_RATE_BY_RULES_GROUP || {}).forEach(([gid, rate]) => {
            const mappedRate = normalizeTaxRate(rate);
            if (!(mappedRate > 0)) return;
            const current = normalizeTaxRate(resultMap?.[String(gid)] || 0);
            if (!(current > 0)) resultMap[String(gid)] = mappedRate;
          });
        }
        return resultMap;
      },
    });
    const map = result.value || {};

    res.json({ ok: true, count: Object.keys(map).length, map });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

app.get('/api/prestashop/tax-rule-groups', async (req, res) => {
  try {
    const skipCache = req.query.nocache === '1';
    const cacheKey = makeCacheKey('ps/tax-rule-groups', req.originalUrl);
    const offlineKey = 'presta/tax-rule-groups';
    const result = await fetchWithOffline({
      runtimeCacheKey: cacheKey,
      offlineKey,
      ttlMs: CACHE_TTL_MS,
      skipCache,
      fetcher: async () => {
        const [groupsRes, taxRulesRes, taxesRes] = await Promise.all([
          psGet('tax_rule_groups', { output_format: 'JSON', display: 'full', limit: '0,2000' }),
          psGet('tax_rules', { output_format: 'JSON', display: 'full', limit: '0,5000' }),
          psGet('taxes', { output_format: 'JSON', display: 'full', limit: '0,5000' }),
        ]);
        const groups = toArray(groupsRes?.prestashop?.tax_rule_groups?.tax_rule_group || groupsRes?.tax_rule_groups || []);
        const taxRules = toArray(taxRulesRes?.prestashop?.tax_rules?.tax_rule || taxRulesRes?.tax_rules || []);
        const taxes = toArray(taxesRes?.prestashop?.taxes?.tax || taxesRes?.taxes || []);
        const taxById = new Map();
        taxes.forEach(t => {
          const id = String(t?.id || '').trim();
          if (id) taxById.set(id, Number(t?.rate || 0) || 0);
        });
        const rateByGroupId = {};
        taxRules.forEach(r => {
          const gid = String(r?.id_tax_rules_group || '').trim();
          const taxId = String(r?.id_tax || '').trim();
          if (!gid || !taxId) return;
          rateByGroupId[gid] = Math.max(Number(rateByGroupId[gid] || 0), Number(taxById.get(taxId) || 0));
        });
        return groups
          .map(g => ({
            id: Number(g?.id || 0),
            name: readXmlText(g?.name) || `Groupe #${g?.id}`,
            rate: Number(rateByGroupId[String(g?.id || '')] || 0),
          }))
          .filter(g => g.id > 0);
      },
    });
    const rows = result.value || [];
    res.json({ ok: true, count: rows.length, rows });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

app.post('/api/prestashop/update-tax-rule-group', async (req, res) => {
  try {
    const productId = Math.max(0, Number(req.body?.productId || 0));
    const taxRulesGroupId = Math.max(0, Number(req.body?.taxRulesGroupId || 0));
    if (!productId) return res.status(400).json({ ok: false, message: 'Invalid productId' });
    if (!taxRulesGroupId) return res.status(400).json({ ok: false, message: 'Invalid taxRulesGroupId' });
    const shopId = PS_SHOP_ID ? String(PS_SHOP_ID).trim() : '';

    const xmlRaw = await psRequest(`products/${productId}`, { method: 'GET', query: shopId ? { id_shop: shopId } : {} });
    const xmlObj = parser.parse(xmlRaw);
    const prod = xmlObj?.prestashop?.product;
    if (!prod) return res.status(400).json({ ok: false, message: 'Invalid product payload' });
    sanitizePrestaProductForUpdate(prod);

    prod.id = xmlText(String(productId));
    prod.id_tax_rules_group = xmlText(String(taxRulesGroupId));
    if (shopId) prod.id_shop_default = xmlText(shopId);

    const xmlBody = buildPrestaXml(xmlObj);
    await psRequest(`products/${productId}`, {
      method: 'PUT',
      query: shopId ? { id_shop: shopId } : {},
      headers: { 'Content-Type': 'application/xml' },
      body: xmlBody,
    });

    res.json({ ok: true, productId, taxRulesGroupId });
  } catch (error) {
    res.status(500).json({ ok: false, source: 'prestashop', message: error.message });
  }
});

app.get('/api/unified/overview', async (req, res) => {
  try {
    const limit = Math.min(Number(req.query.limit || 100), 500);
    const skipCache = req.query.nocache === '1';
    const cacheKey = makeCacheKey('unified/overview', req.originalUrl);
    const payload = await cachedFetch({
      key: cacheKey,
      ttlMs: CACHE_TTL_SHORT_MS,
      skipCache,
      fetcher: async () => {
        const [sageProducts, sageStock, psProducts, psOrders] = await Promise.all([
          (async () => {
            if (isSageConnectorEnabled()) {
              const data = await fetchSageConnectorJson(`/api/sage/products?limit=${limit}`);
              return data?.rows || [];
            }
            return runQuery(buildSageProductsQuery({ limit, orderBy: '1 DESC' }));
          })(),
          (async () => {
            if (isSageConnectorEnabled()) {
              const data = await fetchSageConnectorJson(`/api/sage/stock?limit=${limit}`);
              return data?.rows || [];
            }
            return runQuery(`SELECT TOP (${limit}) * FROM ${TABLE_STOCK} ORDER BY 1 DESC`);
          })(),
          psGet('products', { output_format: 'JSON', display: 'full', limit: `0,${limit}`, sort: '[id_DESC]' }),
          psGet('orders', { output_format: 'JSON', display: 'full', limit: `0,${limit}`, sort: '[id_DESC]' }),
        ]);

        const products = toArray(psProducts?.prestashop?.products?.product || psProducts?.products || []);
        const orders = toArray(psOrders?.prestashop?.orders?.order || psOrders?.orders || []);

        return {
          ok: true,
          sage: {
            productsCount: sageProducts.length,
            stockCount: sageStock.length,
          },
          prestashop: {
            productsCount: products.length,
            ordersCount: orders.length,
          },
          rows: {
            sageProducts,
            sageStock,
            prestashopProducts: products,
            prestashopOrders: orders,
          },
        };
      },
    });
    res.json(payload);
  } catch (error) {
    res.status(500).json({ ok: false, source: 'unified', message: error.message });
  }
});

app.use((err, _req, res, _next) => {
  res.status(500).json({ ok: false, message: err.message || 'Unexpected error' });
});

const httpServer = app.listen(PORT, LISTEN_HOST, () => {
  console.log(`HubMarketing API running on http://${LISTEN_HOST}:${PORT}`);
  console.log(`[web] dist index ${WEB_DIST_AVAILABLE ? 'OK' : 'MISSING'}: ${WEB_DIST_INDEX}`);
  startReportingSync();
});
httpServer.on('error', (error) => {
  console.error('[http] server error:', error);
  logCrash('httpServer.error', error);
  setImmediate(() => {
    process.exit(1);
  });
});

if (HTTPS_ENABLED) {
  try {
    const tls = ensureHttpsCertificate();
    const httpsServer = https.createServer({ key: tls.key, cert: tls.cert }, app);
    httpsServer.listen(HTTPS_PORT, LISTEN_HOST, () => {
      httpsRuntimeState.ready = true;
      httpsRuntimeState.generated = !!tls.generated;
      httpsRuntimeState.error = '';
      console.log(`HubMarketing API HTTPS running on https://${LISTEN_HOST}:${HTTPS_PORT}`);
      if (tls.generated) {
        console.log(`[https] certificat local généré: ${HTTPS_CERT_PATH}`);
      } else {
        console.log(`[https] certificat local chargé: ${HTTPS_CERT_PATH}`);
      }
    });
    // Écoute directe plutôt qu'un relais (netsh portproxy) : l'IP réelle du client sert aux droits.
    // Un port déjà pris n'empêche pas le serveur de fonctionner sur PORT et HTTPS_PORT.
    const standardHttpsServer = STANDARD_PORTS && HTTPS_PORT !== 443
      ? https.createServer({ key: tls.key, cert: tls.cert }, app)
      : null;
    if (standardHttpsServer) {
      standardHttpsServer.on('error', (error) => console.warn(`[https] port 443 indisponible: ${error?.message || error}`));
      standardHttpsServer.listen(443, LISTEN_HOST, () => console.log('[https] adresse sans port active (443)'));
    }
    if (STANDARD_PORTS && PORT !== 80) {
      // Certificat à installer : sans redirection, sinon l'appareil tombe sur l'avertissement qu'il doit lever.
      const CERTIFICATE_PATHS = /^\/(certificat\/?|ca\.crt)(\?|$)/;
      const redirectServer = http.createServer((req, res) => {
        if (CERTIFICATE_PATHS.test(String(req.url || ''))) return app(req, res);
        const host = String(req.headers.host || '').split(':')[0];
        if (!/^[a-z0-9.-]+$/i.test(host)) { res.writeHead(400); return res.end(); }
        const port = HTTPS_PORT === 443 || standardHttpsServer?.listening ? '' : `:${HTTPS_PORT}`;
        const target = String(req.url || '').startsWith('/') ? req.url : '/';
        res.writeHead(307, { Location: `https://${host}${port}${target}`, 'Cache-Control': 'no-store' });
        return res.end();
      });
      redirectServer.on('error', (error) => console.warn(`[http] port 80 indisponible: ${error?.message || error}`));
      redirectServer.listen(80, LISTEN_HOST, () => console.log('[http] port 80 : redirection vers HTTPS'));
    }
    // Certificat renouvelé sur disque (Let's Encrypt, tous les ~60 jours) : rechargé sans redémarrer le serveur.
    let certStamp = fs.existsSync(HTTPS_CERT_PATH) ? fs.statSync(HTTPS_CERT_PATH).mtimeMs : 0;
    setInterval(() => {
      try {
        const stamp = fs.statSync(HTTPS_CERT_PATH).mtimeMs;
        if (stamp === certStamp) return;
        const context = { key: fs.readFileSync(HTTPS_KEY_PATH, 'utf8'), cert: fs.readFileSync(HTTPS_CERT_PATH, 'utf8') };
        httpsServer.setSecureContext(context);
        standardHttpsServer?.setSecureContext(context);
        certStamp = stamp;
        console.log(`[https] certificat rechargé: ${HTTPS_CERT_PATH}`);
      } catch (error) {
        console.warn(`[https] rechargement du certificat impossible: ${error?.message || error}`);
      }
    }, 10 * 60_000).unref();
    httpsServer.on('error', (error) => {
      httpsRuntimeState.ready = false;
      httpsRuntimeState.error = error?.message || 'HTTPS server error';
      console.warn(`[https] serveur indisponible: ${httpsRuntimeState.error}`);
    });
  } catch (error) {
    httpsRuntimeState.ready = false;
    httpsRuntimeState.error = error?.message || 'TLS init failed';
    console.warn(`[https] initialisation TLS impossible: ${httpsRuntimeState.error}`);
  }
} else {
  httpsRuntimeState.error = 'HTTPS désactivé (HTTPS_ENABLED=0)';
}
