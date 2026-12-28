import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "./ProductSheetDrawer.css";
import { collectProductRefs } from "./productRefs.js";

// Panneau "fiche produit" ancré à gauche, ouvert depuis n'importe quel écran.
// Onglets : fiche (données catalogue), ventes et achats (documents Sage contenant l'article).

const toNum = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const fmtDate = (iso) => {
  if (!iso) return "—";
  const [y, m, d] = String(iso).split("-");
  return d && m && y ? `${d}/${m}/${y}` : iso;
};
const fmtQty = (n) => toNum(n).toLocaleString("fr-FR", { maximumFractionDigits: 2 });
// Écouté par App : bascule sur Achats et ouvre la fiche du fournisseur.
const openSupplierSheet = (name) => window.dispatchEvent(new CustomEvent("hub:open-supplier", { detail: { name } }));

function Picture({ src, alt }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) {
    return <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-label="Aucune image">
      <rect x="2" y="2" width="20" height="20" rx="2" /><circle cx="8" cy="8" r="1.5" /><path d="m3 18 6-7 4 4 3-3 5 6" />
    </svg>;
  }
  return <img src={src} alt={alt} onError={() => setFailed(true)} />;
}

function useProductDocuments({ apiBase, refs, kind, months, enabled }) {
  const [state, setState] = useState({ key: "", error: "", data: null });
  const [reloadKey, setReloadKey] = useState(0);
  const refsKey = refs.join(",");
  const requestKey = `${kind}|${months}|${refsKey}|${reloadKey}`;
  useEffect(() => {
    if (!enabled || !refsKey) return undefined;
    const ctrl = new AbortController();
    const qs = new URLSearchParams({ refs: refsKey, kind, months: String(months) });
    if (reloadKey) qs.set("nocache", "1");
    fetch(`${apiBase}/sage/product-documents?${qs}`, { signal: ctrl.signal })
      .then(async (res) => {
        const json = await res.json().catch(() => ({}));
        if (!res.ok || !json.ok) throw new Error(json.message || `Erreur ${res.status}`);
        setState({ key: requestKey, error: "", data: json });
      })
      .catch((err) => {
        if (err.name === "AbortError") return;
        setState({ key: requestKey, error: err.message || "Chargement impossible.", data: null });
      });
    return () => ctrl.abort();
  }, [apiBase, refsKey, kind, months, enabled, reloadKey, requestKey]);
  // Pendant un rechargement on garde les données précédentes affichées.
  const loading = enabled && !!refsKey && state.key !== requestKey;
  return { loading, error: loading ? "" : state.error, data: state.data, reload: () => setReloadKey((k) => k + 1) };
}

