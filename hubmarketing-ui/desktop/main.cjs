const path = require("path");
const fs = require("fs");
const {
  app, BrowserWindow, BaseWindow, WebContentsView, Menu, Tray, dialog, ipcMain, nativeImage, clipboard, shell, screen,
} = require("electron");
const { pathToFileURL } = require("url");
const { createHSocialWindow } = require("./hsocial-window.cjs");

let servicesStarted = false;
let mainWindow = null;
let tray = null;
const moduleWindows = {}; // { [moduleId]: BrowserWindow }
let isQuitting = false;
const cliArgs = Array.isArray(process.argv) ? process.argv.slice(1) : [];
const isServiceBackendMode = cliArgs.includes("--service-backend");
const BACKGROUND_ARG = "--background";
const STARTUP_ARGS = [BACKGROUND_ARG];
const shouldStartHidden = cliArgs.includes(BACKGROUND_ARG);
const TRAY_TOOLTIP = "House Insight";
const STARTUP_PREF_FILENAME = "desktop-startup-pref.json";

function getArgValue(prefix) {
  const hit = cliArgs.find((arg) => String(arg || "").startsWith(prefix));
  if (!hit) return "";
  return String(hit.slice(prefix.length) || "").trim();
}

function getDefaultServiceCacheDir() {
  const programData = String(process.env.PROGRAMDATA || "C:\\ProgramData").trim() || "C:\\ProgramData";
  return path.join(programData, "HouseInsight", "offline-cache");
}

// server.env (réglages propres au serveur) n'existe que sur le serveur central.
function isCentralServerMachine() {
  return fs.existsSync(path.join(path.dirname(getDefaultServiceCacheDir()), "server.env"));
}

function configureServiceModeEnv() {
  if (!isServiceBackendMode) return;
  const cacheDirArg = getArgValue("--service-cache-dir=");
  const portArg = getArgValue("--service-port=");
  const corsArg = getArgValue("--service-cors=");
  const cacheDir = resolveWritableCacheDir(cacheDirArg || getDefaultServiceCacheDir());
  process.env.OFFLINE_CACHE_DIR = cacheDir;
  if (portArg) process.env.PORT = portArg;
  if (corsArg) process.env.CORS_ORIGIN = corsArg;
}

function serverDir() {
  if (app.isPackaged) return path.join(process.resourcesPath, "app.asar", "server");
  return path.join(__dirname, "..", "server");
}

function preloadPath() {
  return path.join(__dirname, "preload.cjs");
}

function windowIconPath() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, "app.asar", "desktop", "assets", "app-icon.png");
  }
  return path.join(__dirname, "assets", "app-icon.png");
}

function resolveWindowIcon() {
  const candidate = windowIconPath();
  return fs.existsSync(candidate) ? candidate : undefined;
}

function distIndexPath() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, "app.asar", "dist", "index.html");
  }
  return path.join(__dirname, "..", "dist", "index.html");
}

// --- Mode "client léger" (principe Canva Desktop) -------------------------
// Si un serveur central est configuré et joignable, la fenêtre charge l'appli
// depuis ce serveur (http://SERVEUR:4000/app/) : chaque mise à jour du serveur
// est visible au prochain lancement, sans réinstaller. Sinon, repli sur le mode
// embarqué historique (API + interface locales).
// Config, par ordre de priorité :
//   --server-url=http://SERVEUR:4000 | HOUSE_INSIGHT_SERVER_URL
//   %APPDATA%/House Insight/server.json | <installation>/resources/server.json
//   format fichier : { "url": "http://SERVEUR:4000" }
let remoteServerUrl = "";

