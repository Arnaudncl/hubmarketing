import { useMemo, useState } from "react";
import { money } from "./useV21Data.js";

const PERIODS = [
  { key: 3, label: "3 mois" },
  { key: 6, label: "6 mois" },
  { key: 12, label: "12 mois" },
];

export default function DashboardV21({ data, onOpenCatalogue }) {
  const { loading, salesMonthly, webSalesMonthly, kpis, sageOk, prestaOk, loadedAt } = data;
  const [months, setMonths] = useState(6);

  const chart = useMemo(() => {
    const webByMonth = new Map((webSalesMonthly || []).map((r) => [String(r.yearMonth || ""), Number(r.amountHt || 0)]));
    const rows = [...(salesMonthly || [])]
      .sort((a, b) => String(a.yearMonth).localeCompare(String(b.yearMonth)))
      .slice(-months)
      .map((r) => ({
        yearMonth: String(r.yearMonth || ""),
        label: String(r.monthLabel || r.yearMonth || "").slice(0, 8),
        sage: Number(r.amountHt || 0),
        web: webByMonth.get(String(r.yearMonth || "")) || 0,
      }));
    const max = Math.max(1, ...rows.map((r) => Math.max(r.sage, r.web)));
    return { rows, max };
  }, [salesMonthly, webSalesMonthly, months]);

  const caPeriod = useMemo(() => {
    const sorted = [...(salesMonthly || [])].sort((a, b) => String(a.yearMonth).localeCompare(String(b.yearMonth)));
    const current = sorted.slice(-months).reduce((sum, r) => sum + Number(r.amountHt || 0), 0);
    const previous = sorted.slice(-(months * 2), -months).reduce((sum, r) => sum + Number(r.amountHt || 0), 0);
    const delta = previous > 0 ? Math.round(((current - previous) / previous) * 100) : null;
    return { current, delta };
  }, [salesMonthly, months]);

  if (loading) {
    return (
      <div className="flex-1 overflow-y-auto p-8 space-y-6">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[0, 1, 2, 3].map((i) => <div key={i} className="h-28 bg-white rounded-2xl border border-slate-200/80 animate-pulse"/>)}
        </div>
        <div className="h-64 bg-white rounded-2xl border border-slate-200/80 animate-pulse"/>
      </div>
    );
  }

  const todo = [
    ...kpis.ruptures.slice(0, 3).map((p) => ({
      tone: "bg-rose-50 text-rose-600", badge: "Rupture", text: p.name || p.ref, filter: "ruptures",
    })),
    ...(kpis.toEnrich.length > 0
      ? [{ tone: "bg-amber-50 text-amber-600", badge: "Fiches", text: `${kpis.toEnrich.length} fiches < 60 % complètes`, filter: "enrich" }]
      : []),
    ...(kpis.unpublished.length > 0
      ? [{ tone: "bg-slate-100 text-slate-500", badge: "Web", text: `${kpis.unpublished.length} réfs non publiées web`, filter: "unpublished" }]
      : []),
  ].slice(0, 5);

  const kpiCards = [
    {
      label: `CA Sage HT · ${months} mois`, value: money(caPeriod.current), icon: "fa-solid fa-arrow-trend-up", tone: "blue",
      sub: caPeriod.delta !== null ? `${caPeriod.delta >= 0 ? "+" : ""}${caPeriod.delta} % vs période précédente` : null,
      subColor: caPeriod.delta >= 0 ? "text-emerald-600" : "text-rose-600",
    },
    { label: "Valeur du stock", value: money(kpis.stockValue), icon: "fa-solid fa-box", tone: "slate", sub: `${kpis.total.toLocaleString("fr-FR")} réfs actives` },
    {
      label: "Complétude catalogue", value: `${kpis.avgCompleteness} %`, icon: "fa-solid fa-circle-check",
      tone: kpis.toEnrich.length ? "amber" : "emerald", sub: `${kpis.toEnrich.length} fiches à enrichir`,
      subColor: kpis.toEnrich.length ? "text-amber-600" : "text-slate-400",
    },
    { label: "Ruptures", value: kpis.ruptures.length, icon: "fa-solid fa-triangle-exclamation", tone: kpis.ruptures.length ? "rose" : "emerald", sub: "stock à 0 sur réfs suivies" },
  ];
  const toneClasses = {
    blue: "bg-blue-50 text-blue-600", slate: "bg-slate-100 text-slate-500",
    amber: "bg-amber-50 text-amber-600", emerald: "bg-emerald-50 text-emerald-600", rose: "bg-rose-50 text-rose-600",
  };

  return (
    <div className="flex-1 overflow-y-auto p-8 space-y-6">
      <div className="flex items-center gap-3">
        <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-xl text-xs font-medium">
          {PERIODS.map((p) => (
            <button
              key={p.key}
              type="button"
              onClick={() => setMonths(p.key)}
              aria-pressed={months === p.key}
              className={`px-3 py-1.5 rounded-lg transition-all ${months === p.key ? "bg-white text-slate-800 shadow-sm" : "text-slate-500 hover:text-slate-800"}`}
            >
              {p.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={data.reload}
          className="ml-auto px-4 py-2 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 font-medium text-xs rounded-xl shadow-sm flex items-center gap-2"
        >
          <i className="fa-solid fa-rotate text-xs"/> Actualiser
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {kpiCards.map((k) => (
          <div key={k.label} className="bg-white p-5 rounded-2xl border border-slate-200/80 shadow-sm flex flex-col justify-between">
            <div className="flex items-start justify-between">
              <div>
                <p className="text-xs font-medium text-slate-500">{k.label}</p>
                <h3 className="text-2xl font-bold text-slate-900 mt-1">{k.value}</h3>
              </div>
              <div className={`w-10 h-10 rounded-xl flex items-center justify-center ${toneClasses[k.tone]}`}>
                <i className={`${k.icon} text-sm`}/>
              </div>
            </div>
            {k.sub && <p className={`text-[11px] mt-3 pt-3 border-t border-slate-100 ${k.subColor || "text-slate-400"}`}>{k.sub}</p>}
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[1.4fr_1fr] gap-4">
        <div className="bg-white p-5 rounded-2xl border border-slate-200/80 shadow-sm">
          <div className="flex items-center mb-4">
            <strong className="text-sm text-slate-800">CA mensuel HT</strong>
            <span className="ml-auto flex gap-4 text-[11px] text-slate-400">
              <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm bg-slate-400"/>Sage</span>
              <span className="flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm bg-blue-600"/>Web</span>
            </span>
          </div>
          {chart.rows.length === 0 ? (
            <p className="text-xs text-slate-400 my-8 text-center">Aucune donnée de vente sur la période.</p>
          ) : (
            <>
              <div className="flex items-end gap-3 h-40">
                {chart.rows.map((r) => (
                  <div key={r.yearMonth} className="flex-1 flex items-end gap-0.5 min-w-0" title={`${r.label} — Sage ${money(r.sage)} · Web ${money(r.web)}`}>
                    <div className="flex-1 rounded-t-sm bg-slate-400" style={{ height: `${Math.max(2, (r.sage / chart.max) * 100)}%` }}/>
                    <div className="flex-1 rounded-t-sm bg-blue-600" style={{ height: `${Math.max(2, (r.web / chart.max) * 100)}%` }}/>
                  </div>
                ))}
              </div>
              <div className="flex gap-3 mt-2">
                {chart.rows.map((r) => <span key={r.yearMonth} className="flex-1 text-center text-[10px] text-slate-400">{r.label}</span>)}
              </div>
            </>
          )}
        </div>

        <div className="bg-white p-5 rounded-2xl border border-slate-200/80 shadow-sm">
          <strong className="text-sm text-slate-800 block mb-3">À traiter</strong>
          {todo.length === 0 ? (
            <p className="text-xs text-slate-400">Rien à signaler.</p>
          ) : (
            <div className="space-y-1">
              {todo.map((item, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => onOpenCatalogue(item.filter)}
                  className="w-full flex items-center gap-3 py-2.5 border-b border-slate-100 last:border-0 text-xs text-left hover:text-blue-600 transition-all"
                >
                  <span className={`px-2 py-0.5 rounded text-[10px] font-semibold ${item.tone}`}>{item.badge}</span>
                  <span className="flex-1 truncate">{item.text}</span>
                  <i className="fa-solid fa-chevron-right text-[10px] text-slate-300"/>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="bg-white border border-slate-200/80 rounded-2xl px-5 py-3 flex flex-wrap items-center gap-5 text-xs text-slate-500 shadow-sm">
        <span className="flex items-center gap-2">
          <span className={`w-2 h-2 rounded-full ${sageOk ? "bg-emerald-500" : "bg-rose-500"}`}/>
          Sage {sageOk ? "connecté" : "hors ligne"}
        </span>
        <span className="flex items-center gap-2">
          <span className={`w-2 h-2 rounded-full ${prestaOk ? "bg-emerald-500" : "bg-rose-500"}`}/>
          PrestaShop {prestaOk ? "connecté" : "hors ligne"}
        </span>
        {loadedAt && (
          <span className="ml-auto">Données chargées à {loadedAt.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}</span>
        )}
      </div>
    </div>
  );
}
