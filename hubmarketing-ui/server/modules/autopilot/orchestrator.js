import fs from 'fs';
import path from 'path';
import { spawn, spawnSync } from 'child_process';

const DEFAULT_CONFIG = {
  mode: 'autopilot-complete',
  sensitivePaths: [
    'auth',
    'paiement',
    'payment',
    'migrations',
    'db/migration',
    'secrets',
    'secret',
    'permissions',
    'access-control',
    'vpn',
  ],
  quotaProfile: 'accelerated',
  quotaDaily: 40,
  quotaWeekly: 180,
  overflowPolicy: 'hard-stop',
  canaryPolicy: {
    strategy: 'progressive',
    steps: [5, 25, 50, 100],
    sloMaxErrorRate: 0.05,
    sloP95Ms: 2500,
    minSample: 15,
  },
  rollbackPolicy: {
    mode: 'strict',
    restoreManifest: true,
  },
  executor: {
    primary: 'codex',
    command: '',
    timeoutMs: 12 * 60 * 1000,
  },
  tests: {
    command: '',
    timeoutMs: 8 * 60 * 1000,
  },
};

const nowIso = () => new Date().toISOString();
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const toNum = (value, fallback = 0) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

function ensureDir(dirPath = '') {
  if (!dirPath) return;
  if (!fs.existsSync(dirPath)) fs.mkdirSync(dirPath, { recursive: true });
}

function readJson(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writeJson(filePath, payload) {
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), 'utf8');
}

function normalizeList(values = []) {
  if (!Array.isArray(values)) return [];
  const seen = new Set();
  const out = [];
  values.forEach((item) => {
    const v = String(item || '').trim();
    if (!v) return;
    const key = v.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(v);
  });
  return out;
}

function isoDayKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function isoWeekKey(date = new Date()) {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const y = d.getUTCFullYear();
  const yStart = new Date(Date.UTC(y, 0, 1));
  const week = Math.ceil((((d - yStart) / 86400000) + 1) / 7);
  return `${y}-W${String(week).padStart(2, '0')}`;
}

function percentile95(values = []) {
  const arr = values
    .map((v) => Number(v))
    .filter((v) => Number.isFinite(v) && v >= 0)
    .sort((a, b) => a - b);
  if (!arr.length) return 0;
  const idx = Math.min(arr.length - 1, Math.ceil(0.95 * arr.length) - 1);
  return arr[idx];
}

