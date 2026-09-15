/**
 * Template Generator — Router Express
 * Endpoints : analyse IA, génération prompt, détourage, copywriting,
 *             upload PrestaShop, publication Metricool, export Canva,
 *             brand kit, historique, score design, QR code
 */
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ── Helpers env ───────────────────────────────────────────────────────────────
// Priorité : config runtime (interface) > .env > défaut
const env = (k, d = '') => {
  const mapped = KEY_MAP[k];
  if (mapped && tgenConfig[mapped]) return tgenConfig[mapped];
  return process.env[k] || d;
};

// ── Vision prompt ─────────────────────────────────────────────────────────────
const VISION_PROMPT = `Tu es un expert en design graphique publicitaire. Analyse ce visuel publicitaire.
Réponds UNIQUEMENT avec un objet JSON valide (sans markdown) :
{
  "style": "description du style global",
  "mood": "ambiance émotionnelle",
  "layout": { "type": "type de composition", "productPosition": "position produit", "textZones": [] },
  "colors": { "background": "couleur fond", "primary": "couleur principale hex", "accent": "accentuation hex", "text": "couleur texte hex" },
  "typography": { "titleStyle": "style titre", "bodyStyle": "style corps", "fontSize": "impression tailles" },
  "textContent": { "title": "titre visible", "subtitle": "sous-titre", "price": "prix", "cta": "bouton", "tags": [] },
  "background": { "type": "uni|dégradé|photo|texture", "description": "description fond" },
  "colorHarmony": ["#hex1","#hex2","#hex3","#hex4","#hex5"],
  "prompt": "Prompt anglais Midjourney/DALL-E/Flux pour recréer cette ambiance avec style éclairage couleurs composition."
}`;

// ── Copywriting prompt ────────────────────────────────────────────────────────
const buildCopyPrompt = ({ productName, price, style, mood, lang, channel }) =>
  `Tu es un copywriter expert en publicité. Génère du contenu marketing percutant.
Produit : "${productName}" — Prix : "${price}"
Style : ${style || 'moderne'} — Ambiance : ${mood || 'professionnel'}
Canal : ${channel || 'réseaux sociaux'} — Langue : ${lang || 'français'}

Réponds UNIQUEMENT avec un JSON :
{
  "variants": [
    { "title": "titre accrocheur", "subtitle": "sous-titre", "cta": "texte bouton", "caption": "légende réseau social (avec hashtags)", "badge": "texte badge promo si pertinent" },
    { "title": "...", "subtitle": "...", "cta": "...", "caption": "...", "badge": "..." },
    { "title": "...", "subtitle": "...", "cta": "...", "caption": "...", "badge": "..." }
  ]
}`;

// ── Design score prompt ───────────────────────────────────────────────────────
const buildScorePrompt = (templateJson) =>
  `Tu es un expert UX/design publicitaire. Évalue ce template publicitaire.
Template : ${JSON.stringify(templateJson)}

Réponds avec un JSON :
{
  "score": 0-100,
  "grade": "A|B|C|D|F",
  "readability": { "score": 0-100, "comment": "..." },
  "hierarchy": { "score": 0-100, "comment": "..." },
  "ctaImpact": { "score": 0-100, "comment": "..." },
  "contrast": { "score": 0-100, "wcagAA": true|false, "comment": "..." },
  "improvements": ["amélioration 1", "amélioration 2", "amélioration 3"]
}`;

// ── Saisons marketing ─────────────────────────────────────────────────────────
const SEASONS = {
  "black-friday": { label: "Black Friday", colors: { bg: "#1a1a1a", accent: "#FFD700", text: "#FFFFFF" }, keywords: ["PROMO", "SOLDES", "OFFRE LIMITÉE", "-50%", "BLACK FRIDAY"] },
  "noel":         { label: "Noël",         colors: { bg: "#1B4332", accent: "#D4AF37", text: "#FFFFFF" }, keywords: ["NOËL", "CADEAU IDÉAL", "LIVRAISON RAPIDE", "⭐ OFFRE SPÉCIALE"] },
  "soldes":       { label: "Soldes",       colors: { bg: "#FFFFFF", accent: "#E63946", text: "#1a1a2e" }, keywords: ["SOLDES", "JUSQU'À -70%", "OFFRE EXCEPTIONNELLE", "DERNIÈRES PIÈCES"] },
  "saint-valentin":{ label: "Saint-Valentin", colors: { bg: "#FFF0F3", accent: "#FF4D6D", text: "#1a1a2e" }, keywords: ["SAINT-VALENTIN", "❤️ CADEAU PARFAIT", "LIVRAISON EXPRESS"] },
  "printemps":    { label: "Printemps",    colors: { bg: "#F0FFF4", accent: "#40916C", text: "#1a1a2e" }, keywords: ["NOUVEAUTÉ PRINTEMPS", "COLLECTION 2025", "FRAÎCHEUR & STYLE"] },
  "rentree":      { label: "Rentrée",      colors: { bg: "#EFF6FF", accent: "#1D4ED8", text: "#1a1a2e" }, keywords: ["RENTRÉE", "NOUVELLE COLLECTION", "ÉQUIPEZ-VOUS", "PROFITEZ"] },
};

