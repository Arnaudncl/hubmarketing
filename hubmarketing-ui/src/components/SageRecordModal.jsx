import { useEffect, useState } from "react";

// Fenêtre "document Sage" / "fiche client" ouverte depuis la recherche globale.
// record = { kind: "document", piece, domain, docType } | { kind: "client", code }
// La navigation reste interne (client -> document -> client) avec un bouton Retour.

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const fmtDate = (iso) => {
  if (!iso) return "—";
  const [y, m, d] = String(iso).split("-");
  return d && m && y ? `${d}/${m}/${y}` : iso;
};
const fmtQty = (n) => num(n).toLocaleString("fr-FR", { maximumFractionDigits: 2 });

function useSageRecord(apiBase, record) {
  const [state, setState] = useState({ key: "", loading: true, error: "", data: null });
  const key = record ? JSON.stringify(record) : "";
  useEffect(() => {
    if (!record) return undefined;
    const ctrl = new AbortController();
    const url = record.kind === "client"
      ? `${apiBase}/sage/client?code=${encodeURIComponent(record.code)}`
      : `${apiBase}/sage/document?${new URLSearchParams({ piece: record.piece, domain: String(record.domain), type: String(record.docType) })}`;
    fetch(url, { signal: ctrl.signal })
      .then(async (res) => {
        const json = await res.json().catch(() => ({}));
        if (!res.ok || !json.ok) throw new Error(json.message || `Erreur ${res.status}`);
        setState({ key, loading: false, error: "", data: json });
      })
      .catch((err) => {
        if (err.name === "AbortError") return;
        setState({ key, loading: false, error: err.message || "Chargement impossible.", data: null });
      });
    return () => ctrl.abort();
  }, [apiBase, key]); // eslint-disable-line react-hooks/exhaustive-deps
  return state.key === key ? state : { loading: true, error: "", data: null };
}

const card = { background: "#fff", borderRadius: 16, border: "1px solid rgba(226,232,240,.9)", boxShadow: "0 1px 2px rgba(15,23,42,.05)" };
const pill = (bg, color, border) => ({ display: "inline-flex", alignItems: "center", gap: 6, background: bg, color, border: `1px solid ${border}`, fontSize: 11, fontWeight: 700, padding: "3px 10px", borderRadius: 999 });
const th = { padding: "10px 12px", textAlign: "left", color: "#64748b", fontWeight: 700, fontSize: 10, textTransform: "uppercase", letterSpacing: 0.8, borderBottom: "1px solid #e2e8f0", whiteSpace: "nowrap", background: "#f8fafc" };
const td = { padding: "10px 12px", borderBottom: "1px solid #f1f5f9", fontSize: 12.5, color: "#0f172a" };
const linkBtn = { border: "none", background: "none", padding: 0, cursor: "pointer", color: "#4338ca", fontWeight: 700, fontSize: "inherit", fontFamily: "inherit", textDecoration: "underline", textUnderlineOffset: 2 };

function Header({ icon, tag, title, pills, onClose, onBack }) {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 14, paddingBottom: 16, borderBottom: "1px solid #f1f5f9" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 14, minWidth: 0, flex: "1 1 320px" }}>
        <div style={{ width: 56, height: 56, borderRadius: 14, border: "1px solid #e0e7ff", background: "#eef2ff", color: "#4338ca", display: "grid", placeItems: "center", fontSize: 22, flexShrink: 0 }}>
          <i className={`fa-solid ${icon}`} />
        </div>
        <div style={{ minWidth: 0 }}>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, marginBottom: 8 }}>
            <span style={pill("#eef2ff", "#4338ca", "#e0e7ff")}>{tag}</span>
            {pills}
          </div>
          <div style={{ fontSize: 26, lineHeight: 1.1, fontWeight: 800, letterSpacing: -0.5, color: "#0f172a", overflowWrap: "anywhere" }}>{title}</div>
        </div>
      </div>
      <div style={{ display: "flex", gap: 10 }}>
        {onBack && (
          <button type="button" onClick={onBack} title="Retour" style={{ height: 42, padding: "0 14px", borderRadius: 12, border: "1px solid #e2e8f0", background: "#f1f5f9", color: "#334155", fontSize: 13, fontWeight: 700, cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 8 }}>
            <i className="fa-solid fa-arrow-left" /> Retour
          </button>
        )}
        <button type="button" onClick={onClose} title="Fermer" style={{ width: 42, height: 42, borderRadius: 12, border: "1px solid #e2e8f0", background: "#f1f5f9", color: "#64748b", fontSize: 18, cursor: "pointer", display: "inline-flex", alignItems: "center", justifyContent: "center" }}>
          <i className="fa-solid fa-xmark" />
        </button>
      </div>
    </div>
  );
}

