import { useCallback, useEffect, useRef, useState } from "react";
import ProductSheetDrawer from "./ProductSheetDrawer.jsx";
import poseIdle from "../assets/bulle/bulle-idle.png";
import poseBlink from "../assets/bulle/bulle-blink.png";
import poseWave from "../assets/bulle/bulle-wave.png";
import poseHappy from "../assets/bulle/bulle-happy.png";
import poseSleep from "../assets/bulle/bulle-sleep.png";
import poseThink from "../assets/bulle/bulle-think.png";

// Mascotte "Bulle" (maison House) : poses 3D (PNG détourés, même cadrage) enchaînées
// pour l'animer (clignement, coucou, saut), avec les encaissements du jour en XPF.

const POSES = { idle: poseIdle, blink: poseBlink, wave: poseWave, happy: poseHappy, sleep: poseSleep, think: poseThink };
const POSE_RATIO = 291 / 280; // hauteur / largeur des PNG

const C = {
  roof: "#f7c21a",
  accent2: "#e6197a",
};

const STORAGE_KEY = "hi-bulle-mascot-collapsed";
const POLL_MS = 60_000;
const BUBBLE_AUTO_HIDE_MS = 15_000; // la bulle des encaissements s'efface seule, sauf si la souris est dessus

const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

// Franc Pacifique : pas de décimales, suffixe "XPF".
const fmtXpf = (v) => `${new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 0 }).format(Math.round(Number(v) || 0))} XPF`;
// Même présentation que money() dans House Insight, pour la fiche article.
const fmtSheetMoney = (n) => `${Number(n || 0).toLocaleString("fr-FR")} F`;

// Ouverture au survol de la loupe : petit délai pour ne pas réagir à un simple passage de souris.
const SEARCH_HOVER_OPEN_MS = 150;
const SEARCH_HOVER_CLOSE_MS = 450;
const pointerOverBulle = () => !!document.querySelector(".hi-bulle-btn:hover, .hi-bulle-loupe:hover, .hi-bulle-bubble:hover, .hi-bulle-sheet:hover");

const fmtTime = (iso) => {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
};

const readCollapsed = () => {
  try { return window.localStorage.getItem(STORAGE_KEY) === "1"; } catch { return false; }
};
const writeCollapsed = (v) => {
  try { window.localStorage.setItem(STORAGE_KEY, v ? "1" : "0"); } catch { /* stockage indisponible */ }
};

const greeting = (regs) => {
  const h = new Date().getHours();
  if (regs <= 0) return h < 10 ? "Bonjour ! On attend le premier client…" : "Pas encore d'encaissement aujourd'hui.";
  if (regs === 1) return "Premier encaissement de la journée !";
  return "Bien chez nous, belle journée en caisse !";
};

