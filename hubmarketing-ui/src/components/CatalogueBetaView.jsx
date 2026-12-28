import { hiCan } from "../rights.js";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import CatalogueInsights from "./CatalogueInsights.jsx";
import SearchSelect from "./SearchSelect.jsx";
import SendToCampaignButton from "./SendToCampaignButton.jsx";
import MobileFilterBar, { SheetLabel, SheetSelect } from "./MobileFilterBar.jsx";

const SORT_OPTIONS = [
  ["name_asc", "Nom A-Z"], ["name_desc", "Nom Z-A"],
  ["stock_desc", "Stock décroissant"], ["stock_asc", "Stock croissant"],
  ["priceShop_desc", "TTC décroissant"], ["priceShop_asc", "TTC croissant"],
  ["sales_desc", "Ventes décroissantes"], ["days_desc", "Rotation lente"],
];

// Ecran unique du Catalogue Produits (l'ancienne interface classique a ete
// supprimee). Toute la logique/etat vit dans ProductsModule (App.jsx) et
// arrive ici via `catalogueBetaProps` : seule la presentation est ici.
//
// Perimetre : recherche + scanner code-barres, tri, filtres (etat / categories
// Sage multiples / categorie Presta / fournisseur), pagination, vue
// Liste/Cartes, selection multiple + actions en masse (sync Presta,
// publication, declinaisons, designation et categorie Presta, export
// Photoshop data-driven, Remotion, export XLSX), sync stocks en masse.
// La fiche produit en tiroir affiche le meme ProductModal (docked=true).