// Aussi utilisé tel quel dans les onglets de la fiche complète (ProductModal).
export function DocumentsTab({ apiBase, refs, kind, money, active }) {
  const [months, setMonths] = useState(24);
  const [typeFilter, setTypeFilter] = useState("");
  const [partyFilter, setPartyFilter] = useState("");
  const [view, setView] = useState(kind === "purchases" ? "parties" : "docs");
  const { loading, error, data, reload } = useProductDocuments({ apiBase, refs, kind, months, enabled: active });
  const partyLabel = kind === "purchases" ? "Fournisseur" : "Client";

  const lines = useMemo(() => data?.lines || [], [data]);
  const types = useMemo(() => {
    const map = new Map();
    lines.forEach((l) => map.set(l.typeLabel, (map.get(l.typeLabel) || 0) + 1));
    return [...map.entries()];
  }, [lines]);
  const filtered = useMemo(() => lines.filter((l) => (!typeFilter || l.typeLabel === typeFilter)
    && (!partyFilter || (l.partyCode || l.partyName) === partyFilter)), [lines, typeFilter, partyFilter]);
  const totals = useMemo(() => filtered.reduce((acc, l) => {
    acc.docs.add(l.piece); acc.qty += l.qty; acc.amountHt += l.amountHt; return acc;
  }, { docs: new Set(), qty: 0, amountHt: 0 }), [filtered]);

  // Regroupement des lignes en pièces (une pièce peut contenir plusieurs déclinaisons de l'article).
  const docs = useMemo(() => {
    const map = new Map();
    filtered.forEach((l) => {
      const cur = map.get(l.piece) || { ...l, qty: 0, amountHt: 0, refs: new Set() };
      cur.qty += l.qty; cur.amountHt += l.amountHt; cur.refs.add(l.ref);
      map.set(l.piece, cur);
    });
    return [...map.values()];
  }, [filtered]);

  const parties = useMemo(() => {
    const map = new Map();
    filtered.forEach((l) => {
      const key = l.partyCode || l.partyName;
      const cur = map.get(key) || { key, code: l.partyCode, name: l.partyName, docs: new Set(), qty: 0, amountHt: 0, lastDate: "", lastUnitPriceHt: 0, supplierRefs: new Set() };
      cur.docs.add(l.piece); cur.qty += l.qty; cur.amountHt += l.amountHt;
      if (l.supplierRef) cur.supplierRefs.add(l.supplierRef);
      if (!cur.lastDate || l.docDate > cur.lastDate) { cur.lastDate = l.docDate; if (l.unitPriceHt) cur.lastUnitPriceHt = l.unitPriceHt; }
      map.set(key, cur);
    });
    return [...map.values()].map((p) => ({ ...p, docs: p.docs.size, supplierRefs: [...p.supplierRefs] })).sort((a, b) => b.amountHt - a.amountHt);
  }, [filtered]);

  return <div className="psd-docs">
    <div className="psd-toolbar">
      <select value={months} onChange={(e) => setMonths(Number(e.target.value))} aria-label="Période">
        <option value={6}>6 derniers mois</option>
        <option value={12}>12 derniers mois</option>
        <option value={24}>24 derniers mois</option>
        <option value={60}>5 ans</option>
        <option value={120}>10 ans</option>
      </select>
      <div className="psd-seg" role="group" aria-label="Affichage">
        <button aria-pressed={view === "docs"} onClick={() => setView("docs")}>Documents</button>
        <button aria-pressed={view === "parties"} onClick={() => setView("parties")}>Par {partyLabel.toLowerCase()}</button>
      </div>
      <button className="psd-icon-btn" onClick={reload} title="Actualiser" aria-label="Actualiser"><i className="fa-solid fa-rotate-right" /></button>
    </div>
    {types.length > 1 && <div className="psd-chips">
      <button aria-pressed={!typeFilter} onClick={() => setTypeFilter("")}>Tous</button>
      {types.map(([label, count]) => <button key={label} aria-pressed={typeFilter === label} onClick={() => setTypeFilter(typeFilter === label ? "" : label)}>{label} <span>{count}</span></button>)}
    </div>}
    {partyFilter && <div className="psd-active-filter">{partyLabel} : <strong>{filtered[0]?.partyName || partyFilter}</strong><button onClick={() => setPartyFilter("")} aria-label="Retirer le filtre">×</button></div>}
    <div className="psd-summary">
      <div><span>Documents</span><strong>{totals.docs.size}</strong></div>
      <div><span>Quantité</span><strong>{fmtQty(totals.qty)}</strong></div>
      <div><span>Montant HT</span><strong>{money(Math.round(totals.amountHt))}</strong></div>
    </div>
    {loading && <p className="psd-muted" role="status">Chargement des documents Sage…</p>}
    {error && <p className="psd-error" role="alert">{error}</p>}
    {!loading && !error && data && !filtered.length && <p className="psd-muted">Aucun document {kind === "purchases" ? "d'achat" : "de vente"} sur la période.</p>}
    {data?.truncated && <p className="psd-muted">Affichage limité aux {data.count} lignes les plus récentes.</p>}
    {view === "parties" ? <ul className="psd-list">
      {parties.map((p) => <li key={p.key} className={kind === "purchases" ? "psd-party-item" : undefined}>
        {kind === "purchases" && p.name ? <button className="psd-supplier-link" onClick={() => openSupplierSheet(p.name)} title={`Ouvrir la fiche fournisseur ${p.name}`}>
          <i className="fa-solid fa-arrow-up-right-from-square" /> Fiche fournisseur
        </button> : null}
        <button className="psd-row" onClick={() => { setPartyFilter(p.key); setView("docs"); }} title={`Voir les documents de ${p.name}`}>
          <div className="psd-row-main">
            <strong>{p.name || "—"}</strong><span>{p.code}{p.lastDate ? ` · dernier le ${fmtDate(p.lastDate)}` : ""}</span>
            {p.supplierRefs.length ? <span className="psd-muted">Réf. fournisseur : {p.supplierRefs.join(", ")}</span> : null}
          </div>
          <div className="psd-row-side"><strong>{money(Math.round(p.amountHt))}</strong><span>{fmtQty(p.qty)} u. · {p.docs} doc.{kind === "purchases" && p.lastUnitPriceHt ? ` · PU ${money(Math.round(p.lastUnitPriceHt))}` : ""}</span></div>
        </button>
      </li>)}
    </ul> : <ul className="psd-list">
      {docs.map((d) => <li key={d.piece} className="psd-row">
        <div className="psd-row-main">
          <strong>{d.piece} <em className="psd-badge">{d.typeLabel}</em></strong>
          <span>{fmtDate(d.docDate)} · <button className="psd-link" onClick={() => setPartyFilter(d.partyCode || d.partyName)}>{d.partyName || "—"}</button></span>
          {refs.length > 1 ? <span className="psd-muted">{[...d.refs].join(", ")}</span> : null}
          {d.supplierRef ? <span className="psd-muted">Réf. fournisseur : {d.supplierRef}</span> : null}
          {d.docRef ? <span className="psd-muted">Réf. pièce : {d.docRef}</span> : null}
        </div>
        <div className="psd-row-side"><strong>{money(Math.round(d.amountHt))}</strong><span>{fmtQty(d.qty)} u.{d.unitPriceHt ? ` × ${money(Math.round(d.unitPriceHt))}` : ""}</span></div>
      </li>)}
    </ul>}
  </div>;
}