function normalizeServerUrl(raw) {
  const value = String(raw || "").trim().replace(/\/+$/, "");
  if (!value) return "";
  try {
    const u = new URL(/^https?:\/\//i.test(value) ? value : `http://${value}`);
    return `${u.protocol}//${u.host}`;
  } catch {
    return "";
  }
}

function readServerUrlFile(filePath) {
  try {
    if (!fs.existsSync(filePath)) return "";
    const json = JSON.parse(fs.readFileSync(filePath, "utf8").replace(/^﻿/, ""));
    return normalizeServerUrl(json?.url);
  } catch {
    return "";
  }
}

function resolveRemoteServerUrl() {
  const candidates = [
    () => normalizeServerUrl(getArgValue("--server-url=")),
    () => normalizeServerUrl(process.env.HOUSE_INSIGHT_SERVER_URL),
    () => readServerUrlFile(path.join(app.getPath("userData"), "server.json")),
    () => (app.isPackaged ? readServerUrlFile(path.join(process.resourcesPath, "server.json")) : ""),
  ];
  for (const read of candidates) {
    const url = read();
    if (url) return url;
  }
  return "";
}

async function probeRemoteServer(baseUrl, timeoutMs = 4000) {
  if (!baseUrl) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // "/" est public (les routes /api exigent une session sur un serveur distant).
    const r = await fetch(`${baseUrl}/`, { signal: controller.signal, cache: "no-store" });
    if (!r.ok) return false;
    const j = await r.json().catch(() => ({}));
    return !!j?.ok && j?.service === "HubMarketing API" && !!j?.webApp;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function loadAppInWindow(win, query = {}) {
  if (remoteServerUrl) {
    const qs = new URLSearchParams(query).toString();
    return win.loadURL(`${remoteServerUrl}/app/${qs ? `?${qs}` : ""}`);
  }
  return win.loadFile(distIndexPath(), { query });
}

function getWritableCacheDir() {
  return path.join(app.getPath("userData"), "offline-cache");
}

function startupPrefPath() {
  try {
    const dir = app.getPath("userData");
    fs.mkdirSync(dir, { recursive: true });
    return path.join(dir, STARTUP_PREF_FILENAME);
  } catch {
    return "";
  }
}

function readStartupPref() {
  const prefPath = startupPrefPath();
  if (!prefPath || !fs.existsSync(prefPath)) return null;
  try {
    const raw = String(fs.readFileSync(prefPath, "utf8") || "").trim();
    if (!raw) return null;
    const json = JSON.parse(raw);
    if (!json || typeof json !== "object") return null;
    return json;
  } catch {
    return null;
  }
}

function writeStartupPref(payload = {}) {
  const prefPath = startupPrefPath();
  if (!prefPath) return;
  try {
    fs.writeFileSync(prefPath, JSON.stringify(payload, null, 2), "utf8");
  } catch {
    // ignore preference write failures
  }
}

function ensureWritableDir(dirPath) {
  try {
    const target = String(dirPath || "").trim();
    if (!target) return false;
    fs.mkdirSync(target, { recursive: true });
    const probe = path.join(target, `.write-probe-${process.pid}-${Date.now()}.tmp`);
    fs.writeFileSync(probe, "ok", "utf8");
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

function resolveWritableCacheDir(preferredDir = "") {
  const fallbackUserCache = getWritableCacheDir();
  const candidates = [
    String(preferredDir || "").trim(),
    String(process.env.OFFLINE_CACHE_DIR || "").trim(),
    getDefaultServiceCacheDir(),
    fallbackUserCache,
  ];
  for (const candidate of candidates) {
    const dir = String(candidate || "").trim();
    if (!dir) continue;
    if (ensureWritableDir(dir)) return dir;
  }
  ensureWritableDir(fallbackUserCache);
  return fallbackUserCache;
}

function writeStartupErrorLog(errorLike) {
  try {
    const dir = app.getPath("userData");
    fs.mkdirSync(dir, { recursive: true });
    const logPath = path.join(dir, "startup-error.log");
    const stamp = new Date().toISOString();
    const details = String(errorLike?.stack || errorLike?.message || errorLike || "");
    fs.appendFileSync(logPath, `\n[${stamp}] ${details}\n`, "utf8");
    return logPath;
  } catch {
    return "";
  }
}

function quarantineCorruptedJsonCache() {
  const cacheDir = process.env.OFFLINE_CACHE_DIR || getWritableCacheDir();
  const files = [
    "assistant-config.json",
    "sales-segments-config.json",
    "email-report-config.json",
    "email-report-state.json",
    "update-config.json",
    "update-build-progress.json",
    "access-control.json",
    "vpn-config.json",
    "autopilot-config.json",
    "autopilot-state.json",
    "autopilot-runs.json",
    "autopilot-tasks.json",
    "autopilot-quota.json",
  ];
  let renamed = 0;
  for (const file of files) {
    const target = path.join(cacheDir, file);
    if (!fs.existsSync(target)) continue;
    try {
      const raw = String(fs.readFileSync(target, "utf8") || "").trim();
      if (!raw) {
        const backup = `${target}.empty-${Date.now()}.bak`;
        fs.renameSync(target, backup);
        renamed += 1;
        continue;
      }
      JSON.parse(raw);
    } catch {
      try {
        const backup = `${target}.corrupt-${Date.now()}.bak`;
        fs.renameSync(target, backup);
        renamed += 1;
      } catch {
        // ignore per-file errors
      }
    }
  }
  return { cacheDir, renamed };
}

function isParseLikeStartupError(errorLike) {
  const msg = String(errorLike?.message || errorLike || "").toLowerCase();
  const stack = String(errorLike?.stack || "").toLowerCase();
  if (msg.includes("unexpected end of input")) return true;
  if (msg.includes("unterminated")) return true;
  if (msg.includes("unexpected token")) return true;
  if (msg.includes("syntaxerror:")) return true;
  return stack.includes("compilesourcetextmodule");
}

function readFilePreview(filePath) {
  try {
    const raw = String(fs.readFileSync(filePath, "utf8") || "");
    const clean = raw.replace(/^\uFEFF/, "").trimStart();
    return clean.slice(0, 180).replace(/\s+/g, " ");
  } catch (error) {
    return `[unreadable] ${String(error?.message || error || "")}`;
  }
}

function collectServerStartupDiagnostics() {
  try {
    const srvDir = serverDir();
    const supervisorPath = path.join(srvDir, "supervisor.js");
    const indexPath = path.join(srvDir, "index.js");
    const payload = {
      srvDir,
      appIsPackaged: !!app.isPackaged,
      offlineCacheDir: String(process.env.OFFLINE_CACHE_DIR || getWritableCacheDir()),
      supervisorPath,
      indexPath,
      supervisorPreview: readFilePreview(supervisorPath),
      indexPreview: readFilePreview(indexPath),
    };
    return JSON.stringify(payload, null, 2);
  } catch (error) {
    return `diagnostics unavailable: ${String(error?.message || error || "")}`;
  }
}

async function startServices() {
  if (servicesStarted) return;
  try {
    const srvDir = serverDir();
    if (app.isPackaged) {
      const preferredCache = isServiceBackendMode
        ? (process.env.OFFLINE_CACHE_DIR || getDefaultServiceCacheDir())
        : (process.env.OFFLINE_CACHE_DIR || getWritableCacheDir());
      const writableCache = resolveWritableCacheDir(preferredCache);
      process.env.OFFLINE_CACHE_DIR = writableCache;
      process.env.DOTENV_CONFIG_PATH = process.env.DOTENV_CONFIG_PATH || path.join(srvDir, ".env");
    }
    // This function always imports index.js itself right below, so supervisor.js's
    // own auto-spawned Backend/UI children are redundant here -- worse, startBackend()
    // calls killPortWindows() which force-kills whatever process currently owns the
    // port, and that's frequently THIS process once its own listener below wins the
    // race, silently terminating the whole app before the window ever appears.
    process.env.SUPERVISOR_AUTOSTART = "0";
    await import(pathToFileURL(path.join(srvDir, "supervisor.js")).href);
    await import(pathToFileURL(path.join(srvDir, "index.js")).href);
    servicesStarted = true;
  } catch (err) {
    let startupError = err;
    const parseLike = isParseLikeStartupError(err);
    if (parseLike) {
      try {
        const cleanup = quarantineCorruptedJsonCache();
        const srvDir = serverDir();
        await import(pathToFileURL(path.join(srvDir, "supervisor.js")).href);
        await import(pathToFileURL(path.join(srvDir, "index.js")).href);
        servicesStarted = true;
        return;
      } catch (retryError) {
        startupError = retryError || startupError;
        const cleanupInfo = (() => {
          try {
            const c = quarantineCorruptedJsonCache();
            return `cache cleanup renamed=${Number(c?.renamed || 0)} dir=${String(c?.cacheDir || "")}`;
          } catch {
            return "cache cleanup info unavailable";
          }
        })();
        writeStartupErrorLog(`${cleanupInfo}\n${collectServerStartupDiagnostics()}`);
      }
    }
    const logPath = writeStartupErrorLog(startupError);
    if (isServiceBackendMode) return;
    const details = String(startupError?.stack || startupError?.message || startupError || "").split("\n").slice(0, 8).join("\n");
    const footer = logPath ? `\n\nLog: ${logPath}` : "";
    dialog.showErrorBox("House Insight", `Impossible de demarrer les services:\n${details}${footer}`);
  }
}

function hideWindowToTray() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try { mainWindow.setSkipTaskbar(true); } catch {}
  try { mainWindow.hide(); } catch {}
}

function restoreWindowFromTray() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow({ startHidden: false });
    return;
  }
  try { mainWindow.setSkipTaskbar(false); } catch {}
  if (mainWindow.isMinimized()) {
    try { mainWindow.restore(); } catch {}
  }
  try { mainWindow.show(); } catch {}
  try { mainWindow.focus(); } catch {}
}

function quitExplicitly() {
  isQuitting = true;
  app.quit();
}

function getTinyFallbackTrayIcon() {
  const pixelDataUrl = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/a4YAAAAASUVORK5CYII=";
  try {
    const img = nativeImage.createFromDataURL(pixelDataUrl);
    const out = img.resize({ width: 16, height: 16 });
    if (!out.isEmpty()) return out;
  } catch {}
  return nativeImage.createEmpty();
}

async function resolveTrayIcon() {
  try {
    const fileIcon = await app.getFileIcon(process.execPath, { size: "small" });
    if (fileIcon && !fileIcon.isEmpty()) return fileIcon;
  } catch {}
  return getTinyFallbackTrayIcon();
}

function applyDefaultStartupPreference() {
  if (process.platform !== "win32") return;
  const pref = readStartupPref();
  if (pref?.initialized) return;
  try {
    app.setLoginItemSettings({
      openAtLogin: true,
      args: STARTUP_ARGS,
    });
    writeStartupPref({
      initialized: true,
      enabled: true,
      updatedAt: new Date().toISOString(),
    });
  } catch {}
}

function readDesktopStartupSettings() {
  const supported = process.platform === "win32";
  if (!supported) {
    return {
      ok: true,
      supported: false,
      launchAtStartupBackground: false,
      openAtLogin: false,
      args: STARTUP_ARGS.slice(),
      platform: process.platform,
    };
  }
  try {
    const current = app.getLoginItemSettings({ args: STARTUP_ARGS });
    const enabled = !!current?.openAtLogin;
    return {
      ok: true,
      supported: true,
      launchAtStartupBackground: enabled,
      openAtLogin: enabled,
      args: STARTUP_ARGS.slice(),
      platform: process.platform,
    };
  } catch (error) {
    return {
      ok: false,
      supported: true,
      launchAtStartupBackground: false,
      openAtLogin: false,
      args: STARTUP_ARGS.slice(),
      platform: process.platform,
      message: String(error?.message || "Lecture démarrage impossible."),
    };
  }
}

function writeDesktopStartupSettings(enabled) {
  if (process.platform !== "win32") {
    return {
      ok: false,
      supported: false,
      message: "Option disponible uniquement sur Windows.",
    };
  }
  try {
    app.setLoginItemSettings({
      openAtLogin: !!enabled,
      args: STARTUP_ARGS,
    });
    writeStartupPref({
      initialized: true,
      enabled: !!enabled,
      updatedAt: new Date().toISOString(),
    });
    return {
      ...readDesktopStartupSettings(),
      ok: true,
    };
  } catch (error) {
    return {
      ok: false,
      supported: true,
      message: String(error?.message || "Enregistrement démarrage impossible."),
    };
  }
}

const MODULE_WINDOW_CONFIG = {
  images: {
    title: "Médiathèque — House Insight",
    width: 1560,
    height: 940,
    minWidth: 1200,
    minHeight: 760,
  },
  labels: {
    title: "Étiquettes — House Insight",
    width: 1480,
    height: 920,
    minWidth: 1120,
    minHeight: 740,
  },
  "template-gen": {
    title: "Template Generator — House Insight",
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
  },
  inventory: {
    title: "Inventaire — House Insight",
    width: 1280,
    height: 880,
    minWidth: 900,
    minHeight: 640,
  },
};

// Cahier d'encaissement : page servie par l'API (/cahier-encaissement), même session que House Insight.
function openCahierWindow() {
  const existing = moduleWindows.cahier;
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    existing.show();
    existing.focus();
    return;
  }
  const win = new BrowserWindow({
    width: 1100,
    height: 860,
    minWidth: 760,
    minHeight: 560,
    title: "Cahier d'encaissement — House Insight",
    autoHideMenuBar: true,
    backgroundColor: "#f4f6f9",
    show: false,
    icon: resolveWindowIcon(),
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  moduleWindows.cahier = win;
  win.once("ready-to-show", () => { win.show(); win.focus(); });
  win.on("closed", () => { if (moduleWindows.cahier === win) delete moduleWindows.cahier; });
  win.loadURL(`${remoteServerUrl || "http://127.0.0.1:4000"}/cahier-encaissement`);
}

function openModuleWindow(moduleId) {
  const cfg = MODULE_WINDOW_CONFIG[moduleId];
  if (!cfg) return { ok: false, message: `Module inconnu : ${moduleId}` };

  // Si la fenêtre est déjà ouverte, on la ramène au premier plan
  const existing = moduleWindows[moduleId];
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    existing.show();
    existing.focus();
    return { ok: true, reused: true };
  }

  const win = new BrowserWindow({
    width: cfg.width,
    height: cfg.height,
    minWidth: cfg.minWidth,
    minHeight: cfg.minHeight,
    title: cfg.title,
    autoHideMenuBar: true,
    backgroundColor: "#f4f6f9",
    show: false,
    icon: resolveWindowIcon(),
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      preload: preloadPath(),
    },
  });

  moduleWindows[moduleId] = win;

  win.once("ready-to-show", () => {
    win.show();
    win.focus();
  });

  win.on("closed", () => {
    if (moduleWindows[moduleId] === win) delete moduleWindows[moduleId];
  });

  loadAppInWindow(win, { standalone: moduleId, mode: "desktop" });

  return { ok: true, reused: false };
}

