// Stockage local de la caisse (IndexedDB). Une vente n'est annoncée au vendeur qu'une fois la transaction terminée :
// elle survit à une fermeture de page, à un redémarrage ou à une coupure de courant du poste.
const open = (name) => new Promise((resolve, reject) => {
  const request = indexedDB.open(name, 1);
  request.onupgradeneeded = () => {
    const db = request.result;
    db.createObjectStore('sales', { keyPath: 'id' });
    db.createObjectStore('mockSage', { keyPath: 'requestId' });
    db.createObjectStore('meta', { keyPath: 'key' });
  };
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
  request.onblocked = () => reject(new Error('Base locale bloquée par un autre onglet.'));
});

const asPromise = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
const finished = (tx) => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onerror = () => reject(tx.error);
  tx.onabort = () => reject(tx.error || new Error('Écriture locale annulée.'));
});

// Une base par usage : les ventes réelles ne se mélangent jamais à celles de la démo.
export async function createStore(name = 'house-encaissement-demo') {
  const db = await open(name);
  const read = (name, method, ...args) => asPromise(db.transaction(name).objectStore(name)[method](...args));
  const write = async (name, value) => {
    const tx = db.transaction(name, 'readwrite');
    tx.objectStore(name).put(value);
    await finished(tx);
  };

  return {
    getMeta: async (key) => (await read('meta', 'get', key))?.value,
    putMeta: (key, value) => write('meta', { key, value }),
    listSales: () => read('sales', 'getAll'),
    putSale: (sale) => write('sales', sale),
    // Numéro de ticket et vente sont écrits dans la même transaction : pas de trou ni de ticket sans vente.
    async addSale(sale, stamp) {
      const tx = db.transaction(['sales', 'meta'], 'readwrite');
      const key = 'ticket:' + stamp;
      const meta = tx.objectStore('meta');
      let saved;
      meta.get(key).onsuccess = (event) => {
        const value = (event.target.result?.value || 0) + 1;
        meta.put({ key, value });
        saved = { ...sale, ticket: `C1-${stamp}-${String(value).padStart(4, '0')}` };
        tx.objectStore('sales').add(saved);
      };
      await finished(tx);
      return saved;
    },
    getMockPiece: (requestId) => read('mockSage', 'get', requestId),
    putMockPiece: (piece) => write('mockSage', piece),
    async nextMockPiece() {
      const tx = db.transaction('meta', 'readwrite');
      const meta = tx.objectStore('meta');
      let value;
      meta.get('mockPiece').onsuccess = (event) => {
        value = (event.target.result?.value || 0) + 1;
        meta.put({ key: 'mockPiece', value });
      };
      await finished(tx);
      return value;
    },
    async clear() {
      const tx = db.transaction(['sales', 'mockSage', 'meta'], 'readwrite');
      for (const name of ['sales', 'mockSage', 'meta']) tx.objectStore(name).clear();
      await finished(tx);
    },
  };
}
