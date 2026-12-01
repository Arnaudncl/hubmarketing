// Prototype : compare les dates des commandes Sage aux ETA Swire et produit un rapport.
// Lecture seule : aucun appel d'écriture vers Sage ni vers le classeur « Commande en cours ».
// Usage : node server/modules/swire-eta/run.js [--out <dossier>]

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { compareOrder, sharedRefRemarks } from './compare.js';
import { RESULTS, writeReport } from './report.js';
import { loadOpenOrders } from './sage-orders.js';
import { openSwireClient, trackOrderRefs } from './swire-client.js';

const TYPE_LABELS = { booking: 'Booking', bl: 'BL', container: 'Conteneur' };
const DEFAULT_OUT = fileURLToPath(new URL('../../../exports/swire-eta', import.meta.url));

function buildRemark(order, tracking, comparison, sharedWith) {
  const notes = [];
  if (sharedWith?.length) notes.push(`Même référence que ${sharedWith.join(', ')} : vérifier.`);
  if (comparison.result === 'ARRIVEE_NON_DATEE' && tracking?.headerEta) {
    notes.push('Date d\'en-tête Swire non retenue : ce n\'est pas l\'arrivée à Nouméa.');
  }
  if (tracking?.arrival?.date && tracking.headerEta && tracking.arrival.date !== tracking.headerEta) {
    notes.push('La date d\'en-tête Swire diffère de l\'arrivée à Nouméa.');
  }
  if (tracking?.arrival?.kind === 'ACTUAL') notes.push('Arrivée réelle à Nouméa.');
  if (comparison.result === 'SANS_REFERENCE' && !order.sageDate) notes.push('Ni date ni référence : absente du tableau Commande en cours.');
  if (comparison.result === 'ERREUR') notes.push('Aucune réponse à temps : relancer, ne pas conclure.');
  return notes.join(' ');
}

function localDate(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

async function main() {
  const outIndex = process.argv.indexOf('--out');
  const outDir = outIndex > 0 ? path.resolve(process.argv[outIndex + 1]) : DEFAULT_OUT;

  const orders = await loadOpenOrders();
  const shared = sharedRefRemarks(orders);
  console.log(`${orders.length} commandes lues dans Sage, ${orders.filter((o) => o.refs.length).length} avec référence.`);

  const client = await openSwireClient();
  const cache = new Map();
  const rows = [];
  try {
    for (const order of orders) {
      const hit = order.refs.length ? await trackOrderRefs(client, order.refs, { cache }) : null;
      const tracking = hit?.tracking || null;
      const comparison = compareOrder(order.sageDate, tracking);
      rows.push({
        ...comparison,
        piece: order.piece,
        supplier: order.supplier,
        sageDate: order.sageDate,
        swireDate: tracking?.arrival?.date || null,
        status: tracking?.status || null,
        vessel: tracking?.arrival?.vessel || null,
        containers: (tracking?.containers || []).join(', ') || null,
        ref: hit?.ref || null,
        foundBy: TYPE_LABELS[hit?.type] || null,
        headerEta: tracking?.headerEta || null,
        latestEvent: tracking?.latestEvent || null,
        remark: buildRemark(order, tracking, comparison, shared.get(order.piece)),
        url: hit?.type ? `https://online.swireshipping.com/tracking?type=${hit.type}&query=${encodeURIComponent(hit.ref)}` : null,
      });
      console.log(`${order.piece} ${order.supplier} : ${RESULTS[comparison.result].label}`);
    }
  } finally {
    await client.close();
  }

  await mkdir(outDir, { recursive: true });
  const base = path.join(outDir, `swire-eta-${localDate()}`);
  await writeFile(`${base}.json`, JSON.stringify(rows, null, 2));
  // Le rapport du jour peut être ouvert dans Excel, qui le verrouille : on écrit alors à côté.
  const xlsx = await writeReport(rows, `${base}.xlsx`).then(() => `${base}.xlsx`).catch(async (error) => {
    if (error.code !== 'EBUSY') throw error;
    const fallback = `${base}-${Date.now()}.xlsx`;
    await writeReport(rows, fallback);
    return fallback;
  });
  console.log(`Rapport : ${xlsx}`);
}

main().catch((error) => {
  console.error(`Échec : ${error.message}`);
  process.exitCode = 1;
});
