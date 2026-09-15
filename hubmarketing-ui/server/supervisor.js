import "dotenv/config";
import express from "express";
import cors from "cors";
import { spawn, execSync } from "child_process";
import { existsSync, mkdirSync, openSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";

const app = express();
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PREFERRED_UI_DIR = process.env.HUBMARKETING_PROJECT_DIR || "E:\\HubMarketing\\hubmarketing-ui";
const FALLBACK_UI_DIR = path.resolve(__dirname, "..");
const UI_DIR = existsSync(path.join(PREFERRED_UI_DIR, "package.json")) ? PREFERRED_UI_DIR : FALLBACK_UI_DIR;
const PROJECT_ROOT = path.resolve(UI_DIR, "..");
const LOG_DIR = path.join(PROJECT_ROOT, "logs");
try { mkdirSync(LOG_DIR, { recursive: true }); } catch {}

// Auto-restart tuning: cap restart attempts within a rolling window so a
// persistently broken process doesn't spin-loop forever and hide the real
// error -- after the cap is hit we stop trying and surface it in /status.
const AUTO_RESTART_MAX_ATTEMPTS = 5;
const AUTO_RESTART_WINDOW_MS = 5 * 60 * 1000;
const AUTO_RESTART_DELAY_MS = 2000;
const HEALTH_CHECK_INTERVAL_MS = 20000;
const HEALTH_CHECK_TIMEOUT_MS = 5000;
const AUTO_START_ON_BOOT = String(process.env.SUPERVISOR_AUTOSTART ?? "1") !== "0";

const SUPERVISOR_PORT = Number(process.env.SUPERVISOR_PORT || 4010);
const API_PORT = Number(process.env.PORT || 4000);
const UI_PORT = Number(process.env.UI_PORT || 5173);
const LISTEN_HOST = String(process.env.LISTEN_HOST || "0.0.0.0").trim() || "0.0.0.0";
const UI_MODE = String(process.env.UI_MODE || "preview").trim().toLowerCase();
const ENV_CORS_ORIGIN = process.env.CORS_ORIGIN || "";
const DEFAULT_ALLOWED_ORIGINS = [
  "http://127.0.0.1:5173",
  "http://127.0.0.1:5174",
  "http://localhost:5173",
  "http://localhost:5174",
  "http://127.0.0.1:4011",
  "http://localhost:4011",
  "http://127.0.0.1:4010",
  "http://localhost:4010",
];
const allowedOrigins = [
  ...new Set([
    ...DEFAULT_ALLOWED_ORIGINS,
    ...ENV_CORS_ORIGIN.split(",").map((s) => s.trim()).filter(Boolean),
  ]),
];

app.use(
  cors({
    origin(origin, callback) {
      if (!origin) return callback(null, true);
      if (allowedOrigins.includes(origin)) return callback(null, true);
      return callback(new Error(`CORS blocked for origin: ${origin}`));
    },
  })
);
app.use(express.json());

let backendProc = null;
let backendStartedAt = null;
let uiProc = null;
let uiStartedAt = null;

// Rolling-window restart attempt timestamps, used to cap crash-loop retries.
let backendRestartAttempts = [];
let uiRestartAttempts = [];
let backendLastError = "";
let uiLastError = "";
let backendAutoRestartDisabled = false;
let uiAutoRestartDisabled = false;

function isProcRunning(p) {
  return !!p && !p.killed;
}

function killPortWindows(port) {
  try {
    const out = execSync(
      `powershell -NoProfile -Command "$c=Get-NetTCPConnection -LocalPort ${Number(
        port
      )} -State Listen -ErrorAction SilentlyContinue; if($c){$c | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }}"`,
      { stdio: "pipe" }
    );
    return String(out || "").trim();
  } catch {
    return "";
  }
}

async function isHttpUp(url, timeoutMs = HEALTH_CHECK_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: controller.signal });
    return !!r;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function isBackendRunning() {
  return isProcRunning(backendProc);
}

function isUiRunning() {
  return isProcRunning(uiProc);
}