const CSS = `
.hi-bulle { position: fixed; left: 16px; bottom: 14px; z-index: 9990; display: flex; align-items: flex-end; gap: 6px;
  font-family: inherit; user-select: none; pointer-events: none; }
.hi-bulle > * { pointer-events: auto; }
.hi-bulle-btn { background: none; border: 0; padding: 0; cursor: pointer; position: relative; }
.hi-bulle-btn:focus-visible { outline: 2px solid ${C.roof}; outline-offset: 4px; border-radius: 14px; }
.hi-bulle-stage { position: relative; }
.hi-bulle-body { position: relative; transform-origin: 50% 100%; animation: hi-bulle-bob 3.2s ease-in-out infinite; }
.hi-bulle-btn:hover .hi-bulle-body { animation-duration: 1.4s; }
.hi-bulle-pose { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; pointer-events: none;
  filter: drop-shadow(0 6px 8px rgba(0,0,0,.12)); }
.hi-bulle-pose.is-on { opacity: 1; }
.hi-bulle-shadow { width: 58%; height: 7px; margin: -6px auto 0; border-radius: 50%; background: rgba(0,0,0,.16);
  animation: hi-bulle-shadow 3.2s ease-in-out infinite; }
.hi-bulle--sleep .hi-bulle-body { animation: hi-bulle-breathe 4.5s ease-in-out infinite; }
.hi-bulle--party .hi-bulle-body { animation: hi-bulle-hop .55s ease-out 4; }
.hi-bulle--party .hi-bulle-shadow { animation: hi-bulle-shadow-hop .55s ease-out 4; }
.hi-bulle-bubble { position: relative; margin-bottom: 52px; min-width: 176px; max-width: 240px; padding: 10px 14px 10px;
  border-radius: 18px; background: ${C.roof}; color: #1d1d1b; box-shadow: 0 10px 24px rgba(0,0,0,.18);
  animation: hi-bulle-pop .28s ease-out; cursor: pointer; }
.hi-bulle-bubble::before { content: ""; position: absolute; left: -10px; bottom: 16px; border: 9px solid transparent;
  border-right: 14px solid ${C.roof}; border-left: 0; }
.hi-bulle-label { font-size: 9.5px; font-weight: 800; letter-spacing: .14em; text-transform: uppercase; color: rgba(29,29,27,.7); }
.hi-bulle-amount { margin-top: 2px; font-size: 22px; font-weight: 900; line-height: 1.1; white-space: nowrap; font-variant-numeric: tabular-nums; }
.hi-bulle-meta { margin-top: 3px; font-size: 11px; color: rgba(29,29,27,.78); }
.hi-bulle-month { margin-top: 5px; padding-top: 5px; border-top: 1px solid rgba(29,29,27,.15); font-size: 11.5px; white-space: nowrap; }
.hi-bulle-month b { font-weight: 900; font-variant-numeric: tabular-nums; }
.hi-bulle-msg { margin-top: 6px; font-size: 11.5px; font-weight: 600; font-style: italic; }
.hi-bulle-close { position: absolute; top: 5px; right: 7px; width: 18px; height: 18px; border: 0; border-radius: 50%;
  background: transparent; color: rgba(29,29,27,.55); font-size: 14px; line-height: 1; cursor: pointer; }
.hi-bulle-close:hover { background: rgba(0,0,0,.1); color: #1d1d1b; }
.hi-bulle-col { display: flex; flex-direction: column; align-items: center; gap: 4px; pointer-events: none; }
.hi-bulle-col > * { pointer-events: auto; }
.hi-bulle-loupe { width: 32px; height: 32px; border: 0; border-radius: 50%; background: ${C.roof}; color: #1d1d1b; font-size: 13px;
  cursor: pointer; box-shadow: 0 3px 8px rgba(0,0,0,.2); transition: transform .12s ease-out; }
.hi-bulle-loupe:hover, .hi-bulle-loupe.is-on { transform: scale(1.1); }
.hi-bulle-loupe:focus-visible { outline: 2px solid #1d1d1b; outline-offset: 2px; }
.hi-bulle--desktop .hi-bulle-bubble { margin-bottom: 88px; }
/* Barre posée à côté de la loupe, suggestions au-dessus : elle ne bouge pas pendant la saisie. */
.hi-bulle--desktop .hi-bulle-bubble--search { position: fixed; left: 122px; bottom: 6px; z-index: 2; margin: 0; display: flex;
  flex-direction: column-reverse; max-height: calc(100vh - 12px); animation: none; }
.hi-bulle-bubble--search::before { bottom: 7px; }
.hi-bulle-sheet { position: fixed; left: 122px; top: 6px; right: 6px; bottom: 6px; z-index: 1; border-radius: 14px; overflow: hidden;
  background: #fff; box-shadow: 0 2px 8px rgba(0,0,0,.25); user-select: text; }
.hi-bulle-sheet .psd { position: absolute; inset: 0; width: auto; z-index: auto; border: 0; box-shadow: none; animation: none; }
/* Poignée de redimensionnement : coin haut-droit (Bulle, en bas à gauche, reste fixe). */
.hi-bulle-resize { position: absolute; top: 0; right: 0; width: 16px; height: 16px; z-index: 2; cursor: nesw-resize;
  touch-action: none; border-top-right-radius: 14px; background:
  linear-gradient(225deg, transparent 3px, rgba(29,29,27,.28) 3px, rgba(29,29,27,.28) 4.5px, transparent 4.5px,
    transparent 7px, rgba(29,29,27,.28) 7px, rgba(29,29,27,.28) 8.5px, transparent 8.5px); }
.hi-bulle-resize:hover, .hi-bulle-resize.is-on { background-color: rgba(37,185,215,.18); }
.hi-bulle-bubble--search { box-sizing: border-box; width: 296px; max-width: 296px; padding: 8px; cursor: default; }
.hi-bulle-search { flex-shrink: 0; position: relative; display: flex; align-items: center; gap: 7px; background: #fff; border-radius: 12px;
  padding: 0 30px 0 10px; height: 36px; box-shadow: inset 0 0 0 1.5px rgba(29,29,27,.15); }
.hi-bulle-search > i { font-size: 12px; color: rgba(29,29,27,.5); }
.hi-bulle-search input { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent; font: inherit; font-size: 13px;
  font-weight: 600; color: #1d1d1b; }
.hi-bulle-search .hi-bulle-close { top: 9px; right: 6px; }
.hi-bulle-hits { margin-bottom: 6px; display: flex; flex-direction: column-reverse; gap: 2px; min-height: 0; overflow-y: auto; }
.hi-bulle-hit { flex-shrink: 0; display: grid; grid-template-columns: auto 1fr; column-gap: 8px; text-align: left; border: 0; border-radius: 10px;
  padding: 5px 8px; background: transparent; color: #1d1d1b; font: inherit; cursor: pointer; }
.hi-bulle-hit.is-sel { background: rgba(255,255,255,.78); }
.hi-bulle-hit-ref { font-size: 11.5px; font-weight: 900; font-variant-numeric: tabular-nums; }
.hi-bulle-hit-name { font-size: 11.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hi-bulle-hit-meta { grid-column: 1 / -1; font-size: 10.5px; color: rgba(29,29,27,.7); }
.hi-bulle-hint { flex-shrink: 0; margin: 2px 4px 6px; font-size: 11px; font-style: italic; color: rgba(29,29,27,.75); }
.hi-bulle-coin { position: absolute; left: 50%; top: -8px; transform: translateX(-50%); white-space: nowrap; z-index: 1;
  font-size: 12px; font-weight: 900; color: #fff; background: ${C.accent2}; border-radius: 999px;
  padding: 2px 9px; box-shadow: 0 4px 10px rgba(230,25,122,.35); animation: hi-bulle-coin 2.4s ease-out forwards; pointer-events: none; }
.hi-bulle-zz { position: absolute; right: 2px; top: 0; font-size: 14px; font-weight: 900; color: #6b6b6b;
  animation: hi-bulle-zz 2.6s ease-in-out infinite; pointer-events: none; }
@keyframes hi-bulle-bob { 0%,100% { transform: translateY(0) } 50% { transform: translateY(-3px) } }
@keyframes hi-bulle-shadow { 0%,100% { transform: scaleX(1); opacity: .9 } 50% { transform: scaleX(.88); opacity: .6 } }
@keyframes hi-bulle-breathe { 0%,100% { transform: scale(1, 1) } 50% { transform: scale(1.015, .985) } }
@keyframes hi-bulle-hop { 0%,100% { transform: translateY(0) scale(1, 1) } 15% { transform: translateY(0) scale(1.05, .93) } 45% { transform: translateY(-18px) scale(.98, 1.03) } }
@keyframes hi-bulle-shadow-hop { 0%,100% { transform: scaleX(1); opacity: .9 } 45% { transform: scaleX(.6); opacity: .35 } }
@keyframes hi-bulle-pop { from { opacity: 0; transform: scale(.85) translateY(6px) } to { opacity: 1; transform: none } }
@keyframes hi-bulle-coin { 0% { opacity: 0; transform: translate(-50%, 6px) } 15% { opacity: 1 } 80% { opacity: 1 } 100% { opacity: 0; transform: translate(-50%, -40px) } }
@keyframes hi-bulle-zz { 0%,100% { opacity: .2; transform: translateY(0) } 50% { opacity: 1; transform: translateY(-6px) } }
@media (prefers-reduced-motion: reduce) {
  .hi-bulle-body, .hi-bulle-shadow, .hi-bulle-zz { animation: none !important; }
}
.hi-bulle--desktop { left: 6px; bottom: 6px; }
.hi-bulle--desktop .hi-bulle-btn { cursor: grab; }
.hi-bulle--desktop .hi-bulle-btn:active { cursor: grabbing; }
@media (max-width: 600px) { .hi-bulle:not(.hi-bulle--desktop) { left: 8px; bottom: 8px; } .hi-bulle-bubble { min-width: 150px; } }
@media print { .hi-bulle { display: none; } }
`;

