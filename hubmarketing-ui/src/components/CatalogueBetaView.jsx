import { useMemo, useState, useEffect } from "react";

// Nouvelle direction visuelle pour le Catalogue Produits (opt-in, voir le bouton
// "bêta" dans ProductsModule). Consomme le MEME état/logique que l'écran
// classique (props issues de `catalogueBetaProps` dans App.jsx) : aucune donnee
// n'est dupliquee ou simulee ici, seule la presentation change.
//
// Perimetre couvert : recherche, tri, filtres (etat / categorie Sage /
// categorie Presta / fournisseur), pagination, vue Liste/Cartes, selection
// multiple + sync Presta de la selection, sync stocks en masse, export XLSX
// de la selection, fiche produit en tiroir (infos/images/prix/stocks reels,
// historique et duplication pas encore branches - voir notes inline).
// Pas encore porte ici (toujours disponible via "revenir au classique") :
// liaison/delaison de declinaisons, designation Presta en masse, changement
// de categorie en masse, export Photoshop data-driven, scanner code-barres.

const T = {
  bg: "#F5F7FB",
  surface: "#FFFFFF",
  surfaceSecondary: "#F8FAFD",
  textPrimary: "#111827",
  textSecondary: "#64748B",
  textMuted: "#94A3B8",
  primary: "#1677FF",
  primarySoft: "#EAF3FF",
  success: "#13A463",
  successSoft: "#E8F8F0",
  warning: "#F59E0B",
  warningSoft: "#FFF4DE",
  danger: "#F04455",
  dangerSoft: "#FFECEF",
  border: "#E5EAF2",
};

const KPI_ORDER = [
  { label: "Parents visibles", tone: T.textPrimary, toneSoft: T.surfaceSecondary },
  { label: "Sync complète", tone: T.success, toneSoft: T.successSoft },
  { label: "Ruptures", tone: T.danger, toneSoft: T.dangerSoft },
  { label: "Prix non sync", tone: T.warning, toneSoft: T.warningSoft },
  { label: "Désignation non sync", tone: T.warning, toneSoft: T.warningSoft },
];

const selectStyle = {
  height: 38, width: "100%", border: `1px solid ${T.border}`, borderRadius: 10,
  background: T.surface, color: T.textPrimary, fontSize: 12.5, padding: "0 10px",
  outline: "none", fontFamily: "inherit",
};

const fieldLabelStyle = {
  fontSize: 10.5, fontWeight: 700, color: T.textMuted, textTransform: "uppercase", letterSpacing: ".06em",
};

const barBtn = {
  height: 36, padding: "0 12px", borderRadius: 9, border: `1px solid ${T.border}`,
  background: T.surface, color: T.textPrimary, fontSize: 12.5, fontWeight: 600,
  cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 6, whiteSpace: "nowrap",
};

const menuStyle = {
  position: "absolute", top: "calc(100% + 6px)", right: 0, minWidth: 220, background: T.surface,
  border: `1px solid ${T.border}`, borderRadius: 10, boxShadow: "0 12px 28px -8px rgba(17,24,39,.25)",
  padding: 6, zIndex: 20, display: "flex", flexDirection: "column", gap: 2,
};

const menuItem = {
  display: "block", width: "100%", textAlign: "left", padding: "8px 10px", borderRadius: 7,
  border: "none", background: "none", fontSize: 12.5, color: T.textPrimary, cursor: "pointer",
};

function statusForStock(stock, stockMin) {
  const s = Number(stock || 0);
  const min = Number(stockMin || 0);
  if (s <= 0) return { label: "Rupture", tone: T.danger, toneSoft: T.dangerSoft };
  if (min > 0 && s <= min) return { label: "Stock faible", tone: T.warning, toneSoft: T.warningSoft };
  return { label: "En stock", tone: T.success, toneSoft: T.successSoft };
}

function syncBadge(sage, presta) {
  if (sage && presta) return { label: "Synchronisé", tone: T.success, toneSoft: T.successSoft };
  if (sage && !presta) return { label: "Sage seul", tone: T.warning, toneSoft: T.warningSoft };
  if (!sage && presta) return { label: "Presta seul", tone: T.danger, toneSoft: T.dangerSoft };
  return { label: "Non lié", tone: T.textMuted, toneSoft: T.surfaceSecondary };
}

const DRAWER_TABS = [
  ["info", "Informations"],
  ["images", "Images"],
  ["price", "Prix"],
  ["stock", "Stocks"],
  ["history", "Historique"],
];

const MAIN_TABS = [
  ["list", "Liste"],
  ["cards", "Cartes"],
  ["analyse", "Analyse"],
  ["stats", "Statistiques"],
  ["sync", "Synchronisation"],
  ["history", "Historique"],
];

const KPI_ICONS = {
  "Parents visibles": { path: "M21 8l-9-5-9 5 9 5 9-5zM3 8v8l9 5 9-5V8", tone: "primary" },
  "Sync complète": { path: "M20 6L9 17l-5-5", tone: "success" },
  "Ruptures": { path: "M12 9v4m0 4h.01M12 3l9 16H3z", tone: "danger" },
  "Prix non sync": { path: "M12 9v4m0 4h.01M12 3l9 16H3z", tone: "warning" },
  "Désignation non sync": { path: "M12 9v4m0 4h.01M12 3l9 16H3z", tone: "warning" },
};