function pruneOldAttempts(attempts) {
  const cutoff = Date.now() - AUTO_RESTART_WINDOW_MS;
  return attempts.filter((ts) => ts > cutoff);
}

function openLogFd(fileName) {
  try {
    return openSync(path.join(LOG_DIR, fileName), "a");
  } catch {
    return "ignore";
  }
}

// Each spawned process instance carries its own `_stopRequested` flag (set
// right before we kill it on purpose) so the exit handler can tell a
// deliberate stop apart from a crash -- a shared/global flag would race
// during restart (old process's delayed exit event landing after the new
// process has already started, wrongly clearing its state or, worse,
// wrongly triggering a second auto-restart on top of the new process).
function scheduleAutoRestart(target) {
  const isBackend = target === "backend";
  const attempts = isBackend ? backendRestartAttempts : uiRestartAttempts;
  const pruned = pruneOldAttempts(attempts);

  if (pruned.length >= AUTO_RESTART_MAX_ATTEMPTS) {
    if (isBackend) { backendAutoRestartDisabled = true; backendRestartAttempts = pruned; }
    else { uiAutoRestartDisabled = true; uiRestartAttempts = pruned; }
    console.error(`[supervisor] ${target} crashed ${pruned.length} times in ${AUTO_RESTART_WINDOW_MS / 1000}s -- giving up on auto-restart. Fix the underlying issue and restart manually.`);
    return;
  }

  pruned.push(Date.now());
  if (isBackend) backendRestartAttempts = pruned; else uiRestartAttempts = pruned;
  console.warn(`[supervisor] ${target} exited unexpectedly, auto-restarting in ${AUTO_RESTART_DELAY_MS}ms (attempt ${pruned.length}/${AUTO_RESTART_MAX_ATTEMPTS})`);
  setTimeout(() => {
    if (isBackend) startBackend(); else startUi();
  }, AUTO_RESTART_DELAY_MS);
}

function startBackend() {
  if (isBackendRunning()) return { ok: true, message: "Backend already running (managed)" };
  try {
    if (process.platform === "win32") {
      killPortWindows(API_PORT);
    }
    const outFd = openLogFd("api-supervised-out.log");
    const errFd = openLogFd("api-supervised-err.log");
    const proc = spawn(process.execPath, [path.join(__dirname, "index.js")], {
      cwd: __dirname,
      detached: false,
      stdio: ["ignore", outFd, errFd],
      windowsHide: true,
      // process.execPath is the packaged Electron binary, not a plain node.exe --
      // without this flag it boots a full second Chromium/GPU instance instead of
      // running index.js as a script, which destabilizes the main app process.
      env: { ...process.env, PORT: String(API_PORT), ELECTRON_RUN_AS_NODE: "1" },
    });
    proc._stopRequested = false;
    backendProc = proc;
    backendStartedAt = new Date();
    proc.on("exit", (code, signal) => {
      if (backendProc === proc) { backendProc = null; backendStartedAt = null; }
      if (proc._stopRequested) return;
      backendLastError = `exit code=${code} signal=${signal || "none"}`;
      scheduleAutoRestart("backend");
    });
    proc.on("error", (err) => {
      backendLastError = `spawn error: ${err.message}`;
      console.error(`[supervisor] backend spawn error: ${err.message}`);
    });
    return { ok: true, message: "Backend start requested" };
  } catch (error) {
    return { ok: false, message: `Backend start failed: ${error.message}` };
  }
}

function stopBackend() {
  backendAutoRestartDisabled = false;
  backendRestartAttempts = [];
  if (process.platform === "win32") {
    killPortWindows(API_PORT);
  }
  try {
    if (isBackendRunning()) {
      backendProc._stopRequested = true;
      backendProc.kill("SIGTERM");
    }
  } catch {
    // ignore
  }
  backendProc = null;
  backendStartedAt = null;
  return { ok: true, message: "Backend stop requested" };
}