// --- Bulle sur le bureau ------------------------------------------------------
// Petite fenêtre transparente, toujours au premier plan, qui affiche la mascotte et les encaissements
// du jour (page /app/?standalone=bulle, même session que House Insight). Activable par poste depuis
// le menu de l'icône ; position et choix mémorisés dans bulle-widget.json.
// Les zones transparentes laissent passer la souris : la page signale quand le curseur est sur
// Bulle ou sa bulle (bulle:set-interactive), et déplace la fenêtre elle-même (bulle:drag-by).
const BULLE_PREF_FILENAME = "bulle-widget.json";
// Assez haut pour la barre de recherche et ses suggestions ; le vide autour reste traversé par la souris.
const BULLE_SIZE = { width: 420, height: 380 };
// Avec la fiche article à côté de Bulle : colonne de la mascotte (122 px) + fiche de 460 px + marge.
const BULLE_EXPANDED_SIZE = { width: 588, height: 860 };
// Taille minimale quand l'utilisateur redimensionne la fiche (poignée en haut à droite).
const BULLE_EXPANDED_MIN_SIZE = { width: 122 + 340, height: 420 };
let bulleWindow = null;
let bulleRestorePos = null; // position de la fenêtre réduite, renseignée tant que la fiche est ouverte

function bullePrefPath() {
  return path.join(app.getPath("userData"), BULLE_PREF_FILENAME);
}

