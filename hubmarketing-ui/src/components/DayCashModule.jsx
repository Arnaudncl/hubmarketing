import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "./DayCashModule.css";

// Page « Encaissement du jour » : total encaissé en caisse pour un jour (aujourd'hui par défaut), par mode
// de règlement, heure par heure (comparé au même jour de la semaine précédente) et règlement par règlement.
// Source : GET /api/sage/day-cash (HOUSE_REPORTING, même périmètre que le badge « Enc. jour »).

const TODAY_COLOR = "#2563eb";
const WEEK_AGO_COLOR = "#d97706";
const AUTO_REFRESH_MS = 60 * 1000;

const ymd = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const shiftDay = (iso, delta) => {
  const d = new Date(`${iso}T00:00:00`);
  d.setDate(d.getDate() + delta);
  return ymd(d);
};
const dayLabel = (iso, opts = { weekday: "long", day: "numeric", month: "long" }) => {
  if (!iso) return "—";
  const s = new Date(`${iso}T00:00:00`).toLocaleDateString("fr-FR", opts);
  return s.charAt(0).toUpperCase() + s.slice(1);
};
const fmtInt = (n) => Math.round(Number(n || 0)).toLocaleString("fr-FR");
const fmtPct = (n) => `${n > 0 ? "+" : ""}${Number(n).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} %`;
const timeLabel = (iso) => (iso ? new Date(iso).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }) : "");

// Montant qui « monte » jusqu'à sa valeur (désactivé si l'appareil demande moins d'animations).
function useCountUp(target, duration = 700) {
  const [value, setValue] = useState(target);
  const fromRef = useRef(target);
  useEffect(() => {
    const reduce = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const from = fromRef.current;
    if (reduce || from === target) { setValue(target); fromRef.current = target; return undefined; }
    let raf = 0;
    const t0 = performance.now();
    const tick = (t) => {
      const k = Math.min(1, (t - t0) / duration);
      const eased = 1 - Math.pow(1 - k, 3);
      setValue(from + (target - from) * eased);
      if (k < 1) raf = requestAnimationFrame(tick);
      else fromRef.current = target;
    };
    raf = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(raf); fromRef.current = target; };
  }, [target, duration]);
  return value;
}