function startUi() {
  if (isUiRunning()) return { ok: true, message: "UI already running (managed)" };
  try {
    if (process.platform === "win32") {
      killPortWindows(UI_PORT);
    }
    const isWin = process.platform === "win32";
    const uiCmd = isWin ? "cmd.exe" : "npm";
    const extra = ["--", "--host", "0.0.0.0", "--port", String(UI_PORT), "--strictPort"];
    const distReady = existsSync(path.join(UI_DIR, "dist", "index.html"));
    const preferredMode = UI_MODE === "dev" ? "dev" : "preview";
    const script = preferredMode === "preview" && !distReady ? "dev" : preferredMode;
    const uiArgs = isWin ? ["/c", "npm", "run", script, ...extra] : ["run", script, ...extra];
    const outFd = openLogFd("ui-supervised-out.log");
    const errFd = openLogFd("ui-supervised-err.log");
    const proc = spawn(uiCmd, uiArgs, {
      cwd: UI_DIR,
      detached: false,
      stdio: ["ignore", outFd, errFd],
      windowsHide: true,
      env: { ...process.env },
    });
    proc._stopRequested = false;
    uiProc = proc;
    uiStartedAt = new Date();
    proc.on("exit", (code, signal) => {
      if (uiProc === proc) { uiProc = null; uiStartedAt = null; }
      if (proc._stopRequested) return;
      uiLastError = `exit code=${code} signal=${signal || "none"}`;
      scheduleAutoRestart("ui");
    });
    proc.on("error", (err) => {
      uiLastError = `spawn error: ${err.message}`;
      console.error(`[supervisor] UI spawn error: ${err.message}`);
    });
    return {
      ok: true,
      message: script === "preview"
        ? "UI start requested (preview LAN/web mode)"
        : "UI start requested (dev mode)",
      mode: script,
    };
  } catch (error) {
    uiProc = null;
    uiStartedAt = null;
    return { ok: false, message: `UI start failed: ${error.message}` };
  }
}

function stopUi() {
  uiAutoRestartDisabled = false;
  uiRestartAttempts = [];
  if (process.platform === "win32") {
    killPortWindows(UI_PORT);
  }
  try {
    if (isUiRunning()) {
      uiProc._stopRequested = true;
      uiProc.kill("SIGTERM");
    }
  } catch {
    // ignore
  }
  uiProc = null;
  uiStartedAt = null;
  return { ok: true, message: "UI stop requested" };
}

function restartBackend() {
  backendAutoRestartDisabled = false;
  backendRestartAttempts = [];
  backendLastError = "";
  stopBackend();
  return startBackend();
}

function restartUi() {
  uiAutoRestartDisabled = false;
  uiRestartAttempts = [];
  uiLastError = "";
  stopUi();
  return startUi();
}

// Distinct from scheduleAutoRestart: this fires when the process handle is
// still alive but stops answering HTTP (a real hang, not a crash), so there
// is no 'exit' event to react to -- the health check loop below has to
// notice and force the restart itself. Still goes through the same rolling
// attempt cap so a process that hangs repeatedly eventually gets flagged
// instead of being silently restarted forever.
function forceRestartForHang(target) {
  const isBackend = target === "backend";
  const proc = isBackend ? backendProc : uiProc;
  if (!proc) return;
  const attempts = isBackend ? backendRestartAttempts : uiRestartAttempts;
  const pruned = pruneOldAttempts(attempts);

  if (pruned.length >= AUTO_RESTART_MAX_ATTEMPTS) {
    if (isBackend) { backendAutoRestartDisabled = true; backendRestartAttempts = pruned; }
    else { uiAutoRestartDisabled = true; uiRestartAttempts = pruned; }
    console.error(`[supervisor] ${target} hung ${pruned.length} times in ${AUTO_RESTART_WINDOW_MS / 1000}s -- giving up on auto-restart. Fix the underlying issue and restart manually.`);
    return;
  }

  pruned.push(Date.now());
  if (isBackend) backendRestartAttempts = pruned; else uiRestartAttempts = pruned;
  console.warn(`[supervisor] ${target} is unresponsive (process alive, HTTP not answering) -- forcing restart`);
  const errMsg = "unresponsive (health check timeout)";
  if (isBackend) backendLastError = errMsg; else uiLastError = errMsg;

  proc._stopRequested = true;
  try { proc.kill("SIGTERM"); } catch {}
  if (isBackend) { backendProc = null; backendStartedAt = null; }
  else { uiProc = null; uiStartedAt = null; }

  setTimeout(() => {
    if (isBackend) startBackend(); else startUi();
  }, AUTO_RESTART_DELAY_MS);
}