// ── Formats catalogue ─────────────────────────────────────────────────────────
const PRESET_FORMATS = [
  { id: 'fb-square',    label: 'Facebook Post 1:1',   w: 1080, h: 1080,  cat: 'Facebook' },
  { id: 'fb-landscape', label: 'Facebook Landscape',   w: 1200, h: 630,   cat: 'Facebook' },
  { id: 'fb-post',      label: 'Facebook Post 4:3',    w: 940,  h: 748,   cat: 'Facebook' },
  { id: 'story',        label: 'Story / Reels 9:16',   w: 1080, h: 1920,  cat: 'Social' },
  { id: 'g-leaderboard',label: 'Leaderboard 728×90',   w: 728,  h: 90,    cat: 'Google ADS' },
  { id: 'g-rectangle',  label: 'Rectangle 300×250',    w: 300,  h: 250,   cat: 'Google ADS' },
  { id: 'g-15x21',      label: '15×21 cm print',       w: 1772, h: 2480,  cat: 'Google ADS', cmW: 15,   cmH: 21 },
  { id: 'g-60x80',      label: '60×80 cm print',       w: 7087, h: 9449,  cat: 'Google ADS', cmW: 60,   cmH: 80 },
  { id: 'slider',       label: 'Slider Web 1920×850',  w: 1920, h: 850,   cat: 'Slider' },
  { id: 'plv-a0',       label: 'PLV A0',               w: 9933, h: 14043, cat: 'PLV', cmW: 84.1, cmH: 118.9 },
  { id: 'plv-a1',       label: 'PLV A1',               w: 7016, h: 9933,  cat: 'PLV', cmW: 59.4, cmH: 84.1 },
  { id: 'video-story',  label: 'Vidéo Story 9:16',     w: 1080, h: 1920,  cat: 'Vidéo', fps: 30, durationSec: 15 },
  { id: 'video-square', label: 'Vidéo Carrée 1:1',     w: 1080, h: 1080,  cat: 'Vidéo', fps: 30, durationSec: 15 },
  { id: 'video-slider', label: 'Vidéo Slider 16:9',    w: 1920, h: 1080,  cat: 'Vidéo', fps: 30, durationSec: 10 },
  { id: 'video-bumper', label: 'Bumper Ads 6s',        w: 1920, h: 1080,  cat: 'Vidéo', fps: 30, durationSec: 6  },
];

// ── AI fetch helpers ──────────────────────────────────────────────────────────
async function openAIVision(imageBase64, mimeType, prompt) {
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${env('OPENAI_API_KEY')}` },
    body: JSON.stringify({
      model: 'gpt-4o', max_tokens: 1500,
      messages: [{ role: 'user', content: [
        { type: 'image_url', image_url: { url: `data:${mimeType};base64,${imageBase64}`, detail: 'high' } },
        { type: 'text', text: prompt }
      ]}]
    }),
    signal: AbortSignal.timeout(50000),
  });
  if (!res.ok) throw new Error(`OpenAI ${res.status}: ${await res.text()}`);
  return (await res.json()).choices?.[0]?.message?.content || '';
}

async function openAIChat(prompt, systemPrompt = '') {
  const messages = [];
  if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
  messages.push({ role: 'user', content: prompt });
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${env('OPENAI_API_KEY')}` },
    body: JSON.stringify({ model: env('OPENAI_MODEL', 'gpt-4.1-mini'), max_tokens: 1200, messages }),
    signal: AbortSignal.timeout(45000),
  });
  if (!res.ok) throw new Error(`OpenAI ${res.status}: ${await res.text()}`);
  return (await res.json()).choices?.[0]?.message?.content || '';
}

async function geminiVision(imageBase64, mimeType, prompt) {
  const model = env('GEMINI_MODEL', 'gemini-2.5-flash');
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${env('GEMINI_API_KEY')}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ contents: [{ parts: [{ inline_data: { mime_type: mimeType, data: imageBase64 } }, { text: prompt }] }] }),
    signal: AbortSignal.timeout(50000),
  });
  if (!res.ok) throw new Error(`Gemini ${res.status}: ${await res.text()}`);
  return (await res.json()).candidates?.[0]?.content?.parts?.[0]?.text || '';
}

function extractJson(text) {
  const m = text.match(/```(?:json)?\s*([\s\S]*?)```/) || text.match(/(\{[\s\S]*\})/);
  if (m) { try { return JSON.parse(m[1].trim()); } catch {} }
  try { return JSON.parse(text.trim()); } catch { return null; }
}

// ── Prompt builder ────────────────────────────────────────────────────────────
function buildPromptFromTemplate({ analysis, productName, price, format, season }) {
  const a = analysis || {};
  const fmt = PRESET_FORMATS.find(f => f.id === format)?.label || format || 'Post';
  const seasonInfo = season ? SEASONS[season] : null;

  return `Create a professional advertising design [${fmt}] for "${productName || 'product'}".

STYLE: ${a.style || 'modern clean'}
MOOD: ${a.mood || 'professional'}
BACKGROUND: ${a.background?.description || a.colors?.background || 'light neutral'}
COLOR PALETTE: bg ${a.colors?.background || '#FFFFFF'}, primary ${a.colors?.primary || '#000000'}, accent ${a.colors?.accent || '#E53E3E'}
LAYOUT: ${a.layout?.type || 'centered product'} — product at ${a.layout?.productPosition || 'center'}
TEXT LAYERS:
  - Title: "${a.textContent?.title || productName || 'Product Name'}"
  - Price: "${price || a.textContent?.price || ''}"
  - CTA: "${a.textContent?.cta || "Voir l'offre"}"
PRODUCT: centered, cleanly isolated, matching ambient lighting and shadow
${seasonInfo ? `SEASONAL CONTEXT: ${seasonInfo.label} — use seasonal colors and keywords appropriately` : ''}
OUTPUT: PNG high quality, ${fmt} dimensions
ADDITIONAL: ${a.prompt || ''}`.trim();
}

