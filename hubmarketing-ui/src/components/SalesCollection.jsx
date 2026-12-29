// Écran Ventes (ordinateur et téléphone) : bascule Magasin / PrestaShop. Magasin : onglets Synthèse, Objectifs, Quotidien, Analyse, Promotions.
// Uniquement des données réelles Sage / PrestaShop / catalogue ; les calculs mensuels restent ceux du SalesModule.
import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import SellerSheet from "./SellerSheet.jsx";
import { ExportMenu } from "./kpiExport.jsx";
import { dormantStock } from "./dormantStock.js";
import { salesGoals } from "./salesGoals.js";
import LoadingValue, { LoadingRows } from "./LoadingValue.jsx";
import "./SalesCollection.css";

const TABS = [["synthese", "Synthèse"], ["objectifs", "Objectifs"], ["quotidien", "Quotidien"], ["analyse", "Analyse"], ["promotions", "Promotions"]];
const n = (v) => { const x = Number(v || 0); return Number.isFinite(x) ? x : 0; };
const fmt = (v, digits = 0) => n(v).toLocaleString("fr-FR", { maximumFractionDigits: digits });
const signed = (v, digits = 0) => `${n(v) > 0 ? "+" : ""}${fmt(v, digits)}`;
const pct = (now, before) => (n(before) > 0 ? ((n(now) - n(before)) / n(before)) * 100 : null);
const pctLabel = (v) => (v === null || v === undefined ? "N/D" : `${signed(v, 1)} %`);
const tone = (v) => (v === null || v === undefined || n(v) === 0 ? "" : n(v) > 0 ? "sc-up" : "sc-down");
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const addDays = (d, count) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + count);
const monthName = (ym, opts) => {
  const [y, m] = String(ym || "").split("-").map(Number);
  return y && m ? new Date(y, m - 1, 1).toLocaleDateString("fr-FR", opts) : "—";
};

function useJson(url) {
  const [state, setState] = useState({ loading: !!url, error: "", data: null });
  useEffect(() => {
    if (!url) { setState({ loading: false, error: "", data: null }); return undefined; }
    const controller = new AbortController();
    setState({ loading: true, error: "", data: null });
    (async () => {
      try {
        const r = await fetch(url, { signal: controller.signal });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j?.ok) throw new Error(j?.message || `Erreur HTTP ${r.status}`);
        setState({ loading: false, error: "", data: j });
      } catch (e) {
        if (e?.name !== "AbortError") setState({ loading: false, error: e?.message || "Données indisponibles", data: null });
      }
    })();
    return () => controller.abort();
  }, [url]);
  return state;
}

function indexProducts(products) {
  const map = new Map();
  (products || []).forEach((p) => {
    const variations = Array.isArray(p?.variations) ? p.variations : [];
    [p?.ref, p?.displayRef, ...(Array.isArray(p?.refs) ? p.refs : []), ...variations.map((v) => v?.ref)]
      .map((r) => String(r || "").trim().toUpperCase()).filter(Boolean)
      .forEach((r) => { if (!map.has(r)) map.set(r, p); });
  });
  return map;
}

// side : panneau à droite, qui glisse à l'ouverture et repart à la fermeture.
function Dialog({ title, side, web, actions, onClose, children }) {
  const closeButton = useRef(null);
  const [closing, setClosing] = useState(false);
  useEffect(() => {
    const opener = document.activeElement;
    closeButton.current?.focus({ preventScroll: true });
    return () => opener?.focus?.({ preventScroll: true });
  }, []);
  // La fenêtre n'est retirée qu'une fois l'animation de sortie jouée.
  useEffect(() => {
    if (!closing) return undefined;
    const still = !side || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const timer = setTimeout(onClose, still ? 0 : 260);
    return () => clearTimeout(timer);
  }, [closing, side, onClose]);
  const close = () => setClosing(true);
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") setClosing(true); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // Placé sous <body> : rien de la page ne peut décaler ni recouvrir le panneau.
  return createPortal(
    <div className={`sc-root sc-portal${web ? " sc-web" : ""}`}>
      <div className={`sc-overlay${side ? " sc-overlay-side" : ""}${closing ? " closing" : ""}`} onClick={close}>
        <div className={side ? "sc-drawer" : "sc-dialog"} role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
          <div className="sc-head">{side ? <span /> : <h2>{title}</h2>}<div className="sc-actions">{actions}<button type="button" ref={closeButton} className="sc-round" onClick={close} aria-label="Fermer">×</button></div></div>
          {children}
        </div>
      </div>
    </div>,
    document.body,
  );
}

const Rows = ({ rows }) => rows.map(([k, v]) => <div className="sc-row" key={k}><span>{k}</span><b>{v}</b></div>);

// loading : chiffre pas encore reçu. La carte le montre et n’exporte rien.
function Kpi({ label, value, foot, feature, onClick, data, loading }) {
  const Tag = onClick ? "button" : "div";
  const card = useRef(null);
  return (
    <div className={`sc-kpi-wrap${feature ? " sc-kpi-wrap-feature" : ""}`}>
      <Tag ref={card} {...(onClick ? { type: "button", onClick } : {})} className={`sc-kpi${feature ? " sc-kpi-feature" : ""}`}>
        <span className="sc-kpi-label">{label}</span>
        <strong className="sc-kpi-value">{loading ? <LoadingValue /> : value}</strong>
        <span className="sc-kpi-foot">{loading ? "Chargement…" : foot}</span>
      </Tag>
      {!loading && <ExportMenu title={label} target={card} data={data} />}
    </div>
  );
}

function Panel({ title, sub, aside, data, children }) {
  const card = useRef(null);
  return (
    <article className="sc-panel" ref={card}>
      <div className="sc-head"><div><h2>{title}</h2>{sub && <p>{sub}</p>}</div><div className="sc-actions">{aside}<ExportMenu title={title} target={card} data={data} /></div></div>
      {children}
    </article>
  );
}

const Status = ({ state }) => (state.loading ? <LoadingRows /> : state.error ? <p className="sc-down">{state.error}</p> : null);

