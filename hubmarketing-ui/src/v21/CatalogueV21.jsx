import { useMemo, useState } from "react";
import { money } from "./useV21Data.js";
import { API_BASE } from "./api.js";

const PAGE_SIZE = 15;

const FILTERS = [
  { key: "all", label: "Tous" },
  { key: "enrich", label: "A corriger" },
  { key: "ruptures", label: "Ruptures" },
  { key: "lowStock", label: "Stocks faibles" },
  { key: "unpublished", label: "Non publies" },
];

const SORTS = [
  { key: "completeness-asc", label: "Qualite croissante" },
  { key: "completeness-desc", label: "Qualite decroissante" },
  { key: "stock-asc", label: "Stock croissant" },
  { key: "stock-desc", label: "Stock decroissant" },
  { key: "price-desc", label: "Prix decroissant" },
  { key: "ref", label: "Reference" },
];

function stripDeclinaisonTail(raw = "") {
  let txt = String(raw || "").trim();
  if (!txt) return "";
  const tails = [
    /\s*[-/|]?\s*\b\d+\s*(?:P|PLACES?|PLACE)\b\s*$/i,
    /\s*[-/|]?\s*\b(?:KING|QUEEN|SINGLE|DOUBLE)\b\s*$/i,
    /\s*[-/|]?\s*\b\d{2,3}\s*[xX]\s*\d{2,3}(?:\s*[xX]\s*\d{2,3})?\s*(?:cm|mm)?\b\s*$/i,
  ];
  let changed = true;
  while (changed) {
    changed = false;
    for (const rx of tails) {
      const next = txt.replace(rx, "").trim();
      if (next !== txt) {
        txt = next;
        changed = true;
      }
    }
  }
  return txt || String(raw || "").trim();
}

function Dropdown({ label, active, open, onToggle, children }) {
  return (
    <div className="relative">
      <button
        type="button"
        onClick={onToggle}
        className={`px-3.5 py-2 border rounded-xl text-xs font-medium flex items-center gap-2 transition-all ${
          active ? "bg-blue-50 text-blue-600 border-blue-200/70" : "bg-slate-50 hover:bg-slate-100 border-slate-200 text-slate-700"
        }`}
      >
        <span>{label}</span>
        <i className={`fa-solid fa-chevron-down text-[10px] transition-transform ${open ? "rotate-180" : ""}`}/>
      </button>
      {open && (
        <div className="absolute left-0 mt-2 min-w-52 bg-white border border-slate-200 rounded-xl shadow-lg z-30 py-1 text-xs overflow-hidden">
          {children}
        </div>
      )}
    </div>
  );
}

function MenuButton({ children, active = false, onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`block w-full text-left px-4 py-2 transition-all ${
        active ? "bg-blue-50 text-blue-600 font-semibold" : "text-slate-700 hover:bg-slate-50"
      }`}
    >
      {children}
    </button>
  );
}

