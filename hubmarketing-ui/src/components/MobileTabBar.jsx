// Navigation téléphone (propositions A et B de la planche navigation mobile) :
//  A — une seule barre d'onglets en bas : Accueil · Catalogue · Scan (central) · Ventes · Plus ;
//  B — « Plus » ouvre une feuille du bas avec tous les autres modules et outils House, une
//      recherche, le profil, l'interface 2.1 ß et la déconnexion.
// Couleurs de la charte House : noir #231f20, jaune #FBBA00 (texte noir dessus) ; les tuiles de
// modules reprennent les couleurs des familles de produits.
import { useEffect, useRef, useState } from "react";
import { lockBodyScroll } from "./lockBodyScroll.js";

const INK = "#231f20";
const YELLOW = "#FBBA00";
const MUTED = "#5e5a5b";
const FAMILY_COLORS = ["#00A8BE", "#E30613", "#2699D6", "#95C11F", "#C7017F", "#6859A3", "#FBBA00"];
const TAB_IDS = ["home", "products", "sales"];
const TOOL_ICONS = {
  campagne: "fa-bullhorn", campaign: "fa-bullhorn", magasin: "fa-store", store: "fa-store",
  inventaire: "fa-clipboard-list", inventory: "fa-clipboard-list", article: "fa-square-plus",
  creation: "fa-square-plus", hflow: "fa-diagram-project", hsocial: "fa-share-nodes",
  cadran: "fa-chart-simple",
};
const toolIcon = (tool) => {
  const id = String(tool?.id || "").toLowerCase();
  const hit = Object.keys(TOOL_ICONS).find((k) => id.includes(k));
  return `fa-solid ${hit ? TOOL_ICONS[hit] : "fa-cube"}`;
};

function Tab({ label, active, onClick, children }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      style={{ flex: 1, minWidth: 0, minHeight: 52, border: 0, background: "transparent", color: active ? INK : MUTED, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "flex-end", gap: 3, fontSize: 11, fontWeight: active ? 800 : 600, cursor: "pointer", padding: 0 }}
    >
      <span style={{ width: 44, height: 28, borderRadius: 14, display: "grid", placeItems: "center", background: active ? YELLOW : "transparent", color: INK }}>
        {children}
      </span>
      <span style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", maxWidth: "100%" }}>{label}</span>
    </button>
  );
}

function Tile({ color, icon, label, detail, external, onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      style={{ minHeight: 88, border: "1px solid #ecebe7", borderRadius: 14, background: "#fff", color: INK, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 8, padding: "10px 4px", cursor: "pointer", fontSize: 12.5, fontWeight: 700, lineHeight: 1.2, textAlign: "center" }}
    >
      <span aria-hidden="true" style={{ width: 40, height: 40, borderRadius: 10, background: color, color: "#fff", display: "grid", placeItems: "center", fontSize: 17 }}>{icon}</span>
      <span>{label}{external && <span style={{ color: MUTED }}> ↗</span>}</span>
      {detail && <span style={{ color: MUTED, fontSize: 11, fontWeight: 500 }}>{detail}</span>}
    </button>
  );
}

