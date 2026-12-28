// Bilan commercial d'un vendeur, sur une page : présentation seule, les chiffres viennent de /sage/sales-seller.
import React from "react";
import "./SellerSheet.css";

const n = (v) => { const x = Number(v || 0); return Number.isFinite(x) ? x : 0; };
const fmt = (v, digits = 0) => n(v).toLocaleString("fr-FR", { maximumFractionDigits: digits });
const parts = (day) => String(day || "").split("-").map(Number);
const dateOf = (day) => { const [y, m, d] = parts(day); return new Date(y, m - 1, d || 1); };
const monthName = (ym, style = "long") => {
  const name = dateOf(ym).toLocaleDateString("fr-FR", { month: style });
  return name.charAt(0).toUpperCase() + name.slice(1);
};
const longDay = (day, withYear = true) => {
  const date = dateOf(day);
  const d = date.getDate();
  return `${d === 1 ? "1er" : d} ${date.toLocaleDateString("fr-FR", { month: "long" })}${withYear ? ` ${date.getFullYear()}` : ""}`;
};
const range = (from, to) => `${longDay(from, parts(from)[0] !== parts(to)[0])} – ${longDay(to)}`;
const yearLabel = (from, to) => (parts(from)[0] === parts(to)[0] ? String(parts(from)[0]) : `${parts(from)[0]}/${String(parts(to)[0]).slice(2)}`);

// Libellés Sage les plus vendus, écrits en clair ; les autres sont mis en casse normale.
const FAMILY_NAMES = {
  "LITERIE MATELAS": "Matelas", "LINGE DE LIT": "Linge de lit", "LITERIE OREILLER": "Oreillers", "LITERIE LIT": "Lits",
  "SALON CANAPE": "Canapés", "TABLE CLASSIQUE": "Tables classiques", CHAISE: "Chaises", "MEUBLE RANGEMENT": "Meubles de rangement",
  "SALON ANGLE": "Salons d’angle", "LITERIE COUETTE COUVERTURE": "Couettes et couvertures",
};
const familyName = (label) => FAMILY_NAMES[String(label).trim().toUpperCase()]
  || String(label).charAt(0).toUpperCase() + String(label).slice(1).toLowerCase();

const Change = ({ now, before }) => {
  if (!(n(before) > 0)) return <span className="sf-pill">N/D</span>;
  const change = ((n(now) - n(before)) / n(before)) * 100;
  const tone = change > 0 ? " up" : change < 0 ? " down" : "";
  return <span className={`sf-pill${tone}`}>{change > 0 ? "+" : ""}{fmt(change, 1)} %</span>;
};

const Legend = ({ now, before }) => <span className="sf-legend"><i />{now}<i className="before" />{before}</span>;

