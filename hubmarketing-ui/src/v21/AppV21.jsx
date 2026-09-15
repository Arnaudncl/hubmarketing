import { useState } from "react";
import "./tailwind.css";
import { useV21Data } from "./useV21Data.js";
import DashboardV21 from "./DashboardV21.jsx";
import CatalogueV21 from "./CatalogueV21.jsx";
import ProductDetailV21 from "./ProductDetailV21.jsx";
import { BrandStudioV21, ModelsStudioV21, OperationsStudioV21, VariantsStudioV21 } from "./StudioPagesV21.jsx";

const NAV = [
  { key: "dashboard", label: "Tableau de bord", icon: "fa-solid fa-chart-pie" },
  { key: "catalogue", label: "Articles", icon: "fa-solid fa-box-archive" },
  { key: "operations", label: "Operations", icon: "fa-solid fa-pen-ruler" },
  { key: "models", label: "Modeles", icon: "fa-solid fa-layer-group" },
  { key: "brand", label: "Charte de marque", icon: "fa-solid fa-palette" },
  { key: "exports", label: "Variantes creatives", icon: "fa-solid fa-wand-magic-sparkles" },
];

export default function AppV21({ onSwitchBack }) {
  const data = useV21Data();
  const [view, setView] = useState("dashboard");
  const [catalogueFilter, setCatalogueFilter] = useState("all");
  const [selectedProduct, setSelectedProduct] = useState(null);
  const [studioState, setStudioState] = useState({
    selectedProductRef: "",
    selectedArticleRefs: [],
    selectedModelId: "promo-impact",
    selectedConceptTab: "concepts",
    selectedVariantId: "",
    savedModelIds: [],
    fields: {
      showImage: true,
      showTitle: true,
      showPrice: true,
      showBadge: true,
      showSubtitle: true,
      showLogo: true,
    },
    text: {
      headline: "",
      subline: "",
      badge: "",
      cta: "Voir l'offre",
    },
    elements: {
      badgeRemise: true,
      logoSignature: true,
      claimBlock: true,
      pricingBlock: true,
      plantDecor: false,
      legalNote: false,
    },
  });

  const openCatalogue = (filter = "all") => {
    setCatalogueFilter(filter);
    setView("catalogue");
  };

  const openProduct = (product) => {
    setSelectedProduct(product);
    setStudioState((prev) => ({
      ...prev,
      selectedProductRef: product?.ref || prev.selectedProductRef,
      selectedArticleRefs: product?.ref
        ? [...new Set([product.ref, ...(prev.selectedArticleRefs || [])])]
        : prev.selectedArticleRefs,
    }));
    setView("product");
  };

  const activeProduct = view === "product" ? selectedProduct : null;
  const activeNavKey = view === "product" ? "catalogue" : view;

  return (
    <div className="v21-scope h-screen bg-slate-50 text-slate-800 flex overflow-hidden text-sm">
      <aside className="w-60 bg-[#070b14] text-slate-300 flex flex-col justify-between shrink-0 select-none border-r border-slate-800/80 z-20">
        <div>
          <div className="h-16 flex items-center px-5 gap-3 border-b border-slate-800/80">
            <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-blue-500 to-indigo-600 flex items-center justify-center text-white shadow-md shadow-blue-500/20">
              <i className="fa-solid fa-cube text-xs"/>
            </div>
            <div>
              <h1 className="text-white font-bold tracking-wider text-xs leading-none">PRODUCT</h1>
              <span className="text-[10px] text-blue-400 font-bold tracking-widest uppercase">STUDIO 2.1</span>
            </div>
          </div>

          <nav className="p-3 space-y-1">
            {NAV.map((n) => (
              <button
                key={n.key}
                type="button"
                onClick={() => (n.key === "catalogue" ? openCatalogue("all") : setView(n.key))}
                aria-current={activeNavKey === n.key ? "page" : undefined}
                className={`w-full flex items-center gap-3 px-3 py-2 rounded-xl text-xs font-medium transition-all ${
                  activeNavKey === n.key
                    ? "bg-blue-600 text-white shadow-md shadow-blue-600/30"
                    : "text-slate-400 hover:text-white hover:bg-slate-800/60"
                }`}
              >
                <i className={`${n.icon} w-4 text-center`}/>
                <span className="flex-1 text-left">{n.label}</span>
                {n.key === "catalogue" && !data.loading && data.kpis.ruptures.length > 0 && (
                  <span className="text-[10px] font-semibold bg-rose-500/25 text-rose-300 rounded px-1.5 py-0.5">
                    {data.kpis.ruptures.length}
                  </span>
                )}
              </button>
            ))}
          </nav>

          <div className="px-3 pt-2 space-y-1.5">
            <div className="flex items-center gap-2 px-3 py-1 text-[11px] text-slate-400">
              <i className="fa-solid fa-database w-3.5 text-center"/>
              <span className="flex-1">Sage 100</span>
              <span className={`w-1.5 h-1.5 rounded-full ${data.sageOk ? "bg-emerald-500" : "bg-rose-500"}`}/>
            </div>
            <div className="flex items-center gap-2 px-3 py-1 text-[11px] text-slate-400">
              <i className="fa-solid fa-cart-shopping w-3.5 text-center"/>
              <span className="flex-1">PrestaShop</span>
              <span className={`w-1.5 h-1.5 rounded-full ${data.prestaOk ? "bg-emerald-500" : "bg-rose-500"}`}/>
            </div>
          </div>
        </div>

        <div className="p-3 border-t border-slate-800/80 space-y-1">
          <button type="button" className="w-full flex items-center gap-3 px-3 py-2 rounded-xl text-xs font-medium text-slate-400 hover:text-white hover:bg-slate-800/60 transition-all">
            <i className="fa-solid fa-gear w-4 text-center"/> Parametres
          </button>
          <button type="button" className="w-full flex items-center gap-3 px-3 py-2 rounded-xl text-xs font-medium text-slate-400 hover:text-white hover:bg-slate-800/60 transition-all">
            <i className="fa-regular fa-circle-question w-4 text-center"/> Aide
          </button>
          <div className="pt-2.5 mt-2 border-t border-slate-800/60 flex items-center gap-2.5 px-2">
            <img
              src="https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=100&auto=format&fit=crop&q=80"
              alt=""
              className="w-8 h-8 rounded-full object-cover border border-slate-700"
            />
            <div className="overflow-hidden">
              <p className="text-xs font-semibold text-white truncate leading-tight">Claire Martin</p>
              <p className="text-[10px] text-slate-400 truncate">Administratrice</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onSwitchBack}
            className="w-full flex items-center gap-3 px-3 py-2 mt-1 rounded-xl text-xs font-medium text-slate-400 hover:text-white hover:bg-slate-800/60 transition-all border-t border-slate-800/60 pt-3"
          >
            <i className="fa-solid fa-arrow-left w-4 text-center"/> Interface classique
          </button>
        </div>
      </aside>

      <div className="flex-1 flex flex-col min-w-0 bg-slate-50 overflow-hidden relative">
        {data.error && (
          <div className="bg-rose-50 text-rose-700 text-xs px-4 py-2 border-b border-rose-200">{data.error}</div>
        )}
        {view === "dashboard" && <DashboardV21 data={data} onOpenCatalogue={openCatalogue}/>}
        {view === "catalogue" && (
          <CatalogueV21
            key={catalogueFilter}
            data={data}
            initialFilter={catalogueFilter}
            onOpenProduct={openProduct}
            onOpenOperations={() => setView("operations")}
            onOpenDashboard={() => setView("dashboard")}
          />
        )}
        {view === "operations" && (
          <OperationsStudioV21
            data={data}
            studioState={studioState}
            onStudioStateChange={setStudioState}
            onOpenVariants={() => setView("exports")}
          />
        )}
        {view === "models" && (
          <ModelsStudioV21
            studioState={studioState}
            onUseModel={(model) => setStudioState((prev) => ({
              ...prev,
              selectedModelId: model.id,
            }))}
            onOpenOperations={() => setView("operations")}
          />
        )}
        {view === "brand" && <BrandStudioV21/>}
        {view === "exports" && (
          <VariantsStudioV21
            data={data}
            studioState={studioState}
            onPickVariant={(variantId) => setStudioState((prev) => ({ ...prev, selectedVariantId: variantId }))}
          />
        )}
        {view === "product" && (
          activeProduct
            ? <ProductDetailV21 product={activeProduct} data={data} onBack={() => setView("catalogue")}/>
            : <div className="flex-1 flex items-center justify-center text-xs text-slate-400">Produit introuvable.</div>
        )}
      </div>
    </div>
  );
}
