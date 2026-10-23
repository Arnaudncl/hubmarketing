import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
export function createSalesStore(dataDir) {
  const file = path.join(dataDir, 'magasin', 'sales.json');
  const read = () => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  };
  const write = (rows) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.' + crypto.randomUUID() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(rows), 'utf8');
    fs.renameSync(tmp, file);
  };
  return {
    list: read,
    get: (id) => read().find((d) => d.id === id),
    create(fields, username) {
      const rows = read();
      const d = { ...fields, id: crypto.randomUUID(), username, status: 'draft', createdAt: new Date().toISOString() };
      rows.unshift(d); write(rows); return d;
    },
    patch(id, fields) {
      const rows = read(); const d = rows.find((x) => x.id === id);
      if (!d) throw new Error('Document introuvable.');
      Object.assign(d, fields, { updatedAt: new Date().toISOString() }); write(rows); return d;
    },
  };
}
