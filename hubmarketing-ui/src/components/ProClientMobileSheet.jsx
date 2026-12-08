import { useMemo, useRef, useState } from "react";

// Fiche client pro sur téléphone (maquette « La fiche client. Au bout du doigt. »).
// Plein écran entre la barre du haut (44 px) et la barre du bas (66 px) : un seul défilement au doigt,
// onglets Documents · Références · Articles accrochés en haut, détails dans une feuille qui monte du bas.
// Données déjà chargées par SalesModule : documents Sage 36 mois (docs), pièces de la période (pieces),
// regroupement par référence client (refGroups) et totaux. Rien n'est écrit dans Sage.

const INK = "#231f20";
const YELLOW = "#FBBA00";
const BG = "#f1efea";
const LINE = "#e7e3dc";
const MUTED = "#77706a";
const TILE = "#efebe3";
const SERIF = "Arvo, 'Lubalin Graph', Georgia, serif";

const KIND_LABEL = { devis: "Devis", bc: "Commande", facture: "Facture", livraison: "Livraison", retour: "Retour" };
const DOC_FILTERS = [["all", "Tous"], ["facture", "Factures"], ["devis", "Devis"], ["bc", "Commandes"]];

const DocIcon = () => (
  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="#7d7466" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5M9 13h6M9 17h6" />
  </svg>
);