function Kpis({ items }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 12, marginTop: 16 }}>
      {items.map((k) => (
        <div key={k.label} style={{ background: "#f8fafc", border: "1px solid rgba(226,232,240,.8)", padding: "12px 14px", borderRadius: 12, minWidth: 0 }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: "#64748b", letterSpacing: 0.6, textTransform: "uppercase" }}>{k.label}</div>
          <div style={{ marginTop: 4, fontSize: 19, fontWeight: 900, color: k.color || "#0f172a", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{k.value}</div>
          {k.hint ? <div style={{ marginTop: 2, fontSize: 11, color: "#94a3b8" }}>{k.hint}</div> : null}
        </div>
      ))}
    </div>
  );
}

function DocumentView({ data, money, onOpenParty, onOpenProductByRef }) {
  const doc = data.document;
  // Lignes Sage sans article, sans texte et sans montant (séparateurs) : rien à afficher.
  const lines = (data.lines || []).filter((l) => l.ref || l.designation || num(l.amountHt));
  const isPurchase = doc.kind === "purchase";
  const qty = lines.reduce((s, l) => s + num(l.qty), 0);
  // Colonnes affichées seulement si le document en a (comme dans Sage : gamme, remise de ligne).
  const hasGamme = lines.some((l) => l.gamme);
  const hasDiscount = lines.some((l) => l.discount);
  return (
    <>
      <Kpis items={[
        { label: "Date", value: fmtDate(doc.docDate) },
        { label: isPurchase ? "Fournisseur" : "Client", value: doc.partyName || doc.partyCode || "—", hint: doc.partyCode },
        { label: "Total HT", value: money(Math.round(doc.totalHt)), color: "#4f46e5" },
        { label: "Total TTC", value: money(Math.round(doc.totalTtc)) },
        { label: "Lignes", value: `${lines.length} · ${fmtQty(qty)} u.` },
      ]} />
      <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", marginTop: 14, fontSize: 12.5, color: "#475569" }}>
        {doc.docRef ? <span>Réf. document : <b style={{ color: "#0f172a" }}>{doc.docRef}</b></span> : null}
        {doc.partyCode ? (
          <button type="button" onClick={() => onOpenParty(doc)} style={{ display: "inline-flex", alignItems: "center", gap: 6, height: 28, padding: "0 12px", borderRadius: 999, border: "1px solid #c7d2fe", background: "#eef2ff", color: "#4338ca", fontSize: 11.5, fontWeight: 700, cursor: "pointer", fontFamily: "inherit" }}>
            <i className="fa-solid fa-arrow-up-right-from-square" /> {isPurchase ? "Fiche fournisseur" : "Fiche client"}
          </button>
        ) : null}
      </div>
      <div style={{ ...card, marginTop: 16, overflow: "hidden" }}>
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr>
                {["Réf.", ...(isPurchase ? ["Réf. fourn."] : []), "Désignation", ...(hasGamme ? ["Gamme"] : []), "Qté", "PU HT", ...(hasDiscount ? ["Remise"] : []), "Montant HT"].map((h) => <th key={h} style={th}>{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={`${l.ref}-${i}`}>
                  <td style={{ ...td, fontFamily: "'DM Mono',monospace", whiteSpace: "nowrap" }}>
                    {l.ref ? <button type="button" style={linkBtn} onClick={() => onOpenProductByRef(l.ref)} title="Ouvrir la fiche article">{l.ref}</button> : "—"}
                  </td>
                  {isPurchase ? <td style={{ ...td, fontFamily: "'DM Mono',monospace", color: "#64748b" }}>{l.supplierRef || "—"}</td> : null}
                  <td style={{ ...td, fontWeight: 600, minWidth: 220 }}>{l.designation || "—"}</td>
                  {hasGamme ? <td style={{ ...td, whiteSpace: "nowrap" }}>{l.gamme ? <span style={pill("#f1f5f9", "#334155", "#e2e8f0")}>{l.gamme}</span> : "—"}</td> : null}
                  <td style={{ ...td, fontVariantNumeric: "tabular-nums" }}>{fmtQty(l.qty)}</td>
                  <td style={{ ...td, fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>{l.unitPriceHt ? money(Math.round(l.unitPriceHt)) : "—"}</td>
                  {hasDiscount ? <td style={{ ...td, fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap", color: l.discount ? "#b45309" : "#94a3b8" }}>{l.discount ? (/^\d+$/.test(l.discount) ? money(num(l.discount)) : l.discount) : "—"}</td> : null}
                  <td style={{ ...td, fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap", fontWeight: 700 }}>{money(Math.round(l.amountHt))}</td>
                </tr>
              ))}
              {!lines.length && <tr><td colSpan={8} style={{ ...td, color: "#94a3b8" }}>Aucune ligne.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

function ClientView({ data, money, onOpenDocument }) {
  const c = data.client;
  const k = data.kpi || {};
  const docs = data.documents || [];
  const address = [c.address, c.address2, [c.zip, c.city].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  return (
    <>
      <Kpis items={[
        { label: "CA HT 12 mois", value: money(Math.round(k.amountHt12m)), color: "#4f46e5", hint: `${num(k.docs12m)} document(s)` },
        { label: "CA HT total", value: money(Math.round(k.amountHtAll)), hint: `${num(k.docsAll)} document(s)` },
        { label: "Premier achat", value: fmtDate(k.firstDate) },
        { label: "Dernier achat", value: fmtDate(k.lastDate) },
      ]} />
      <div style={{ ...card, marginTop: 16, padding: "14px 16px", display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12, fontSize: 13 }}>
        {[["fa-location-dot", "Adresse", address], ["fa-phone", "Téléphone", c.phone], ["fa-envelope", "E-mail", c.email]].map(([icon, label, value]) => (
          <div key={label} style={{ display: "flex", gap: 10, alignItems: "flex-start", minWidth: 0 }}>
            <i className={`fa-solid ${icon}`} style={{ color: "#6366f1", marginTop: 3 }} />
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: "#64748b", textTransform: "uppercase", letterSpacing: 0.6 }}>{label}</div>
              <div style={{ fontWeight: 600, color: value ? "#0f172a" : "#94a3b8", overflowWrap: "anywhere" }}>{value || "Non renseigné"}</div>
            </div>
          </div>
        ))}
      </div>
      <div style={{ ...card, marginTop: 16, overflow: "hidden" }}>
        <div style={{ padding: "12px 14px", fontSize: 13, fontWeight: 800, color: "#0f172a", textTransform: "uppercase", letterSpacing: 0.8, borderBottom: "1px solid #f1f5f9" }}>Derniers documents</div>
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr>{["Pièce", "Type", "Date", "Réf.", "Total HT", "Total TTC"].map((h) => <th key={h} style={th}>{h}</th>)}</tr>
            </thead>
            <tbody>
              {docs.map((d) => (
                <tr key={`${d.domain}-${d.docType}-${d.piece}`}>
                  <td style={{ ...td, fontFamily: "'DM Mono',monospace" }}>
                    <button type="button" style={linkBtn} onClick={() => onOpenDocument(d)} title="Ouvrir le document">{d.pieceDisplay || d.piece}</button>
                  </td>
                  <td style={td}>{d.typeLabel}</td>
                  <td style={{ ...td, whiteSpace: "nowrap" }}>{fmtDate(d.docDate)}</td>
                  <td style={{ ...td, color: "#64748b" }}>{d.docRef || "—"}</td>
                  <td style={{ ...td, fontWeight: 700, whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>{money(Math.round(d.totalHt))}</td>
                  <td style={{ ...td, whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>{money(Math.round(d.totalTtc))}</td>
                </tr>
              ))}
              {!docs.length && <tr><td colSpan={6} style={{ ...td, color: "#94a3b8" }}>Aucun document de vente.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

export default function SageRecordModal({ apiBase, record, money, onClose, onOpenProductByRef, onOpenSupplier }) {
  // Pile de navigation interne : client -> document -> client… avec bouton Retour.
  const [stack, setStack] = useState(() => (record ? [record] : []));
  useEffect(() => { setStack(record ? [record] : []); }, [record]);
  const current = stack[stack.length - 1] || null;
  const { loading, error, data } = useSageRecord(apiBase, current);
  useEffect(() => {
    // Échap ferme d'abord la fiche produit ouverte par-dessus (panneau .psd), pas ce document.
    const onKey = (e) => { if (e.key === "Escape" && !document.querySelector(".psd")) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  if (!current) return null;
  const push = (next) => setStack((prev) => [...prev, next]);
  const onBack = stack.length > 1 ? () => setStack((prev) => prev.slice(0, -1)) : null;

  let header;
  if (current.kind === "client") {
    const c = data?.client;
    header = (
      <Header
        icon="fa-user"
        tag={`CLIENT · ${c?.code || current.code}`}
        title={c?.name || current.label || current.code}
        pills={c?.dormant ? <span style={pill("#fff7ed", "#9a3412", "#fed7aa")}>En sommeil</span> : null}
        onClose={onClose}
        onBack={onBack}
      />
    );
  } else {
    const d = data?.document;
    const purchase = (d?.kind || (num(current.domain) === 1 ? "purchase" : "sale")) === "purchase";
    const typeLabel = d?.typeLabel || current.typeLabel;
    header = (
      <Header
        icon={purchase ? "fa-truck" : "fa-file-invoice"}
        tag={purchase ? "DOCUMENT D'ACHAT" : "DOCUMENT DE VENTE"}
        title={d?.pieceDisplay || current.pieceDisplay || current.piece}
        pills={typeLabel ? <span style={pill(purchase ? "#fff7ed" : "#ecfdf5", purchase ? "#9a3412" : "#047857", purchase ? "#fed7aa" : "#a7f3d0")}>{typeLabel}</span> : null}
        onClose={onClose}
        onBack={onBack}
      />
    );
  }

  return (
    // Sous la fiche produit (panneau 1300, fiche complète 1000) : un article ouvert depuis une ligne
    // s'affiche par-dessus, et le document réapparaît quand on le ferme.
    <div onClick={onClose} style={{ position: "fixed", inset: 0, zIndex: 990, background: "rgba(15,23,42,.42)", backdropFilter: "blur(6px)", display: "grid", placeItems: "center", padding: 16 }}>
      <div onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" style={{ width: "min(1080px, 96vw)", maxHeight: "90vh", overflow: "auto", background: "#f8fafc", borderRadius: 20, boxShadow: "0 30px 80px rgba(15,23,42,.3)", padding: 16 }}>
        <div style={{ ...card, padding: "18px 20px" }}>
          {header}
          {loading && <div style={{ padding: "24px 4px", color: "#64748b", fontSize: 13 }}>Chargement depuis Sage…</div>}
          {error && <div role="alert" style={{ padding: "24px 4px", color: "#e11d48", fontSize: 13, fontWeight: 600 }}>{error}</div>}
          {!loading && !error && data && (current.kind === "client"
            ? <ClientView data={data} money={money} onOpenDocument={(d) => push({ kind: "document", piece: d.piece, domain: d.domain, docType: d.docType, pieceDisplay: d.pieceDisplay, typeLabel: d.typeLabel })} />
            : <DocumentView
                data={data}
                money={money}
                onOpenProductByRef={onOpenProductByRef}
                onOpenParty={(doc) => (doc.kind === "purchase"
                  ? onOpenSupplier(doc.partyName)
                  : push({ kind: "client", code: doc.partyCode, label: doc.partyName }))}
              />)}
        </div>
      </div>
    </div>
  );
}
