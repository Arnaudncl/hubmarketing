import express from 'express';
import { existsSync } from 'fs';
import { spawn } from 'child_process';

const REMOTION_BASE_URL = process.env.REMOTION_BASE_URL || 'http://localhost:4001';
const REMOTION_HEALTH_URL = process.env.REMOTION_HEALTH_URL || `${REMOTION_BASE_URL}/`;
const REMOTION_APP_DIR = process.env.REMOTION_APP_DIR || 'D:/Videos';
const REMOTION_START_COMMAND = process.env.REMOTION_START_COMMAND || 'npm run dev -- --port 4001';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const isRemotionReachable = async () => {
  const fallbackBatchUrl = `${String(REMOTION_BASE_URL || '').replace(/\/+$/, '')}/batch`;
  const candidates = [...new Set([REMOTION_HEALTH_URL, REMOTION_BASE_URL, fallbackBatchUrl].filter(Boolean))];
  for (const url of candidates) {
    try {
      const res = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(1500) });
      if (!(res.status >= 200 && res.status < 400)) continue;
      const ctype = String(res.headers?.get?.('content-type') || '').toLowerCase();
      if (ctype.includes('application/json')) {
        const body = await res.json().catch(() => null);
        const service = String(body?.service || '').toLowerCase();
        if (service.includes('hubmarketing')) continue;
      }
      return true;
    } catch {
      // continue with next candidate
    }
  }
  return false;
};

const spawnRemotionProcess = () => {
  if (!existsSync(REMOTION_APP_DIR)) {
    throw new Error(`REMOTION_APP_DIR introuvable: ${REMOTION_APP_DIR}`);
  }
  if (process.platform === 'win32') {
    const child = spawn('cmd.exe', ['/c', REMOTION_START_COMMAND], {
      cwd: REMOTION_APP_DIR,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
    return child;
  }
  const child = spawn('sh', ['-lc', REMOTION_START_COMMAND], {
    cwd: REMOTION_APP_DIR,
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
  return child;
};

const waitUntilRemotionReady = async (timeoutMs = 45000) => {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (await isRemotionReachable()) return true;
    await wait(1000);
  }
  return false;
};

/**
 * Remotion Export Router
 * Provides a queue mechanism: HubMarketing stores a product selection,
 * Remotion batch page consumes it once.
 */
export function createRemotionRouter() {
  const router = express.Router();

  // In-memory queue (cleared after first read)
  let exportQueue = null;
  let launchPromise = null;

  router.post('/ensure-running', async (_req, res) => {
    try {
      if (await isRemotionReachable()) {
        return res.json({ ok: true, running: true, started: false, appUrl: REMOTION_BASE_URL });
      }
      if (!launchPromise) {
        launchPromise = (async () => {
          spawnRemotionProcess();
          const ready = await waitUntilRemotionReady(45000);
          if (!ready) {
            throw new Error('Remotion ne répond pas après le lancement automatique.');
          }
          return { ok: true, running: true, started: true, appUrl: REMOTION_BASE_URL };
        })().finally(() => {
          launchPromise = null;
        });
      }
      const payload = await launchPromise;
      res.json(payload);
    } catch (err) {
      res.status(500).json({ ok: false, message: String(err?.message || err) });
    }
  });

  // ── POST /api/remotion/export-queue ─────────────────────────────────────────
  // HubMarketing pushes a product selection + promo config
  router.post('/export-queue', express.json(), (req, res) => {
    try {
      const { rows, sharedConfig } = req.body;
      if (!Array.isArray(rows) || rows.length === 0) {
        return res.status(400).json({ error: 'rows is required and must be non-empty' });
      }
      exportQueue = { rows, sharedConfig: sharedConfig || {}, pushedAt: Date.now() };
      res.json({ ok: true, count: rows.length });
    } catch (err) {
      res.status(500).json({ error: String(err?.message || err) });
    }
  });

  // ── GET /api/remotion/export-queue ──────────────────────────────────────────
  // Remotion batch page polls this once; data is cleared after read
  router.get('/export-queue', (_req, res) => {
    if (!exportQueue) {
      return res.json({ pending: false });
    }
    // Auto-expire after 10 minutes
    if (Date.now() - exportQueue.pushedAt > 10 * 60 * 1000) {
      exportQueue = null;
      return res.json({ pending: false });
    }
    const data = exportQueue;
    exportQueue = null; // consume once
    res.json({ pending: true, ...data });
  });

  // ── DELETE /api/remotion/export-queue ───────────────────────────────────────
  // Cancel pending export
  router.delete('/export-queue', (_req, res) => {
    exportQueue = null;
    res.json({ ok: true });
  });

  return router;
}
