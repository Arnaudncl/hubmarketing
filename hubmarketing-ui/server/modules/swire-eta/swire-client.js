// Interrogation de la page publique de suivi Swire avec Edge sans interface.
// Le site (Blazor Server) n'expose pas d'API : on lit le texte affiché, via le protocole DevTools et le
// WebSocket natif de Node (aucune dépendance à ajouter).

import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { parseTrackingText } from './parse.js';

const TRACKING_URL = 'https://online.swireshipping.com/tracking';
const BROWSER_CANDIDATES = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
];
const PAGE_TIMEOUT_MS = 45_000;
const POLL_MS = 1_000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function connectDevTools(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const pending = new Map();
    let nextId = 0;
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      const waiter = pending.get(message.id);
      if (!waiter) return;
      pending.delete(message.id);
      if (message.error) waiter.reject(new Error(message.error.message));
      else waiter.resolve(message.result);
    };
    socket.onopen = () => resolve({
      send(method, params = {}) {
        const id = ++nextId;
        return new Promise((res, rej) => {
          pending.set(id, { resolve: res, reject: rej });
          socket.send(JSON.stringify({ id, method, params }));
        });
      },
      close: () => socket.close(),
    });
    socket.onerror = () => reject(new Error('Connexion au navigateur impossible.'));
  });
}

export async function openSwireClient() {
  const browserPath = process.env.SWIRE_BROWSER_PATH || BROWSER_CANDIDATES.find((candidate) => existsSync(candidate));
  if (!browserPath) throw new Error('Edge ou Chrome introuvable (renseigner SWIRE_BROWSER_PATH).');

  const profile = await mkdtemp(path.join(os.tmpdir(), 'swire-eta-'));
  const browser = spawn(browserPath, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank',
  ], { stdio: 'ignore' });

  browser.unref();
  let port = null;

  // Sous Windows, tuer le processus lancé ne ferme pas Edge : on lui demande de se fermer,
  // puis on force l'arrêt de son arbre de processus s'il répond encore.
  const devToolsAnswers = () => fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1_000) }).then((r) => r.json()).catch(() => null);
  const dispose = async () => {
    const info = port ? await devToolsAnswers() : null;
    if (info) {
      const control = await connectDevTools(info.webSocketDebuggerUrl).catch(() => null);
      control?.send('Browser.close').catch(() => {});
      for (let i = 0; i < 20 && await devToolsAnswers(); i += 1) await sleep(250);
      control?.close();
    }
    if (!port || await devToolsAnswers()) spawnSync('taskkill', ['/T', '/F', '/PID', String(browser.pid)], { stdio: 'ignore' });
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }).catch(() => {});
  };

  try {
    for (let i = 0; i < 60 && !port; i += 1) {
      await sleep(250);
      port = await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8').then((text) => text.split('\n')[0].trim()).catch(() => null);
    }
    if (!port) throw new Error('Le navigateur n\'a pas démarré.');
    const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
    const page = await connectDevTools(target.webSocketDebuggerUrl);

    const readText = async () => (await page.send('Runtime.evaluate', {
      expression: 'document.body ? document.body.innerText : ""',
      returnByValue: true,
    })).result?.value || '';

    return {
      // type : booking | bl | container. Renvoie { outcome: 'found' | 'not_found' | 'pending', ... }.
      // « pending » signifie que Swire n'a rien affiché à temps : ce n'est jamais une réponse négative.
      async lookup(type, ref) {
        const url = `${TRACKING_URL}?type=${encodeURIComponent(type)}&query=${encodeURIComponent(ref)}`;
        await page.send('Page.navigate', { url });
        const deadline = Date.now() + PAGE_TIMEOUT_MS;
        let previous = null;
        while (Date.now() < deadline) {
          await sleep(POLL_MS);
          const text = await readText().catch(() => '');
          const parsed = parseTrackingText(text);
          // Le texte doit citer la référence demandée (pas l'ancienne page) et être stabilisé.
          if (parsed.outcome !== 'pending' && text.toUpperCase().includes(ref) && text === previous) return parsed;
          previous = text;
        }
        return { outcome: 'pending' };
      },
      async close() {
        page.close();
        await dispose();
      },
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}

// Une expédition « Planned » n'a pas encore de BL : booking d'abord, puis BL. Un conteneur en dernier recours.
export async function trackOrderRefs(client, refs, { cache = new Map(), pauseMs = 2_000 } = {}) {
  let sawPending = false;
  for (const ref of refs) {
    const types = ref.kind === 'container' ? ['container'] : ['booking', 'bl'];
    for (const type of types) {
      const key = `${type}:${ref.value}`;
      if (!cache.has(key)) {
        cache.set(key, await client.lookup(type, ref.value));
        await sleep(pauseMs);
      }
      const tracking = cache.get(key);
      if (tracking.outcome === 'found') return { tracking, ref: ref.value, type };
      if (tracking.outcome === 'pending') sawPending = true;
    }
  }
  return { tracking: { outcome: sawPending ? 'pending' : 'not_found' }, ref: refs.map((r) => r.value).join(' / '), type: null };
}