export default function SellerSheet({ sheetRef, name, data, money }) {
  const { periods, totals, families, articles, months } = data;
  const now = yearLabel(periods.from, periods.to);
  const before = yearLabel(periods.previousFrom, periods.previousTo);
  const amount = (v) => money(Math.round(n(v)));
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w.charAt(0).toUpperCase()).join("");
  const average = (total, docs) => (docs > 0 ? total / docs : 0);
  const kpis = [
    ["Chiffre d’affaires HT", amount(totals.amountHt), amount(totals.previousHt), totals.amountHt, totals.previousHt],
    ["Pièces de vente", fmt(totals.docs), fmt(totals.previousDocs), totals.docs, totals.previousDocs],
    ["Panier moyen HT", totals.docs > 0 ? amount(average(totals.amountHt, totals.docs)) : "—", totals.previousDocs > 0 ? amount(average(totals.previousHt, totals.previousDocs)) : "—",
      average(totals.amountHt, totals.docs), average(totals.previousHt, totals.previousDocs)],
  ];
  const top = families.slice(0, 10);
  const familyMax = Math.max(1, ...top.map((f) => Math.max(f.amountHt, f.previousHt)));
  const monthMax = Math.max(1, ...months.map((m) => Math.max(m.amountHt, m.previousHt)));
  const lastDay = dateOf(periods.to);
  const partialMonth = new Date(lastDay.getFullYear(), lastDay.getMonth() + 1, 0).getDate() !== lastDay.getDate();
  const share = (value, max) => `${Math.max(0, n(value) / max) * 100}%`;

  return (
    <div className="sf" ref={sheetRef}>
      <header className="sf-header">
        <span className="sf-initials">{initials}</span>
        <div className="sf-who"><span>BILAN COMMERCIAL</span><h2>{name}</h2></div>
        <div className="sf-period"><b>{range(periods.from, periods.to)}</b><span>Comparé au {range(periods.previousFrom, periods.previousTo)}</span></div>
      </header>

      <div className="sf-kpis">
        {kpis.map(([label, value, previous, a, b], i) => (
          <div className={`sf-kpi${i === 0 ? " main" : ""}`} key={label}>
            <span>{label}</span>
            <strong>{value}</strong>
            <div><span>{before}&nbsp;&nbsp;{previous}</span><Change now={a} before={b} /></div>
          </div>
        ))}
      </div>
      {totals.marginPct !== null && (
        <p className="sf-margin">
          <b>Marge brute</b><em>{fmt(totals.marginPct, 1)} %</em>
          <span>Part du CA dont le coût est connu : {fmt(totals.costCoveragePct)} %{Math.round(totals.costCoveragePct) > 100 ? " (avoirs et remises réduisent le CA total)" : ""}</span>
        </p>
      )}

      <section>
        <div className="sf-title"><h3>Ventes par famille</h3><Legend now={now} before={before} /></div>
        <div className="sf-family head"><span>FAMILLE</span><span>CA HT COMPARÉ</span><span>CA HT {now}</span><span>ÉVOLUTION</span></div>
        {top.map((f) => (
          <div className="sf-family" key={f.label} title={`${before} : ${amount(f.previousHt)}`}>
            <span>{familyName(f.label)}</span>
            <span className="sf-bars"><i style={{ width: share(f.amountHt, familyMax) }} /><i className="before" style={{ width: share(f.previousHt, familyMax) }} /></span>
            <b>{amount(f.amountHt)}</b>
            <span><Change now={f.amountHt} before={f.previousHt} /></span>
          </div>
        ))}
      </section>

      <section>
        <div className="sf-title"><h3>Meilleurs articles</h3><span>Classement par chiffre d’affaires HT</span></div>
        <ol className="sf-articles" style={{ gridTemplateRows: `repeat(${Math.ceil(articles.length / 2) || 1}, auto)` }}>
          {articles.map((a, i) => (
            <li key={a.ref}>
              <span className={`sf-rank${i < 3 ? " top" : ""}`}>{i + 1}</span>
              <div><b>{a.designation}</b><span>Réf. {a.ref} · {fmt(a.qty)} u.</span></div>
              <b>{amount(a.amountHt)}</b>
            </li>
          ))}
        </ol>
      </section>

      <section>
        <div className="sf-title"><h3>Évolution mensuelle</h3>{partialMonth && <span>{monthName(periods.to.slice(0, 7))} arrêté au {lastDay.getDate()} inclus</span>}</div>
        <div className="sf-monthly">
          <div>
            <Legend now={now} before={before} />
            <div className="sf-chart" role="img" aria-label={`CA mensuel ${now} et ${before}, détaillé dans le tableau`}>
              {months.map((m) => (
                <div key={m.month}>
                  <span><i style={{ height: share(m.amountHt, monthMax) }} /><i className="before" style={{ height: share(m.previousHt, monthMax) }} /></span>
                  <small>{monthName(m.month, "short")}</small>
                </div>
              ))}
            </div>
          </div>
          <table>
            <thead><tr><th>MOIS</th><th>CA HT {now}</th><th>CA HT {before}</th><th>ÉVOLUTION</th></tr></thead>
            <tbody>{months.map((m) => (
              <tr key={m.month}><td>{monthName(m.month)}</td><td><b>{amount(m.amountHt)}</b></td><td>{amount(m.previousHt)}</td><td className="sf-flat"><Change now={m.amountHt} before={m.previousHt} /></td></tr>
            ))}</tbody>
          </table>
        </div>
      </section>
      <p className="sf-foot">Les montants sont exprimés en F HT. Ventes facturées uniquement.</p>
    </div>
  );
}
