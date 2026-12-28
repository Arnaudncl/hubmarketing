// Écran Ventes (ordinateur) : onglets Synthèse, Objectifs, Quotidien, Analyse, Promotions.
// Uniquement des données réelles Sage / catalogue ; les calculs restent ceux du SalesModule.
import React, { useEffect, useState } from "react";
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

function Dialog({ title, onClose, children }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="sc-overlay" onClick={onClose}>
      <div className="sc-dialog" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="sc-head"><h2>{title}</h2><button type="button" className="sc-round" onClick={onClose} aria-label="Fermer">×</button></div>
        {children}
      </div>
    </div>
  );
}

const Rows = ({ rows }) => rows.map(([k, v]) => <div className="sc-row" key={k}><span>{k}</span><b>{v}</b></div>);

function Kpi({ label, value, foot, feature, onClick }) {
  const Tag = onClick ? "button" : "div";
  return (
    <Tag {...(onClick ? { type: "button", onClick } : {})} className={`sc-kpi${feature ? " sc-kpi-feature" : ""}`}>
      <span className="sc-kpi-label">{label}</span>
      <strong className="sc-kpi-value">{value}</strong>
      <span className="sc-kpi-foot">{foot}</span>
    </Tag>
  );
}

const Panel = ({ title, sub, aside, children }) => (
  <article className="sc-panel">
    <div className="sc-head"><div><h2>{title}</h2>{sub && <p>{sub}</p>}</div>{aside}</div>
    {children}
  </article>
);

const Status = ({ state }) => (state.loading ? <p className="sc-muted">Chargement…</p> : state.error ? <p className="sc-down">{state.error}</p> : null);

function ProductsInView({ apiBase, money, products, onOpenProduct }) {
  const today = new Date();
  const from = iso(new Date(today.getFullYear(), today.getMonth(), 1));
  const state = useJson(`${apiBase}/sage/margin?from=${from}&to=${iso(today)}&limit=5000`);
  const [sort, setSort] = useState("amount");
  const [page, setPage] = useState(0);
  const [detail, setDetail] = useState(null);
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
    <section>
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

function MonthlyChart({ money, rows, rowsN1, selected, onSelect }) {
  const [table, setTable] = useState(false);
  const max = Math.max(1, ...rows.flatMap((r, i) => [n(r.sageAmount), n(rowsN1[i]?.sageAmount)]));
  const index = Math.max(0, rows.findIndex((r) => r.yearMonth === selected));
  const row = rows[index];
  const prior = rowsN1[index];
  return (
    <Panel title="Chiffre d’affaires mensuel" sub="CA Sage HT · N par rapport à N-1"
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
            </button>
          ))}
        </div>
        {row && <div className="sc-strip"><b>{monthName(row.yearMonth, { month: "long", year: "numeric" })}</b><span>N : <b>{money(row.sageAmount)}</b></span><span>N-1 : <b>{prior ? money(prior.sageAmount) : "—"}</b></span><span className={tone(pct(row.sageAmount, prior?.sageAmount))}>{pctLabel(pct(row.sageAmount, prior?.sageAmount))}</span></div>}
      </>)}
    </Panel>
  );
}

