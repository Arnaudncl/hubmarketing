// Page « Poser une question à Sage » : envoie la question à /api/ask-sage/ask et affiche le déroulé en direct
// (requêtes, erreurs corrigées, tableau final, réponse). Tout le texte est inséré via textContent.
const API = '/api/ask-sage';
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

const EXAMPLES = [
  'Quels sont les bons de commande clients en cours, avec le client et le montant HT ?',
  'Quel est le chiffre d\'affaires HT par magasin le mois dernier ?',
  'Quels articles des BC clients en cours ont un stock à terme négatif ?',
  'Quels arrivages fournisseurs sont prévus dans les 60 prochains jours ?',
  'Top 20 des articles les plus vendus en quantité depuis le 1er octobre 2026.',
];

let lastSql = '';
let lastQuestion = '';
let running = null;

async function readStatus() {
  const res = await fetch(`${API}/status`, { credentials: 'same-origin', cache: 'no-store' });
  const json = await res.json().catch(() => ({}));
  return { res, json };
}

function show(section) {
  $('loginCard').hidden = section !== 'login';
  $('askCard').hidden = section !== 'ask';
}

async function boot() {
  let answer;
  try { answer = await readStatus(); } catch { $('status').textContent = 'Serveur injoignable'; return; }
  const { res, json } = answer;
  if (res.status === 401) { $('status').textContent = 'Non connecté'; show('login'); return; }
  if (!res.ok) { $('status').textContent = json.error || `Erreur ${res.status}`; show('none'); return; }
  show('ask');
  $('status').textContent = json.ollama ? `Ollama prêt · ${json.models.length} modèles` : 'Ollama ne répond pas sur ce poste';
  $('status').classList.toggle('bad', !json.ollama);
  const select = $('model');
  select.replaceChildren();
  for (const m of json.models) {
    const opt = el('option', null, `${m.name} (${(m.size / 1e9).toFixed(1)} Go)`);
    opt.value = m.name;
    if (m.name === json.defaultModel) opt.selected = true;
    select.append(opt);
  }
  const saved = localStorage.getItem('askSageModel');
  if (saved && json.models.some((m) => m.name === saved)) select.value = saved;
}

$('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('loginError').textContent = '';
  const res = await fetch('/api/campaigns/auth/login', {
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: $('loginUser').value, password: $('loginPass').value }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) { $('loginError').textContent = json.error || 'Connexion refusée.'; return; }
  boot();
});

for (const text of EXAMPLES) {
  const chip = el('button', 'chip', text);
  chip.type = 'button';
  chip.addEventListener('click', () => { $('question').value = text; $('question').focus(); });
  $('examples').append(chip);
}

function addStep(icon, text, cls = '') {
  const li = el('li', cls);
  li.append(el('i', `fa-solid ${icon}`), el('span', null, text));
  $('steps').append(li);
  return li;
}

function renderTable(columns, rows) {
  const table = $('table');
  table.replaceChildren();
  const head = el('tr');
  for (const c of columns) head.append(el('th', null, c));
  const thead = el('thead'); thead.append(head);
  const tbody = el('tbody');
  for (const row of rows.slice(0, 500)) {
    const tr = el('tr');
    row.forEach((v) => {
      const isNum = typeof v === 'number';
      const text = v == null ? '' : isNum ? v.toLocaleString('fr-FR', { maximumFractionDigits: 2 }) : String(v);
      tr.append(el('td', isNum ? 'num' : '', text));
    });
    tbody.append(tr);
  }
  table.append(thead, tbody);
}

function handle(event) {
  switch (event.type) {
    case 'step': addStep('fa-brain', event.text, 'muted'); break;
    case 'sql': {
      const li = addStep('fa-database', 'Requête envoyée à Sage');
      const d = el('details'); d.append(el('summary', null, 'voir la requête'), el('pre', null, event.sql));
      li.append(d);
      break;
    }
    case 'sql_error': addStep('fa-triangle-exclamation', `Erreur SQL, le modèle va corriger : ${event.error}`, 'warn'); break;
    case 'result':
      addStep('fa-table', `${event.rows.length}${event.truncated ? '+' : ''} ligne(s) en ${event.ms} ms`, 'ok');
      lastSql = event.sql;
      $('result').hidden = false;
      $('resultInfo').textContent = `${event.rows.length}${event.truncated ? '+ (limité)' : ''} ligne(s)${event.rows.length > 500 ? ' — 500 affichées, toutes dans l\'export Excel' : ''}`;
      $('finalSql').textContent = event.sql;
      renderTable(event.columns, event.rows);
      break;
    case 'answer':
      $('answer').hidden = false;
      $('answer').textContent = event.text;
      $('answer').classList.toggle('incomplete', !!event.incomplete);
      break;
    case 'error': addStep('fa-circle-xmark', event.error, 'bad'); break;
    case 'done': $('runTitle').textContent = `Terminé en ${Math.round(event.ms / 1000)} s`; break;
    default: break;
  }
}

$('askForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (running) return;
  const question = $('question').value.trim();
  if (!question) return;
  lastQuestion = question;
  lastSql = '';
  localStorage.setItem('askSageModel', $('model').value);
  $('runCard').hidden = false;
  $('runTitle').textContent = 'En cours…';
  $('steps').replaceChildren();
  $('answer').hidden = true;
  $('result').hidden = true;
  $('askBtn').disabled = true;
  const t0 = Date.now();
  const timer = setInterval(() => { $('timer').textContent = `${Math.round((Date.now() - t0) / 1000)} s`; }, 500);
  running = new AbortController();
  try {
    const res = await fetch(`${API}/ask`, {
      method: 'POST', credentials: 'same-origin', signal: running.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question, model: $('model').value, think: $('think').checked }),
    });
    if (!res.ok) {
      const json = await res.json().catch(() => ({}));
      handle({ type: 'error', error: json.error || `Erreur ${res.status}` });
      $('runTitle').textContent = 'Échec';
      return;
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line) { try { handle(JSON.parse(line)); } catch {} }
      }
    }
  } catch (err) {
    handle({ type: 'error', error: err.message });
  } finally {
    clearInterval(timer);
    running = null;
    $('askBtn').disabled = false;
  }
});

$('exportBtn').addEventListener('click', async () => {
  if (!lastSql) return;
  const btn = $('exportBtn');
  btn.disabled = true;
  try {
    const res = await fetch(`${API}/export`, {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sql: lastSql, question: lastQuestion, answer: $('answer').hidden ? '' : $('answer').textContent }),
    });
    if (!res.ok) { const json = await res.json().catch(() => ({})); alert(json.error || 'Export impossible.'); return; }
    const blob = await res.blob();
    const a = el('a');
    a.href = URL.createObjectURL(blob);
    a.download = `question-sage-${new Date().toISOString().slice(0, 10)}.xlsx`;
    a.click();
    URL.revokeObjectURL(a.href);
  } finally {
    btn.disabled = false;
  }
});

boot();
