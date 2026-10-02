// Consignes à coller dans ChatGPT Plus (étape 4) : visuel publicitaire par produit et textes des
// publications. Module ES pur (testé côté Node). Les prix viennent toujours du tableau validé.

export const FORMATS = {
  square: { label: 'Post carré', size: '1080 × 1080 px', ratio: 'carré 1:1' },
  story: { label: 'Story', size: '1080 × 1920 px', ratio: 'vertical 9:16' },
  banner: { label: 'Bannière site', size: '1920 × 600 px', ratio: 'panoramique' },
};

export const AMBIANCES = [
  { id: 'auto', label: 'Adaptée au produit', text: 'un décor réaliste et haut de gamme cohérent avec l’usage du produit (intérieur ou extérieur), style catalogue de décoration' },
  { id: 'patio', label: 'Patio méditerranéen', text: 'un patio méditerranéen ensoleillé : murs enduits beige chaud, sol en pierre claire, oliviers et palmiers en pots, ombres de feuillages sur le mur, tapis en jute' },
  { id: 'lagon', label: 'Terrasse face au lagon', text: 'une terrasse en bois face au lagon turquoise de Nouvelle-Calédonie, lumière de fin d’après-midi, végétation tropicale discrète' },
  { id: 'salon', label: 'Salon contemporain', text: 'un salon contemporain lumineux, murs blanc cassé, parquet chêne clair, grandes fenêtres, quelques plantes et objets déco neutres' },
  { id: 'chambre', label: 'Chambre cocooning', text: 'une chambre cocooning aux tons naturels (lin, beige, terracotta), lumière douce du matin, linge de lit froissé élégant' },
  { id: 'studio', label: 'Studio fond uni', text: 'un fond de studio uni beige sable, sol légèrement réfléchissant, ombre portée douce, éclairage studio professionnel' },
];

// 189900 -> « 189 900 F » (espaces normaux : ChatGPT les recopie fidèlement).
export const formatPriceF = (n) => `${Math.round(Number(n) || 0).toLocaleString('fr-FR').replace(/[\u202f\u00a0]/g, ' ')} F`;

// « SALON EXTERIEUR » -> « Salon exterieur »
export const sentenceCase = (s) => {
  const t = String(s || '').trim().toLowerCase();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : '';
};

export function buildImagePrompt({ name, subtitle, priceTtc, discountedTtc, remisePct = 0, showOldPrice = true, format = 'square', ambiance = 'auto', customAmbiance = '' }) {
  const f = FORMATS[format] || FORMATS.square;
  const amb = String(customAmbiance || '').trim() || (AMBIANCES.find((a) => a.id === ambiance) || AMBIANCES[0]).text;
  const discounted = remisePct > 0 && discountedTtc > 0 && discountedTtc < priceTtc;
  const newPrice = formatPriceF(discounted ? discountedTtc : priceTtc);
  const priceLines = discounted && showOldPrice
    ? [
      `- Ancien prix, plus petit et barré d’un trait, juste au-dessus du prix : « ${formatPriceF(priceTtc)} »`,
      `- Prix (très grand, très gras) : « ${newPrice} »`,
      `- Une pastille ronde ou un petit badge : « -${String(remisePct).replace('.', ',')} % »`,
    ]
    : [`- Prix (très grand, très gras) : « ${newPrice} »`];
  const layout = format === 'story'
    ? 'Textes groupés dans le tiers supérieur, produit dans les deux tiers inférieurs.'
    : format === 'banner'
      ? 'Textes groupés sur la gauche, produit sur la droite.'
      : 'Textes groupés en haut à gauche, produit au centre et en bas de l’image.';
  return [
    `Crée une image publicitaire au format ${f.ratio} (${f.size}) pour le magasin de meubles et de décoration House (Nouméa).`,
    '',
    'PRODUIT : reprends EXACTEMENT le produit de la photo jointe (forme, couleurs, matières, nombre d’éléments, proportions). Ne le modifie pas, ne le redessine pas, n’ajoute aucun autre meuble du même type.',
    `DÉCOR : mets-le en scène dans ${amb}. Photo réaliste haut de gamme, lumière naturelle, rendu « shooting catalogue ».`,
    '',
    `TEXTES (blancs, police sans-serif grasse et moderne, très lisibles ; ajoute une ombre légère si le fond est clair). ${layout}`,
    `- Titre (très grand, en MAJUSCULES) : « ${String(name || '').toUpperCase()} »`,
    subtitle ? `- Sous-titre (taille moyenne) : « ${subtitle} »` : null,
    ...priceLines,
    '- En bas à gauche : le logo House joint, en blanc, sans le déformer.',
    '- En bas à droite : « house-store.com » en blanc.',
    '',
    'AUCUN autre texte. Respecte exactement l’orthographe, les espaces et les chiffres indiqués entre guillemets (sans les guillemets).',
  ].filter((l) => l !== null).join('\n');
}

export function buildCaptionsPrompt({ campaignName, startDate, endDate, products = [], tone = 'chaleureux' }) {
  const fr = (d) => (d ? d.split('-').reverse().join('/') : '');
  const lines = products.map((p, i) => {
    const promo = p.remisePct > 0 && p.discountedTtc < p.priceTtc;
    return `${i + 1}. ${p.name}${p.subtitle ? ` (${p.subtitle})` : ''} : ${promo ? `${formatPriceF(p.discountedTtc)} au lieu de ${formatPriceF(p.priceTtc)} (-${p.remisePct} %)` : formatPriceF(p.priceTtc)}`;
  });
  return [
    'Tu es community manager du magasin de meubles et de décoration House à Nouméa (site : house-store.com).',
    `Rédige les textes des publications de la campagne « ${campaignName} », du ${fr(startDate)} au ${fr(endDate)}. Ton : ${tone}, en français.`,
    '',
    'Produits et prix (à reprendre EXACTEMENT, sans arrondir ni changer la devise « F ») :',
    ...lines,
    '',
    'Pour CHAQUE produit, donne :',
    '- une légende Instagram/Facebook de 2 à 4 phrases (accroche, bénéfice produit, prix, dates de l’offre, invitation à venir en magasin ou sur house-store.com) ;',
    '- 5 à 8 hashtags pertinents (dont #HouseStore #Noumea #Deco).',
    'Puis une publication générale qui présente toute la campagne.',
    '',
    'Présente le résultat produit par produit, avec le nom du produit en titre, prêt à copier-coller.',
  ].join('\n');
}