function ChannelShare({ money, segments, onOpen }) {
  const retail = segments.retail || {};
  const business = segments.pro || {};
  const total = n(retail.amountHt) + n(business.amountHt);
  const share = total > 0 ? (n(retail.amountHt) / total) * 100 : 0;
  return (
    <Panel title="Répartition du CA" sub="Particuliers et professionnels · Sage">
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

function Goals({ money, totals, insights }) {
  const read = (key, fallback) => { try { return n(localStorage.getItem(key)) || fallback; } catch { return fallback; } };
  const [annual, setAnnual] = useState(() => read("housePremiumAnnualGoal", 240000000));
  const [month, setMonth] = useState(() => read("housePremiumMonthlyGoal", 20000000));
  const save = (key, setter) => (e) => {
    const value = n(e.target.value);
    setter(value);
    if (value > 0) { try { localStorage.setItem(key, String(value)); } catch { /* stockage indisponible */ } }
  };
  const line = (label, actual, target, onChange) => (
    <div className="sc-goal">
      <label><span>{label}</span><input type="number" min="1" step="100000" value={target || ""} onChange={onChange} /></label>
      {target > 0 && <div className="sc-box">
        <div className="sc-tile-line"><strong>{fmt((actual / target) * 100, 1)} %</strong><span className="sc-muted">{money(actual)} / {money(target)}</span></div>
        <div className="sc-track"><i style={{ width: `${Math.min(100, (actual / target) * 100)}%` }} /></div>
        <span className="sc-muted">{actual >= target ? "Objectif atteint" : `Reste ${money(target - actual)}`}</span>
      </div>}
    </div>
  );
  return (
    <div className="sc-split">
      <Panel title="Objectifs commerciaux" sub="Enregistrés sur ce poste">
        {line("Objectif de la période", totals.period, annual, save("housePremiumAnnualGoal", setAnnual))}
        {line(`Objectif ${totals.monthLabel}`, totals.month, month, save("housePremiumMonthlyGoal", setMonth))}
      </Panel>
      <Panel title="À surveiller" sub={`${insights.length} point(s)`}>
        {insights.map((item) => <div className="sc-row" key={item.title}><div><b>{item.title}</b><p>{item.text}</p></div><b className={item.tone}>{item.value}</b></div>)}
        {!insights.length && <p className="sc-muted">Rien à signaler.</p>}
      </Panel>
    </div>
  );
}

function Daily({ apiBase, money, day, onOpenPayments, onOpenLive, currentMonth }) {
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
  const avg = (s) => (s.regs > 0 ? money(Math.round(s.amount / s.regs)) : "—");
  const daysInMonth = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
  const isCurrentMonth = currentMonth.yearMonth === iso(today).slice(0, 7);
  return (<>
    <div className="sc-kpis">
      <Kpi label="Encaissements du jour" value={day.label} foot={day.detail} feature onClick={() => onOpenPayments("today")} />
      <Kpi label="Semaine en cours" value={wait ? "—" : money(current.amount)} foot={wait ? week.error || "Chargement…" : `${fmt(current.regs)} règlements, jusqu’à aujourd’hui`} onClick={() => onOpenPayments("weekCurrent")} />
      <Kpi label="Écart à jours comparables" value={<span className={tone(change)}>{pctLabel(change)}</span>} foot={wait ? "" : `S-1 aux mêmes jours : ${money(sameDays.amount)}`} onClick={() => onOpenPayments("weekCompare")} />
      <Kpi label="Semaine précédente" value={wait ? "—" : money(previous.amount)} foot={wait ? "" : `${fmt(previous.regs)} règlements`} onClick={() => onOpenPayments("weekPrevious")} />
    </div>
    <div className="sc-split">
      <Panel title="Règlement moyen" sub="Montants encaissés / nombre de règlements">
        <div><Rows rows={[["Cette semaine", avg(current)], ["Semaine précédente", avg(previous)]]} /></div>
      </Panel>
      <Panel title="Projection fin de mois" sub="Estimation linéaire sur le CA Sage HT">
        {isCurrentMonth ? (<>
          <p className="sc-big">{money(Math.round((n(currentMonth.sageAmount) / today.getDate()) * daysInMonth))}</p>
          <p className="sc-muted">{money(currentMonth.sageAmount)} réalisés en {today.getDate()} jours sur {daysInMonth}.</p>
        </>) : <p className="sc-muted">Aucune vente ce mois-ci sur la période choisie.</p>}
      </Panel>
    </div>
    <button type="button" className="sc-btn" onClick={() => onOpenLive()}>Produits vendus aujourd’hui</button>
  </>);
}

function Analysis({ apiBase, money, range, segments, topSales, dormant }) {
  const margin = useJson(range ? `${apiBase}/sage/margin?from=${range.from}&to=${range.to}&groupBy=family` : "");
  const insights = useJson(range ? `${apiBase}/sage/sales-insights?from=${range.from}&to=${range.to}` : "");
  const totals = margin.data?.totals;
  const docs = n(segments.retail?.docs) + n(segments.pro?.docs);
  const qty = n(segments.retail?.qty) + n(segments.pro?.qty);
  const amount = n(segments.retail?.amountHt) + n(segments.pro?.amountHt);
  const families = (margin.data?.rows || []).filter((r) => r.amountHt > 0).slice(0, 8);
  const max = Math.max(1, ...families.map((r) => r.amountHt));
  const reliable = n(totals?.costCoveragePct) >= 90;
  return (<>
    <div className="sc-kpis">
      <Kpi label="Panier moyen HT" value={docs ? money(Math.round(amount / docs)) : "—"} foot="CA Sage / documents de vente" feature />
      <Kpi label="Marge commerciale HT" value={totals ? money(totals.marginHt) : "—"} foot={totals ? `${fmt(totals.marginPct, 1)} % · coût connu sur ${fmt(totals.costCoveragePct, 1)} % du CA${reliable ? "" : " : marge incomplète"}` : margin.error || "Chargement…"} />
      <Kpi label="Documents de vente" value={docs ? fmt(docs) : "—"} foot="Sur la période" />
      <Kpi label="Articles par document" value={docs ? fmt(qty / docs, 1) : "—"} foot="Unités / documents" />
    </div>
    <div className="sc-split">
      <Panel title="CA par famille" sub="Familles Sage sur la période">
        <Status state={margin} />
        <div>
          {families.map((r) => (
            <div className="sc-bar-row" key={r.family} title={`Marge ${fmt(r.marginPct, 1)} %`}>
              <span>{r.familyLabel}</span><div className="sc-track"><i style={{ width: `${(r.amountHt / max) * 100}%` }} /></div><b>{money(r.amountHt)}</b>
            </div>
          ))}
        </div>
      </Panel>
      <Panel title="Stock dormant à relancer" sub="En stock, sans vente ou depuis plus de 150 jours">
        <div>{dormant.map((p) => <div className="sc-row" key={p.id}><div><b>{p.name}</b><p>{p.displayRef || p.ref || "—"} · {fmt(p.daysInStock)} j</p></div><b>{fmt(p.stock)} en stock</b></div>)}</div>
      </Panel>
    </div>
    <Status state={insights} />
    {insights.data && (<>
      <div className="sc-split">
        <Sellers money={money} sellers={insights.data.sellers} />
        <StockSignals money={money} stock={insights.data.stock} />
      </div>
      <Heatmap money={money} cells={insights.data.hours} />
    </>)}
    <Panel title="Meilleures ventes" sub="12 derniers mois">
      <div>{topSales.map((p) => <div className="sc-row" key={p.id}><div><b>{p.name}</b><p>{p.displayRef || p.ref || "—"}</p></div><b>{fmt(p.sales)} u.</b></div>)}</div>
    </Panel>
  </>);
}

const DAYS = ["Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi", "Dimanche"];

function Sellers({ money, sellers }) {
  const total = sellers.reduce((s, r) => s + r.amountHt, 0);
  const max = Math.max(1, ...sellers.map((r) => r.amountHt));
  return (
    <Panel title="CA par vendeur" sub="Vendeur indiqué sur la pièce de vente · CA Sage HT">
      <div>{sellers.map((r) => (
        <div className="sc-seller" key={r.id}>
          <span className="sc-avatar">{r.name.charAt(0)}</span>
          <div><b>{r.name}</b><p>{fmt(total ? (r.amountHt / total) * 100 : 0, 1)} % du CA · {fmt(r.docs)} pièces</p><div className="sc-track"><i style={{ width: `${(r.amountHt / max) * 100}%` }} /></div></div>
          <b>{money(Math.round(r.amountHt))}</b>
        </div>
      ))}</div>
      {!sellers.length && <p className="sc-muted">Aucune vente sur la période.</p>}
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

function StockSignals({ money, stock }) {
  return (
    <Panel title="Rotation et ruptures" sub="Rotation sur 12 mois · ruptures d’articles vendus sur 90 jours">
      <div className="sc-risk"><div><b>CA mensuel exposé (estimation)</b><span>{fmt(stock.ruptureCount)} article(s) vendus récemment et sans stock</span></div><strong>{money(Math.round(stock.monthlyAmountAtRisk))}</strong></div>
      <div>{stock.families.slice(0, 6).map((f) => <div className="sc-row" key={f.code}><div><b>{f.label}</b><p>Stock au coût : {money(Math.round(f.stockValue))}</p></div><b>{fmt(f.rotation, 1)}× par an</b></div>)}</div>
      {stock.ruptures.length > 0 && <div><h3>À réapprovisionner en priorité</h3>{stock.ruptures.map((r) => <div className="sc-row" key={r.ref}><div><b>{r.designation || r.ref}</b><p>{r.ref} · {fmt(r.qty90)} vendus en 90 j</p></div><b>{money(Math.round(r.monthlyAmountHt))} / mois</b></div>)}</div>}
      <p className="sc-muted">Rotation = coût des ventes sur 12 mois / stock actuel au coût. Le CA exposé est la moyenne de 30 jours des articles en rupture, pas une perte constatée.</p>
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
  const missing = performance.rows.filter((r) => !r.periods).length;
  const rows = performance.rows
    .filter((r) => (filter === "all" || (filter === "valid") === !!r.periods) && name(r).toLowerCase().includes(search.trim().toLowerCase()))
    .sort((a, b) => (PROMO_SORTS[sort] ? n(b[PROMO_SORTS[sort]]) - n(a[PROMO_SORTS[sort]]) : 0));
  const roi = (v) => (v === null || v === undefined ? "N/D" : `${fmt(v, 2)}×`);
  const columns = [
    ["Promotion", (r) => <><b>{name(r)}</b><br /><span className="sc-muted">{period(r)}</span></>],
    ["Remise", (r) => `${fmt(r.promo?.remise)} %`], ["Articles", (r) => fmt(r.articles)], ["Avant", (r) => fmt(r.before)], ["Pendant", (r) => fmt(r.during)],
    ["Évolution", (r) => <span className={tone(r.deltaPct)}>{r.periods ? pctLabel(r.deltaPct) : "N/D"}</span>],
    ["Impact CA", (r) => <span className={tone(r.impactCa)}>{money(Math.round(r.impactCa))}</span>],
    ["ROI", (r) => roi(r.roi)],
    ...(full ? [["Impact marge", (r) => <span className={tone(r.impactMargin)}>{money(Math.round(r.impactMargin))}</span>], ["Stock", (r) => fmt(r.stock)]] : []),
  ];
  const volumeMax = Math.max(1, summary.before, summary.during);
  return (
    <Panel title="Performances des promotions" sub="Comparatif avant et pendant les opérations commerciales" aside={<span className="sc-badge">{summary.promotions} promotion(s)</span>}>
      {performance.loading && <p className="sc-muted">Calcul des performances…</p>}
      {performance.error && <p className="sc-down">{performance.error}</p>}
      <div className="sc-kpis">
        <Kpi label="Impact sur le CA" value={<span className={tone(summary.impactCa)}>{signed(summary.impactCa)} F</span>} foot={`${fmt(summary.articles)} articles`} />
        <Kpi label="Évolution volume" value={<span className={tone(summary.deltaPct)}>{pctLabel(summary.deltaPct)}</span>} foot={`${signed(summary.delta)} unités`} />
        <Kpi label="Impact marge" value={<span className={tone(summary.impactMargin)}>{signed(summary.impactMargin)} F</span>} foot="Estimation sur les prix catalogue" />
        <Kpi label="ROI estimé" value={roi(summary.roi)} foot="Impact marge / coût des remises" />
      </div>
      <div className="sc-split">
        <div>
          {[["Ventes avant", summary.before, "sc-prior"], ["Ventes pendant", summary.during, ""]].map(([label, value, cls]) => (
            <div className="sc-bar-row" key={label}><span>{label}</span><div className="sc-track"><i className={cls} style={{ width: `${(value / volumeMax) * 100}%` }} /></div><b>{fmt(value)}</b></div>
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

export default function SalesCollection({
  apiBase, money, products, onOpenProduct, promo, periodMode, onPeriodMode, periodValue, periodOptions, onPeriodValue, periodLabel,
  rows, rowsN1, total, totalN1, totalPresta, selectedMonth, onSelectMonth, range, segments, day, onOpenPayments, onOpenSage, onOpenSegments, onOpenLive,
  topSales, dormant, customCards,
}) {
  const [tab, setTab] = useState("synthese");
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
    const data = [["Mois", "CA Sage HT N", "CA Sage HT N-1"], ...rows.map((r, i) => [r.yearMonth, Math.round(n(r.sageAmount)), rowsN1[i] ? Math.round(n(rowsN1[i].sageAmount)) : ""]),
      [], ["Promotion", "Ventes avant", "Ventes pendant", "Impact CA", "Impact marge"], ...promo.performance.rows.map((r) => [r.promo?.intitule || r.id, r.before, r.during, Math.round(r.impactCa), Math.round(r.impactMargin)])];
    // Un texte commençant par = + @ serait lu comme une formule par Excel ; les nombres restent tels quels.
    const cell = (c) => `"${(typeof c === "string" ? c.replace(/^[=+\-@]/, "'$&") : String(c ?? "")).replace(/"/g, '""')}"`;
    const text = data.map((line) => line.map(cell).join(";")).join("\r\n");
    const url = URL.createObjectURL(new Blob(["\uFEFF" + text], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url; link.download = `ventes-${periodValue}.csv`; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="sc-root">
      <div className="sc-head">
        <h1>Ventes</h1>
        <button type="button" className="sc-btn" onClick={exportCsv}>Exporter CSV</button>
      </div>
      <div className="sc-head sc-nav-line">
        <nav className="sc-nav" aria-label="Sections du module Ventes">
          {TABS.map(([id, label]) => <button type="button" key={id} className={tab === id ? "on" : ""} aria-current={tab === id ? "page" : undefined} onClick={() => setTab(id)}>{label}</button>)}
        </nav>
        <div className="sc-actions">
          <span className="sc-muted">{periodLabel}</span>
          <select value={periodMode} onChange={(e) => onPeriodMode(e.target.value)} aria-label="Type de période"><option value="fiscal">Exercice</option><option value="calendar">Année civile</option></select>
          <select value={periodValue} onChange={(e) => onPeriodValue(Number(e.target.value))} aria-label="Période">
            {periodOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </div>
      </div>

      {tab === "synthese" && (<>
        <div className="sc-kpis">
          <Kpi label="Chiffre d’affaires Sage" value={money(total)} foot="CA HT · voir les pièces" feature onClick={onOpenSage} />
          <Kpi label="Même période N-1" value={totalN1 ? money(totalN1) : "N/D"} foot={totalPresta ? `PrestaShop sur la période : ${money(totalPresta)}` : "Mois N-1 complets"} />
          <Kpi label="Écart de chiffre d’affaires" value={totalN1 ? <span className={tone(delta)}>{signed(delta)} F</span> : "N/D"} foot={<span className={tone(deltaPct)}>{pctLabel(deltaPct)} vs N-1</span>} />
          <Kpi label="Encaissements du jour" value={day.label} foot={day.detail} onClick={() => onOpenPayments("today")} />
        </div>
        <ProductsInView apiBase={apiBase} money={money} products={products} onOpenProduct={onOpenProduct} />
        <div className="sc-split sc-split-wide">
          <MonthlyChart money={money} rows={rows} rowsN1={rowsN1} selected={selectedMonth} onSelect={onSelectMonth} />
          <ChannelShare money={money} segments={segmentTotals} onOpen={onOpenSegments} />
        </div>
        {customCards}
      </>)}
      {tab === "objectifs" && <Goals money={money} totals={{ period: total, month: n(latest.sageAmount), monthLabel }} insights={insights} />}
      {tab === "quotidien" && <Daily apiBase={apiBase} money={money} day={day} onOpenPayments={onOpenPayments} onOpenLive={onOpenLive} currentMonth={latest} />}
      {tab === "analyse" && <Analysis apiBase={apiBase} money={money} range={range} segments={segmentTotals} topSales={topSales} dormant={dormant} />}
      {tab === "promotions" && <Promotions money={money} promo={promo} />}
    </div>
  );
}
