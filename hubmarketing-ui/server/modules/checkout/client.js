// Connecteur SageStockApi pour la caisse. Adresse obligatoire et sans valeur par défaut :
// sans configuration explicite, la caisse reste en démo et n'écrit nulle part.
const ROUTES = { invoice: '/invoices', order: '/invoices', balance: '/invoices/from-order', quote: '/documents' };

export function createCheckoutConnector({ baseUrl, fetchImpl = fetch }) {
  const root = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!root) return null;
  const call = async (path, body) => {
    let response;
    try {
      response = await fetchImpl(root + '/api/sage/sales' + path, {
        method: body ? 'POST' : 'GET',
        headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(body ? 180000 : 5000),
      });
    } catch (cause) {
      throw Object.assign(new Error('Connexion au service Sage interrompue : ' + cause.message), { uncertain: true });
    }
    const raw = await response.text();
    let data; try { data = JSON.parse(raw); } catch { data = {}; }
    if (response.ok) return data;
    const error = new Error(data.error || raw.slice(0, 300) || ('HTTP ' + response.status));
    // Sans indication fiable du connecteur, on ne conclut jamais à l'absence de pièce.
    error.uncertain = typeof data.uncertain === 'boolean' ? data.uncertain : ![400, 403, 404, 503].includes(response.status);
    error.reason = data.reason || null;
    error.status = response.status;
    throw error;
  };
  return {
    status: () => call('/invoices/status'),
    send: (kind, body) => call(ROUTES[kind], body),
  };
}
