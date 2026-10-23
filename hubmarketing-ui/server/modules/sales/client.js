export function createSageSalesClient({ baseUrl, fetchImpl = fetch }) {
  const call = async (path, body) => {
    let response;
    try {
      response = await fetchImpl(baseUrl.replace(/\/+$/, '') + '/api/sage/sales' + path, {
        method: body ? 'POST' : 'GET', headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(body ? 120000 : 5000),
      });
    } catch (cause) { throw new Error('Connexion au service Sage interrompue : ' + cause.message); }
    const text = await response.text();
    let data; try { data = JSON.parse(text); } catch { data = {}; }
    if (!response.ok) {
      const error = new Error(data.error || text.slice(0, 300) || ('HTTP ' + response.status));
      // Une erreur transport/serveur ou un conflit sans indication fiable ne permet pas de conclure à l'absence de pièce.
      error.uncertain = typeof data.uncertain === 'boolean' ? data.uncertain : ![400, 403, 404, 503].includes(response.status);
      throw error;
    }
    return data;
  };
  return { status: () => call('/status'), send: (body) => call('/documents', body) };
}