const PROPOSAL_STYLES = [
  { title: 'Hero editorial', visualStyle: 'editorial photo', layout: 'text-left hero-right', hierarchy: 'hero-price-cta', bg: '#f4efe7', accent: '#2e7cf6', text: '#1f2d3d' },
  { title: 'Promo impact', visualStyle: 'bold promo', layout: 'text-right hero-left', hierarchy: 'badge-price-cta', bg: '#f7f3ec', accent: '#d64545', text: '#13233a' },
  { title: 'Minimal catalog', visualStyle: 'minimal clean', layout: 'top-copy bottom-product', hierarchy: 'title-subtitle-price', bg: '#f5f6f8', accent: '#1d7a5f', text: '#1e293b' },
  { title: 'Warm lifestyle', visualStyle: 'warm lifestyle', layout: 'split-balanced', hierarchy: 'title-image-cta', bg: '#efe8df', accent: '#8a6a4d', text: '#2e2a26' },
  { title: 'Design studio', visualStyle: 'studio modern', layout: 'diagonal-flow', hierarchy: 'headline-price-cta', bg: '#edf2fa', accent: '#2057d5', text: '#152238' },
  { title: 'Soft premium', visualStyle: 'soft premium', layout: 'text-left framed-image-right', hierarchy: 'title-proof-price', bg: '#f0f4ef', accent: '#3f8f64', text: '#1f3028' },
];

const CHANNEL_HINTS = {
  instagram: 'Priorite a l impact visuel, texte court, CTA fort.',
  facebook: 'Lisibilite immediate, argument valeur et prix visible.',
  'google ads': 'Message tres concis, contraste fort, conversion directe.',
  'print / plv': 'Hierarchie claire a distance, bloc prix tres lisible.',
  'site web': 'Equilibre branding + conversion, integration avec page produit.',
};