function runCommand(command = '', options = {}) {
  const cmd = String(command || '').trim();
  if (!cmd) return Promise.resolve({ ok: true, code: 0, stdout: '', stderr: '' });
  const timeoutMs = Math.max(5_000, Number(options.timeoutMs || 60_000));
  const cwd = String(options.cwd || process.cwd());
  return new Promise((resolve) => {
    const child = spawn(process.platform === 'win32' ? 'powershell.exe' : 'bash', process.platform === 'win32'
      ? ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', cmd]
      : ['-lc', cmd], {
      cwd,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let done = false;
    const killTimer = setTimeout(() => {
      if (done) return;
      done = true;
      try { child.kill('SIGTERM'); } catch {}
      resolve({ ok: false, code: -1, stdout, stderr: `${stderr}\nTimeout ${timeoutMs}ms`.trim() });
    }, timeoutMs);
    child.stdout?.on('data', (chunk) => { stdout = `${stdout}${String(chunk || '')}`.slice(-6000); });
    child.stderr?.on('data', (chunk) => { stderr = `${stderr}${String(chunk || '')}`.slice(-6000); });
    child.on('error', (error) => {
      if (done) return;
      done = true;
      clearTimeout(killTimer);
      resolve({ ok: false, code: -1, stdout, stderr: `${stderr}\n${error?.message || 'spawn error'}`.trim() });
    });
    child.on('close', (code) => {
      if (done) return;
      done = true;
      clearTimeout(killTimer);
      resolve({ ok: Number(code) === 0, code: Number(code) || 0, stdout, stderr });
    });
  });
}

function safeId(prefix = 'id') {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function compactSlug(value = '', fallback = 'task') {
  const out = String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 96);
  return out || fallback;
}

function extractFirstJsonObject(text = '') {
  const src = String(text || '').trim();
  if (!src) return null;
  const fenced = src.match(/```json\s*([\s\S]*?)```/i);
  const candidate = fenced?.[1] ? fenced[1].trim() : src;
  try {
    return JSON.parse(candidate);
  } catch {}
  const first = candidate.indexOf('{');
  const last = candidate.lastIndexOf('}');
  if (first >= 0 && last > first) {
    try {
      return JSON.parse(candidate.slice(first, last + 1));
    } catch {}
  }
  return null;
}

function normalizeConfig(raw = {}) {
  const cfg = raw && typeof raw === 'object' ? raw : {};
  return {
    ...DEFAULT_CONFIG,
    ...cfg,
    sensitivePaths: normalizeList(cfg.sensitivePaths || DEFAULT_CONFIG.sensitivePaths),
    quotaDaily: Math.max(1, Math.round(toNum(cfg.quotaDaily, DEFAULT_CONFIG.quotaDaily))),
    quotaWeekly: Math.max(1, Math.round(toNum(cfg.quotaWeekly, DEFAULT_CONFIG.quotaWeekly))),
    overflowPolicy: String(cfg.overflowPolicy || DEFAULT_CONFIG.overflowPolicy).trim().toLowerCase() || 'hard-stop',
    canaryPolicy: {
      ...DEFAULT_CONFIG.canaryPolicy,
      ...(cfg.canaryPolicy && typeof cfg.canaryPolicy === 'object' ? cfg.canaryPolicy : {}),
      steps: Array.isArray(cfg?.canaryPolicy?.steps)
        ? cfg.canaryPolicy.steps.map((v) => clamp(Math.round(toNum(v, 0)), 1, 100)).filter(Boolean)
        : [...DEFAULT_CONFIG.canaryPolicy.steps],
      sloMaxErrorRate: clamp(toNum(cfg?.canaryPolicy?.sloMaxErrorRate, DEFAULT_CONFIG.canaryPolicy.sloMaxErrorRate), 0, 1),
      sloP95Ms: Math.max(100, Math.round(toNum(cfg?.canaryPolicy?.sloP95Ms, DEFAULT_CONFIG.canaryPolicy.sloP95Ms))),
      minSample: Math.max(1, Math.round(toNum(cfg?.canaryPolicy?.minSample, DEFAULT_CONFIG.canaryPolicy.minSample))),
    },
    rollbackPolicy: {
      ...DEFAULT_CONFIG.rollbackPolicy,
      ...(cfg.rollbackPolicy && typeof cfg.rollbackPolicy === 'object' ? cfg.rollbackPolicy : {}),
      mode: String(cfg?.rollbackPolicy?.mode || DEFAULT_CONFIG.rollbackPolicy.mode).trim().toLowerCase() || 'strict',
      restoreManifest: cfg?.rollbackPolicy?.restoreManifest !== false,
    },
    executor: {
      ...DEFAULT_CONFIG.executor,
      ...(cfg.executor && typeof cfg.executor === 'object' ? cfg.executor : {}),
      primary: String(cfg?.executor?.primary || DEFAULT_CONFIG.executor.primary).trim().toLowerCase() || 'codex',
      command: String(cfg?.executor?.command || '').trim(),
      timeoutMs: Math.max(5_000, Math.round(toNum(cfg?.executor?.timeoutMs, DEFAULT_CONFIG.executor.timeoutMs))),
    },
    tests: {
      ...DEFAULT_CONFIG.tests,
      ...(cfg.tests && typeof cfg.tests === 'object' ? cfg.tests : {}),
      command: String(cfg?.tests?.command || '').trim(),
      timeoutMs: Math.max(5_000, Math.round(toNum(cfg?.tests?.timeoutMs, DEFAULT_CONFIG.tests.timeoutMs))),
    },
  };
}

export class AutopilotOrchestrator {
  constructor(options = {}) {
    this.options = options && typeof options === 'object' ? options : {};
    this.baseDir = path.resolve(this.options.baseDir || path.join(process.cwd(), '.autopilot'));
    this.statePath = path.join(this.baseDir, 'autopilot-state.json');
    this.configPath = path.join(this.baseDir, 'autopilot-config.json');
    this.runsPath = path.join(this.baseDir, 'autopilot-runs.json');
    this.tasksPath = path.join(this.baseDir, 'autopilot-tasks.json');
    this.quotaPath = path.join(this.baseDir, 'autopilot-quota.json');
    this.rollbackDir = path.join(this.baseDir, 'rollback');
    this.runtime = {
      timer: null,
      activeRunId: '',
      stoppingRunId: '',
      health: { ok: true, message: 'ready', lastTickAt: nowIso(), lastError: '' },
    };
    ensureDir(this.baseDir);
    ensureDir(this.rollbackDir);
  }
  init() {
    const cfg = this.getConfig();
    this.saveConfig(cfg);
    this.saveState(this.getState());
    this.saveRuns(this.getRuns());
    this.saveTasks(this.getTasks());
    this.saveQuota(this.getQuotaRaw());
    this.discoverTasks({ persist: true, limit: 160 });
    this.start();
  }

  shutdown() {
    if (this.runtime.timer) {
      clearInterval(this.runtime.timer);
      this.runtime.timer = null;
    }
  }

  start() {
    if (this.runtime.timer) return;
    this.runtime.timer = setInterval(() => {
      this.tick().catch((error) => {
        this.runtime.health = {
          ok: false,
          message: 'tick-error',
          lastTickAt: nowIso(),
          lastError: String(error?.message || error || 'tick failed'),
        };
      });
    }, 20_000);
  }

  async tick() {
    this.runtime.health = { ok: true, message: 'running', lastTickAt: nowIso(), lastError: '' };
    this.discoverTasks({ persist: true, limit: 140 });
    await this.autoDispatch();
  }

  getConfig() {
    const raw = readJson(this.configPath, null);
    return normalizeConfig(raw || DEFAULT_CONFIG);
  }

  saveConfig(nextConfig = {}) {
    const merged = normalizeConfig(nextConfig);
    writeJson(this.configPath, merged);
    return merged;
  }

  patchConfig(partial = {}) {
    const current = this.getConfig();
    return this.saveConfig({
      ...current,
      ...(partial && typeof partial === 'object' ? partial : {}),
      canaryPolicy: {
        ...(current.canaryPolicy || {}),
        ...(partial?.canaryPolicy && typeof partial.canaryPolicy === 'object' ? partial.canaryPolicy : {}),
      },
      rollbackPolicy: {
        ...(current.rollbackPolicy || {}),
        ...(partial?.rollbackPolicy && typeof partial.rollbackPolicy === 'object' ? partial.rollbackPolicy : {}),
      },
      executor: {
        ...(current.executor || {}),
        ...(partial?.executor && typeof partial.executor === 'object' ? partial.executor : {}),
      },
      tests: {
        ...(current.tests || {}),
        ...(partial?.tests && typeof partial.tests === 'object' ? partial.tests : {}),
      },
    });
  }

  getState() {
    const raw = readJson(this.statePath, {});
    const modeRaw = String(raw?.mode || 'paused').trim().toLowerCase();
    const mode = ['running', 'paused', 'stopped'].includes(modeRaw) ? modeRaw : 'paused';
    return {
      mode,
      paused: mode !== 'running',
      activeRunId: String(raw?.activeRunId || this.runtime.activeRunId || '').trim(),
      lastRunId: String(raw?.lastRunId || '').trim(),
      updatedAt: raw?.updatedAt ? new Date(raw.updatedAt).toISOString() : nowIso(),
      health: {
        ok: raw?.health?.ok !== false,
        message: String(raw?.health?.message || this.runtime.health?.message || 'ready'),
        lastTickAt: String(raw?.health?.lastTickAt || this.runtime.health?.lastTickAt || nowIso()),
        lastError: String(raw?.health?.lastError || this.runtime.health?.lastError || ''),
      },
    };
  }

  saveState(nextState = {}) {
    const state = {
      ...this.getState(),
      ...(nextState && typeof nextState === 'object' ? nextState : {}),
      updatedAt: nowIso(),
    };
    writeJson(this.statePath, state);
    return state;
  }

  getRuns() {
    const rows = readJson(this.runsPath, []);
    return Array.isArray(rows) ? rows : [];
  }

  saveRuns(rows = []) {
    const safe = Array.isArray(rows) ? rows.slice(-300) : [];
    writeJson(this.runsPath, safe);
    return safe;
  }

  getTasks() {
    const rows = readJson(this.tasksPath, []);
    return Array.isArray(rows) ? rows : [];
  }

  saveTasks(rows = []) {
    const safe = Array.isArray(rows) ? rows.slice(-600) : [];
    writeJson(this.tasksPath, safe);
    return safe;
  }

  getQuotaRaw() {
    const raw = readJson(this.quotaPath, {});
    const todayKey = isoDayKey();
    const weekKey = isoWeekKey();
    const dayKey = String(raw?.dayKey || todayKey);
    const weekRaw = String(raw?.weekKey || weekKey);
    const quota = {
      dayKey: dayKey === todayKey ? dayKey : todayKey,
      weekKey: weekRaw === weekKey ? weekRaw : weekKey,
      dayUsed: dayKey === todayKey ? Math.max(0, Math.round(toNum(raw?.dayUsed, 0))) : 0,
      weekUsed: weekRaw === weekKey ? Math.max(0, Math.round(toNum(raw?.weekUsed, 0))) : 0,
      updatedAt: raw?.updatedAt ? new Date(raw.updatedAt).toISOString() : nowIso(),
      lastReason: String(raw?.lastReason || '').trim(),
    };
    return quota;
  }

  saveQuota(nextQuota = {}) {
    const merged = { ...this.getQuotaRaw(), ...(nextQuota && typeof nextQuota === 'object' ? nextQuota : {}), updatedAt: nowIso() };
    writeJson(this.quotaPath, merged);
    return merged;
  }

  getQuotaStatus() {
    const cfg = this.getConfig();
    const q = this.getQuotaRaw();
    const dailyLimit = Math.max(1, Number(cfg.quotaDaily || 1));
    const weeklyLimit = Math.max(1, Number(cfg.quotaWeekly || 1));
    const dailyRemaining = Math.max(0, dailyLimit - q.dayUsed);
    const weeklyRemaining = Math.max(0, weeklyLimit - q.weekUsed);
    const blocked = dailyRemaining <= 0 || weeklyRemaining <= 0;
    return {
      profile: String(cfg.quotaProfile || 'accelerated'),
      overflowPolicy: String(cfg.overflowPolicy || 'hard-stop'),
      daily: { limit: dailyLimit, used: q.dayUsed, remaining: dailyRemaining },
      weekly: { limit: weeklyLimit, used: q.weekUsed, remaining: weeklyRemaining },
      blocked,
      lastReason: q.lastReason || '',
      updatedAt: q.updatedAt || nowIso(),
    };
  }

  tryConsumeQuota(units = 1, reason = '') {
    const cfg = this.getConfig();
    const quota = this.getQuotaRaw();
    const need = Math.max(1, Math.round(toNum(units, 1)));
    const nextDay = quota.dayUsed + need;
    const nextWeek = quota.weekUsed + need;
    const hardStop = String(cfg.overflowPolicy || '').toLowerCase() === 'hard-stop';
    if (nextDay > Number(cfg.quotaDaily || 0) || nextWeek > Number(cfg.quotaWeekly || 0)) {
      const message = 'Quota Codex depasse (hard-stop).';
      if (hardStop) {
        this.saveQuota({ ...quota, lastReason: reason || message });
        return { ok: false, message };
      }
    }
    this.saveQuota({
      ...quota,
      dayUsed: nextDay,
      weekUsed: nextWeek,
      lastReason: reason || '',
    });
    return { ok: true };
  }

  getOperationLogs(limit = 160) {
    if (typeof this.options.readOperationLogs === 'function') {
      try {
        const rows = this.options.readOperationLogs(limit);
        return Array.isArray(rows) ? rows : [];
      } catch {}
    }
    const dir = String(this.options.operationsLogDir || '').trim();
    if (!dir || !fs.existsSync(dir)) return [];
    const files = fs.readdirSync(dir, { withFileTypes: true })
      .filter((it) => it.isFile() && /^operations-\d{4}-\d{2}-\d{2}\.jsonl$/i.test(String(it.name || '')))
      .map((it) => {
        const filePath = path.join(dir, it.name);
        let mtime = 0;
        try { mtime = fs.statSync(filePath).mtimeMs || 0; } catch {}
        return { filePath, mtime };
      })
      .sort((a, b) => b.mtime - a.mtime);
    const rows = [];
    for (const file of files) {
      if (rows.length >= limit) break;
      let raw = '';
      try { raw = String(fs.readFileSync(file.filePath, 'utf8') || ''); } catch { raw = ''; }
      const lines = raw.split(/\r?\n/).filter(Boolean).reverse();
      for (const line of lines) {
        if (rows.length >= limit) break;
        try { rows.push(JSON.parse(line)); } catch {}
      }
    }
    return rows;
  }

  classifySensitivity(pathsOrText = []) {
    const cfg = this.getConfig();
    const sensitivePaths = normalizeList(cfg.sensitivePaths || []);
    const values = Array.isArray(pathsOrText) ? pathsOrText : [pathsOrText];
    const haystack = values.map((v) => String(v || '').toLowerCase()).join(' | ');
    const matches = sensitivePaths.filter((needle) => haystack.includes(String(needle || '').toLowerCase()));
    return { sensitive: matches.length > 0, matches };
  }

  discoverTasks({ persist = true, limit = 120 } = {}) {
    const logs = this.getOperationLogs(Math.max(20, limit));
    const existing = this.getTasks();
    const byFingerprint = new Map(
      existing
        .filter((t) => t && typeof t === 'object')
        .map((t) => [String(t.fingerprint || ''), t])
        .filter(([k]) => !!k)
    );
    const byRouteErrorCount = new Map();
    const discovered = [];
    logs.forEach((row) => {
      const route = String(row?.route || '').trim();
      const status = String(row?.status || '').trim().toLowerCase();
      const action = String(row?.action || '').trim();
      const durationMs = Math.max(0, Math.round(toNum(row?.durationMs, 0)));
      const at = row?.at ? new Date(row.at).toISOString() : nowIso();
      const failed = status && !['ok', 'success', 'completed'].includes(status);
      if (failed && route) {
        const key = route.toLowerCase();
        byRouteErrorCount.set(key, (byRouteErrorCount.get(key) || 0) + 1);
      }
      if (failed) {
        discovered.push({
          id: safeId('task'),
          fingerprint: `error:${String(route || action || 'unknown').toLowerCase()}`,
          title: route ? `Corriger erreur ${route}` : `Corriger erreur ${action || 'runtime'}`,
          description: String(row?.message || `Erreur detectee dans ${route || action || 'runtime'}`),
          source: 'runtime-error',
          severity: 'high',
          priority: 90,
          touchedPaths: [route || action].filter(Boolean),
          createdAt: at,
          updatedAt: at,
          status: 'discovered',
          sample: { route, action, status, durationMs },
        });
      }
      if (durationMs > 2500 && route.startsWith('/api/')) {
        discovered.push({
          id: safeId('task'),
          fingerprint: `perf:${route.toLowerCase()}`,
          title: `Optimiser performance ${route}`,
          description: `P95/duree elevee detectee (${durationMs}ms).`,
          source: 'api-performance',
          severity: durationMs > 5000 ? 'high' : 'medium',
          priority: durationMs > 5000 ? 82 : 70,
          touchedPaths: [route],
          createdAt: at,
          updatedAt: at,
          status: 'discovered',
          sample: { route, durationMs },
        });
      }
    });
    byRouteErrorCount.forEach((count, route) => {
      if (count < 3) return;
      discovered.push({
        id: safeId('task'),
        fingerprint: `debt:${route}`,
        title: `Reduire dette technique ${route}`,
        description: `${count} erreurs recurrentes sur la route ${route}.`,
        source: 'code-debt',
        severity: count >= 7 ? 'high' : 'medium',
        priority: count >= 7 ? 88 : 72,
        touchedPaths: [route],
        createdAt: nowIso(),
        updatedAt: nowIso(),
        status: 'discovered',
        sample: { route, count },
      });
    });
    const merged = [...existing];
    discovered.forEach((task) => {
      const existingTask = byFingerprint.get(task.fingerprint);
      if (existingTask) {
        if (['completed', 'dismissed'].includes(String(existingTask.status || '').toLowerCase())) return;
        const idx = merged.findIndex((x) => String(x?.id || '') === String(existingTask.id || ''));
        const boosted = {
          ...existingTask,
          updatedAt: nowIso(),
          priority: Math.min(100, Math.max(Number(existingTask.priority || 0), Number(task.priority || 0))),
          severity: existingTask.severity || task.severity,
          source: existingTask.source || task.source,
          sample: task.sample || existingTask.sample || null,
        };
        if (idx >= 0) merged[idx] = boosted;
      } else {
        merged.push(task);
        byFingerprint.set(task.fingerprint, task);
      }
    });
    const normalized = merged
      .map((task) => ({
        ...task,
        priority: clamp(Math.round(toNum(task?.priority, 50)), 1, 100),
        status: String(task?.status || 'discovered'),
      }))
      .sort((a, b) => Number(b.priority || 0) - Number(a.priority || 0));
    if (persist) this.saveTasks(normalized);
    return normalized;
  }

  getDiscoveredTasks(limit = 120) {
    const rows = this.getTasks()
      .filter((task) => String(task?.status || '').toLowerCase() === 'discovered')
      .sort((a, b) => Number(b.priority || 0) - Number(a.priority || 0));
    return rows.slice(0, Math.max(1, Math.min(400, Number(limit || 120))));
  }

  createManualTask(objective = '', meta = {}) {
    const text = String(objective || '').replace(/\s+/g, ' ').trim();
    if (!text) return { ok: false, message: 'Objective is required.' };
    const normalized = text.toLowerCase();
    const fingerprint = `manual:${compactSlug(normalized, `manual-${Date.now()}`)}`;
    const tasks = this.getTasks();
    const existing = tasks.find((task) => {
      if (String(task?.fingerprint || '') !== fingerprint) return false;
      const status = String(task?.status || '').toLowerCase();
      return status !== 'completed' && status !== 'dismissed';
    });
    if (existing) return { ok: true, reused: true, task: existing };

    const touchedPaths = [];
    if (/\b(endpoint|endpoints|api|route|routes)\b/.test(normalized)) touchedPaths.push('/api/autopilot');
    if (/\b(script|scripts|ps1|bat|cmd|shell)\b/.test(normalized)) touchedPaths.push('scripts/');
    if (/\b(regle|regles|r[eè]gle|r[eè]gles|rule|rules|policy|policies)\b/.test(normalized)) touchedPaths.push('server/config/');
    if (/\bollama\b/.test(normalized)) touchedPaths.push('server/index.js');
    if (/\bauth\b/.test(normalized)) touchedPaths.push('auth');
    if (/\b(permission|permissions)\b/.test(normalized)) touchedPaths.push('permissions');
    if (/\b(payment|paiement|paiements)\b/.test(normalized)) touchedPaths.push('payment');
    if (/\b(secret|secrets)\b/.test(normalized)) touchedPaths.push('secrets');
    if (/\bvpn\b/.test(normalized)) touchedPaths.push('vpn');
    if (/\bmigration|migrations|db\/migration\b/.test(normalized)) touchedPaths.push('db/migration');
    if (!touchedPaths.length) touchedPaths.push('hubmarketing-ui/src/App.jsx', 'hubmarketing-ui/server/index.js');
    const uniqueTouchedPaths = normalizeList(touchedPaths);
    const sensitivity = this.classifySensitivity(uniqueTouchedPaths);
    const now = nowIso();
    const shortTitle = text.length > 88 ? `${text.slice(0, 85)}...` : text;
    const task = {
      id: safeId('task'),
      fingerprint,
      title: `Autocode: ${shortTitle}`,
      description: text,
      source: 'manual-objective',
      severity: sensitivity.sensitive ? 'high' : 'medium',
      priority: 95,
      touchedPaths: uniqueTouchedPaths,
      createdAt: now,
      updatedAt: now,
      status: 'discovered',
      requestedBy: String(meta?.actor || 'assistant-ui').trim() || 'assistant-ui',
      sample: {
        objective: text,
        mode: 'manual',
      },
    };
    tasks.push(task);
    this.saveTasks(tasks);
    return { ok: true, reused: false, task };
  }

  findTask(taskId = '') {
    const needle = String(taskId || '').trim();
    if (!needle) return null;
    return this.getTasks().find((task) => String(task?.id || '') === needle) || null;
  }

  patchTask(taskId = '', patch = {}) {
    const needle = String(taskId || '').trim();
    if (!needle) return null;
    const rows = this.getTasks();
    const idx = rows.findIndex((task) => String(task?.id || '') === needle);
    if (idx < 0) return null;
    const next = {
      ...rows[idx],
      ...(patch && typeof patch === 'object' ? patch : {}),
      updatedAt: nowIso(),
    };
    rows[idx] = next;
    this.saveTasks(rows);
    return next;
  }

  findRun(runId = '') {
    const needle = String(runId || '').trim();
    if (!needle) return null;
    return this.getRuns().find((run) => String(run?.id || '') === needle) || null;
  }

  patchRun(runId = '', patch = {}) {
    const needle = String(runId || '').trim();
    if (!needle) return null;
    const rows = this.getRuns();
    const idx = rows.findIndex((run) => String(run?.id || '') === needle);
    if (idx < 0) return null;
    const next = {
      ...rows[idx],
      ...(patch && typeof patch === 'object' ? patch : {}),
      updatedAt: nowIso(),
    };
    rows[idx] = next;
    this.saveRuns(rows);
    return next;
  }

  appendRunLog(runId = '', level = 'info', message = '', data = null) {
    const run = this.findRun(runId);
    if (!run) return null;
    const logs = Array.isArray(run.logs) ? run.logs : [];
    logs.push({
      at: nowIso(),
      level: String(level || 'info'),
      message: String(message || '').trim(),
      data: data || null,
    });
    return this.patchRun(runId, { logs: logs.slice(-220) });
  }

  async autoDispatch() {
    const state = this.getState();
    if (state.paused || state.mode !== 'running') return { ok: true, message: 'paused' };
    if (this.runtime.activeRunId) return { ok: true, message: 'run-active' };
    const tasks = this.getDiscoveredTasks(120);
    if (!tasks.length) return { ok: true, message: 'no-task' };
    const nextTask = tasks[0];
    const run = this.createRun({ taskId: nextTask.id, trigger: 'auto' });
    if (!run.ok) return run;
    if (String(run.run?.status || '').toLowerCase() === 'requires_human_approval') {
      return { ok: true, message: 'approval-required', run: run.run };
    }
    this.executeRun(run.run.id).catch((error) => {
      this.appendRunLog(run.run.id, 'error', `run crash: ${String(error?.message || error || 'unknown')}`);
      this.patchRun(run.run.id, { status: 'failed', error: String(error?.message || 'run crash'), endedAt: nowIso() });
      this.runtime.activeRunId = '';
      this.saveState({ activeRunId: '' });
    });
    return { ok: true, message: 'run-started', run: run.run };
  }

  createRun({ taskId = '', trigger = 'manual' } = {}) {
    const task = this.findTask(taskId);
    if (!task) return { ok: false, message: 'Task not found.' };
    const quota = this.tryConsumeQuota(1, `run:${taskId}`);
    if (!quota.ok) return { ok: false, message: quota.message || 'Quota exceeded.' };
    const sensitiveCheck = this.classifySensitivity(task?.touchedPaths || [task?.title, task?.description]);
    const runId = safeId('run');
    const branch = this.prepareBranchName(task);
    const run = {
      id: runId,
      taskId: task.id,
      title: task.title,
      trigger: String(trigger || 'manual'),
      executor: 'codex',
      branch,
      status: sensitiveCheck.sensitive ? 'requires_human_approval' : 'queued',
      stage: sensitiveCheck.sensitive ? 'requires_human_approval' : 'discover',
      steps: [],
      logs: [],
      sensitive: sensitiveCheck.sensitive,
      sensitiveMatches: sensitiveCheck.matches,
      requiresApproval: sensitiveCheck.sensitive,
      approvedAt: null,
      startedAt: null,
      endedAt: null,
      createdAt: nowIso(),
      updatedAt: nowIso(),
      error: '',
      result: null,
      canary: null,
      rollback: null,
    };
    const runs = this.getRuns();
    runs.push(run);
    this.saveRuns(runs);
    this.patchTask(task.id, { status: sensitiveCheck.sensitive ? 'waiting_approval' : 'queued', runId: run.id });
    this.saveState({ lastRunId: run.id });
    return { ok: true, run };
  }

  prepareBranchName(task = {}) {
    const ts = new Date();
    const stamp = `${ts.getFullYear()}${String(ts.getMonth() + 1).padStart(2, '0')}${String(ts.getDate()).padStart(2, '0')}-${String(ts.getHours()).padStart(2, '0')}${String(ts.getMinutes()).padStart(2, '0')}${String(ts.getSeconds()).padStart(2, '0')}`;
    const raw = String(task?.id || task?.title || 'task').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 36) || 'task';
    return `autopilot/${stamp}-${raw}`;
  }

  createBranchReference(branch = '') {
    const branchName = String(branch || '').trim();
    if (!branchName) return { ok: false, message: 'branch-empty' };
    const repoRoot = String(this.options.repoRoot || process.cwd());
    try {
      const exists = spawnSync('git', ['show-ref', '--verify', '--quiet', `refs/heads/${branchName}`], { cwd: repoRoot, windowsHide: true });
      if (Number(exists?.status) === 0) return { ok: true, message: 'branch-exists' };
      const out = spawnSync('git', ['branch', branchName, 'HEAD'], { cwd: repoRoot, windowsHide: true });
      if (Number(out?.status) === 0) return { ok: true, message: 'branch-created' };
      const err = String(out?.stderr || '').trim();
      return { ok: false, message: err || 'git branch failed' };
    } catch (error) {
      return { ok: false, message: String(error?.message || 'git branch error') };
    }
  }

  async generateAutocodeArtifactsWithOllama(objective = '') {
    const baseUrl = String(process.env.OLLAMA_LOCAL_BASE_URL || 'http://127.0.0.1:11434').trim().replace(/\/+$/, '');
    const model = String(process.env.OLLAMA_LOCAL_MODEL || 'gemma4:latest').trim();
    if (!baseUrl || !model) return { ok: false, message: 'ollama-config-missing' };
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 25_000);
    try {
      const prompt = [
        'Tu produis des artefacts techniques locaux pour House Insight.',
        'Retourne strictement du JSON avec les clés: script (string), rules (array), endpoints (array).',
        'Aucun Markdown.',
        `Objectif: ${String(objective || '').slice(0, 800)}`,
      ].join('\n');
      const response = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          model,
          stream: false,
          messages: [
            { role: 'system', content: 'Assistant dev local House Insight. Réponse JSON uniquement.' },
            { role: 'user', content: prompt },
          ],
          options: { temperature: 0.2 },
        }),
      });
      if (!response.ok) return { ok: false, message: `ollama-http-${response.status}` };
      const json = await response.json().catch(() => ({}));
      const content = String(json?.message?.content || '').trim();
      const parsed = extractFirstJsonObject(content);
      if (!parsed || typeof parsed !== 'object') return { ok: false, message: 'ollama-json-invalid' };
      return { ok: true, model, payload: parsed };
    } catch (error) {
      return { ok: false, message: String(error?.message || 'ollama-unreachable') };
    } finally {
      clearTimeout(timeout);
    }
  }

  buildAutocodeFallbackPayload(objective = '') {
    const normalizedObjective = String(objective || '').trim() || 'Autocode House Insight local';
    const slug = compactSlug(normalizedObjective, 'house-insight-local');
    return {
      script: [
        '# Auto-generated local script (fallback)',
        "param([string]$ApiBase='http://127.0.0.1:4000')",
        '$body = @{',
        `  objective = '${normalizedObjective.replace(/'/g, "''")}'`,
        "  actor = 'local-autocode-script'",
        '} | ConvertTo-Json',
        "Invoke-RestMethod -Uri \"$ApiBase/api/autopilot/runs\" -Method POST -ContentType 'application/json' -Body $body",
      ].join('\n'),
      rules: [
        {
          id: 'local-autocode-guard',
          mode: 'safe-local-only',
          description: 'Aucune execution cloud; validation humaine si scope sensible.',
        },
      ],
      endpoints: [
        {
          method: 'POST',
          path: `/api/local/autocode/${slug}`,
          purpose: 'Declenchement local d un run autopilot a partir d un objectif texte.',
        },
      ],
    };
  }

  async generateManualTaskArtifacts(task = {}, run = {}) {
    const objective = String(task?.description || task?.title || '').trim() || 'Autocode House Insight';
    const fallback = this.buildAutocodeFallbackPayload(objective);
    const ollama = await this.generateAutocodeArtifactsWithOllama(objective);
    const payload = ollama.ok ? { ...fallback, ...(ollama.payload || {}) } : fallback;
    const rules = Array.isArray(payload?.rules) ? payload.rules : fallback.rules;
    const endpoints = Array.isArray(payload?.endpoints) ? payload.endpoints : fallback.endpoints;
    const script = String(payload?.script || fallback.script || '').trim() || fallback.script;
    const runId = String(run?.id || safeId('run')).trim();
    const artifactDir = path.join(this.baseDir, 'generated', runId);
    ensureDir(artifactDir);
    const objectivePath = path.join(artifactDir, 'objective.txt');
    const scriptPath = path.join(artifactDir, 'local-autocode.ps1');
    const rulesPath = path.join(artifactDir, 'local-rules.json');
    const endpointsPath = path.join(artifactDir, 'local-endpoints.json');
    const specPath = path.join(artifactDir, 'autocode-spec.json');
    fs.writeFileSync(objectivePath, objective, 'utf8');
    fs.writeFileSync(scriptPath, script, 'utf8');
    writeJson(rulesPath, rules);
    writeJson(endpointsPath, endpoints);
    writeJson(specPath, {
      runId,
      generatedAt: nowIso(),
      generator: ollama.ok ? `ollama:${String(ollama.model || 'model')}` : 'fallback-local',
      objective,
      taskId: String(task?.id || ''),
      taskTitle: String(task?.title || ''),
      rulesCount: rules.length,
      endpointsCount: endpoints.length,
      ollamaStatus: ollama.ok ? 'ok' : 'fallback',
      ollamaMessage: ollama.ok ? '' : String(ollama?.message || ''),
    });
    return {
      ok: true,
      dir: artifactDir,
      generator: ollama.ok ? `ollama:${String(ollama.model || 'model')}` : 'fallback-local',
      files: {
        objectivePath,
        scriptPath,
        rulesPath,
        endpointsPath,
        specPath,
      },
    };
  }

  async runStage(runId = '', stageName = '', handler = async () => ({})) {
    let run = this.findRun(runId);
    if (!run) return { ok: false, message: 'run-not-found' };
    if (this.runtime.stoppingRunId && this.runtime.stoppingRunId === runId) {
      this.patchRun(runId, { status: 'stopped', stage: stageName, endedAt: nowIso(), error: 'Stopped by operator.' });
      return { ok: false, message: 'stopped' };
    }
    const step = { name: stageName, status: 'running', startedAt: nowIso(), endedAt: null, message: '', error: '', data: null };
    const prevSteps = Array.isArray(run.steps) ? run.steps : [];
    this.patchRun(runId, { stage: stageName, status: 'running', steps: [...prevSteps, step], startedAt: run.startedAt || nowIso() });
    this.appendRunLog(runId, 'info', `stage:${stageName}:start`);
    try {
      const out = await handler();
      run = this.findRun(runId);
      const steps = Array.isArray(run?.steps) ? [...run.steps] : [];
      const idx = steps.findIndex((s) => String(s?.name || '') === stageName && String(s?.status || '') === 'running');
      const doneStep = {
        ...step,
        status: 'completed',
        endedAt: nowIso(),
        message: String(out?.message || `${stageName} completed`),
        data: out?.data || null,
      };
      if (idx >= 0) steps[idx] = doneStep;
      this.patchRun(runId, { steps });
      this.appendRunLog(runId, 'info', `stage:${stageName}:done`, out?.data || null);
      return { ok: true, ...(out || {}) };
    } catch (error) {
      run = this.findRun(runId);
      const steps = Array.isArray(run?.steps) ? [...run.steps] : [];
      const idx = steps.findIndex((s) => String(s?.name || '') === stageName && String(s?.status || '') === 'running');
      const failedStep = {
        ...step,
        status: 'failed',
        endedAt: nowIso(),
        message: `${stageName} failed`,
        error: String(error?.message || 'stage failed'),
      };
      if (idx >= 0) steps[idx] = failedStep;
      this.patchRun(runId, { steps, error: failedStep.error });
      this.appendRunLog(runId, 'error', `stage:${stageName}:failed`, { error: failedStep.error });
      return { ok: false, message: failedStep.error };
    }
  }

  async executeRun(runId = '') {
    const run = this.findRun(runId);
    if (!run) return { ok: false, message: 'run-not-found' };
    if (this.runtime.activeRunId && this.runtime.activeRunId !== runId) {
      return { ok: false, message: 'another-run-active' };
    }
    if (String(run.status || '').toLowerCase() === 'requires_human_approval' && !run.approvedAt) {
      return { ok: false, message: 'approval-required' };
    }
    this.runtime.activeRunId = runId;
    this.runtime.stoppingRunId = '';
    this.saveState({ activeRunId: runId, mode: 'running', paused: false });
    this.patchRun(runId, { status: 'running', startedAt: run.startedAt || nowIso(), error: '' });
    const task = this.findTask(run.taskId) || {};
    const cfg = this.getConfig();

    const discoverOut = await this.runStage(runId, 'discover', async () => {
      const tasks = this.discoverTasks({ persist: true, limit: 120 });
      return { message: `${tasks.length} tasks indexed.`, data: { discoveredCount: tasks.length } };
    });
    if (!discoverOut.ok) return this.finishRunFailure(runId, task.id, discoverOut.message);

    const specOut = await this.runStage(runId, 'spec', async () => ({
      message: 'Spec generated from task signals.',
      data: {
        objective: task?.title || run.title || 'autopilot-task',
        constraints: ['human approval on sensitive scope', 'quota hard-stop', 'strict rollback'],
      },
    }));
    if (!specOut.ok) return this.finishRunFailure(runId, task.id, specOut.message);

    const codeOut = await this.runStage(runId, 'code', async () => {
      const branchResult = this.createBranchReference(run.branch);
      const cmd = String(cfg?.executor?.command || '').trim();
      const manualAutocodeArtifacts = (!cmd && String(task?.source || '').toLowerCase() === 'manual-objective')
        ? await this.generateManualTaskArtifacts(task, run)
        : null;
      const execResult = cmd
        ? await runCommand(cmd, { cwd: this.options.repoRoot || process.cwd(), timeoutMs: cfg?.executor?.timeoutMs || 60000 })
        : { ok: true, code: 0, stdout: '', stderr: '' };
      if (!execResult.ok) {
        throw new Error(execResult.stderr || execResult.stdout || 'executor command failed');
      }
      return {
        message: cmd
          ? 'Codex executor command completed.'
          : (manualAutocodeArtifacts?.ok
              ? 'Autocode artifacts generated locally.'
              : 'Codex executor metadata ready.'),
        data: {
          branch: run.branch,
          branchResult,
          executor: cfg?.executor?.primary || 'codex',
          artifacts: manualAutocodeArtifacts?.ok ? manualAutocodeArtifacts : null,
        },
      };
    });
    if (!codeOut.ok) return this.finishRunFailure(runId, task.id, codeOut.message);

    const testsOut = await this.runStage(runId, 'tests', async () => {
      const cmd = String(cfg?.tests?.command || '').trim();
      if (!cmd) {
        return { message: 'No tests command configured; skipped.', data: { skipped: true } };
      }
      const testResult = await runCommand(cmd, {
        cwd: this.options.repoRoot || process.cwd(),
        timeoutMs: cfg?.tests?.timeoutMs || 60_000,
      });
      if (!testResult.ok) {
        throw new Error(testResult.stderr || testResult.stdout || 'tests failed');
      }
      return { message: 'Tests passed.', data: { skipped: false } };
    });
    if (!testsOut.ok) return this.finishRunFailure(runId, task.id, testsOut.message);

    const releaseOut = await this.runStage(runId, 'release', async () => {
      const rollbackSnapshot = this.snapshotRollbackAssets(runId);
      const buildResult = await this.runReleaseBuild();
      if (!buildResult.ok) throw new Error(buildResult.message || 'release build failed');
      return {
        message: 'Release step completed.',
        data: {
          build: buildResult.data || null,
          rollbackSnapshot,
        },
      };
    });
    if (!releaseOut.ok) return this.finishRunFailure(runId, task.id, releaseOut.message);

    const observeOut = await this.runStage(runId, 'observe', async () => {
      const canary = this.evaluateCanary();
      if (!canary.passed) {
        throw new Error(`SLO degraded (errorRate=${canary.errorRate}, p95=${canary.p95Ms}ms).`);
      }
      return {
        message: 'Canary SLO ok.',
        data: canary,
      };
    });
    if (!observeOut.ok) {
      const rollbackOut = await this.runStage(runId, 'rollback', async () => {
        const result = this.executeRollback(runId);
        if (!result.ok) throw new Error(result.message || 'rollback failed');
        return { message: result.message || 'Rollback done.', data: result };
      });
      if (!rollbackOut.ok) return this.finishRunFailure(runId, task.id, rollbackOut.message, { status: 'failed' });
      this.patchRun(runId, { status: 'rolled_back', stage: 'done', endedAt: nowIso(), rollback: rollbackOut.data || null });
      this.patchTask(task.id, { status: 'failed', updatedAt: nowIso() });
      this.runtime.activeRunId = '';
      this.saveState({ activeRunId: '', lastRunId: runId });
      return { ok: false, message: 'Run rolled back.' };
    }

    this.patchRun(runId, {
      status: 'completed',
      stage: 'done',
      endedAt: nowIso(),
      result: {
        release: releaseOut.data || null,
        observe: observeOut.data || null,
      },
      canary: observeOut.data || null,
      error: '',
    });
    this.patchTask(task.id, { status: 'completed', updatedAt: nowIso() });
    this.runtime.activeRunId = '';
    this.saveState({ activeRunId: '', lastRunId: runId });
    return { ok: true, runId };
  }

  finishRunFailure(runId = '', taskId = '', message = '', extra = {}) {
    this.patchRun(runId, {
      status: String(extra?.status || 'failed'),
      stage: String(extra?.stage || 'done'),
      endedAt: nowIso(),
      error: String(message || 'run failed'),
    });
    if (taskId) this.patchTask(taskId, { status: 'failed', updatedAt: nowIso() });
    this.runtime.activeRunId = '';
    this.saveState({ activeRunId: '', lastRunId: runId });
    return { ok: false, message: String(message || 'run failed') };
  }

  snapshotRollbackAssets(runId = '') {
    const runDir = path.join(this.rollbackDir, String(runId || safeId('run')).trim());
    ensureDir(runDir);
    const getManifestPath = typeof this.options.getUpdateManifestPath === 'function'
      ? this.options.getUpdateManifestPath
      : (() => '');
    const resolveExistingManifestPath = typeof this.options.resolveExistingManifestPath === 'function'
      ? this.options.resolveExistingManifestPath
      : ((x) => String(x || ''));
    const manifestCandidate = String(getManifestPath(this.options.getUpdateDirRuntime?.() || '') || '').trim();
    const manifestPath = resolveExistingManifestPath(manifestCandidate);
    const snapshot = { runId, createdAt: nowIso(), manifestPath: manifestPath || '', manifestBackupPath: '' };
    if (manifestPath && fs.existsSync(manifestPath)) {
      const backup = path.join(runDir, 'manifest.backup.json');
      try {
        fs.copyFileSync(manifestPath, backup);
        snapshot.manifestBackupPath = backup;
      } catch {}
    }
    writeJson(path.join(runDir, 'snapshot.json'), snapshot);
    return snapshot;
  }

  runReleaseBuild() {
    if (typeof this.options.runStandaloneBuild === 'function') {
      return Promise.resolve(this.options.runStandaloneBuild());
    }
    const scriptPath = String(this.options.buildScriptPath || '').trim()
      || path.resolve(this.options.repoRoot || process.cwd(), 'scripts', 'build-desktop-installers.ps1');
    if (!fs.existsSync(scriptPath)) {
      return Promise.resolve({ ok: false, message: `Build script not found: ${scriptPath}` });
    }
    const updateDir = typeof this.options.getUpdateDirRuntime === 'function'
      ? this.options.getUpdateDirRuntime()
      : path.resolve(this.options.repoRoot || process.cwd(), 'updates');
    ensureDir(updateDir);
    return new Promise((resolve) => {
      const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-Target', 'win', '-UpdateDir', updateDir];
      const child = spawn('powershell.exe', args, {
        cwd: this.options.repoRoot || process.cwd(),
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stderr = '';
      child.stderr?.on('data', (chunk) => { stderr = `${stderr}${String(chunk || '')}`.slice(-8000); });
      child.on('error', (error) => resolve({ ok: false, message: String(error?.message || 'release spawn error') }));
      child.on('close', (code) => {
        if (Number(code) === 0) {
          resolve({ ok: true, message: 'Standalone build completed.', data: { updateDir } });
        } else {
          resolve({ ok: false, message: stderr || `Build exited with code ${Number(code) || -1}` });
        }
      });
    });
  }

  evaluateCanary() {
    const cfg = this.getConfig();
    const canary = cfg.canaryPolicy || DEFAULT_CONFIG.canaryPolicy;
    const rows = this.getOperationLogs(220);
    const valid = rows.filter((row) => String(row?.route || '').startsWith('/api/'));
    const sampleSize = valid.length;
    const failures = valid.filter((row) => {
      const status = String(row?.status || '').toLowerCase();
      return status && !['ok', 'success', 'completed'].includes(status);
    }).length;
    const durations = valid.map((row) => Number(row?.durationMs || 0)).filter((v) => Number.isFinite(v) && v >= 0);
    const errorRate = sampleSize > 0 ? failures / sampleSize : 0;
    const p95Ms = percentile95(durations);
    const enoughSample = sampleSize >= Math.max(1, Number(canary.minSample || 1));
    const passed = !enoughSample || (errorRate <= Number(canary.sloMaxErrorRate || 0.05) && p95Ms <= Number(canary.sloP95Ms || 2500));
    return {
      passed,
      sampleSize,
      failures,
      errorRate: Number(errorRate.toFixed(4)),
      p95Ms: Math.round(p95Ms),
      thresholds: {
        maxErrorRate: Number(canary.sloMaxErrorRate || 0.05),
        maxP95Ms: Number(canary.sloP95Ms || 2500),
        minSample: Number(canary.minSample || 15),
      },
      strategy: String(canary.strategy || 'progressive'),
      steps: Array.isArray(canary.steps) ? canary.steps : [5, 25, 50, 100],
    };
  }

  executeRollback(runId = '') {
    const cfg = this.getConfig();
    const mode = String(cfg?.rollbackPolicy?.mode || 'strict').toLowerCase();
    if (mode !== 'strict') {
      return { ok: true, message: `Rollback policy ${mode}: no-op.` };
    }
    const runDir = path.join(this.rollbackDir, String(runId || '').trim());
    const snapshot = readJson(path.join(runDir, 'snapshot.json'), null);
    if (!snapshot) return { ok: false, message: 'Rollback snapshot missing.' };
    const manifestBackupPath = String(snapshot?.manifestBackupPath || '').trim();
    const targetManifestPath = String(snapshot?.manifestPath || '').trim();
    if (cfg?.rollbackPolicy?.restoreManifest !== false && manifestBackupPath && targetManifestPath) {
      if (fs.existsSync(manifestBackupPath)) {
        try {
          fs.copyFileSync(manifestBackupPath, targetManifestPath);
          return { ok: true, message: 'Strict rollback applied (manifest restored).', restoredManifest: targetManifestPath };
        } catch (error) {
          return { ok: false, message: String(error?.message || 'manifest restore failed') };
        }
      }
    }
    return { ok: true, message: 'Strict rollback finished (nothing to restore).' };
  }

  approveRun(runId = '', actor = 'admin') {
    const run = this.findRun(runId);
    if (!run) return { ok: false, message: 'Run not found.' };
    if (String(run.status || '').toLowerCase() !== 'requires_human_approval') {
      return { ok: false, message: 'Run does not require approval.' };
    }
    const next = this.patchRun(runId, {
      status: 'queued',
      stage: 'discover',
      approvedAt: nowIso(),
      approvedBy: String(actor || 'admin'),
      requiresApproval: false,
    });
    if (!next) return { ok: false, message: 'Run update failed.' };
    this.patchTask(run.taskId, { status: 'queued', updatedAt: nowIso() });
    this.executeRun(runId).catch((error) => {
      this.finishRunFailure(runId, run.taskId, String(error?.message || 'run failed after approval'));
    });
    return { ok: true, run: this.findRun(runId) };
  }

  control(action = '') {
    const normalized = String(action || '').trim().toLowerCase();
    if (!['pause', 'resume', 'stop'].includes(normalized)) {
      return { ok: false, message: 'Invalid action.' };
    }
    if (normalized === 'pause') {
      this.saveState({ mode: 'paused', paused: true });
      return { ok: true, message: 'Autopilot paused.' };
    }
    if (normalized === 'resume') {
      this.saveState({ mode: 'running', paused: false });
      return { ok: true, message: 'Autopilot resumed.' };
    }
    const active = this.runtime.activeRunId;
    this.saveState({ mode: 'paused', paused: true, activeRunId: active || '' });
    if (active) {
      this.runtime.stoppingRunId = active;
      this.appendRunLog(active, 'warn', 'Stop requested by operator.');
    }
    return { ok: true, message: active ? 'Stop requested for active run.' : 'No active run to stop.' };
  }

  getStatus() {
    const state = this.getState();
    const runs = this.getRuns().sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    const activeRun = runs.find((run) => String(run?.id || '') === String(state.activeRunId || '')) || null;
    return {
      ok: true,
      mode: state.mode,
      paused: state.paused,
      config: this.getConfig(),
      quota: this.getQuotaStatus(),
      activeRun,
      health: {
        ...(state.health || {}),
        ...(this.runtime.health || {}),
        lastTickAt: this.runtime.health?.lastTickAt || state.health?.lastTickAt || nowIso(),
      },
      discoveredCount: this.getDiscoveredTasks(500).length,
      updatedAt: nowIso(),
    };
  }

  listRuns(limit = 80) {
    const max = Math.max(1, Math.min(500, Number(limit || 80)));
    return this.getRuns()
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
      .slice(0, max);
  }
}
