// Primitives visuelles de la page Administration, calquées sur la maquette interactive
// "House Insight · Maquette Administration" (couleurs, rayons, typo, onglets, tableaux).
import React from "react";

export const ADM = {
  font: "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
  page: "#F8F4F7",
  plum: "#331F35",
  plumTop: "#2B192D",
  plumActive: "#59334F",
  plumText: "#F4E8F0",
  plumMuted: "#DDC1D5",
  plumIcon: "#EFBAD6",
  rose: "#F5A9CD",
  accent: "#952759",
  accentHover: "#7C1E48",
  accentSoft: "#FAEAF2",
  ink: "#281B29",
  muted: "#665969",
  line: "#E8DFE6",
  field: "#D8CBD5",
  soft: "#FCF9FB",
  head: "#F8F3F7",
  green: "#21634B",
  greenSoft: "#E7F5ED",
  amber: "#7F490B",
  amberSoft: "#FFF3DB",
  amberBg: "#FFFAEF",
  amberLine: "#F3E2C5",
  red: "#8D2249",
  redSoft: "#FCE8EF",
  redLine: "#F0C6D6",
  shadow: "0 16px 45px #3d1d3610",
};

export function AdmTabs({ tabs = [], value, onChange }) {
  return (
    <div role="tablist" style={{ display: "flex", gap: 22, borderBottom: "1px solid #DCD0D9", overflowX: "auto", marginBottom: 17 }}>
      {tabs.map(([id, label]) => {
        const on = id === value;
        return (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={on}
            onClick={() => onChange(id)}
            style={{ border: "none", background: "transparent", padding: "9px 1px", marginBottom: -1, cursor: "pointer", fontFamily: ADM.font, fontSize: 14, whiteSpace: "nowrap", fontWeight: on ? 730 : 400, color: on ? ADM.accent : ADM.muted, borderBottom: `2px solid ${on ? ADM.accent : "transparent"}` }}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}

export function AdmCard({ title, sub, right, children, style, tone, titleSize }) {
  const tones = {
    amber: { background: ADM.amberBg, border: `1px solid ${ADM.amberLine}` },
    red: { background: ADM.redSoft, border: `1px solid ${ADM.redLine}` },
    soft: { background: ADM.soft, border: `1px solid ${ADM.line}` },
  };
  return (
    <section style={{ background: "#fff", border: `1px solid ${ADM.line}`, borderRadius: 16, padding: 18, minWidth: 0, ...(tones[tone] || {}), ...style }}>
      {(title || right) && (
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap", marginBottom: children ? 9 : 0 }}>
          <div style={{ minWidth: 0 }}>
            {title && <h2 style={{ margin: 0, fontSize: titleSize || 18.7, fontWeight: 700, letterSpacing: "-.028em", color: tone === "amber" ? ADM.amber : ADM.ink }}>{title}</h2>}
            {sub && <p style={{ margin: "3px 0 0", fontSize: 13.9, color: ADM.muted }}>{sub}</p>}
          </div>
          {right && <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>{right}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

export function AdmPill({ tone = "accent", children, style }) {
  const map = {
    ok: [ADM.greenSoft, ADM.green],
    warn: [ADM.amberSoft, ADM.amber],
    bad: [ADM.redSoft, ADM.red],
    accent: [ADM.accentSoft, ADM.accent],
    neutral: ["#F2EDF1", ADM.muted],
  };
  const [bg, fg] = map[tone] || map.accent;
  return <span style={{ display: "inline-flex", alignItems: "center", gap: 6, width: "fit-content", padding: "4px 10px", borderRadius: 100, background: bg, color: fg, fontSize: 12.5, fontWeight: 710, whiteSpace: "nowrap", ...style }}>{children}</span>;
}

export function AdmBtn({ kind = "secondary", children, style, disabled, type = "button", ...rest }) {
  const base = { fontFamily: ADM.font, borderRadius: 8, fontSize: 13.8, fontWeight: 690, padding: "8px 13px", minHeight: 38, cursor: disabled ? "default" : "pointer", whiteSpace: "nowrap", display: "inline-flex", alignItems: "center", justifyContent: "center", textAlign: "center" };
  const kinds = {
    primary: { border: `1px solid ${ADM.accent}`, background: ADM.accent, color: "#fff" },
    secondary: { border: `1px solid ${ADM.line}`, background: "#fff", color: ADM.ink },
    danger: { border: `1px solid ${ADM.line}`, background: "#fff", color: ADM.red },
    link: { border: "none", background: "transparent", color: ADM.accent, padding: "4px 0", minHeight: 0 },
  };
  const off = disabled && kind !== "link" ? { background: "#F3EFF2", color: "#746975", border: `1px solid ${ADM.line}` } : {};
  return <button type={type} disabled={disabled} style={{ ...base, ...(kinds[kind] || kinds.secondary), ...off, ...style }} {...rest}>{children}</button>;
}

export function AdmSaveBar({ text, children, dirty }) {
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap", background: ADM.soft, border: `1px solid ${ADM.line}`, borderRadius: 16, padding: "10px 13px", marginTop: 16 }}>
      <p style={{ margin: 0, fontSize: 13.9, color: dirty ? ADM.accent : ADM.muted, fontWeight: dirty ? 700 : 400 }}>{text}</p>
      <div style={{ display: "flex", gap: 8 }}>{children}</div>
    </div>
  );
}

export function AdmCheck({ checked, onChange, disabled, label, hint }) {
  return (
    <label style={{ display: "flex", alignItems: "flex-start", gap: 9, fontSize: 14.5, color: ADM.ink, cursor: disabled ? "default" : "pointer", overflowWrap: "anywhere" }}>
      <input type="checkbox" checked={!!checked} disabled={disabled} onChange={(e) => onChange && onChange(e.target.checked)} style={{ accentColor: ADM.accent, width: 16, height: 16, margin: "4px 0 0", flex: "none" }} />
      <span>
        {label}
        {hint && <span style={{ display: "block", fontSize: 13, color: ADM.muted, marginTop: 2 }}>{hint}</span>}
      </span>
    </label>
  );
}

export function AdmField({ label, children, style }) {
  return (
    <label style={{ display: "grid", gap: 6, minWidth: 0, ...style }}>
      <span style={{ fontSize: 13.8, fontWeight: 680, color: ADM.ink }}>{label}</span>
      {children}
    </label>
  );
}

export const admInput = { minHeight: 38, borderRadius: 8, border: `1px solid ${ADM.field}`, padding: "8px 10px", fontSize: 15, color: ADM.ink, background: "#fff", outline: "none", fontFamily: ADM.font, minWidth: 0, width: "100%", boxSizing: "border-box" };

export function AdmMetric({ title, value, detail, onClick }) {
  const Tag = onClick ? "button" : "section";
  return (
    <Tag onClick={onClick} type={onClick ? "button" : undefined} style={{ display: "grid", gap: 9, alignContent: "start", textAlign: "left", background: "#fff", border: `1px solid ${ADM.line}`, borderRadius: 16, padding: 18, minWidth: 0, cursor: onClick ? "pointer" : "default", fontFamily: ADM.font, color: ADM.ink }}>
      <h2 style={{ margin: 0, fontSize: 18.7, fontWeight: 700, letterSpacing: "-.028em" }}>{title}</h2>
      <div>{value}</div>
      <p style={{ margin: 0, fontSize: 13.4, color: ADM.muted }}>{detail}</p>
    </Tag>
  );
}

export function AdmStrong({ children }) {
  return <strong style={{ fontSize: 21, letterSpacing: "-.03em" }}>{children}</strong>;
}

export function AdmTable({ headers = [], rows = [], empty }) {
  if (!rows.length && empty) return <p style={{ margin: 0, border: "1px dashed #DDCBD8", borderRadius: 10, padding: 18, color: ADM.muted, fontSize: 14 }}>{empty}</p>;
  const th = { background: ADM.head, color: ADM.muted, fontWeight: 690, padding: "10px 12px", borderBottom: `1px solid ${ADM.line}`, whiteSpace: "nowrap", textAlign: "left" };
  const td = { padding: "10px 12px", borderBottom: `1px solid ${ADM.line}`, whiteSpace: "nowrap" };
  return (
    <div style={{ overflow: "auto" }}>
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 14, color: ADM.ink }}>
        <thead>
          <tr>{headers.map((h, i) => <th key={i} scope="col" style={{ ...th, textAlign: i === headers.length - 1 && headers.length > 1 ? "right" : "left", borderRadius: i === 0 ? "7px 0 0 0" : i === headers.length - 1 ? "0 7px 0 0" : 0 }}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((row, r) => (
            <tr key={row.key || r}>
              {row.cells.map((c, i) => <td key={i} style={{ ...td, borderBottom: r === rows.length - 1 ? "none" : td.borderBottom, textAlign: i === row.cells.length - 1 && row.cells.length > 1 ? "right" : "left", whiteSpace: row.wrap ? "normal" : "nowrap" }}>{c}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function AdmNotice({ title, text, action, tone = "amber" }) {
  const red = tone === "red";
  return (
    <section style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap", background: red ? ADM.redSoft : ADM.amberBg, border: `1px solid ${red ? ADM.redLine : ADM.amberLine}`, borderRadius: 16, padding: 18 }}>
      <div style={{ minWidth: 0 }}>
        <h2 style={{ margin: 0, fontSize: 18.7, fontWeight: 700, letterSpacing: "-.028em", color: red ? ADM.red : ADM.amber }}>{title}</h2>
        {text && <p style={{ margin: "3px 0 0", fontSize: 13.9, color: ADM.muted }}>{text}</p>}
      </div>
      {action}
    </section>
  );
}

export function AdmTextBtn({ children, ...rest }) {
  return <button type="button" style={{ border: 0, background: "none", color: ADM.accent, fontWeight: 690, padding: "4px 0", fontSize: 13.9, cursor: "pointer", fontFamily: ADM.font }} {...rest}>{children}</button>;
}

export function AdmLog({ children }) {
  return <div style={{ fontFamily: "ui-monospace, monospace", background: "#F7F1F6", padding: "10px 12px", borderRadius: 8, fontSize: 13.3, overflowWrap: "anywhere", color: ADM.ink }}>{children}</div>;
}

export function AdmDialog({ open, title, children, onClose }) {
  if (!open) return null;
  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "#291c2bc0", zIndex: 3000, display: "flex", alignItems: "center", justifyContent: "center", padding: 14 }}>
      <div role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()} style={{ width: "min(510px,100%)", padding: 21, border: `1px solid ${ADM.line}`, borderRadius: 16, background: "#fff", color: ADM.ink, boxShadow: "0 12px 45px #21102144", fontFamily: ADM.font }}>
        <h2 style={{ margin: "0 0 11px", fontSize: 18.7, fontWeight: 700, letterSpacing: "-.028em" }}>{title}</h2>
        {children}
      </div>
    </div>
  );
}

// Compatibilité avec le premier jet (comptes)
export function AdmTableHead({ cols }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: cols.map((c) => c[1]).join(" "), gap: 12, background: ADM.head, borderRadius: "7px 7px 0 0", padding: "10px 12px", fontSize: 14, fontWeight: 690, color: ADM.muted, borderBottom: `1px solid ${ADM.line}` }}>
      {cols.map((c, i) => <span key={c[0]} style={{ textAlign: i === cols.length - 1 ? "right" : "left" }}>{c[0]}</span>)}
    </div>
  );
}

export function AdmRow({ cols, children, onClick, last }) {
  return (
    <div onClick={onClick} style={{ display: "grid", gridTemplateColumns: cols.map((c) => c[1]).join(" "), gap: 12, alignItems: "center", padding: "10px 12px", borderBottom: last ? "none" : `1px solid ${ADM.line}`, cursor: onClick ? "pointer" : "default", fontSize: 14, color: ADM.ink }}>
      {children}
    </div>
  );
}

export function AdmStat({ label, value, style }) {
  return (
    <div style={{ minWidth: 0, ...style }}>
      <div style={{ fontSize: 13, fontWeight: 680, color: ADM.muted }}>{label}</div>
      <div style={{ fontSize: 15, color: ADM.ink, marginTop: 6 }}>{value}</div>
    </div>
  );
}
