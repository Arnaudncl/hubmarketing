import { useCallback, useEffect, useRef, useState } from "react";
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

const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

// Franc Pacifique : pas de décimales, suffixe "XPF".
const fmtXpf = (v) => `${new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 0 }).format(Math.round(Number(v) || 0))} XPF`;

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
.hi-bulle-find { right: 27px; font-size: 10.5px; }
.hi-bulle-bubble--search { width: 280px; max-width: 280px; padding: 8px; cursor: default; }
.hi-bulle-search { position: relative; display: flex; align-items: center; gap: 7px; background: #fff; border-radius: 12px;
  padding: 0 30px 0 10px; height: 36px; box-shadow: inset 0 0 0 1.5px rgba(29,29,27,.15); }
.hi-bulle-search > i { font-size: 12px; color: rgba(29,29,27,.5); }
.hi-bulle-search input { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent; font: inherit; font-size: 13px;
  font-weight: 600; color: #1d1d1b; }
.hi-bulle-search .hi-bulle-close { top: 9px; right: 6px; }
.hi-bulle-hits { margin-top: 6px; display: flex; flex-direction: column; gap: 2px; }
.hi-bulle-hit { display: grid; grid-template-columns: auto 1fr; column-gap: 8px; text-align: left; border: 0; border-radius: 10px;
  padding: 5px 8px; background: transparent; color: #1d1d1b; font: inherit; cursor: pointer; }
.hi-bulle-hit.is-sel { background: rgba(255,255,255,.78); }
.hi-bulle-hit-ref { font-size: 11.5px; font-weight: 900; font-variant-numeric: tabular-nums; }
.hi-bulle-hit-name { font-size: 11.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hi-bulle-hit-meta { grid-column: 1 / -1; font-size: 10.5px; color: rgba(29,29,27,.7); }
.hi-bulle-hint { margin: 7px 4px 2px; font-size: 11px; font-style: italic; color: rgba(29,29,27,.75); }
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
// (catalogue en mémoire) ; Entrée ouvre la fiche dans House Insight. Se ferme sur Échap ou perte du focus.
function BulleSearch({ shell, onClose }) {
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
  const open = (item) => {
    // Client / document : la cible est codée dans query (le shell bureau ne relaie que id, ref, query).
    shell.openProduct(item ? { id: item.id, ref: item.openQuery ? "" : item.ref, query: item.openQuery || q } : { query: q });
    onClose();
  };
  const onKeyDown = (e) => {
    if (e.key === "Escape") { e.preventDefault(); onClose(); return; }
    if (e.key === "ArrowDown") { e.preventDefault(); setIndex((i) => Math.min(i + 1, Math.max(results.length - 1, 0))); return; }
    if (e.key === "ArrowUp") { e.preventDefault(); setIndex((i) => Math.max(i - 1, 0)); return; }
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

  return (
    <div className="hi-bulle-bubble hi-bulle-bubble--search">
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
        <div className="hi-bulle-hits" role="listbox">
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
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [data, setData] = useState({ loading: true, amount: 0, regs: 0, updatedAt: null, error: "" });
  const [party, setParty] = useState(null); // { delta, id }
  const lastAmountRef = useRef(null);
  const partyTimerRef = useRef(null);
  const dragRef = useRef(null); // { x, y, moved } pendant un glisser
  const suppressClickRef = useRef(false);
  const shell = desktop && typeof window !== "undefined" ? window.bulleShell : null;
  const [searchOpen, setSearchOpen] = useState(false);
  const searchOpenRef = useRef(false);
  useEffect(() => { searchOpenRef.current = searchOpen; }, [searchOpen]);
  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    if (shell) shell.setInteractive(false);
  }, [shell]);

  // Clic droit > "Rechercher un article…" (menu de la coquille).
  useEffect(() => {
    if (!shell?.onStartSearch) return undefined;
    const off = shell.onStartSearch(() => setSearchOpen(true));
    return () => { if (typeof off === "function") off(); };
  }, [shell]);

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
  const hoverProps = shell ? {
    onPointerEnter: () => shell.setInteractive(true),
    onPointerLeave: () => { if (!dragRef.current && !searchOpenRef.current) shell.setInteractive(false); },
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
    setCollapsed((c) => {
      writeCollapsed(!c);
      return !c;
    });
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

      {shell && searchOpen && <BulleSearch shell={shell} onClose={closeSearch} />}

      {!collapsed && !(shell && searchOpen) && (
        <div className="hi-bulle-bubble" onClick={() => load(undefined, true)} title="Cliquer pour actualiser" {...hoverProps}>
          <button type="button" className="hi-bulle-close" onClick={(e) => { e.stopPropagation(); toggle(); }} aria-label="Masquer">×</button>
          {shell && (
            <button
              type="button"
              className="hi-bulle-close hi-bulle-find"
              onClick={(e) => { e.stopPropagation(); setSearchOpen(true); }}
              aria-label="Rechercher un article"
              title="Rechercher un article"
            >
              <i className="fa-solid fa-magnifying-glass" aria-hidden="true" />
            </button>
          )}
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
