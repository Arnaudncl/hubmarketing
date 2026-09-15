import path from 'path';
import fs from 'fs';
import os from 'os';
import express from 'express';
import { AutopilotOrchestrator } from './orchestrator.js';

function isWritableDir(dirPath = '') {
  const target = String(dirPath || '').trim();
  if (!target) return false;
  try {
    fs.mkdirSync(target, { recursive: true });
    const probe = path.join(target, `.write-probe-${process.pid}-${Date.now()}.tmp`);
    fs.writeFileSync(probe, 'ok', 'utf8');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

function isWritableAutopilotStorage(dirPath = '') {
  const base = String(dirPath || '').trim();
  if (!base) return false;
  if (!isWritableDir(base)) return false;
  const requiredFiles = [
    'autopilot-config.json',
    'autopilot-state.json',
    'autopilot-runs.json',
    'autopilot-tasks.json',
    'autopilot-quota.json',
  ];
  try {
    for (const name of requiredFiles) {
      const filePath = path.join(base, name);
      if (!fs.existsSync(filePath)) continue;
      const fd = fs.openSync(filePath, 'r+');
      fs.closeSync(fd);
    }
    return true;
  } catch {
    return false;
  }
}

function resolveAutopilotBaseDir(options = {}) {
  const fromOptions = String(options?.baseDir || '').trim();
  const fromOfflineCache = path.resolve(options?.offlineCacheDir || process.cwd(), 'autopilot-orchestrator');
  const appDataRoot = String(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')).trim();
  const localAppDataRoot = String(process.env.LOCALAPPDATA || '').trim();
  const userFallback = path.join(appDataRoot, 'hubmarketing-ui', 'offline-cache', 'autopilot-orchestrator');
  const localFallback = localAppDataRoot
    ? path.join(localAppDataRoot, 'HouseInsight', 'offline-cache', 'autopilot-orchestrator')
    : '';
  const candidates = [fromOptions, fromOfflineCache, userFallback, localFallback]
    .map((v) => String(v || '').trim())
    .filter(Boolean);
  for (const candidate of candidates) {
    const resolved = path.resolve(candidate);
    if (isWritableAutopilotStorage(resolved)) return resolved;
  }
  return path.resolve(fromOptions || fromOfflineCache);
}

export function createAutopilotRouter(options = {}) {
  const router = express.Router();
  const baseDir = resolveAutopilotBaseDir(options);
  const orchestrator = new AutopilotOrchestrator({
    ...options,
    baseDir,
  });
  let initError = '';
  try {
    orchestrator.init();
  } catch (error) {
    initError = String(error?.message || error || 'Autopilot init failed.');
  }

  router.get('/status', (_req, res) => {
    try {
      const status = orchestrator.getStatus();
      res.json(initError
        ? {
            ...status,
            ok: false,
            message: 'Autopilot indisponible.',
            error: initError,
            baseDir,
          }
        : status);
    } catch (error) {
      res.status(500).json({ ok: false, message: error?.message || 'Autopilot status unavailable.' });
    }
  });

  router.use((req, res, next) => {
    if (!initError) return next();
    res.status(503).json({
      ok: false,
      message: 'Autopilot indisponible: stockage non accessible.',
      error: initError,
      baseDir,
    });
  });

  router.get('/runs', (req, res) => {
    try {
      const limit = Math.max(1, Math.min(500, Number(req.query.limit || 100)));
      const statusFilter = String(req.query.status || '').trim().toLowerCase();
      let rows = orchestrator.listRuns(limit);
      if (statusFilter) {
        rows = rows.filter((row) => String(row?.status || '').toLowerCase() === statusFilter);
      }
      res.json({ ok: true, count: rows.length, rows });
    } catch (error) {
      res.status(500).json({ ok: false, message: error?.message || 'Runs list unavailable.' });
    }
  });

  router.get('/runs/:id', (req, res) => {
    try {
      const run = orchestrator.findRun(req.params.id);
      if (!run) {
        res.status(404).json({ ok: false, message: 'Run not found.' });
        return;
      }
      res.json({ ok: true, run });
    } catch (error) {
      res.status(500).json({ ok: false, message: error?.message || 'Run detail unavailable.' });
    }
  });

  router.post('/runs', async (req, res) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const taskId = String(body.taskId || '').trim();
      const objective = String(body.objective || body.prompt || body.message || '').trim();
      if (!taskId && objective) {
        const actor = String(body.actor || body.username || 'assistant-ui').trim() || 'assistant-ui';
        const taskOut = orchestrator.createManualTask(objective, { actor });
        if (!taskOut.ok || !taskOut.task?.id) {
          res.status(400).json(taskOut?.ok === false ? taskOut : { ok: false, message: 'Manual task creation failed.' });
          return;
        }
        const created = orchestrator.createRun({ taskId: taskOut.task.id, trigger: 'assistant' });
        if (!created.ok) {
          res.status(400).json(created);
          return;
        }
        if (String(created.run?.status || '').toLowerCase() !== 'requires_human_approval') {
          orchestrator.executeRun(created.run.id).catch(() => {});
        }
        res.json({
          ok: true,
          task: taskOut.task,
          reusedTask: !!taskOut.reused,
          run: orchestrator.findRun(created.run.id),
        });
        return;
      }
      if (!taskId) {
        orchestrator.discoverTasks({ persist: true, limit: 160 });
        const tasks = orchestrator.getDiscoveredTasks(1);
        if (!tasks.length) {
          res.status(404).json({ ok: false, message: 'No discovered task available.' });
          return;
        }
        const created = orchestrator.createRun({ taskId: tasks[0].id, trigger: 'manual' });
        if (!created.ok) {
          res.status(400).json(created);
          return;
        }
        if (String(created.run?.status || '').toLowerCase() !== 'requires_human_approval') {
          orchestrator.executeRun(created.run.id).catch(() => {});
        }
        res.json({ ok: true, run: orchestrator.findRun(created.run.id) });
        return;
      }
      const created = orchestrator.createRun({ taskId, trigger: 'manual' });
      if (!created.ok) {
        res.status(400).json(created);
        return;
      }
      if (String(created.run?.status || '').toLowerCase() !== 'requires_human_approval') {
        orchestrator.executeRun(created.run.id).catch(() => {});
      }
      res.json({ ok: true, run: orchestrator.findRun(created.run.id) });
    } catch (error) {
      res.status(500).json({ ok: false, message: error?.message || 'Run creation failed.' });
    }
  });

  router.post('/runs/:id/approve', (req, res) => {
    try {
      const actor = String(req.body?.actor || req.body?.username || 'admin').trim() || 'admin';
      const result = orchestrator.approveRun(req.params.id, actor);
      if (!result.ok) {
        res.status(400).json(result);
        return;
      }
      res.json({ ok: true, run: result.run });
    } catch (error) {
      res.status(500).json({ ok: false, message: error?.message || 'Approval failed.' });
    }
  });

  router.post('/control', (req, res) => {
    try {
      const action = String(req.body?.action || '').trim().toLowerCase();
      const out = orchestrator.control(action);
      if (!out.ok) {
        res.status(400).json(out);
        return;
      }
      res.json({ ok: true, message: out.message, status: orchestrator.getStatus() });
    } catch (error) {
      res.status(500).json({ ok: false, message: error?.message || 'Autopilot control failed.' });
    }
  });

  router.get('/quota', (_req, res) => {
    try {
      res.json({ ok: true, quota: orchestrator.getQuotaStatus() });
    } catch (error) {
      res.status(500).json({ ok: false, message: error?.message || 'Quota unavailable.' });
    }
  });

  router.get('/tasks/discovered', (req, res) => {
    try {
      const limit = Math.max(1, Math.min(500, Number(req.query.limit || 120)));
      const rows = orchestrator.getDiscoveredTasks(limit);
      res.json({ ok: true, count: rows.length, rows });
    } catch (error) {
      res.status(500).json({ ok: false, message: error?.message || 'Tasks unavailable.' });
    }
  });

  router.post('/tasks/discover', (req, res) => {
    try {
      const limit = Math.max(20, Math.min(500, Number(req.body?.limit || 160)));
      const rows = orchestrator.discoverTasks({ persist: true, limit });
      res.json({
        ok: true,
        discoveredCount: rows.filter((row) => String(row?.status || '').toLowerCase() === 'discovered').length,
        total: rows.length,
      });
    } catch (error) {
      res.status(500).json({ ok: false, message: error?.message || 'Task discovery failed.' });
    }
  });

  router.get('/config', (_req, res) => {
    try {
      res.json({ ok: true, config: orchestrator.getConfig() });
    } catch (error) {
      res.status(500).json({ ok: false, message: error?.message || 'Config unavailable.' });
    }
  });

  router.post('/config', (req, res) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const config = orchestrator.patchConfig(body);
      res.json({ ok: true, config });
    } catch (error) {
      res.status(500).json({ ok: false, message: error?.message || 'Config update failed.' });
    }
  });

  router.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'autopilot-orchestrator', status: orchestrator.getStatus() });
  });

  return router;
}