// Une ligne par désignation (la référence à défaut) ; les désignations identiques sont cumulées.
const qtyByDesignation = (items) => [...items.reduce((map, r) => {
  const name = r.designation || r.ref;
  return map.set(name, (map.get(name) || 0) + toNum(r.qty));
}, new Map())].sort(([a], [b]) => a.localeCompare(b, "fr", { numeric: true }));

// Modale "Stock Sage" : répartition du stock par dépôt (toutes déclinaisons confondues).
function StockDepotsModal({ apiBase, refs, onClose }) {
  const [state, setState] = useState({ loading: true, error: "", data: null });
  const dialogRef = useRef(null);
  const refsKey = refs.join(",");
  useEffect(() => {
    const ctrl = new AbortController();
    let timedOut = false;
    // Sage injoignable : on ne laisse pas la modale tourner indéfiniment.
    const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, 15000);
    fetch(`${apiBase}/sage/product-stock-depots?${new URLSearchParams({ refs: refsKey })}`, { signal: ctrl.signal })
      .then(async (res) => {
        const json = await res.json().catch(() => ({}));
        if (!res.ok || !json.ok) throw new Error(json.message || `Erreur ${res.status}`);
        setState({ loading: false, error: "", data: json });
      })
      .catch((err) => {
        if (err.name === "AbortError" && !timedOut) return;
        setState({ loading: false, error: timedOut ? "Sage ne répond pas, réessayez dans un instant." : (err.message || "Chargement impossible."), data: null });
      })
      .finally(() => clearTimeout(timer));
    return () => { clearTimeout(timer); ctrl.abort(); };
  }, [apiBase, refsKey]);
  useEffect(() => {
    dialogRef.current?.focus();
    // Échap ferme la modale sans fermer le volet (capture + preventDefault).
    const onKey = (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); } };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);
  const depots = state.data?.depots || [];
  const total = toNum(state.data?.total);
  // Détail par référence seulement si plusieurs déclinaisons ont du stock.
  const multiRefs = new Set(depots.flatMap((d) => d.refs.map((r) => r.ref))).size > 1;
  return <div className="psd-modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div ref={dialogRef} tabIndex={-1} className="psd-modal" role="dialog" aria-modal="true" aria-labelledby="psd-depots-title">
      <header>
        <h3 id="psd-depots-title"><i className="fa-solid fa-warehouse" /> Stock Sage par dépôt</h3>
        <button className="psd-icon-btn" onClick={onClose} aria-label="Fermer" title="Fermer (Échap)"><i className="fa-solid fa-xmark" /></button>
      </header>
      {state.loading && <p className="psd-muted" role="status">Lecture du stock Sage…</p>}
      {state.error && <p className="psd-error" role="alert">{state.error}</p>}
      {!state.loading && !state.error && !depots.length && <p className="psd-muted">Aucun stock dans les dépôts Sage.</p>}
      {depots.length > 0 && <ul className="psd-list psd-depots">
        {depots.map((d) => <li key={d.code} className={`psd-row${d.qty <= 0 ? " psd-row-out" : ""}`}>
          <div className="psd-row-main">
            <strong>{d.label}{d.code && d.label !== `Dépôt ${d.code}` ? ` (${d.code})` : ""}</strong>
            {d.reserved || d.ordered ? <span>{[d.reserved ? `réservé ${fmtQty(d.reserved)}` : "", d.ordered ? `en commande ${fmtQty(d.ordered)}` : ""].filter(Boolean).join(" · ")}</span> : null}
            {multiRefs && qtyByDesignation(d.refs).map(([name, qty]) => <span key={name} className="psd-muted">{name} : {fmtQty(qty)}</span>)}
          </div>
          <div className="psd-row-side"><strong>{fmtQty(d.qty)}</strong><span>{total > 0 && d.qty > 0 ? `${Math.round((d.qty / total) * 100)} %` : ""}</span></div>
        </li>)}
      </ul>}
      {depots.length > 0 && <div className="psd-depots-total"><span>Total</span><strong>{fmtQty(total)}</strong></div>}
    </div>
  </div>;
}