function ProductsInView({ apiBase, money, products, onOpenProduct }) {
  const today = new Date();
  const from = iso(new Date(today.getFullYear(), today.getMonth(), 1));
  const state = useJson(`${apiBase}/sage/margin?from=${from}&to=${iso(today)}&limit=5000`);
  const [sort, setSort] = useState("amount");
  const [page, setPage] = useState(0);
  const [detail, setDetail] = useState(null);
  const gallery = useRef(null);
  // Recalculé à chaque rendu : le catalogue est mis à jour en place par la synchro.
  const items = (() => {
    const byRef = indexProducts(products);
    const dayOfMonth = today.getDate();
    // Seuls les articles du catalogue (avec photo possible) : écarte frais, services et lignes DIVERS.
    return (state.data?.rows || []).flatMap((row) => {
      const product = byRef.get(String(row.ref || "").toUpperCase());
      if (!product || n(row.qty) <= 0) return [];
      const stock = Math.max(0, n(product.stockSage ?? product.stock));
      return [{ ...row, product, stock, days: (stock * dayOfMonth) / n(row.qty), image: product.productImageUrl || product.imageProxyUrl || product.imageUrl || "" }];
    });
  })();
  const sorted = items.sort((a, b) => (
    sort === "days" ? a.days - b.days || b.qty - a.qty : sort === "qty" ? b.qty - a.qty : sort === "margin" ? b.marginHt - a.marginHt : b.amountHt - a.amountHt
  )).slice(0, 12);
  const start = Math.min(page * 3, Math.max(0, sorted.length - 1));
  const value = (a) => (sort === "qty" ? `${fmt(a.qty)} u.` : sort === "margin" ? money(a.marginHt) : sort === "days" ? `${fmt(a.days)} j` : money(a.amountHt));

  return (
    <section ref={gallery}>
      <div className="sc-head sc-gallery-head">
        <div><h2>Les articles en vue</h2><p>{monthName(from.slice(0, 7), { month: "long" })} · {today.getDate()} jours · ventes Sage HT</p></div>
        <div className="sc-actions">
          <select value={sort} onChange={(e) => { setSort(e.target.value); setPage(0); }} aria-label="Classer les articles">
            <option value="amount">Chiffre d’affaires</option>
            <option value="qty">Unités vendues</option>
            <option value="margin">Marge brute</option>
            <option value="days">Risque de rupture</option>
          </select>
          <button type="button" className="sc-round" disabled={page === 0} onClick={() => setPage((p) => p - 1)} aria-label="Articles précédents">‹</button>
          <button type="button" className="sc-round" disabled={start + 3 >= sorted.length} onClick={() => setPage((p) => p + 1)} aria-label="Articles suivants">›</button>
          <ExportMenu title="Les articles en vue" target={gallery} data={() => [["Référence", "Désignation", "Famille", "Unités vendues", "CA HT", "Marge brute HT", "Stock", "Couverture (jours)"],
            ...items.map((x) => [x.ref, x.designation || x.product.name, x.familyLabel, n(x.qty), Math.round(x.amountHt), x.costCoveragePct >= 90 ? Math.round(x.marginHt) : "Coût incomplet", x.stock, Math.round(x.days)])]} />
        </div>
      </div>
      <Status state={state} />
      <div className="sc-gallery">
        {sorted.slice(start, start + 3).map((a, i) => (
          <button type="button" className="sc-tile" key={a.ref} onClick={() => setDetail(a)}>
            <div className="sc-photo">
              {a.image ? <img src={a.image} alt="" loading="lazy" /> : <span className="sc-muted">Sans photo</span>}
              <span className="sc-rank">{start + i + 1}</span>
              {a.days < 14 && <span className="sc-alert">Stock à surveiller</span>}
            </div>
            <div className="sc-tile-line"><b>{a.designation || a.product.name}</b><em>{value(a)}</em></div>
            <span className="sc-muted">{fmt(a.qty)} vendus · {fmt(a.stock)} en stock</span>
          </button>
        ))}
      </div>
      {detail && (
        <Dialog title={detail.designation || detail.product.name} onClose={() => setDetail(null)}>
          <Rows rows={[
            ["Référence", detail.ref], ["Famille", detail.familyLabel], ["Unités vendues", fmt(detail.qty)], ["CA HT", money(detail.amountHt)],
            ["Marge brute HT", detail.costCoveragePct >= 90 ? `${money(detail.marginHt)} (${fmt(detail.marginPct, 1)} %)` : "Coût incomplet"],
            ["Stock", fmt(detail.stock)], ["Couverture au rythme du mois", `${fmt(detail.days)} j`],
          ]} />
          {onOpenProduct && <button type="button" className="sc-btn" onClick={() => onOpenProduct(detail.product)}>Ouvrir la fiche</button>}
        </Dialog>
      )}
    </section>
  );
}

const monthlySheet = (rows, rowsN1, source = "Sage") => [["Mois", `CA ${source} HT N`, `CA ${source} HT N-1`, "Écart", "Écart %"], ...rows.map((r, i) => {
  const before = rowsN1[i];
  const change = pct(r.sageAmount, before?.sageAmount);
  return [r.yearMonth, Math.round(n(r.sageAmount)), before ? Math.round(n(before.sageAmount)) : "", before ? Math.round(n(r.sageAmount) - n(before.sageAmount)) : "", change === null ? "" : Math.round(change * 10) / 10];
})];
const segmentSheet = (segments) => [["Canal", "CA HT", "Documents", "Unités"], ...[["Particuliers · B2C", segments.retail], ["Professionnels · B2B", segments.pro]].map(([k, v]) => [k, Math.round(n(v?.amountHt)), n(v?.docs), n(v?.qty)])];
const indicator = (label, value, detail = "") => () => [["Indicateur", "Valeur", "Détail"], [label, value, detail]];

function MonthlyChart({ money, rows, rowsN1, selected, onSelect, source = "Sage" }) {
  const [table, setTable] = useState(false);
  const max = Math.max(1, ...rows.flatMap((r, i) => [n(r.sageAmount), n(rowsN1[i]?.sageAmount)]));
  const index = Math.max(0, rows.findIndex((r) => r.yearMonth === selected));
  const row = rows[index];
  const prior = rowsN1[index];
  return (
    <Panel title="Chiffre d’affaires mensuel" sub={`CA ${source} HT · sous chaque mois : N, N-1 et évolution`} data={() => monthlySheet(rows, rowsN1, source)}
      aside={<button type="button" className="sc-link" onClick={() => setTable((v) => !v)}>{table ? "Graphique" : "Tableau"}</button>}>
      {table ? (
        <div className="sc-table-wrap"><table><thead><tr>{["Mois", "CA N", "CA N-1", "Écart", "Écart %"].map((h) => <th key={h}>{h}</th>)}</tr></thead>
          <tbody>{rows.map((r, i) => {
            const before = rowsN1[i];
            const delta = n(r.sageAmount) - n(before?.sageAmount);
            return <tr key={r.yearMonth}><td>{monthName(r.yearMonth, { month: "long", year: "numeric" })}</td><td>{money(r.sageAmount)}</td><td>{before ? money(before.sageAmount) : "—"}</td><td className={tone(delta)}>{signed(delta)} F</td><td className={tone(pct(r.sageAmount, before?.sageAmount))}>{pctLabel(pct(r.sageAmount, before?.sageAmount))}</td></tr>;
          })}</tbody></table></div>
      ) : (<>
        <div className="sc-chart">
          {rows.map((r, i) => (
            <button type="button" key={r.yearMonth} className={i === index ? "on" : ""} onClick={() => onSelect(r.yearMonth)}
              title={`${monthName(r.yearMonth, { month: "long", year: "numeric" })} : ${money(r.sageAmount)}`}>
              <span className="sc-bars"><i style={{ height: `${(n(r.sageAmount) / max) * 100}%` }} /><i style={{ height: `${(n(rowsN1[i]?.sageAmount) / max) * 100}%` }} /></span>
              <small>{monthName(r.yearMonth, { month: "short" })}</small>
              <span className="sc-chart-values">
                <b>{fmt(r.sageAmount)}</b>
                <span>{rowsN1[i] ? fmt(rowsN1[i].sageAmount) : "—"}</span>
                <em className={tone(pct(r.sageAmount, rowsN1[i]?.sageAmount))}>{pctLabel(pct(r.sageAmount, rowsN1[i]?.sageAmount))}</em>
              </span>
            </button>
          ))}
        </div>
        {row && <div className="sc-strip"><b>{monthName(row.yearMonth, { month: "long", year: "numeric" })}</b><span>N : <b>{money(row.sageAmount)}</b></span><span>N-1 : <b>{prior ? money(prior.sageAmount) : "—"}</b></span><span className={tone(pct(row.sageAmount, prior?.sageAmount))}>{pctLabel(pct(row.sageAmount, prior?.sageAmount))}</span></div>}
      </>)}
    </Panel>
  );
}

function ChannelShare({ money, segments, onOpen, loading }) {
  const retail = segments.retail || {};
  const business = segments.pro || {};
  const total = n(retail.amountHt) + n(business.amountHt);
  const share = total > 0 ? (n(retail.amountHt) / total) * 100 : 0;
  if (loading) return <Panel title="Répartition du CA" sub="Particuliers et professionnels · Sage"><LoadingRows rows={4} /></Panel>;
  return (
    <Panel title="Répartition du CA" sub="Particuliers et professionnels · Sage" data={() => segmentSheet(segments)}>
      <svg className="sc-gauge" viewBox="0 0 220 118" role="img" aria-label={`Part des particuliers : ${fmt(share, 1)} %`}>
        <path d="M15 110a95 95 0 0 1 190 0" pathLength="100" className="sc-gauge-back" />
        <path d="M15 110a95 95 0 0 1 190 0" pathLength="100" className="sc-gauge-front" strokeDasharray={`${share} 100`} />
        <text x="110" y="92">{fmt(share, 1)} %</text>
        <text x="110" y="110" className="sc-gauge-sub">Part du CA B2C</text>
      </svg>
      <div className="sc-two">
        <div className="sc-box"><span className="sc-muted">Particuliers · B2C</span><b>{money(n(retail.amountHt))}</b><small className="sc-muted">{fmt(retail.docs)} documents · {fmt(retail.qty)} u.</small></div>
        <button type="button" className="sc-box" onClick={onOpen}><span className="sc-muted">Professionnels · B2B</span><b>{money(n(business.amountHt))}</b><small className="sc-muted">{fmt(business.docs)} documents · voir le détail</small></button>
      </div>
    </Panel>
  );
}