let backendHealthFailures = 0;
let uiHealthFailures = 0;
const HEALTH_FAILURE_THRESHOLD = 3;

async function healthCheckTick() {
  if (isBackendRunning() && !backendAutoRestartDisabled) {
    const up = await isHttpUp(`http://127.0.0.1:${API_PORT}/`);
    if (up) {
      backendHealthFailures = 0;
    } else {
      backendHealthFailures += 1;
      if (backendHealthFailures >= HEALTH_FAILURE_THRESHOLD) {
        backendHealthFailures = 0;
        forceRestartForHang("backend");
      }
    }
  } else {
    backendHealthFailures = 0;
  }

  if (isUiRunning() && !uiAutoRestartDisabled) {
    const up = await isHttpUp(`http://127.0.0.1:${UI_PORT}/`);
    if (up) {
      uiHealthFailures = 0;
    } else {
      uiHealthFailures += 1;
      if (uiHealthFailures >= HEALTH_FAILURE_THRESHOLD) {
        uiHealthFailures = 0;
        forceRestartForHang("ui");
      }
    }
  } else {
    uiHealthFailures = 0;
  }
}

setInterval(() => {
  healthCheckTick().catch((err) => console.error(`[supervisor] health check error: ${err.message}`));
}, HEALTH_CHECK_INTERVAL_MS);

function startAll() {
  const b = startBackend();
  const u = startUi();
  return {
    ok: !!(b?.ok && u?.ok),
    message: b?.ok && u?.ok ? "UI + Backend started" : "Start all completed with warnings",
    backend: b,
    ui: u,
  };
}

function stopAll() {
  const u = stopUi();
  const b = stopBackend();
  return { ok: true, message: "UI + Backend stopped", backend: b, ui: u };
}

function restartAll() {
  const u = restartUi();
  const b = restartBackend();
  return {
    ok: !!(b?.ok && u?.ok),
    message: b?.ok && u?.ok ? "UI + Backend restarted" : "Restart all completed with warnings",
    backend: b,
    ui: u,
  };
}