export default function ProductSheetDrawer({ product, onClose, closeOnEscape = true, fullOpen = false, onOpenFull, onCloseFull, apiBase, money, status = null, unitCostHt = 0, marginLabel = "" }) {
  const [tab, setTab] = useState("info");
  const [copied, setCopied] = useState(false);
  const [depotsOpen, setDepotsOpen] = useState(false);
  const closeDepots = useCallback(() => setDepotsOpen(false), []);
  const panelRef = useRef(null);
  const refs = useMemo(() => collectProductRefs(product), [product]);
  const ref = product?.displayRef || product?.ref || "—";
  const image = product?.imageProxyUrl || product?.imageUrl || "";

  // Le parent remonte le composant (key) à chaque changement de produit : l'onglet repart sur "Fiche".
  useEffect(() => { panelRef.current?.focus(); }, []);
  useEffect(() => {
    if (!closeOnEscape) return undefined;
    const onKey = (e) => { if (e.key === "Escape" && !e.defaultPrevented) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, closeOnEscape]);

  const copyRef = useCallback(() => {
    navigator.clipboard?.writeText(ref).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1200); }).catch(() => {});
  }, [ref]);

  const stockSage = toNum(product?.stockSage ?? product?.stock);
  const stockPresta = toNum(product?.stockPresta);
  const price = toNum(product?.priceShop || product?.priceSageTtc || product?.priceTTC);
  // Déclinaisons PrestaShop (prix TTC + stock), triées par prix croissant.
  const variations = useMemo(() => (Array.isArray(product?.variations) ? product.variations : [])
    .slice().sort((a, b) => toNum(a.priceTtc) - toNum(b.priceTtc)), [product]);
  const facts = [
    ["Fournisseur", product?.supplier || "—"],
    ["Réf. fournisseur", product?.supplierRef || "—"],
    ["Catégorie Sage", product?.categorySage || product?.category || "—"],
    ["Catégorie boutique", product?.categoryPresta || "—"],
    ["Dimensions", product?.dimensions || product?.dimensionsSage || "—"],
    ["1re arrivée", fmtDate(String(product?.firstArrivalAt || "").slice(0, 10))],
    ["Dernière arrivée", fmtDate(String(product?.lastArrivalAt || "").slice(0, 10))],
    ...(variations.length ? [] : [["Déclinaisons", refs.length > 1 ? refs.join(", ") : "—"]]),
  ];

  return <aside ref={panelRef} tabIndex={-1} className="psd" role="complementary" aria-label={`Fiche produit ${ref}`}>
    <header className="psd-head">
      <div className="psd-thumb"><Picture key={image} src={image} alt={product?.name || ref} /></div>
      <div className="psd-title">
        <h2 title={product?.name}>{product?.name || "Produit"}</h2>
        <div className="psd-title-meta">
          <button className="psd-ref" onClick={copyRef} title="Copier la référence">{ref} <i className={`fa-solid ${copied ? "fa-check" : "fa-copy"}`} /></button>
          {status && <span className="psd-status" style={{ color: status.c, background: `${status.c}18` }}>{status.label}</span>}
        </div>
      </div>
      <button className="psd-icon-btn psd-close" onClick={onClose} aria-label="Fermer la fiche" title="Fermer (Échap)"><i className="fa-solid fa-xmark" /></button>
    </header>
    <nav className="psd-tabs" role="tablist" aria-label="Sections de la fiche">
      {[["info", "Fiche", "fa-circle-info"], ["sales", "Ventes", "fa-cart-shopping"], ["purchases", "Achats", "fa-truck"]].map(([id, label, icon]) =>
        <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)}><i className={`fa-solid ${icon}`} /> {label}</button>)}
    </nav>
    <div className="psd-body">
      {tab === "info" && <div className="psd-info">
        {image ? <div className="psd-photo"><Picture key={image} src={image} alt={product?.name || ref} /></div> : null}
        <div className="psd-kpis">
          <div><span>Prix TTC</span><strong>{price ? money(price) : "—"}</strong></div>
          <div><span>CMUP</span><strong>{unitCostHt > 0 ? money(Math.round(unitCostHt)) : "—"}</strong></div>
          <div><span>Marge</span><strong>{marginLabel || "—"}</strong></div>
          <button className="psd-kpi-btn" onClick={() => setDepotsOpen(true)} disabled={!refs.length} title="Voir le stock par dépôt">
            <span>Stock Sage <i className="fa-solid fa-warehouse" /></span><strong>{fmtQty(stockSage)}</strong>
          </button>
          <div><span>Stock boutique</span><strong>{product?.presta ? fmtQty(stockPresta) : "—"}</strong></div>
          <div><span>Ventes 12 m</span><strong>{fmtQty(toNum(product?.salesSage) + toNum(product?.salesPresta))}</strong></div>
        </div>
        <dl className="psd-facts">{facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
        {variations.length > 0 && <section className="psd-variations" aria-label="Déclinaisons">
          <h3>Déclinaisons <span>{variations.length}</span></h3>
          <ul className="psd-list">
            {variations.map((v) => {
              const stockSageV = toNum(v.stockSage);
              const stockShopV = toNum(v.stockPresta);
              return <li key={v.id || v.ref} className={`psd-row${stockSageV <= 0 && stockShopV <= 0 ? " psd-row-out" : ""}`}>
                <div className="psd-row-main">
                  <strong>{v.label || v.ref || "—"}{v.isDefault ? <em className="psd-badge">Défaut</em> : null}</strong>
                  <span>{v.ref || "—"}</span>
                </div>
                <div className="psd-row-side">
                  <strong>{toNum(v.priceTtc) ? money(toNum(v.priceTtc)) : "—"}</strong>
                  <span>Sage {fmtQty(stockSageV)} · Boutique {fmtQty(stockShopV)}</span>
                </div>
              </li>;
            })}
          </ul>
        </section>}
        <div className="psd-shortcuts">
          <button onClick={() => setTab("sales")}><i className="fa-solid fa-cart-shopping" /> Documents de vente</button>
          <button onClick={() => setTab("purchases")}><i className="fa-solid fa-truck" /> Achats par fournisseur</button>
        </div>
      </div>}
      {/* Les onglets restent montés pour conserver filtres et données lors des allers-retours. */}
      <div hidden={tab !== "sales"}><DocumentsTab key={`s-${refs.join()}`} apiBase={apiBase} refs={refs} kind="sales" money={money} active={tab === "sales"} /></div>
      <div hidden={tab !== "purchases"}><DocumentsTab key={`p-${refs.join()}`} apiBase={apiBase} refs={refs} kind="purchases" money={money} active={tab === "purchases"} /></div>
    </div>
    <footer className="psd-foot">
      {fullOpen
        ? <button className="primary" onClick={onCloseFull}><i className="fa-solid fa-down-left-and-up-right-to-center" /> Réduire</button>
        : <button className="primary" onClick={onOpenFull}><i className="fa-solid fa-up-right-and-down-left-from-center" /> Fiche complète</button>}
      <button disabled={!product?.productUrl} onClick={() => window.open(product.productUrl, "_blank", "noopener,noreferrer")}><i className="fa-solid fa-store" /> Boutique</button>
    </footer>
    {depotsOpen && <StockDepotsModal apiBase={apiBase} refs={refs} onClose={closeDepots} />}
  </aside>;
}