// Objectifs calculés sur N-1 ; seule la progression visée est saisie, et gardée sur ce poste.
function Goals({ money, rows, priorRows, source }) {
  const key = `houseGoalGrowth-${source}`;
  const [growth, setGrowth] = useState(() => { try { return localStorage.getItem(key) ?? "5"; } catch { return "5"; } });
  const change = (e) => {
    setGrowth(e.target.value);
    try { localStorage.setItem(key, e.target.value); } catch { /* stockage indisponible */ }
  };
  const goals = salesGoals(rows, priorRows, growth);
  const long = (ym) => monthName(ym, { month: "long", year: "numeric" });
  const rate = (actual, target) => (target > 0 ? (actual / target) * 100 : null);
  const line = (label, { actual, target }) => {
    const reached = rate(actual, target);
    return (
      <div className="sc-box" key={label}>
        <span className="sc-muted">{label}</span>
        <div className="sc-tile-line"><strong>{reached === null ? "N/D" : `${fmt(reached, 1)} %`}</strong><span className="sc-muted">{money(Math.round(actual))} / {money(Math.round(target))}</span></div>
        <div className="sc-track"><i style={{ width: `${Math.min(100, reached || 0)}%` }} /></div>
        <span className="sc-muted">{reached === null ? "Pas de vente N-1 pour fixer un objectif" : actual >= target ? "Objectif atteint" : `Reste ${money(Math.round(target - actual))}`}</span>
      </div>
    );
  };
  const sheet = () => [["Mois", "CA HT N-1", "Objectif", "Réalisé", "Atteint %"], ...goals.months.map((m) => [m.yearMonth, Math.round(m.prior), Math.round(m.target), m.actual === null ? "" : Math.round(m.actual), m.actual === null || !(m.target > 0) ? "" : Math.round(rate(m.actual, m.target) * 10) / 10])];
  return (
    <div className="sc-split">
      <Panel title="Objectifs sur N-1" sub="Même mois de l’an dernier, augmenté de la progression visée" data={sheet}
        aside={<label className="sc-growth">Progression visée <input type="number" step="1" value={growth} onChange={change} /> %</label>}>
        {line("Période entière", goals.period)}
        {line("À date · mois commencés", goals.toDate)}
        {goals.month && line(long(goals.month.yearMonth), goals.month)}
      </Panel>
      <Panel title="Objectifs par mois" sub="CA HT · mois N-1 complets" data={sheet}>
        <div className="sc-table-wrap"><table><thead><tr>{["Mois", "N-1", "Objectif", "Réalisé", "Atteint"].map((h) => <th key={h}>{h}</th>)}</tr></thead>
          <tbody>{goals.months.map((m) => {
            const reached = m.actual === null ? null : rate(m.actual, m.target);
            return <tr key={m.yearMonth}><td>{long(m.yearMonth)}</td><td>{money(Math.round(m.prior))}</td><td>{money(Math.round(m.target))}</td><td>{m.actual === null ? "—" : money(Math.round(m.actual))}</td><td className={reached === null ? "" : reached >= 100 ? "sc-up" : "sc-down"}>{reached === null ? "—" : `${fmt(reached, 1)} %`}</td></tr>;
          })}</tbody></table></div>
        {!goals.months.length && <p className="sc-muted">Aucune donnée N-1 pour cette période.</p>}
      </Panel>
    </div>
  );
}

// Semaine en cours jusqu'à aujourd'hui, comparée aux mêmes jours de la semaine précédente.
function useWeekToDate(apiBase, enabled) {
  const today = new Date();
  const monday = addDays(today, -((today.getDay() + 6) % 7));
  const week = useJson(enabled ? `${apiBase}/sage/payments-daily?from=${iso(addDays(monday, -7))}&to=${iso(today)}` : "");
  const sum = (from, to) => (week.data?.days || []).filter((d) => d.day >= iso(from) && d.day <= iso(to))
    .reduce((a, d) => ({ amountHt: a.amountHt + n(d.totalAmount), docs: a.docs + n(d.regs) }), { amountHt: 0, docs: 0 });
  const current = sum(monday, today);
  const sameDays = sum(addDays(monday, -7), addDays(today, -7));
  const deltaPct = week.data ? pct(current.amountHt, sameDays.amountHt) : null;
  return {
    loading: week.loading, error: week.error, deltaPct, deltaLabel: pctLabel(deltaPct),
    weekCurrent: week.data ? current : null,
    weekPrevious: week.data ? sum(addDays(monday, -7), addDays(monday, -1)) : null,
    weekPreviousToDate: sameDays,
  };
}

function Daily({ apiBase, money, day, onOpenPayments, onOpenLive, currentMonth, pending }) {
  const today = new Date();
  const monday = addDays(today, -((today.getDay() + 6) % 7));
  const week = useJson(`${apiBase}/sage/payments-daily?from=${iso(addDays(monday, -7))}&to=${iso(today)}`);
  const sum = (from, to) => (week.data?.days || []).filter((d) => d.day >= from && d.day <= to)
    .reduce((a, d) => ({ amount: a.amount + n(d.totalAmount), regs: a.regs + n(d.regs) }), { amount: 0, regs: 0 });
  const current = sum(iso(monday), iso(today));
  const sameDays = sum(iso(addDays(monday, -7)), iso(addDays(today, -7)));
  const previous = sum(iso(addDays(monday, -7)), iso(addDays(monday, -1)));
  const change = week.data ? pct(current.amount, sameDays.amount) : null;
  const wait = week.loading || week.error;
  const avg = (s) => (week.loading ? <LoadingValue /> : s.regs > 0 ? money(Math.round(s.amount / s.regs)) : "—");
  const daysInMonth = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
  const isCurrentMonth = currentMonth.yearMonth === iso(today).slice(0, 7);
  const daysSheet = () => [["Jour", "Montant encaissé", "Règlements"], ...(week.data?.days || []).map((d) => [d.day, Math.round(n(d.totalAmount)), n(d.regs)])];
  return (<>
    <div className="sc-kpis">
      <Kpi data={indicator("Encaissements du jour", day.label, day.detail)} loading={day.loading} label="Encaissements du jour" value={day.label} foot={day.detail} feature onClick={() => onOpenPayments("today")} />
      <Kpi data={daysSheet} loading={week.loading} label="Semaine en cours" value={wait ? "—" : money(current.amount)} foot={wait ? week.error || "Chargement…" : `${fmt(current.regs)} règlements, jusqu’à aujourd’hui`} onClick={() => onOpenPayments("weekCurrent")} />
      <Kpi data={daysSheet} loading={week.loading} label="Écart à jours comparables" value={<span className={tone(change)}>{pctLabel(change)}</span>} foot={wait ? week.error : `S-1 aux mêmes jours : ${money(sameDays.amount)}`} onClick={() => onOpenPayments("weekCompare")} />
      <Kpi data={daysSheet} loading={week.loading} label="Semaine précédente" value={wait ? "—" : money(previous.amount)} foot={wait ? week.error : `${fmt(previous.regs)} règlements`} onClick={() => onOpenPayments("weekPrevious")} />
    </div>
    <div className="sc-split">
      <Panel title="Règlement moyen" sub="Montants encaissés / nombre de règlements" data={() => [["Semaine", "Montant encaissé", "Règlements", "Règlement moyen"], ...[["En cours", current], ["Précédente", previous]].map(([k, w]) => [k, Math.round(w.amount), w.regs, w.regs > 0 ? Math.round(w.amount / w.regs) : ""])]}>
        <div><Rows rows={[["Cette semaine", avg(current)], ["Semaine précédente", avg(previous)]]} /></div>
      </Panel>
      <Panel title="Projection fin de mois" sub="Estimation linéaire sur le CA Sage HT" data={isCurrentMonth && !pending.sage ? () => [["CA réalisé", "Jours écoulés", "Jours du mois", "Projection"], [Math.round(n(currentMonth.sageAmount)), today.getDate(), daysInMonth, Math.round((n(currentMonth.sageAmount) / today.getDate()) * daysInMonth)]] : undefined}>
        {pending.sage ? <LoadingRows /> : isCurrentMonth ? (<>
          <p className="sc-big">{money(Math.round((n(currentMonth.sageAmount) / today.getDate()) * daysInMonth))}</p>
          <p className="sc-muted">{money(currentMonth.sageAmount)} réalisés en {today.getDate()} jours sur {daysInMonth}.</p>
        </>) : <p className="sc-muted">Aucune vente ce mois-ci sur la période choisie.</p>}
      </Panel>
    </div>
    <button type="button" className="sc-btn" onClick={() => onOpenLive()}>Produits vendus aujourd’hui</button>
  </>);
}