const CONTROL_HTML = `<!doctype html>
<html lang="fr">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>House Insight - Service Control</title>
  <style>
    :root{
      --bg:#090b12;
      --panel:#121826;
      --panel-2:#0f1522;
      --border:#273046;
      --text:#e5edf8;
      --muted:#9aa8c1;
      --ok:#22c55e;
      --err:#ef4444;
      --blue:#3b82f6;
    }
    *{box-sizing:border-box}
    body{
      margin:0;
      font-family:Inter,Segoe UI,Arial,sans-serif;
      color:var(--text);
      background:radial-gradient(circle at 12% 8%, #1b2740 0%, #0d1321 30%, var(--bg) 75%);
      min-height:100vh;
      display:grid;
      place-items:center;
      padding:24px;
    }
    .shell{
      width:min(980px,96vw);
      border:1px solid var(--border);
      background:linear-gradient(180deg, #121a2a 0%, #0e1422 100%);
      border-radius:18px;
      box-shadow:0 24px 90px rgba(0,0,0,.5);
      overflow:hidden;
    }
    .top{
      padding:16px 20px;
      border-bottom:1px solid var(--border);
      display:flex;
      align-items:center;
      justify-content:space-between;
      gap:12px;
    }
    .brand{font-size:18px;font-weight:900;letter-spacing:.06em}
    .subtitle{font-size:12px;color:var(--muted)}
    .grid{
      display:grid;
      grid-template-columns:1fr 1fr;
      gap:12px;
      padding:14px 18px 6px;
    }
    .card{
      background:var(--panel);
      border:1px solid var(--border);
      border-radius:12px;
      padding:12px;
    }
    .card h3{margin:0 0 8px;font-size:12px;color:var(--muted);text-transform:uppercase;letter-spacing:.08em}
    .line{display:flex;align-items:center;justify-content:space-between;gap:8px}
    .pill{
      border:1px solid var(--border);
      border-radius:999px;
      padding:5px 10px;
      font-size:11px;
      font-weight:700;
      background:var(--panel-2);
    }
    .dot{width:10px;height:10px;border-radius:999px;display:inline-block;margin-right:7px;vertical-align:middle}
    .ok{color:#b7f7c9}.ok .dot{background:var(--ok)}
    .off{color:#ffc1c1}.off .dot{background:var(--err)}
    .all{
      margin:10px 18px 6px;
      padding:11px 12px;
      border:1px solid var(--border);
      border-radius:10px;
      font-size:13px;
      font-weight:700;
      background:#0d1421;
    }
    .actions{padding:10px 18px 4px;display:grid;gap:8px}
    .row{display:flex;gap:8px;flex-wrap:wrap}
    button{
      border:1px solid transparent;
      border-radius:10px;
      padding:10px 12px;
      font-size:12px;
      font-weight:800;
      letter-spacing:.02em;
      cursor:pointer;
      color:#fff;
      min-width:160px;
    }
    .start{background:linear-gradient(135deg,#16a34a,#22c55e)}
    .stop{background:linear-gradient(135deg,#dc2626,#ef4444)}
    .restart{background:linear-gradient(135deg,#2563eb,#3b82f6)}
    .neutral{background:#334155;border-color:#475569}
    .open{background:#1d4ed8}
    .log{
      margin:10px 18px 12px;
      border:1px solid var(--border);
      border-radius:10px;
      background:#0b111d;
      min-height:40px;
      padding:10px 12px;
      font-size:12px;
      color:#dbe7fb;
      white-space:pre-wrap;
    }
    .ports{
      margin:0 18px 18px;
      font-size:11px;
      color:var(--muted);
      display:flex;
      gap:8px;
      flex-wrap:wrap;
    }
    code{
      background:#0f1a2e;
      color:#d7e6ff;
      border:1px solid #20314f;
      padding:2px 6px;
      border-radius:6px;
      font-size:11px;
    }
    @media (max-width: 760px){ .grid{grid-template-columns:1fr} button{min-width:unset;flex:1 1 140px} }
  </style>
</head>
<body>
  <div class="shell">
    <div class="top">
      <div>
        <div class="brand">HOUSE INSIGHT</div>
        <div class="subtitle">Console de pilotage UI + Backend</div>
      </div>
      <button class="open" style="min-width:120px" onclick="window.open('http://127.0.0.1:${UI_PORT}','_blank')">Ouvrir UI</button>
    </div>

    <div id="statusAll" class="all">Chargement...</div>

    <div class="grid">
      <div class="card">
        <h3>Backend API</h3>
        <div class="line">
          <div id="backendState" class="pill off"><span class="dot"></span>OFF</div>
          <div id="backendMeta" style="font-size:12px;color:var(--muted)">--</div>
        </div>
        <div id="backendErr" style="display:none;margin-top:8px;font-size:11px;color:#fecaca"></div>
      </div>
      <div class="card">
        <h3>Frontend UI</h3>
        <div class="line">
          <div id="uiState" class="pill off"><span class="dot"></span>OFF</div>
          <div id="uiMeta" style="font-size:12px;color:var(--muted)">--</div>
        </div>
        <div id="uiErr" style="display:none;margin-top:8px;font-size:11px;color:#fecaca"></div>
      </div>
    </div>

    <div class="actions">
      <div class="row">
        <button class="start" onclick="act('start-all')">Demarrer UI + Backend</button>
        <button class="restart" onclick="act('restart-all')">Redemarrer UI + Backend</button>
        <button class="stop" onclick="act('stop-all')">Arreter UI + Backend</button>
      </div>
      <div class="row">
        <button class="neutral" onclick="act('ui/start')">Demarrer UI</button>
        <button class="neutral" onclick="act('ui/stop')">Arreter UI</button>
        <button class="neutral" onclick="act('start')">Demarrer Backend</button>
        <button class="neutral" onclick="act('stop')">Arreter Backend</button>
      </div>
    </div>

    <div class="log" id="log">Pret.</div>

    <div class="ports">
      <span>API <code>http://127.0.0.1:${API_PORT}</code></span>
      <span>UI <code>http://127.0.0.1:${UI_PORT}</code></span>
      <span>Supervisor <code>http://127.0.0.1:${SUPERVISOR_PORT}</code></span>
    </div>
  </div>

  <script>
    const statusAllEl = document.getElementById('statusAll');
    const backendStateEl = document.getElementById('backendState');
    const backendMetaEl = document.getElementById('backendMeta');
    const uiStateEl = document.getElementById('uiState');
    const uiMetaEl = document.getElementById('uiMeta');
    const backendErrEl = document.getElementById('backendErr');
    const uiErrEl = document.getElementById('uiErr');
    const logEl = document.getElementById('log');

    function toMin(sec){ return Math.max(0, Math.floor((Number(sec)||0)/60)); }
    function setState(el, running){
      el.className = 'pill ' + (running ? 'ok' : 'off');
      el.innerHTML = '<span class="dot"></span>' + (running ? 'ON' : 'OFF');
    }
    function setErrPanel(el, info){
      const parts = [];
      if (info.autoRestartDisabled) parts.push('Auto-redemarrage desactive (trop de plantages) - redemarrer manuellement.');
      else if (info.restartAttempts > 0) parts.push('Redemarrages recents: ' + info.restartAttempts + '/' + info.restartAttemptsMax + '.');
      if (info.lastError) parts.push('Derniere erreur: ' + info.lastError);
      if (parts.length){
        el.style.display = 'block';
        el.textContent = parts.join(' ');
      } else {
        el.style.display = 'none';
        el.textContent = '';
      }
    }

    async function readResponseSafe(r){
      const ct = (r.headers.get('content-type') || '').toLowerCase();
      if (ct.includes('application/json')) return await r.json();
      const txt = await r.text();
      return { ok: r.ok, message: txt ? txt.slice(0, 220) : ('HTTP ' + r.status) };
    }

    async function refresh(){
      try{
        const r = await fetch('/api/supervisor/status');
        const j = await readResponseSafe(r);
        const b = j.backend || {};
        const u = j.ui || {};
        const allOk = !!b.running && !!u.running;

        statusAllEl.textContent = allOk ? 'UI + BACKEND EN LIGNE' : 'Services partiels / arretes';
        statusAllEl.style.color = allOk ? '#9ef0ba' : '#fbb6b6';
        statusAllEl.style.borderColor = allOk ? '#1f6f41' : '#6c2d37';
        statusAllEl.style.background = allOk ? '#0f1d17' : '#27161a';

        setState(backendStateEl, !!b.running);
        setState(uiStateEl, !!u.running);
        backendMetaEl.textContent = b.running ? ('PID ' + (b.pid || '?') + ' - ' + toMin(b.uptimeSec) + ' min') : 'Arrete';
        uiMetaEl.textContent = u.running ? ('PID ' + (u.pid || '?') + ' - ' + toMin(u.uptimeSec) + ' min') : 'Arrete';
        setErrPanel(backendErrEl, b);
        setErrPanel(uiErrEl, u);
      }catch(e){
        statusAllEl.textContent = 'Supervisor indisponible';
        statusAllEl.style.color = '#fecaca';
        statusAllEl.style.borderColor = '#6c2d37';
        statusAllEl.style.background = '#27161a';
        setState(backendStateEl, false);
        setState(uiStateEl, false);
        backendMetaEl.textContent = '--';
        uiMetaEl.textContent = '--';
        backendErrEl.style.display = 'none';
        uiErrEl.style.display = 'none';
      }
    }

    async function act(action){
      logEl.textContent = 'Action: ' + action + ' ...';
      try{
        const r = await fetch('/api/supervisor/' + action, {method:'POST'});
        const j = await readResponseSafe(r);
        if (!r.ok) {
          logEl.textContent = (j && j.message) ? ('Erreur: ' + j.message) : ('Erreur HTTP ' + r.status);
        } else {
          logEl.textContent = j.message || ('Action ' + action + ' envoyee');
        }
      }catch(e){
        logEl.textContent = 'Erreur: ' + e.message;
      }
      setTimeout(refresh, 600);
      setTimeout(refresh, 1800);
    }

    refresh();
    setInterval(refresh, 5000);
  </script>
</body>
</html>`;

