// Écran Gestion (gérants) : résultat estimé, charges et produits, trésorerie. Comptabilité Sage, lecture seule.
// Mêmes cartes, fenêtres et téléchargements que l'écran Ventes ; accent rouge, N en noir, N-1 en gris.
import React, { useEffect, useRef, useState } from "react";
import { Dialog, Kpi, Panel, Status } from "./SalesCollection.jsx";
import { LoadingRows } from "./LoadingValue.jsx";
import { accountTotals, breakEven, change, lateFamilies, natureMoves, sumMonths, ticks } from "./financeMath.js";
import { useJson } from "./useJson.js";
import "./FinanceModule.css";

const TABS = [["overview", "Vue d’ensemble"], ["charges", "Charges et produits"], ["treasury", "Trésorerie"]];
const fmt = (v, digits = 0) => Number(v || 0).toLocaleString("fr-FR", { maximumFractionDigits: digits });
const millions = (v) => `${(Math.round(v / 1e5) / 10 || 0).toLocaleString("fr-FR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} M`;
const signedM = (v) => `${v > 0 ? "+" : ""}${millions(v)}`;
const inMillions = (v) => millions(v).slice(0, -2); // sous un graphique dont le titre donne l’unité
const fixed2 = (v) => v.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pctText = (v) => (v === null ? "N/D" : `${v > 0 ? "+" : ""}${fmt(v, 1)} %`);
const monthName = (ym, opts = { month: "long", year: "numeric" }) => { const [y, m] = ym.split("-").map(Number); return new Date(y, m - 1, 1).toLocaleDateString("fr-FR", opts); };
const short = (ym) => monthName(ym, { month: "short" });
const dayName = (day) => (day ? new Date(`${day}T00:00:00`).toLocaleDateString("fr-FR", { day: "numeric", month: "long" }) : "—");
const lastDay = (ym) => { const [y, m] = ym.split("-").map(Number); return `${ym}-${String(new Date(y, m, 0).getDate()).padStart(2, "0")}`; };
const good = (v, upIsGood = true) => (!v ? "" : (v > 0) === upIsGood ? "sc-up" : "sc-down");
const Delta = ({ now, before, upIsGood = true }) => { const c = change(now, before); return <span className={good(c, upIsGood)}>{pctText(c)}</span>; };
const r = Math.round;

const ICONS = {
  result: <path d="M4 19V9m6 10V5m6 14v-7M3 21h18" />,
  bank: <path d="M3 10 12 4l9 6M5 10v8m5-8v8m4-8v8m5-8v8M3 21h18" />,
  charges: <path d="M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6" />,
  products: <path d="M4 17 10 11l4 4 6-8M15 7h5v5" />,
  watch: <path d="M12 4 2.5 20h19zM12 10v4m0 3v.01" />,
  loan: <path d="M12 21a9 9 0 1 1 9-9M12 7v5l3 2M16 19h6m-3-3v6" />,
};

// Bandeau de section : pastille, titre, chiffres clés sur la même ligne.
function Band({ icon, title, stats = [] }) {
  return (
    <div className="fi-band">
      <span className="fi-disc" aria-hidden="true"><svg viewBox="0 0 24 24">{ICONS[icon]}</svg></span>
      <h2>{title}</h2>
      <dl>{stats.map(([k, v, cls]) => <div key={k}><dt>{k}</dt><dd className={cls || ""}>{v}</dd></div>)}</dl>
    </div>
  );
}

const Legend = ({ items }) => <div className="fi-legend">{items.map(([label, cls]) => <span key={label}><i className={cls} />{label}</span>)}</div>;

// Deux colonnes par mois, sur une seule échelle. rows : { key, a, b, foot, footClass, partial, tip }.
function PairChart({ rows, names, classes = ["fi-ink", "fi-red"], selected, onSelect, footLabel }) {
  const scale = ticks(0, Math.max(1, ...rows.flatMap((x) => [x.a, x.b])));
  const max = scale[scale.length - 1];
  return (<>
    <div className="fi-scroll"><div className={rows.length > 7 ? "fi-many" : ""}>
    <div className="fi-pair">
      <div className="fi-axis" aria-hidden="true">{scale.map((v) => <span key={v} style={{ bottom: `${(v / max) * 100}%` }}>{fmt(v / 1e6, 2)}</span>)}</div>
      <div className="fi-plot">
        {scale.map((v) => <i className="fi-grid" key={v} style={{ bottom: `${(v / max) * 100}%` }} />)}
        {rows.map((x) => {
          const Tag = onSelect ? "button" : "div";
          const tip = `${monthName(x.key)}${x.partial ? " (provisoire)" : ""}\n${names[0]} : ${millions(x.a)}\n${names[1]} : ${millions(x.b)}${footLabel ? `\n${footLabel} : ${x.foot}${/\d$/.test(x.foot) ? " M" : ""}` : ""}`;
          return (
            <Tag key={x.key} {...(onSelect ? { type: "button", onClick: () => onSelect(x.key), "aria-pressed": selected === x.key } : { tabIndex: 0 })}
              className={`fi-col${selected === x.key ? " on" : ""}${x.partial ? " fi-partial" : ""}`} aria-label={tip.replace(/\n/g, ", ")} data-tip={tip}>
              <i className={classes[0]} style={{ height: `${(Math.max(0, x.a) / max) * 100}%` }} />
              <i className={classes[1]} style={{ height: `${(Math.max(0, x.b) / max) * 100}%` }} />
            </Tag>
          );
        })}
      </div>
    </div>
    <div className="fi-feet">{rows.map((x) => <span key={x.key}><small>{short(x.key)}{x.partial ? " *" : ""}</small>{x.foot && <b className={x.footClass || ""}>{x.foot}</b>}</span>)}</div>
    </div></div>
    <Legend items={[[names[0], classes[0]], [names[1], classes[1]]]} />
  </>);
}

