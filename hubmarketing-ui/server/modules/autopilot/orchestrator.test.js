import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { AutopilotOrchestrator } from './orchestrator.js';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'autopilot-test-'));
}

test('classifySensitivity detects sensitive scope', () => {
  const baseDir = makeTempDir();
  const orchestrator = new AutopilotOrchestrator({ baseDir });
  const out = orchestrator.classifySensitivity(['/api/system/auth/login', 'catalog']);
  assert.equal(out.sensitive, true);
  assert.ok(Array.isArray(out.matches) && out.matches.length >= 1);
  orchestrator.shutdown();
});

test('quota hard-stop blocks run creation above limits', () => {
  const baseDir = makeTempDir();
  const orchestrator = new AutopilotOrchestrator({
    baseDir,
    readOperationLogs: () => [],
  });
  orchestrator.init();
  orchestrator.patchConfig({ quotaDaily: 1, quotaWeekly: 1, overflowPolicy: 'hard-stop' });
  orchestrator.saveTasks([{
    id: 'task-1',
    title: 'Task 1',
    description: 'Simple task',
    status: 'discovered',
    priority: 80,
    touchedPaths: ['/api/sage/products'],
    fingerprint: 'task-1',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }]);
  const run1 = orchestrator.createRun({ taskId: 'task-1', trigger: 'test' });
  assert.equal(run1.ok, true);
  orchestrator.patchTask('task-1', { status: 'discovered' });
  const run2 = orchestrator.createRun({ taskId: 'task-1', trigger: 'test' });
  assert.equal(run2.ok, false);
  assert.match(String(run2.message || ''), /Quota/i);
  orchestrator.shutdown();
});

test('discoverTasks creates runtime error tasks and perf tasks', () => {
  const baseDir = makeTempDir();
  const orchestrator = new AutopilotOrchestrator({
    baseDir,
    readOperationLogs: () => [
      { route: '/api/sage/products', status: 'failed', durationMs: 120, at: new Date().toISOString(), message: 'DB timeout' },
      { route: '/api/sage/products', status: 'ok', durationMs: 4300, at: new Date().toISOString() },
    ],
  });
  const rows = orchestrator.discoverTasks({ persist: false, limit: 50 });
  assert.ok(rows.some((row) => String(row.fingerprint || '').startsWith('error:')));
  assert.ok(rows.some((row) => String(row.fingerprint || '').startsWith('perf:')));
  orchestrator.shutdown();
});

