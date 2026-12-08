// Liste « Clients pro » sur téléphone (fenêtre B2B des Ventes) : titre, recherche, une carte par client.
// Plein écran entre la barre du haut (44 px) et la barre du bas (66 px), un seul défilement au doigt.
// Données déjà chargées par SalesModule (top clients pro, recherche client, dernières pièces). Lecture seule.

const INK = "#231f20";
const BG = "#f4f3ef";
const LINE = "#e6e2da";
const MUTED = "#77706a";
const SERIF = "Arvo, 'Lubalin Graph', Georgia, serif";

const css = `
.pcl{position:fixed;left:0;right:0;top:calc(44px + env(safe-area-inset-top));bottom:calc(66px + env(safe-area-inset-bottom));z-index:952;background:${BG};color:${INK};overflow:hidden;font-family:Jost,'Futura PT',system-ui,sans-serif}
.pcl button{font-family:inherit;color:inherit;-webkit-tap-highlight-color:transparent}
.pcl-scroll{height:100%;overflow-y:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;padding:14px 14px 22px;box-sizing:border-box}
.pcl-top{display:flex;align-items:center;justify-content:space-between;margin-bottom:6px}
.pcl-top .back{background:none;border:none;color:${MUTED};font-size:14px;padding:6px 0;cursor:pointer}
.pcl-x{width:38px;height:38px;border-radius:12px;background:#fff;border:1px solid ${LINE};font-size:14px;cursor:pointer}
.pcl h2{font-family:${SERIF};font-size:30px;line-height:1.1;margin:4px 0 4px}
.pcl-sub{font-size:13px;color:${MUTED};margin-bottom:14px}
.pcl-search{position:relative;margin-bottom:14px}
.pcl-search input{width:100%;box-sizing:border-box;border:1px solid ${LINE};background:#fff;border-radius:16px;padding:15px 44px 15px 16px;font-size:16px;color:${INK};outline:none;font-family:inherit}
.pcl-search input:focus{border-color:#cfc6b8}
.pcl-search button{position:absolute;right:8px;top:50%;transform:translateY(-50%);border:none;background:transparent;font-size:16px;color:${MUTED};padding:8px;cursor:pointer}
.pcl-kpi{display:flex;gap:14px;font-size:12px;color:${MUTED};margin:-4px 2px 12px;flex-wrap:wrap}
.pcl-kpi b{color:${INK}}
.pcl-sec{font-size:12px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:${MUTED};margin:18px 2px 10px}
.pcl-card{display:flex;align-items:center;gap:14px;width:100%;background:#fff;border:1px solid ${LINE};border-radius:20px;padding:14px;margin-bottom:10px;text-align:left;cursor:pointer;box-sizing:border-box}
.pcl-ini{width:46px;height:46px;border-radius:14px;background:#ecebe5;border:1px solid ${LINE};display:grid;place-items:center;font-family:${SERIF};font-size:18px;font-weight:700;flex:0 0 auto}
.pcl-card .m{flex:1;min-width:0}
.pcl-card .m b{display:block;font-size:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pcl-card .m span{display:block;font-size:12px;color:${MUTED};margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pcl-card .r{text-align:right;white-space:nowrap;font-size:13px;font-weight:700}
.pcl-card .r span{display:block;font-size:10.5px;color:${MUTED};font-weight:500}
.pcl-chev{color:#9a928a;font-size:20px}
.pcl-ref{background:none;border:none;padding:0;color:#1f6fd1;font:inherit;cursor:pointer;text-decoration:underline;text-underline-offset:2px}
.pcl-empty{font-size:13px;color:${MUTED};padding:10px 4px}
.pcl-err{font-size:12.5px;color:#b42318;padding:10px 4px}
`;