// Bouton flottant affiché au survol de toute référence (ou désignation) produit reconnue à l'écran,
// pour ouvrir la fiche sans que chaque module ait à le prévoir.
const SKIP_SELECTOR = "input, textarea, select, [contenteditable=true], .psd-launcher";
export function ProductRefHoverLauncher({ resolve, onOpen }) {
  const [hit, setHit] = useState(null);
  const hideTimer = useRef(null);
  const resolveRef = useRef(resolve);
  useEffect(() => { resolveRef.current = resolve; }, [resolve]);

  useEffect(() => {
    const cancelHide = () => { clearTimeout(hideTimer.current); };
    const scheduleHide = () => { cancelHide(); hideTimer.current = setTimeout(() => setHit(null), 280); };
    const findTarget = (start) => {
      let el = start;
      for (let depth = 0; el && depth < 3; depth += 1, el = el.parentElement) {
        if (!(el instanceof HTMLElement) || el.closest(SKIP_SELECTOR)) return null;
        const explicit = el.dataset?.productRef || el.dataset?.productId;
        if (explicit) {
          const product = resolveRef.current(explicit, { explicit: true });
          if (product) return { el, product };
        }
        if (el.childElementCount > 2) continue;
        const text = (el.textContent || "").trim();
        if (text.length < 3 || text.length > 90) continue;
        const product = resolveRef.current(text);
        if (product) return { el, product };
      }
      return null;
    };
    const onOver = (e) => {
      if (e.target?.closest?.(".psd-launcher")) { cancelHide(); return; }
      const found = findTarget(e.target);
      if (!found) { scheduleHide(); return; }
      cancelHide();
      const r = found.el.getBoundingClientRect();
      setHit((prev) => (prev?.el === found.el ? prev : { el: found.el, product: found.product, top: r.top + r.height / 2, left: Math.min(window.innerWidth - 34, r.right + 4) }));
    };
    const onScroll = () => setHit(null);
    document.addEventListener("mouseover", onOver, true);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      cancelHide();
      document.removeEventListener("mouseover", onOver, true);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, []);

  if (!hit) return null;
  return <button
    className="psd-launcher"
    style={{ top: hit.top, left: hit.left }}
    onMouseDown={(e) => e.preventDefault()}
    onClick={(e) => { e.stopPropagation(); onOpen(hit.product); setHit(null); }}
    title={`Ouvrir la fiche ${hit.product?.displayRef || hit.product?.ref || ""}`}
    aria-label="Ouvrir la fiche produit"
  ><i className="fa-solid fa-id-card" /></button>;
}