function readBullePref() {
  try {
    const json = JSON.parse(fs.readFileSync(bullePrefPath(), "utf8"));
    return json && typeof json === "object" ? json : {};
  } catch {
    return {};
  }
}

function writeBullePref(patch) {
  const next = { ...readBullePref(), ...patch };
  try {
    fs.mkdirSync(path.dirname(bullePrefPath()), { recursive: true });
    fs.writeFileSync(bullePrefPath(), JSON.stringify(next, null, 2), "utf8");
  } catch {}
  return next;
}

// Position mémorisée si elle tombe encore sur un écran (écran débranché, résolution changée), sinon en bas à gauche.
function resolveBullePosition() {
  const pref = readBullePref();
  if (Number.isFinite(pref.x) && Number.isFinite(pref.y)) {
    const visible = screen.getAllDisplays().some(({ workArea: wa }) => (
      pref.x + 80 > wa.x && pref.x < wa.x + wa.width - 80 && pref.y >= wa.y - 40 && pref.y < wa.y + wa.height - 80
    ));
    if (visible) return { x: Math.round(pref.x), y: Math.round(pref.y) };
  }
  const wa = screen.getPrimaryDisplay().workArea;
  return { x: wa.x + 12, y: wa.y + wa.height - BULLE_SIZE.height - 8 };
}

