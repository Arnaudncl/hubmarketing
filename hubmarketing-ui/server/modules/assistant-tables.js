// Read-only report plans: user text never becomes executable code or SQL.
const normalize = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const iso = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const months = ['janvier', 'fevrier', 'mars', 'avril', 'mai', 'juin', 'juillet', 'aout', 'septembre', 'octobre', 'novembre', 'decembre'];
const validDay = day => /^\d{4}-\d{2}-\d{2}$/.test(day) && iso(new Date(`${day}T12:00:00`)) === day;
export const TABLE_COLUMNS = {
  ref: 'Référence', name: 'Désignation', qty: 'Quantité vendue', amountHt: 'CA HT',
  stock: 'Stock physique', category: 'Famille', priceHt: 'Prix de vente HT', stockMin: 'Stock minimum',
};
const allowed = { sales: ['ref', 'name', 'qty', 'amountHt'], stock: ['ref', 'name', 'stock', 'stockMin', 'category'], catalog: ['ref', 'name', 'category', 'priceHt'] };
const error = (text, needsFollowUp = false) => ({ clarification: text, needsFollowUp });

export function parseTablePlan(question, options = {}, now = new Date()) {
  const text = normalize(question);
  const dataset = options.dataset || (/vente|vendu|chiffre d.affaires|\bca\b/.test(text) ? 'sales' : /stock|rupture/.test(text) ? 'stock' : /catalogue|produit|article/.test(text) ? 'catalog' : '');
  if (!allowed[dataset]) return error('Quel tableau souhaitez-vous : ventes par produit, stocks ou catalogue ?', true);
  if (/\b(marge|benefice|cmup|ttc|prestashop|web|promotions?|fournisseurs?|depots?|magasins?|professionnels?|particuliers?)\b|par (client|mois|jour|famille|categorie)/.test(text)) {
    return error('Ce tableau prend en charge les ventes Sage par produit (quantité et CA HT), le stock physique tous dépôts et le catalogue (famille et prix HT). Précisez une demande dans ce périmètre.');
  }
  let from = options.from || '', to = options.to || '';
  if (!from && !to) {
    const dates = [...text.matchAll(/\b(\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{4})\b/g)].map(m => {
      if (!m[1].includes('/')) return m[1];
      const [d, month, y] = m[1].split('/');
      return `${y}-${month.padStart(2, '0')}-${d.padStart(2, '0')}`;
    });
    if (dates.length) { from = dates[0]; to = dates[1] || dates[0]; }
    else {
      const fullFrench = [...text.matchAll(new RegExp(`(\\d{1,2})(?:er)?\\s+(${months.join('|')})\\s+(\\d{4})`, 'g'))];
      const french = text.match(new RegExp(`(?:du\\s+)?(\\d{1,2})(?:er)?\\s+(?:au\\s+(\\d{1,2})\\s+)?(${months.join('|')})\\s+(\\d{4})`));
      if (fullFrench.length === 2) {
        [from, to] = fullFrench.map(m => `${m[3]}-${String(months.indexOf(m[2]) + 1).padStart(2, '0')}-${m[1].padStart(2, '0')}`);
      } else if (french) {
        const prefix = `${french[4]}-${String(months.indexOf(french[3]) + 1).padStart(2, '0')}-`;
        from = prefix + french[1].padStart(2, '0'); to = prefix + (french[2] || french[1]).padStart(2, '0');
      } else if (/aujourd.hui/.test(text)) { from = to = iso(now); }
      else if (/\bhier\b/.test(text)) { const d = new Date(now); d.setDate(d.getDate() - 1); from = to = iso(d); }
      else if (/cette semaine/.test(text)) { const d = new Date(now); d.setDate(d.getDate() - (d.getDay() + 6) % 7); from = iso(d); to = iso(now); }
      else if (/ce mois/.test(text)) { from = `${iso(now).slice(0, 7)}-01`; to = iso(now); }
    }
  }
  if (dataset === 'sales' && (!validDay(from) || !validDay(to) || from > to)) return error('Précisez une période valide, par exemple « tableau des ventes du 01/09/2026 au 15/09/2026 », « aujourd’hui », « cette semaine » ou « ce mois ».', !from && !to);
  if (dataset !== 'sales' && (from || to || /\b(hier|semaine|mois|202\d)\b/.test(text))) return error('Le stock et le catalogue sont des instantanés actuels. Seules les ventes acceptent une période historique.');
  let columns = Array.isArray(options.columns) ? options.columns : allowed[dataset];
  const columnText = text.match(/colonnes?\s*:\s*(.+?)(?:[.;]|$)/)?.[1];
  if (columnText && !options.columns) {
    const aliases = { ref: /ref/, name: /designation|nom|libelle/, qty: /quantite/, amountHt: /\bca\b|chiffre/, stock: /stock disponible|stock physique|^stock$/, category: /famille|categorie/, priceHt: /prix/, stockMin: /stock mini/ };
    columns = columnText.split(/,|\bet\b/).map(label => Object.keys(aliases).find(key => aliases[key].test(label.trim())));
  }
  if (!columns.length || columns.some(c => !allowed[dataset].includes(c))) return error(`Colonnes disponibles : ${allowed[dataset].map(c => TABLE_COLUMNS[c]).join(', ')}.`);
  const ref = String(options.ref || text.match(/\bref(?:erence)?\s+([a-z0-9][a-z0-9_.\/-]*\d[a-z0-9_.\/-]*|\d+)\b/)?.[1] || '').toUpperCase();
  if (/\b(?:famille|categorie)\s+(?!et\b|prix\b)["«]/.test(text) || /(?:de|pour) (?:la )?(?:categorie|famille)\b|\b(?:superieur|inferieur|plus de|moins de|uniquement|contenant|faible|alerte|reserve)\b/.test(text)) return error('Pour filtrer ce tableau, utilisez une référence précise (« ref 952266 »), « en rupture » pour les stocks, ou la recherche dans le tableau obtenu.');
  const limit = Number(options.limit || text.match(/\b(?:top|premiers?|limite a)\s+(\d+)/)?.[1] || 200);
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) return error('Choisissez entre 1 et 1 000 lignes.');
  const sortText = text.match(/(?:tri\w*|class\w*)\s+(?:par\s+)?(.+)/)?.[1] || '';
  const sort = options.sort || (/chiffre|\bca\b/.test(sortText) ? 'amountHt' : /quantite/.test(sortText) ? 'qty' : /stock/.test(sortText) ? 'stock' : /designation|nom/.test(sortText) ? 'name' : /ref/.test(sortText) ? 'ref' : dataset === 'sales' ? 'amountHt' : 'ref');
  if (!allowed[dataset].includes(sort)) return error('Le tri demandé ne correspond pas aux colonnes de ce tableau.');
  return { dataset, from, to, columns: [...new Set(columns)], ref, limit, sort, direction: options.direction === 'asc' || /(?<!de)croissant/.test(sortText) ? 'asc' : 'desc', onlyOutOfStock: dataset === 'stock' && /rupture|stock (?:nul|zero)/.test(text) };
}

const number = value => value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
const refOf = row => String(row.ref ?? row.AR_Ref ?? '').trim().toUpperCase();
export function selectSalesTableRows(inputRows, { ref = '', sort = '', direction = 'desc', limit = 200 } = {}) {
  let rows = inputRows.slice();
  const reference = String(ref).trim().toUpperCase();
  if (reference) rows = rows.filter(row => row.ref === reference);
  if (['ref', 'name', 'qty', 'amountHt'].includes(sort)) {
    const field = sort === 'name' ? 'designation' : sort;
    rows.sort((a, b) => (direction === 'asc' ? 1 : -1) * (['qty', 'amountHt'].includes(field)
      ? a[field] - b[field]
      : String(a[field] || '').localeCompare(String(b[field] || ''), 'fr', { numeric: true })));
  }
  return { rows: rows.slice(0, limit), totalCount: rows.length };
}

export async function createAssistantTable(plan, fetchJson) {
  if (plan.clarification) return { text: plan.clarification, needsFollowUp: plan.needsFollowUp };
  let rows, totalCount, notes = [], generatedAt;
  const read = async path => {
    const data = await fetchJson(path);
    if (data.ok === false || !Array.isArray(data.rows)) throw new Error(data.message || 'Source métier indisponible.');
    if (data.fromOffline) notes.push(`Données du cache hors ligne (${data.offlineUpdatedAt || 'date inconnue'}).`);
    return data;
  };
  if (plan.dataset === 'sales') {
    const query = new URLSearchParams({ from: plan.from, to: plan.to, limit: String(plan.limit), sort: plan.sort, direction: plan.direction, ref: plan.ref, nocache: '1' });
    const data = await read(`/api/sage/sales-today-products?${query}`);
    if (data.from !== plan.from || data.to !== plan.to) throw new Error('La source ne confirme pas la période demandée.');
    if (!Number.isInteger(data.totalCount)) throw new Error('Le connecteur Sage doit être mis à jour pour confirmer le classement sur toutes les ventes.');
    rows = data.rows.map(r => ({ ref: refOf(r), name: r.designation, qty: number(r.qty), amountHt: number(r.amountHt) }));
    totalCount = data.totalCount ?? rows.length;
    generatedAt = data.generatedAt;
  } else {
    const products = await read('/api/sage/products?limit=50000');
    if (products.rows.length >= 50000) notes.push('Catalogue limité à 50 000 articles : résultat potentiellement partiel.');
    let stocks = new Map();
    if (plan.dataset === 'stock') {
      const stock = await read('/api/sage/stock?limit=100000');
      if (stock.rows.length >= 100000) notes.push('Source stock limitée à 100 000 lignes : totaux potentiellement incomplets.');
      for (const row of stock.rows) {
        const ref = refOf(row), qty = number(row.AS_QteSto ?? row.stock ?? row.qty);
        if (!ref) continue;
        stocks.set(ref, qty === null || stocks.get(ref) === null ? null : (stocks.get(ref) || 0) + qty);
      }
    }
    rows = products.rows.map(r => ({ ref: refOf(r), name: r.AR_Design ?? r.name ?? r.designation, category: r.FA_CodeFamille ?? r.category, priceHt: number(r.AR_PrixVen ?? r.priceHt), stockMin: number(r.AR_StockMini ?? r.stockMin), stock: stocks.has(refOf(r)) ? stocks.get(refOf(r)) : null }));
    if (plan.ref) rows = rows.filter(r => r.ref === plan.ref);
    if (plan.onlyOutOfStock) rows = rows.filter(r => r.stock !== null && r.stock <= 0);
    if (plan.dataset === 'stock') notes.push('Stock physique cumulé tous dépôts. Une valeur absente reste « — » ; elle ne signifie pas zéro.');
    totalCount = rows.length;
  }
  rows.sort((a, b) => {
    const x = a[plan.sort], y = b[plan.sort];
    if (x == null) return y == null ? 0 : 1;
    if (y == null) return -1;
    const diff = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'fr', { numeric: true });
    return plan.direction === 'asc' ? diff : -diff;
  });
  rows = rows.slice(0, plan.limit);
  const title = plan.dataset === 'sales' ? `Ventes par produit — du ${plan.from} au ${plan.to}` : plan.dataset === 'stock' ? (plan.onlyOutOfStock ? 'Produits en rupture de stock' : 'Stock par produit') : 'Catalogue produits';
  const summary = [`${rows.length} ligne(s) affichée(s) sur ${totalCount} résultat(s) dans la source interrogée.`, `Source : Sage • Consultation : ${generatedAt || new Date().toISOString()}.`];
  if (rows.length < totalCount) notes.push(`Affichage limité aux ${plan.limit} premières lignes selon le tri demandé.`);
  if (!rows.length) summary.push('Aucun résultat pour ce périmètre.');
  return { text: title, report: { tag: 'Tableau Sage', title, headers: plan.columns.map(c => TABLE_COLUMNS[c]), rows: rows.map(r => plan.columns.map(c => r[c] ?? '—')), summary, note: notes.join(' ') } };
}