// Au repos, Bulle cligne des yeux régulièrement et fait coucou de temps en temps.
function useIdleGesture(enabled) {
  const [gesture, setGesture] = useState(null); // "blink" | "wave" | null
  useEffect(() => {
    if (!enabled) return undefined;
    let timer;
    let count = 0;
    const next = () => {
      timer = window.setTimeout(() => {
        count += 1;
        const g = count % 4 === 0 ? "wave" : "blink";
        setGesture(g);
        timer = window.setTimeout(() => { setGesture(null); next(); }, g === "wave" ? 1800 : 170);
      }, 2800 + Math.random() * 2600);
    };
    next();
    return () => { window.clearTimeout(timer); setGesture(null); };
  }, [enabled]);
  return enabled ? gesture : null;
}

const BULLE_HIT_KIND_LABELS = { client: "Client", sale: "Vente", purchase: "Achat" };

// Barre de recherche d'article de la fenêtre bureau. Les suggestions viennent de la fenêtre principale
// (catalogue en mémoire). Un article s'affiche à côté de Bulle ; un client ou un document s'ouvre dans
// House Insight. Se ferme sur Échap, perte du focus, ou quand la souris part alors que rien n'est saisi.
function BulleSearch({ shell, onClose, onPickProduct, onTextChange, hoverProps }) {
  const [query, setQuery] = useState("");
  const [reply, setReply] = useState({ query: null, results: [], catalogReady: true });
  const [index, setIndex] = useState(0);
  const inputRef = useRef(null);
  const requestRef = useRef(0);

  useEffect(() => {
    shell.setInteractive(true);
    if (shell.focus) shell.focus();
    const focusTimer = window.setTimeout(() => inputRef.current?.focus(), 40);
    const off = shell.onSearchResults ? shell.onSearchResults((payload) => {
      if (Number(payload.requestId) !== requestRef.current) return;
      setReply({
        query: String(payload.query ?? ""),
        results: Array.isArray(payload.results) ? payload.results : [],
        productTotal: Number(payload.productTotal) || 0,
        catalogReady: payload.catalogReady !== false,
      });
      setIndex(0);
    }) : null;
    window.addEventListener("blur", onClose);
    return () => {
      window.clearTimeout(focusTimer);
      if (typeof off === "function") off();
      window.removeEventListener("blur", onClose);
    };
  }, [shell, onClose]);

  const q = query.trim();
  useEffect(() => {
    if (q.length < 2) return undefined;
    const timer = window.setTimeout(() => {
      requestRef.current += 1;
      shell.search(requestRef.current, q);
    }, 120);
    return () => window.clearTimeout(timer);
  }, [q, shell]);

  // Réponse périmée (saisie modifiée depuis) : on ne l'affiche pas.
  const fresh = q.length >= 2 && reply.query === q;
  const results = fresh ? reply.results : [];
  useEffect(() => { onTextChange(q.length > 0); }, [q, onTextChange]);
  const listRef = useRef(null);
  useEffect(() => {
    listRef.current?.querySelector(".is-sel")?.scrollIntoView({ block: "nearest" });
  }, [index]);
  const open = (item) => {
    if (item?.sheet) {
      onPickProduct(item.sheet);
      onClose();
      return;
    }
    // Client / document : la cible est codée dans query (le shell bureau ne relaie que id, ref, query).
    shell.openProduct(item ? { id: item.id, ref: item.openQuery ? "" : item.ref, query: item.openQuery || q } : { query: q });
    onClose();
  };
  const onKeyDown = (e) => {
    if (e.key === "Escape") { e.preventDefault(); onClose(); return; }
    // Liste ouverte vers le haut : le premier résultat touche la barre, la flèche haut s'en éloigne.
    if (e.key === "ArrowUp") { e.preventDefault(); setIndex((i) => Math.min(i + 1, Math.max(results.length - 1, 0))); return; }
    if (e.key === "ArrowDown") { e.preventDefault(); setIndex((i) => Math.max(i - 1, 0)); return; }
    if (e.key === "Enter") {
      e.preventDefault();
      if (results[index]) open(results[index]);
      else if (q) open(null);
    }
  };

  let hint = "";
  if (q.length < 2) hint = "Article, réf. fournisseur, client ou n° de pièce";
  else if (!fresh) hint = "Recherche…";
  else if (!reply.catalogReady) hint = "Catalogue pas encore chargé : ouvrez House Insight une fois.";
  else if (results.length === 0) hint = "Aucun résultat. Entrée : chercher dans le catalogue.";
  else if (reply.productTotal > 0) {
    const shown = results.filter((r) => !r.kind || r.kind === "product").length;
    const count = `${reply.productTotal} article${reply.productTotal > 1 ? "s" : ""}`;
    hint = shown < reply.productTotal ? `${shown} premiers sur ${count} : précisez la recherche.` : count;
  }

  return (
    <div className="hi-bulle-bubble hi-bulle-bubble--search" {...hoverProps}>
      <div className="hi-bulle-search">
        <i className="fa-solid fa-magnifying-glass" aria-hidden="true" />
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Article, client, n° de pièce…"
          spellCheck={false}
          aria-label="Rechercher un article, un client ou un document"
        />
        <button type="button" className="hi-bulle-close" onClick={onClose} aria-label="Fermer la recherche">×</button>
      </div>
      {results.length > 0 && (
        <div className="hi-bulle-hits" role="listbox" ref={listRef}>
          {results.map((r, i) => (
            <button
              key={`${r.id}-${r.ref}`}
              type="button"
              role="option"
              aria-selected={i === index}
              className={`hi-bulle-hit${i === index ? " is-sel" : ""}`}
              onMouseEnter={() => setIndex(i)}
              onClick={() => open(r)}
            >
              <span className="hi-bulle-hit-ref">{r.ref}</span>
              <span className="hi-bulle-hit-name">{r.name}</span>
              <span className="hi-bulle-hit-meta">
                {r.kind && r.kind !== "product"
                  ? [BULLE_HIT_KIND_LABELS[r.kind], r.meta].filter(Boolean).join(" · ")
                  : `${fmtXpf(r.priceTtc)} · stock ${r.stock}`}
              </span>
            </button>
          ))}
        </div>
      )}
      {hint && <div className="hi-bulle-hint">{hint}</div>}
    </div>
  );
}

