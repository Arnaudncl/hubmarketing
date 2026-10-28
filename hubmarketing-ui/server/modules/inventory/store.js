// Inventaires magasin : fichier JSON partagé sur le serveur central (<dataDir>/inventaire/inventories.json ;
// additions.json pour les ajouts de quantité, numérotés AJ-…).
// Écritures atomiques (fichier temporaire puis renommage) et sérialisées : plusieurs vendeurs comptent en même temps.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import process from 'node:process';

const HISTORY_MAX = 200;

export function createInventoryStore({ dataDir, fileName = 'inventories.json', prefix = 'INV', createdLabel = null }) {
  const dir = path.join(dataDir, 'inventaire');
  const file = path.join(dir, fileName);
  const read = () => {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      return { seq: Number(raw?.seq) || 0, items: Array.isArray(raw?.items) ? raw.items : [] };
    } catch (e) {
      if (e?.code === 'ENOENT') return { seq: 0, items: [] };
      throw e;
    }
  };
  const write = (data) => {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
    fs.renameSync(tmp, file);
  };
  // Lecture + modification + écriture sans await entre les deux : aucune autre requête ne s'intercale.
  const mutate = (fn) => {
    const data = read();
    const result = fn(data);
    write(data);
    return result;
  };
  const addHistory = (inv, by, action, detail = '') => {
    inv.history = [{ at: new Date().toISOString(), by, action, detail }, ...(inv.history || [])].slice(0, HISTORY_MAX);
  };

  return {
    list: () => read().items,
    get: (id) => read().items.find((i) => i.id === id) || null,
    create(fields, by) {
      return mutate((data) => {
        data.seq += 1;
        const year = new Date().getFullYear();
        const inv = {
          id: crypto.randomUUID(),
          number: `${prefix}-${year}-${String(data.seq).padStart(4, '0')}`,
          createdAt: new Date().toISOString(),
          createdBy: by,
          status: 'open',
          ...fields,
        };
        addHistory(inv, by, createdLabel || (fields.scope?.type === 'free' ? 'Comptage libre ouvert' : 'Demande créée'), `${inv.lines?.length || 0} article(s)`);
        data.items.unshift(inv);
        return inv;
      });
    },
    // fn(inv, { addHistory }) modifie l'inventaire ; renvoyer { error } annule toute modification.
    update(id, fn) {
      let out;
      mutate((data) => {
        const inv = data.items.find((i) => i.id === id);
        if (!inv) { out = { error: 'Inventaire introuvable.', status: 404 }; return; }
        const snapshot = JSON.stringify(inv);
        const result = fn(inv, { addHistory: (...a) => addHistory(inv, ...a) });
        if (result?.error) {
          for (const k of Object.keys(inv)) delete inv[k];
          Object.assign(inv, JSON.parse(snapshot));
          out = result;
          return;
        }
        inv.updatedAt = new Date().toISOString();
        out = { ...result, inv };
      });
      return out;
    },
  };
}