export default function CatalogueV21({
  data,
  initialFilter = "all",
  onOpenProduct,
  onOpenOperations,
  onOpenDashboard,
}) {
  const { loading, products, kpis } = data;
  const [filter, setFilter] = useState(initialFilter);
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState("completeness-asc");
  const [page, setPage] = useState(0);
  const [category, setCategory] = useState("all");
  const [publication, setPublication] = useState("all");
  const [dropdown, setDropdown] = useState(null);

  const groupedProducts = useMemo(() => {
    const groups = new Map();
    for (const product of products) {
      const hasVariants = Array.isArray(product.variations) && product.variations.length > 0;
      const key = hasVariants && product.webId ? `presta:${product.webId}` : `single:${product.ref}`;
      const bucket = groups.get(key) || [];
      bucket.push(product);
      groups.set(key, bucket);
    }

    return [...groups.values()].map((children) => {
      const sortedChildren = [...children].sort((a, b) => a.ref.localeCompare(b.ref));
      const primary = sortedChildren[0];
      const variationMap = new Map();

      for (const child of sortedChildren) {
        for (const variation of child.variations || []) {
          const ref = String(variation.ref || "").trim().toUpperCase();
          if (!ref || variationMap.has(ref)) continue;
          variationMap.set(ref, variation);
        }
      }

      const mergedVariations = [...variationMap.values()].sort((a, b) => String(a.ref || "").localeCompare(String(b.ref || "")));

      return {
        ...primary,
        name: stripDeclinaisonTail(primary.name || "") || primary.name,
        ref: primary.ref,
        childRefs: sortedChildren.map((item) => item.ref),
        variations: mergedVariations,
        variationRefs: mergedVariations.map((variation) => variation.ref),
        stockQty: sortedChildren.reduce((sum, item) => sum + Number(item.stockQty || 0), 0),
        stockMin: sortedChildren.reduce((sum, item) => sum + Number(item.stockMin || 0), 0),
        stockValue: sortedChildren.reduce((sum, item) => sum + Number(item.stockValue || 0), 0),
        webLinked: sortedChildren.some((item) => item.webLinked),
        webActive: sortedChildren.some((item) => item.webActive),
        hasPhoto: sortedChildren.some((item) => item.hasPhoto),
        completeness: Math.min(...sortedChildren.map((item) => Number(item.completeness || 0))),
        missing: [...new Set(sortedChildren.flatMap((item) => item.missing || []))],
        groupChildCount: sortedChildren.length,
      };
    });
  }, [products]);

  const counts = useMemo(() => ({
    all: groupedProducts.length,
    enrich: groupedProducts.filter((p) => p.completeness < 60).length,
    ruptures: groupedProducts.filter((p) => p.stockQty <= 0 && (p.webActive || p.stockMin > 0)).length,
    lowStock: groupedProducts.filter((p) => p.stockMin > 0 && p.stockQty > 0 && p.stockQty <= p.stockMin).length,
    unpublished: groupedProducts.filter((p) => !p.webActive).length,
  }), [groupedProducts]);

  const categories = useMemo(() => (
    [...new Set(groupedProducts.map((p) => String(p.family || "").trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b))
  ), [groupedProducts]);

  const filtered = useMemo(() => {
    let rows = groupedProducts;
    if (filter === "enrich") rows = rows.filter((p) => p.completeness < 60);
    else if (filter === "ruptures") rows = rows.filter((p) => p.stockQty <= 0 && (p.webActive || p.stockMin > 0));
    else if (filter === "lowStock") rows = rows.filter((p) => p.stockMin > 0 && p.stockQty > 0 && p.stockQty <= p.stockMin);
    else if (filter === "unpublished") rows = rows.filter((p) => !p.webActive);

    if (category !== "all") rows = rows.filter((p) => p.family === category);
    if (publication === "web") rows = rows.filter((p) => p.webActive);
    else if (publication === "offline") rows = rows.filter((p) => !p.webActive);
    else if (publication === "linked") rows = rows.filter((p) => p.webLinked);

    const q = search.trim().toLowerCase();
    if (q) {
      rows = rows.filter((p) => (
        p.ref.toLowerCase().includes(q)
        || p.name.toLowerCase().includes(q)
        || String(p.barcode || "").toLowerCase().includes(q)
        || (p.childRefs || []).some((ref) => String(ref || "").toLowerCase().includes(q))
      ));
    }

    const sorted = [...rows];
    if (sort === "completeness-asc") sorted.sort((a, b) => a.completeness - b.completeness);
    else if (sort === "completeness-desc") sorted.sort((a, b) => b.completeness - a.completeness);
    else if (sort === "stock-asc") sorted.sort((a, b) => a.stockQty - b.stockQty);
    else if (sort === "stock-desc") sorted.sort((a, b) => b.stockQty - a.stockQty);
    else if (sort === "price-desc") sorted.sort((a, b) => b.priceSell - a.priceSell);
    else sorted.sort((a, b) => a.ref.localeCompare(b.ref));
    return sorted;
  }, [groupedProducts, filter, search, sort, category, publication]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount - 1);
  const pageRows = filtered.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

  const toneClasses = {
    blue: "bg-blue-50 text-blue-600",
    amber: "bg-amber-50 text-amber-600",
    rose: "bg-rose-50 text-rose-600",
    emerald: "bg-emerald-50 text-emerald-600",
  };

  const toneText = {
    blue: "text-slate-900",
    amber: "text-amber-600",
    rose: "text-rose-600",
    emerald: "text-emerald-600",
  };

  const kpiCards = [
    {
      label: "Total parents",
      value: groupedProducts.length.toLocaleString("fr-FR"),
      sub: "Catalogue regroupe par parent",
      icon: "fa-solid fa-box",
      tone: "blue",
    },
    {
      label: "A corriger",
      value: counts.enrich.toLocaleString("fr-FR"),
      sub: "Donnees a completer",
      icon: "fa-solid fa-triangle-exclamation",
      tone: "amber",
    },
    {
      label: "Stocks faibles",
      value: counts.lowStock.toLocaleString("fr-FR"),
      sub: "Seuil minimum atteint",
      icon: "fa-solid fa-chart-line-down",
      tone: "rose",
    },
    {
      label: "Synchronise",
      value: data.loadedAt ? data.loadedAt.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }) : "—",
      sub: "Sage + PrestaShop",
      icon: "fa-solid fa-rotate",
      tone: "emerald",
    },
  ];

  const activeFilterCount = [
    filter !== "all",
    category !== "all",
    publication !== "all",
  ].filter(Boolean).length;

  const handleSearchChange = (value) => {
    setSearch(value);
    setPage(0);
  };

  const handleFilterChange = (value) => {
    setFilter(value);
    setPage(0);
  };

  const handleSortChange = (value) => {
    setSort(value);
    setPage(0);
  };

  const handleCategoryChange = (value) => {
    setCategory(value);
    setDropdown(null);
    setPage(0);
  };

  const handlePublicationChange = (value) => {
    setPublication(value);
    setDropdown(null);
    setPage(0);
  };

  return (
    <div className="flex-1 flex flex-col overflow-y-auto p-8 space-y-6 min-h-0">
      <header className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between pb-2">
        <div>
          <h2 className="text-2xl font-bold text-slate-900 tracking-tight">Base articles</h2>
          <p className="text-xs text-slate-500 mt-1">Catalogue unifie Sage 100 et PrestaShop, regroupe par parent comme l'interface classique.</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative w-full sm:w-80">
            <span className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
              <i className="fa-solid fa-magnifying-glass text-xs"/>
            </span>
            <input
              type="text"
              value={search}
              onChange={(e) => handleSearchChange(e.target.value)}
              placeholder="Rechercher une reference, un nom, un EAN..."
              aria-label="Rechercher un produit"
              className="w-full pl-9 pr-4 py-2 bg-white border border-slate-200 rounded-xl text-xs focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 transition-all shadow-sm"
            />
          </div>
          <button
            type="button"
            onClick={data.reload}
            className="w-9 h-9 bg-white border border-slate-200 rounded-xl text-slate-600 hover:bg-slate-50 flex items-center justify-center relative"
            aria-label="Actualiser"
          >
            <i className="fa-solid fa-rotate text-xs"/>
          </button>
          <button
            type="button"
            onClick={onOpenOperations}
            className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white font-medium text-xs rounded-xl shadow-sm transition-all flex items-center gap-2 shadow-blue-500/20"
          >
            <i className="fa-solid fa-plus text-xs"/>
            <span>Nouvelle operation</span>
            <i className="fa-solid fa-chevron-right text-[10px]"/>
          </button>
        </div>
      </header>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {kpiCards.map((k) => (
          <div key={k.label} className="bg-white p-5 rounded-2xl border border-slate-200/80 shadow-sm flex flex-col justify-between">
            <div className="flex items-start justify-between">
              <div>
                <p className="text-xs font-medium text-slate-500">{k.label}</p>
                <h3 className={`text-2xl font-bold mt-1 ${toneText[k.tone]}`}>{k.value}</h3>
              </div>
              <div className={`w-10 h-10 rounded-xl flex items-center justify-center ${toneClasses[k.tone]}`}>
                <i className={`${k.icon} text-sm`}/>
              </div>
            </div>
            <p className="text-[11px] text-slate-400 mt-3 pt-3 border-t border-slate-100">{k.sub}</p>
          </div>
        ))}
      </div>

      <div className="bg-white p-4 rounded-2xl border border-slate-200/80 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Dropdown
            label={category === "all" ? "Categorie" : category}
            active={category !== "all"}
            open={dropdown === "category"}
            onToggle={() => setDropdown((cur) => (cur === "category" ? null : "category"))}
          >
            <MenuButton active={category === "all"} onClick={() => handleCategoryChange("all")}>
              Toutes les categories
            </MenuButton>
            {categories.map((item) => (
              <MenuButton key={item} active={category === item} onClick={() => handleCategoryChange(item)}>
                {item}
              </MenuButton>
            ))}
          </Dropdown>

          <Dropdown
            label={publication === "all" ? "Publication" : publication === "web" ? "Actifs web" : publication === "offline" ? "Hors ligne" : "Lies web"}
            active={publication !== "all"}
            open={dropdown === "publication"}
            onToggle={() => setDropdown((cur) => (cur === "publication" ? null : "publication"))}
          >
            <MenuButton active={publication === "all"} onClick={() => handlePublicationChange("all")}>
              Toutes les fiches
            </MenuButton>
            <MenuButton active={publication === "web"} onClick={() => handlePublicationChange("web")}>
              Actifs web
            </MenuButton>
            <MenuButton active={publication === "offline"} onClick={() => handlePublicationChange("offline")}>
              Hors ligne
            </MenuButton>
            <MenuButton active={publication === "linked"} onClick={() => handlePublicationChange("linked")}>
              Lies a PrestaShop
            </MenuButton>
          </Dropdown>

          <button
            type="button"
            onClick={() => handleFilterChange("lowStock")}
            className={`px-3.5 py-2 border rounded-xl text-xs font-medium flex items-center gap-2 transition-all ${
              filter === "lowStock" ? "bg-blue-50 text-blue-600 border-blue-200/70" : "bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100"
            }`}
          >
            <span>Stock</span>
            <i className="fa-solid fa-chevron-down text-[10px] text-slate-400"/>
          </button>
          <button
            type="button"
            onClick={() => handleSortChange("price-desc")}
            className={`px-3.5 py-2 border rounded-xl text-xs font-medium flex items-center gap-2 transition-all ${
              sort === "price-desc" ? "bg-blue-50 text-blue-600 border-blue-200/70" : "bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100"
            }`}
          >
            <span>Prix</span>
            <i className="fa-solid fa-chevron-down text-[10px] text-slate-400"/>
          </button>
          <button
            type="button"
            onClick={() => handleFilterChange("enrich")}
            className={`px-3.5 py-2 border rounded-xl text-xs font-medium flex items-center gap-2 transition-all ${
              filter === "enrich" ? "bg-blue-50 text-blue-600 border-blue-200/70" : "bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100"
            }`}
          >
            <span>Qualite des donnees</span>
            <i className="fa-solid fa-chevron-down text-[10px] text-slate-400"/>
          </button>
          <button
            type="button"
            onClick={() => {
              setFilter("all");
              setCategory("all");
              setPublication("all");
              setSort("completeness-asc");
              setSearch("");
              setDropdown(null);
              setPage(0);
            }}
            className="px-3.5 py-2 bg-blue-50 text-blue-600 border border-blue-200/60 rounded-xl text-xs font-medium flex items-center gap-2"
          >
            <i className="fa-solid fa-filter text-[11px]"/>
            <span>Filtres{activeFilterCount ? ` (${activeFilterCount})` : ""}</span>
          </button>
        </div>

        <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-xl">
          <button className="w-8 h-8 rounded-lg bg-white text-slate-800 shadow-sm flex items-center justify-center text-xs" type="button">
            <i className="fa-solid fa-table-list"/>
          </button>
          <button
            type="button"
            onClick={onOpenDashboard}
            className="w-8 h-8 rounded-lg text-slate-500 hover:text-slate-800 flex items-center justify-center text-xs transition-all"
            aria-label="Voir le tableau de bord"
          >
            <i className="fa-solid fa-chart-pie"/>
          </button>
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden flex flex-col min-h-0">
        <div className="px-5 py-4 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center gap-2">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              onClick={() => handleFilterChange(f.key)}
              aria-pressed={filter === f.key}
              className={`px-3 py-1.5 rounded-xl text-xs font-medium transition-all ${
                filter === f.key ? "bg-blue-600 text-white shadow-sm" : "bg-white text-slate-600 border border-slate-200 hover:bg-slate-50"
              }`}
            >
              {f.label} · {counts[f.key].toLocaleString("fr-FR")}
            </button>
          ))}

          <select
            value={sort}
            onChange={(e) => handleSortChange(e.target.value)}
            aria-label="Trier"
            className="ml-auto px-3 py-1.5 bg-white border border-slate-200 rounded-xl text-xs font-medium text-slate-700"
          >
            {SORTS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
          </select>
        </div>

        {loading ? (
          <div className="p-6 space-y-3">
            {[...Array(8)].map((_, i) => <div key={i} className="h-12 rounded-lg bg-slate-100 animate-pulse"/>)}
          </div>
        ) : (
          <div className="overflow-auto flex-1 min-h-0">
            <table className="w-full text-left border-collapse">
              <thead className="sticky top-0 z-10">
                <tr className="border-b border-slate-200 bg-white text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                  <th className="py-3 px-4 w-14"/>
                  <th className="py-3 px-4 min-w-[260px]">Article</th>
                  <th className="py-3 px-4">Reference</th>
                  <th className="py-3 px-4 text-right">Prix</th>
                  <th className="py-3 px-4">Stock</th>
                  <th className="py-3 px-4">Sources</th>
                  <th className="py-3 px-4">Qualite</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {pageRows.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-10 text-center text-slate-400">Aucun article trouve</td>
                  </tr>
                ) : pageRows.map((p) => {
                  const stock = p.stockQty <= 0
                    ? { text: "Rupture", color: "text-rose-600", chip: "bg-rose-50 text-rose-600" }
                    : p.stockMin > 0 && p.stockQty <= p.stockMin
                      ? { text: "Stock faible", color: "text-amber-600", chip: "bg-amber-50 text-amber-600" }
                      : { text: "En stock", color: "text-emerald-600", chip: "bg-emerald-50 text-emerald-600" };
                  const qualityColor = p.completeness >= 85 ? "text-emerald-600" : p.completeness >= 60 ? "text-amber-600" : "text-rose-600";
                  const thumbSrc = p.imageProxyUrl || (p.webId ? `${API_BASE}/prestashop/product-cover/${p.webId}` : "");
                  return (
                    <tr
                      key={`${p.webId || "no-web"}:${p.ref}`}
                      className="hover:bg-slate-50/80 transition-all cursor-pointer group"
                      onClick={() => onOpenProduct(p)}
                      onKeyDown={(e) => { if (e.key === "Enter") onOpenProduct(p); }}
                      tabIndex={0}
                      role="button"
                      aria-label={`Ouvrir la fiche de ${p.name || p.ref}`}
                    >
                      <td className="py-3 px-4">
                        <div className="w-10 h-10 rounded-xl overflow-hidden border border-slate-200 bg-slate-50 flex items-center justify-center text-slate-400">
                          {thumbSrc
                            ? <img src={thumbSrc} alt="" loading="lazy" className="w-full h-full object-cover"/>
                            : <i className="fa-regular fa-image text-xs"/>}
                        </div>
                      </td>
                      <td className="py-3 px-4 max-w-0">
                        <span className="font-semibold text-slate-900 group-hover:text-blue-600 transition-all block truncate">
                          {p.name || <em className="text-slate-400">Sans designation</em>}
                        </span>
                        <div className="flex items-center gap-2 mt-1">
                          {p.family && <span className="text-[11px] text-slate-400 truncate">{p.family}</span>}
                          <span className={`px-2 py-0.5 rounded text-[10px] font-semibold ${stock.chip}`}>{stock.text}</span>
                        </div>
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-600 text-[11px]">
                        <div>{p.ref}</div>
                        {p.barcode && <div className="text-[10px] text-slate-400 mt-1">{p.barcode}</div>}
                        {Array.isArray(p.childRefs) && p.childRefs.length > 1 && (
                          <div className="text-[10px] text-slate-400 mt-1">
                            {p.childRefs.length} refs. {p.childRefs.slice(0, 2).join(", ")}{p.childRefs.length > 2 ? "..." : ""}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <div className="font-semibold text-slate-800 tabular-nums whitespace-nowrap">{p.priceSell > 0 ? money(p.priceSell) : "—"}</div>
                        <div className="text-[10px] text-slate-400 mt-1 tabular-nums whitespace-nowrap">Achat {p.priceBuy > 0 ? money(p.priceBuy) : "—"}</div>
                      </td>
                      <td className="py-3 px-4">
                        <span className="font-semibold text-slate-800 tabular-nums">{p.stockQty}</span>
                        <span className={`block text-[10px] ${stock.color}`}>{stock.text}</span>
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className={`px-2 py-0.5 text-[10px] font-semibold rounded ${p.sagePublished ? "bg-emerald-50 text-emerald-600" : "bg-slate-100 text-slate-400"}`}>
                            Sage
                          </span>
                          <span className={`px-2 py-0.5 text-[10px] font-semibold rounded ${p.webActive ? "bg-blue-50 text-blue-600" : "bg-slate-100 text-slate-400"}`}>
                            {p.webLinked ? "PrestaShop" : "Non lie"}
                          </span>
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <span className={`font-bold ${qualityColor}`}>{p.completeness}%</span>
                        {p.missing.length > 0 && (
                          <span className="block text-[10px] text-slate-400 truncate max-w-[180px]">
                            manque : {p.missing.slice(0, 2).join(", ")}{p.missing.length > 2 ? ` +${p.missing.length - 2}` : ""}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <div className="px-6 py-4 bg-white border-t border-slate-200 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-500">
          <span>
            {filtered.length === 0
              ? "0 parent"
              : `Affichage de ${safePage * PAGE_SIZE + 1} a ${Math.min(filtered.length, (safePage + 1) * PAGE_SIZE)} sur ${filtered.length.toLocaleString("fr-FR")} parents`}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              disabled={safePage === 0}
              className="w-7 h-7 rounded-lg border border-slate-200 text-slate-500 flex items-center justify-center disabled:opacity-40"
              aria-label="Page precedente"
            >
              <i className="fa-solid fa-chevron-left text-[10px]"/>
            </button>
            <span className="px-2 font-medium text-slate-700">{safePage + 1} / {pageCount}</span>
            <button
              type="button"
              onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
              disabled={safePage >= pageCount - 1}
              className="w-7 h-7 rounded-lg border border-slate-200 text-slate-500 flex items-center justify-center disabled:opacity-40"
              aria-label="Page suivante"
            >
              <i className="fa-solid fa-chevron-right text-[10px]"/>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
