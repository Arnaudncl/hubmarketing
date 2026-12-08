// Boucle « question libre sur Sage » : le modèle local (Ollama) écrit des requêtes SELECT, le serveur les exécute
// en lecture seule (sql-guard.js), le modèle lit le résultat, corrige si besoin, puis répond en français.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const GUIDE_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'guide.md');
const PREVIEW_ROWS = 25;

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'executer_sql',
      description: 'Exécute UNE requête SELECT T-SQL (SQL Server) en lecture seule sur la base Sage et renvoie le résultat.',
      parameters: { type: 'object', properties: { requete: { type: 'string', description: 'La requête SELECT complète.' } }, required: ['requete'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'colonnes_table',
      description: "Liste les colonnes d'une table Sage (ex. F_DOCLIGNE) quand le guide ne suffit pas.",
      parameters: { type: 'object', properties: { table: { type: 'string' } }, required: ['table'] },
    },
  },
];

const today = () => new Date().toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const ymd = (d) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
const monthName = (d) => d.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });

// Les petits modèles se trompent sur « le mois dernier » : on leur donne les bornes toutes calculées.
export function periodHints(now = new Date()) {
  const d = (y, m, day = 1) => new Date(y, m, day);
  const y = now.getFullYear();
  const m = now.getMonth();
  const monday = d(y, m, now.getDate() - ((now.getDay() + 6) % 7));
  return [
    'Périodes : à utiliser UNIQUEMENT si la question parle d\'une période (aujourd\'hui, ce mois, l\'an dernier…). Sans période dans la question, aucun filtre de date. Bornes (fin exclue) :',
    `- aujourd'hui : DO_Date >= '${ymd(now)}' AND DO_Date < '${ymd(d(y, m, now.getDate() + 1))}'`,
    `- cette semaine (depuis lundi) : >= '${ymd(monday)}' AND < '${ymd(d(y, m, now.getDate() + 1))}'`,
    `- ce mois-ci (${monthName(now)}) : >= '${ymd(d(y, m))}' AND < '${ymd(d(y, m + 1))}'`,
    `- le mois dernier (${monthName(d(y, m - 1))}) : >= '${ymd(d(y, m - 1))}' AND < '${ymd(d(y, m))}'`,
    `- cette année (${y}) : >= '${y}0101' AND < '${y + 1}0101' ; l'an dernier (${y - 1}) : >= '${y - 1}0101' AND < '${y}0101'`,
  ].join('\n');
}

export function buildSystemPrompt() {
  const guide = fs.readFileSync(GUIDE_PATH, 'utf8');
  return [
    `Tu es l'analyste données de House Store (magasins de meubles et décoration en Nouvelle-Calédonie). Nous sommes le ${today()}.`,
    'Tu réponds aux questions en interrogeant la base Sage avec l\'outil executer_sql. Méthode :',
    '1. Appuie-toi sur le guide ci-dessous (tables, types de documents, règles de calcul).',
    '2. Si tu dois trouver un client, un fournisseur ou un article par son nom, fais d\'abord une petite requête de recherche.',
    '3. Lis le résultat. En cas d\'erreur SQL, corrige la requête et réessaie. Si le résultat est VIDE, ne conclus pas tout de suite : vérifie tes filtres (nom du tiers trouvé ? filtre de date justifié ? bon type de document ?) et réessaie une version plus large.',
    '4. La DERNIÈRE requête exécutée doit produire le tableau final à montrer à l\'utilisateur (colonnes lisibles, triées).',
    '5. Réponds ensuite en français, en 3 à 6 phrases ou puces courtes : les chiffres clés et ce qui mérite attention. Le tableau est déjà affiché à l\'utilisateur : ne le recopie pas. N\'invente jamais un chiffre absent des résultats.',
    'Vocabulaire : « rupture » = stock réel <= 0 ; « manque » = stock à terme < 0 ; un stock à terme de 0 est juste couvert, pas une rupture.',
    'Si la question est ambiguë, choisis l\'interprétation la plus courante et dis-le.',
    '',
    periodHints(),
    '',
    guide,
  ].join('\n');
}

// Certains modèles (qwen2.5-coder) écrivent l'appel d'outil en texte au lieu d'un vrai appel : on le récupère.
export function extractTextToolCall(content = '') {
  const text = String(content || '').trim();
  const json = text.match(/\{[\s\S]*"name"\s*:\s*"(executer_sql|colonnes_table)"[\s\S]*\}/);
  if (json) {
    try {
      const parsed = JSON.parse(json[0]);
      const args = typeof parsed.arguments === 'string' ? JSON.parse(parsed.arguments) : (parsed.arguments || parsed.parameters || {});
      return { name: parsed.name, arguments: args };
    } catch {}
  }
  const sql = text.match(/```sql\s*([\s\S]*?)```/i);
  if (sql && /^\s*(select|with)\b/i.test(sql[1])) return { name: 'executer_sql', arguments: { requete: sql[1].trim() } };
  return null;
}

