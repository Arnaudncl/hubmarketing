// Filtres repliés pour téléphone (proposition C de la planche navigation mobile) :
// une ligne de puces résume les filtres actifs, un tap ouvre une feuille du bas avec les vrais
// contrôles (passés en children). Réutilisable par tout écran qui empile des filtres.
// Couleurs de la charte House : noir #231f20, jaune #FBBA00 (texte noir dessus).
import { createContext, useContext, useEffect, useState } from "react";
import { lockBodyScroll } from "./lockBodyScroll.js";

const INK = "#231f20";
const YELLOW = "#FBBA00";
const MobileFilterVisibility = createContext(true);

export function MobileFilterScope({ visible, children }) {
  return <MobileFilterVisibility.Provider value={visible}>{children}</MobileFilterVisibility.Provider>;
}

export function SheetLabel({ children }) {
  return <div style={{ fontSize: 12, fontWeight: 700, color: "#5e5a5b", margin: "4px 0 -2px" }}>{children}</div>;
}

export function SheetChips({ options, value, onChange }) {
  return (
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
      {options.map((opt) => {
        const on = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(opt.value)}
            style={{ minHeight: 40, padding: "0 14px", borderRadius: 999, border: `1px solid ${on ? YELLOW : "#e2e1dd"}`, background: on ? YELLOW : "#fff", color: INK, fontWeight: on ? 800 : 600, fontSize: 14, cursor: "pointer" }}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

// Liste déroulante de la feuille : 46 px de haut, texte 16 px (pas de zoom automatique sur iPhone).
export function SheetSelect({ children, ...props }) {
  return (
    <select {...props} style={{ width: "100%", height: 46, borderRadius: 12, border: "1px solid #e2e1dd", padding: "0 12px", background: "#fff", color: INK, fontSize: 16 }}>
      {children}
    </select>
  );
}

export default function MobileFilterBar({ chips = [], activeCount = 0, title = "Filtres", onReset, actions = null, children }) {
  const [open, setOpen] = useState(false);
  const visible = useContext(MobileFilterVisibility);
  const showSheet = open && visible;
  useEffect(() => {
    if (!visible) setOpen(false);
  }, [visible]);
  useEffect(() => {
    if (!showSheet) return undefined;
    const onKey = (e) => { if (e.key === "Escape") setOpen(false); };
    const unlock = lockBodyScroll();
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      unlock();
    };
  }, [showSheet]);

  return (
    <>
      <div style={{ display: "flex", gap: 8, alignItems: "center", overflowX: "auto", scrollbarWidth: "none", padding: "2px 0" }}>
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-haspopup="dialog"
          style={{ flex: "none", minHeight: 40, padding: "0 14px", borderRadius: 999, border: 0, background: activeCount ? YELLOW : INK, color: activeCount ? INK : "#fff", fontWeight: 800, fontSize: 13, display: "inline-flex", alignItems: "center", gap: 8, cursor: "pointer" }}
        >
          <i className="fa-solid fa-sliders" aria-hidden="true" />
          {activeCount ? `${title} · ${activeCount}` : title}
        </button>
        {chips.map((chip) => (
          <button
            key={chip}
            type="button"
            onClick={() => setOpen(true)}
            style={{ flex: "none", minHeight: 40, padding: "0 12px", borderRadius: 999, border: "1px solid #e2e1dd", background: "#fff", color: INK, fontWeight: 600, fontSize: 13, whiteSpace: "nowrap", cursor: "pointer" }}
          >
            {chip}
          </button>
        ))}
        {actions}
      </div>
      {showSheet && (
        <div onClick={() => setOpen(false)} style={{ position: "fixed", inset: 0, zIndex: 3000, background: "rgba(20,18,19,.5)", display: "flex", alignItems: "flex-end", paddingBottom: "var(--hi-tabbar-h, 0px)" }}>
          <div
            role="dialog"
            aria-modal="true"
            aria-label={title}
            onClick={(e) => e.stopPropagation()}
            style={{ width: "100%", maxHeight: "calc(86vh - var(--hi-tabbar-h, 0px))", overflowY: "auto", background: "#fff", color: INK, borderRadius: "22px 22px 0 0", padding: "10px 16px calc(16px + env(safe-area-inset-bottom))", display: "grid", gap: 12, boxShadow: "0 -12px 40px rgba(0,0,0,.25)" }}
          >
            <div aria-hidden="true" style={{ width: 42, height: 4, borderRadius: 2, background: "#d6d4ce", margin: "0 auto 2px" }} />
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <div style={{ fontWeight: 800, fontSize: 17 }}>{title}</div>
              {onReset && activeCount > 0 && (
                <button type="button" onClick={onReset} style={{ border: 0, background: "transparent", color: INK, fontWeight: 700, fontSize: 14, textDecoration: "underline", textDecorationColor: YELLOW, textDecorationThickness: 2, cursor: "pointer", minHeight: 40 }}>
                  Réinitialiser
                </button>
              )}
            </div>
            {children}
            <button type="button" onClick={() => setOpen(false)} style={{ minHeight: 48, borderRadius: 14, border: 0, background: YELLOW, color: INK, fontWeight: 800, fontSize: 15, cursor: "pointer", marginTop: 4 }}>
              Voir les résultats
            </button>
          </div>
        </div>
      )}
    </>
  );
}
