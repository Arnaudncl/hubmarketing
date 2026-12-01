import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTrackingText } from './parse.js';

const HEADER = 'Track Shipment\nTrack by\nBooking Number\nTracking Number*\n \nTrack\n';

test('expédition en mer : ETA lue sur l\'arrivée à Nouméa, dernier navire et conteneur', () => {
  const r = parseTrackingText(`${HEADER}BOOKING NUMBER
CN00000001
IN TRANSIT
BILL OF LADING NUMBER
CN00000001
NUMBER OF CONTAINERS
1
ESTIMATED ARRIVAL DATE
05 Nov 2026
PORT OF LOAD
SHANGHAI (CNSGH)
CONTAINER NUMBER & TYPE
TEMU0000001
40' HIGH CUBE CONTAINER
LATEST EVENT
Vessel Departure
EVENT DATE
30 Oct 2026
05:54 AM
LOCATION
LAE (PGLAE)
11 Oct 2026 ACTUAL
10:06 PM
Vessel Departure
 RABAUL CHIEF V2634S
 SHANGHAI (CNSGH)
CHINA
SHANGHAI TERMINAL
05 Nov 2026 ESTIMATED
05:00 PM
Vessel Arrival
 TONGA CHIEF V2645S
 NOUMEA (NCNOU)
NEW CALEDONIA
NOUMEA PORT TERMINAL
`);
  assert.equal(r.outcome, 'found');
  assert.equal(r.status, 'IN TRANSIT');
  assert.equal(r.headerEta, '2026-11-05');
  assert.equal(r.arrival.date, '2026-11-05');
  assert.equal(r.arrival.kind, 'ESTIMATED');
  assert.equal(r.arrival.vessel, 'TONGA CHIEF V2645S');
  assert.deepEqual(r.containers, ['TEMU0000001']);
  assert.equal(r.latestEvent, 'Vessel Departure');
  assert.equal(r.events.length, 2);
});

test('format de date ISO des expéditions planifiées', () => {
  const r = parseTrackingText(`${HEADER}BOOKING NUMBER
CN00000002
PLANNED
BILL OF LADING NUMBER
-
ESTIMATED ARRIVAL DATE
31 Dec 2026
2026-11-18 17:00 ESTIMATED
05:00 PM
Vessel Departure

 QINGDAO (CNQDG)
CHINA
QQCTU TERMINAL
2026-12-31 02:36 ESTIMATED
02:36 AM
Vessel Arrival
 SOUTH ISLANDER V0173S
 NOUMEA (NCNOU)
NEW CALEDONIA
NOUMEA PORT TERMINAL
`);
  assert.equal(r.status, 'PLANNED');
  assert.equal(r.arrival.date, '2026-12-31');
  assert.equal(r.events[0].date, '2026-11-18');
  assert.equal(r.events[0].vessel, null);
});

test('piège : arrivée à Nouméa non datée, la date d\'en-tête (départ de Lae) n\'est pas retenue', () => {
  const r = parseTrackingText(`${HEADER}BOOKING NUMBER
CN00000003
PLANNED
ESTIMATED ARRIVAL DATE
07 Dec 2026
ESTIMATED
Vessel Arrival
 SONGA LIONESS V2647S
 NOUMEA (NCNOU)
NEW CALEDONIA
2026-12-07 04:25 ESTIMATED
04:25 AM
Vessel Departure
 SONGA LIONESS V2647S
 LAE (PGLAE)
PAPUA NEW GUINEA
LAE TIDAL BASIN (SPICTL)
`);
  assert.equal(r.outcome, 'found');
  assert.equal(r.headerEta, '2026-12-07');
  assert.equal(r.arrival.date, null);
  assert.equal(r.arrival.vessel, 'SONGA LIONESS V2647S');
});

test('recherche par conteneur : pas d\'en-tête, ETA lue sur les événements', () => {
  const r = parseTrackingText(`Track Shipment
Container Number
CONTAINER NUMBER & TYPE
JSSU0000001
20' DRY CONTAINER
LATEST EVENT
Vessel Departure
16 Nov 2026 ESTIMATED
12:55 AM
Vessel Arrival
 APIA CHIEF V2646S
 NOUMEA (NCNOU)
NEW CALEDONIA
NOUMEA PORT TERMINAL
`);
  assert.equal(r.outcome, 'found');
  assert.equal(r.headerEta, null);
  assert.equal(r.arrival.date, '2026-11-16');
  assert.deepEqual(r.containers, ['JSSU0000001']);
});

test('arrivée réelle prioritaire sur une estimation', () => {
  const r = parseTrackingText(`${HEADER}BOOKING NUMBER
CN00000004
ARRIVED
04 Nov 2026 ACTUAL
08:00 AM
Vessel Arrival
 TONGA CHIEF V2645S
 NOUMEA (NCNOU)
NEW CALEDONIA
NOUMEA PORT TERMINAL
`);
  assert.equal(r.arrival.kind, 'ACTUAL');
  assert.equal(r.arrival.date, '2026-11-04');
});

test('référence inconnue : message explicite de Swire', () => {
  const r = parseTrackingText(`${HEADER}  We are unable to find details for CN00000005 Booking Number.\n\nPlease check your tracking number.`);
  assert.equal(r.outcome, 'not_found');
});

test('page vide : encore en attente, jamais assimilée à « introuvable »', () => {
  assert.equal(parseTrackingText(HEADER).outcome, 'pending');
  assert.equal(parseTrackingText('').outcome, 'pending');
});

test('expédition sans étape à Nouméa : aucune arrivée retenue', () => {
  const r = parseTrackingText(`${HEADER}BOOKING NUMBER
CN00000006
PLANNED
ESTIMATED ARRIVAL DATE
01 Dec 2026
2026-11-18 17:00 ESTIMATED
05:00 PM
Vessel Departure

 QINGDAO (CNQDG)
CHINA
QQCTU TERMINAL
`);
  assert.equal(r.outcome, 'found');
  assert.equal(r.arrival, null);
});
