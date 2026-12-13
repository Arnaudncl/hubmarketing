// Client du connecteur SageStockApi pour les mouvements de transfert (POST /api/sage/transfers).
// Même contrat que le client des ventes : une erreur porte `uncertain` quand on ne peut pas conclure
// à l'absence de pièce (coupure réseau, 409 du connecteur…) ; dans ce cas on ne renvoie rien automatiquement.
export function createSageTransferClient({ baseUrl, fetchImpl = fetch, mode = 'live' }) {
  const call = async (path, body) => {
    let response;
    try {
      response = await fetchImpl(baseUrl.replace(/\/+$/, '') + '/api/sage/transfers' + path, {
        method: body ? 'POST' : 'GET', headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(body ? 180000 : 5000),
      });
    } catch (cause) {
      const error = new Error('Connexion au service Sage interrompue : ' + cause.message);
      // Connexion refusée : le connecteur n'a rien reçu, aucune pièce n'a pu être créée.
      const code = cause?.cause?.code || cause?.code || '';
      error.uncertain = Boolean(body) && code !== 'ECONNREFUSED';
      throw error;
    }
    const text = await response.text();
    let data; try { data = JSON.parse(text); } catch { data = {}; }
    if (!response.ok) {
      const error = new Error(data.error || text.slice(0, 300) || ('HTTP ' + response.status));
      error.uncertain = typeof data.uncertain === 'boolean' ? data.uncertain : ![400, 403, 404, 503].includes(response.status);
      error.piece = data.piece || '';
      throw error;
    }
    return data;
  };
  return { mode, status: () => call('/status'), send: (body) => call('', body) };
}

// Démonstration : aucune écriture, une pièce fictive par demande (rejouer la même demande rend la même pièce).
export function createDemoTransferClient() {
  const done = new Map();
  let seq = 0;
  return {
    mode: 'demo',
    status: async () => ({ ok: true, database: 'DÉMO', transferVersion: 1 }),
    send: async (body) => {
      if (done.has(body.requestId)) return done.get(body.requestId);
      seq += 1;
      const result = {
        requestId: body.requestId, database: body.database, piece: `MT-DEMO-${String(seq).padStart(4, '0')}`,
        fromDepot: body.fromDepot, toDepot: body.toDepot, articles: body.lines.length, lines: body.lines.length * 2,
        totalHt: 0, checkOnly: Boolean(body.checkOnly),
      };
      if (!body.checkOnly) done.set(body.requestId, result);
      return result;
    },
  };
}