const css = `
.pcm{position:fixed;left:0;right:0;top:calc(44px + env(safe-area-inset-top));bottom:calc(66px + env(safe-area-inset-bottom));z-index:953;background:${BG};color:${INK};display:flex;flex-direction:column;overflow:hidden;font-family:Jost,'Futura PT',system-ui,sans-serif}
.pcm button{font-family:inherit;color:inherit;-webkit-tap-highlight-color:transparent}
.pcm-scroll{flex:1;min-height:0;overflow-y:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;padding:12px 14px 18px}
.pcm-crumb{display:flex;align-items:center;gap:8px;margin-bottom:12px}
.pcm-crumb .back{background:none;border:none;color:${MUTED};font-size:14px;padding:8px 0;cursor:pointer;margin-right:auto}
.pcm-sq{min-width:40px;height:40px;border-radius:12px;background:#fff;border:1px solid ${LINE};font-size:12px;font-weight:700;cursor:pointer;padding:0 10px}
.pcm-sq:disabled{opacity:.5}
.pcm-ident{display:flex;align-items:center;gap:12px;margin-bottom:14px}
.pcm-initial{width:48px;height:48px;border-radius:12px;background:${TILE};border:1px solid ${LINE};display:grid;place-items:center;font-family:${SERIF};font-size:18px;font-weight:700;flex:0 0 auto}
.pcm-ident h2{font-family:${SERIF};font-size:24px;margin:0;line-height:1.08;word-break:break-word}
.pcm-ident span{font-size:12.5px;color:${MUTED}}
.pcm-hero{background:${INK};color:#fff;border-radius:18px;padding:16px 18px 12px;margin-bottom:10px}
.pcm-hero small{font-size:10.5px;letter-spacing:1.4px;text-transform:uppercase;opacity:.7;font-weight:600}
.pcm-hero .big{font-size:30px;font-weight:700;margin:8px 0 12px;letter-spacing:-.3px}
.pcm-hero .foot{display:flex;justify-content:space-between;border-top:1px solid #ffffff22;padding-top:10px;font-size:11.5px;opacity:.75}
.pcm-stats{display:grid;grid-template-columns:repeat(3,1fr);background:#fff;border:1px solid ${LINE};border-radius:16px;margin-bottom:14px}
.pcm-stats div{text-align:center;padding:11px 4px;min-width:0}
.pcm-stats div+div{border-left:1px solid ${LINE}}
.pcm-stats b{display:block;font-size:18px}
.pcm-stats span{font-size:11px;color:${MUTED}}
.pcm-tabs{display:flex;border-bottom:1px solid ${LINE};margin:0 -14px 14px;padding:4px 12px 0;position:sticky;top:-12px;background:${BG};z-index:2}
.pcm-tabs button{flex:1;background:none;border:none;padding:11px 0 12px;font-size:14px;font-weight:600;color:${MUTED};cursor:pointer;border-bottom:3px solid transparent;margin-bottom:-1px}
.pcm-tabs button.on{color:${INK};border-bottom-color:${YELLOW}}
.pcm-sec{display:flex;align-items:baseline;justify-content:space-between;margin:2px 2px 10px}
.pcm-sec h3{font-size:18px;margin:0}
.pcm-sec span{font-size:12px;color:${MUTED}}
.pcm-chips{display:flex;gap:6px;overflow-x:auto;scrollbar-width:none;margin:0 -14px 10px;padding:0 14px}
.pcm-chip{flex:0 0 auto;border:1px solid ${LINE};background:#fff;border-radius:999px;padding:7px 13px;font-size:12.5px;font-weight:600;cursor:pointer}
.pcm-chip.on{background:${INK};border-color:${INK};color:#fff}
.pcm-row{display:flex;align-items:center;gap:11px;width:100%;background:#fff;border:1px solid ${LINE};border-radius:16px;padding:11px 10px 11px 11px;margin-bottom:8px;text-align:left;cursor:pointer}
.pcm-ico{width:38px;height:38px;border-radius:10px;background:${TILE};display:grid;place-items:center;flex:0 0 auto}
.pcm-row .m{flex:1;min-width:0}
.pcm-row .m b{display:block;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pcm-row .m span{display:block;font-size:11.5px;color:${MUTED};white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pcm-row .r{text-align:right;white-space:nowrap}
.pcm-row .r b{display:block;font-size:14px}
.pcm-row .r span{font-size:10.5px;color:${MUTED}}
.pcm-chev{color:#b5ada2;font-size:18px}
.pcm-total{display:flex;justify-content:space-between;font-size:12.5px;color:${MUTED};padding:6px 4px 0}
.pcm-total b{color:${INK}}
.pcm-more{display:block;width:100%;border:1px dashed #cfc8bc;background:transparent;border-radius:14px;padding:11px;font-weight:600;color:${MUTED};cursor:pointer;margin-top:2px}
.pcm-empty{font-size:13px;color:${MUTED};padding:14px 4px}
.pcm-line{display:flex;align-items:center;gap:10px;background:#fff;border:1px solid ${LINE};border-radius:14px;padding:9px 11px;margin-bottom:7px}
.pcm-line .m{flex:1;min-width:0}
.pcm-line .m b{display:block;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pcm-line .m span{font-size:11px;color:${MUTED};font-family:ui-monospace,Consolas,monospace}
.pcm-line .q{text-align:right;font-size:13px;font-weight:700;white-space:nowrap}
.pcm-line .q span{display:block;font-size:10.5px;color:${MUTED};font-weight:500}
.pcm-veil{position:absolute;inset:0;background:#231f2055;opacity:0;pointer-events:none;transition:opacity .2s;z-index:5}
.pcm-veil.on{opacity:1;pointer-events:auto}
.pcm-sheet{position:absolute;left:0;right:0;bottom:0;max-height:88%;background:#f7f5f0;border-radius:24px 24px 0 0;z-index:6;transform:translateY(105%);transition:transform .25s cubic-bezier(.2,.8,.2,1);display:flex;flex-direction:column;box-shadow:0 -10px 30px -18px #0007}
.pcm-sheet.on{transform:none}
.pcm-grab{padding:10px 0 4px;display:grid;place-items:center;touch-action:none}
.pcm-grab i{width:40px;height:5px;border-radius:3px;background:#d3ccc1}
.pcm-sh-head{display:flex;align-items:center;gap:10px;padding:6px 18px 4px;touch-action:none}
.pcm-sh-head h3{font-size:20px;margin:0;flex:1;min-width:0;word-break:break-word}
.pcm-sh-body{overflow-y:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;padding:4px 18px 18px}
.pcm-tag{display:inline-block;background:#fbe9b0;border-radius:6px;padding:4px 8px;font-size:11px;font-weight:600;margin:4px 0 8px}
.pcm-kv{display:flex;justify-content:space-between;gap:12px;padding:13px 0;border-bottom:1px solid ${LINE};font-size:13.5px}
.pcm-kv span{color:${MUTED}}
.pcm-kv b{text-align:right}
.pcm-amount{background:${INK};color:#fff;border-radius:16px;padding:14px 16px;margin:14px 0 12px}
.pcm-amount small{font-size:10.5px;letter-spacing:1.4px;text-transform:uppercase;opacity:.7}
.pcm-amount b{display:block;font-size:26px;margin-top:4px}
.pcm-cta{display:block;width:100%;border:none;background:${YELLOW};color:${INK};border-radius:14px;padding:14px;font-weight:700;font-size:14px;cursor:pointer;margin:0 0 12px}
.pcm-gstats{display:grid;grid-template-columns:repeat(3,1fr);background:#fff;border:1px solid ${LINE};border-radius:14px;margin:6px 0 12px}
.pcm-gstats div{text-align:center;padding:9px 4px}
.pcm-gstats div+div{border-left:1px solid ${LINE}}
.pcm-gstats b{display:block;font-size:15px}
.pcm-gstats span{font-size:10.5px;color:${MUTED}}
.pcm-pc{background:#fff;border:1px solid ${LINE};border-radius:16px;margin-bottom:10px;overflow:hidden}
.pcm-pc-head{display:flex;align-items:center;gap:10px;width:100%;background:${TILE};border:none;border-bottom:1px solid ${LINE};padding:10px 12px;text-align:left;cursor:pointer}
.pcm-pc-head .m{flex:1;min-width:0}
.pcm-pc-head .m b{display:block;font-size:14px;font-family:ui-monospace,Consolas,monospace}
.pcm-pc-head .m span{font-size:11px;color:${MUTED}}
.pcm-pc-head .r{text-align:right;white-space:nowrap;font-weight:700;font-size:14px}
.pcm-pc-line{display:flex;align-items:center;gap:10px;padding:9px 12px}
.pcm-pc-line+.pcm-pc-line{border-top:1px solid ${LINE}}
.pcm-pc-line .m{flex:1;min-width:0}
.pcm-pc-line .m b{display:block;font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pcm-pc-line .m span{font-size:10.5px;color:${MUTED};font-family:ui-monospace,Consolas,monospace}
.pcm-pc-line .q{text-align:right;font-size:12.5px;font-weight:700;white-space:nowrap}
.pcm-pc-line .q span{display:block;font-size:10px;color:${MUTED};font-weight:500}
.pcm-err{font-size:12px;color:#b42318;background:#fdecea;border:1px solid #f5c2bd;border-radius:10px;padding:8px 10px;margin-bottom:10px}
`;