// desktop : rendu dans la fenêtre transparente "Bulle sur le bureau" (coquille Electron, window.bulleShell).
export default function BulleMascot({ apiBase, size = 110, desktop = false }) {
  const [collapsed, setCollapsed] = useState(readCollapsed); // choix de l'utilisateur (×), mémorisé
  const [autoHidden, setAutoHidden] = useState(false); // effacement automatique, non mémorisé
  const [bubbleHovered, setBubbleHovered] = useState(false);
  const [data, setData] = useState({ loading: true, amount: 0, regs: 0, updatedAt: null, error: "" });
  const [party, setParty] = useState(null); // { delta, id }
  const lastAmountRef = useRef(null);
  const partyTimerRef = useRef(null);
  const dragRef = useRef(null); // { x, y, moved } pendant un glisser
  const resizeRef = useRef(null); // { x, y } pendant un redimensionnement de la fiche
  const suppressClickRef = useRef(false);
  const shell = desktop && typeof window !== "undefined" ? window.bulleShell : null;
  const [searchOpen, setSearchOpen] = useState(false);
  const [sheet, setSheet] = useState(null); // { product, status, unitCostHt, marginLabel }
  const closeSheet = useCallback(() => setSheet(null), []);
  const searchOpenRef = useRef(false);
  useEffect(() => { searchOpenRef.current = searchOpen; }, [searchOpen]);
  const searchPinnedRef = useRef(false); // ouverte au clic ou par le menu : le départ de la souris ne la ferme pas
  const searchHasTextRef = useRef(false);
  const searchTimerRef = useRef(null);
  const onSearchText = useCallback((hasText) => { searchHasTextRef.current = hasText; }, []);
  const closeSearch = useCallback(() => {
    window.clearTimeout(searchTimerRef.current);
    searchPinnedRef.current = false;
    searchHasTextRef.current = false;
    setSearchOpen(false);
  }, []);
  const pinSearch = useCallback(() => {
    window.clearTimeout(searchTimerRef.current);
    searchPinnedRef.current = true;
    setSearchOpen(true);
  }, []);

  // Clic droit > "Rechercher un article…" (menu de la coquille).
  useEffect(() => {
    if (!shell?.onStartSearch) return undefined;
    const off = shell.onStartSearch(pinSearch);
    return () => { if (typeof off === "function") off(); };
  }, [shell, pinSearch]);

  // Survol de la loupe et de la barre : ouvre après un court délai, referme si la souris part sans saisie
  // (et rend alors le clavier à l'application en cours, la barre le lui ayant pris).
  const searchHoverProps = shell ? {
    onPointerEnter: () => {
      shell.setInteractive(true);
      window.clearTimeout(searchTimerRef.current);
      if (!searchOpenRef.current) searchTimerRef.current = window.setTimeout(() => setSearchOpen(true), SEARCH_HOVER_OPEN_MS);
    },
    onPointerLeave: () => {
      window.clearTimeout(searchTimerRef.current);
      if (!searchOpenRef.current) {
        shell.setInteractive(pointerOverBulle());
        return;
      }
      searchTimerRef.current = window.setTimeout(() => {
        if (searchPinnedRef.current || searchHasTextRef.current) return;
        closeSearch();
        if (shell.blur) shell.blur();
      }, SEARCH_HOVER_CLOSE_MS);
    },
  } : {};
  useEffect(() => () => window.clearTimeout(searchTimerRef.current), []);

  // La fenêtre grandit pour la fiche (coquille récente ; sinon la fiche tient dans la fenêtre actuelle).
  const sheetOpen = !!sheet;
  useEffect(() => { if (shell?.setExpanded) shell.setExpanded(sheetOpen); }, [shell, sheetOpen]);
  // Un élément retiré sous la souris ne déclenche pas pointerleave : on recale l'état après chaque changement.
  const bubbleVisible = !collapsed && !autoHidden && !(shell && searchOpen) && !sheet;
  useEffect(() => {
    if (shell && !searchOpen) shell.setInteractive(pointerOverBulle());
  }, [shell, searchOpen, sheetOpen, bubbleVisible]);

  // Le délai repart à chaque réapparition de la bulle et quand la souris la quitte.
  useEffect(() => {
    if (!bubbleVisible) {
      setBubbleHovered(false);
      return undefined;
    }
    if (bubbleHovered) return undefined;
    const timer = window.setTimeout(() => setAutoHidden(true), BUBBLE_AUTO_HIDE_MS);
    return () => window.clearTimeout(timer);
  }, [bubbleVisible, bubbleHovered]);

  // Actions de la fiche qui ont besoin de House Insight : on y bascule et on libère le bureau.
  const openFullFromSheet = () => {
    shell.openProduct({ id: sheet?.product?.id, ref: sheet?.product?.displayRef || sheet?.product?.ref, query: "@full" });
    closeSheet();
  };
  useEffect(() => {
    if (!shell) return undefined;
    const onOpenSupplier = (e) => {
      shell.openProduct({ query: `@supplier:${String(e?.detail?.name || "")}` });
      closeSheet();
    };
    window.addEventListener("hub:open-supplier", onOpenSupplier);
    return () => window.removeEventListener("hub:open-supplier", onOpenSupplier);
  }, [shell, closeSheet]);

  const load = useCallback(async (signal, force = false) => {
    const day = todayIso();
    const nocache = force ? "&nocache=1" : "";
    try {
      // Jour + cumul du mois (du 1er à aujourd'hui) en parallèle ; le mois est facultatif.
      const [r, rMonth] = await Promise.all([
        fetch(`${apiBase}/sage/payments-daily?from=${day}&to=${day}${nocache}`, { signal }),
        fetch(`${apiBase}/sage/payments-daily?from=${day.slice(0, 8)}01&to=${day}${nocache}`, { signal }).catch(() => null),
      ]);
      const j = await r.json().catch(() => ({}));
      if (r.status === 401) throw new Error("Connectez-vous dans House Insight");
      if (!r.ok || !j?.ok) throw new Error(j?.message || `HTTP ${r.status}`);
      const jMonth = rMonth?.ok ? await rMonth.json().catch(() => null) : null;
      const monthAmount = jMonth?.ok ? Math.max(0, Number(jMonth.totalAmount) || 0) : null;
      const amount = Math.max(0, Number(j.totalAmount) || 0);
      const regs = Math.max(0, Number(j.totalRegs) || 0);
      const prev = lastAmountRef.current;
      if (prev != null && amount > prev + 0.5) {
        window.clearTimeout(partyTimerRef.current);
        setParty({ delta: amount - prev, id: Date.now() });
        setAutoHidden(false); // nouvel encaissement : la bulle se remontre (sauf si masquée par ×)
        partyTimerRef.current = window.setTimeout(() => setParty(null), 2600);
      }
      lastAmountRef.current = amount;
      setData({ loading: false, amount, regs, monthAmount, updatedAt: j.generatedAt || new Date().toISOString(), error: "" });
    } catch (e) {
      if (e?.name === "AbortError") return;
      const message = /connectez-vous/i.test(e?.message || "") ? e.message : "Caisse injoignable";
      setData((d) => ({ ...d, loading: false, error: message }));
    }
  }, [apiBase]);

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") load(controller.signal);
    }, POLL_MS);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.clearTimeout(partyTimerRef.current);
    };
  }, [load]);

  // Fenêtre bureau : la souris ne traverse plus la fenêtre quand elle survole Bulle ou sa bulle,
  // et glisser Bulle déplace la fenêtre (un simple clic garde son effet habituel).
  const sheetHoverProps = shell ? {
    onPointerEnter: () => shell.setInteractive(true),
    onPointerLeave: () => { if (!dragRef.current && !resizeRef.current && !searchOpenRef.current) shell.setInteractive(false); },
  } : {};
  // Poignée de la fiche : chaque déplacement agrandit/réduit la fenêtre (dh > 0 = plus haute, vers le haut).
  const [resizing, setResizing] = useState(false);
  const resizeProps = shell?.resizeBy ? {
    onPointerDown: (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      resizeRef.current = { x: e.screenX, y: e.screenY };
      setResizing(true);
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* capture indisponible */ }
    },
    onPointerMove: (e) => {
      const r = resizeRef.current;
      if (!r) return;
      const dx = e.screenX - r.x;
      const dy = e.screenY - r.y;
      if (!dx && !dy) return;
      r.x = e.screenX;
      r.y = e.screenY;
      shell.resizeBy(dx, -dy);
    },
    onPointerUp: () => {
      if (!resizeRef.current) return;
      resizeRef.current = null;
      setResizing(false);
      if (shell.resizeEnd) shell.resizeEnd();
    },
  } : null;
  if (resizeProps) resizeProps.onPointerCancel = resizeProps.onPointerUp;
  const hoverProps = shell ? {
    ...sheetHoverProps,
    // Clic droit : menu Ouvrir House Insight / Rechercher un article / Actualiser / Masquer (coquille 1.0.163+).
    onContextMenu: (e) => {
      e.preventDefault();
      if (shell.showMenu) shell.showMenu();
      else shell.openApp();
    },
  } : {};
  const dragProps = shell ? {
    onPointerDown: (e) => {
      if (e.button !== 0) return;
      dragRef.current = { x: e.screenX, y: e.screenY, moved: false };
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* capture indisponible */ }
    },
    onPointerMove: (e) => {
      const d = dragRef.current;
      if (!d) return;
      const dx = e.screenX - d.x;
      const dy = e.screenY - d.y;
      if (!d.moved && Math.abs(dx) + Math.abs(dy) < 4) return;
      d.moved = true;
      d.x = e.screenX;
      d.y = e.screenY;
      shell.dragBy(dx, dy);
    },
    onPointerUp: () => {
      const d = dragRef.current;
      dragRef.current = null;
      if (d?.moved) {
        suppressClickRef.current = true;
        shell.dragEnd();
      }
    },
    onDoubleClick: () => shell.openApp(),
  } : {};

  const toggle = () => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    const next = !collapsed && !autoHidden; // affichée : on masque ; effacée ou masquée : on réaffiche
    writeCollapsed(next);
    setCollapsed(next);
    setAutoHidden(false);
  };

  const sleeping = !data.loading && !data.error && data.regs === 0;
  const idle = !party && !sleeping && !data.loading && !data.error;
  const gesture = useIdleGesture(idle);
  const pose = party ? "happy" : sleeping ? "sleep" : data.loading || data.error ? "think" : gesture || "idle";
  const panier = data.regs > 0 ? data.amount / data.regs : 0;
  const cls = ["hi-bulle", desktop ? "hi-bulle--desktop" : "", sleeping ? "hi-bulle--sleep" : "", party ? "hi-bulle--party" : ""].filter(Boolean).join(" ");

  return (
    <div className={cls} aria-live="polite">
      <style>{CSS}</style>
      <div className="hi-bulle-col">
        <button
          type="button"
          className="hi-bulle-btn"
          onClick={toggle}
          {...hoverProps}
          {...dragProps}
          title={shell
            ? "Clic : afficher / masquer · Glisser : déplacer · Double-clic : ouvrir House Insight · Clic droit : menu"
            : collapsed ? `Encaissé aujourd'hui : ${fmtXpf(data.amount)}` : "Masquer la bulle"}
          aria-label={`Bulle, mascotte House, encaissements du jour ${fmtXpf(data.amount)}`}
        >
          {party && <span key={party.id} className="hi-bulle-coin">+{fmtXpf(party.delta)}</span>}
          {sleeping && <span className="hi-bulle-zz">z<small>z</small></span>}
          <div className="hi-bulle-stage" style={{ width: size }}>
            <div className="hi-bulle-body" style={{ height: Math.round(size * POSE_RATIO) }}>
              {/* Toutes les poses restent montées : changement instantané, sans rechargement d'image. */}
              {Object.entries(POSES).map(([key, src]) => (
                <img key={key} src={src} alt="" draggable={false} className={`hi-bulle-pose${pose === key ? " is-on" : ""}`} />
              ))}
            </div>
            <div className="hi-bulle-shadow" />
          </div>
        </button>
        {shell && (
          <button
            type="button"
            className={`hi-bulle-loupe${searchOpen ? " is-on" : ""}`}
            onClick={pinSearch}
            {...searchHoverProps}
            aria-label="Rechercher un article, un client ou un document"
            title="Rechercher"
          >
            <i className="fa-solid fa-magnifying-glass" aria-hidden="true" />
          </button>
        )}
      </div>

      {shell && sheet && (
        <div className="hi-bulle-sheet" {...sheetHoverProps}>
          {resizeProps && (
            <div
              className={`hi-bulle-resize${resizing ? " is-on" : ""}`}
              {...resizeProps}
              title="Glisser pour redimensionner"
              aria-hidden="true"
            />
          )}
          <ProductSheetDrawer
            key={`${sheet.product?.id}-${sheet.product?.ref}`}
            product={sheet.product}
            onClose={closeSheet}
            onOpenFull={openFullFromSheet}
            apiBase={apiBase}
            money={fmtSheetMoney}
            status={sheet.status}
            unitCostHt={sheet.unitCostHt}
            marginLabel={sheet.marginLabel}
          />
        </div>
      )}

      {shell && searchOpen && (
        <BulleSearch
          shell={shell}
          onClose={closeSearch}
          onPickProduct={setSheet}
          onTextChange={onSearchText}
          hoverProps={searchHoverProps}
        />
      )}

      {bubbleVisible && (
        <div
          className="hi-bulle-bubble"
          onClick={() => load(undefined, true)}
          title="Cliquer pour actualiser"
          {...hoverProps}
          onPointerEnter={() => { setBubbleHovered(true); if (shell) shell.setInteractive(true); }}
          onPointerLeave={(e) => { setBubbleHovered(false); hoverProps.onPointerLeave?.(e); }}
        >
          <button type="button" className="hi-bulle-close" onClick={(e) => { e.stopPropagation(); toggle(); }} aria-label="Masquer">×</button>
          <div className="hi-bulle-label">Encaissé aujourd'hui</div>
          <div className="hi-bulle-amount">
            {data.loading ? "…" : data.error && lastAmountRef.current == null ? "—" : fmtXpf(data.amount)}
          </div>
          <div className="hi-bulle-meta">
            {data.error
              ? data.error
              : `${data.regs} règlement${data.regs > 1 ? "s" : ""}${panier > 0 ? ` · panier ${fmtXpf(panier)}` : ""}`}
            {data.updatedAt && !data.error ? ` · ${fmtTime(data.updatedAt)}` : ""}
          </div>
          {!data.loading && !data.error && data.monthAmount != null && (
            <div className="hi-bulle-month">
              Cumul {new Date().toLocaleDateString("fr-FR", { month: "long" })} : <b>{fmtXpf(data.monthAmount)}</b>
            </div>
          )}
          {!data.loading && !data.error && <div className="hi-bulle-msg">{greeting(data.regs)}</div>}
        </div>
      )}
    </div>
  );
}