function KpiIcon({ tile }) {
  const meta = KPI_ICONS[tile.label] || { path: "M4 6h16M4 12h16M4 18h16", tone: "primary" };
  const toneColor = { primary: T.primary, success: T.success, warning: T.warning, danger: T.danger }[meta.tone];
  const toneSoft = { primary: T.primarySoft, success: T.successSoft, warning: T.warningSoft, danger: T.dangerSoft }[meta.tone];
  return (
    <span style={{ width: 32, height: 32, borderRadius: 9, background: toneSoft, display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke={toneColor} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={meta.path} /></svg>
    </span>
  );
}

export default function CatalogueBetaView({
  groupedFiltered = [], visibleRows = [],
  search = "", setSearch = () => {},
  sort = "name_asc", setSort = () => {},
  filter = "all", setFilter = () => {},
  cat = "all", setCat = () => {},
  catPresta = "all", setCatPresta = () => {},
  catalogSupplierFilter = "all", setCatalogSupplierFilter = () => {},
  catalogCategoryOptions = [], catalogCategoryPrestaOptions = [], catalogSupplierOptions = [], catalogCategoryCounts = [],
  colFilters = {}, setColFilters = () => {},
  STATUS = [], catalogSummaryTiles = [],
  page = 1, setPage = () => {}, PAGE_SIZE = 50, totalPages = 1, pageSafe = 1,
  visibleStockValue = 0,
  photoshopSelection = new Set(), setPhotoshopSelection = () => {}, selectedPhotoshopRows = [], togglePhotoshopRowSelection = () => {},
  onOpenProduct = () => {},
  syncSelectedRowsToPresta = () => {}, catalogBulkSyncState = { loading: false },
  syncCatalogStocksToPresta = () => {}, catalogStockSyncState = { loading: false }, catalogStockSyncScope = { refs: [] },
  syncRowToPresta = () => {}, rowSyncState = { loadingId: 0 },
  exportCatalogXlsx = () => {}, catalogExportXlsxBusy = false, catalogXlsxSelectedCount = 0, catalogXlsxTotalColumns = 0,
  onRefreshData = null,
  money = (n) => `${n} F`, mojibakeFix = (s) => s, ProductThumb = () => null,
  API_BASE = "",
}) {
  const kpis = useMemo(() => (
    KPI_ORDER.map((meta) => {
      const tile = catalogSummaryTiles.find((t) => t.label === meta.label);
      return tile ? { ...meta, ...tile } : null;
    }).filter(Boolean)
  ), [catalogSummaryTiles]);

  const allVisibleSelected = visibleRows.length > 0 && visibleRows.every((p) => photoshopSelection.has(Number(p?.id || 0)));

  const handleKpiClick = (tile) => {
    if (tile.onClick) return tile.onClick();
    if (!tile.filterId) return;
    setFilter(String(filter || "") === String(tile.filterId) ? "all" : tile.filterId);
    setPage(1);
  };

  const [mainTab, setMainTab] = useState("list");
  const view = mainTab === "cards" ? "cards" : "list";
  const setView = (v) => setMainTab(v === "cards" ? "cards" : "list");
  const [openMenu, setOpenMenu] = useState(null); // 'export' | 'layout' | 'more' | null
  const [note, setNote] = useState("");
  const [openId, setOpenId] = useState(null);
  const [drawerTab, setDrawerTab] = useState("info");
  const [catExpanded, setCatExpanded] = useState(false);

  const openIndex = openId == null ? -1 : groupedFiltered.findIndex((p) => p.id === openId);
  const openProduct = openIndex >= 0 ? groupedFiltered[openIndex] : null;
  const stepDrawer = (dir) => {
    if (!groupedFiltered.length) return;
    const from = openIndex >= 0 ? openIndex : 0;
    const next = (from + dir + groupedFiltered.length) % groupedFiltered.length;
    setOpenId(groupedFiltered[next].id);
    setDrawerTab("info");
  };
  const openDrawer = (p) => { setOpenId(p.id); setDrawerTab("info"); };

  const showNote = (msg) => { setNote(msg); setTimeout(() => setNote(""), 3500); };

  const [gallery, setGallery] = useState({ loading: false, images: [], index: 0 });
  useEffect(() => {
    if (!openProduct || drawerTab !== "images") return;
    const pid = Number(openProduct.id || 0);
    const fallback = (openProduct.imageProxyUrl || openProduct.imageUrl)
      ? [{ imageId: 0, src: openProduct.imageProxyUrl || openProduct.imageUrl }]
      : [];
    setGallery({ loading: true, images: fallback, index: 0 });
    if (!pid) { setGallery({ loading: false, images: fallback, index: 0 }); return; }
    let cancelled = false;
    fetch(`${API_BASE}/prestashop/product-gallery/${pid}?nocache=1`)
      .then((r) => r.json())
      .then((j) => {
        if (cancelled) return;
        const ids = (Array.isArray(j?.rows) ? j.rows : []).map((x) => Number(x?.id)).filter(Boolean);
        const images = ids.length ? ids.map((imageId) => ({ imageId, src: `${API_BASE}/prestashop/image/${pid}/${imageId}` })) : fallback;
        setGallery({ loading: false, images, index: 0 });
      })
      .catch(() => { if (!cancelled) setGallery({ loading: false, images: fallback, index: 0 }); });
    return () => { cancelled = true; };
  }, [openProduct?.id, drawerTab, API_BASE]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16, fontFamily: "Inter,-apple-system,'Segoe UI',sans-serif" }} onClick={() => openMenu && setOpenMenu(null)}>

      <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "flex-start" }}>
        <div style={{ flex: "1 1 260px" }}>
          <div style={{ fontSize: 28, fontWeight: 700, letterSpacing: "-0.02em", color: T.textPrimary }}>Catalogue Produits</div>
          <div style={{ fontSize: 13.5, color: T.textSecondary, marginTop: 2 }}>Gérez, filtrez et synchronisez vos produits — nouvelle interface en test.</div>
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <button
            style={barBtn}
            onClick={(e) => { e.stopPropagation(); showNote("Le catalogue est alimenté automatiquement depuis Sage — pas d'import manuel de fichier ici."); }}
          >
            ⬇ Importer
          </button>

          <div style={{ position: "relative" }}>
            <button style={barBtn} onClick={(e) => { e.stopPropagation(); setOpenMenu(openMenu === "export" ? null : "export"); }}>
              ⬆ Exporter ▾
            </button>
            {openMenu === "export" && (
              <div style={menuStyle} onClick={(e) => e.stopPropagation()}>
                <div style={{ padding: "4px 10px 8px", fontSize: 11, color: T.textMuted }}>
                  {selectedPhotoshopRows.length === 0 ? "Sélectionnez des lignes pour exporter." : `${catalogXlsxSelectedCount}/${catalogXlsxTotalColumns} colonnes incluses`}
                </div>
                <button
                  style={{ ...menuItem, opacity: (selectedPhotoshopRows.length === 0 || catalogExportXlsxBusy) ? 0.5 : 1, cursor: (selectedPhotoshopRows.length === 0 || catalogExportXlsxBusy) ? "default" : "pointer" }}
                  disabled={selectedPhotoshopRows.length === 0 || catalogExportXlsxBusy}
                  onClick={() => { exportCatalogXlsx(); setOpenMenu(null); }}
                >
                  {catalogExportXlsxBusy ? "Export en cours…" : `Exporter la sélection en XLSX (${selectedPhotoshopRows.length})`}
                </button>
              </div>
            )}
          </div>

          <div style={{ position: "relative" }}>
            <button style={barBtn} onClick={(e) => { e.stopPropagation(); setOpenMenu(openMenu === "layout" ? null : "layout"); }}>
              Dispositions ▾
            </button>
            {openMenu === "layout" && (
              <div style={menuStyle} onClick={(e) => e.stopPropagation()}>
                <button style={{ ...menuItem, color: view === "list" ? T.primary : T.textPrimary, fontWeight: view === "list" ? 700 : 600 }} onClick={() => { setView("list"); setOpenMenu(null); }}>
                  {view === "list" ? "✓ " : ""}Vue Liste
                </button>
                <button style={{ ...menuItem, color: view === "cards" ? T.primary : T.textPrimary, fontWeight: view === "cards" ? 700 : 600 }} onClick={() => { setView("cards"); setOpenMenu(null); }}>
                  {view === "cards" ? "✓ " : ""}Vue Cartes
                </button>
              </div>
            )}
          </div>

          <div style={{ display: "flex", background: T.surfaceSecondary, border: `1px solid ${T.border}`, borderRadius: 9, padding: 3, gap: 2 }}>
            <button
              onClick={() => setView("list")}
              title="Vue liste"
              style={{ width: 30, height: 28, borderRadius: 6, border: "none", cursor: "pointer", background: view === "list" ? T.surface : "transparent", color: view === "list" ? T.primary : T.textMuted, boxShadow: view === "list" ? "0 1px 2px rgba(17,24,39,.12)" : "none" }}
            >☰</button>
            <button
              onClick={() => setView("cards")}
              title="Vue cartes"
              style={{ width: 30, height: 28, borderRadius: 6, border: "none", cursor: "pointer", background: view === "cards" ? T.surface : "transparent", color: view === "cards" ? T.primary : T.textMuted, boxShadow: view === "cards" ? "0 1px 2px rgba(17,24,39,.12)" : "none" }}
            >▦</button>
          </div>

          <div style={{ position: "relative" }}>
            <button style={{ ...barBtn, width: 36, padding: 0, justifyContent: "center" }} onClick={(e) => { e.stopPropagation(); setOpenMenu(openMenu === "more" ? null : "more"); }}>⋯</button>
            {openMenu === "more" && (
              <div style={menuStyle} onClick={(e) => e.stopPropagation()}>
                <button
                  style={menuItem}
                  onClick={() => {
                    setSearch(""); setFilter("all"); setCat("all"); setCatPresta("all"); setCatalogSupplierFilter("all");
                    setColFilters((prev) => ({ ...prev, priceMin: "", priceMax: "", stockMin: "", stockMax: "" }));
                    setPage(1);
                    setOpenMenu(null);
                  }}
                >Réinitialiser les filtres</button>
                {onRefreshData && (
                  <button style={menuItem} onClick={() => { onRefreshData(); setOpenMenu(null); }}>Rafraîchir les données</button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      <div style={{ display: "flex", gap: 20, borderBottom: `1px solid ${T.border}` }}>
        {MAIN_TABS.map(([id, label]) => (
          <button
            key={id}
            onClick={() => setMainTab(id)}
            style={{
              padding: "9px 1px", background: "none", border: "none", cursor: "pointer",
              fontSize: 13, fontWeight: mainTab === id ? 700 : 500,
              color: mainTab === id ? T.primary : T.textSecondary,
              borderBottom: mainTab === id ? `2px solid ${T.primary}` : "2px solid transparent",
            }}
          >
            {label}
          </button>
        ))}
      </div>

      {note && (
        <div style={{ background: T.primarySoft, color: T.primary, border: `1px solid ${T.primary}`, borderRadius: 10, padding: "9px 12px", fontSize: 12.5, fontWeight: 600 }}>
          {note}
        </div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(180px,1fr))", gap: 10 }}>
        {kpis.map((k) => {
          const clickable = !!(k.onClick || k.filterId);
          const active = String(filter || "") === String(k.filterId || "__none__");
          return (
            <button
              key={k.label}
              onClick={clickable ? () => handleKpiClick(k) : undefined}
              style={{
                textAlign: "left", background: active ? T.primarySoft : T.surface,
                border: `1px solid ${active ? T.primary : T.border}`, borderRadius: 14,
                padding: "13px 14px", cursor: clickable ? "pointer" : "default",
                display: "flex", alignItems: "flex-start", gap: 10,
                boxShadow: "0 1px 2px rgba(17,24,39,.04)",
              }}
            >
              <KpiIcon tile={k} />
              <span style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <span style={{ fontSize: 11.5, fontWeight: 600, color: T.textSecondary }}>{k.label}</span>
                <span style={{ fontSize: 21, fontWeight: 700, color: k.tone || T.textPrimary }}>{k.value}</span>
              </span>
            </button>
          );
        })}
      </div>

      {mainTab === "sync" ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(180px,1fr))", gap: 10 }}>
            {[
              ["sync", "Synchronisés", T.success, T.successSoft],
              ["unsync", "Non synchronisés", T.danger, T.dangerSoft],
              ["price_mismatch", "Prix non sync", T.warning, T.warningSoft],
              ["designation_mismatch", "Désignation non sync", T.warning, T.warningSoft],
            ].map(([id, label, tone, toneSoft]) => {
              const st = STATUS.find((s) => s.id === id);
              if (!st) return null;
              return (
                <button
                  key={id}
                  onClick={() => { setFilter(id); setMainTab("list"); setPage(1); }}
                  style={{ textAlign: "left", background: T.surface, border: `1px solid ${T.border}`, borderRadius: 14, padding: "13px 14px", cursor: "pointer" }}
                >
                  <div style={{ fontSize: 11.5, fontWeight: 600, color: T.textSecondary }}>{label}</div>
                  <div style={{ fontSize: 21, fontWeight: 700, color: tone, marginTop: 4 }}>{st.count.toLocaleString("fr-FR")}</div>
                  <div style={{ marginTop: 8, height: 6, borderRadius: 999, background: toneSoft, overflow: "hidden" }}>
                    <div style={{ height: "100%", width: `${STATUS[0]?.count ? Math.min(100, (st.count / STATUS[0].count) * 100) : 0}%`, background: tone }} />
                  </div>
                </button>
              );
            })}
          </div>
          <div style={{ fontSize: 11.5, color: T.textMuted }}>Sur {STATUS[0]?.count?.toLocaleString("fr-FR") || 0} produits au total. Cliquer une carte filtre la liste sur cet état.</div>
        </div>
      ) : mainTab === "stats" ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(160px,1fr))", gap: 10 }}>
            <div style={{ background: T.surface, border: `1px solid ${T.border}`, borderRadius: 14, padding: "13px 14px" }}>
              <div style={{ fontSize: 11.5, fontWeight: 600, color: T.textSecondary }}>Parents (filtre actuel)</div>
              <div style={{ fontSize: 21, fontWeight: 700, marginTop: 4 }}>{groupedFiltered.length.toLocaleString("fr-FR")}</div>
            </div>
            <div style={{ background: T.surface, border: `1px solid ${T.border}`, borderRadius: 14, padding: "13px 14px" }}>
              <div style={{ fontSize: 11.5, fontWeight: 600, color: T.textSecondary }}>Valeur de stock (filtre actuel)</div>
              <div style={{ fontSize: 21, fontWeight: 700, marginTop: 4 }}>{money(visibleStockValue)}</div>
            </div>
            <div style={{ background: T.surface, border: `1px solid ${T.border}`, borderRadius: 14, padding: "13px 14px" }}>
              <div style={{ fontSize: 11.5, fontWeight: 600, color: T.textSecondary }}>Catégories Sage recensées</div>
              <div style={{ fontSize: 21, fontWeight: 700, marginTop: 4 }}>{catalogCategoryCounts.length}</div>
            </div>
          </div>
          <div style={{ background: T.surface, border: `1px solid ${T.border}`, borderRadius: 14, padding: 16 }}>
            <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 12 }}>Répartition par catégorie Sage (tout le catalogue)</div>
            {catalogCategoryCounts.slice(0, 8).map(([name, count]) => {
              const max = catalogCategoryCounts[0]?.[1] || 1;
              return (
                <div key={name} style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 9, fontSize: 12 }}>
                  <span style={{ width: 150, flexShrink: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: T.textSecondary }}>{mojibakeFix(name)}</span>
                  <div style={{ flex: 1, height: 8, borderRadius: 999, background: T.surfaceSecondary, overflow: "hidden" }}>
                    <div style={{ height: "100%", width: `${(count / max) * 100}%`, background: T.primary, borderRadius: 999 }} />
                  </div>
                  <span style={{ width: 44, textAlign: "right", fontWeight: 600, fontVariantNumeric: "tabular-nums" }}>{count}</span>
                </div>
              );
            })}
          </div>
        </div>
      ) : mainTab === "analyse" ? (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(180px,1fr))", gap: 10 }}>
          {[
            ["slow", "Rotation lente", "Produits sans vente depuis longtemps"],
            ["promo_active", "Promo en cours", "Produits actuellement en promotion"],
            ["promo_with_image", "Promo + image", "Promotions avec visuel prêt"],
            ["new", "Nouveaux", "Ajoutés récemment depuis Sage"],
          ].map(([id, label, sub]) => {
            const st = STATUS.find((s) => s.id === id);
            if (!st) return null;
            return (
              <button
                key={id}
                onClick={() => { setFilter(id); setMainTab("list"); setPage(1); }}
                style={{ textAlign: "left", background: T.surface, border: `1px solid ${T.border}`, borderRadius: 14, padding: "13px 14px", cursor: "pointer" }}
              >
                <div style={{ fontSize: 11.5, fontWeight: 600, color: T.textSecondary }}>{label}</div>
                <div style={{ fontSize: 21, fontWeight: 700, marginTop: 4 }}>{st.count.toLocaleString("fr-FR")}</div>
                <div style={{ fontSize: 10.5, color: T.textMuted, marginTop: 4 }}>{sub}</div>
              </button>
            );
          })}
          <div style={{ gridColumn: "1 / -1", fontSize: 11.5, color: T.textMuted }}>
            Comparaison de marge et positionnement prix pas encore disponibles ici — nécessitent des données de coût non exposées à cet écran.
          </div>
        </div>
      ) : mainTab === "history" ? (
        <div style={{ background: T.surface, border: `1px solid ${T.border}`, borderRadius: 14, padding: 24, textAlign: "center", color: T.textSecondary, fontSize: 13 }}>
          Aucun journal de modifications n'est exposé par l'API pour l'instant — il n'existe pas de source de données à brancher ici tant que ce point n'est pas ajouté côté serveur.
        </div>
      ) : (
      <>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
        <div style={{ flex: "1 1 260px", minWidth: 200, height: 40, border: `1px solid ${T.border}`, borderRadius: 11, background: T.surface, display: "flex", alignItems: "center", padding: "0 12px", gap: 8 }}>
          <span style={{ color: T.textMuted, fontSize: 13 }}>🔍</span>
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Nom, référence, catégorie, fournisseur…"
            style={{ border: "none", outline: "none", background: "none", fontSize: 13, color: T.textPrimary, flex: 1, minWidth: 0, fontFamily: "inherit" }}
          />
        </div>
        <select value={sort} onChange={(e) => setSort(e.target.value)} style={{ ...selectStyle, width: "auto", minWidth: 170 }}>
          <option value="name_asc">Nom A-Z</option>
          <option value="name_desc">Nom Z-A</option>
          <option value="stock_desc">Stock décroissant</option>
          <option value="stock_asc">Stock croissant</option>
          <option value="priceShop_desc">TTC décroissant</option>
          <option value="priceShop_asc">TTC croissant</option>
          <option value="sales_desc">Ventes décroissantes</option>
          <option value="days_desc">Rotation lente</option>
        </select>
        <button
          onClick={syncCatalogStocksToPresta}
          disabled={catalogStockSyncState.loading || (catalogStockSyncScope?.refs?.length || 0) === 0}
          style={{
            height: 40, padding: "0 14px", borderRadius: 10, border: `1px solid ${T.primary}`,
            background: T.primary, color: "#fff", fontSize: 12.5, fontWeight: 600,
            cursor: catalogStockSyncState.loading ? "wait" : "pointer",
            opacity: (catalogStockSyncScope?.refs?.length || 0) === 0 ? 0.5 : 1,
          }}
        >
          {catalogStockSyncState.loading ? "Sync stocks…" : `Sync stocks (${catalogStockSyncScope?.refs?.length || 0})`}
        </button>
      </div>

      <div style={{ display: "flex", gap: 16, alignItems: "flex-start" }}>
        <aside style={{ width: 220, flexShrink: 0, background: T.surface, border: `1px solid ${T.border}`, borderRadius: 14, padding: 14, display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: T.textPrimary }}>Filtres</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <span style={fieldLabelStyle}>État</span>
            {STATUS.map((s) => (
              <label key={s.id} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, color: T.textPrimary, cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={filter === s.id}
                  onChange={() => { setFilter(s.id); setPage(1); }}
                  style={{ accentColor: T.primary }}
                />
                <span style={{ flex: 1 }}>{s.label}</span>
                <span style={{ color: T.textMuted, fontSize: 11, fontVariantNumeric: "tabular-nums" }}>({s.count})</span>
              </label>
            ))}
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <span style={fieldLabelStyle}>Catégorie Sage</span>
            <select value={catalogCategoryOptions.includes(cat) ? cat : "all"} onChange={(e) => { setCat(e.target.value); setPage(1); }} style={selectStyle}>
              <option value="all">Toutes catégories</option>
              {catalogCategoryOptions.map((c) => <option key={c} value={c}>{mojibakeFix(c)}</option>)}
            </select>
            {(catExpanded ? catalogCategoryCounts : catalogCategoryCounts.slice(0, 5)).map(([name, count]) => (
              <label key={name} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, color: T.textPrimary, cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={cat === name}
                  onChange={() => { setCat(cat === name ? "all" : name); setPage(1); }}
                  style={{ accentColor: T.primary }}
                />
                <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{mojibakeFix(name)}</span>
                <span style={{ color: T.textMuted, fontSize: 11, fontVariantNumeric: "tabular-nums" }}>({count})</span>
              </label>
            ))}
            {catalogCategoryCounts.length > 5 && (
              <button onClick={() => setCatExpanded((v) => !v)} style={{ alignSelf: "flex-start", background: "none", border: "none", color: T.primary, fontSize: 11.5, fontWeight: 600, cursor: "pointer", padding: 0 }}>
                {catExpanded ? "Voir moins" : "Voir plus"}
              </button>
            )}
          </div>
          <label style={{ display: "flex", flexDirection: "column", gap: 5 }}>
            <span style={fieldLabelStyle}>Catégorie Presta</span>
            <select value={catPresta} onChange={(e) => { setCatPresta(e.target.value); setPage(1); }} style={selectStyle}>
              <option value="all">Toutes catégories Presta</option>
              {catalogCategoryPrestaOptions.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </label>
          <label style={{ display: "flex", flexDirection: "column", gap: 5 }}>
            <span style={fieldLabelStyle}>Fournisseur</span>
            <select value={catalogSupplierFilter} onChange={(e) => { setCatalogSupplierFilter(e.target.value); setPage(1); }} style={selectStyle}>
              <option value="all">Tous fournisseurs</option>
              {catalogSupplierOptions.map((s) => <option key={s} value={s}>{mojibakeFix(s)}</option>)}
            </select>
          </label>
          <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
            <span style={fieldLabelStyle}>Prix TTC</span>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <input type="number" placeholder="Min" value={colFilters.priceMin || ""} onChange={(e) => { setColFilters((prev) => ({ ...prev, priceMin: e.target.value })); setPage(1); }} style={{ ...selectStyle, height: 34, padding: "0 8px" }} />
              <span style={{ color: T.textMuted }}>—</span>
              <input type="number" placeholder="Max" value={colFilters.priceMax || ""} onChange={(e) => { setColFilters((prev) => ({ ...prev, priceMax: e.target.value })); setPage(1); }} style={{ ...selectStyle, height: 34, padding: "0 8px" }} />
            </div>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
            <span style={fieldLabelStyle}>Stock</span>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <input type="number" placeholder="Min" value={colFilters.stockMin || ""} onChange={(e) => { setColFilters((prev) => ({ ...prev, stockMin: e.target.value })); setPage(1); }} style={{ ...selectStyle, height: 34, padding: "0 8px" }} />
              <span style={{ color: T.textMuted }}>—</span>
              <input type="number" placeholder="Max" value={colFilters.stockMax || ""} onChange={(e) => { setColFilters((prev) => ({ ...prev, stockMax: e.target.value })); setPage(1); }} style={{ ...selectStyle, height: 34, padding: "0 8px" }} />
            </div>
          </div>
          <div style={{ fontSize: 11, color: T.textMuted, paddingTop: 4, borderTop: `1px solid ${T.border}` }}>
            {groupedFiltered.length.toLocaleString("fr-FR")} parent(s) · valeur stock {money(visibleStockValue)}
          </div>
        </aside>

        <section style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 10 }}>
          {selectedPhotoshopRows.length > 0 && (
            <div style={{ display: "flex", alignItems: "center", gap: 10, background: T.primarySoft, border: `1px solid ${T.primary}`, borderRadius: 12, padding: "8px 12px", flexWrap: "wrap" }}>
              <span style={{ fontSize: 12.5, fontWeight: 600, color: T.primary }}>{selectedPhotoshopRows.length} sélectionné{selectedPhotoshopRows.length > 1 ? "s" : ""}</span>
              <button
                onClick={syncSelectedRowsToPresta}
                disabled={catalogBulkSyncState.loading}
                style={{ height: 30, padding: "0 12px", borderRadius: 8, border: "none", background: T.primary, color: "#fff", fontSize: 12, fontWeight: 600, cursor: "pointer" }}
              >
                {catalogBulkSyncState.loading ? "Sync…" : "Synchroniser la sélection"}
              </button>
              <button
                onClick={() => { exportCatalogXlsx(); }}
                disabled={catalogExportXlsxBusy}
                style={{ height: 30, padding: "0 12px", borderRadius: 8, border: `1px solid ${T.border}`, background: T.surface, color: T.textPrimary, fontSize: 12, fontWeight: 600, cursor: "pointer" }}
              >
                {catalogExportXlsxBusy ? "Export…" : "Exporter XLSX"}
              </button>
              <button
                onClick={() => setPhotoshopSelection(new Set())}
                style={{ height: 30, padding: "0 12px", borderRadius: 8, border: `1px solid ${T.border}`, background: T.surface, color: T.textSecondary, fontSize: 12, fontWeight: 600, cursor: "pointer" }}
              >
                Vider
              </button>
              <span style={{ marginLeft: "auto", fontSize: 11, color: T.textSecondary }}>Déclinaisons, désignation et catégorie en masse restent dans l'interface classique pour l'instant.</span>
            </div>
          )}

          {view === "cards" ? (
            <div style={{ background: T.surface, border: `1px solid ${T.border}`, borderRadius: 14, padding: 14 }}>
              {visibleRows.length === 0 ? (
                <div style={{ padding: "40px 16px", textAlign: "center", color: T.textMuted, fontSize: 13 }}>Aucun produit trouvé pour ces filtres.</div>
              ) : (
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(150px,1fr))", gap: 12 }}>
                  {visibleRows.map((p) => {
                    const stockMeta = statusForStock(p.stock, p.stockMin);
                    return (
                      <div key={p.id} onClick={() => openDrawer(p)} style={{ border: `1px solid ${openId === p.id ? T.primary : T.border}`, borderRadius: 12, overflow: "hidden", cursor: "pointer", background: T.surface }}>
                        <div style={{ aspectRatio: "1/1", background: T.surfaceSecondary, display: "flex", alignItems: "center", justifyContent: "center" }}>
                          <ProductThumb product={p} size={72} />
                        </div>
                        <div style={{ padding: 10, display: "flex", flexDirection: "column", gap: 4 }}>
                          <div style={{ fontSize: 12, fontWeight: 600, color: T.textPrimary, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{mojibakeFix(p.name || "")}</div>
                          <div style={{ fontSize: 13, fontWeight: 700 }}>{money(p.priceShop)}</div>
                          <span style={{ alignSelf: "flex-start", display: "inline-flex", height: 19, padding: "0 7px", borderRadius: 999, background: stockMeta.toneSoft, color: stockMeta.tone, fontSize: 9.5, fontWeight: 700, alignItems: "center" }}>{stockMeta.label}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
          <div style={{ background: T.surface, border: `1px solid ${T.border}`, borderRadius: 14, overflow: "hidden" }}>
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 680 }}>
                <thead>
                  <tr style={{ background: T.surfaceSecondary }}>
                    <th style={{ padding: "10px 12px", width: 36 }}>
                      <input
                        type="checkbox"
                        checked={allVisibleSelected}
                        onChange={(e) => {
                          const next = new Set(photoshopSelection);
                          visibleRows.forEach((p) => {
                            const id = Number(p?.id || 0);
                            if (!id) return;
                            if (e.target.checked) next.add(id); else next.delete(id);
                          });
                          setPhotoshopSelection(next);
                        }}
                      />
                    </th>
                    {["Produit", "Réf.", "Catégorie", "Fournisseur", "Stock", "Prix TTC", "Statut", "Sync"].map((h) => (
                      <th key={h} style={{ padding: "10px 12px", textAlign: h === "Stock" || h === "Prix TTC" ? "right" : "left", fontSize: 10.5, fontWeight: 700, color: T.textMuted, textTransform: "uppercase", letterSpacing: ".05em", whiteSpace: "nowrap" }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {visibleRows.length === 0 ? (
                    <tr><td colSpan={8} style={{ padding: "40px 16px", textAlign: "center", color: T.textMuted, fontSize: 13 }}>Aucun produit trouvé pour ces filtres.</td></tr>
                  ) : visibleRows.map((p) => {
                    const stockMeta = statusForStock(p.stock, p.stockMin);
                    const syncMeta = syncBadge(p.sage, p.presta);
                    const checked = photoshopSelection.has(Number(p?.id || 0));
                    return (
                      <tr
                        key={p.id}
                        onClick={() => openDrawer(p)}
                        style={{ borderTop: `1px solid ${T.border}`, cursor: "pointer", background: openId === p.id ? T.primarySoft : "transparent" }}
                        onMouseEnter={(e) => { if (openId !== p.id) e.currentTarget.style.background = T.surfaceSecondary; }}
                        onMouseLeave={(e) => { if (openId !== p.id) e.currentTarget.style.background = "transparent"; }}
                      >
                        <td style={{ padding: "11px 12px" }} onClick={(e) => e.stopPropagation()}>
                          <input type="checkbox" checked={checked} onChange={(e) => togglePhotoshopRowSelection(p, !!e.target.checked)} />
                        </td>
                        <td style={{ padding: "11px 12px" }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                            <ProductThumb product={p} size={36} />
                            <span style={{ fontSize: 12.5, fontWeight: 600, color: T.textPrimary }}>{mojibakeFix(p.name || "")}</span>
                          </div>
                        </td>
                        <td style={{ padding: "11px 12px", fontSize: 11.5, color: T.textMuted, fontFamily: "monospace" }}>{p.displayRef ? mojibakeFix(p.displayRef) : "—"}</td>
                        <td style={{ padding: "11px 12px", fontSize: 12 }}>{p.category ? mojibakeFix(p.category) : "—"}</td>
                        <td style={{ padding: "11px 12px", fontSize: 12, color: T.textSecondary }}>{p.supplier ? mojibakeFix(p.supplier) : "—"}</td>
                        <td style={{ padding: "11px 12px", textAlign: "right", fontSize: 12.5, fontWeight: 600 }}>{p.stock}</td>
                        <td style={{ padding: "11px 12px", textAlign: "right", fontSize: 12.5, fontWeight: 700, whiteSpace: "nowrap" }}>{money(p.priceShop)}</td>
                        <td style={{ padding: "11px 12px" }}>
                          <span style={{ display: "inline-flex", height: 22, padding: "0 9px", borderRadius: 999, background: stockMeta.toneSoft, color: stockMeta.tone, fontSize: 10.5, fontWeight: 700, alignItems: "center", whiteSpace: "nowrap" }}>{stockMeta.label}</span>
                        </td>
                        <td style={{ padding: "11px 12px" }}>
                          <span style={{ display: "inline-flex", height: 22, padding: "0 9px", borderRadius: 999, background: syncMeta.toneSoft, color: syncMeta.tone, fontSize: 10.5, fontWeight: 700, alignItems: "center", whiteSpace: "nowrap" }}>{syncMeta.label}</span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "10px 14px", borderTop: `1px solid ${T.border}`, fontSize: 12, color: T.textSecondary, flexWrap: "wrap", gap: 8 }}>
              <span>{groupedFiltered.length === 0 ? "0 parent" : `${(pageSafe - 1) * PAGE_SIZE + 1}–${Math.min(groupedFiltered.length, pageSafe * PAGE_SIZE)} sur ${groupedFiltered.length.toLocaleString("fr-FR")} parents`}</span>
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <button onClick={() => setPage(Math.max(1, pageSafe - 1))} disabled={pageSafe <= 1} style={{ width: 28, height: 28, borderRadius: 8, border: `1px solid ${T.border}`, background: T.surface, color: T.textSecondary, cursor: pageSafe <= 1 ? "default" : "pointer", opacity: pageSafe <= 1 ? 0.4 : 1 }}>‹</button>
                <span style={{ fontWeight: 600, color: T.textPrimary }}>{pageSafe} / {totalPages}</span>
                <button onClick={() => setPage(Math.min(totalPages, pageSafe + 1))} disabled={pageSafe >= totalPages} style={{ width: 28, height: 28, borderRadius: 8, border: `1px solid ${T.border}`, background: T.surface, color: T.textSecondary, cursor: pageSafe >= totalPages ? "default" : "pointer", opacity: pageSafe >= totalPages ? 0.4 : 1 }}>›</button>
              </div>
            </div>
          </div>
          )}
        </section>

        <aside
          style={{
            width: openProduct ? 380 : 0, flexShrink: 0, overflow: "hidden",
            transition: "width .2s ease", position: "sticky", top: 12,
          }}
        >
          {openProduct && (
            <div style={{ width: 380, background: T.surface, border: `1px solid ${T.border}`, borderRadius: 14, display: "flex", flexDirection: "column", maxHeight: "calc(100vh - 120px)" }} onClick={(e) => e.stopPropagation()}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "12px 14px", borderBottom: `1px solid ${T.border}` }}>
                <div style={{ flex: 1, minWidth: 0, fontSize: 14, fontWeight: 700, color: T.textPrimary, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                  {mojibakeFix(openProduct.name || "")}
                </div>
                <button onClick={() => stepDrawer(-1)} title="Produit précédent" style={{ width: 26, height: 26, borderRadius: 7, border: `1px solid ${T.border}`, background: T.surface, color: T.textSecondary, cursor: "pointer" }}>‹</button>
                <button onClick={() => stepDrawer(1)} title="Produit suivant" style={{ width: 26, height: 26, borderRadius: 7, border: `1px solid ${T.border}`, background: T.surface, color: T.textSecondary, cursor: "pointer" }}>›</button>
                <button onClick={() => setOpenId(null)} title="Fermer" style={{ width: 26, height: 26, borderRadius: 7, border: `1px solid ${T.border}`, background: T.surface, color: T.textSecondary, cursor: "pointer" }}>✕</button>
              </div>

              <div style={{ display: "flex", gap: 14, borderBottom: `1px solid ${T.border}`, padding: "0 14px", overflowX: "auto" }}>
                {DRAWER_TABS.map(([id, label]) => (
                  <button
                    key={id}
                    onClick={() => setDrawerTab(id)}
                    style={{
                      padding: "9px 1px", background: "none", border: "none", cursor: "pointer", whiteSpace: "nowrap",
                      fontSize: 12.5, fontWeight: drawerTab === id ? 700 : 500,
                      color: drawerTab === id ? T.primary : T.textSecondary,
                      borderBottom: drawerTab === id ? `2px solid ${T.primary}` : "2px solid transparent",
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div style={{ padding: 14, overflowY: "auto", flex: 1, display: "flex", flexDirection: "column", gap: 12 }}>
                {drawerTab === "info" && (
                  <>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {(() => { const m = statusForStock(openProduct.stock, openProduct.stockMin); return (
                        <span style={{ display: "inline-flex", height: 22, padding: "0 9px", borderRadius: 999, background: m.toneSoft, color: m.tone, fontSize: 10.5, fontWeight: 700, alignItems: "center" }}>{m.label}</span>
                      ); })()}
                      {(() => { const m = syncBadge(openProduct.sage, openProduct.presta); return (
                        <span style={{ display: "inline-flex", height: 22, padding: "0 9px", borderRadius: 999, background: m.toneSoft, color: m.tone, fontSize: 10.5, fontWeight: 700, alignItems: "center" }}>{m.label}</span>
                      ); })()}
                    </div>
                    <div style={{ display: "flex", flexDirection: "column" }}>
                      {[
                        ["Référence", openProduct.displayRef],
                        ["Catégorie Sage", openProduct.category],
                        ["Catégorie Presta", openProduct.categoryPresta],
                        ["Fournisseur", openProduct.supplier],
                        ["Ajout Sage", openProduct.createdAt],
                      ].filter(([, v]) => v).map(([k, v]) => (
                        <div key={k} style={{ display: "flex", justifyContent: "space-between", gap: 10, padding: "8px 0", borderBottom: `1px solid ${T.border}`, fontSize: 12.5 }}>
                          <span style={{ color: T.textSecondary }}>{k}</span>
                          <span style={{ fontWeight: 600, color: T.textPrimary, textAlign: "right" }}>{mojibakeFix(String(v))}</span>
                        </div>
                      ))}
                    </div>
                  </>
                )}

                {drawerTab === "images" && (
                  <>
                    <div style={{ position: "relative", display: "flex", justifyContent: "center", alignItems: "center", minHeight: 200, padding: 16, background: T.surfaceSecondary, borderRadius: 10, overflow: "hidden" }}>
                      {gallery.images.length > 0 ? (
                        <img src={gallery.images[gallery.index]?.src} alt="" style={{ maxWidth: "100%", maxHeight: 220, objectFit: "contain" }} />
                      ) : gallery.loading ? (
                        <span style={{ fontSize: 12, color: T.textMuted }}>Chargement…</span>
                      ) : (
                        <ProductThumb product={openProduct} size={120} />
                      )}
                      {gallery.images.length > 1 && (
                        <span style={{ position: "absolute", bottom: 8, right: 8, background: "rgba(17,24,39,.65)", color: "#fff", fontSize: 10.5, fontWeight: 700, padding: "2px 8px", borderRadius: 999 }}>
                          {gallery.index + 1} / {gallery.images.length}
                        </span>
                      )}
                    </div>
                    {gallery.images.length > 1 && (
                      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                        {gallery.images.map((img, i) => (
                          <button
                            key={img.imageId || i}
                            onClick={() => setGallery((prev) => ({ ...prev, index: i }))}
                            style={{
                              width: 52, height: 52, borderRadius: 8, padding: 0, overflow: "hidden", cursor: "pointer",
                              border: `2px solid ${gallery.index === i ? T.primary : T.border}`, background: T.surface,
                            }}
                          >
                            <img src={img.src} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                          </button>
                        ))}
                      </div>
                    )}
                    {gallery.images.length === 0 && !gallery.loading && (
                      <div style={{ fontSize: 12, color: T.textSecondary }}>Aucune image disponible pour ce produit.</div>
                    )}
                  </>
                )}

                {drawerTab === "price" && (
                  <div style={{ background: T.surfaceSecondary, borderRadius: 10, padding: 14 }}>
                    <div style={{ fontSize: 10.5, fontWeight: 700, color: T.textSecondary, textTransform: "uppercase" }}>Prix TTC</div>
                    <div style={{ fontSize: 22, fontWeight: 700, marginTop: 4 }}>{money(openProduct.priceShop)}</div>
                  </div>
                )}

                {drawerTab === "stock" && (
                  <>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                      <div style={{ background: T.surfaceSecondary, borderRadius: 10, padding: 12 }}>
                        <div style={{ fontSize: 10.5, fontWeight: 700, color: T.textSecondary, textTransform: "uppercase" }}>Stock actuel</div>
                        <div style={{ fontSize: 18, fontWeight: 700, marginTop: 3 }}>{openProduct.stock}</div>
                      </div>
                      <div style={{ background: T.surfaceSecondary, borderRadius: 10, padding: 12 }}>
                        <div style={{ fontSize: 10.5, fontWeight: 700, color: T.textSecondary, textTransform: "uppercase" }}>Stock minimum</div>
                        <div style={{ fontSize: 18, fontWeight: 700, marginTop: 3 }}>{openProduct.stockMin ?? 0}</div>
                      </div>
                    </div>
                    {!openProduct.presta ? (
                      <button
                        onClick={() => syncRowToPresta(openProduct)}
                        disabled={rowSyncState.loadingId === Number(openProduct.id)}
                        style={{ height: 36, borderRadius: 9, border: "none", background: T.primary, color: "#fff", fontSize: 12.5, fontWeight: 600, cursor: "pointer" }}
                      >
                        {rowSyncState.loadingId === Number(openProduct.id) ? "Synchronisation…" : "Synchroniser vers PrestaShop"}
                      </button>
                    ) : (
                      <div style={{ fontSize: 12, color: T.textSecondary }}>Déjà lié à PrestaShop.</div>
                    )}
                  </>
                )}

                {drawerTab === "history" && (
                  <div style={{ fontSize: 12.5, color: T.textSecondary, background: T.surfaceSecondary, borderRadius: 10, padding: 14 }}>
                    Historique non disponible dans cet aperçu pour l'instant — journal complet accessible via « Ouvrir la fiche complète ».
                  </div>
                )}
              </div>

              <div style={{ display: "flex", gap: 8, padding: "12px 14px", borderTop: `1px solid ${T.border}` }}>
                <button
                  onClick={() => onOpenProduct(openProduct)}
                  style={{ flex: 1, height: 36, borderRadius: 9, border: "none", background: T.primary, color: "#fff", fontSize: 12.5, fontWeight: 600, cursor: "pointer" }}
                >
                  Modifier
                </button>
                <button
                  onClick={() => showNote("La duplication de fiche n'est pas encore disponible dans cet aperçu.")}
                  style={{ height: 36, padding: "0 12px", borderRadius: 9, border: `1px solid ${T.border}`, background: T.surface, color: T.textSecondary, fontSize: 12.5, fontWeight: 600, cursor: "pointer" }}
                >
                  Dupliquer
                </button>
                <button
                  onClick={() => openProduct.productUrl ? window.open(openProduct.productUrl, "_blank", "noopener,noreferrer") : showNote("Ce produit n'est pas encore lié à PrestaShop.")}
                  style={{ height: 36, padding: "0 12px", borderRadius: 9, border: `1px solid ${T.border}`, background: T.surface, color: openProduct.productUrl ? T.textPrimary : T.textMuted, fontSize: 12.5, fontWeight: 600, cursor: "pointer" }}
                >
                  PrestaShop
                </button>
              </div>
            </div>
          )}
        </aside>
      </div>
      </>
      )}
    </div>
  );
}