export default function ProClientsMobileList({
  rangeLabel = "", totals = {}, topClients = [], search = {}, onSearch, onClearSearch,
  docs = [], onOpenClient, onOpenPiece, onOpenRef, onClose,
  money, fmtUnits, fmtDateTime, mojibakeFix, parseNum,
}) {
  const q = String(search.q || "");
  const searching = q.trim().length >= 2;
  const clients = searching ? (search.results || []) : topClients;

  const card = (c, i) => {
    const name = mojibakeFix(String(c.customerName || c.customerCode || "Client pro"));
    const amount = parseNum(c.amountHt);
    const sub = searching
      ? [c.customerCode, c.isPro ? "Client professionnel" : "Client", c.city && mojibakeFix(String(c.city))].filter(Boolean).join(" · ")
      : `${c.customerCode || "—"} · ${Math.round(parseNum(c.docs))} pièce(s)`;
    return (
      <button key={`${c.customerCode}-${i}`} type="button" className="pcl-card" onClick={() => onOpenClient?.(c)}>
        <span className="pcl-ini">{name.trim().charAt(0).toUpperCase() || "C"}</span>
        <span className="m"><b>{name}</b><span>{sub}</span></span>
        {!searching && amount > 0 && <span className="r">{money(amount)}<span>CA HT</span></span>}
        <span className="pcl-chev">›</span>
      </button>
    );
  };

  return (
    <div className="pcl" role="dialog" aria-label="Clients pro">
      <style>{css}</style>
      <div className="pcl-scroll">
        <div className="pcl-top">
          <button type="button" className="back" onClick={onClose}>‹ Ventes</button>
          <button type="button" className="pcl-x" onClick={onClose} aria-label="Fermer">✕</button>
        </div>
        <h2>Clients pro</h2>
        <div className="pcl-sub">Retrouvez une fiche client{rangeLabel ? ` · ${rangeLabel}` : ""}</div>
        <div className="pcl-search">
          <input value={q} onChange={(e) => onSearch?.(e.target.value)} placeholder="Nom ou numéro client..." inputMode="search" enterKeyHint="search" />
          {q && <button type="button" onClick={onClearSearch} aria-label="Effacer">✕</button>}
        </div>
        {!searching && (
          <div className="pcl-kpi">
            <span>CA pro <b>{money(parseNum(totals.amountHt))}</b></span>
            <span><b>{Math.round(parseNum(totals.docs))}</b> pièces</span>
            <span><b>{fmtUnits(parseNum(totals.qty))}</b></span>
          </div>
        )}

        {searching && search.loading && <p className="pcl-empty">Recherche…</p>}
        {searching && search.error && <p className="pcl-err">{search.error}</p>}
        {clients.map(card)}
        {!clients.length && !(searching && (search.loading || search.error)) && (
          <p className="pcl-empty">{searching ? "Aucun client trouvé." : "Aucun client professionnel sur la période."}</p>
        )}

        {!searching && docs.length > 0 && (
          <>
            <div className="pcl-sec">Dernières pièces</div>
            {docs.map((r, i) => {
              const ref = String(r.customerRef || r.docRef || "").trim();
              return (
                <div key={`${r.docId}-${i}`} role="button" tabIndex={0} className="pcl-card" onClick={() => onOpenPiece?.(r)}>
                  <span className="m">
                    <b>{String(r.docId || "—")} · {mojibakeFix(String(r.customerName || r.customerCode || "Client pro"))}</b>
                    <span>
                      {fmtDateTime(r.date)}
                      {ref ? <> · <button type="button" className="pcl-ref" onClick={(e) => { e.stopPropagation(); onOpenRef?.({ customerRef: ref, customerCode: r.customerCode }); }}>{ref}</button></> : null}
                    </span>
                  </span>
                  <span className="r">{money(parseNum(r.amountHt))}<span>{Math.round(parseNum(r.qty))} u.</span></span>
                  <span className="pcl-chev">›</span>
                </div>
              );
            })}
          </>
        )}
      </div>
    </div>
  );
}