async function ollamaChat({ baseUrl, model, messages, think, timeoutMs, signal }) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const onAbort = () => ctrl.abort();
  signal?.addEventListener('abort', onAbort);
  try {
    const body = { model, messages, tools: TOOLS, stream: false, keep_alive: '30m', options: { temperature: 0.1, num_ctx: 16384 } };
    // gpt-oss ne se désactive pas : il prend un niveau de réflexion (low / medium / high) au lieu d'un booléen.
    if (/^gpt-oss/i.test(model)) body.think = think ? 'high' : 'low';
    else if (typeof think === 'boolean') body.think = think;
    const res = await fetch(`${baseUrl}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctrl.signal });
    const json = await res.json().catch(() => null);
    if (!res.ok) throw new Error(json?.error || `Ollama a répondu ${res.status}.`);
    return json.message || { role: 'assistant', content: '' };
  } catch (err) {
    if (ctrl.signal.aborted && !signal?.aborted) throw new Error(`Le modèle n'a pas répondu en ${Math.round(timeoutMs / 1000)} s.`);
    throw err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

// Les modèles ne rangent pas toujours la requête au même endroit : { requete: "…" }, { requete: { query: "…" } },
// { sql: "…" }… On prend le premier texte qui ressemble à une requête, sinon le premier texte trouvé.
export function sqlFromArguments(args) {
  const texts = [];
  const walk = (v, depth = 0) => {
    if (depth > 4 || v == null) return;
    if (typeof v === 'string') { texts.push(v); return; }
    if (Array.isArray(v)) { v.forEach((x) => walk(x, depth + 1)); return; }
    if (typeof v === 'object') Object.values(v).forEach((x) => walk(x, depth + 1));
  };
  walk(args);
  return (texts.find((t) => /^\s*(```sql\s*)?(select|with)\b/i.test(t)) || texts[0] || '').trim();
}

const previewFor = (result) => JSON.stringify({
  lignes: result.rows.length + (result.truncated ? '+' : ''),
  colonnes: result.columns,
  apercu: result.rows.slice(0, PREVIEW_ROWS),
  ...(result.rows.length > PREVIEW_ROWS ? { note: `aperçu des ${PREVIEW_ROWS} premières lignes sur ${result.rows.length}` } : {}),
});

// emit(event) reçoit : { type: 'step' | 'sql' | 'result' | 'sql_error' | 'answer' | 'error', ... }
export async function askSage({ question, model, think, baseUrl, runSql, listColumns, emit = () => {}, maxSteps = 8, timeoutMs = 240_000, signal }) {
  const messages = [{ role: 'system', content: buildSystemPrompt() }, { role: 'user', content: String(question || '').trim() }];
  const queries = [];
  let lastResult = null;
  let nudged = false;
  for (let step = 1; step <= maxSteps; step += 1) {
    if (signal?.aborted) throw new Error('Question annulée.');
    emit({ type: 'step', step, text: step === 1 ? 'Le modèle analyse la question…' : 'Le modèle lit le résultat…' });
    const message = await ollamaChat({ baseUrl, model, messages, think, timeoutMs, signal });
    let calls = (message.tool_calls || []).map((c) => ({ name: c.function?.name, arguments: c.function?.arguments || {} }));
    if (!calls.length) {
      const textCall = extractTextToolCall(message.content);
      if (textCall) calls = [textCall];
    }
    messages.push({ role: 'assistant', content: message.content || '', ...(message.tool_calls ? { tool_calls: message.tool_calls } : {}) });

    if (!calls.length) {
      if (!lastResult && !nudged) {
        nudged = true;
        messages.push({ role: 'user', content: 'Tu dois d\'abord interroger la base avec executer_sql avant de répondre.' });
        continue;
      }
      const answer = String(message.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
      emit({ type: 'answer', text: answer || 'Voici le résultat de la dernière requête.' });
      return { answer, queries, result: lastResult };
    }

    for (const call of calls) {
      let args = call.arguments;
      if (typeof args === 'string') { try { args = JSON.parse(args); } catch { args = { requete: args }; } }
      if (call.name === 'colonnes_table') {
        const table = String(args.table || '').trim();
        emit({ type: 'step', step, text: `Lecture des colonnes de ${table}…` });
        let content;
        try { content = JSON.stringify(await listColumns(table)); } catch (err) { content = JSON.stringify({ erreur: err.message }); }
        messages.push({ role: 'tool', tool_name: 'colonnes_table', content });
        continue;
      }
      const sql = sqlFromArguments(args);
      emit({ type: 'sql', step, sql });
      queries.push(sql);
      try {
        const result = await runSql(sql);
        lastResult = { sql, ...result };
        emit({ type: 'result', step, sql, ...result });
        messages.push({ role: 'tool', tool_name: 'executer_sql', content: previewFor(result) });
      } catch (err) {
        emit({ type: 'sql_error', step, sql, error: err.message });
        messages.push({ role: 'tool', tool_name: 'executer_sql', content: JSON.stringify({ erreur: err.message }) });
      }
    }
  }
  const answer = lastResult
    ? "Le modèle n'a pas conclu dans le nombre d'étapes prévu : voici le résultat de sa dernière requête, à vérifier."
    : "Le modèle n'a pas réussi à écrire une requête valide pour cette question. Essayez de la reformuler ou un autre modèle.";
  emit({ type: 'answer', text: answer, incomplete: true });
  return { answer, queries, result: lastResult, incomplete: true };
}