const T = {
  bg: "#F5F7FB",
  surface: "#FFFFFF",
  surfaceSecondary: "#F8FAFD",
  textPrimary: "#111827",
  textSecondary: "#64748B",
  textMuted: "#5F6B78",
  primary: "#231F20",
  primarySoft: "#F4F1EC",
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
  { label: "Entrées récentes", tone: T.success, toneSoft: T.successSoft },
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
// Bouton secondaire de la barre de sélection (actions en masse).
const selBtn = {
  height: 30, padding: "0 12px", borderRadius: 8, border: `1px solid ${T.border}`,
  background: T.surface, color: T.textPrimary, fontSize: 12, fontWeight: 600, cursor: "pointer",
};

function statusForStock(stock, stockMin) {
  const s = Number(stock || 0);
  const min = Number(stockMin || 0);
  if (s <= 0) return { label: "Rupture", tone: T.danger, toneSoft: T.dangerSoft };
  if (min > 0 && s <= min) return { label: "Stock faible", tone: T.warning, toneSoft: T.warningSoft };
  return { label: "En stock", tone: T.success, toneSoft: T.successSoft };
}

// Prix TTC du catalogue : si l'article est en promotion en cours, ancien prix barré, prix promo en
// rouge et remise ; sinon le prix normal.
function PromoPrice({ price, promo, money, align = "flex-end" }) {
  if (!promo) return money(price);
  return (
    <span title={promo.label ? `${promo.label}${promo.dateFin ? ` · jusqu'au ${promo.dateFin}` : ""}` : "Promo en cours"}
      style={{ display: "inline-flex", flexDirection: "column", alignItems: align, gap: 1, lineHeight: 1.15 }}>
      <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
        <span style={{ fontSize: 9.5, fontWeight: 800, color: "#fff", background: "#dc2626", borderRadius: 999, padding: "1px 6px" }}>
          PROMO{promo.remise > 0 ? ` -${promo.remise}%` : ""}
        </span>
        {promo.promoPrice > 0 && <span style={{ color: "#dc2626", fontWeight: 800 }}>{money(promo.promoPrice)}</span>}
      </span>
      {promo.promoPrice > 0 && <span style={{ fontSize: "0.85em", fontWeight: 500, color: T.textMuted, textDecoration: "line-through" }}>{money(price)}</span>}
      {!(promo.promoPrice > 0) && <span>{money(price)}</span>}
    </span>
  );
}

// Colonnes du tableau Liste : « Produit » est fixe, les autres se choisissent avec le bouton +
// au bout de l'en-tête. Le choix est mémorisé sur le poste (localStorage).
const CATALOG_COLUMNS_STORAGE_KEY = "hi.catalogue.columns.v1";
const CATALOG_COLUMNS = [
  // sortKey : clé de tri comprise par ProductsModule (App.jsx, getComparableValue).
  { key: "ref", label: "Réf.", def: true, sortKey: "ref" },
  { key: "supplierRef", label: "Réf. fournisseur", sortKey: "supplierRef" },
  { key: "category", label: "Catégorie", def: true, sortKey: "category" },
  { key: "supplier", label: "Fournisseur", def: true, sortKey: "supplier" },
  { key: "createdAt", label: "Date de création (Sage)", sortKey: "createdAt" },
  { key: "stock", label: "Stock", def: true, align: "right", sortKey: "stock" },
  { key: "stockSage", label: "Stock Sage", align: "right", sortKey: "stockSage" },
  { key: "stockPresta", label: "Stock Presta", align: "right", sortKey: "stockPresta" },
  { key: "sales", label: "Ventes", align: "right", sortKey: "sales" },
  { key: "daysInStock", label: "Rotation (jours)", align: "right", sortKey: "days" },
  { key: "price", label: "Prix TTC", def: true, align: "right", sortKey: "priceShop" },
  { key: "priceHt", label: "Prix HT", align: "right", sortKey: "price" },
  { key: "cmup", label: "CMUP Sage", align: "right", sortKey: "cmup" },
  { key: "margin", label: "Taux de marge", align: "right", sortKey: "margin" },
  { key: "status", label: "Statut", def: true, sortKey: "stock" },
  { key: "published", label: "Publié", def: true, sortKey: "published" },
  { key: "sync", label: "Sync", def: true, sortKey: "sync" },
];
// Tri choisi depuis un en-tête sans équivalent dans la liste « Trier par » : libellé affiché dans la liste.
const SORT_KEY_LABELS = {
  name: "Nom", ref: "Référence", category: "Catégorie", supplier: "Fournisseur", supplierRef: "Réf. fournisseur",
  createdAt: "Date de création", stock: "Stock", stockSage: "Stock Sage", stockPresta: "Stock Presta",
  sales: "Ventes", days: "Rotation", priceShop: "Prix TTC", price: "Prix HT", cmup: "CMUP", margin: "Taux de marge",
  published: "Publié", sync: "Sync",
};
const DEFAULT_CATALOG_COLUMNS = CATALOG_COLUMNS.filter((c) => c.def).map((c) => c.key);
const loadCatalogColumns = () => {
  try {
    const saved = JSON.parse(localStorage.getItem(CATALOG_COLUMNS_STORAGE_KEY) || "null");
    if (Array.isArray(saved)) return saved.filter((k) => CATALOG_COLUMNS.some((c) => c.key === k));
  } catch { /* stockage indisponible : colonnes par défaut */ }
  return DEFAULT_CATALOG_COLUMNS;
};
const formatCatalogDate = (value) => {
  if (!value) return "—";
  const raw = String(value).trim();
  const fr = raw.match(/^(\d{2})[/.-](\d{2})[/.-](\d{4})/);
  const d = fr ? new Date(`${fr[3]}-${fr[2]}-${fr[1]}T00:00:00`) : new Date(raw);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleDateString("fr-FR");
};

function syncBadge(sage, presta) {
  if (sage && presta) return { label: "Synchronisé", tone: T.success, toneSoft: T.successSoft };
  if (sage && !presta) return { label: "Sage seul", tone: T.warning, toneSoft: T.warningSoft };
  if (!sage && presta) return { label: "Presta seul", tone: T.danger, toneSoft: T.dangerSoft };
  return { label: "Non lié", tone: T.textMuted, toneSoft: T.surfaceSecondary };
}

function publishedBadge(published) {
  if (published === true) return { label: "Oui", tone: T.success, toneSoft: T.successSoft };
  if (published === false) return { label: "Non", tone: T.danger, toneSoft: T.dangerSoft };
  return { label: "Inconnu", tone: T.textMuted, toneSoft: T.surfaceSecondary };
}

const MAIN_TABS = [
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
  analyticsProducts = [], unitCost = () => 0, sellPriceHt = () => 0,
  catalogPriceRowsById = new Map(), catalogPriceRows = [], selectedCatalogPriceRows = [],
  priceFixState = {}, syncSelectedPrices = () => {}, syncAllPrices = () => {},
  groupedFiltered = [], visibleRows = [],
  search = "", setSearch = () => {},
  sort = "name_asc", setSort = () => {}, toggleSortBy = null, activeSortKey = "", activeSortDirection = "asc",
  filter = "all", setFilter = () => {},
  cat = "all", setCat = () => {},
  catPresta = "all", setCatPresta = () => {},
  catalogSupplierFilter = "all", setCatalogSupplierFilter = () => {},
  catalogCategoryOptions = [], catalogCategoryPrestaOptions = [], catalogSupplierOptions = [], catalogCategoryCounts = [],
  catalogPrestaCategoryCounts = { byName: {}, byId: {} }, openPrestaCategoryManager = null,
  colFilters = {}, setColFilters = () => {},
  STATUS = [], catalogSummaryTiles = [],
  page = 1, setPage = () => {}, PAGE_SIZE = 50, totalPages = 1, pageSafe = 1,
  visibleStockValue = 0,
  photoshopSelection = new Set(), setPhotoshopSelection = () => {}, selectedPhotoshopRows = [], togglePhotoshopRowSelection = () => {},
  renderProductPanel = null,
  syncSelectedRowsToPresta = () => {}, catalogBulkSyncState = { loading: false },
  openDeclinationLinkFromSelection = null, declinationLinkState = { error: "", success: "" },
  openProductSheet = null, syncRowToPresta = null,
  updateSelectedRowsPublication = () => {}, catalogBulkPublishState = { loading: false, error: "", success: "" },
  syncCatalogStocksToPresta = () => {}, catalogStockSyncState = { loading: false }, catalogStockSyncScope = { refs: [] },
  exportCatalogXlsx = () => {}, catalogExportXlsxBusy = false, catalogXlsxSelectedCount = 0, catalogXlsxTotalColumns = 0,
  onRefreshData = null,
  money = (n) => `${n} F`, mojibakeFix = (s) => s, ProductThumb = () => null,
  getPromoPrice = () => null,
  API_BASE = "",
  updateSelectedRowsDesignationPresta = null, catalogManualDesignationState = { loading: false, error: "", success: "" },
  openCategoryBulkModal = null, categoryBulkState = { loading: false, error: "", success: "" },
  unlinkSelectedRowsDeclinations = null, catalogManualGroupState = { error: "", success: "" },
  photoshopTemplatesState = { loading: false, error: "", rows: [] }, selectedPhotoshopTemplateId = "", setSelectedPhotoshopTemplateId = () => {},
  openPhotoshopTemplateManager = null, exportPhotoshopDataDriven = null, photoshopExportState = { loading: false, error: "", success: "" },
  onOpenScanner = null,
  remotionCount = 0, sendSelectedToRemotion = null,
  mobile = false,
}) {
  const kpis = useMemo(() => (
    KPI_ORDER.map((meta) => {
      const tile = catalogSummaryTiles.find((t) => t.label === meta.label);
      return tile ? { ...meta, ...tile } : null;
    }).filter(Boolean)
  ), [catalogSummaryTiles]);

  const allVisibleSelected = visibleRows.length > 0 && visibleRows.every((p) => photoshopSelection.has(Number(p?.id || 0)));
  const selectedPrestaRows = selectedPhotoshopRows.filter((p) => p?.syncFlags ? p.syncFlags.prestaState !== "ko" : !!p?.presta);
  const selectionIsPublished = selectedPrestaRows.length > 0 && selectedPrestaRows.every((p) => (
    p?.syncFlags ? p.syncFlags.publishedState === "published" : p?.onlinePublished === true
  ));
  const showPriceComparison = filter === "price_mismatch" || colFilters.state === "price_mismatch";
  const priceCells = (product, field) => {
    const rows = catalogPriceRowsById.get(Number(product.id)) || [];
    return rows.length ? rows.map(row => <div key={`${row.productId}:${row.combinationId}`} style={{ padding: "5px 0", whiteSpace: "nowrap", color: field === "diff" ? (row.diff > 0 ? T.warning : T.primary) : T.textPrimary }}>
      <div style={{ fontSize: 10, color: T.textMuted }}>{row.ref || "Sans référence"}</div>
      {field === "diff" && row.diff > 0 ? "+" : ""}{money(row[field])}
    </div>) : "—";
  };

  const [shownColumns, setShownColumns] = useState(loadCatalogColumns);
  const [columnPicker, setColumnPicker] = useState(null); // { x, y } du sélecteur de colonnes ouvert
  useEffect(() => {
    try { localStorage.setItem(CATALOG_COLUMNS_STORAGE_KEY, JSON.stringify(shownColumns)); } catch { /* ignoré */ }
  }, [shownColumns]);
  useEffect(() => {
    if (!columnPicker) return undefined;
    const close = () => setColumnPicker(null);
    const onKey = (e) => { if (e.key === "Escape") close(); };
    window.addEventListener("click", close);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [columnPicker]);
  const currentSort = useMemo(() => {
    if (activeSortKey) return { key: activeSortKey, direction: activeSortDirection };
    const m = String(sort || "").match(/^(.+?)_(asc|desc)$/i);
    return m ? { key: m[1], direction: m[2].toLowerCase() } : { key: "name", direction: "asc" };
  }, [sort, activeSortKey, activeSortDirection]);
  const sortByColumn = (key) => {
    if (typeof toggleSortBy === "function") toggleSortBy(key);
    else setSort(`${key}_${currentSort.key === key && currentSort.direction === "asc" ? "desc" : "asc"}`);
    setPage(1);
  };
  const sortOptions = useMemo(() => {
    if (SORT_OPTIONS.some(([v]) => v === sort)) return SORT_OPTIONS;
    const label = SORT_KEY_LABELS[currentSort.key] || currentSort.key;
    return [[sort, `${label} ${currentSort.direction === "asc" ? "▲" : "▼"} (colonne)`], ...SORT_OPTIONS];
  }, [sort, currentSort]);
  const toggleColumn = (key) => setShownColumns((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  const tableColumns = CATALOG_COLUMNS.filter((c) => shownColumns.includes(c.key));
  const columnHeads = (col) => (col.key === "price" && showPriceComparison ? ["Prix Sage TTC", "Prix Presta TTC", "Écart TTC"] : [col.label]);
  const tableColSpan = 3 + tableColumns.reduce((n, c) => n + columnHeads(c).length, 0);
  // Cases à cocher (gauche) et bouton + (droite) restent visibles quand le tableau défile horizontalement
  // (colonnes ajoutées) : sinon la sélection multiple sort de l'écran. Fond hérité de la ligne (opaque).
  const stickyLeft = { position: "sticky", left: 0, zIndex: 1, background: "inherit" };
  const stickyRight = { position: "sticky", right: 0, zIndex: 1, background: "inherit" };
  const badgePill = (meta, small) => (
    <span style={{ display: "inline-flex", height: small ? 20 : 22, padding: small ? "0 8px" : "0 9px", borderRadius: 999, background: meta.toneSoft, color: meta.tone, fontSize: small ? 10 : 10.5, fontWeight: 700, alignItems: "center", whiteSpace: "nowrap" }}>{meta.label}</span>
  );
  const numOrDash = (v) => {
    const n = Number(v);
    return Number.isFinite(n) && v !== null && v !== undefined && v !== "" ? Math.round(n).toLocaleString("fr-FR") : "—";
  };
  // Cellules d'une colonne pour une ligne produit (child = null) ou une déclinaison (row = son produit).
  const renderColumnCells = (col, row, child) => {
    const small = !!child;
    const base = { padding: small ? "7px 12px" : "11px 12px", fontSize: small ? 11.5 : 12, textAlign: col.align || "left" };
    const td = (content, extra = {}) => <td key={col.key} style={{ ...base, ...extra }}>{content}</td>;
    const strong = { fontWeight: 600, fontSize: small ? 12 : 12.5 };
    switch (col.key) {
      case "ref": {
        const ref = child ? child.ref : row.displayRef;
        return td(ref ? mojibakeFix(ref) : "—", { color: T.textMuted, fontFamily: "monospace", fontSize: small ? 11 : 11.5 });
      }
      case "supplierRef": return td(row.supplierRef ? mojibakeFix(String(row.supplierRef)) : "—", { color: T.textMuted, fontFamily: "monospace", fontSize: 11.5 });
      case "category": return td(!child && row.category ? mojibakeFix(row.category) : (child ? "" : "—"));
      case "supplier": return td(!child && row.supplier ? mojibakeFix(row.supplier) : (child ? "" : "—"), { color: T.textSecondary });
      case "createdAt": return td(formatCatalogDate(row.createdAt), { color: T.textSecondary, whiteSpace: "nowrap" });
      case "stock": return td(child ? child.stock : row.stock, strong);
      case "stockSage": return td(numOrDash(row.stockSage), strong);
      case "stockPresta": return td(numOrDash(row.stockPresta), strong);
      case "sales": return td(numOrDash(child ? child.sales : row.sales), strong);
      case "daysInStock": return td(numOrDash(row.daysInStock));
      case "price":
        if (showPriceComparison) {
          return ["sageTtc", "prestaTtc", "diff"].map((field) => (
            <td key={`price-${field}`} style={{ ...base, padding: "6px 12px", ...strong }}>{priceCells(row, field)}</td>
          ));
        }
        return td(<PromoPrice price={row.priceShop} promo={getPromoPrice(row)} money={money} />, { ...strong, fontWeight: small ? 600 : 700, whiteSpace: "nowrap" });
      case "priceHt": {
        const ht = sellPriceHt(row);
        return td(ht > 0 ? money(ht) : "—", { whiteSpace: "nowrap" });
      }
      case "cmup": {
        const cost = unitCost(row);
        return td(cost > 0 ? money(Math.round(cost)) : "—", { whiteSpace: "nowrap" });
      }
      case "margin": {
        const ht = sellPriceHt(row), cost = unitCost(row);
        return td(ht > 0 && cost > 0 ? `${(((ht - cost) / ht) * 100).toFixed(1).replace(".", ",")} %` : "—", { whiteSpace: "nowrap" });
      }
      case "status": return td(badgePill(child ? statusForStock(child.stock, child.stockMin) : statusForStock(row.stock, row.stockMin), small));
      case "published": return td(badgePill(publishedBadge(child ? child.onlinePublished : row.onlinePublished), small));
      case "sync": return td(badgePill(child ? syncBadge(child.sage, child.presta) : syncBadge(row.sage, row.presta), small));
      default: return td("—");
    }
  };

  const handleKpiClick = (tile) => {
    if (tile.filterId === "price_mismatch") {
      setFilter("price_mismatch");
      setMainTab("list");
      setPage(1);
      return;
    }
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
  // Fiche produit : glisser vers la droite pour fermer (en plus de la croix).
  const swipeRef = useRef(null);
  const swipeStart = (e) => {
    const t = e.touches?.[0];
    if (!t) return;
    // Pas de geste si le doigt part d'une zone qui défile déjà à l'horizontale (onglets, vignettes).
    for (let el = e.target; el && el !== e.currentTarget; el = el.parentElement) {
      const ox = getComputedStyle(el).overflowX;
      if ((ox === "auto" || ox === "scroll") && el.scrollWidth > el.clientWidth + 2) return;
    }
    swipeRef.current = { x: t.clientX, y: t.clientY, t: Date.now(), dx: 0, active: false, dead: false };
  };
  const swipeMove = (e) => {
    const s = swipeRef.current;
    const t = e.touches?.[0];
    if (!s || s.dead || !t) return;
    const dx = t.clientX - s.x;
    const dy = t.clientY - s.y;
    if (!s.active) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { s.dead = true; return; } // défilement vertical
      if (dx > 10 && dx > Math.abs(dy) * 1.2) s.active = true;
      else return;
    }
    s.dx = Math.max(0, dx);
    e.currentTarget.style.transition = "none";
    e.currentTarget.style.transform = `translateX(${s.dx}px)`;
    e.currentTarget.style.opacity = String(Math.max(0.4, 1 - s.dx / 400));
  };
  const swipeEnd = (e) => {
    const s = swipeRef.current;
    swipeRef.current = null;
    if (!s || !s.active) return;
    const el = e.currentTarget;
    const fast = s.dx > 40 && s.dx / Math.max(1, Date.now() - s.t) > 0.5;
    el.style.transition = "transform .18s ease, opacity .18s ease";
    if (s.dx > 80 || fast) {
      el.style.transform = "translateX(110%)";
      el.style.opacity = "0";
      setTimeout(() => { el.style.transform = ""; el.style.opacity = ""; el.style.transition = ""; setOpenId(null); }, 170);
    } else {
      el.style.transform = "";
      el.style.opacity = "";
    }
  };
  const [catExpanded, setCatExpanded] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(true);

  // Catégories Sage : sélection multiple. `cat` peut être "all", une chaîne (vue classique) ou un tableau.
  const selectedCats = Array.isArray(cat) ? cat : (cat && cat !== "all" ? [cat] : []);
  const toggleCat = (name) => {
    const next = selectedCats.includes(name) ? selectedCats.filter((c) => c !== name) : [...selectedCats, name];
    setCat(next.length ? next : "all");
    setPage(1);
  };

  const [openChild, setOpenChild] = useState(null); // déclinaison ouverte dans le tiroir (produit enfant)
  const [expandedGroups, setExpandedGroups] = useState(() => new Set());
  const toggleGroup = (key) => setExpandedGroups((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  const openIndex = openId == null ? -1 : groupedFiltered.findIndex((p) => p.id === openId);
  const openProduct = openIndex >= 0 ? (openChild || groupedFiltered[openIndex]) : null;
  const stepDrawer = (dir) => {
    if (!groupedFiltered.length) return;
    const from = openIndex >= 0 ? openIndex : 0;
    const next = (from + dir + groupedFiltered.length) % groupedFiltered.length;
    setOpenChild(null);
    setOpenId(groupedFiltered[next].id);
  };
  const openDrawer = (p) => { setOpenChild(null); setOpenId(p.id); };
  const openChildDrawer = (parent, product) => { setOpenId(parent.id); setOpenChild(product); };

  const showNote = (msg) => { setNote(msg); setTimeout(() => setNote(""), 3500); };

  // Menu clic droit sur une ligne produit (parent) ou une déclinaison (child).
  const [ctxMenu, setCtxMenu] = useState(null); // { x, y, row, child }
  useEffect(() => {
    if (!ctxMenu) return undefined;
    const close = () => setCtxMenu(null);
    const onKey = (e) => { if (e.key === "Escape") close(); };
    window.addEventListener("click", close);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [ctxMenu]);
  const openCtxMenu = (e, row, child = null) => {
    e.preventDefault();
    e.stopPropagation();
    const MENU_W = 250, MENU_H = 330;
    setCtxMenu({
      x: Math.max(8, Math.min(e.clientX, window.innerWidth - MENU_W - 8)),
      y: Math.max(8, Math.min(e.clientY, window.innerHeight - MENU_H - 8)),
      row,
      child,
    });
  };
  const copyText = async (text, label) => {
    try {
      await navigator.clipboard.writeText(String(text || ""));
      showNote(`${label} copiée : ${text}`);
    } catch {
      showNote("Copie impossible dans ce navigateur.");
    }
  };
  const ctxItems = (() => {
    if (!ctxMenu) return [];
    const { row, child } = ctxMenu;
    const target = child ? (child.product || child) : row;
    const children = Array.isArray(row?.children) ? row.children : [];
    const isGroup = !child && children.length > 1;
    const groupKey = row?.groupKey || String(row?.id);
    const rowId = Number(row?.id || 0);
    const selected = photoshopSelection.has(rowId);
    const ref = child ? child.ref : (row?.displayRef || row?.ref);
    const allPresta = children.length ? children.every((c) => c.presta) : !!row?.presta;
    const items = [
      { label: "Ouvrir la fiche", hint: "double-clic", run: () => openProductSheet && openProductSheet(target), disabled: typeof openProductSheet !== "function" },
      { label: "Aperçu dans le panneau", run: () => (child ? openChildDrawer(row, target) : openDrawer(row)) },
    ];
    if (isGroup) items.push({ label: expandedGroups.has(groupKey) ? "Replier les déclinaisons" : `Afficher les ${children.length} déclinaisons`, run: () => toggleGroup(groupKey) });
    items.push({ sep: true });
    if (!child) {
      items.push({
        label: isGroup ? "Envoyer vers PrestaShop (fiche à déclinaisons)" : "Envoyer vers PrestaShop",
        run: () => syncRowToPresta && syncRowToPresta(row),
        disabled: typeof syncRowToPresta !== "function" || allPresta,
        hint: allPresta ? "déjà lié" : "",
      });
      items.push({ label: selected ? "Retirer de la sélection" : "Ajouter à la sélection", run: () => togglePhotoshopRowSelection(row, !selected) });
      if (typeof openDeclinationLinkFromSelection === "function" && selectedPhotoshopRows.length >= 2 && selected) {
        items.push({ label: `Lier déclinaisons (${selectedPhotoshopRows.length} sélectionnés)`, run: () => openDeclinationLinkFromSelection() });
      }
      items.push({ sep: true });
    }
    if (ref) items.push({ label: "Copier la référence", hint: String(ref), run: () => copyText(ref, "Référence") });
    const name = mojibakeFix(child ? child.name : row?.name || "");
    if (name) items.push({ label: "Copier la désignation", run: () => copyText(name, "Désignation") });
    return items;
  })();

  // Téléphone : résumé des filtres actifs pour la ligne de puces de MobileFilterBar.
  const mobileFilterCount = (filter !== "all" ? 1 : 0) + (selectedCats.length ? 1 : 0) + (catPresta !== "all" ? 1 : 0)
    + (catalogSupplierFilter !== "all" ? 1 : 0) + ((colFilters.published || "all") !== "all" ? 1 : 0)
    + (colFilters.priceMin || colFilters.priceMax ? 1 : 0) + (colFilters.stockMin || colFilters.stockMax ? 1 : 0);
  const resetMobileFilters = () => {
    setFilter("all"); setCat("all"); setCatPresta("all"); setCatalogSupplierFilter("all");
    setColFilters((prev) => ({ ...prev, published: "all", priceMin: "", priceMax: "", stockMin: "", stockMax: "" }));
    setPage(1);
  };

  // Champs de filtre : panneau latéral sur PC, feuille du bas sur téléphone (MobileFilterBar).
  const filterFields = (
    <>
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
            <SearchSelect
              value=""
              displayLabel={selectedCats.length ? `${selectedCats.length} catégorie(s) sélectionnée(s)` : "Toutes catégories"}
              placeholder="Tapez pour chercher…"
              options={[
                ...(selectedCats.length > 0 ? [{ value: "all", label: "Toutes catégories (réinitialiser)" }] : []),
                ...catalogCategoryCounts.filter(([c]) => !selectedCats.includes(c)).map(([c, n]) => ({ value: c, label: `+ ${mojibakeFix(c)} (${n})` })),
              ]}
              onChange={(v) => {
                if (v === "all") setCat("all");
                else if (!selectedCats.includes(v)) setCat([...selectedCats, v]);
                setPage(1);
              }}
              style={selectStyle}
            />
            {selectedCats.length > 0 && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                {selectedCats.map((c) => (
                  <button
                    key={c}
                    onClick={() => toggleCat(c)}
                    title="Retirer cette catégorie"
                    style={{ display: "inline-flex", alignItems: "center", gap: 4, padding: "2px 8px", borderRadius: 999, border: `1px solid ${T.primary}`, background: "transparent", color: T.primary, fontSize: 11, fontWeight: 600, cursor: "pointer" }}
                  >
                    {mojibakeFix(c)} ×
                  </button>
                ))}
              </div>
            )}
            {(catExpanded ? catalogCategoryCounts : catalogCategoryCounts.slice(0, 5)).map(([name, count]) => (
              <label key={name} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, color: T.textPrimary, cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={selectedCats.includes(name)}
                  onChange={() => toggleCat(name)}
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
          <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
            <span style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span style={fieldLabelStyle}>Catégorie Presta</span>
              {typeof openPrestaCategoryManager === "function" && (
                <button
                  onClick={openPrestaCategoryManager}
                  title="Afficher / masquer ou supprimer des catégories PrestaShop"
                  style={{ background: "none", border: "none", color: T.primary, fontSize: 11.5, fontWeight: 600, cursor: "pointer", padding: 0 }}
                >
                  Gérer
                </button>
              )}
            </span>
            <SearchSelect
              value={catPresta}
              placeholder="Tapez pour chercher…"
              options={[
                { value: "all", label: "Toutes catégories Presta" },
                ...catalogCategoryPrestaOptions.map((c) => ({ value: c, label: `${c} (${catalogPrestaCategoryCounts.byName?.[c] || 0})` })),
              ]}
              onChange={(v) => { setCatPresta(v); setPage(1); }}
              style={selectStyle}
            />
          </div>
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
          <label style={{ display: "flex", flexDirection: "column", gap: 5 }}>
            <span style={fieldLabelStyle}>Publié</span>
            <select value={colFilters.published || "all"} onChange={(e) => { setColFilters((prev) => ({ ...prev, published: e.target.value })); setPage(1); }} style={selectStyle}>
              <option value="all">Publié : tous</option>
              <option value="published">Publié : Oui</option>
              <option value="unpublished">Publié : Non</option>
              <option value="unknown">Publié : Inconnu</option>
            </select>
          </label>
          <div style={{ fontSize: 11, color: T.textMuted, paddingTop: 4, borderTop: `1px solid ${T.border}` }}>
            {groupedFiltered.length.toLocaleString("fr-FR")} parent(s) · valeur stock {money(visibleStockValue)}
          </div>
    </>
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16, fontFamily: "Inter,-apple-system,'Segoe UI',sans-serif" }} onClick={() => openMenu && setOpenMenu(null)}>
      {columnPicker && (
        <div
          role="dialog"
          aria-label="Colonnes du tableau"
          onClick={(e) => e.stopPropagation()}
          style={{ position: "fixed", left: columnPicker.x, top: columnPicker.y, zIndex: 1000, width: 260, maxHeight: `calc(100vh - ${Math.round(columnPicker.y) + 16}px)`, overflowY: "auto", background: T.surface, border: `1px solid ${T.border}`, borderRadius: 10, boxShadow: "0 12px 28px -8px rgba(17,24,39,.3)", padding: 8, display: "flex", flexDirection: "column", gap: 1 }}
        >
          <div style={{ padding: "4px 8px 8px", fontSize: 10.5, fontWeight: 700, color: T.textMuted, textTransform: "uppercase", letterSpacing: ".05em" }}>Colonnes affichées</div>
          {CATALOG_COLUMNS.map((col) => (
            <label key={col.key} style={{ display: "flex", alignItems: "center", gap: 9, padding: "6px 8px", borderRadius: 7, fontSize: 12.5, color: T.textPrimary, cursor: "pointer" }}
              onMouseEnter={(e) => { e.currentTarget.style.background = T.surfaceSecondary; }}
              onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; }}>
              <input type="checkbox" checked={shownColumns.includes(col.key)} onChange={() => toggleColumn(col.key)} />
              {col.label}
            </label>
          ))}
          <button
            type="button"
            onClick={() => setShownColumns(DEFAULT_CATALOG_COLUMNS)}
            style={{ marginTop: 6, height: 30, borderRadius: 8, border: `1px solid ${T.border}`, background: T.surfaceSecondary, color: T.textSecondary, fontSize: 12, fontWeight: 600, cursor: "pointer" }}
          >Colonnes par défaut</button>
        </div>
      )}
      {ctxMenu && (
        <div
          role="menu"
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
          style={{ position: "fixed", left: ctxMenu.x, top: ctxMenu.y, zIndex: 1000, width: 250, background: T.surface, border: `1px solid ${T.border}`, borderRadius: 10, boxShadow: "0 12px 28px -8px rgba(17,24,39,.3)", padding: 6, display: "flex", flexDirection: "column", gap: 1 }}
        >
          <div style={{ padding: "4px 10px 6px", fontSize: 11, fontWeight: 700, color: T.textMuted, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
            {mojibakeFix((ctxMenu.child ? ctxMenu.child.name : ctxMenu.row?.name) || "")}
          </div>
          {ctxItems.map((item, i) => item.sep ? (
            <div key={`sep-${i}`} style={{ height: 1, background: T.border, margin: "4px 2px" }} />
          ) : (
            <button
              key={item.label}
              role="menuitem"
              disabled={item.disabled}
              onClick={() => { setCtxMenu(null); if (!item.disabled) item.run(); }}
              style={{ ...menuItem, display: "flex", alignItems: "center", gap: 8, opacity: item.disabled ? 0.45 : 1, cursor: item.disabled ? "not-allowed" : "pointer" }}
              onMouseEnter={(e) => { if (!item.disabled) e.currentTarget.style.background = T.surfaceSecondary; }}
              onMouseLeave={(e) => { e.currentTarget.style.background = "none"; }}
            >
              <span style={{ flex: 1 }}>{item.label}</span>
              {item.hint && <span style={{ fontSize: 10.5, color: T.textMuted, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", maxWidth: 90 }}>{item.hint}</span>}
            </button>
          ))}
        </div>
      )}

      {/* Téléphone (proposition 2b) : pas de titre ni de barre d'actions, la recherche passe en tête. */}
      {!mobile && (
      <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "flex-start" }}>
        <div style={{ flex: "1 1 260px" }}>
          <div style={{ fontSize: 28, fontWeight: 700, letterSpacing: "-0.02em", color: T.textPrimary }}>Catalogue Produits</div>
          <div style={{ fontSize: 13.5, color: T.textSecondary, marginTop: 2 }}>Gérez, filtrez et synchronisez vos produits.</div>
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

          <div style={{ display: "flex", background: T.surfaceSecondary, border: `1px solid ${T.border}`, borderRadius: 9, padding: 3, gap: 2 }}>
            <button
              onClick={() => setView("list")}
              title="Vue liste"
              aria-label="Vue liste"
              aria-pressed={view === "list"}
              style={{ width: 30, height: 28, borderRadius: 6, border: "none", cursor: "pointer", background: view === "list" ? T.surface : "transparent", color: view === "list" ? T.primary : T.textMuted, boxShadow: view === "list" ? "0 1px 2px rgba(17,24,39,.12)" : "none" }}
            >☰</button>
            <button
              onClick={() => setView("cards")}
              title="Vue cartes"
              aria-label="Vue cartes"
              aria-pressed={view === "cards"}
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
                    setSearch(""); setFilter("in_stock"); setCat("all"); setCatPresta("all"); setCatalogSupplierFilter("all");
                    setColFilters((prev) => ({ ...prev, priceMin: "", priceMax: "", stockMin: "", stockMax: "", published: "all" }));
                    setPage(1);
                    setOpenMenu(null);
                  }}
                >Réinitialiser les filtres</button>
                <button
                  style={menuItem}
                  onClick={() => {
                    setPhotoshopSelection(new Set(groupedFiltered.map((p) => Number(p?.id || 0)).filter(Boolean)));
                    setOpenMenu(null);
                  }}
                >{`Tout sélectionner (${groupedFiltered.length})`}</button>
                {catalogSummaryTiles
                  .filter((t) => typeof t?.onClick === "function" && !KPI_ORDER.some((k) => k.label === t.label))
                  .map((t) => (
                    <button key={`more-tile-${t.label}`} style={menuItem} onClick={() => { t.onClick(); setOpenMenu(null); }}>
                      {t.label === "Sans description" ? `Descriptions IA — sans description (${t.value})` : `${t.label} (${t.value})`}
                    </button>
                  ))}
                {typeof onOpenScanner === "function" && (
                  <button style={menuItem} onClick={() => { onOpenScanner(); setOpenMenu(null); }}>Scanner un code-barres</button>
                )}
                {typeof openPhotoshopTemplateManager === "function" && (
                  <button style={menuItem} onClick={() => { openPhotoshopTemplateManager(); setOpenMenu(null); }}>Gérer les templates Photoshop</button>
                )}
                {onRefreshData && (
                  <button style={menuItem} onClick={() => { onRefreshData(); setOpenMenu(null); }}>Rafraîchir les données</button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
      )}

      {!mobile && (
      <div style={{ display: "flex", gap: 20, borderBottom: `1px solid ${T.border}`, overflowX: "auto", scrollbarWidth: "none" }}>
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
      )}

      {note && (
        <div style={{ background: T.primarySoft, color: T.primary, border: `1px solid ${T.primary}`, borderRadius: 10, padding: "9px 12px", fontSize: 12.5, fontWeight: 600 }}>
          {note}
        </div>
      )}

      {!mobile && kpis.length > 0 && (
      <div style={{ fontSize: 12, color: T.textSecondary, marginBottom: -4 }}>
        {`Indicateurs calculés sur les ${groupedFiltered.length.toLocaleString("fr-FR")} produits parents affichés (filtres actifs), pas sur toutes les références.`}
      </div>
      )}
      {!mobile && (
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
      )}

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
        <CatalogueInsights products={analyticsProducts} priceRows={catalogPriceRows} money={money} unitCost={unitCost} sellPriceHt={sellPriceHt} onFilter={id => { setFilter(id); setMainTab("list"); setPage(1); }} />
      ) : mainTab === "analyse" ? (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(180px,1fr))", gap: 10 }}>
          <CatalogueInsights analysis products={analyticsProducts} priceRows={catalogPriceRows} money={money} unitCost={unitCost} sellPriceHt={sellPriceHt} onFilter={id => { setFilter(id); setMainTab("list"); setPage(1); }} />
          {[
            ["slow", "Rotation lente", "Produits sans vente depuis longtemps"],
            ["promo_active", "Promo en cours", "Produits actuellement en promotion"],
            ["promo_with_image", "Promo + image", "Promotions avec visuel prêt"],
            ["new", "Nouveaux", "Ajoutés récemment depuis Sage"],
            ["recent_entry", "Entrées récentes", "Entrés en stock ces 15 derniers jours"],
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
            Les marges sont calculées sur les produits dont le prix de vente HT et le coût sont disponibles. L’évolution du stock et la rotation sur une période nécessitent un historique comparable.
          </div>
        </div>
      ) : mainTab === "history" ? (
        <div style={{ background: T.surface, border: `1px solid ${T.border}`, borderRadius: 14, padding: 24, textAlign: "center", color: T.textSecondary, fontSize: 13 }}>
          Aucun journal de modifications n'est exposé par l'API pour l'instant — il n'existe pas de source de données à brancher ici tant que ce point n'est pas ajouté côté serveur.
        </div>
      ) : (
      <>
      <div
        className={mobile ? "hi-catalog-sticky-bar" : undefined}
        style={mobile
          // Téléphone : recherche + Scan + Filtres restent visibles au défilement.
          ? { display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", position: "sticky", top: "var(--hi-sticky-top, 0px)", zIndex: 30, background: "#f6f5f2", margin: "0 -10px", padding: "8px 10px", boxShadow: "0 6px 12px -10px rgba(35,31,32,.45)" }
          : { display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}
      >
        <div style={{ flex: mobile ? "1 1 0" : "1 1 260px", minWidth: mobile ? 0 : 200, height: mobile ? 46 : 40, border: `1px solid ${T.border}`, borderRadius: mobile ? 12 : 11, background: T.surface, display: "flex", alignItems: "center", padding: "0 12px", gap: 8 }}>
          <span style={{ color: T.textMuted, fontSize: 13 }}>🔍</span>
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={mobile ? "Nom, référence, code-barres…" : "Nom, référence, catégorie, fournisseur…"}
            style={{ border: "none", outline: "none", background: "none", fontSize: mobile ? 16 : 13, color: T.textPrimary, flex: 1, minWidth: 0, fontFamily: "inherit" }}
          />
          {!mobile && typeof onOpenScanner === "function" && (
            <button
              onClick={onOpenScanner}
              title="Scanner un code-barres"
              style={{ border: "none", background: "none", cursor: "pointer", fontSize: 15, padding: 0, color: T.textSecondary }}
            >📷</button>
          )}
        </div>
        {mobile && typeof onOpenScanner === "function" && (
          <button
            type="button"
            onClick={onOpenScanner}
            aria-label="Scanner un code-barres"
            style={{ flex: "none", width: 46, height: 46, borderRadius: 12, border: "none", background: "#FBBA00", color: "#231f20", fontSize: 18, cursor: "pointer" }}
          >
            <i className="fa-solid fa-barcode" aria-hidden="true" />
          </button>
        )}
        {mobile ? (
          // Téléphone : tri, filtres et synchro des stocks repliés dans une feuille du bas ;
          // les indicateurs deviennent des pastilles-filtres à côté du bouton Filtres (proposition 2b).
          <div style={{ flex: "1 1 100%", minWidth: 0 }}>
            <MobileFilterBar
              activeCount={mobileFilterCount}
              onReset={resetMobileFilters}
              actions={kpis.filter((k) => k.onClick || k.filterId).map((k) => {
                const on = String(filter || "") === String(k.filterId || "__none__");
                return (
                  <button
                    key={k.label}
                    type="button"
                    aria-pressed={on}
                    onClick={() => handleKpiClick(k)}
                    style={{ flex: "none", minHeight: 40, padding: "0 12px", borderRadius: 999, border: `1px solid ${on ? "#FBBA00" : T.border}`, background: on ? "#FBBA00" : "#fff", color: "#231f20", fontWeight: on ? 700 : 600, fontSize: 13, whiteSpace: "nowrap", cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 6 }}
                  >
                    <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: 4, background: k.tone || T.textMuted }} />
                    {k.label} <b>{k.value}</b>
                  </button>
                );
              })}
            >
              <SheetLabel>Trier par</SheetLabel>
              <SheetSelect aria-label="Trier par" value={sort} onChange={(e) => setSort(e.target.value)}>
                {sortOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </SheetSelect>
              {filterFields}
              <button
                type="button"
                onClick={syncCatalogStocksToPresta}
                disabled={catalogStockSyncState.loading || (catalogStockSyncScope?.refs?.length || 0) === 0}
                style={{ minHeight: 44, borderRadius: 12, border: `1px solid ${T.border}`, background: "#fff", color: T.textPrimary, fontSize: 14, fontWeight: 600, cursor: "pointer", opacity: (catalogStockSyncScope?.refs?.length || 0) === 0 ? 0.5 : 1 }}
              >
                {catalogStockSyncState.loading ? "Sync stocks…" : `Synchroniser les stocks vers PrestaShop (${catalogStockSyncScope?.refs?.length || 0})`}
              </button>
            </MobileFilterBar>
          </div>
        ) : (
        <>
        <select value={sort} onChange={(e) => setSort(e.target.value)} style={{ ...selectStyle, width: "auto", minWidth: 170 }}>
          {sortOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        <button
          onClick={() => setFiltersOpen((v) => !v)}
          aria-pressed={filtersOpen}
          style={{ ...barBtn, background: filtersOpen ? T.primarySoft : T.surface, color: filtersOpen ? T.primary : T.textPrimary, borderColor: filtersOpen ? T.primary : T.border }}
        >
          {filtersOpen ? "Masquer les filtres" : "Afficher les filtres"}
        </button>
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
        </>
        )}
      </div>

      <div style={{ display: "flex", gap: 16, alignItems: "flex-start" }}>
        {filtersOpen && !mobile && (
        <aside style={{ width: 220, flexShrink: 0, background: T.surface, border: `1px solid ${T.border}`, borderRadius: 14, padding: 14, display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: T.textPrimary }}>Filtres</div>
          {filterFields}
        </aside>
        )}

        <section style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 10 }}>
          {showPriceComparison && <div style={{ border: `1px solid ${T.border}`, background: T.primarySoft, borderRadius: 12, padding: 14, display: "grid", gap: 10 }}>
            <strong style={{ fontSize: 13 }}>Prix Sage → PrestaShop · {catalogPriceRows.length} référence(s) en écart</strong>
            <div style={{ fontSize: 12, color: T.textSecondary }}>Écart = prix PrestaShop − prix Sage (TTC). Chaque déclinaison est détaillée. La synchronisation reprend les prix Sage pour les références publiées et liées, avec un prix et une taxe Sage valides.</div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button style={barBtn} disabled={!selectedCatalogPriceRows.length || priceFixState.loading} onClick={syncSelectedPrices}>{priceFixState.loading ? "Synchronisation…" : `Synchroniser les prix sélectionnés (${selectedCatalogPriceRows.length})`}</button>
              <button style={{ ...barBtn, background: T.primary, color: "#fff" }} disabled={!catalogPriceRows.length || priceFixState.loading} onClick={syncAllPrices}>Synchroniser tous les prix filtrés ({catalogPriceRows.length})</button>
            </div>
            <span style={{ fontSize: 11, color: T.textSecondary }}>Toutes les pages sont incluses pour la synchronisation en masse. Cochez les produits dans la vue liste pour limiter la sélection.</span>
            {(priceFixState.error || priceFixState.message) && <div role="status" style={{ fontSize: 12, color: priceFixState.error ? T.danger : T.success }}>{priceFixState.error || priceFixState.message}</div>}
          </div>}
          {selectedPhotoshopRows.length > 0 && (
            <div style={{ display: "flex", alignItems: "center", gap: 10, background: T.primarySoft, border: `1px solid ${T.primary}`, borderRadius: 12, padding: "8px 12px", flexWrap: "wrap" }}>
              <span style={{ fontSize: 12.5, fontWeight: 600, color: T.primary }}>{selectedPhotoshopRows.length} sélectionné{selectedPhotoshopRows.length > 1 ? "s" : ""}</span>
              <button
                onClick={showPriceComparison ? syncSelectedPrices : syncSelectedRowsToPresta}
                disabled={!hiCan(showPriceComparison ? "insight.prices" : "insight.products.sync") || (showPriceComparison ? priceFixState.loading || !selectedCatalogPriceRows.length : catalogBulkSyncState.loading)}
                style={{ height: 30, padding: "0 12px", borderRadius: 8, border: "none", background: T.primary, color: "#fff", fontSize: 12, fontWeight: 600, cursor: "pointer" }}
              >
                {(showPriceComparison ? priceFixState.loading : catalogBulkSyncState.loading) ? "Sync…" : showPriceComparison ? "Synchroniser les prix sélectionnés" : "Synchroniser la sélection"}
              </button>
              <button
                onClick={() => updateSelectedRowsPublication(!selectionIsPublished)}
                disabled={!hiCan("insight.products.publish") || (catalogBulkPublishState.loading || selectedPrestaRows.length === 0)}
                title={selectedPrestaRows.length === 0 ? "Aucun article de la sélection n'est lié à PrestaShop" : undefined}
                style={{
                  height: 30, padding: "0 12px", borderRadius: 8,
                  border: `1px solid ${selectionIsPublished ? T.danger : T.success}`,
                  background: selectionIsPublished ? T.dangerSoft : T.successSoft,
                  color: selectionIsPublished ? T.danger : T.success,
                  fontSize: 12, fontWeight: 600,
                  cursor: catalogBulkPublishState.loading || selectedPrestaRows.length === 0 ? "not-allowed" : "pointer",
                  opacity: selectedPrestaRows.length === 0 ? 0.55 : 1,
                }}
              >
                {catalogBulkPublishState.loading ? "Mise à jour…" : selectionIsPublished ? "Dépublier" : "Publier"}
              </button>
              {typeof openDeclinationLinkFromSelection === "function" && (
                <button
                  onClick={openDeclinationLinkFromSelection}
                  disabled={selectedPhotoshopRows.length < 2}
                  title={selectedPhotoshopRows.length < 2 ? "Sélectionnez au moins 2 produits" : "Regrouper la sélection en 1 produit PrestaShop à déclinaisons"}
                  style={{
                    height: 30, padding: "0 12px", borderRadius: 8,
                    border: `1px solid ${T.primary}`, background: T.surface, color: T.primary,
                    fontSize: 12, fontWeight: 600,
                    cursor: selectedPhotoshopRows.length < 2 ? "not-allowed" : "pointer",
                    opacity: selectedPhotoshopRows.length < 2 ? 0.55 : 1,
                  }}
                >
                  {`Lier déclinaisons (${selectedPhotoshopRows.length})`}
                </button>
              )}
              <SendToCampaignButton rows={selectedPhotoshopRows} apiBase={API_BASE || "/api"} T={T} />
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
              {typeof unlinkSelectedRowsDeclinations === "function" && (
                <button onClick={unlinkSelectedRowsDeclinations} title="Retirer les liens manuels de déclinaisons sur la sélection" style={selBtn}>
                  Délier
                </button>
              )}
              {typeof updateSelectedRowsDesignationPresta === "function" && (
                <button
                  onClick={updateSelectedRowsDesignationPresta}
                  disabled={!hiCan("insight.products.edit") || (catalogManualDesignationState.loading)}
                  title="Modifier la désignation PrestaShop pour la sélection"
                  style={{ ...selBtn, opacity: catalogManualDesignationState.loading ? 0.6 : 1 }}
                >
                  {catalogManualDesignationState.loading ? "Màj…" : `Désignation Presta (${selectedPhotoshopRows.length})`}
                </button>
              )}
              {typeof openCategoryBulkModal === "function" && (
                <button
                  onClick={openCategoryBulkModal}
                  disabled={!hiCan("insight.products.edit") || (categoryBulkState.loading)}
                  title="Changer la catégorie PrestaShop pour la sélection"
                  style={{ ...selBtn, opacity: categoryBulkState.loading ? 0.6 : 1 }}
                >
                  {`Catégorie Presta (${selectedPhotoshopRows.length})`}
                </button>
              )}
              {typeof exportPhotoshopDataDriven === "function" && (
                <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                  <select
                    value={selectedPhotoshopTemplateId}
                    onChange={(e) => setSelectedPhotoshopTemplateId(e.target.value)}
                    disabled={photoshopTemplatesState.loading || (photoshopTemplatesState.rows || []).length === 0}
                    title="Template Photoshop"
                    style={{ height: 30, borderRadius: 8, border: `1px solid ${T.border}`, background: T.surface, fontSize: 12, padding: "0 6px", maxWidth: 160, fontFamily: "inherit" }}
                  >
                    {(photoshopTemplatesState.rows || []).length === 0 && (
                      <option value="">{photoshopTemplatesState.loading ? "Chargement…" : "Aucun template"}</option>
                    )}
                    {(photoshopTemplatesState.rows || []).map((t) => (
                      <option key={t.id} value={String(t.id || "")}>{mojibakeFix(String(t.name || t.id || "Template"))}</option>
                    ))}
                  </select>
                  <button
                    onClick={exportPhotoshopDataDriven}
                    disabled={photoshopExportState.loading || !selectedPhotoshopTemplateId}
                    style={{ ...selBtn, opacity: (photoshopExportState.loading || !selectedPhotoshopTemplateId) ? 0.6 : 1 }}
                  >
                    {photoshopExportState.loading ? "Export…" : `Photoshop (${selectedPhotoshopRows.length})`}
                  </button>
                </span>
              )}
              {remotionCount > 0 && typeof sendSelectedToRemotion === "function" && (
                <button onClick={sendSelectedToRemotion} style={{ ...selBtn, background: "#6366f1", borderColor: "#6366f1", color: "#fff" }}>
                  {`Remotion (${remotionCount})`}
                </button>
              )}
              {[catalogManualDesignationState, categoryBulkState, catalogManualGroupState, photoshopExportState, { error: photoshopTemplatesState.error }]
                .filter((s) => s && (s.error || s.success))
                .map((s, i) => (
                  <span key={`bulk-status-${i}`} role="status" style={{ flexBasis: "100%", fontSize: 11, color: s.error ? T.danger : T.success }}>
                    {s.error || s.success}
                  </span>
                ))}
              {(declinationLinkState?.error || declinationLinkState?.success) && (
                <span role="status" style={{ flexBasis: "100%", fontSize: 11, color: declinationLinkState.error ? T.danger : T.success }}>
                  {declinationLinkState.error || declinationLinkState.success}
                </span>
              )}
              {(catalogBulkPublishState.error || catalogBulkPublishState.success) && (
                <span role="status" style={{ flexBasis: "100%", fontSize: 11, color: catalogBulkPublishState.error ? T.danger : T.success }}>
                  {catalogBulkPublishState.error || catalogBulkPublishState.success}
                </span>
              )}
            </div>
          )}

          {mobile ? (
            // Téléphone : liste pleine largeur (vignette, nom sur 2 lignes, prix, stock) à la place du tableau 10 colonnes.
            <div style={{ background: T.surface, border: `1px solid ${T.border}`, borderRadius: 14, overflow: "hidden" }}>
              {visibleRows.length === 0 ? (
                <div style={{ padding: "40px 16px", textAlign: "center", color: T.textMuted, fontSize: 13 }}>Aucun produit trouvé pour ces filtres.</div>
              ) : visibleRows.map((p, i) => {
                const stockMeta = statusForStock(p.stock, p.stockMin);
                const children = Array.isArray(p?.children) ? p.children : [];
                return (
                  <button
                    key={p.groupKey || p.id}
                    type="button"
                    onClick={() => openDrawer(p)}
                    style={{ display: "flex", alignItems: "center", gap: 12, width: "100%", padding: "10px 12px", border: "none", borderTop: i ? `1px solid ${T.border}` : "none", background: openId === p.id ? T.primarySoft : "transparent", textAlign: "left", cursor: "pointer", fontFamily: "inherit", color: T.textPrimary }}
                  >
                    <ProductThumb product={p} size={48} />
                    <span style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 3 }}>
                      <span style={{ fontSize: 13.5, fontWeight: 600, lineHeight: 1.25, display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}>{mojibakeFix(p.name || "")}</span>
                      <span style={{ fontSize: 11.5, color: T.textMuted }}>
                        {p.displayRef ? mojibakeFix(p.displayRef) : "—"}
                        {children.length > 1 ? ` · ${children.length} déclinaisons` : ""}
                      </span>
                    </span>
                    <span style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 4, flexShrink: 0 }}>
                      <span style={{ fontSize: 14, fontWeight: 700, whiteSpace: "nowrap" }}><PromoPrice price={p.priceShop} promo={getPromoPrice(p)} money={money} /></span>
                      <span style={{ display: "inline-flex", height: 20, padding: "0 8px", borderRadius: 999, background: stockMeta.toneSoft, color: stockMeta.tone, fontSize: 10.5, fontWeight: 700, alignItems: "center", whiteSpace: "nowrap" }}>
                        {stockMeta.label} · {p.stock}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          ) : view === "cards" ? (
            <div style={{ background: T.surface, border: `1px solid ${T.border}`, borderRadius: 14, padding: 14 }}>
              {visibleRows.length === 0 ? (
                <div style={{ padding: "40px 16px", textAlign: "center", color: T.textMuted, fontSize: 13 }}>Aucun produit trouvé pour ces filtres.</div>
              ) : (
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(150px,1fr))", gap: 12 }}>
                  {visibleRows.map((p) => {
                    const stockMeta = statusForStock(p.stock, p.stockMin);
                    return (
                      <div key={p.id} onClick={() => openDrawer(p)} onDoubleClick={() => { if (typeof openProductSheet === "function") openProductSheet(p); }} onContextMenu={(e) => openCtxMenu(e, p)} style={{ border: `1px solid ${openId === p.id ? T.primary : T.border}`, borderRadius: 12, overflow: "hidden", cursor: "pointer", background: T.surface }}>
                        <div style={{ aspectRatio: "1/1", background: T.surfaceSecondary, display: "flex", alignItems: "center", justifyContent: "center" }}>
                          <ProductThumb product={p} size={72} />
                        </div>
                        <div style={{ padding: 10, display: "flex", flexDirection: "column", gap: 4 }}>
                          <div style={{ fontSize: 12, fontWeight: 600, color: T.textPrimary, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{mojibakeFix(p.name || "")}</div>
                          {showPriceComparison ? <div style={{ fontSize: 12 }}>Sage TTC {priceCells(p, "sageTtc")}Presta TTC {priceCells(p, "prestaTtc")}Écart {priceCells(p, "diff")}</div> : <div style={{ fontSize: 13, fontWeight: 700 }}><PromoPrice price={p.priceShop} promo={getPromoPrice(p)} money={money} align="flex-start" /></div>}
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
                    <th style={{ padding: "10px 12px", width: 36, ...stickyLeft }}>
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
                    {[{ key: "product", label: "Produit", sortKey: "name" }, ...tableColumns].flatMap((col) => {
                      const heads = col.key === "product" ? [col.label] : columnHeads(col);
                      // En comparaison de prix (3 colonnes Sage/Presta/Écart), pas de tri depuis l'en-tête.
                      const sortKey = heads.length > 1 ? "" : (col.sortKey || "");
                      const active = !!sortKey && currentSort.key === sortKey;
                      return heads.map((h) => (
                        <th
                          key={`${col.key}-${h}`}
                          onClick={sortKey ? () => sortByColumn(sortKey) : undefined}
                          title={sortKey ? `Trier par ${h}` : undefined}
                          aria-sort={active ? (currentSort.direction === "asc" ? "ascending" : "descending") : undefined}
                          style={{ padding: "10px 12px", textAlign: col.align || "left", fontSize: 10.5, fontWeight: 700, color: active ? T.primary : T.textMuted, textTransform: "uppercase", letterSpacing: ".05em", whiteSpace: "nowrap", cursor: sortKey ? "pointer" : "default", userSelect: "none" }}
                        >
                          {h}
                          {sortKey && (
                            <span style={{ marginLeft: 4, fontSize: 9, opacity: active ? 1 : 0.35 }}>
                              {active ? (currentSort.direction === "asc" ? "▲" : "▼") : "↕"}
                            </span>
                          )}
                        </th>
                      ));
                    })}
                    <th style={{ padding: "6px 10px", width: 40, textAlign: "right", ...stickyRight }}>
                      <button
                        type="button"
                        title="Ajouter / retirer des colonnes"
                        aria-label="Ajouter ou retirer des colonnes"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (columnPicker) { setColumnPicker(null); return; }
                          const r = e.currentTarget.getBoundingClientRect();
                          setColumnPicker({ x: Math.max(8, Math.min(r.right - 260, window.innerWidth - 268)), y: r.bottom + 6 });
                        }}
                        style={{ width: 26, height: 26, borderRadius: 8, border: `1px solid ${columnPicker ? T.primary : T.border}`, background: columnPicker ? T.primarySoft : T.surface, color: columnPicker ? T.primary : T.textSecondary, cursor: "pointer", fontSize: 16, fontWeight: 700, lineHeight: 1 }}
                      >+</button>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {visibleRows.length === 0 ? (
                    <tr><td colSpan={tableColSpan} style={{ padding: "40px 16px", textAlign: "center", color: T.textMuted, fontSize: 13 }}>Aucun produit trouvé pour ces filtres.</td></tr>
                  ) : visibleRows.map((p) => {
                    const checked = photoshopSelection.has(Number(p?.id || 0));
                    const children = Array.isArray(p?.children) ? p.children : [];
                    const groupKey = p.groupKey || String(p.id);
                    const isGroup = children.length > 1;
                    const expanded = isGroup && expandedGroups.has(groupKey);
                    const rowActive = openId === p.id && !openChild;
                    return (
                      <Fragment key={groupKey}>
                      <tr
                        onClick={() => openDrawer(p)}
                        onDoubleClick={() => { if (typeof openProductSheet === "function") openProductSheet(p); }}
                        onContextMenu={(e) => openCtxMenu(e, p)}
                        title="Double-clic : ouvrir la fiche · clic droit : actions"
                        style={{ borderTop: `1px solid ${T.border}`, cursor: "pointer", background: rowActive ? T.primarySoft : T.surface }}
                        onMouseEnter={(e) => { if (!rowActive) e.currentTarget.style.background = T.surfaceSecondary; }}
                        onMouseLeave={(e) => { if (!rowActive) e.currentTarget.style.background = T.surface; }}
                      >
                        <td style={{ padding: "11px 12px", ...stickyLeft }} onClick={(e) => e.stopPropagation()}>
                          <input type="checkbox" checked={checked} onChange={(e) => togglePhotoshopRowSelection(p, !!e.target.checked)} />
                        </td>
                        <td style={{ padding: "11px 12px" }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                            {isGroup ? (
                              <button
                                onClick={(e) => { e.stopPropagation(); toggleGroup(groupKey); }}
                                title={expanded ? "Masquer les déclinaisons" : "Afficher les déclinaisons"}
                                style={{ width: 22, height: 22, flexShrink: 0, borderRadius: 6, border: `1px solid ${T.border}`, background: T.surface, color: T.textSecondary, cursor: "pointer", fontSize: 11, lineHeight: 1, transform: expanded ? "rotate(90deg)" : "none", transition: "transform .15s" }}
                              >›</button>
                            ) : <span style={{ width: 22, flexShrink: 0 }} />}
                            <ProductThumb product={p} size={36} />
                            <div style={{ display: "grid", gap: 2, minWidth: 0 }}>
                              <span style={{ fontSize: 12.5, fontWeight: 600, color: T.textPrimary }}>{mojibakeFix(p.name || "")}</span>
                              {isGroup && (
                                <span style={{ fontSize: 10.5, fontWeight: 600, color: T.primary }}>{children.length} déclinaisons</span>
                              )}
                            </div>
                          </div>
                        </td>
                        {tableColumns.map((col) => renderColumnCells(col, p, null))}
                        <td style={stickyRight} />
                      </tr>
                      {expanded && children.map((child) => {
                        const cp = child.product || child;
                        const cActive = openId === p.id && openChild && Number(openChild.id) === Number(child.id);
                        return (
                          <tr
                            key={`${groupKey}-child-${child.id}`}
                            onClick={() => openChildDrawer(p, cp)}
                            onDoubleClick={() => { if (typeof openProductSheet === "function") openProductSheet(cp); }}
                            onContextMenu={(e) => openCtxMenu(e, p, child)}
                            title="Double-clic : ouvrir la fiche · clic droit : actions" 
                            style={{ borderTop: `1px dashed ${T.border}`, cursor: "pointer", background: cActive ? T.primarySoft : T.surfaceSecondary }}
                          >
                            <td style={{ padding: "7px 12px", ...stickyLeft }} />
                            <td style={{ padding: "7px 12px 7px 44px" }}>
                              <span style={{ fontSize: 11.5, color: T.textSecondary }}>↳ {mojibakeFix(child.name || "")}</span>
                            </td>
                            {tableColumns.map((col) => renderColumnCells(col, cp, child))}
                            <td style={stickyRight} />
                          </tr>
                        );
                      })}
                      </Fragment>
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
            width: openProduct ? 340 : 0, minWidth: 0, maxWidth: "100%", flexShrink: 0, overflow: "hidden",
            transition: "width .2s ease", position: "sticky", top: 12,
          }}
        >
          {openProduct && (
            <div style={{ width: "100%", height: "calc(100dvh - 120px)", background: T.surface, border: `1px solid ${T.border}`, borderRadius: 14, display: "flex", flexDirection: "column", maxHeight: "calc(100dvh - 120px)", overflow: "hidden" }} onClick={(e) => e.stopPropagation()}
              onTouchStart={swipeStart} onTouchMove={swipeMove} onTouchEnd={swipeEnd} onTouchCancel={swipeEnd}>
              <div style={{ display: "flex", flexShrink: 0, alignItems: "center", gap: 8, padding: "12px 14px", borderBottom: `1px solid ${T.border}` }}>
                <div style={{ flex: 1, minWidth: 0, fontSize: 14, fontWeight: 700, color: T.textPrimary, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                  {mojibakeFix(openProduct.name || "")}
                </div>
                <button onClick={() => stepDrawer(-1)} title="Produit précédent" style={{ width: 26, height: 26, borderRadius: 7, border: `1px solid ${T.border}`, background: T.surface, color: T.textSecondary, cursor: "pointer" }}>‹</button>
                <button onClick={() => stepDrawer(1)} title="Produit suivant" style={{ width: 26, height: 26, borderRadius: 7, border: `1px solid ${T.border}`, background: T.surface, color: T.textSecondary, cursor: "pointer" }}>›</button>
                <button onClick={() => setOpenId(null)} title="Fermer" style={{ width: 26, height: 26, borderRadius: 7, border: `1px solid ${T.border}`, background: T.surface, color: T.textSecondary, cursor: "pointer" }}>✕</button>
              </div>

              <div style={{ flex: 1, minHeight: 0, overflow: "hidden" }}>
                {typeof renderProductPanel === "function" ? (
                  renderProductPanel(openProduct, {
                    onOpenProduct: (id) => {
                      const found = groupedFiltered.find((p) => Number(p?.id || 0) === Number(id));
                      if (found) openDrawer(found);
                    },
                  })
                ) : (
                  <div style={{ padding: 14, fontSize: 12.5, color: T.textSecondary }}>
                    Fiche produit indisponible dans cet aperçu.
                  </div>
                )}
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