function hashString(v) {
  const s = String(v || '');
  let h = 0;
  for (let i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}

function normalizeLine(v) {
  return String(v || '').trim().replace(/\s+/g, ' ');
}

function pickBySeed(list, seed, offset) {
  if (!Array.isArray(list) || !list.length) return null;
  return list[(seed + offset) % list.length];
}

function buildShotPlan(layout, imageCount) {
  const count = Math.max(1, Number(imageCount || 0));
  const base = [
    `Image 1: hero principal, plan ${layout.includes('hero') ? 'large' : 'mi-large'}, produit net.`,
    'Image 2: detail matiere ou angle secondaire, conserver meme ambiance couleur.',
    'Image 3: variation de cadrage avec espace texte libre.',
  ];
  return base.slice(0, Math.min(base.length, count));
}

function buildTemplateProposals({ product, imageUrls, briefSimple, briefAdvanced, constraints }) {
  const ref = normalizeLine(product?.ref || product?.AR_Ref || '');
  const name = normalizeLine(product?.name || product?.AR_Design || 'Produit');
  const goal = normalizeLine(briefSimple?.goal || 'Mettre en avant la conversion');
  const tone = normalizeLine(briefSimple?.tone || 'Premium chaleureux');
  const channel = normalizeLine(briefSimple?.channel || 'Instagram');
  const ratio = normalizeLine(briefAdvanced?.ratio || '4:5');
  const density = normalizeLine(briefAdvanced?.textDensity || 'Moyenne');
  const preferredPalette = normalizeLine(briefAdvanced?.palette || '');
  const preferredCta = normalizeLine(briefAdvanced?.cta || "Voir l'offre") || "Voir l'offre";
  const hardConstraints = normalizeLine((constraints && constraints.constraints) || briefAdvanced?.constraints || '');
  const seed = hashString(`${ref}|${name}|${goal}|${tone}|${channel}|${ratio}|${density}|${preferredPalette}|${hardConstraints}`);

  const proposals = [];
  for (let i = 0; i < 6; i += 1) {
    const base = pickBySeed(PROPOSAL_STYLES, seed, i) || PROPOSAL_STYLES[i % PROPOSAL_STYLES.length];
    const palette = {
      bg: preferredPalette ? preferredPalette : base.bg,
      accent: base.accent,
      text: base.text,
    };

    proposals.push({
      id: `proposal-${i + 1}-${(seed + i).toString(16).slice(0, 6)}`,
      title: `${base.title} #${i + 1}`,
      rationale: `${goal}. Ton: ${tone}. Canal: ${channel}. Densite: ${density}.${hardConstraints ? ` Contraintes: ${hardConstraints}.` : ''}`,
      templateSpec: {
        layout: base.layout,
        visualStyle: base.visualStyle,
        hierarchy: base.hierarchy,
        ratio,
        density,
        channel,
        palette,
        textZones: ['headline', 'subline', 'price', 'cta'],
        ctaStyle: { bg: palette.accent, text: '#ffffff' },
        shotPlan: buildShotPlan(base.layout, imageUrls?.length || 0),
      },
      mockupData: {
        headline: name.toUpperCase(),
        subline: tone,
        price: product?.price ? `A partir de ${Math.round(Number(product.price)).toLocaleString('fr-FR')} XPF` : 'Prix a definir',
        cta: preferredCta,
      },
      promptSeeds: {
        composition: base.layout,
        ambience: base.visualStyle,
        channelHint: CHANNEL_HINTS[channel.toLowerCase()] || CHANNEL_HINTS.instagram,
      },
    });
  }
  return proposals;
}

function buildProviderPrompt(provider, { proposal, product, imageUrls, brief }) {
  const p = proposal || {};
  const spec = p.templateSpec || {};
  const mockup = p.mockupData || {};
  const productName = normalizeLine(product?.name || product?.AR_Design || 'Produit');
  const productRef = normalizeLine(product?.ref || product?.AR_Ref || '');
  const productPrice = product?.price ? `${Math.round(Number(product.price)).toLocaleString('fr-FR')} XPF` : '';
  const goal = normalizeLine(brief?.simple?.goal || 'Mettre en avant la conversion');
  const tone = normalizeLine(brief?.simple?.tone || 'Premium chaleureux');
  const channel = normalizeLine(brief?.simple?.channel || 'Instagram');
  const advancedConstraints = normalizeLine(brief?.advanced?.constraints || '');
  const imageLines = (Array.isArray(imageUrls) ? imageUrls : [])
    .filter(Boolean)
    .map((url, idx) => `- Image ${idx + 1}: ${url}`);

  const block = [
    `Contexte: creer un concept visuel publicitaire pour ${productName}${productRef ? ` (ref ${productRef})` : ''}.`,
    `Objectif: ${goal}. Ton: ${tone}. Canal: ${channel}.`,
    `Template choisi: ${p.title || 'Concept'} | style ${spec.visualStyle || 'modern'} | layout ${spec.layout || 'split'} | ratio ${spec.ratio || '4:5'}.`,
    `Palette: fond ${spec.palette?.bg || '#f5f5f5'}, accent ${spec.palette?.accent || '#2e7cf6'}, texte ${spec.palette?.text || '#1f2d3d'}.`,
    `Hierarchie: ${spec.hierarchy || 'headline-price-cta'}. Densite texte: ${spec.density || 'Moyenne'}.`,
    `Contenus cibles: titre "${mockup.headline || productName}", sous-titre "${mockup.subline || tone}", prix "${mockup.price || productPrice}", CTA "${mockup.cta || "Voir l'offre"}".`,
    'Images produit a utiliser (URLs):',
    ...(imageLines.length ? imageLines : ['- Aucune URL fournie. Utiliser un visuel produit neutre.']),
    'Consignes de cadrage:',
    ...((spec.shotPlan || []).map((x) => `- ${x}`)),
    advancedConstraints ? `Contraintes strictes: ${advancedConstraints}` : 'Contraintes strictes: conserver lisibilite, espace negatif pour texte, contraste fort CTA.',
    'Sortie attendue: concept visuel publicitaire pret a reproduire dans Canva/Affinity.',
  ].join('\n');

  if (provider === 'chatgpt') {
    return `${block}\n\nFormat de reponse attendu:\n1) Direction artistique\n2) Composition precise par zones\n3) Prompt image final en anglais (une seule version)\n4) Checklist production rapide`;
  }
  if (provider === 'claude') {
    return `${block}\n\nReponds en markdown concis avec sections:\n- Art direction\n- Layout blueprint\n- Prompt image EN\n- Notes de production`;
  }
  return `${block}\n\nReturn compact output with:\n- Creative direction\n- Layout plan\n- Final EN prompt\n- Production notes`;
}

// ── Stockage local ────────────────────────────────────────────────────────────
const BRAND_KIT_PATH = path.join(__dirname, 'brand-kit.json');
const TEXT_LIB_PATH  = path.join(__dirname, 'text-library.json');
const HISTORY_PATH   = path.join(__dirname, 'design-history.json');
const CAMPAIGNS_PATH = path.join(__dirname, 'campaigns.json');
const TGEN_CONFIG_PATH = path.join(__dirname, 'template-gen-config.json');

const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const writeJson = (p, d) => fs.writeFileSync(p, JSON.stringify(d, null, 2), 'utf8');
const ensureJson = (p, def) => { if (!fs.existsSync(p)) writeJson(p, def); return readJson(p); };

// ── Config runtime (API keys) ─────────────────────────────────────────────────
// Les clés saisies dans l'interface écrasent les variables d'env
let tgenConfig = {};

function loadTgenConfig() {
  try { tgenConfig = readJson(TGEN_CONFIG_PATH) || {}; } catch {}
}

function saveTgenConfig() {
  try { writeJson(TGEN_CONFIG_PATH, tgenConfig); } catch {}
}

loadTgenConfig();

// Mapping camelCase JSON → nom variable d'env
const KEY_MAP = {
  OPENAI_API_KEY:    'openaiApiKey',
  GEMINI_API_KEY:    'geminiApiKey',
  REMOVEBG_API_KEY:  'removebgApiKey',
  METRICOOL_API_TOKEN:'metricoolApiToken',
  ASSISTANT_PROVIDER:'provider',
};

function previewKey(k) {
  if (!k || k.length < 8) return '';
  return k.slice(0, 4) + '••••' + k.slice(-4);
}

// ── Router ────────────────────────────────────────────────────────────────────
export function createTemplateGeneratorRouter() {
  const router = express.Router();

  // Initialisation fichiers de données (défensive — ne plante pas le démarrage)
  try {
    ensureJson(BRAND_KIT_PATH, { brands: [] });
    ensureJson(TEXT_LIB_PATH,  { texts: [] });
    ensureJson(HISTORY_PATH,   { designs: [] });
    ensureJson(CAMPAIGNS_PATH, { campaigns: [] });
  } catch (e) {
    console.warn('[template-gen] Impossible de créer les fichiers de données :', e.message);
  }

  // ─── GET /formats ────────────────────────────────────────────────────────────
  router.get('/formats', (_req, res) => res.json({ formats: PRESET_FORMATS }));

  // ─── GET /seasons ────────────────────────────────────────────────────────────
  router.get('/seasons', (_req, res) => res.json({ seasons: Object.entries(SEASONS).map(([id, s]) => ({ id, ...s })) }));

  // ─── POST /analyze-image ─────────────────────────────────────────────────────
  router.post('/analyze-image', async (req, res) => {
    try {
      const { imageBase64, mimeType = 'image/jpeg', provider } = req.body;
      if (!imageBase64) return res.status(400).json({ error: 'imageBase64 requis' });
      const prov = provider || env('ASSISTANT_PROVIDER', 'openai');
      if (prov !== 'gemini' && !env('OPENAI_API_KEY')) return res.status(501).json({ error: 'OPENAI_API_KEY non configuré dans le fichier .env' });
      if (prov === 'gemini' && !env('GEMINI_API_KEY')) return res.status(501).json({ error: 'GEMINI_API_KEY non configuré dans le fichier .env' });
      const raw  = prov === 'gemini'
        ? await geminiVision(imageBase64, mimeType, VISION_PROMPT)
        : await openAIVision(imageBase64, mimeType, VISION_PROMPT);
      const analysis = extractJson(raw);
      if (!analysis) return res.status(422).json({ error: 'Parse IA échoué', raw });
      res.json({ ok: true, analysis, provider: prov });
    } catch (e) { console.error('[template-gen] analyze:', e); res.status(500).json({ error: e.message }); }
  });

  // ─── POST /remove-background ─────────────────────────────────────────────────
  // Détourage via Remove.bg API
  router.post('/remove-background', async (req, res) => {
    try {
      const { imageBase64, mimeType = 'image/jpeg' } = req.body;
      if (!imageBase64) return res.status(400).json({ error: 'imageBase64 requis' });
      const apiKey = env('REMOVEBG_API_KEY');
      if (!apiKey) return res.status(500).json({ error: 'REMOVEBG_API_KEY non configuré dans .env' });

      const formData = new FormData();
      const buffer = Buffer.from(imageBase64, 'base64');
      formData.append('image_file', new Blob([buffer], { type: mimeType }), 'product.jpg');
      formData.append('size', 'auto');

      const rbRes = await fetch('https://api.remove.bg/v1.0/removebg', {
        method: 'POST',
        headers: { 'X-Api-Key': apiKey },
        body: formData,
        signal: AbortSignal.timeout(30000),
      });
      if (!rbRes.ok) return res.status(rbRes.status).json({ error: `Remove.bg ${rbRes.status}: ${await rbRes.text()}` });

      const buf = Buffer.from(await rbRes.arrayBuffer());
      res.json({ ok: true, imageBase64: buf.toString('base64'), mimeType: 'image/png' });
    } catch (e) { console.error('[template-gen] removebg:', e); res.status(500).json({ error: e.message }); }
  });

  // ─── POST /generate-copywriting ──────────────────────────────────────────────
  router.post('/generate-copywriting', async (req, res) => {
    try {
      const { productName, price, style, mood, lang = 'français', channel = 'réseaux sociaux' } = req.body;
      if (!productName) return res.status(400).json({ error: 'productName requis' });
      if (!env('OPENAI_API_KEY')) return res.status(501).json({ error: 'OPENAI_API_KEY non configuré dans .env' });
      const prompt = buildCopyPrompt({ productName, price, style, mood, lang, channel });
      const raw    = await openAIChat(prompt);
      const result = extractJson(raw);
      if (!result) return res.status(422).json({ error: 'Parse copywriting échoué', raw });
      res.json({ ok: true, ...result });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ─── POST /translate ─────────────────────────────────────────────────────────
  router.post('/translate', async (req, res) => {
    try {
      const { texts, targetLang } = req.body; // texts: {title, subtitle, cta, caption,...}
      if (!texts || !targetLang) return res.status(400).json({ error: 'texts et targetLang requis' });
      const prompt = `Traduis ces textes publicitaires en ${targetLang}. Garde le même ton percutant et marketing.
Réponds UNIQUEMENT avec un JSON ayant les mêmes clés : ${JSON.stringify(texts)}`;
      const raw    = await openAIChat(prompt);
      const result = extractJson(raw);
      if (!result) return res.status(422).json({ error: 'Parse traduction échoué', raw });
      res.json({ ok: true, translated: result, lang: targetLang });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ─── POST /color-harmony ─────────────────────────────────────────────────────
  // Analyse les couleurs d'une image produit et propose une palette harmonieuse
  router.post('/color-harmony', async (req, res) => {
    try {
      const { imageBase64, mimeType = 'image/jpeg' } = req.body;
      if (!imageBase64) return res.status(400).json({ error: 'imageBase64 requis' });
      const prompt = `Analyse les couleurs dominantes de ce produit et propose une palette de design publicitaire harmonieuse.
Réponds UNIQUEMENT avec un JSON :
{
  "dominant": ["#hex1","#hex2","#hex3"],
  "palette": { "background": "#hex", "text": "#hex", "accent": "#hex", "secondary": "#hex", "cta": "#hex" },
  "style": "description du style suggéré",
  "reasoning": "explication courte du choix"
}`;
      const raw    = await openAIVision(imageBase64, mimeType, prompt);
      const result = extractJson(raw);
      if (!result) return res.status(422).json({ error: 'Parse couleurs échoué', raw });
      res.json({ ok: true, ...result });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ─── POST /ab-variants ───────────────────────────────────────────────────────
  router.post('/ab-variants', async (req, res) => {
    try {
      const { template } = req.body;
      const prompt = `Tu es un expert en A/B testing publicitaire. Génère 3 variantes de ce template design.
Template de base : ${JSON.stringify(template)}
Crée 3 variantes distinctes en changeant : couleurs, accroche, layout, style CTA.
Réponds avec JSON :
{
  "variants": [
    { "id": "A", "label": "Variante A — [description]", "changes": { "titleText": "...", "subtitleText": "...", "ctaText": "...", "bgColor": "#hex", "accentColor": "#hex", "badgeText": "...", "layout": "..." } },
    { "id": "B", "label": "Variante B — [description]", "changes": { ... } },
    { "id": "C", "label": "Variante C — [description]", "changes": { ... } }
  ]
}`;
      const raw    = await openAIChat(prompt);
      const result = extractJson(raw);
      if (!result) return res.status(422).json({ error: 'Parse A/B échoué', raw });
      res.json({ ok: true, ...result });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ─── POST /design-score ──────────────────────────────────────────────────────
  router.post('/design-score', async (req, res) => {
    try {
      const { template } = req.body;
      const prompt = buildScorePrompt(template);
      const raw    = await openAIChat(prompt);
      const result = extractJson(raw);
      if (!result) return res.status(422).json({ error: 'Parse score échoué', raw });
      res.json({ ok: true, ...result });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ─── POST /seasonal-adapt ────────────────────────────────────────────────────
  router.post('/seasonal-adapt', async (req, res) => {
    try {
      const { season } = req.body;
      const s = SEASONS[season];
      if (!s) return res.status(400).json({ error: `Saison inconnue. Disponibles : ${Object.keys(SEASONS).join(', ')}` });
      res.json({ ok: true, season: s.label, colors: s.colors, keywords: s.keywords });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ─── POST /generate-prompt ───────────────────────────────────────────────────
  // Prompt Studio v1
  router.post('/generate-template-proposals', (req, res) => {
    try {
      const { product = {}, imageUrls = [], briefSimple = {}, briefAdvanced = {}, constraints = {} } = req.body || {};
      if (!product || !Object.keys(product).length) return res.status(400).json({ error: 'product requis' });
      if (!Array.isArray(imageUrls) || !imageUrls.length) return res.status(400).json({ error: 'imageUrls requis' });
      const proposals = buildTemplateProposals({ product, imageUrls, briefSimple, briefAdvanced, constraints });
      res.json({ ok: true, proposals: proposals.slice(0, 6) });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  router.post('/generate-prompts-from-proposal', (req, res) => {
    try {
      const { proposalObject = null, product = {}, imageUrls = [], brief = {} } = req.body || {};
      if (!proposalObject || typeof proposalObject !== 'object') return res.status(400).json({ error: 'proposalObject requis' });
      const context = { proposal: proposalObject, product, imageUrls, brief };
      res.json({
        ok: true,
        prompts: {
          chatgpt: buildProviderPrompt('chatgpt', context),
          claude: buildProviderPrompt('claude', context),
          gemini: buildProviderPrompt('gemini', context),
        },
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  router.post('/generate-prompt', (req, res) => {
    try { res.json({ ok: true, prompt: buildPromptFromTemplate(req.body) }); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ─── POST /generate-qrcode ───────────────────────────────────────────────────
  router.post('/generate-qrcode', async (req, res) => {
    try {
      const { url, size = 200 } = req.body;
      if (!url) return res.status(400).json({ error: 'url requis' });
      // Utilise le module qrcode déjà présent dans les dépendances
      const QRCode = (await import('qrcode')).default;
      const dataUrl = await QRCode.toDataURL(url, { width: size, margin: 1, color: { dark: '#000000', light: '#FFFFFF' } });
      const b64 = dataUrl.split(',')[1];
      res.json({ ok: true, imageBase64: b64, mimeType: 'image/png', size });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ─── POST /upload-presta ─────────────────────────────────────────────────────
  router.post('/upload-presta', async (req, res) => {
    try {
      const { imageBase64, mimeType = 'image/png', filename = 'template-export.png', productId } = req.body;
      if (!imageBase64) return res.status(400).json({ error: 'imageBase64 requis' });
      const PS_BASE = env('PS_BASE_URL', 'https://www.house-store.com/api').replace(/\/+$/, '');
      const PS_KEY  = env('PS_API_KEY');
      if (!PS_KEY)  return res.status(500).json({ error: 'PS_API_KEY non configuré' });
      const buffer  = Buffer.from(imageBase64, 'base64');
      const endpoint = productId ? `${PS_BASE}/images/products/${productId}` : `${PS_BASE}/images/general/header`;
      const formData = new FormData();
      formData.append('image', new Blob([buffer], { type: mimeType }), filename);
      const auth = Buffer.from(`${PS_KEY}:`).toString('base64');
      const upRes = await fetch(endpoint, { method: 'POST', headers: { 'Authorization': `Basic ${auth}` }, body: formData, signal: AbortSignal.timeout(30000) });
      if (!upRes.ok) return res.status(upRes.status).json({ error: `PrestaShop ${upRes.status}`, detail: await upRes.text() });
      res.json({ ok: true, endpoint });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ─── POST /publish-metricool ─────────────────────────────────────────────────
  router.post('/publish-metricool', async (req, res) => {
    try {
      const { caption = '', networks = [], scheduledAt, imageUrl } = req.body;
      if (!networks.length) return res.status(400).json({ error: 'Au moins un réseau requis' });
      const token = env('METRICOOL_API_TOKEN');
      if (!token) return res.status(500).json({ error: 'METRICOOL_API_TOKEN non configuré' });
      const payload = { text: caption, networks, ...(scheduledAt ? { scheduledAt } : {}), ...(imageUrl ? { media: [{ url: imageUrl, type: 'image' }] } : {}) };
      const mcRes = await fetch('https://app.metricool.com/api/v2/posts', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` }, body: JSON.stringify(payload), signal: AbortSignal.timeout(20000) });
      if (!mcRes.ok) return res.status(mcRes.status).json({ error: `Metricool ${mcRes.status}: ${await mcRes.text()}` });
      res.json({ ok: true, result: await mcRes.json() });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ─── POST /remotion-queue ────────────────────────────────────────────────────
  router.post('/remotion-queue', async (req, res) => {
    try {
      const { rows, sharedConfig } = req.body;
      if (!Array.isArray(rows) || !rows.length) return res.status(400).json({ error: 'rows requis' });
      const fwd = await fetch(`http://localhost:${env('PORT', '4000')}/api/remotion/export-queue`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rows, sharedConfig }), signal: AbortSignal.timeout(10000) });
      res.json(await fwd.json());
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── BRAND KIT ────────────────────────────────────────────────────────────────
  router.get('/brand-kit', (_req, res) => res.json(readJson(BRAND_KIT_PATH) || { brands: [] }));
  router.post('/brand-kit', (req, res) => {
    try {
      const kit = readJson(BRAND_KIT_PATH) || { brands: [] };
      const brand = { id: Date.now().toString(), ...req.body, updatedAt: new Date().toISOString() };
      const idx = kit.brands.findIndex(b => b.id === brand.id);
      if (idx >= 0) kit.brands[idx] = brand; else kit.brands.unshift(brand);
      writeJson(BRAND_KIT_PATH, kit);
      res.json({ ok: true, brand });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  router.delete('/brand-kit/:id', (req, res) => {
    try {
      const kit = readJson(BRAND_KIT_PATH) || { brands: [] };
      kit.brands = kit.brands.filter(b => b.id !== req.params.id);
      writeJson(BRAND_KIT_PATH, kit);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── BIBLIOTHÈQUE DE TEXTES ───────────────────────────────────────────────────
  router.get('/text-library', (_req, res) => res.json(readJson(TEXT_LIB_PATH) || { texts: [] }));
  router.post('/text-library', (req, res) => {
    try {
      const lib = readJson(TEXT_LIB_PATH) || { texts: [] };
      const entry = { id: Date.now().toString(), createdAt: new Date().toISOString(), ...req.body };
      lib.texts.unshift(entry);
      writeJson(TEXT_LIB_PATH, lib);
      res.json({ ok: true, entry });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  router.delete('/text-library/:id', (req, res) => {
    try {
      const lib = readJson(TEXT_LIB_PATH) || { texts: [] };
      lib.texts = lib.texts.filter(t => t.id !== req.params.id);
      writeJson(TEXT_LIB_PATH, lib);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── HISTORIQUE DESIGNS ───────────────────────────────────────────────────────
  router.get('/history', (_req, res) => res.json(readJson(HISTORY_PATH) || { designs: [] }));
  router.post('/history', (req, res) => {
    try {
      const hist = readJson(HISTORY_PATH) || { designs: [] };
      const design = { id: Date.now().toString(), savedAt: new Date().toISOString(), ...req.body };
      hist.designs.unshift(design);
      if (hist.designs.length > 100) hist.designs = hist.designs.slice(0, 100);
      writeJson(HISTORY_PATH, hist);
      res.json({ ok: true, design });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  router.delete('/history/:id', (req, res) => {
    try {
      const hist = readJson(HISTORY_PATH) || { designs: [] };
      hist.designs = hist.designs.filter(d => d.id !== req.params.id);
      writeJson(HISTORY_PATH, hist);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── CONFIG API KEYS ──────────────────────────────────────────────────────────
  router.get('/config', (_req, res) => {
    const openaiKey   = tgenConfig.openaiApiKey   || process.env.OPENAI_API_KEY   || '';
    const geminiKey   = tgenConfig.geminiApiKey   || process.env.GEMINI_API_KEY   || '';
    const removebgKey = tgenConfig.removebgApiKey || process.env.REMOVEBG_API_KEY || '';
    const metricoolKey = tgenConfig.metricoolApiToken || process.env.METRICOOL_API_TOKEN || '';
    const provider    = tgenConfig.provider || process.env.ASSISTANT_PROVIDER || 'openai';
    res.json({
      ok: true,
      provider,
      hasOpenai:   !!openaiKey,
      hasGemini:   !!geminiKey,
      hasRemovebg: !!removebgKey,
      hasMetricool: !!metricoolKey,
      openaiKeyPreview:   previewKey(openaiKey),
      geminiKeyPreview:   previewKey(geminiKey),
      removebgKeyPreview: previewKey(removebgKey),
      metricoolKeyPreview: previewKey(metricoolKey),
      openaiFromEnv:   !tgenConfig.openaiApiKey   && !!process.env.OPENAI_API_KEY,
      geminiFromEnv:   !tgenConfig.geminiApiKey   && !!process.env.GEMINI_API_KEY,
      removebgFromEnv: !tgenConfig.removebgApiKey && !!process.env.REMOVEBG_API_KEY,
      metricoolFromEnv: !tgenConfig.metricoolApiToken && !!process.env.METRICOOL_API_TOKEN,
    });
  });

  router.post('/config', (req, res) => {
    try {
      const body = req.body || {};
      // N'enregistre que les clés explicitement envoyées (non-vides)
      if (Object.prototype.hasOwnProperty.call(body, 'openaiApiKey')) {
        tgenConfig.openaiApiKey = String(body.openaiApiKey || '').trim();
      }
      if (Object.prototype.hasOwnProperty.call(body, 'geminiApiKey')) {
        tgenConfig.geminiApiKey = String(body.geminiApiKey || '').trim();
      }
      if (Object.prototype.hasOwnProperty.call(body, 'removebgApiKey')) {
        tgenConfig.removebgApiKey = String(body.removebgApiKey || '').trim();
      }
      if (Object.prototype.hasOwnProperty.call(body, 'metricoolApiToken')) {
        tgenConfig.metricoolApiToken = String(body.metricoolApiToken || '').trim();
      }
      if (Object.prototype.hasOwnProperty.call(body, 'provider')) {
        tgenConfig.provider = String(body.provider || 'openai').trim().toLowerCase();
      }
      tgenConfig.updatedAt = new Date().toISOString();
      saveTgenConfig();
      const openaiKey   = tgenConfig.openaiApiKey   || process.env.OPENAI_API_KEY   || '';
      const geminiKey   = tgenConfig.geminiApiKey   || process.env.GEMINI_API_KEY   || '';
      const removebgKey = tgenConfig.removebgApiKey || process.env.REMOVEBG_API_KEY || '';
      const metricoolKey = tgenConfig.metricoolApiToken || process.env.METRICOOL_API_TOKEN || '';
      const provider    = tgenConfig.provider || process.env.ASSISTANT_PROVIDER || 'openai';
      res.json({
        ok: true,
        provider,
        hasOpenai:   !!openaiKey,
        hasGemini:   !!geminiKey,
        hasRemovebg: !!removebgKey,
        hasMetricool: !!metricoolKey,
        openaiKeyPreview:   previewKey(openaiKey),
        geminiKeyPreview:   previewKey(geminiKey),
        removebgKeyPreview: previewKey(removebgKey),
        metricoolKeyPreview: previewKey(metricoolKey),
        openaiFromEnv:   !tgenConfig.openaiApiKey   && !!process.env.OPENAI_API_KEY,
        geminiFromEnv:   !tgenConfig.geminiApiKey   && !!process.env.GEMINI_API_KEY,
        removebgFromEnv: !tgenConfig.removebgApiKey && !!process.env.REMOVEBG_API_KEY,
        metricoolFromEnv: !tgenConfig.metricoolApiToken && !!process.env.METRICOOL_API_TOKEN,
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  router.post('/metricool/test', async (req, res) => {
    try {
      const tokenFromBody = String(req.body?.metricoolApiToken || '').trim();
      const token = tokenFromBody || env('METRICOOL_API_TOKEN', '');
      if (!token) return res.status(400).json({ error: 'METRICOOL_API_TOKEN non configuré', status: 'error', testedAt: new Date().toISOString() });

      const probeUrl = 'https://app.metricool.com/api/v2/scheduler/posts?blogId=0&userId=0&page=0&size=1';
      const probe = await fetch(probeUrl, {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
          'X-Mc-Auth': token,
        },
        signal: AbortSignal.timeout(15000),
      });

      const bodyText = await probe.text();
      const testedAt = new Date().toISOString();
      if (probe.status === 401 || probe.status === 403) {
        return res.json({ ok: true, status: 'invalid', detail: `Token refusé (${probe.status})`, testedAt });
      }
      if (probe.ok || (probe.status >= 400 && probe.status < 500)) {
        return res.json({ ok: true, status: 'connected', detail: `API joignable (${probe.status}). ${bodyText.slice(0, 160)}`, testedAt });
      }
      return res.json({ ok: true, status: 'error', detail: `Réponse inattendue (${probe.status}). ${bodyText.slice(0, 160)}`, testedAt });
    } catch (e) {
      res.json({ ok: true, status: 'error', detail: `Erreur réseau: ${e.message}`, testedAt: new Date().toISOString() });
    }
  });

  // ── CAMPAGNES ────────────────────────────────────────────────────────────────
  router.get('/campaigns', (_req, res) => res.json(readJson(CAMPAIGNS_PATH) || { campaigns: [] }));
  router.post('/campaigns', (req, res) => {
    try {
      const data = readJson(CAMPAIGNS_PATH) || { campaigns: [] };
      const camp = { id: Date.now().toString(), createdAt: new Date().toISOString(), designs: [], ...req.body };
      data.campaigns.unshift(camp);
      writeJson(CAMPAIGNS_PATH, data);
      res.json({ ok: true, campaign: camp });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  router.patch('/campaigns/:id/add-design', (req, res) => {
    try {
      const data = readJson(CAMPAIGNS_PATH) || { campaigns: [] };
      const camp = data.campaigns.find(c => c.id === req.params.id);
      if (!camp) return res.status(404).json({ error: 'Campagne non trouvée' });
      camp.designs = camp.designs || [];
      camp.designs.push({ ...req.body, addedAt: new Date().toISOString() });
      writeJson(CAMPAIGNS_PATH, data);
      res.json({ ok: true, campaign: camp });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  return router;
}