function isBulleSender(event) {
  return !!bulleWindow && !bulleWindow.isDestroyed() && event.sender === bulleWindow.webContents;
}

function showBulleWindow() {
  if (bulleWindow && !bulleWindow.isDestroyed()) {
    bulleWindow.showInactive();
    return;
  }
  const win = new BrowserWindow({
    ...BULLE_SIZE,
    ...resolveBullePosition(),
    title: "Bulle",
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    hasShadow: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      preload: preloadPath(),
    },
  });
  bulleWindow = win;
  win.setAlwaysOnTop(true, "floating");
  win.setIgnoreMouseEvents(true, { forward: true });
  win.once("ready-to-show", () => win.showInactive());
  win.on("closed", () => {
    if (bulleWindow === win) {
      bulleWindow = null;
      bulleRestorePos = null;
    }
  });
  // Lien "Boutique" de la fiche : navigateur du poste, pas une fenêtre Electron.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  loadAppInWindow(win, { standalone: "bulle", mode: "desktop" });
}

// Fiche ouverte : la fenêtre grandit vers le haut et la droite (Bulle reste en bas à gauche), en se
// décalant si elle sortirait de l'écran. Fiche fermée : retour à la taille et à la place d'origine.
function setBulleExpanded(expanded) {
  if (!bulleWindow || bulleWindow.isDestroyed() || expanded === !!bulleRestorePos) return;
  if (!expanded) {
    bulleWindow.setBounds({ ...bulleRestorePos, ...BULLE_SIZE });
    bulleRestorePos = null;
    return;
  }
  const [x, y] = bulleWindow.getPosition();
  bulleRestorePos = { x, y };
  const wa = screen.getDisplayMatching(bulleWindow.getBounds()).workArea;
  // Taille choisie par l'utilisateur (mémorisée), sinon taille par défaut.
  const pref = readBullePref();
  const prefW = Number(pref.sheetWidth);
  const prefH = Number(pref.sheetHeight);
  const wantW = Number.isFinite(prefW) ? Math.max(BULLE_EXPANDED_MIN_SIZE.width, prefW) : BULLE_EXPANDED_SIZE.width;
  const wantH = Number.isFinite(prefH) ? Math.max(BULLE_EXPANDED_MIN_SIZE.height, prefH) : BULLE_EXPANDED_SIZE.height;
  const width = Math.min(wantW, wa.width);
  const height = Math.min(wantH, wa.height);
  bulleWindow.setBounds({
    x: Math.max(wa.x, Math.min(x, wa.x + wa.width - width)),
    y: Math.max(wa.y, Math.min(y + BULLE_SIZE.height - height, wa.y + wa.height - height)),
    width,
    height,
  });
}

// Envoie un message à la fenêtre principale, après son chargement si elle vient d'être (re)créée.
function sendToMainWindow(channel, payload) {
  const wc = mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null;
  if (!wc) return;
  const send = () => setTimeout(() => { if (!wc.isDestroyed()) wc.send(channel, payload); }, 300);
  if (wc.isLoading()) wc.once("did-finish-load", send);
  else send();
}

// Ouvre la fiche choisie dans la recherche de Bulle (ou le catalogue filtré sur la saisie).
function openAppProduct(product) {
  restoreWindowFromTray();
  sendToMainWindow("desktop:open-product", {
    id: Number(product?.id) || 0,
    ref: String(product?.ref || "").slice(0, 80),
    query: String(product?.query || "").slice(0, 80),
  });
}

function setBulleEnabled(enabled) {
  writeBullePref({ enabled: !!enabled });
  if (enabled) {
    showBulleWindow();
  } else if (bulleWindow && !bulleWindow.isDestroyed()) {
    bulleWindow.close();
  }
  refreshTrayMenu();
}

