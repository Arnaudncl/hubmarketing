// Données fictives de la démo. En version réelle : copie locale des articles, prix, clients et vendeurs Sage,
// rafraîchie tant que le réseau est disponible.
export const DEPOT = 'DEPOT DEMO';

export const SELLERS = ['VENDEUR DEMO 1', 'VENDEUR DEMO 2'];

export const CLIENTS = [
  { code: 'DEMOCOMPTANT', name: 'Client comptoir' },
  { code: 'DEMOCLIENT01', name: 'Client démo Nouméa' },
  { code: 'DEMOCLIENT02', name: 'Société démo Dumbéa' },
];

const a = (ref, barcode, name, family, unitTtc, stock, rate = 11) => ({ ref, barcode, name, family, unitTtc, stock, rate });

export const ARTICLES = [
  a('DEMO-CAN01', '2000000000017', 'Canapé 3 places (démo)', 'Mobilier', 189000, 4),
  a('DEMO-TAB01', '2000000000024', 'Table à manger chêne (démo)', 'Mobilier', 124000, 3),
  a('DEMO-CHA01', '2000000000031', 'Chaise rotin (démo)', 'Mobilier', 15900, 24),
  a('DEMO-ETA01', '2000000000048', 'Étagère murale (démo)', 'Mobilier', 8900, 11),
  a('DEMO-LAM01', '2000000000055', 'Lampe à poser laiton (démo)', 'Luminaires', 12500, 9),
  a('DEMO-LAM02', '2000000000062', 'Suspension bambou (démo)', 'Luminaires', 18900, 2),
  a('DEMO-LAM03', '2000000000079', 'Guirlande solaire (démo)', 'Luminaires', 3900, 40, 22),
  a('DEMO-COU01', '2000000000086', 'Coussin lin 45 cm (démo)', 'Déco', 4200, 32),
  a('DEMO-VAS01', '2000000000093', 'Vase céramique (démo)', 'Déco', 6800, 7, 22),
  a('DEMO-TAP01', '2000000000109', 'Tapis jute 160 × 230 (démo)', 'Déco', 32900, 1),
  a('DEMO-BOU01', '2000000000116', 'Bougie parfumée (démo)', 'Déco', 2400, 56, 22),
  a('DEMO-LIT01', '2000000000123', 'Parure de lit 240 (démo)', 'Linge', 14900, 12),
  a('DEMO-SER01', '2000000000130', 'Serviette éponge (démo)', 'Linge', 1900, 60),
  a('DEMO-ASS01', '2000000000147', 'Assiette grès (démo)', 'Cuisine', 1500, 80),
  a('DEMO-VER01', '2000000000154', 'Lot de 6 verres (démo)', 'Cuisine', 3600, 18),
];

export const FAMILIES = ['Tout', ...new Set(ARTICLES.map((article) => article.family))];