function Analysis({ apiBase, money, range, segments, products, fixText, pending }) {
  const today = new Date();
  const year = useJson(`${apiBase}/sage/margin?from=${iso(addDays(today, -364))}&to=${iso(today)}&limit=5000`);
  const margin = useJson(range ? `${apiBase}/sage/margin?from=${range.from}&to=${range.to}&groupBy=family` : "");
  const insights = useJson(range ? `${apiBase}/sage/sales-insights?from=${range.from}&to=${range.to}` : "");
  const totals = margin.data?.totals;
  const docs = n(segments.retail?.docs) + n(segments.pro?.docs);
  const qty = n(segments.retail?.qty) + n(segments.pro?.qty);
  const amount = n(segments.retail?.amountHt) + n(segments.pro?.amountHt);
  const families = (margin.data?.rows || []).filter((r) => r.amountHt > 0).slice(0, 12);
  const byRef = indexProducts(products);
  // Sans les ventes, rien n'est dit dormant.
  const dormant = year.data ? dormantStock(products, year.data.rows) : [];
  // Seuls les articles du catalogue : écarte frais, services et lignes DIVERS.
  const best = (year.data?.rows || []).filter((r) => r.qty > 0 && byRef.has(String(r.ref || "").toUpperCase())).sort((a, b) => b.qty - a.qty).slice(0, 10);
  const max = Math.max(1, ...families.map((r) => r.amountHt));
  const reliable = n(totals?.costCoveragePct) >= 90;
  const basketSheet = () => segmentSheet(segments);
  const familySheet = () => [["Famille", "CA HT", "Marge HT", "Marge %"], ...(margin.data?.rows || []).map((r) => [r.familyLabel, Math.round(r.amountHt), Math.round(r.marginHt), r.marginPct])];
  return (<>
    <div className="sc-kpis">
      <Kpi data={basketSheet} loading={pending.segments} label="Panier moyen HT" value={docs ? money(Math.round(amount / docs)) : "—"} foot="CA Sage / documents de vente" feature />
      <Kpi data={totals ? familySheet : undefined} loading={margin.loading} label="Marge commerciale HT" value={totals ? money(totals.marginHt) : "—"} foot={totals ? `${fmt(totals.marginPct, 1)} % · coût connu sur ${fmt(totals.costCoveragePct, 1)} % du CA${reliable ? "" : " : marge incomplète"}` : margin.error || "Chargement…"} />
      <Kpi data={basketSheet} loading={pending.segments} label="Documents de vente" value={docs ? fmt(docs) : "—"} foot="Sur la période" />
      <Kpi data={basketSheet} loading={pending.segments} label="Articles par document" value={docs ? fmt(qty / docs, 1) : "—"} foot="Unités / documents" />
    </div>
    <div className="sc-split">
      <Panel title="CA par famille" sub="Familles Sage sur la période" data={familySheet}>
        <Status state={margin} />
        <div className="sc-fill">
          {families.map((r) => (
            <div className="sc-bar-row" key={r.family} title={`Marge ${fmt(r.marginPct, 1)} %`}>
              <span>{r.familyLabel}</span><div className="sc-track"><i style={{ width: `${(r.amountHt / max) * 100}%` }} /></div><b>{money(r.amountHt)}</b>
            </div>
          ))}
        </div>
      </Panel>
      {insights.data ? <Sellers apiBase={apiBase} money={money} range={range} sellers={insights.data.sellers} /> : <Panel title="CA par vendeur"><Status state={insights} /></Panel>}
    </div>
    <div className="sc-split">
      {insights.data ? <Ruptures money={money} stock={insights.data.stock} /> : <Panel title="Ruptures à traiter"><Status state={insights} /></Panel>}
      <Panel title="Stock dormant à relancer" sub={year.data ? `${fmt(dormant.length)} article(s) · aucune vente sur 12 mois, dernier arrivage de plus de 150 jours` : "Aucune vente sur 12 mois, dernier arrivage de plus de 150 jours"}
        data={year.data ? () => [["Référence", "Désignation", "Jours depuis le dernier arrivage", "Stock"], ...dormant.map((x) => [x.ref, fixText(x.product.name), x.days, x.stock])] : undefined}>
        <Status state={year} />
        <div className="sc-fill">{dormant.slice(0, 7).map((x) => <div className="sc-row" key={x.product.id}><div><b>{fixText(x.product.name)}</b><p>{x.ref || "—"} · {fmt(x.days)} j</p></div><b>{fmt(x.stock)} en stock</b></div>)}</div>
        {year.data && !dormant.length && <p className="sc-muted">Aucun article dormant.</p>}
      </Panel>
    </div>
    {insights.data && (<>
      <Rotation money={money} families={insights.data.stock.families} />
      <Heatmap money={money} cells={insights.data.hours} />
    </>)}
    <Panel title="Meilleures ventes" sub="12 derniers mois · unités vendues" data={() => [["Référence", "Désignation", "Unités vendues", "CA HT"], ...best.map((r) => [r.ref, r.designation, n(r.qty), Math.round(r.amountHt)])]}>
      <Status state={year} />
      <div className="sc-columns">{best.map((r) => <div className="sc-row" key={r.ref}><div><b>{r.designation || r.ref}</b><p>{r.ref} · {money(r.amountHt)}</p></div><b>{fmt(r.qty)} u.</b></div>)}</div>
    </Panel>
  </>);
}

const DAYS = ["Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi", "Dimanche"];

const Change = ({ now, before }) => {
  const change = pct(now, before);
  return <span className={tone(change)}>{change === null ? "N/D" : `${signed(change, 1)} %`}</span>;
};