function registerBulleIpcHandlers() {
  ipcMain.on("bulle:set-interactive", (event, interactive) => {
    if (!isBulleSender(event)) return;
    bulleWindow.setIgnoreMouseEvents(!interactive, { forward: true });
  });
  ipcMain.on("bulle:drag-by", (event, dx, dy) => {
    if (!isBulleSender(event)) return;
    const [x, y] = bulleWindow.getPosition();
    bulleWindow.setPosition(Math.round(x + (Number(dx) || 0)), Math.round(y + (Number(dy) || 0)));
  });
  ipcMain.on("bulle:drag-end", (event) => {
    if (!isBulleSender(event)) return;
    const { x, y, height } = bulleWindow.getBounds();
    // Déplacée fiche ouverte : on mémorise la place de la fenêtre réduite (même coin bas-gauche).
    const pos = { x, y: y + height - BULLE_SIZE.height };
    if (bulleRestorePos) bulleRestorePos = pos;
    writeBullePref(pos);
  });
  // Poignée de la fiche (coin haut-droit) : le coin bas-gauche (Bulle) reste fixe,
  // la fenêtre s'élargit vers la droite et grandit vers le haut, sans sortir de l'écran.
  ipcMain.on("bulle:resize-by", (event, dw, dh) => {
    if (!isBulleSender(event) || !bulleRestorePos) return;
    const { x, y, width, height } = bulleWindow.getBounds();
    const wa = screen.getDisplayMatching({ x, y, width, height }).workArea;
    const bottom = y + height;
    const maxW = Math.max(BULLE_EXPANDED_MIN_SIZE.width, wa.x + wa.width - x);
    const maxH = Math.max(BULLE_EXPANDED_MIN_SIZE.height, bottom - wa.y);
    const nextW = Math.round(Math.min(maxW, Math.max(BULLE_EXPANDED_MIN_SIZE.width, width + (Number(dw) || 0))));
    const nextH = Math.round(Math.min(maxH, Math.max(BULLE_EXPANDED_MIN_SIZE.height, height + (Number(dh) || 0))));
    if (nextW === width && nextH === height) return;
    bulleWindow.setBounds({ x, y: bottom - nextH, width: nextW, height: nextH });
  });
  ipcMain.on("bulle:resize-end", (event) => {
    if (!isBulleSender(event) || !bulleRestorePos) return;
    const { width, height } = bulleWindow.getBounds();
    writeBullePref({ sheetWidth: width, sheetHeight: height });
  });
  ipcMain.on("bulle:set-expanded", (event, expanded) => {
    if (!isBulleSender(event)) return;
    setBulleExpanded(!!expanded);
  });
  ipcMain.on("bulle:blur", (event) => {
    if (!isBulleSender(event)) return;
    bulleWindow.blur();
  });
  ipcMain.on("bulle:open-app", (event) => {
    if (!isBulleSender(event)) return;
    restoreWindowFromTray();
  });
  ipcMain.on("bulle:hide", (event) => {
    if (!isBulleSender(event)) return;
    setBulleEnabled(false);
  });
  // La barre de recherche a besoin du clavier : la fenêtre (créée inactive) prend le focus.
  ipcMain.on("bulle:focus", (event) => {
    if (!isBulleSender(event)) return;
    bulleWindow.focus();
  });
  // Suggestions : Bulle -> fenêtre principale (catalogue en mémoire) -> Bulle.
  ipcMain.on("bulle:search", (event, requestId, query) => {
    if (!isBulleSender(event)) return;
    const wc = mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null;
    if (!wc || wc.isLoading()) {
      event.sender.send("bulle:search-results", { requestId, query: String(query || "").trim(), results: [], catalogReady: false });
      return;
    }
    wc.send("desktop:bulle-search", { requestId, query: String(query || "").slice(0, 80) });
  });
  ipcMain.on("desktop:bulle-search-results", (event, payload) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return;
    if (bulleWindow && !bulleWindow.isDestroyed()) bulleWindow.webContents.send("bulle:search-results", payload || {});
  });
  ipcMain.on("bulle:open-product", (event, product) => {
    if (!isBulleSender(event)) return;
    openAppProduct(product);
  });
  ipcMain.on("bulle:show-menu", (event) => {
    if (!isBulleSender(event)) return;
    Menu.buildFromTemplate([
      { label: "Ouvrir House Insight", click: () => restoreWindowFromTray() },
      {
        label: "Rechercher un article…",
        click: () => { if (bulleWindow && !bulleWindow.isDestroyed()) bulleWindow.webContents.send("bulle:start-search"); },
      },
      { type: "separator" },
      { label: "Cahier d'encaissement", click: () => openCahierWindow() },
      { label: "Inventaire", click: () => openModuleWindow("inventory") },
      { label: "Étiquettes", click: () => openModuleWindow("labels") },
      { type: "separator" },
      { label: "Actualiser", click: () => { if (bulleWindow && !bulleWindow.isDestroyed()) bulleWindow.webContents.reload(); } },
      { type: "separator" },
      { label: "Masquer Bulle du bureau", click: () => setBulleEnabled(false) },
    ]).popup({ window: bulleWindow });
  });
}

// --- Studio Canva -------------------------------------------------------------
// Fenêtre partagée : à gauche le volet produits de la campagne (page /studio du serveur, même session
// que House Insight), à droite Canva (session « persist:canva » conservée : connexion une seule fois).
// Canva interdit son affichage dans une page web : seule l'application de bureau peut le juxtaposer.
const STUDIO_LEFT_WIDTH = 440;
let studio = null; // { win, left, right }
const studioFiles = new Map(); // url du volet -> chemin du fichier téléchargé
const studioBaseUrl = () => remoteServerUrl || "http://127.0.0.1:4000";
const studioUrl = (campaignId) => `${studioBaseUrl()}/studio/${campaignId ? `?campaign=${encodeURIComponent(campaignId)}` : ""}`;
const CANVA_POPUP_HOSTS = /^https:\/\/([a-z0-9-]+\.)*(canva\.com|google\.com|googleusercontent\.com|gstatic\.com|apple\.com|facebook\.com|microsoftonline\.com|live\.com|microsoft\.com)(:\d+)?\//i;