function HourlyChart({ hourly = [], money, showWeekAgo, isToday }) {
  const [hover, setHover] = useState(null);
  const W = 640;
  const H = 240;
  const pad = { l: 8, r: 8, t: 14, b: 26 };
  const innerW = W - pad.l - pad.r;
  const innerH = H - pad.t - pad.b;
  const n = hourly.length;
  const max = Math.max(1, ...hourly.map((h) => h.cumulative), ...(showWeekAgo ? hourly.map((h) => h.weekAgoCumulative) : []));
  const x = (i) => pad.l + (n <= 1 ? innerW / 2 : (i / (n - 1)) * innerW);
  const y = (v) => pad.t + innerH - (Math.max(0, v) / max) * innerH;
  // Aujourd'hui : la courbe s'arrête à l'heure en cours (pas de plat trompeur sur les heures à venir).
  // (jusqu'au dernier règlement si l'horloge de la caisse est en avance sur celle de l'appareil).
  const nowHour = new Date().getHours();
  let lastDataIdx = -1;
  hourly.forEach((h, i) => { if (h.amount) lastDataIdx = i; });
  const futureIdx = isToday ? hourly.findIndex((h) => h.hour > nowHour) : -1;
  const todayCount = futureIdx === -1 ? n : Math.max(1, futureIdx, lastDataIdx + 1);
  const pathOf = (count, key) => hourly.slice(0, count).map((h, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(h[key]).toFixed(1)}`).join(" ");
  const todayPath = n ? pathOf(todayCount, "cumulative") : "";
  const area = n ? `${todayPath} L${x(todayCount - 1).toFixed(1)},${y(0)} L${x(0).toFixed(1)},${y(0)} Z` : "";
  const gridVals = [0.25, 0.5, 0.75, 1].map((k) => k * max);
  const pick = (clientX, el) => {
    const rect = el.getBoundingClientRect();
    const px = ((clientX - rect.left) / rect.width) * W;
    const i = Math.round(((px - pad.l) / innerW) * (n - 1));
    setHover(Math.max(0, Math.min(n - 1, i)));
  };
  const hv = hover != null ? hourly[hover] : null;
  const last = n ? hourly[todayCount - 1] : null;

  return (
    <div className="dcp-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Encaissement cumulé heure par heure"
        onMouseMove={(e) => pick(e.clientX, e.currentTarget)} onMouseLeave={() => setHover(null)}
        onTouchStart={(e) => e.touches[0] && pick(e.touches[0].clientX, e.currentTarget)}
        onTouchMove={(e) => e.touches[0] && pick(e.touches[0].clientX, e.currentTarget)}>
        <defs>
          <linearGradient id="dcpArea" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={TODAY_COLOR} stopOpacity=".18" />
            <stop offset="100%" stopColor={TODAY_COLOR} stopOpacity="0" />
          </linearGradient>
        </defs>
        {gridVals.map((v) => <line key={v} x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)} className="dcp-grid" />)}
        <line x1={pad.l} x2={W - pad.r} y1={y(0)} y2={y(0)} className="dcp-axis" />
        {hourly.map((h, i) => (i % 2 === 0 || n <= 10) && (
          <text key={h.hour} x={x(i)} y={H - 8} className="dcp-tick" textAnchor="middle">{h.hour}h</text>
        ))}
        {showWeekAgo && (
          <path d={pathOf(n, "weekAgoCumulative")} fill="none" stroke={WEEK_AGO_COLOR} strokeWidth="2" strokeDasharray="5 4" className="dcp-line--prev" />
        )}
        {area && <path d={area} fill="url(#dcpArea)" className="dcp-area" />}
        {todayPath && <path d={todayPath} fill="none" stroke={TODAY_COLOR} strokeWidth="2.5" strokeLinejoin="round" className="dcp-line" pathLength="1" />}
        {last && <circle cx={x(todayCount - 1)} cy={y(last.cumulative)} r="5" fill={TODAY_COLOR} stroke="#fff" strokeWidth="2" className={`dcp-dot${isToday ? " is-live" : ""}`} />}
        {hv && (
          <g pointerEvents="none">
            <line x1={x(hover)} x2={x(hover)} y1={pad.t} y2={y(0)} className="dcp-cross" />
            {hover < todayCount && <circle cx={x(hover)} cy={y(hv.cumulative)} r="4.5" fill={TODAY_COLOR} stroke="#fff" strokeWidth="2" />}
            {showWeekAgo && <circle cx={x(hover)} cy={y(hv.weekAgoCumulative)} r="4" fill={WEEK_AGO_COLOR} stroke="#fff" strokeWidth="2" />}
          </g>
        )}
      </svg>
      {hv && (
        <div className="dcp-tip" style={{ left: `${Math.min(82, Math.max(18, (x(hover) / W) * 100))}%` }}>
          <b>{hv.hour}h – {hv.hour + 1}h</b>
          {hover < todayCount && <span><i style={{ background: TODAY_COLOR }} />Dans l'heure : {money(hv.amount)}</span>}
          {hover < todayCount && <span><i style={{ background: TODAY_COLOR }} />Cumul : {money(hv.cumulative)}</span>}
          {showWeekAgo && <span><i className="is-dash" style={{ borderColor: WEEK_AGO_COLOR }} />Cumul S-1 : {money(hv.weekAgoCumulative)}</span>}
        </div>
      )}
      <div className="dcp-legend">
        <span><i style={{ background: TODAY_COLOR }} />Ce jour</span>
        {showWeekAgo && <span><i className="is-dash" style={{ borderColor: WEEK_AGO_COLOR }} />Même jour, semaine précédente</span>}
      </div>
    </div>
  );
}

export default function DayCashModule({ apiBase = "/api", money = (n) => `${fmtInt(n)} F`, mobile = false }) {
  const [day, setDay] = useState(() => ymd());
  const [state, setState] = useState({ loading: true, error: "", data: null });
  const [modeFilter, setModeFilter] = useState("");
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  const reqRef = useRef(0);
  const isToday = day === ymd();

  const load = useCallback(async () => {
    const id = ++reqRef.current;
    setState((s) => ({ ...s, loading: true }));
    try {
      const r = await fetch(`${apiBase}/sage/day-cash?day=${encodeURIComponent(day)}&nocache=1`);
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j?.ok) throw new Error(j?.message || `HTTP ${r.status}`);
      if (id !== reqRef.current) return;
      setState({ loading: false, error: "", data: j });
    } catch (e) {
      if (id !== reqRef.current) return;
      setState((s) => ({ ...s, loading: false, error: e?.message || "Encaissements indisponibles" }));
    }
  }, [apiBase, day]);

  useEffect(() => { setModeFilter(""); setShowAll(false); load(); }, [load]);
  // Aujourd'hui : rafraîchi chaque minute tant que la page est visible.
  useEffect(() => {
    if (!isToday) return undefined;
    const t = setInterval(() => { if (document.visibilityState === "visible") load(); }, AUTO_REFRESH_MS);
    return () => clearInterval(t);
  }, [isToday, load]);

  const data = state.data && state.data.day === day ? state.data : null;
  const total = useCountUp(data?.totalAmount || 0);
  const weekAgo = data?.weekAgo;
  const delta = weekAgo?.deltaPct;
  const hourly = useMemo(() => data?.hourly || [], [data]);
  const hasWeekAgo = !!weekAgo?.regs;
  const peak = useMemo(() => hourly.reduce((best, h) => (!best || h.amount > best.amount ? h : best), null), [hourly]);

  const payments = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (data?.payments || []).filter((p) =>
      (!modeFilter || p.mode === modeFilter)
      && (!q || [p.ticketNo, p.reglementRef, p.libelle, p.mode, String(Math.round(p.amount))].some((v) => String(v || "").toLowerCase().includes(q))));
  }, [data, modeFilter, query]);
  const visiblePayments = showAll ? payments : payments.slice(0, 60);
  const filteredTotal = payments.reduce((s, p) => s + p.amount, 0);
  const modeMax = Math.max(1, ...(data?.modes || []).map((m) => m.amount));
  const shortDay = (iso) => dayLabel(iso, { weekday: "short", day: "numeric", month: "short" });

  return (
    <div className={`dcp${mobile ? " dcp--mobile" : ""}`}>
      <header className="dcp-head">
        <div className="dcp-head-copy">
          <div className="dcp-kicker">Caisse · Sage</div>
          <h1>Encaissement du jour</h1>
          <p>{dayLabel(day)}{isToday ? " · en direct" : ""}{data?.generatedAt ? ` · mis à jour à ${timeLabel(data.generatedAt)}` : ""}</p>
        </div>
        <div className="dcp-daynav" role="group" aria-label="Choisir le jour">
          <button type="button" onClick={() => setDay((d) => shiftDay(d, -1))} aria-label="Jour précédent">‹</button>
          <input type="date" value={day} max={ymd()} onChange={(e) => e.target.value && setDay(e.target.value)} aria-label="Jour" />
          <button type="button" onClick={() => setDay((d) => shiftDay(d, 1))} disabled={isToday} aria-label="Jour suivant">›</button>
          {!isToday && <button type="button" className="dcp-today" onClick={() => setDay(ymd())}>Aujourd'hui</button>}
          <button type="button" className={`dcp-refresh${state.loading ? " is-loading" : ""}`} onClick={load} aria-label="Actualiser" title="Actualiser">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36" /><path d="M21 3v6h-6" /></svg>
          </button>
        </div>
      </header>

      {state.error && <div className="dcp-error" role="alert">Encaissements indisponibles : {state.error}</div>}

      <section className="dcp-kpis" aria-busy={state.loading && !data}>
        <div className="dcp-kpi dcp-kpi--hero">
          <span>Total encaissé</span>
          <b>{data ? money(Math.round(total)) : "—"}</b>
          {data && delta != null && (
            <em className={delta >= 0 ? "is-up" : "is-down"}>
              {delta >= 0 ? "▲" : "▼"} {fmtPct(delta)} vs {shortDay(weekAgo.day)} ({money(Math.round(weekAgo.totalAmount))})
            </em>
          )}
          {data && delta == null && <em className="is-flat">Rien d'encaissé le {shortDay(weekAgo?.day)}</em>}
        </div>
        <div className="dcp-kpi"><span>Règlements</span><b>{data ? fmtInt(data.regs) : "—"}</b><em>{data?.lastPaymentAt ? `Dernier à ${data.lastPaymentAt}` : " "}</em></div>
        <div className="dcp-kpi"><span>Montant moyen</span><b>{data ? money(Math.round(data.averageAmount)) : "—"}</b><em>par règlement</em></div>
        <div className="dcp-kpi"><span>Plus gros</span><b>{data?.biggest ? money(Math.round(data.biggest.amount)) : "—"}</b><em>{data?.biggest ? `${data.biggest.heureLabel}${data.biggest.ticketNo ? ` · ticket ${data.biggest.ticketNo}` : ""}` : " "}</em></div>
      </section>

      <div className="dcp-grid">
        <section className="dcp-card">
          <div className="dcp-card-head">
            <h2>Heure par heure (cumul)</h2>
            {peak && peak.amount > 0 && <span className="dcp-chip">Heure la plus forte : {peak.hour}h ({money(Math.round(peak.amount))})</span>}
          </div>
          {data ? <HourlyChart hourly={hourly} money={(v) => money(Math.round(v))} showWeekAgo={hasWeekAgo} isToday={isToday} /> : <div className="dcp-skel dcp-skel--chart" />}
        </section>

        <section className="dcp-card">
          <div className="dcp-card-head"><h2>Par mode de règlement</h2></div>
          {!data && <div className="dcp-skel" />}
          {data && !data.modes.length && <p className="dcp-empty">Aucun règlement ce jour-là.</p>}
          <ul className="dcp-modes">
            {(data?.modes || []).map((m, i) => (
              <li key={m.mode} style={{ "--i": i }}>
                <button type="button" className={modeFilter === m.mode ? "is-on" : ""} onClick={() => setModeFilter((f) => (f === m.mode ? "" : m.mode))}
                  aria-pressed={modeFilter === m.mode} title="Filtrer la liste des règlements sur ce mode">
                  <span className="dcp-mode-name">{m.mode}</span>
                  <span className="dcp-mode-val">{money(Math.round(m.amount))}</span>
                  <span className="dcp-mode-bar"><i style={{ width: `${Math.max(2, (m.amount / modeMax) * 100)}%` }} /></span>
                  <span className="dcp-mode-meta">{fmtInt(m.regs)} règl. · {m.sharePct.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} %</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      </div>

      <section className="dcp-card">
        <div className="dcp-card-head">
          <h2>Règlements {data ? <small>{fmtInt(payments.length)}{modeFilter || query ? ` / ${fmtInt(data.regs)}` : ""} · {money(Math.round(filteredTotal))}</small> : null}</h2>
          <div className="dcp-tools">
            {modeFilter && <button type="button" className="dcp-chip is-on" onClick={() => setModeFilter("")}>{modeFilter} ✕</button>}
            <input type="search" placeholder="Ticket, n° de règlement, montant…" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Rechercher un règlement" />
          </div>
        </div>
        {data && !payments.length && <p className="dcp-empty">{data.regs ? "Aucun règlement ne correspond." : "Aucun règlement ce jour-là."}</p>}
        {payments.length > 0 && (
          <div className="dcp-table-wrap">
            <table className="dcp-table">
              <thead><tr><th>Heure</th><th>Ticket</th><th>Règlement</th><th>Mode</th><th>Caisse</th><th className="num">Montant</th></tr></thead>
              <tbody>
                {visiblePayments.map((p, i) => (
                  <tr key={`${p.reglementRef}-${p.heureNum}-${p.amount}`} style={{ "--i": Math.min(i, 12) }}>
                    <td data-label="Heure" className="mono">{p.heureLabel || "—"}</td>
                    <td data-label="Ticket">{p.ticketNo ? <b>{p.ticketNo}</b> : <span className="dcp-muted">—</span>}</td>
                    <td data-label="Règlement" className="mono" title={p.libelle}>{p.reglementRef || "—"}</td>
                    <td data-label="Mode"><span className="dcp-mode-pill">{p.mode}</span></td>
                    <td data-label="Caisse">{p.caisseNo || "—"}</td>
                    <td data-label="Montant" className={`num${p.amount < 0 ? " is-neg" : ""}`}>{money(Math.round(p.amount))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {!showAll && payments.length > visiblePayments.length && (
          <button type="button" className="dcp-more" onClick={() => setShowAll(true)}>Afficher les {fmtInt(payments.length - visiblePayments.length)} autres règlements</button>
        )}
      </section>
    </div>
  );
}