function useWidth() {
  const ref = useRef(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

// Solde bancaire en fin de mois : ligne, zéro marqué, valeur lue au survol ou au clavier.
function BalanceChart({ months }) {
  const [ref, width] = useWidth();
  const [active, setActive] = useState(null);
  const height = 230;
  const pad = { left: 40, right: 16, top: 16, bottom: 26 };
  const values = months.map((m) => m.balance);
  const scale = ticks(Math.min(...values), Math.max(...values));
  const [low, high] = [scale[0], scale[scale.length - 1]];
  const x = (i) => pad.left + (i * (width - pad.left - pad.right)) / Math.max(1, months.length - 1);
  const y = (v) => pad.top + ((high - v) / (high - low || 1)) * (height - pad.top - pad.bottom);
  const line = months.map((m, i) => `${i ? "L" : "M"}${x(i)} ${y(m.balance)}`).join("");
  const at = active ?? months.length - 1;
  const every = width < 520 ? 3 : 1;
  const pick = (e) => {
    const box = e.currentTarget.getBoundingClientRect();
    const i = r(((e.clientX - box.left - pad.left) / (width - pad.left - pad.right)) * (months.length - 1));
    setActive(Math.max(0, Math.min(months.length - 1, i)));
  };
  const onKey = (e) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (step) { e.preventDefault(); setActive(Math.max(0, Math.min(months.length - 1, at + step))); }
  };
  return (
    <div ref={ref} className="fi-line">
      <p className="fi-readout" aria-live="polite"><span>{monthName(months[at].month)}</span><b className={months[at].balance < 0 ? "sc-down" : ""}>{millions(months[at].balance)}</b></p>
      {width > 0 && (
        <svg width={width} height={height} role="img" tabIndex={0} aria-label={`Solde des banques en fin de mois, de ${millions(values[0])} à ${millions(values[values.length - 1])}. Flèches gauche et droite pour lire chaque mois.`}
          onPointerMove={pick} onPointerLeave={() => setActive(null)} onKeyDown={onKey}>
          {scale.map((v) => <g key={v}><line className={v === 0 ? "fi-zero" : "fi-rule"} x1={pad.left} x2={width - pad.right} y1={y(v)} y2={y(v)} /><text x={pad.left - 8} y={y(v) + 4} textAnchor="end">{fmt(v / 1e6, 1)}</text></g>)}
          <path className="fi-area" d={`${line}L${x(months.length - 1)} ${y(0)}L${x(0)} ${y(0)}Z`} />
          <path className="fi-stroke" d={line} />
          <line className="fi-cursor" x1={x(at)} x2={x(at)} y1={pad.top} y2={height - pad.bottom} />
          <circle className="fi-dot" cx={x(at)} cy={y(months[at].balance)} r="5" />
          {months.map((m, i) => ((months.length - 1 - i) % every ? null : <text key={m.month} x={x(i)} y={height - 6} textAnchor="middle">{short(m.month)}</text>))}
        </svg>
      )}
    </div>
  );
}

// Des ventes au résultat : chaque marche part de là où s'arrête la précédente.
function Cascade({ total, families, money }) {
  const main = ["staff", "rent"];
  const rest = families.filter((f) => !main.includes(f.id)).reduce((s, f) => s + (total.families[f.id] || 0), 0);
  const steps = [
    ["Ventes HT", total.sales, "fi-ink", true], ["Coût des marchandises", -total.cost, "fi-red"],
    ...main.map((id) => [families.find((f) => f.id === id).label, -(total.families[id] || 0), "fi-red"]),
    ["Autres charges", -rest, "fi-red"], ["Autres produits", total.income, "fi-ink"], ["Résultat estimé", total.result, total.result < 0 ? "fi-red" : "fi-green", true],
  ];
  const bars = steps.reduce((list, [label, value, cls, isTotal]) => {
    const start = isTotal ? 0 : list[list.length - 1].end;
    return [...list, { label, value, cls, isTotal, start, end: start + value }];
  }, []);
  const low = Math.min(0, ...bars.map((b) => b.end));
  const span = Math.max(1, ...bars.map((b) => Math.max(b.start, b.end))) - low;
  return (
    <div className="fi-cascade">{bars.map((b) => (
      <div key={b.label} className={b.isTotal ? "fi-total" : ""} title={`${b.label} : ${money(r(b.value))}`}>
        <span>{b.label}</span>
        <div className="fi-lane"><i className={b.cls} style={{ left: `${((Math.min(b.start, b.end) - low) / span) * 100}%`, width: `${Math.max(0.4, (Math.abs(b.value) / span) * 100)}%` }} /></div>
        <b>{millions(b.value)}</b>
      </div>
    ))}</div>
  );
}

function Gauge({ share }) {
  const shown = Math.max(0, Math.min(100, share));
  return (
    <svg className="sc-gauge fi-gauge" viewBox="0 0 220 118" role="img" aria-label={`Les charges absorbent ${fmt(share, 1)} % de la marge`}>
      <path d="M15 110a95 95 0 0 1 190 0" pathLength="100" className="sc-gauge-back" />
      <path d="M15 110a95 95 0 0 1 190 0" pathLength="100" className="sc-gauge-front" strokeDasharray={`${shown} 100`} />
      <text x="110" y="90">{fmt(share, 1)} %</text>
      <text x="110" y="109" className="sc-gauge-sub">de la marge absorbés</text>
    </svg>
  );
}

function MonthlyResult({ months, until, single, onSelect, money }) {
  const [table, setTable] = useState(false);
  const shown = months.filter((m) => m.status !== "future");
  const heads = ["Mois", "Ventes HT", "Marge estimée", "Autres produits", "Charges", "Résultat estimé", "Résultat N-1"];
  const cells = (m) => [m.current.sales, m.current.margin, m.current.income, m.current.charges, m.current.result, m.previous.result].map(r);
  const partial = shown.some((m) => m.status === "partial");
  return (
    <Panel title="Ventes et dépenses par mois" sub={`Millions de F HT · sous chaque mois : résultat estimé · ${single ? "cliquez sur un mois pour l’afficher" : "cliquez pour arrêter le cumul à ce mois"}`}
      data={() => [[...heads, "État"], ...shown.map((m) => [m.month, ...cells(m), m.status === "partial" ? "Provisoire" : "Complet"])]}
      aside={<button type="button" className="sc-link" onClick={() => setTable((v) => !v)}>{table ? "Graphique" : "Tableau"}</button>}>
      {table ? (
        <div className="sc-table-wrap"><table className="fi-table"><thead><tr>{heads.map((h) => <th key={h}>{h}</th>)}</tr></thead>
          <tbody>{shown.map((m) => <tr key={m.month}><td>{monthName(m.month)}{m.status === "partial" ? " *" : ""}</td>{cells(m).map((v, i) => <td key={heads[i + 1]} className={i > 3 && v < 0 ? "sc-down" : ""}>{money(v)}</td>)}</tr>)}</tbody></table></div>
      ) : (
        <PairChart names={["Ventes HT", "Marchandises et charges"]} footLabel="Résultat estimé" selected={until} onSelect={onSelect}
          rows={shown.map((m) => ({ key: m.month, a: m.current.sales, b: m.current.cost + m.current.charges, foot: m.status === "partial" ? "à venir" : `${m.current.result > 0 ? "+" : ""}${inMillions(m.current.result)}`, footClass: m.status === "partial" ? "sc-muted" : good(m.current.result), partial: m.status === "partial" }))} />
      )}
      {partial && <p className="sc-muted">* Mois provisoire : la paie ou des factures restent à saisir.</p>}
    </Panel>
  );
}

function watchList({ data, treasury, now, before, money }) {
  const list = [];
  if (now.staffEstimate > 0) list.push(["Charges de personnel à saisir", "Passées en une fois en fin d’exercice : estimées d’après l’an dernier et déjà déduites du résultat.", money(r(now.staffEstimate))]);
  const late = data.hasPrevious ? lateFamilies(data.families, now, before) : [];
  if (late.length) list.push(["Charges peut-être pas encore saisies", `${late.map((f) => f.label).join(", ")} : presque rien cette année. Le résultat baissera si elles arrivent. À droite, le montant N-1.`, money(r(late.reduce((s, f) => s + f.before, 0)))]);
  const waiting = data.months.filter((m) => m.status === "partial");
  if (waiting.length) list.push([`${waiting.length > 1 ? "Mois provisoires" : "Mois provisoire"} : ${waiting.map((m) => monthName(m.month, { month: "long" })).join(", ")}`, `Dernière paie saisie : ${data.freshness.staff ? monthName(data.freshness.staff) : "aucune"}. Dernière charge : ${dayName(data.freshness.charges)}.`, "À compléter"]);
  if (treasury) {
    if (Math.abs(treasury.transit) >= 1000) list.push(["Virements internes non soldés", "Sortis d’une banque, arrivée pas encore saisie dans l’autre : le solde réel peut être plus haut.", money(r(treasury.transit))]);
    const newest = treasury.banks.map((b) => b.lastEntry).sort().pop();
    treasury.banks.filter((b) => (new Date(newest) - new Date(b.lastEntry)) / 864e5 > 14).forEach((b) => list.push([`Banque ${b.label} en retard de saisie`, "Solde à rapprocher du relevé bancaire.", dayName(b.lastEntry)]));
    const pending = treasury.natures.find((x) => x.id === "pending");
    if (pending) list.push(["Mouvements en attente d’affectation", "Passés en banque sur 12 mois par un compte d’attente : leur nature reste à préciser.", money(r(pending.outflow))]);
  }
  return list;
}

function Overview({ data, treasury, now, before, toDate, until, single, setUntil, monthCount, money, openTab }) {
  const t = treasury.data;
  const compare = data.hasPrevious;
  const share = now.margin + now.income > 0 ? (now.charges / (now.margin + now.income)) * 100 : 0;
  const alerts = watchList({ data, treasury: t, ...toDate, money });
  const sheet = () => [["Indicateur", "N", "N-1 (mêmes mois)"], ...[["Ventes HT", "sales"], ["Coût des marchandises", "cost"], ["Marge estimée", "margin"], ["Autres produits", "income"], ["Charges", "charges"], ["dont estimation personnel", "staffEstimate"], ["Résultat estimé", "result"], ["Exceptionnel (hors résultat estimé)", "exceptional"]].map(([k, f]) => [k, r(now[f]), compare ? r(before[f]) : ""])];
  const foot = (value, previous, upIsGood) => (compare ? <><Delta now={value} before={previous} upIsGood={upIsGood} /> · N-1 : {money(r(previous))}</> : "Pas d’exercice précédent");
  return (<>
    <Band icon="result" title="Résultat" stats={[single ? ["Mois", monthName(until)] : ["Mois cumulés", monthCount], ["Taux de marge", now.sales ? `${fmt((now.margin / now.sales) * 100, 1)} %` : "—"], ["Charges / ventes", now.sales ? `${fmt((now.charges / now.sales) * 100, 1)} %` : "—"], ["Exceptionnel", signedM(now.exceptional)]]} />
    <div className="sc-kpis">
      <Kpi feature data={sheet} label="Résultat estimé" value={money(r(now.result))} foot={compare ? `N-1 ${single ? "au même mois" : "aux mêmes mois"} : ${money(r(before.result))}` : "Avant impôt et exceptionnel"} />
      <Kpi data={sheet} label="Ventes HT" value={money(r(now.sales))} foot={foot(now.sales, before.sales)} />
      <Kpi data={sheet} label="Marge estimée" value={money(r(now.margin))} foot={foot(now.margin, before.margin)} />
      <Kpi data={sheet} label="Charges" value={money(r(now.charges))} foot={foot(now.charges, before.charges, false)} onClick={() => openTab("charges")} />
    </div>
    <div className="sc-split sc-split-wide">
      <MonthlyResult months={data.months} until={until} single={single} onSelect={setUntil} money={money} />
      <Panel title="Ce que les charges prennent sur la marge" sub="Marge et autres produits, sur la période" data={() => [["Marge et autres produits", "Charges", "Part %"], [r(now.margin + now.income), r(now.charges), r(share * 10) / 10]]}>
        <Gauge share={share} />
        <div className="sc-two">
          <div className="sc-box"><span className="sc-muted">{single ? "Charges du mois" : "Charges par mois"}</span><b>{millions(now.charges / monthCount)}</b></div>
          <div className="sc-box"><span className="sc-muted">{`${now.result < 0 ? "Manque" : "Reste"} ${single ? "ce mois-là" : "par mois"}`}</span><b className={good(now.result)}>{millions(now.result / monthCount)}</b></div>
        </div>
      </Panel>
    </div>
    <div className="sc-split">
      <Panel title="Des ventes au résultat" sub={`${single ? monthName(until) : "Cumul de la période"}, en millions de F HT`} data={sheet}><Cascade total={now} families={data.families} money={money} /></Panel>
      <Panel title="À surveiller" sub={`${alerts.length} point(s) avant de se fier aux chiffres${single ? " · depuis le début de l’exercice" : ""}`} data={() => [["Point", "Détail", "Valeur"], ...alerts]}>
        <div className="sc-fill">{alerts.map(([title, detail, value]) => <div className="sc-row" key={title}><div><b>{title}</b><p>{detail}</p></div><b className="fi-nowrap">{value}</b></div>)}</div>
        {!alerts.length && <p className="sc-muted">Rien à signaler.</p>}
      </Panel>
    </div>
    <Band icon="bank" title="Trésorerie" stats={t ? (({ month, inflow, outflow }) => [["Mois en cours", monthName(month)], ["Entrées", money(r(inflow))], ["Sorties", money(r(outflow))], ["Reste", money(r(inflow - outflow)), good(inflow - outflow)]])(t.months[t.months.length - 1]) : []} />
    <div className="sc-split sc-split-wide">
      <Panel title="Entrées et sorties" sub="Millions de F · prêts compris · sous chaque mois : ce qui reste" data={t ? () => balanceSheet(t) : undefined}><Status state={treasury} />{t && <FlowChart months={t.months} />}</Panel>
      <Panel title="Par banque" sub="Solde comptable du jour" data={t ? () => bankSheet(t) : undefined}><Status state={treasury} />{t && <Banks t={t} money={money} />}
        <button type="button" className="sc-btn sc-btn-outline" onClick={() => openTab("treasury")}>Voir la trésorerie</button></Panel>
    </div>
  </>);
}

const balanceSheet = (t) => [["Mois", "Entrées", "Sorties", "Reste", "Solde fin de mois"], ...t.months.map((m) => [m.month, r(m.inflow), r(m.outflow), r(m.inflow - m.outflow), r(m.balance)])];
const FlowChart = ({ months, selected, onSelect }) => <PairChart names={["Entrées", "Sorties"]} footLabel="Reste" selected={selected} onSelect={onSelect} rows={months.map((m) => ({ key: m.month, a: m.inflow, b: m.outflow, foot: `${m.inflow > m.outflow ? "+" : ""}${inMillions(m.inflow - m.outflow)}`, footClass: good(m.inflow - m.outflow) }))} />;
const bankSheet = (t) => [["Banque", "Solde comptable", "Dernière écriture"], ...t.banks.map((b) => [b.label, r(b.balance), b.lastEntry])];
const Banks = ({ t, money }) => <div className="sc-fill">{t.banks.map((b) => <div className="sc-row" key={b.code}><div><b>{b.label}</b><p>Dernière écriture : {dayName(b.lastEntry)}</p></div><b className={`fi-nowrap ${b.balance < 0 ? "sc-down" : ""}`}>{money(r(b.balance))}</b></div>)}</div>;

function Entries({ apiBase, account, from, to, money }) {
  const state = useJson(`${apiBase}/sage/finance/entries?account=${account.code}&from=${from}&to=${to}`);
  const rows = state.data?.rows;
  return (<>
    <Status state={state} />
    {rows && (rows.length ? (
      <div className="sc-table-wrap"><table className="fi-table"><thead><tr>{["Date", "Libellé", "Pièce", "Montant"].map((h) => <th key={h}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((x, i) => <tr key={`${x.day}-${x.piece}-${i}`}><td>{x.day.split("-").reverse().join("/")}</td><td>{x.label}</td><td>{x.piece || "—"}</td><td>{money(r(x.amount))}</td></tr>)}</tbody></table></div>
    ) : <p className="sc-muted">Aucune écriture sur la période.</p>)}
    {state.data?.truncated && <p className="sc-muted">Seules les 500 écritures les plus récentes sont affichées.</p>}
  </>);
}

// Fiche d'une famille (ou des produits) : mois N / N-1, comptes, puis écritures du compte choisi.
function FamilyDialog({ apiBase, family, data, range, until, single, money, onClose }) {
  const [open, setOpen] = useState(null);
  const isIncome = family.id === "income";
  const value = (cell) => (isIncome ? cell.income : cell.families[family.id]);
  const months = data.months.slice(0, range[1]);
  const accounts = data.accounts.filter((a) => a.family === family.id).map((a) => accountTotals(a, range)).filter((a) => r(a.now) || r(a.before)).sort((a, b) => b.now - a.now);
  return (
    <Dialog title={family.label} side className="fi-root" onClose={onClose}>
      <h2 className="fi-sheet-title">{family.label}</h2>
      <p>{single ? `${monthName(until)} · comparé au même mois de l’an dernier` : `${monthName(data.months[0].month)} à ${monthName(until)} · comparé aux mêmes mois de l’an dernier`} · graphique en millions de F</p>
      <PairChart names={["N", "N-1"]} classes={["fi-red", "fi-prior"]} selected={single ? until : undefined} rows={months.map((m) => ({ key: m.month, a: value(m.current), b: value(m.previous), foot: inMillions(value(m.current)), partial: m.status === "partial" }))} />
      {family.id === "staff" ? <p className="sc-note">Les salaires sont affichés en total seulement, sans détail par compte ni par personne.</p> : (<>
        <h3>Comptes</h3>
        {accounts.map((a) => (
          <div key={a.code}>
            <button type="button" className="fi-account" aria-expanded={open === a.code} onClick={() => setOpen((c) => (c === a.code ? null : a.code))}>
              <span><b>{a.label}</b><small>{a.code}</small></span>
              <span><b>{money(r(a.now))}</b><small>N-1 : {money(r(a.before))} · <Delta now={a.now} before={a.before} upIsGood={isIncome} /></small></span>
            </button>
            {open === a.code && <Entries apiBase={apiBase} account={a} from={single ? `${until}-01` : data.exercise.from} to={lastDay(until)} money={money} />}
          </div>
        ))}
        {!accounts.length && <p className="sc-muted">Aucun mouvement sur la période.</p>}
      </>)}
    </Dialog>
  );
}

function Charges({ apiBase, data, now, before, toDate, until, single, range, monthCount, money }) {
  const same = single ? "même mois" : "mêmes mois";
  const [family, setFamily] = useState(null);
  const compare = data.hasPrevious;
  const families = data.families.map((f) => ({ ...f, now: now.families[f.id] || 0, before: before.families[f.id] || 0 })).filter((f) => r(f.now) || r(f.before)).sort((a, b) => b.now - a.now);
  const max = Math.max(1, ...families.flatMap((f) => [f.now, f.before]));
  const accounts = data.accounts.map((a) => accountTotals(a, range));
  const moves = natureMoves(data.accounts, range).slice(0, 6);
  const late = new Set(compare ? lateFamilies(data.families, toDate.now, toDate.before).map((f) => f.id) : []);
  const income = accounts.filter((a) => a.kind === "income" && (r(a.now) || r(a.before))).sort((a, b) => b.now - a.now);
  const months = data.months.slice(0, range[1]); // graphiques et tableau : toujours depuis le début de l’exercice
  const rows = data.families.map((f) => ({ ...f, total: toDate.now.families[f.id] || 0 })).filter((f) => months.some((m) => r(m.current.families[f.id]))).sort((a, b) => b.total - a.total);
  const point = breakEven(now, monthCount);
  const fixed = families.filter((f) => ["staff", "rent"].includes(f.id)).reduce((s, f) => s + f.now, 0);
  const familySheet = () => [["Famille", "N", "N-1 (mêmes mois)", "Écart"], ...families.map((f) => [f.label, r(f.now), r(f.before), r(f.now - f.before)])];
  const matrix = () => [["Famille", ...months.map((m) => m.month), "Total"], ...rows.map((f) => [f.label, ...months.map((m) => r(m.current.families[f.id])), r(f.total)])];
  return (<>
    <Band icon="charges" title="Charges" stats={[[single ? monthName(until) : "Total", money(r(now.charges))], ...(single ? [] : [["Par mois", money(r(now.charges / monthCount))]]), ["Personnel et loyers", now.charges ? `${fmt((fixed / now.charges) * 100)} %` : "—"]]} />
    <div className="sc-kpis">
      <Kpi feature data={familySheet} label={single ? "Charges du mois" : "Charges de la période"} value={money(r(now.charges))} foot={now.staffEstimate ? `Dont ${money(r(now.staffEstimate))} estimés, à saisir` : "Toutes saisies"} />
      <Kpi data={familySheet} label="Écart avec N-1" value={compare ? <span className={good(now.charges - before.charges, false)}>{now.charges > before.charges ? "+" : ""}{money(r(now.charges - before.charges))}</span> : "N/D"} foot={compare ? <>{single ? "Même mois" : "Mêmes mois"} : <Delta now={now.charges} before={before.charges} upIsGood={false} /></> : "Pas d’exercice précédent"} />
      <Kpi data={familySheet} label="Poids sur les ventes" value={now.sales ? `${fmt((now.charges / now.sales) * 100, 1)} %` : "—"} foot={compare && before.sales ? `N-1 : ${fmt((before.charges / before.sales) * 100, 1)} %` : "Charges / ventes HT"} />
      <Kpi data={() => [["Ventes mensuelles nécessaires", "Ventes mensuelles réalisées"], [point === null ? "" : r(point), r(now.sales / monthCount)]]} label={single ? "Ventes à faire ce mois-là" : "Ventes à faire par mois"} value={point === null ? "N/D" : money(r(point))} foot={`Pour couvrir les charges · réalisé : ${money(r(now.sales / monthCount))}`} />
    </div>
    <div className="sc-split sc-split-wide">
      <Panel title="Charges par famille" sub="Cliquez sur une famille pour voir ses mois, ses comptes et ses écritures" data={familySheet}>
        <div className="sc-fill">{families.map((f) => (
          <button type="button" className="fi-family" key={f.id} onClick={() => setFamily(f)}>
            <span>{f.label}</span>
            <span className="fi-tracks"><i className="fi-red" style={{ width: `${(Math.max(0, f.now) / max) * 100}%` }} />{compare && <i className="fi-prior" style={{ width: `${(Math.max(0, f.before) / max) * 100}%` }} />}</span>
            <span className="fi-amount"><b>{money(r(f.now))}</b>{compare && <small>{late.has(f.id) ? <span className="sc-muted">Saisie à vérifier</span> : <Delta now={f.now} before={f.before} upIsGood={false} />}</small>}</span>
          </button>
        ))}</div>
        <Legend items={compare ? [[single ? monthName(until) : "Cette année", "fi-red"], [single ? "Même mois N-1" : "Mêmes mois N-1", "fi-prior"]] : []} />
      </Panel>
      <Panel title="Ce qui a le plus bougé" sub={`Par nature de dépense, ${same} N-1, hors personnel`} data={() => [["Comptes", "Nature", "N", "N-1", "Écart"], ...moves.map((a) => [a.code, a.label, r(a.now), r(a.before), r(a.delta)])]}>
        {compare ? <div className="sc-fill">{moves.map((a) => <div className="sc-row" key={a.code}><div><b>{a.label}</b><p>{money(r(a.before))} → {money(r(a.now))}</p></div><b className={`fi-nowrap ${good(a.delta, false)}`}>{a.delta > 0 ? "+" : ""}{money(r(a.delta))}</b></div>)}</div> : <p className="sc-muted">Pas d’exercice précédent à comparer.</p>}
      </Panel>
    </div>
    <Panel title="Charges mois par mois" sub="Millions de F HT · plus la case est foncée, plus la charge est forte" data={matrix}>
      <div className="sc-table-wrap"><table className="fi-table fi-matrix"><thead><tr><th>Famille</th>{months.map((m) => <th key={m.month} className={single && m.month === until ? "fi-on" : ""}>{short(m.month)}{m.status === "partial" ? " *" : ""}</th>)}<th>Total</th></tr></thead>
        <tbody>{rows.map((f) => {
          const top = Math.max(1, ...rows.flatMap((g) => months.map((m) => m.current.families[g.id])));
          return <tr key={f.id}><td>{f.label}</td>{months.map((m) => { const v = m.current.families[f.id]; return <td key={m.month} title={money(r(v))} style={{ background: v > 0 ? `rgba(227, 6, 19, ${0.04 + (v / top) * 0.3})` : undefined }}>{r(v) ? fixed2(v / 1e6) : "—"}</td>; })}<td><b>{fixed2(f.total / 1e6)}</b></td></tr>;
        })}</tbody></table></div>
    </Panel>
    <Band icon="products" title="Produits" stats={[["Ventes HT", money(r(now.sales))], ["Autres produits", money(r(now.income))]]} />
    <div className="sc-split">
      <Panel title="Ventes HT" sub="Depuis le début de l’exercice, N et N-1" data={() => [["Mois", "N", "N-1"], ...months.map((m) => [m.month, r(m.current.sales), r(m.previous.sales)])]}>
        <PairChart names={["N", "N-1"]} classes={["fi-ink", "fi-prior"]} selected={single ? until : undefined} rows={months.map((m) => { const c = change(m.current.sales, m.previous.sales); return { key: m.month, a: m.current.sales, b: m.previous.sales, foot: pctText(c), footClass: good(c), partial: m.status === "partial" }; })} footLabel="Évolution" />
      </Panel>
      <Panel title="Autres produits" sub="Subventions, produits divers, gains de change" data={() => [["Compte", "Intitulé", "N", "N-1"], ...income.map((a) => [a.code, a.label, r(a.now), r(a.before)])]}
        aside={<button type="button" className="sc-link" onClick={() => setFamily({ id: "income", label: "Autres produits" })}>Voir les écritures</button>}>
        <div className="sc-fill">{income.map((a) => <div className="sc-row" key={a.code}><div><b>{a.label}</b><p>N-1 : {money(r(a.before))}</p></div><b className="fi-nowrap">{money(r(a.now))}</b></div>)}</div>
        {!income.length && <p className="sc-muted">Aucun autre produit sur la période.</p>}
      </Panel>
    </div>
    {family && <FamilyDialog apiBase={apiBase} family={family} data={data} range={range} until={until} single={single} money={money} onClose={() => setFamily(null)} />}
  </>);
}

// Lecture de Sage en cours : les cartes de l'onglet sont déjà en place, une barre animée remplace chaque chiffre.
const WAITING = {
  overview: [["Résultat estimé", "Ventes HT", "Marge estimée", "Charges"], ["Ventes et dépenses par mois", "Ce que les charges prennent sur la marge"]],
  charges: [["Charges de la période", "Écart avec N-1", "Poids sur les ventes", "Ventes à faire par mois"], ["Charges par famille", "Ce qui a le plus bougé"]],
  treasury: [["Reste du mois", "Entrées", "Sorties", "Dont prêts"], ["Entrées et sorties", "Où part l’argent"]],
};
function Waiting({ tab }) {
  const [kpis, panels] = WAITING[tab];
  return (
    <div className="fi-wait" aria-busy="true">
      <div className="sc-kpis">{kpis.map((label, i) => <Kpi key={label} label={label} feature={!i} loading />)}</div>
      <div className="sc-split sc-split-wide">{panels.map((title) => <Panel key={title} title={title}><LoadingRows rows={5} /></Panel>)}</div>
    </div>
  );
}

// Montant d'une commande dans sa devise, en francs dessous. Payé, acompte et solde sont convertis au même taux que la commande.
const inCurrency = (v, o) => (o.foreign && o.amount ? (v * o.foreign) / o.amount : 0);
const symbol = (code) => ({ USD: "$", EUR: "€" }[code] || code);
const Dual = ({ v, o }) => (!r(v) ? "—" : o.foreign ? <><b>{fmt(r(inCurrency(v, o)))} {symbol(o.currency)}</b><small className="sc-muted">{fmt(r(v))} F</small></> : `${fmt(r(v))} F`);

// Prévisionnel sur 3 mois : même mois de l'an dernier pour le courant, vraies échéances pour les commandes et les prêts.
function Forecast({ data: f, money }) {
  const [future, setFuture] = useState(false); // ajoute des commandes au rythme habituel
  const months = f.months.map((m) => ({ ...m, left: m.left - (future ? m.future : 0) }));
  const total = (key) => months.reduce((s, m) => s + m[key], 0);
  const open = f.orders.filter((o) => o.rest > 0).sort((a, b) => a.balanceDay.localeCompare(b.balanceDay));
  const rest = open.reduce((s, o) => s + o.rest, 0);
  const byCurrency = [...new Set(open.filter((o) => o.foreign).map((o) => o.currency))].map((code) => `${fmt(r(open.filter((o) => o.currency === code).reduce((s, o) => s + inCurrency(o.rest, o), 0)))} ${symbol(code)}`).join(" et ");
  const lines = [["Entrées", "inflow", 1], ["Charges courantes", "running", -1], ["Commandes : acomptes à verser", "deposits", -1], ["Commandes : soldes à payer", "balances", -1], ...(future ? [["Nouvelles commandes", "future", -1]] : []), ["Prêts", "loans", -1]];
  const pct = Math.round(f.terms.deposit * 100);
  const plan = () => [["Prévision", ...months.map((m) => m.month), "3 mois"], ...lines.map(([label, key, sign]) => [label, ...months.map((m) => sign * r(m[key])), sign * r(total(key))]), ["Reste", ...months.map((m) => r(m.left)), r(total("left"))]];
  const orderSheet = () => [["Fournisseur", "Pièce", "Commande", "Arrivée", "Devise", ...["Montant", "Déjà payé", "Acompte à verser", "Solde"].flatMap((x) => [`${x} (devise)`, `${x} (F)`]), "Solde vers le"], ...open.map((o) => [o.name, o.piece, o.day, o.delivery, o.currency, ...[o.amount, o.paid, o.deposit, o.balance].flatMap((v) => [r(inCurrency(v, o)), r(v)]), o.balanceDay])];
  return (<>
    <Band icon="products" title="Prévisionnel" stats={[...months.map((m) => [monthName(m.month), `${m.left > 0 ? "+" : ""}${millions(m.left)}`, good(m.left)]), ["Sur 3 mois", `${total("left") > 0 ? "+" : ""}${millions(total("left"))}`, good(total("left"))]]} />
    <Panel title="Ce qui devrait rester" sub="Entrées et charges courantes : même mois de l’an dernier · commandes et prêts : échéances réelles" data={plan}>
      <div className="sc-table-wrap"><table className="fi-table fi-plan">
        <thead><tr><th>En F</th>{months.map((m) => <th key={m.month}>{monthName(m.month, { month: "long" })}</th>)}<th>3 mois</th></tr></thead>
        <tbody>
          {lines.map(([label, key, sign]) => <tr key={key}><td>{label}</td>{months.map((m) => <td key={m.month}>{r(m[key]) ? fmt(sign * r(m[key])) : "—"}</td>)}<td>{fmt(sign * r(total(key)))}</td></tr>)}
          <tr className="fi-total"><td>Reste</td>{months.map((m) => <td key={m.month} className={good(m.left)}>{fmt(r(m.left))}</td>)}<td className={good(total("left"))}>{fmt(r(total("left")))}</td></tr>
        </tbody>
      </table></div>
      <label className="fi-check"><input type="checkbox" checked={future} onChange={(e) => setFuture(e.target.checked)} /><span>Ajouter de nouvelles commandes au rythme habituel ({millions(f.usualOrders)} par mois)</span></label>
      <p className="sc-muted">La colonne {monthName(months[0].month, { month: "long" })} comprend ce qui est déjà dû et pas encore saisi. {!future && "Sans nouvelle commande : c’est un minimum de dépenses."}</p>
    </Panel>
    <Panel title="Commandes en cours" sub={`${money(r(rest))} à payer${byCurrency ? `, soit ${byCurrency},` : ""} sur ${open.length} commandes · ${pct} % à la commande, solde environ ${Math.round(f.terms.balanceBeforeDays / 7)} semaines avant l’arrivée${f.usdRate > f.sageRate ? ` · dollar à ${fmt(f.usdRate, 1)} F, taux de vos derniers virements` : ""}`} data={orderSheet}>
      {open.length ? <div className="sc-table-wrap"><table className="fi-table fi-orders">
        <thead><tr><th>Fournisseur</th><th>Commande</th><th>Arrivée</th><th>Montant</th><th>Déjà payé</th><th>Acompte à verser</th><th>Solde</th><th>Solde vers le</th></tr></thead>
        <tbody>{open.map((o) => <tr key={o.piece}><td><b>{o.name}</b><small className="sc-muted"> · {o.piece}</small></td><td>{dayName(o.day)}</td><td>{o.deliveryKnown ? "" : "≈ "}{dayName(o.delivery)}</td><td><Dual v={o.amount} o={o} /></td><td><Dual v={o.paid} o={o} /></td><td><Dual v={o.deposit} o={o} /></td><td><Dual v={o.balance} o={o} /></td><td>{o.late ? <span className="sc-down">À vérifier</span> : dayName(o.balanceDay)}</td></tr>)}</tbody>
      </table></div> : <p className="sc-muted">Aucune commande en cours à payer.</p>}
      <p className="sc-muted">≈ : date absente dans Sage, arrivée comptée {Math.round(f.terms.leadDays / 30)} mois après la commande. À vérifier : le solde aurait déjà dû être payé, il l’est peut-être sans être saisi.</p>
    </Panel>
  </>);
}

function Treasury({ state, month, setMonth, money }) {
  const t = state.data;
  if (!t) return state.error ? <Panel title="Trésorerie"><Status state={state} /></Panel> : <Waiting tab="treasury" />;
  const one = t.months.find((m) => m.month === month); // un seul mois, sinon les 12
  const natures = one ? t.natures.map((x) => ({ ...x, inflow: 0, outflow: 0, ...one.natures?.[x.id] })) : t.natures;
  const outflows = natures.filter((x) => x.outflow > 0).sort((a, b) => b.outflow - a.outflow);
  const totalOut = outflows.reduce((s, x) => s + x.outflow, 0);
  const max = Math.max(1, ...outflows.map((x) => x.outflow));
  const inflow = one ? one.inflow : t.months.reduce((s, m) => s + m.inflow, 0);
  const left = inflow - totalOut;
  const repaid = natures.find((x) => x.id === "loans")?.outflow || 0;
  const monthly = t.loans.reduce((s, l) => s + l.monthly, 0);
  const current = one && one === t.months[t.months.length - 1];
  const due = current ? Math.max(0, monthly - repaid) : 0; // échéances du mois pas encore saisies
  const lastEntry = t.banks.map((b) => b.lastEntry).sort().pop();
  const when = one ? `en ${monthName(month)}` : "sur 12 mois";
  const debt = t.loans.reduce((s, l) => s + l.remaining, 0);
  const deferred = t.deferred.reduce((s, d) => s + d.amount, 0);
  const maxDeferred = Math.max(1, ...t.deferred.map((d) => d.amount));
  const natureSheet = () => [["Nature", "Entrées", "Sorties"], ...natures.map((x) => [x.label, r(x.inflow), r(x.outflow)])];
  return (<>
    {current && <p className="sc-note">Le mois de {monthName(month)} est en cours : dernière écriture bancaire le {dayName(lastEntry)}.{due >= 1000 && ` L’échéance des prêts (environ ${money(r(due))}) n’est pas encore saisie : en la comptant, ${left - due < 0 ? "il manquerait" : "il resterait"} ${money(r(Math.abs(left - due)))}.`}</p>}
    <div className="sc-kpis">
      <Kpi feature data={() => [["Entrées", "Sorties", "Dont prêts", "Reste"], [r(inflow), r(totalOut), r(repaid), r(left)]]} label={one ? `Reste ${when}` : "Reste sur 12 mois"} value={money(r(left))} foot="Entrées moins sorties, prêts compris" />
      <Kpi data={natureSheet} label="Entrées" value={money(r(inflow))} foot="Banques et espèces déposées, hors virements internes" />
      <Kpi data={natureSheet} label="Sorties" value={money(r(totalOut))} foot={`Dont ${money(r(totalOut - repaid))} hors prêts`} />
      <Kpi data={() => [["Emprunt", "Reste à rembourser", "Capital par mois"], ...t.loans.map((l) => [l.label, r(l.remaining), r(l.monthly)])]} label="Dont prêts" value={money(r(repaid))} foot={due >= 1000 ? `Encore ${money(r(due))} attendus ce mois-ci` : "Capital remboursé ; intérêts dans les frais bancaires"} />
    </div>
    <div className="sc-split">
      <Panel title="Entrées et sorties" sub="Millions de F · prêts compris · sous chaque mois : ce qui reste · cliquez sur un mois pour son détail" data={() => balanceSheet(t)}>
        <FlowChart months={t.months} selected={one?.month} onSelect={(m) => setMonth(m === month ? "" : m)} />
      </Panel>
      <Panel title="Où part l’argent" sub={`${money(r(totalOut))} de sorties ${when}`} data={natureSheet}>
        <div className="sc-fill">{outflows.map((x) => <div className="sc-bar-row" key={x.id} title={`${fmt((x.outflow / totalOut) * 100, 1)} % des sorties`}><span>{x.label}</span><div className="sc-track"><i style={{ width: `${(x.outflow / max) * 100}%` }} /></div><b>{money(r(x.outflow))}</b></div>)}</div>
        {!outflows.length && <p className="sc-muted">Aucune sortie sur ce mois.</p>}
      </Panel>
    </div>
    {t.forecast && <Forecast data={t.forecast} money={money} />}
    <Band icon="loan" title="À venir" stats={[["Encaissements différés", money(r(deferred))], ["Capital à rembourser", money(r(debt))]]} />
    <div className="sc-split">
      <Panel title="Encaissements différés par mois" sub="Règlements clients déjà enregistrés" data={() => [["Mois", "Montant", "Règlements"], ...t.deferred.map((d) => [d.month, r(d.amount), d.count])]}>
        <div>{t.deferred.map((d) => <div className="sc-bar-row" key={d.month}><span>{monthName(d.month)}<small className="sc-muted"> · {fmt(d.count)}</small></span><div className="sc-track"><i className="fi-ink" style={{ width: `${(d.amount / maxDeferred) * 100}%` }} /></div><b>{money(r(d.amount))}</b></div>)}</div>
        {!t.deferred.length && <p className="sc-muted">Aucun règlement différé.</p>}
      </Panel>
      <Panel title="Emprunts" sub="Capital restant dû et durée au rythme actuel" data={() => [["Emprunt", "Reste à rembourser", "Capital par mois", "Mois restants"], ...t.loans.map((l) => [l.label, r(l.remaining), r(l.monthly), l.monthsLeft ?? ""])]}>
        <div>{t.loans.map((l) => <div className="sc-row" key={l.code}><div><b>{l.label}</b><p>{money(r(l.monthly))} par mois{l.monthsLeft ? ` · environ ${l.monthsLeft} mois` : ""}</p></div><b className="fi-nowrap">{money(r(l.remaining))}</b></div>)}</div>
        {!t.loans.length && <p className="sc-muted">Aucun emprunt en cours.</p>}
      </Panel>
    </div>
    <Band icon="bank" title="Soldes des banques" stats={[["Solde comptable", money(r(t.total))], ["Virements en transit", money(r(t.transit))], ["Avec les virements", money(r(t.total + t.transit))]]} />
    <div className="sc-split sc-split-wide">
      <Panel title="Solde sur 12 mois" sub="Fin de mois, en millions de F · prêts non compris" data={() => balanceSheet(t)}><BalanceChart months={t.months} /></Panel>
      <Panel title="Par banque" sub="Solde comptable du jour, à rapprocher des relevés" data={() => bankSheet(t)}><Banks t={t} money={money} /></Panel>
    </div>
  </>);
}

const RETRY_MS = 15 * 60 * 1000;
const hour = (iso) => new Date(iso).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
const readTime = (iso) => { const d = new Date(iso); return `${d.toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" })} à ${hour(iso)}`; };

// Heure de lecture de Sage, relecture à la demande et aux heures fixées par le serveur (2 par jour, communes à tous les postes).
function Refresh({ sources, note }) {
  const busy = sources.some((s) => s.loading || s.refreshing);
  const failed = sources.find((s) => s.refreshError);
  const loadedAt = sources.map((s) => s.data?.loadedAt).filter(Boolean).sort()[0]; // la plus ancienne des lectures affichées
  const reloadAll = (force) => sources.forEach((s) => s.reload(force));
  const nextReadAt = sources.map((s) => s.data?.nextReadAt).filter(Boolean).sort()[0];
  const tick = useRef(null);
  const tried = useRef(0); // après un échec, nouvel essai 15 minutes plus tard
  useEffect(() => { tick.current = () => { if (busy || document.hidden || !nextReadAt || Date.now() < new Date(nextReadAt) || Date.now() - tried.current < RETRY_MS) return; tried.current = Date.now(); reloadAll(false); }; });
  useEffect(() => {
    const run = () => tick.current();
    const timer = setInterval(run, 60000);
    document.addEventListener("visibilitychange", run);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", run); };
  }, []);
  return (
    <div className="fi-refresh">
      <p role="status">
        {loadedAt ? <>Sage lu le <b>{readTime(loadedAt)}</b>{nextReadAt && ` · prochaine lecture ${new Date(nextReadAt).toDateString() === new Date().toDateString() ? "" : "demain "}à ${hour(nextReadAt)}`}</> : "Lecture de Sage…"}
        {failed && <span className="sc-down"> · Actualisation impossible, chiffres précédents conservés ({failed.refreshError})</span>}
        {!failed && note && <span> · {note}</span>}
      </p>
      <button type="button" disabled={busy} onClick={() => reloadAll(true)} title="Relire Sage maintenant. Sinon, relecture automatique à 12 h et 18 h.">
        <svg viewBox="0 0 24 24" className={busy ? "fi-spin" : ""} aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 6.2M20 4v7h-7" /></svg>
        {busy ? "Actualisation…" : "Actualiser"}
      </button>
    </div>
  );
}

export default function FinanceModule({ apiBase = "/api", money = (v) => `${fmt(v)} F` }) {
  const [tab, setTab] = useState("overview");
  const [exercise, setExercise] = useState("");
  const [choice, setChoice] = useState(null); // mois choisi, propre à un exercice
  const [single, setSingle] = useState(false); // un seul mois, au lieu du cumul depuis le début de l’exercice
  const [flowMonth, setFlowMonth] = useState(null); // trésorerie : mois en cours au départ, vide = 12 derniers mois
  const finance = useJson(`${apiBase}/sage/finance${exercise ? `?exercise=${exercise}` : ""}`);
  const treasury = useJson(`${apiBase}/sage/finance/treasury`);
  const cashMonth = flowMonth ?? treasury.data?.months.at(-1)?.month ?? "";
  const data = finance.data;
  const until = data ? (data.months.some((m) => m.month === choice) ? choice : data.defaultUntil) : "";
  const started = data ? data.months.filter((m) => m.status !== "future") : [];
  const end = started.filter((m) => m.month <= until).length;
  const range = [single ? end - 1 : 0, end];
  const totals = ([a, b]) => { const months = started.slice(a, b); return { now: sumMonths(months, "current"), before: sumMonths(months, "previous") }; };
  const shared = { data, ...totals(range), toDate: totals([0, end]), range, until, single, monthCount: end - range[0], money };
  const partial = data && tab !== "treasury" && started[end - 1]?.status === "partial";
  return (
    <div className="sc-root fi-root">
      <h1 className="fi-sr">Gestion</h1>
      <div className="sc-head sc-nav-line">
        <nav className="sc-nav" aria-label="Sections du module Gestion">
          {TABS.map(([id, label]) => <button type="button" key={id} className={tab === id ? "on" : ""} aria-current={tab === id ? "page" : undefined} onClick={() => setTab(id)}>{label}</button>)}
        </nav>
        {data && tab !== "treasury" && (
          <div className="sc-actions">
            <select value={data.exercise.key} onChange={(e) => setExercise(e.target.value)} aria-label="Exercice">{data.exercises.map((x) => <option key={x.key} value={x.key}>Exercice {x.label}</option>)}</select>
            <div className="fi-seg" role="group" aria-label="Période">{[[false, "Cumul"], [true, "Mois"]].map(([v, label]) => <button type="button" key={label} aria-pressed={single === v} onClick={() => setSingle(v)}>{label}</button>)}</div>
            <select value={until} onChange={(e) => setChoice(e.target.value)} aria-label={single ? "Mois affiché" : "Cumul arrêté à"}>{started.map((m) => <option key={m.month} value={m.month}>{single ? "" : "Jusqu’à "}{monthName(m.month)}{m.status === "partial" ? " (provisoire)" : ""}</option>)}</select>
          </div>
        )}
        {tab === "treasury" && treasury.data && (
          <div className="sc-actions">
            <select value={cashMonth} onChange={(e) => setFlowMonth(e.target.value)} aria-label="Mois des entrées et sorties"><option value="">12 derniers mois</option>{[...treasury.data.months].reverse().map((m) => <option key={m.month} value={m.month}>{monthName(m.month)}</option>)}</select>
          </div>
        )}
      </div>
      <Refresh sources={tab === "overview" ? [finance, treasury] : tab === "charges" ? [finance] : [treasury]}
        note={tab === "treasury" ? "soldes au jour de la dernière écriture de chaque banque" : data ? `dernière charge saisie en comptabilité : ${dayName(data.freshness.charges)}` : ""} />
      {partial && <p className="sc-note">{single ? `Le mois de ${monthName(until)} est provisoire` : `Le cumul comprend ${monthName(until)}, encore provisoire`} : la paie ou des factures restent à saisir, le résultat affiché est donc trop élevé.</p>}
      {tab === "treasury" && <Treasury state={treasury} month={cashMonth} setMonth={setFlowMonth} money={money} />}
      {tab !== "treasury" && !data && (finance.error ? <Panel title="Comptabilité"><p className="sc-down" role="alert">{finance.error}</p></Panel> : <Waiting tab={tab} />)}
      {data && tab === "overview" && <Overview {...shared} treasury={treasury} setUntil={setChoice} openTab={setTab} />}
      {data && tab === "charges" && <Charges {...shared} apiBase={apiBase} />}
      {data && tab !== "treasury" && <p className="sc-muted">Résultat estimé avant impôt et hors exceptionnel. Le coût des marchandises vient de la gestion commerciale, car le stock n’est ajusté en comptabilité qu’en fin d’exercice. Lecture seule de Sage.</p>}
    </div>
  );
}