const refOf = (doc) => String(doc?.customerRef || doc?.docRef || "").trim();
const sameRef = (a, b) => a.replace(/\s+/g, "").toUpperCase() === b.replace(/\s+/g, "").toUpperCase();

export default function ProClientMobileSheet({
  client, totals, docs = [], docsMonths = 36, docsLoading = false, docsError = "", pieces = [], refGroups = [],
  exportState = {}, onClose, onPdf, onXlsx, onOpenPiece,
  money, fmtUnits, fmtDateTime, mojibakeFix, parseNum,
}) {
  const [tab, setTab] = useState("docs");
  const [filter, setFilter] = useState("all");
  const [showAll, setShowAll] = useState(false);
  const [detail, setDetail] = useState(null); // { kind: "doc", doc } | { kind: "ref", group }
  const scrollRef = useRef(null);
  const tabsRef = useRef(null);
  const sheetRef = useRef(null);
  const drag = useRef(null);

  const name = mojibakeFix(String(client?.customerName || "Client pro"));
  const code = String(client?.customerCode || "N/A");
  const amount = parseNum(totals?.amountHt);
  const docCount = Math.round(parseNum(totals?.docs));
  const basket = docCount > 0 ? amount / docCount : 0;

  const counts = useMemo(() => {
    const c = { all: docs.length };
    docs.forEach((d) => { c[d?.docKind] = (c[d?.docKind] || 0) + 1; });
    return c;
  }, [docs]);
  const shownDocs = useMemo(() => docs.filter((d) => filter === "all" || d?.docKind === filter), [docs, filter]);
  const visibleDocs = showAll ? shownDocs : shownDocs.slice(0, 20);
  const shownTotal = shownDocs.reduce((s, d) => s + parseNum(d?.amountHt), 0);

  // Articles achetés sur la période : cumul des lignes de toutes les pièces.
  const articles = useMemo(() => {
    const byRef = new Map();
    pieces.forEach((p) => (Array.isArray(p?.lines) ? p.lines : []).forEach((l) => {
      const ref = String(l?.ref || "").trim().toUpperCase();
      if (!ref) return;
      const cur = byRef.get(ref) || { ref, name: "", qty: 0, amountHt: 0, docs: new Set() };
      if (!cur.name && l?.name) cur.name = String(l.name);
      cur.qty += parseNum(l?.qty);
      cur.amountHt += parseNum(l?.amountHt);
      if (p?.docId) cur.docs.add(String(p.docId));
      byRef.set(ref, cur);
    }));
    return [...byRef.values()].sort((a, b) => b.qty - a.qty || b.amountHt - a.amountHt);
  }, [pieces, parseNum]);

  const kindLabel = (d) => d?.docTypeLabel || KIND_LABEL[d?.docKind] || "Document";
  const lineCount = (d) => Math.round(parseNum(d?.refsCount || (Array.isArray(d?.lines) ? d.lines.length : 0)));

  const goTab = (t) => {
    setTab(t);
    const sc = scrollRef.current, tb = tabsRef.current;
    if (sc && tb && sc.scrollTop > tb.offsetTop - 12) sc.scrollTop = tb.offsetTop - 12;
  };
  const closeDetail = () => {
    if (sheetRef.current) { sheetRef.current.style.transition = ""; sheetRef.current.style.transform = ""; }
    setDetail(null);
  };
  // Feuille du bas : glisser vers le bas depuis la poignée ou l'en-tête pour la fermer.
  const dragStart = (e) => {
    if (e.target.closest("button")) return;
    drag.current = { y: e.clientY, dy: 0 };
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* pointeur déjà relâché */ }
    if (sheetRef.current) sheetRef.current.style.transition = "none";
  };
  const dragMove = (e) => {
    if (!drag.current || !sheetRef.current) return;
    drag.current.dy = Math.max(0, e.clientY - drag.current.y);
    sheetRef.current.style.transform = `translateY(${drag.current.dy}px)`;
  };
  const dragEnd = () => {
    const d = drag.current; drag.current = null;
    if (!d || !sheetRef.current) return;
    sheetRef.current.style.transition = "";
    if (d.dy > 90) closeDetail(); else sheetRef.current.style.transform = "";
  };

  const lineRow = (l, i, key, cls = "pcm-line") => {
    const q = parseNum(l?.qty);
    return (
      <div key={`${key}-${l?.ref || "l"}-${i}`} className={cls}>
        <div className="m"><b>{mojibakeFix(String(l?.name || l?.ref || "—"))}</b><span>{String(l?.ref || "")}</span></div>
        <div className="q">× {fmtUnits(q).replace(/\s*u\.?$/, "")}{parseNum(l?.amountHt) ? <span>{money(parseNum(l.amountHt))}</span> : null}</div>
      </div>
    );
  };

  let sheetTitle = "";
  let sheetBody = null;
  if (detail?.kind === "doc") {
    const d = detail.doc;
    const lines = Array.isArray(d?.lines) ? d.lines : [];
    sheetTitle = String(d?.docId || "Document");
    sheetBody = (
      <>
        <span className="pcm-tag">{kindLabel(d)}</span>
        <div className="pcm-kv"><span>Date</span><b>{fmtDateTime(d?.date)}</b></div>
        <div className="pcm-kv"><span>Référence client</span><b>{refOf(d) || "—"}</b></div>
        <div className="pcm-kv"><span>Articles</span><b>{lineCount(d)}{parseNum(d?.qty) ? ` · ${fmtUnits(parseNum(d.qty))}` : ""}</b></div>
        <div className="pcm-amount"><small>Montant HT</small><b>{money(parseNum(d?.amountHt))}</b></div>
        <button type="button" className="pcm-cta" onClick={() => onOpenPiece?.(d)}>Suivi complet de la pièce</button>
        {lines.map((l, i) => lineRow(l, i, d?.docId))}
        {!lines.length && <p className="pcm-empty">Aucune ligne détaillée pour ce document.</p>}
      </>
    );
  } else if (detail?.kind === "ref") {
    const g = detail.group;
    const key = String(g?.customerRef || "");
    const refPieces = pieces.filter((p) => (key ? sameRef(refOf(p), key) : !refOf(p)));
    sheetTitle = key || "Sans référence client";
    sheetBody = (
      <>
        <span className="pcm-tag">Référence client · {refPieces.length} pièce{refPieces.length > 1 ? "s" : ""}</span>
        <div className="pcm-gstats">
          <div><b>{Math.round(parseNum(g?.docs))}</b><span>Pièces</span></div>
          <div><b>{Math.round(parseNum(g?.distinctRefs))}</b><span>Réf. distinctes</span></div>
          <div><b>{fmtUnits(parseNum(g?.qty))}</b><span>Quantité</span></div>
        </div>
        <div className="pcm-amount" style={{ marginTop: 0 }}><small>CA HT de la référence</small><b>{money(parseNum(g?.amountHt))}</b></div>
        {refPieces.map((p, i) => {
          const lines = Array.isArray(p?.lines) ? p.lines : [];
          return (
            <div key={`${p?.docId || "p"}-${i}`} className="pcm-pc">
              <button type="button" className="pcm-pc-head" onClick={() => setDetail({ kind: "doc", doc: p })}>
                <span className="m"><b>{String(p?.docId || "—")}</b><span>{kindLabel(p)} · {fmtDateTime(p?.date)} · {lines.length || lineCount(p)} article(s)</span></span>
                <span className="r">{money(parseNum(p?.amountHt))}</span><span className="pcm-chev">›</span>
              </button>
              {lines.map((l, j) => lineRow(l, j, p?.docId, "pcm-pc-line"))}
              {!lines.length && <div className="pcm-pc-line"><div className="m"><span>Aucun contenu article détaillé.</span></div></div>}
            </div>
          );
        })}
        {!refPieces.length && <p className="pcm-empty">Aucune pièce sur la période pour cette référence.</p>}
      </>
    );
  }

  return (
    <div className="pcm" role="dialog" aria-label={`Fiche client ${name}`}>
      <style>{css}</style>
      <div className="pcm-scroll" ref={scrollRef}>
        <div className="pcm-crumb">
          <button type="button" className="back" onClick={onClose}>‹ Clients professionnels</button>
          <button type="button" className="pcm-sq" onClick={onPdf} disabled={exportState.pdfBusy}>{exportState.pdfBusy ? "…" : "PDF"}</button>
          <button type="button" className="pcm-sq" onClick={onXlsx} disabled={exportState.xlsxBusy}>{exportState.xlsxBusy ? "…" : "XLSX"}</button>
          <button type="button" className="pcm-sq" onClick={onClose} aria-label="Fermer">✕</button>
        </div>
        {exportState.error && <div className="pcm-err">{exportState.error}</div>}
        <div className="pcm-ident">
          <div className="pcm-initial">{name.trim().charAt(0).toUpperCase() || "C"}</div>
          <div><h2>{name}</h2><span>Client pro · {code}</span></div>
        </div>
        <div className="pcm-hero">
          <small>Chiffre d'affaires HT · période</small>
          <div className="big">{money(amount)}</div>
          <div className="foot"><span>Panier moyen {money(basket)}</span><span>{docCount} pièce{docCount > 1 ? "s" : ""}</span></div>
        </div>
        <div className="pcm-stats">
          <div><b>{docCount}</b><span>Pièces</span></div>
          <div><b>{fmtUnits(parseNum(totals?.articlesQty)).replace(/\s*u\.?$/, "")}</b><span>Articles achetés</span></div>
          <div><b>{Math.round(parseNum(totals?.distinctRefs))}</b><span>Références</span></div>
        </div>

        <nav className="pcm-tabs" ref={tabsRef}>
          {[["docs", "Documents"], ["refs", "Références"], ["arts", "Articles"]].map(([k, l]) => (
            <button key={k} type="button" className={tab === k ? "on" : ""} onClick={() => goTab(k)}>{l}</button>
          ))}
        </nav>

        {tab === "docs" && (
          <section>
            <div className="pcm-sec"><h3>Documents</h3><span>{docsMonths} derniers mois</span></div>
            <div className="pcm-chips">
              {DOC_FILTERS.map(([k, l]) => (
                <button key={k} type="button" className={`pcm-chip ${filter === k ? "on" : ""}`} onClick={() => { setFilter(k); setShowAll(false); }}>{l} {counts[k] || 0}</button>
              ))}
            </div>
            {docsError && <div className="pcm-err">{docsError}</div>}
            {docsLoading && <p className="pcm-empty">Chargement des documents Sage…</p>}
            {visibleDocs.map((d, i) => (
              <button key={`${d?.docType}-${d?.docId}-${i}`} type="button" className="pcm-row" onClick={() => setDetail({ kind: "doc", doc: d })}>
                <span className="pcm-ico"><DocIcon /></span>
                <span className="m"><b>{String(d?.docId || "—")}</b><span>{fmtDateTime(d?.date)} · {lineCount(d)} article(s){refOf(d) ? ` · ${refOf(d)}` : ""}</span></span>
                <span className="r"><b>{money(parseNum(d?.amountHt))}</b><span>{kindLabel(d)} · HT</span></span>
                <span className="pcm-chev">›</span>
              </button>
            ))}
            {!docsLoading && !docsError && !shownDocs.length && <p className="pcm-empty">Aucun document dans cette catégorie.</p>}
            {shownDocs.length > visibleDocs.length && (
              <button type="button" className="pcm-more" onClick={() => setShowAll(true)}>Afficher {shownDocs.length - visibleDocs.length} documents de plus</button>
            )}
            {shownDocs.length > 0 && <div className="pcm-total"><span>Total HT · {shownDocs.length} documents</span><b>{money(shownTotal)}</b></div>}
          </section>
        )}

        {tab === "refs" && (
          <section>
            <div className="pcm-sec"><h3>Références client</h3><span>{refGroups.length} groupe{refGroups.length > 1 ? "s" : ""}</span></div>
            {refGroups.map((g, i) => (
              <button key={`${g.key}-${i}`} type="button" className="pcm-row" onClick={() => setDetail({ kind: "ref", group: g })}>
                <span className="pcm-ico"><DocIcon /></span>
                <span className="m"><b>{g.customerRef || "Sans référence client"}</b><span>{Math.round(parseNum(g.docs))} pièce(s) · {Math.round(parseNum(g.distinctRefs))} réf. · {fmtUnits(parseNum(g.qty))}</span></span>
                <span className="r"><b>{money(parseNum(g.amountHt))}</b><span>CA HT</span></span>
                <span className="pcm-chev">›</span>
              </button>
            ))}
            {!refGroups.length && <p className="pcm-empty">Aucune référence client détectée pour ce client.</p>}
          </section>
        )}

        {tab === "arts" && (
          <section>
            <div className="pcm-sec"><h3>Articles achetés</h3><span>{articles.length} référence{articles.length > 1 ? "s" : ""}</span></div>
            {articles.slice(0, 200).map((a) => (
              <div key={a.ref} className="pcm-line" style={{ borderRadius: 16 }}>
                <div className="m"><b>{mojibakeFix(a.name || a.ref)}</b><span>{a.ref} · {a.docs.size} pièce(s)</span></div>
                <div className="q">{fmtUnits(a.qty)}<span>{money(a.amountHt)}</span></div>
              </div>
            ))}
            {!articles.length && <p className="pcm-empty">Aucun contenu article détaillé sur la période.</p>}
          </section>
        )}
      </div>

      <div className={`pcm-veil ${detail ? "on" : ""}`} onClick={closeDetail} aria-hidden="true" />
      <section ref={sheetRef} className={`pcm-sheet ${detail ? "on" : ""}`} aria-label="Détail">
        <div className="pcm-grab" onPointerDown={dragStart} onPointerMove={dragMove} onPointerUp={dragEnd} onPointerCancel={dragEnd}><i /></div>
        <div className="pcm-sh-head" onPointerDown={dragStart} onPointerMove={dragMove} onPointerUp={dragEnd} onPointerCancel={dragEnd}>
          <h3>{sheetTitle}</h3>
          <button type="button" className="pcm-sq" onClick={closeDetail} aria-label="Fermer le détail">✕</button>
        </div>
        <div className="pcm-sh-body">{sheetBody}</div>
      </section>
    </div>
  );
}