function setupCanvaView(view) {
  // Canva refuse certains navigateurs « intégrés » : on se présente comme Chrome.
  view.webContents.setUserAgent(view.webContents.getUserAgent().replace(/\s(Electron|House Insight|hubmarketing-ui)\/\S+/gi, ""));
  view.webContents.setWindowOpenHandler(({ url }) => {
    if (CANVA_POPUP_HOSTS.test(url)) {
      return { action: "allow", overrideBrowserWindowOptions: { autoHideMenuBar: true, webPreferences: { partition: "persist:canva" } } };
    }
    shell.openExternal(url);
    return { action: "deny" };
  });
}

// H-Social a son propre port sur le même serveur que House Insight.
const hsocialWindow = createHSocialWindow({
  baseUrl: () => `http://${new URL(studioBaseUrl()).hostname}:4320`,
  preload: preloadPath(),
  icon: resolveWindowIcon,
  setupCanvaView,
  isForeignCanvaView: (contents) => !!studio && !studio.win.isDestroyed() && contents === studio.right.webContents,
});

function openCanvaStudio(campaignId = "") {
  if (studio && !studio.win.isDestroyed()) {
    if (campaignId) studio.left.webContents.loadURL(studioUrl(campaignId));
    if (studio.win.isMinimized()) studio.win.restore();
    studio.win.show();
    studio.win.focus();
    return { ok: true, reused: true };
  }
  const win = new BaseWindow({
    width: 1680, height: 980, minWidth: 1100, minHeight: 700,
    title: "Studio Canva — House Insight", backgroundColor: "#f4f6f9", icon: resolveWindowIcon(), autoHideMenuBar: true,
  });
  const left = new WebContentsView({ webPreferences: { contextIsolation: true, sandbox: true, preload: preloadPath() } });
  const right = new WebContentsView({ webPreferences: { contextIsolation: true, sandbox: true, partition: "persist:canva" } });
  win.contentView.addChildView(left);
  win.contentView.addChildView(right);
  const layout = () => {
    const { width, height } = win.getContentBounds();
    const lw = Math.min(STUDIO_LEFT_WIDTH, Math.round(width * 0.4));
    left.setBounds({ x: 0, y: 0, width: lw, height });
    right.setBounds({ x: lw, y: 0, width: Math.max(0, width - lw), height });
  };
  layout();
  win.on("resize", layout);

  setupCanvaView(right);
  left.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: "deny" }; });
  // Téléchargements (dossier ZIP, exports Canva) : boîte « Enregistrer sous » standard.
  left.webContents.loadURL(studioUrl(campaignId));
  right.webContents.loadURL("https://www.canva.com/");

  win.on("closed", () => {
    try { left.webContents.close(); } catch {}
    try { right.webContents.close(); } catch {}
    studio = null;
  });
  studio = { win, left, right };
  return { ok: true, reused: false };
}