app.get("/", (_req, res) => {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.send(CONTROL_HTML);
});

app.get("/api/supervisor/status", async (_req, res) => {
  const managedBackend = isBackendRunning();
  const managedUi = isUiRunning();
  const onlineBackend = managedBackend || (await isHttpUp(`http://127.0.0.1:${API_PORT}/`));
  const onlineUi = managedUi || (await isHttpUp(`http://127.0.0.1:${UI_PORT}/`));
  res.json({
    ok: true,
    backend: {
      running: onlineBackend,
      managed: managedBackend,
      pid: backendProc?.pid || null,
      startedAt: backendStartedAt ? backendStartedAt.toISOString() : null,
      uptimeSec: backendStartedAt ? Math.floor((Date.now() - backendStartedAt.getTime()) / 1000) : 0,
      apiPort: API_PORT,
      lastError: backendLastError,
      autoRestartDisabled: backendAutoRestartDisabled,
      restartAttempts: pruneOldAttempts(backendRestartAttempts).length,
      restartAttemptsMax: AUTO_RESTART_MAX_ATTEMPTS,
    },
    ui: {
      running: onlineUi,
      managed: managedUi,
      pid: uiProc?.pid || null,
      startedAt: uiStartedAt ? uiStartedAt.toISOString() : null,
      uptimeSec: uiStartedAt ? Math.floor((Date.now() - uiStartedAt.getTime()) / 1000) : 0,
      uiPort: UI_PORT,
      lastError: uiLastError,
      autoRestartDisabled: uiAutoRestartDisabled,
      restartAttempts: pruneOldAttempts(uiRestartAttempts).length,
      restartAttemptsMax: AUTO_RESTART_MAX_ATTEMPTS,
    },
    logDir: LOG_DIR,
  });
});

app.post("/api/supervisor/start", (_req, res) => {
  res.json(startBackend());
});

app.post("/api/supervisor/stop", (_req, res) => {
  res.json(stopBackend());
});

app.post("/api/supervisor/restart", (_req, res) => {
  res.json(restartBackend());
});

app.post("/api/supervisor/ui/start", (_req, res) => {
  res.json(startUi());
});

app.post("/api/supervisor/ui/stop", (_req, res) => {
  res.json(stopUi());
});

app.post("/api/supervisor/ui/restart", (_req, res) => {
  res.json(restartUi());
});

app.post("/api/supervisor/start-all", (_req, res) => {
  res.json(startAll());
});

app.post("/api/supervisor/stop-all", (_req, res) => {
  res.json(stopAll());
});

app.post("/api/supervisor/restart-all", (_req, res) => {
  res.json(restartAll());
});

app.listen(SUPERVISOR_PORT, LISTEN_HOST, () => {
  console.log(`HubMarketing Supervisor on http://${LISTEN_HOST}:${SUPERVISOR_PORT}`);
  if (AUTO_START_ON_BOOT) {
    console.log("[supervisor] SUPERVISOR_AUTOSTART enabled -- starting UI + Backend");
    startAll();
  }
});



