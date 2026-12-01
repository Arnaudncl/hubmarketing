// Lecture du texte de la page de suivi Swire (online.swireshipping.com/tracking).
//
// Le champ « ESTIMATED ARRIVAL DATE » de l'en-tête n'est pas fiable : quand l'arrivée à Nouméa n'est pas
// encore datée, il reprend la dernière étape datée (ex. départ de Lae). L'ETA retenue est donc toujours
// celle de l'événement « Vessel Arrival » à Nouméa ; l'en-tête n'est conservé qu'à titre d'information.

const NOUMEA_CODE = 'NCNOU';
const MONTHS = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };
const LABELS = new Set(['BILL OF LADING NUMBER', 'NUMBER OF CONTAINERS', 'ESTIMATED ARRIVAL DATE', 'PLACE OF RECEIPT', 'PORT OF LOAD']);

const EVENT_START = /^(?:(\d{2} [A-Za-z]{3} \d{4}|\d{4}-\d{2}-\d{2}(?: \d{2}:\d{2})?) )?(ACTUAL|ESTIMATED)$/;
const TIME_LINE = /^\d{2}:\d{2} [AP]M$/;
const LOCATION_LINE = /\(([A-Z]{5})\)$/;

function toIsoDate(raw) {
  const value = String(raw || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(value)) return value.slice(0, 10);
  const m = value.match(/^(\d{2}) ([A-Za-z]{3}) (\d{4})$/);
  const month = m && MONTHS[m[2].toLowerCase()];
  return month ? `${m[3]}-${month}-${m[1]}` : null;
}

function parseEvents(lines) {
  const starts = [];
  lines.forEach((line, index) => {
    if (EVENT_START.test(line)) starts.push(index);
  });
  return starts.map((start, i) => {
    const [, rawDate, kind] = lines[start].match(EVENT_START);
    const block = lines.slice(start + 1, starts[i + 1] ?? lines.length).filter((line) => !TIME_LINE.test(line));
    const locationIndex = block.findIndex((line) => LOCATION_LINE.test(line));
    return {
      date: toIsoDate(rawDate),
      kind,
      name: block[0] || '',
      vessel: locationIndex > 1 ? block.slice(1, locationIndex).join(' ') : null,
      location: locationIndex >= 0 ? block[locationIndex] : null,
      locationCode: locationIndex >= 0 ? block[locationIndex].match(LOCATION_LINE)[1] : null,
    };
  });
}

function pickNoumeaArrival(events) {
  const arrivals = events.filter((e) => e.locationCode === NOUMEA_CODE && /vessel arrival/i.test(e.name));
  if (!arrivals.length) return null;
  const latest = (list) => [...list].sort((a, b) => b.date.localeCompare(a.date))[0];
  const dated = arrivals.filter((e) => e.date);
  const actual = dated.filter((e) => e.kind === 'ACTUAL');
  const chosen = actual.length ? latest(actual) : dated.length ? latest(dated) : arrivals[0];
  return { date: chosen.date, kind: chosen.kind, vessel: chosen.vessel };
}

export function parseTrackingText(text) {
  const raw = String(text || '');
  if (/unable to find details/i.test(raw)) return { outcome: 'not_found' };
  const lines = raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const after = (label, offset = 1) => {
    const index = lines.indexOf(label);
    return index >= 0 ? lines[index + offset] ?? null : null;
  };
  if (!lines.includes('BOOKING NUMBER') && !lines.includes('CONTAINER NUMBER & TYPE')) return { outcome: 'pending' };

  const status = after('BOOKING NUMBER', 2);
  const events = parseEvents(lines);
  return {
    outcome: 'found',
    status: status && !LABELS.has(status) ? status : null,
    headerEta: toIsoDate(after('ESTIMATED ARRIVAL DATE')),
    containers: lines.filter((line, i) => lines[i - 1] === 'CONTAINER NUMBER & TYPE' && /^[A-Z]{4}\d{7}$/.test(line)),
    latestEvent: after('LATEST EVENT'),
    arrival: pickNoumeaArrival(events),
    events,
  };
}
