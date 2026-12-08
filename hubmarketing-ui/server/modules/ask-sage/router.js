// /api/ask-sage : questions libres sur Sage, posées à un modèle local (Ollama), en lecture seule.
// Prototype : désactivé tant que ASK_SAGE_ENABLED n'est pas à 1, et réservé aux administrateurs.
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { askSage } from './agent.js';
import { buildAnswerWorkbook } from './export-xlsx.js';
import { checkReadOnlySql, runReadOnly } from './sql-guard.js';

export function createAskSageRouter({
  identify,
  getPool,
  dataDir,
  enabled = () => String(process.env.ASK_SAGE_ENABLED || '').trim() === '1',
  ollamaBaseUrl = () => String(process.env.OLLAMA_LOCAL_BASE_URL || 'http://127.0.0.1:11434').trim().replace(/\/+$/, ''),
  defaultModel = () => String(process.env.ASK_SAGE_MODEL || 'qwen3.5:latest').trim(),
  maxRows = 2000,
}) {
  const router = express.Router();
  const logFile = path.join(dataDir, 'ask-sage', 'log.jsonl');
  let busy = false;

  const appendLog = (entry) => {
    try {
      fs.mkdirSync(path.dirname(logFile), { recursive: true });
      fs.appendFileSync(logFile, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
    } catch {}
  };

  router.use((req, res, next) => {
    if (!enabled()) return res.status(404).json({ error: 'Module « Poser une question » désactivé (ASK_SAGE_ENABLED).' });
    const { who, status, code, error } = identify(req);
    if (!who) return res.status(status || 401).json({ code, error: error || 'Connexion requise.' });
    if (!who.permissions?.has('admin')) return res.status(403).json({ error: 'Réservé aux administrateurs pendant le prototype.' });
    req.askWho = who;
    return next();
  });

  const runSql = async (sql) => runReadOnly(await getPool(), sql, { maxRows });
  const listColumns = async (table) => {
    const name = String(table || '').replace(/^dbo\./i, '').replace(/[[\]]/g, '').trim();
    if (!/^[FP]_[A-Z0-9_]+$/i.test(name)) throw new Error('Nom de table Sage invalide (ex. F_DOCLIGNE).');
    const req = (await getPool()).request();
    req.input('t', name);
    const { recordset } = await req.query("SELECT COLUMN_NAME AS c, DATA_TYPE AS t FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME = @t AND COLUMN_NAME NOT LIKE 'cb%' ORDER BY ORDINAL_POSITION");
    if (!recordset.length) throw new Error(`Table ${name} introuvable.`);
    return recordset.map((r) => `${r.c} (${r.t})`);
  };

  router.get('/status', async (_req, res) => {
    let models = [];
    let ollama = true;
    try {
      const r = await fetch(`${ollamaBaseUrl()}/api/tags`, { signal: AbortSignal.timeout(3000) });
      models = ((await r.json()).models || []).map((m) => ({ name: m.name, size: m.size }));
    } catch { ollama = false; }
    res.json({ ok: true, ollama, models, defaultModel: defaultModel(), busy });
  });

  router.post('/ask', express.json({ limit: '64kb' }), async (req, res) => {
    const question = String(req.body?.question || '').trim();
    const model = String(req.body?.model || defaultModel()).trim();
    const think = typeof req.body?.think === 'boolean' ? req.body.think : false;
    if (!question) return res.status(400).json({ error: 'Posez une question.' });
    if (busy) return res.status(429).json({ error: 'Une question est déjà en cours de traitement : le modèle local ne traite qu\'une question à la fois.' });
    busy = true;
    const started = Date.now();
    const ctrl = new AbortController();
    res.on('close', () => { if (!res.writableFinished) ctrl.abort(); });
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    const emit = (event) => { if (!res.writableEnded) res.write(`${JSON.stringify(event)}\n`); };
    let outcome = null;
    let failure = null;
    try {
      outcome = await askSage({ question, model, think, baseUrl: ollamaBaseUrl(), runSql, listColumns, emit, signal: ctrl.signal });
    } catch (err) {
      failure = err.message;
      emit({ type: 'error', error: err.message });
    } finally {
      busy = false;
      emit({ type: 'done', ms: Date.now() - started });
      res.end();
      appendLog({ user: req.askWho.username, model, think, question, queries: outcome?.queries || [], answer: outcome?.answer || '', ok: !failure && !outcome?.incomplete, error: failure, ms: Date.now() - started });
    }
    return undefined;
  });

  router.post('/export', express.json({ limit: '64kb' }), async (req, res) => {
    const checked = checkReadOnlySql(req.body?.sql);
    if (!checked.ok) return res.status(400).json({ error: checked.error });
    try {
      const result = await runSql(checked.sql);
      const wb = await buildAnswerWorkbook({
        question: String(req.body?.question || '').slice(0, 250),
        answer: String(req.body?.answer || '').slice(0, 4000),
        sql: checked.sql,
        maxRows,
        ...result,
      });
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="question-sage-${new Date().toISOString().slice(0, 10)}.xlsx"`);
      await wb.xlsx.write(res);
      return res.end();
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  return router;
}
