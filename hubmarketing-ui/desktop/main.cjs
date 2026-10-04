const path = require("path");
const fs = require("fs");
const { app, BrowserWindow, Menu, Tray, dialog, ipcMain, nativeImage } = require("electron");
const { pathToFileURL } = require("url");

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
};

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

function registerDesktopIpcHandlers() {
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

async function createTray() {
  if (tray || isServiceBackendMode) return;
  const icon = await resolveTrayIcon();
  tray = new Tray(icon);
  tray.setToolTip(TRAY_TOOLTIP);
  const menu = Menu.buildFromTemplate([
    {
      label: "Restaurer",
      click: () => restoreWindowFromTray(),
    },
    { type: "separator" },
    {
      label: "Quitter",
      click: () => quitExplicitly(),
    },
  ]);
  tray.setContextMenu(menu);
  tray.on("right-click", () => {
    try { tray.popUpContextMenu(menu); } catch {}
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
