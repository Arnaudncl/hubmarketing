import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const processes = new Set();
let stopping = false;

const spawnManaged = (label, command, args, extraEnv = {}) => {
  const child = spawn(command, args, {
    cwd: __dirname,
    stdio: 'inherit',
    env: {
      ...process.env,
      ...extraEnv,
    },
    windowsHide: false,
  });
  child.__label = label;
  processes.add(child);
  child.on('exit', (code, signal) => {
    processes.delete(child);
    console.error(`[dev] ${label} exited${code !== null ? ` with code ${code}` : ''}${signal ? ` (${signal})` : ''}.`);
    if (stopping) return;
    if (code && code !== 0) {
      shutdown(code);
      return;
    }
    if (signal) {
      shutdown(1);
      return;
    }
    shutdown(code || 0);
  });
  child.on('error', (error) => {
    processes.delete(child);
    console.error(`[dev] ${label} failed to start: ${error?.message || error}`);
    shutdown(1);
  });
  return child;
};

const shutdown = (code = 0) => {
  if (stopping) return;
  stopping = true;
  for (const child of processes) {
    try {
      child.kill('SIGTERM');
    } catch {}
  }
  setTimeout(() => process.exit(code), 150);
};

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

const viteBin = path.join(__dirname, 'node_modules', 'vite', 'bin', 'vite.js');
const apiEntry = path.join(__dirname, 'server', 'index.js');

spawnManaged('api', process.execPath, [apiEntry], {
  FORCE_COLOR: '1',
});
spawnManaged('ui', process.execPath, [viteBin, '--host', '0.0.0.0', '--port', '5173'], {
  FORCE_COLOR: '1',
});
