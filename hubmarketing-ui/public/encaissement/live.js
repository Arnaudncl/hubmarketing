// Caisse réelle : échanges avec /api/encaissement. Sans configuration côté serveur, la page reste en démo.
const API = '/api/encaissement';

async function request(path, { method = 'GET', body } = {}) {
  const res = await fetch(API + path, {
    method, credentials: 'same-origin', cache: 'no-store',
    headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => null);
  return { res, json };
}

// demo | login | forbidden | live | offline (serveur injoignable).
export async function readSession() {
  let answer;
  try { answer = await request('/session'); } catch { return { kind: 'offline' }; }
  const { res, json } = answer;
  if (res.status === 401) return { kind: 'login', error: json?.error };
  if (res.status === 403) return { kind: 'forbidden', error: json?.error };
  if (res.ok && json?.configured === false) return { kind: 'demo' };
  if (res.ok && json?.configured) return { kind: 'live', ...json };
  // Serveur en erreur : on ne sait pas. L'appelant reprend la dernière session réelle connue, sinon la démo.
  return { kind: 'unknown' };
}

export async function login(username, password) {
  const res = await fetch('/api/campaigns/auth/login', {
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || 'Connexion refusée.');
}

export async function readStatus() {
  try {
    const { res, json } = await request('/status');
    if (res.status === 401 || res.status === 403) return { ok: false, auth: true, error: json?.error || 'Session expirée.' };
    if (!res.ok) return { ok: false, error: json?.error || 'Serveur indisponible.' };
    return json;
  } catch { return { ok: false, error: 'Serveur injoignable.' }; }
}

export async function readBootstrap() {
  const { res, json } = await request('/bootstrap');
  if (!res.ok) throw new Error(json?.error || 'Lecture du catalogue impossible.');
  return json;
}

export async function searchClients(q) {
  const { res, json } = await request('/clients?q=' + encodeURIComponent(q));
  if (!res.ok) throw new Error(json?.error || 'Recherche impossible.');
  return json.rows;
}

// Même interface que le Sage simulé. Une panne constatée avant l'envoi (notSent) ne change rien à la vente ;
// une coupure pendant l'envoi reste incertaine, la relance réutilise le même identifiant.
export const liveSage = {
  async send(payload) {
    let answer;
    try { answer = await request('/documents', { method: 'POST', body: payload }); }
    catch { throw Object.assign(new Error('Connexion interrompue pendant l’envoi.'), { uncertain: true }); }
    const { res, json } = answer;
    if (res.ok) return json;
    const message = json?.error || `Erreur ${res.status}`;
    if (res.status === 401 || res.status === 403) throw Object.assign(new Error(message), { notSent: true, auth: true });
    if (res.status === 503 && json?.notSent) throw Object.assign(new Error(message), { notSent: true });
    if (res.status === 422 && json?.refused) throw Object.assign(new Error(message), { refused: true, reason: json.reason });
    throw Object.assign(new Error(message), { uncertain: true });
  },
};