function Row({ icon, label, detail, onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      style={{ minHeight: 52, display: "flex", alignItems: "center", gap: 12, border: 0, borderTop: "1px solid #ecebe7", background: "transparent", color: INK, padding: "0 4px", fontSize: 15, fontWeight: 600, cursor: "pointer", textAlign: "left", width: "100%" }}
    >
      <i className={icon} aria-hidden="true" style={{ width: 22, textAlign: "center", color: INK }} />
      <span style={{ flex: 1 }}>{label}</span>
      {detail && <span style={{ color: MUTED, fontSize: 13, fontWeight: 500, maxWidth: 140, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{detail}</span>}
    </button>
  );
}

export default function MobileTabBar({
  modules = [], active, onNavigate, onScan, renderIcon,
  tools = [], activeToolId = "", onOpenTool, isToolExternal = () => false, accountHint = () => undefined,
  onSearch, profileName = "", onProfile, onLogout, onTryV21,
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const navRef = useRef(null);

  // Scan toujours accessible : la barre passe au-dessus des panneaux (fiche produit, filtres…),
  // seul le scanner caméra la recouvre. Les panneaux gardent leur bas visible grâce à --hi-tabbar-h.
  useEffect(() => {
    const root = document.documentElement;
    const sync = () => root.style.setProperty("--hi-tabbar-h", `${navRef.current?.offsetHeight || 0}px`);
    sync();
    root.classList.add("hi-has-tabbar");
    window.addEventListener("resize", sync);
    return () => {
      window.removeEventListener("resize", sync);
      root.classList.remove("hi-has-tabbar");
      root.style.removeProperty("--hi-tabbar-h");
    };
  }, []);
  const byId = new Map(modules.map((m) => [m.id, m]));
  const tabs = TAB_IDS.map((id) => byId.get(id)).filter(Boolean);
  const others = modules.filter((m) => !TAB_IDS.includes(m.id));
  const inTabs = !activeToolId && TAB_IDS.includes(active);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === "Escape") setOpen(false); };
    const unlock = lockBodyScroll();
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      unlock();
    };
  }, [open]);

  const go = (fn) => { setOpen(false); fn(); };
  const tab = (m) => (
    <Tab key={m.id} label={m.label} active={!open && !activeToolId && active === m.id} onClick={() => go(() => onNavigate(m.id))}>
      {renderIcon(m.icon, INK)}
    </Tab>
  );

  return (
    <>
      <nav
        ref={navRef}
        aria-label="Navigation principale"
        style={{ position: "fixed", left: 0, right: 0, bottom: 0, zIndex: 3100, display: "flex", alignItems: "flex-end", background: "#fff", borderTop: "1px solid #e2e1dd", boxShadow: "0 -4px 18px rgba(35,31,32,.06)", padding: "4px 6px calc(6px + env(safe-area-inset-bottom))" }}
      >
        {tabs.slice(0, 2).map(tab)}
        <div style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: 3 }}>
          <button
            type="button"
            onClick={() => go(onScan)}
            aria-label="Scanner un code-barres"
            style={{ width: 58, height: 58, marginTop: -26, borderRadius: 29, border: "4px solid #fff", background: YELLOW, color: INK, display: "grid", placeItems: "center", fontSize: 22, boxShadow: "0 6px 16px rgba(251,186,0,.45)", cursor: "pointer" }}
          >
            <i className="fa-solid fa-barcode" aria-hidden="true" />
          </button>
          <span aria-hidden="true" style={{ fontSize: 11, fontWeight: 700, color: INK }}>Scan</span>
        </div>
        {tabs.slice(2).map(tab)}
        <Tab label="Plus" active={open || !inTabs} onClick={() => setOpen((v) => !v)}>
          <i className="fa-solid fa-grip" aria-hidden="true" style={{ fontSize: 16 }} />
        </Tab>
      </nav>

      {open && (
        <div onClick={() => setOpen(false)} style={{ position: "fixed", inset: 0, zIndex: 3090, background: "rgba(20,18,19,.5)" }}>
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Tous les modules"
            onClick={(e) => e.stopPropagation()}
            style={{ position: "absolute", left: 0, right: 0, bottom: "calc(66px + env(safe-area-inset-bottom))", maxHeight: "calc(100vh - 130px)", overflowY: "auto", background: "#f7f7f5", color: INK, borderRadius: "22px 22px 0 0", padding: "10px 14px 16px", display: "grid", gap: 14 }}
          >
            <div aria-hidden="true" style={{ width: 42, height: 4, borderRadius: 2, background: "#d6d4ce", margin: "0 auto" }} />
            {onSearch && (
              <form
                role="search"
                onSubmit={(e) => { e.preventDefault(); const q = query.trim(); if (q) go(() => onSearch(q)); }}
                style={{ display: "flex", alignItems: "center", gap: 10, height: 48, borderRadius: 14, border: "1px solid #e2e1dd", background: "#fff", padding: "0 12px" }}
              >
                <i className="fa-solid fa-magnifying-glass" aria-hidden="true" style={{ color: MUTED }} />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Article, réf., client, n° de pièce…"
                  aria-label="Rechercher dans le catalogue"
                  enterKeyHint="search"
                  style={{ flex: 1, minWidth: 0, border: 0, outline: "none", background: "transparent", fontSize: 16, color: INK }}
                />
              </form>
            )}
            {(others.length > 0 || tools.length > 0) && (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 8 }}>
                {others.map((m, i) => (
                  <Tile key={m.id} color={FAMILY_COLORS[i % FAMILY_COLORS.length]} icon={renderIcon(m.icon, "#fff")} label={m.label} detail={accountHint(m)} onClick={() => go(() => onNavigate(m.id))} />
                ))}
                {tools.map((t, i) => (
                  <Tile
                    key={`tool-${t.id}`}
                    color={FAMILY_COLORS[(others.length + i) % FAMILY_COLORS.length]}
                    icon={<i className={toolIcon(t)} />}
                    label={t.label}
                    detail={accountHint(t)}
                    external={isToolExternal(t)}
                    onClick={() => go(() => onOpenTool(t))}
                  />
                ))}
              </div>
            )}
            <div style={{ background: "#fff", borderRadius: 14, border: "1px solid #ecebe7", padding: "0 10px" }}>
              {onProfile && <Row icon="fa-solid fa-user" label="Mon profil" detail={profileName} onClick={() => go(onProfile)} />}
              {onTryV21 && <Row icon="fa-solid fa-flask" label="Essayer l'interface 2.1 ß" onClick={() => go(onTryV21)} />}
              {onLogout && <Row icon="fa-solid fa-right-from-bracket" label="Se déconnecter" onClick={() => go(onLogout)} />}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