function SellerDialog({ apiBase, money, range, seller, position, onStep, onClose }) {
  const detail = useJson(`${apiBase}/sage/sales-seller?from=${range.from}&to=${range.to}&seller=${seller.id}`);
  const card = useRef(null);
  const d = detail.data;
  // Flèches haut / bas : vendeur précédent ou suivant du classement (la fiche défile à la molette).
  useEffect(() => {
    const onKey = (e) => {
      if ((e.key !== "ArrowUp" && e.key !== "ArrowDown") || e.altKey || e.ctrlKey || e.metaKey || e.target.closest?.("select, input, textarea")) return;
      e.preventDefault();
      onStep(e.key === "ArrowDown" ? 1 : -1);
      card.current?.closest(".sc-drawer")?.scrollTo({ top: 0 });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onStep]);
  const sheets = () => ({
    "Synthèse": [["Indicateur", "N", "N-1"], ["CA HT", Math.round(d.totals.amountHt), Math.round(d.totals.previousHt)], ["Pièces", d.totals.docs, d.totals.previousDocs], ["Panier moyen HT", d.totals.docs ? Math.round(d.totals.amountHt / d.totals.docs) : "", d.totals.previousDocs ? Math.round(d.totals.previousHt / d.totals.previousDocs) : ""]],
    "Familles": [["Famille", "CA HT N", "CA HT N-1", "Unités N"], ...d.families.map((f) => [f.label, Math.round(f.amountHt), Math.round(f.previousHt), f.qty])],
    "Articles": [["Référence", "Désignation", "Unités", "CA HT"], ...d.articles.map((x) => [x.ref, x.designation, x.qty, Math.round(x.amountHt)])],
    "Mois": [["Mois", "CA HT N", "CA HT N-1"], ...d.months.map((m) => [m.month, Math.round(m.amountHt), Math.round(m.previousHt)])],
  });
  return (
    <Dialog title={`Bilan commercial : ${seller.name}`} side onClose={onClose}
      actions={<>
        <span className="sc-muted" aria-live="polite">{seller.name} · {position}</span>
        <button type="button" className="sc-round" onClick={() => onStep(-1)} aria-label="Vendeur précédent" title="Vendeur précédent (flèche haut)">↑</button>
        <button type="button" className="sc-round" onClick={() => onStep(1)} aria-label="Vendeur suivant" title="Vendeur suivant (flèche bas)">↓</button>
        {d && <ExportMenu title={`Fiche ${seller.name}`} target={card} data={sheets} pdf />}
      </>}>
      <Status state={detail} />
      {d && <SellerSheet sheetRef={card} name={seller.name} data={d} money={money} />}
    </Dialog>
  );
}

function Sellers({ apiBase, money, range, sellers }) {
  const [open, setOpen] = useState(null);
  const openIndex = sellers.findIndex((r) => r.id === open);
  // En boucle : après le dernier, on revient au premier.
  const step = (delta) => setOpen((id) => {
    const i = sellers.findIndex((r) => r.id === id);
    return i < 0 ? id : sellers[(i + delta + sellers.length) % sellers.length].id;
  });
  const total = sellers.reduce((s, r) => s + r.amountHt, 0);
  const max = Math.max(1, ...sellers.map((r) => r.amountHt));
  return (
    <Panel title="CA par vendeur" sub="CA Sage HT · comparé à la même période N-1 · cliquez pour le détail" data={() => [["Vendeur", "CA HT", "CA HT N-1 (même période)", "Évolution %", "Part %", "Pièces"], ...sellers.map((r) => {
      const change = pct(r.amountHt, r.previousHt);
      return [r.name, Math.round(r.amountHt), Math.round(n(r.previousHt)), change === null ? "" : Math.round(change * 10) / 10, total ? Math.round((r.amountHt / total) * 1000) / 10 : 0, r.docs];
    })]}>
      <div className="sc-fill">{sellers.map((r) => (
        <button type="button" className="sc-seller" key={r.id} onClick={() => setOpen(r.id)}>
          <span className="sc-avatar">{r.name.charAt(0)}</span>
          <div><b>{r.name}</b><p>{fmt(total ? (r.amountHt / total) * 100 : 0, 1)} % du CA · {fmt(r.docs)} pièces</p><div className="sc-track"><i style={{ width: `${(r.amountHt / max) * 100}%` }} /></div></div>
          <div className="sc-seller-amount"><b>{money(Math.round(r.amountHt))}</b><small>N-1 : {money(Math.round(n(r.previousHt)))}</small><small><Change now={r.amountHt} before={r.previousHt} /></small></div>
        </button>
      ))}</div>
      {!sellers.length && <p className="sc-muted">Aucune vente sur la période.</p>}
      {openIndex >= 0 && <SellerDialog apiBase={apiBase} money={money} range={range} seller={sellers[openIndex]} position={`${openIndex + 1} / ${sellers.length}`} onStep={step} onClose={() => setOpen(null)} />}
    </Panel>
  );
}

function Heatmap({ money, cells }) {
  const [metric, setMetric] = useState("amountHt");
  const [selected, setSelected] = useState(null);
  if (!cells.length) return <Panel title="Activité par jour et heure"><p className="sc-muted">Aucun règlement de caisse sur la période.</p></Panel>;
  const byKey = new Map(cells.map((c) => [`${c.weekday}-${c.hour}`, c]));
  const first = Math.min(...cells.map((c) => c.hour));
  const last = Math.max(...cells.map((c) => c.hour));
  const hours = Array.from({ length: last - first + 1 }, (_, i) => first + i);
  const max = Math.max(1, ...cells.map((c) => c[metric]));
  const detail = (c, day, hour) => `${DAYS[day]} ${hour} h : ${money(Math.round(c?.amountHt || 0))} · ${fmt(c?.tickets)} règlement(s)`;
  return (
    <Panel title="Activité par jour et heure" sub="Encaissements au passage en caisse, cumulés sur la période"
      data={() => Object.fromEntries([["Montant encaissé", "amountHt"], ["Règlements", "tickets"]].map(([sheet, k]) => [sheet, [["Jour", ...hours.map((h) => `${h} h`)], ...DAYS.map((label, day) => [label, ...hours.map((h) => Math.round(n(byKey.get(`${day}-${h}`)?.[k])))])]]))}
      aside={<select value={metric} onChange={(e) => setMetric(e.target.value)} aria-label="Mesure affichée"><option value="amountHt">Montant encaissé</option><option value="tickets">Nombre de règlements</option></select>}>
      <div className="sc-table-wrap">
        <div className="sc-heat" style={{ gridTemplateColumns: `80px repeat(${hours.length}, minmax(34px, 1fr))` }}>
          <span />{hours.map((h) => <span className="sc-heat-hour" key={h}>{h}h</span>)}
          {DAYS.map((label, day) => (
            <React.Fragment key={label}>
              <span className="sc-muted">{label}</span>
              {hours.map((hour) => {
                const c = byKey.get(`${day}-${hour}`);
                const share = Math.max(0, n(c?.[metric])) / max;
                const key = `${day}-${hour}`;
                return <button type="button" key={key} className={`sc-cell${selected?.key === key ? " on" : ""}`} title={detail(c, day, hour)} aria-label={detail(c, day, hour)}
                  style={{ background: `rgba(204, 0, 108, ${0.08 + share * 0.92})` }} onClick={() => setSelected({ key, text: detail(c, day, hour) })} />;
              })}
            </React.Fragment>
          ))}
        </div>
      </div>
      <p className="sc-muted">{selected?.text || "Sélectionnez une case pour voir le détail."}</p>
    </Panel>
  );
}

function Ruptures({ money, stock }) {
  return (
    <Panel title="Ruptures à traiter" sub="Articles vendus sur 90 jours et sans stock" data={() => [["Référence", "Désignation", "Vendus en 90 j", "CA mensuel exposé (estimation)"], ...stock.ruptures.map((r) => [r.ref, r.designation, r.qty90, Math.round(r.monthlyAmountHt)])]}>
      <div className="sc-risk"><div><b>CA mensuel exposé (estimation)</b><span>{fmt(stock.ruptureCount)} article(s) en rupture</span></div><strong>{money(Math.round(stock.monthlyAmountAtRisk))}</strong></div>
      <div className="sc-fill">{stock.ruptures.map((r) => <div className="sc-row" key={r.ref}><div><b>{r.designation || r.ref}</b><p>{r.ref} · {fmt(r.qty90)} vendus en 90 j</p></div><b>{money(Math.round(r.monthlyAmountHt))} / mois</b></div>)}</div>
      <p className="sc-muted">Moyenne de 30 jours des articles en rupture : une estimation, pas une perte constatée.</p>
    </Panel>
  );
}

function Rotation({ money, families }) {
  return (
    <Panel title="Rotation du stock" sub="Coût des ventes sur 12 mois / stock actuel au coût" data={() => [["Famille", "Coût des ventes 12 mois", "Stock au coût", "Rotation par an"], ...families.map((x) => [x.label, Math.round(x.cogs), Math.round(x.stockValue), Math.round(x.rotation * 100) / 100])]}>
      <div className="sc-tiles">{families.slice(0, 6).map((f) => <div className="sc-box" key={f.code}><span className="sc-muted">{f.label}</span><b>{fmt(f.rotation, 1)}× par an</b><small className="sc-muted">Stock au coût : {money(Math.round(f.stockValue))}</small></div>)}</div>
    </Panel>
  );
}

const PROMO_SORTS = { source: null, ca: "impactCa", volume: "deltaPct", margin: "impactMargin", roi: "roi" };

function Promotions({ money, promo }) {
  const { performance, summary } = promo;
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [sort, setSort] = useState("source");
  const [full, setFull] = useState(false);
  const [detail, setDetail] = useState(null);
  const name = (row) => row?.promo?.intitule || `Promo #${row.id}`;
  const day = (s) => (s ? new Date(s).toLocaleDateString("fr-FR") : "—");
  const period = (row) => (row.periods ? `${day(row.periods.duringStart)} — ${day(row.periods.duringEnd)}` : "Période non renseignée");
  const firstLoad = performance.loading && !performance.rows.length;
  const missing = performance.rows.filter((r) => !r.periods).length;
  const rows = performance.rows
    .filter((r) => (filter === "all" || (filter === "valid") === !!r.periods) && name(r).toLowerCase().includes(search.trim().toLowerCase()))
    .sort((a, b) => (PROMO_SORTS[sort] ? n(b[PROMO_SORTS[sort]]) - n(a[PROMO_SORTS[sort]]) : 0));
  const roi = (v) => (v === null || v === undefined ? "N/D" : `${fmt(v, 2)}×`);
  const columns = [
    ["Promotion", (r) => <><b>{name(r)}</b><br /><span className="sc-muted">{period(r)}</span></>],
    ["Remise", (r) => `${fmt(r.promo?.remise)} %`], ["Articles", (r) => fmt(r.articles)], ["Avant", (r) => fmt(r.before)], ["Pendant", (r) => fmt(r.during)],
    ["Évolution", (r) => <span className={r.periods ? tone(r.deltaPct) : ""}>{r.periods ? pctLabel(r.deltaPct) : "N/D"}</span>],
    ["Impact CA", (r) => <span className={tone(r.impactCa)}>{money(Math.round(r.impactCa))}</span>],
    ["ROI", (r) => roi(r.roi)],
    ...(full ? [["Impact marge", (r) => <span className={tone(r.impactMargin)}>{money(Math.round(r.impactMargin))}</span>], ["Stock", (r) => fmt(r.stock)]] : []),
  ];
  const volumeMax = Math.max(1, summary.before, summary.during);
  const promoSheet = () => [["Promotion", "Période", "Remise %", "Articles", "Avant", "Pendant", "Évolution %", "Impact CA", "Impact marge", "ROI", "Stock"],
    ...rows.map((r) => [name(r), period(r), n(r.promo?.remise), r.articles, r.before, r.during, r.periods && r.deltaPct !== null ? Math.round(n(r.deltaPct) * 10) / 10 : "", Math.round(r.impactCa), Math.round(r.impactMargin), r.roi ?? "", r.stock])];
  return (
    <Panel data={promoSheet} title="Performances des promotions" sub="Comparatif avant et pendant les opérations commerciales" aside={<span className="sc-badge">{firstLoad ? "Chargement…" : `${summary.promotions} promotion(s)`}</span>}>
      {performance.loading && <p className="sc-muted">Calcul des performances…</p>}
      {performance.error && <p className="sc-down">{performance.error}</p>}
      <div className="sc-kpis">
        <Kpi loading={firstLoad} data={promoSheet} label="Impact sur le CA" value={<span className={tone(summary.impactCa)}>{signed(summary.impactCa)} F</span>} foot={`${fmt(summary.articles)} articles`} />
        <Kpi loading={firstLoad} data={promoSheet} label="Évolution volume" value={<span className={tone(summary.deltaPct)}>{pctLabel(summary.deltaPct)}</span>} foot={`${signed(summary.delta)} unités`} />
        <Kpi loading={firstLoad} data={promoSheet} label="Impact marge" value={<span className={tone(summary.impactMargin)}>{signed(summary.impactMargin)} F</span>} foot="Estimation sur les prix catalogue" />
        <Kpi loading={firstLoad} data={promoSheet} label="ROI estimé" value={roi(summary.roi)} foot="Impact marge / coût des remises" />
      </div>
      <div className="sc-split">
        <div>
          {[["Ventes avant", summary.before, "sc-prior"], ["Ventes pendant", summary.during, ""]].map(([label, value, cls]) => (
            <div className="sc-bar-row" key={label}><span>{label}</span><div className="sc-track"><i className={cls} style={{ width: `${(value / volumeMax) * 100}%` }} /></div><b>{firstLoad ? <LoadingValue width="2em" /> : fmt(value)}</b></div>
          ))}
        </div>
        {missing > 0 && <div className="sc-note"><b>{missing} promotion(s) sans période valide</b><p>Renseignez leurs dates dans Sage pour obtenir la comparaison avant / pendant.</p></div>}
      </div>
      <div className="sc-actions sc-controls">
        <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Rechercher une promotion…" aria-label="Rechercher une promotion" />
        <select value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filtrer"><option value="all">Toutes les promotions</option><option value="valid">Période renseignée</option><option value="missing">Sans période valide</option></select>
        <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Trier"><option value="source">Ordre d’origine</option><option value="ca">Impact CA</option><option value="volume">Évolution volume</option><option value="margin">Impact marge</option><option value="roi">ROI</option></select>
        <button type="button" className="sc-btn sc-btn-outline" onClick={() => setFull((v) => !v)}>{full ? "Vue simple" : "Vue détaillée"}</button>
      </div>
      <div className="sc-table-wrap">
        <table>
          <thead><tr>{columns.map(([h]) => <th key={h}>{h}</th>)}</tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.id} tabIndex={0} className="sc-click" onClick={() => setDetail(r)} onKeyDown={(e) => { if (e.key === "Enter") setDetail(r); }}>
              {columns.map(([h, cell]) => <td key={h}>{cell(r)}</td>)}
            </tr>
          ))}</tbody>
        </table>
      </div>
      {!performance.loading && !rows.length && <p className="sc-muted">Aucune promotion à afficher.</p>}
      {detail && (
        <Dialog title={name(detail)} onClose={() => setDetail(null)}>
          <Rows rows={[["Période", period(detail)], ["Remise", `${fmt(detail.promo?.remise)} %`], ["Articles", fmt(detail.articles)], ["Ventes avant", fmt(detail.before)], ["Ventes pendant", fmt(detail.during)], ["Impact CA", money(Math.round(detail.impactCa))], ["Impact marge", money(Math.round(detail.impactMargin))], ["ROI", roi(detail.roi)], ["Stock", fmt(detail.stock)]]} />
          {detail.error && <p className="sc-down">{detail.error}</p>}
        </Dialog>
      )}
    </Panel>
  );
}