const isStudioSender = (event) => !!studio && !studio.win.isDestroyed() && event.sender === studio.left.webContents;
const safeStudioName = (name) => String(name || "image").replace(/[<>:"/\\|?*\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 90) || "image";
const IMAGE_EXT = { "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "image/gif": ".gif" };

// Télécharge une photo du volet (session House Insight) dans le dossier temporaire, nommée par la désignation.
async function studioDownload(sender, url, name) {
  if (!/^\/api\/campaigns\/[0-9a-f-]{36}\/studio\/image\/[^/?#]+$/i.test(url)) return null;
  if (studioFiles.has(url) && fs.existsSync(studioFiles.get(url))) return studioFiles.get(url);
  const res = await sender.session.fetch(`${studioBaseUrl()}${url}`);
  if (!res.ok) return null;
  const type = String(res.headers.get("content-type") || "").split(";")[0].trim();
  const dir = path.join(app.getPath("temp"), "house-insight-studio");
  fs.mkdirSync(dir, { recursive: true });
  let file = path.join(dir, `${safeStudioName(name)}${IMAGE_EXT[type] || ".jpg"}`);
  if ([...studioFiles.values()].includes(file)) file = file.replace(/(\.\w+)$/, ` ${url.split("/").pop()}$1`);
  fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  studioFiles.set(url, file);
  return file;
}

function registerStudioIpcHandlers() {
  ipcMain.handle("desktop:open-canva-studio", async (_event, campaignId) => openCanvaStudio(String(campaignId || "")));
  ipcMain.handle("desktop:open-hsocial", async () => hsocialWindow.open());
  hsocialWindow.registerIpc();
  ipcMain.handle("studio:prefetch", async (event, items) => {
    if (!isStudioSender(event)) return { ok: false };
    const missing = [];
    const list = (Array.isArray(items) ? items : []).slice(0, 500);
    for (let i = 0; i < list.length; i += 4) {
      await Promise.all(list.slice(i, i + 4).map(async ({ url, name }) => {
        try { if (!(await studioDownload(event.sender, String(url || ""), name))) missing.push(url); } catch { missing.push(url); }
      }));
    }
    return { ok: true, missing };
  });
  ipcMain.on("studio:start-drag", (event, url) => {
    if (!isStudioSender(event)) return;
    const file = studioFiles.get(String(url || ""));
    if (!file || !fs.existsSync(file)) return;
    let icon = nativeImage.createFromPath(file);
    icon = icon.isEmpty() ? nativeImage.createFromPath(resolveWindowIcon() || "") : icon.resize({ width: 96 });
    event.sender.startDrag({ file, icon });
  });
  ipcMain.handle("studio:copy-image", async (event, url, name) => {
    if (!isStudioSender(event)) return { ok: false };
    const file = await studioDownload(event.sender, String(url || ""), name).catch(() => null);
    const img = file ? nativeImage.createFromPath(file) : null;
    if (!img || img.isEmpty()) return { ok: false };
    clipboard.writeImage(img);
    return { ok: true };
  });
}

function registerDesktopIpcHandlers() {
  registerStudioIpcHandlers();
  registerBulleIpcHandlers();
  ipcMain.handle("desktop:get-startup-settings", async () => readDesktopStartupSettings());
  ipcMain.handle("desktop:set-launch-at-startup-background", async (_event, enabled) => (
    writeDesktopStartupSettings(!!enabled)
  ));
  ipcMain.handle("desktop:quit-app", async () => {
    quitExplicitly();
    return { ok: true };
  });
  ipcMain.handle("desktop:open-module-window", async (_event, moduleId) => {
    return openModuleWindow(String(moduleId || ""));
  });
}

function buildTrayMenu() {
  return Menu.buildFromTemplate([
    {
      label: "Restaurer",
      click: () => restoreWindowFromTray(),
    },
    {
      label: "Studio Canva",
      click: () => openCanvaStudio(),
    },
    {
      label: "H-Social",
      click: () => hsocialWindow.open(),
    },
    {
      label: "Bulle sur le bureau",
      type: "checkbox",
      checked: !!readBullePref().enabled,
      click: (item) => setBulleEnabled(item.checked),
    },
    { type: "separator" },
    {
      label: "Quitter",
      click: () => quitExplicitly(),
    },
  ]);
}

function refreshTrayMenu() {
  if (!tray) return;
  try { tray.setContextMenu(buildTrayMenu()); } catch {}
}

async function createTray() {
  if (tray || isServiceBackendMode) return;
  const icon = await resolveTrayIcon();
  tray = new Tray(icon);
  tray.setToolTip(TRAY_TOOLTIP);
  tray.setContextMenu(buildTrayMenu());
  tray.on("right-click", () => {
    try { tray.popUpContextMenu(buildTrayMenu()); } catch {}
  });
  tray.on("double-click", () => {
    restoreWindowFromTray();
  });
}

function createWindow({ startHidden = false } = {}) {
  const win = new BrowserWindow({
    width: 1600,
    height: 950,
    minWidth: 1200,
    minHeight: 760,
    autoHideMenuBar: true,
    backgroundColor: "#f4f6f9",
    show: !startHidden,
    icon: resolveWindowIcon(),
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      preload: preloadPath(),
    },
  });
  mainWindow = win;
  if (startHidden) {
    try { win.setSkipTaskbar(true); } catch {}
  } else {
    try { win.setSkipTaskbar(false); } catch {}
  }

  win.on("close", (event) => {
    if (isQuitting || isServiceBackendMode) return;
    event.preventDefault();
    hideWindowToTray();
  });

  win.on("closed", () => {
    if (mainWindow === win) mainWindow = null;
  });

  loadAppInWindow(win, {
    mode: "desktop",
    startupLog: path.join(app.getPath("userData"), "startup-error.log"),
  });
}

app.whenReady().then(async () => {
  if (process.platform === "win32") {
    app.setAppUserModelId("com.hubmarketing.desktop");
  }
  registerDesktopIpcHandlers();
  configureServiceModeEnv();
  if (!isServiceBackendMode) {
    const configuredUrl = resolveRemoteServerUrl();
    if (isCentralServerMachine()) {
      // Sur le serveur central, le port 4000 appartient à la tâche HouseInsightBackendTask :
      // ne jamais démarrer l'API embarquée (elle prendrait le port avec un dossier de données vide).
      remoteServerUrl = configuredUrl || "http://127.0.0.1:4000";
      for (let i = 0; i < 36 && !(await probeRemoteServer(remoteServerUrl)); i++) {
        await new Promise((resolve) => setTimeout(resolve, 5000));
      }
    } else if (configuredUrl && await probeRemoteServer(configuredUrl)) {
      remoteServerUrl = configuredUrl;
    }
  }
  // En mode client léger, l'API tourne sur le serveur central : pas de services locaux.
  if (!remoteServerUrl) await startServices();
  if (!isServiceBackendMode) {
    applyDefaultStartupPreference();
    await createTray();
    createWindow({ startHidden: shouldStartHidden });
    if (readBullePref().enabled) showBulleWindow();
  }

  app.on("activate", () => {
    if (isServiceBackendMode) return;
    if (!mainWindow || mainWindow.isDestroyed()) {
      createWindow({ startHidden: false });
      return;
    }
    restoreWindowFromTray();
  });
});

app.on("window-all-closed", () => {
  if (isServiceBackendMode) return;
  if (isQuitting && process.platform !== "darwin") app.quit();
});

app.on("before-quit", () => {
  isQuitting = true;
});