const Bars = ({ items, money }) => {
  const max = Math.max(1, ...items.map((x) => x.amountHt));
  return <div>{items.map((x) => (
    <div className="sc-bar-row" key={x.label}>
      <span>{x.label}<small className="sc-muted"> · {fmt(x.orders)} cde</small></span><div className="sc-track"><i style={{ width: `${(x.amountHt / max) * 100}%` }} /></div><b>{money(Math.round(x.amountHt))}</b>
    </div>
  ))}</div>;
};
const barSheet = (title, items) => () => [[title, "Commandes", "CA HT"], ...items.map((x) => [x.label, x.orders, Math.round(x.amountHt)])];

const SLICES = ["#1457c9", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#8a8f98"];

// Anneau des règlements : les 5 premiers modes, le reste regroupé sous « Autres ».
function PaymentDonut({ payments, money }) {
  const rest = payments.slice(5);
  const slices = rest.length > 1
    ? [...payments.slice(0, 5), rest.reduce((a, p) => ({ ...a, orders: a.orders + p.orders, amountHt: a.amountHt + p.amountHt }), { label: "Autres", orders: 0, amountHt: 0 })]
    : payments;
  const total = slices.reduce((s, p) => s + p.amountHt, 0);
  if (!(total > 0)) return <p className="sc-muted">Aucun règlement sur la période.</p>;
  let start = 0;
  return (
    <div className="sc-donut">
      <svg viewBox="0 0 120 120" role="img" aria-label="Répartition du CA web par mode de règlement">
        {slices.map((p, i) => {
          const share = (p.amountHt / total) * 100;
          const offset = 25 - start;
          start += share;
          return <circle key={p.label} cx="60" cy="60" r="46" pathLength="100" stroke={SLICES[i]} strokeDasharray={`${share} ${100 - share}`} strokeDashoffset={offset}><title>{`${p.label} : ${money(Math.round(p.amountHt))} (${fmt(share, 1)} %)`}</title></circle>;
        })}
        <text x="60" y="62">{fmt(slices.reduce((s, p) => s + p.orders, 0))}</text>
        <text x="60" y="76" className="sc-donut-sub">commandes</text>
      </svg>
      <div className="sc-donut-legend">{slices.map((p, i) => (
        <div className="sc-row" key={p.label}>
          <div><b><i style={{ background: SLICES[i] }} />{p.label}</b><p>{fmt(p.orders)} commandes · {fmt((p.amountHt / total) * 100, 1)} %</p></div>
          <b>{money(Math.round(p.amountHt))}</b>
        </div>
      ))}</div>
    </div>
  );
}

// Vue PrestaShop : CA mensuel déjà calculé par le SalesModule, commandes et articles lus sur la boutique.
function Web({ pending, apiBase, money, products, onOpenProduct, onOpenOrders, range, rows, rowsN1, priorRows, total, totalN1, totalStore, selectedMonth, onSelectMonth }) {
  const summary = useJson(range ? `${apiBase}/prestashop/sales-summary?from=${range.from}&to=${range.to}` : "");
  const [detail, setDetail] = useState(null);
  const data = summary.data;
  const byRef = indexProducts(products);
  const articles = (data?.articles || []).map((a) => {
    const product = byRef.get(a.ref.toUpperCase());
    return { ...a, product, image: product?.productImageUrl || product?.imageProxyUrl || product?.imageUrl || "" };
  });
  const delta = total - totalN1;
  const sheet = () => monthlySheet(rows, rowsN1, "Web");
  const articleSheet = data ? () => [["Référence", "Désignation", "Unités vendues", "CA HT"], ...articles.map((a) => [a.ref, a.designation, a.qty, Math.round(a.amountHt)])] : undefined;
  const paymentSheet = data ? () => [["Paiement", "Commandes", "CA HT"], ...data.payments.map((p) => [p.label, p.orders, Math.round(p.amountHt)])] : undefined;
  return (<>
    <div className="sc-kpis">
      <Kpi data={sheet} loading={pending.web} label="Chiffre d’affaires PrestaShop" value={money(total)} foot="CA HT · voir les commandes" feature onClick={onOpenOrders} />
      <Kpi data={sheet} loading={pending.web} label="Même période N-1" value={totalN1 ? money(totalN1) : "N/D"} foot={totalN1 ? <span className={tone(delta)}>{signed(delta)} F · {pctLabel(pct(total, totalN1))}</span> : "Pas de comparaison N-1 complète"} />
      <Kpi data={sheet} loading={pending.web || pending.sage} label="Part du web" value={total + totalStore > 0 ? `${fmt((total / (total + totalStore)) * 100, 1)} %` : "N/D"} foot={`Magasin sur la période : ${money(totalStore)}`} />
      <Kpi data={paymentSheet} loading={summary.loading} label="Panier moyen HT" value={data?.orders ? money(Math.round(data.amountHt / data.orders)) : "—"} foot={data ? `${fmt(data.orders)} commandes · ${fmt(data.qty)} articles` : summary.error || "Chargement…"} />
    </div>
    {data?.weekdays && (
      <div className="sc-kpis">
        <Kpi data={indicator("Clients", data.customers, `${data.repeatCustomers} avec plusieurs commandes`)} label="Clients" value={fmt(data.customers)} foot={`${fmt(data.repeatCustomers)} avec plusieurs commandes`} />
        <Kpi data={indicator("Articles par commande", data.orders ? Math.round((data.qty / data.orders) * 10) / 10 : "")} label="Articles par commande" value={data.orders ? fmt(data.qty / data.orders, 1) : "—"} foot="Unités / commandes" />
        <Kpi data={indicator("Remises HT", Math.round(data.discountsHt), `Port HT : ${Math.round(data.shippingHt)}`)} label="Remises accordées HT" value={money(Math.round(data.discountsHt))} foot={`Port facturé : ${money(Math.round(data.shippingHt))}`} />
        <Kpi data={indicator("Commandes non validées", data.invalidOrders, Math.round(data.invalidHt))} label="Commandes non validées" value={fmt(data.invalidOrders)} foot={`${money(Math.round(data.invalidHt))} HT non encaissés`} />
      </div>
    )}
    {pending.web ? <Panel title="Chiffre d’affaires mensuel"><LoadingRows rows={5} /></Panel> : (<>
      <Goals money={money} rows={rows} priorRows={priorRows} source="Web" />
      <MonthlyChart money={money} rows={rows} rowsN1={rowsN1} selected={selectedMonth} onSelect={onSelectMonth} source="Web" />
    </>)}
    {data?.weekdays && (<>
      <div className="sc-split">
        <Panel title="Ventes par jour de la semaine" sub="Date de la commande · CA HT" data={barSheet("Jour", data.weekdays.map((x, i) => ({ ...x, label: DAYS[i] })))}>
          <Bars money={money} items={data.weekdays.map((x, i) => ({ ...x, label: DAYS[i] }))} />
        </Panel>
        <Panel title="Ventes par tranche horaire" sub="Heure de la commande · CA HT" data={barSheet("Tranche", data.slots)}>
          <Bars money={money} items={data.slots} />
        </Panel>
      </div>
      <Panel title="Montant des paniers" sub="Commandes validées par tranche HT" data={barSheet("Panier HT", data.baskets)}>
        <Bars money={money} items={data.baskets} />
      </Panel>
    </>)}
    <div className="sc-split sc-split-wide">
      <Panel title="Meilleures ventes en ligne" sub="Commandes validées sur la période · CA HT" data={articleSheet}>
        <Status state={summary} />
        <div>{articles.map((a) => (
          <button type="button" className="sc-web-article" key={a.ref || a.designation} onClick={() => setDetail(a)}>
            <span className="sc-web-thumb">{a.image ? <img src={a.image} alt="" loading="lazy" /> : null}</span>
            <span><b>{a.designation}</b><small className="sc-muted">{a.ref || "Sans référence"} · {fmt(a.qty)} vendus</small></span>
            <strong>{money(Math.round(a.amountHt))}</strong>
          </button>
        ))}</div>
        {data && !articles.length && <p className="sc-muted">Aucune vente en ligne sur la période.</p>}
      </Panel>
      <Panel title="Répartition par mode de règlement" sub="Commandes validées sur la période · CA HT" data={paymentSheet}>
        <Status state={summary} />
        {data && <PaymentDonut payments={data.payments} money={money} />}
      </Panel>
    </div>
    {detail && (
      <Dialog web title={detail.designation} onClose={() => setDetail(null)}>
        <Rows rows={[["Référence", detail.ref || "—"], ["Unités vendues", fmt(detail.qty)], ["CA HT", money(Math.round(detail.amountHt))]]} />
        {onOpenProduct && detail.product && <button type="button" className="sc-btn" onClick={() => onOpenProduct(detail.product)}>Ouvrir la fiche</button>}
      </Dialog>
    )}
  </>);
}

export default function SalesCollection({
  apiBase, money, products, onOpenProduct, promo, periodMode, onPeriodMode, periodValue, periodOptions, onPeriodValue, periodLabel,
  rows, rowsN1, total, totalN1, totalPresta, selectedMonth, onSelectMonth, range, segments, day, onOpenPayments, onOpenSage, onOpenWeb, onOpenSegments, onOpenLive,
  totalPrestaN1, sageN1, pending = {}, priorRows = [], customCards, renderMobileCard, fixText = (v) => v,
}) {
  const [tab, setTab] = useState("synthese");
  const weekToDate = useWeekToDate(apiBase, !!renderMobileCard); // carte en tête de la Synthèse, sur téléphone
  const [channel, setChannel] = useState("store"); // store (Sage) | web (PrestaShop)
  const isWeb = channel === "web";
  const webRows = rows.map((r) => ({ ...r, sageAmount: r.prestaAmount }));
  const webRowsN1 = rowsN1.map((r) => r && { ...r, sageAmount: r.prestaAmount });
  const webPriorRows = priorRows.map((r) => ({ ...r, sageAmount: r.prestaAmount }));
  const delta = total - totalN1;
  const deltaPct = pct(total, totalN1);
  const latest = rows[rows.length - 1] || {};
  const latestN1 = rowsN1[rowsN1.length - 1];
  const monthLabel = monthName(latest.yearMonth, { month: "long" });
  const segmentTotals = segments?.totals || {};

  const insights = [];
  const monthChange = pct(latest.sageAmount, latestN1?.sageAmount);
  if (monthChange !== null && monthChange < 0) insights.push({ title: `CA ${monthLabel} en retrait`, text: `${money(latest.sageAmount)} contre ${money(latestN1.sageAmount)} sur le mois N-1 complet.`, value: pctLabel(monthChange), tone: "sc-down" });
  const best = [...promo.performance.rows].filter((r) => r.roi !== null && r.roi > 0).sort((a, b) => b.roi - a.roi)[0];
  if (best) insights.push({ title: best.promo?.intitule || "Meilleure promotion", text: `${signed(best.delta)} unités, meilleur ROI estimé.`, value: `${fmt(best.roi, 2)}×`, tone: "sc-up" });
  const missing = promo.performance.rows.filter((r) => !r.periods).length;
  if (missing) insights.push({ title: "Promotions sans dates", text: "Comparaison indisponible tant que la période n’est pas renseignée.", value: `${missing} / ${promo.performance.rows.length}`, tone: "" });

  const exportCsv = () => {
    const data = isWeb ? monthlySheet(webRows, webRowsN1, "Web") : [["Mois", "CA Sage HT N", "CA Sage HT N-1"], ...rows.map((r, i) => [r.yearMonth, Math.round(n(r.sageAmount)), rowsN1[i] ? Math.round(n(rowsN1[i].sageAmount)) : ""]),
      [], ["Promotion", "Ventes avant", "Ventes pendant", "Impact CA", "Impact marge"], ...promo.performance.rows.map((r) => [r.promo?.intitule || r.id, r.before, r.during, Math.round(r.impactCa), Math.round(r.impactMargin)])];
    // Un texte commençant par = + @ serait lu comme une formule par Excel ; les nombres restent tels quels.
    const cell = (c) => `"${(typeof c === "string" ? c.replace(/^[=+\-@]/, "'$&") : String(c ?? "")).replace(/"/g, '""')}"`;
    const text = data.map((line) => line.map(cell).join(";")).join("\r\n");
    const url = URL.createObjectURL(new Blob(["\uFEFF" + text], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url; link.download = `ventes-${isWeb ? "prestashop-" : ""}${periodValue}.csv`; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className={`sc-root${isWeb ? " sc-web" : ""}`}>
      <div className="sc-head sc-nav-line">
        <div className="sc-channel" role="group" aria-label="Canal de vente">
          {[["store", "Magasin"], ["web", "PrestaShop"]].map(([id, label]) => <button type="button" key={id} className={channel === id ? "on" : ""} aria-pressed={channel === id} onClick={() => setChannel(id)}>{label}</button>)}
        </div>
        {!isWeb && <nav className="sc-nav" aria-label="Sections du module Ventes">
          {TABS.map(([id, label]) => <button type="button" key={id} className={tab === id ? "on" : ""} aria-current={tab === id ? "page" : undefined} onClick={() => setTab(id)}>{label}</button>)}
        </nav>}
        <div className="sc-actions">
          <span className="sc-muted">{periodLabel}</span>
          <select value={periodMode} onChange={(e) => onPeriodMode(e.target.value)} aria-label="Type de période"><option value="fiscal">Exercice</option><option value="calendar">Année civile</option></select>
          <select value={periodValue} onChange={(e) => onPeriodValue(Number(e.target.value))} aria-label="Période">
            {periodOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
          <button type="button" className="sc-btn" onClick={exportCsv} disabled={isWeb ? pending.web : pending.sage}>Exporter CSV</button>
        </div>
      </div>

      {isWeb && <Web pending={pending} apiBase={apiBase} money={money} products={products} onOpenProduct={onOpenProduct} onOpenOrders={onOpenWeb} range={range}
        rows={webRows} rowsN1={webRowsN1} priorRows={webPriorRows} total={totalPresta} totalN1={totalPrestaN1} totalStore={total} selectedMonth={selectedMonth} onSelectMonth={onSelectMonth} />}
      {!isWeb && tab === "synthese" && (<>
        {renderMobileCard?.(weekToDate)}
        <div className="sc-kpis">
          <Kpi loading={pending.sage} data={() => monthlySheet(rows, rowsN1)} label="Chiffre d’affaires Sage" value={money(total)} foot="CA HT · voir les pièces" feature onClick={onOpenSage} />
          <Kpi loading={pending.sage} data={() => monthlySheet(rows, rowsN1)} label="Même période N-1" value={totalN1 ? money(totalN1) : "N/D"} foot={!sageN1.complete ? "Historique N-1 incomplet" : sageN1.disposalsN1 ? `Dont cessions d’immobilisations : ${money(sageN1.disposalsN1)}` : totalPresta ? `PrestaShop sur la période : ${money(totalPresta)}` : "Mois N-1 complets"} />
          <Kpi loading={pending.sage} data={() => monthlySheet(rows, rowsN1)} label="Écart de chiffre d’affaires" value={totalN1 ? <span className={tone(delta)}>{signed(delta)} F</span> : "N/D"} foot={<span className={tone(deltaPct)}>{pctLabel(deltaPct)} vs N-1{sageN1.deltaPctExDisposals === null ? "" : ` · hors cessions ${pctLabel(sageN1.deltaPctExDisposals)}`}</span>} />
          <Kpi data={indicator("Encaissements du jour", day.label, day.detail)} loading={day.loading} label="Encaissements du jour" value={day.label} foot={day.detail} onClick={() => onOpenPayments("today")} />
        </div>
        <ProductsInView apiBase={apiBase} money={money} products={products} onOpenProduct={onOpenProduct} />
        <div className="sc-split sc-split-wide">
          {pending.sage ? <Panel title="Chiffre d’affaires mensuel"><LoadingRows rows={5} /></Panel> : <MonthlyChart money={money} rows={rows} rowsN1={rowsN1} selected={selectedMonth} onSelect={onSelectMonth} />}
          <ChannelShare money={money} segments={segmentTotals} onOpen={onOpenSegments} loading={pending.segments} />
        </div>
        {customCards}
      </>)}
      {!isWeb && tab === "objectifs" && pending.sage && <Panel title="Objectifs"><LoadingRows rows={5} /></Panel>}
      {!isWeb && tab === "objectifs" && !pending.sage && (<>
        <Goals money={money} rows={rows} priorRows={priorRows} source="Magasin" />
        <Panel title="À surveiller" sub={`${insights.length} point(s)`} data={() => [["Point", "Détail", "Valeur"], ...insights.map((i) => [i.title, i.text, i.value])]}>
          {insights.map((item) => <div className="sc-row" key={item.title}><div><b>{item.title}</b><p>{item.text}</p></div><b className={item.tone}>{item.value}</b></div>)}
          {!insights.length && <p className="sc-muted">Rien à signaler.</p>}
        </Panel>
      </>)}
      {!isWeb && tab === "quotidien" && <Daily apiBase={apiBase} money={money} day={day} onOpenPayments={onOpenPayments} onOpenLive={onOpenLive} currentMonth={latest} pending={pending} />}
      {!isWeb && tab === "analyse" && <Analysis apiBase={apiBase} money={money} range={range} segments={segmentTotals} products={products} fixText={fixText} pending={pending} />}
      {!isWeb && tab === "promotions" && <Promotions money={money} promo={promo} />}
    </div>
  );
}
