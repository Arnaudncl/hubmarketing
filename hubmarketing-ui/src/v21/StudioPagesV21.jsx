import { useMemo, useState } from "react";
import { money } from "./useV21Data.js";

const MODEL_LIBRARY = [
  { id: "promo-impact", name: "Promo impact", family: "promotion", format: "carre", tone: "forest", headline: "Jusqu'a -30%", subline: "Des prix qui parlent d'eux-memes.", badge: "-30%", accent: "#f6b000" },
  { id: "ambiance-chaleureuse", name: "Ambiance chaleureuse", family: "inspiration", format: "paysage", tone: "warm", headline: "Bien chez vous,\nbien chez nous.", subline: "Un interieur rassurant et lumineux.", badge: "Maison.", accent: "#0f6a79" },
  { id: "ronde-remise", name: "Ronde remise", family: "promotion", format: "portrait", tone: "sand", headline: "Les petits prix\nde l'hiver", subline: "Une offre simple et visible.", badge: "-20%", accent: "#ef7b3a" },
  { id: "nouveautes", name: "Nouveautes en magasin", family: "nouveaute", format: "carre", tone: "warm", headline: "Nouveautes\na decouvrir", subline: "Des pieces qui renouvellent la collection.", badge: "Nouveau", accent: "#2563eb" },
  { id: "nature", name: "Inspiration naturelle", family: "inspiration", format: "paysage", tone: "forest", headline: "Inspirations pour\nun interieur naturel", subline: "Textures, fibres et chaleur mate.", badge: "Nature", accent: "#7cb342" },
  { id: "prix-fort", name: "Prix fort", family: "promotion", format: "portrait", tone: "flash", headline: "1290 F", subline: "Au lieu de 1690 F", badge: "Prix fort", accent: "#ef7b3a" },
  { id: "editorial", name: "Lookbook editorial", family: "saisonnier", format: "paysage", tone: "ink", headline: "L'art de se sentir\nbien chez soi.", subline: "Une mise en page plus premium.", badge: "Editorial", accent: "#111111" },
  { id: "tout-maison", name: "Tout pour la maison", family: "promotion", format: "carre", tone: "forest", headline: "Tout pour la maison", subline: "Les meilleures affaires du moment.", badge: "Top ventes", accent: "#00a4a4" },
];

const CONCEPT_SECTIONS = {
  concepts: MODEL_LIBRARY,
  layouts: [
    { id: "grid-focus", name: "Grid focus", family: "layout", format: "carre", tone: "warm", headline: "Hero + details", subline: "Une composition avec accroche forte.", badge: "Layout", accent: "#2563eb" },
    { id: "split-hero", name: "Split hero", family: "layout", format: "paysage", tone: "forest", headline: "Texte / produit", subline: "Deux zones de lecture tres claires.", badge: "Layout", accent: "#0f6a79" },
    { id: "badge-impact", name: "Badge impact", family: "layout", format: "portrait", tone: "flash", headline: "Remise prioritaire", subline: "Le badge prix devient la priorite.", badge: "Layout", accent: "#ef7b3a" },
  ],
  elements: [
    { id: "badge-remise", name: "Badge remise", family: "element", format: "carre", tone: "flash", headline: "Badge remise", subline: "Pastille ronde ou sticker angle.", badge: "-30%", accent: "#f6b000" },
    { id: "logo-signature", name: "Signature Maison", family: "element", format: "carre", tone: "ink", headline: "Maison.", subline: "Bloc logo / signature editorial.", badge: "Logo", accent: "#111111" },
    { id: "claim-block", name: "Bloc claim", family: "element", format: "carre", tone: "warm", headline: "Bien chez vous", subline: "Bloc typographique sur fond clair.", badge: "Texte", accent: "#6a43b0" },
  ],
};

const TONE_CLASSES = {
  warm: "from-[#f5e2ce] via-[#fbf3eb] to-[#ede1d2]",
  forest: "from-[#0f6a79] via-[#1a8899] to-[#dfeee6]",
  sand: "from-[#ead6ba] via-[#f7efe4] to-[#d8c1a0]",
  flash: "from-[#ffb280] via-[#fff1e2] to-[#f08d56]",
  ink: "from-[#d8dde8] via-[#f4f6fb] to-[#cfd8e6]",
};

const BRAND_SECTIONS = [
  { key: "logos", label: "Logos" },
  { key: "palette", label: "Palette" },
  { key: "typography", label: "Typographies" },
  { key: "tone", label: "Ton" },
  { key: "rules", label: "Regles" },
];

function ShellPanel({ title, subtitle, action, children, padded = true }) {
  return (
    <section className="rounded-[28px] border border-slate-200/80 bg-white shadow-sm overflow-hidden">
      <div className="flex items-start justify-between gap-4 border-b border-slate-100 px-6 py-5">
        <div>
          <h3 className="text-sm font-bold text-slate-900">{title}</h3>
          {subtitle && <p className="mt-1 text-xs text-slate-500">{subtitle}</p>}
        </div>
        {action}
      </div>
      <div className={padded ? "p-6" : ""}>{children}</div>
    </section>
  );
}

function MiniSidebar({ active = "Operations" }) {
  const items = ["Tableau de bord", "Articles", "Operations", "Modeles", "Charte", "Variantes"];
  return (
    <div className="w-[92px] shrink-0 rounded-[28px] bg-[#081327] px-3 py-4 text-white">
      <div className="flex items-center gap-2 px-2">
        <div className="h-7 w-7 rounded-full border border-blue-400/50"/>
        <div className="text-[10px] font-bold leading-tight tracking-wider">PRODUCT<br/>STUDIO</div>
      </div>
      <div className="mt-6 space-y-2">
        {items.map((item) => (
          <div key={item} className={`rounded-xl px-3 py-2 text-[10px] ${active === item ? "bg-blue-600/90" : "text-slate-300 bg-white/5"}`}>
            {item}
          </div>
        ))}
      </div>
    </div>
  );
}

function ProductThumb({ product, small = false }) {
  const size = small ? "h-16 w-16 rounded-2xl" : "h-20 w-20 rounded-[24px]";
  return (
    <div className={`${size} overflow-hidden border border-slate-200 bg-slate-100 shrink-0`}>
      {product?.imageProxyUrl ? (
        <img src={product.imageProxyUrl} alt="" className="h-full w-full object-cover"/>
      ) : (
        <div className="flex h-full w-full items-center justify-center text-slate-300">
          <i className="fa-regular fa-image"/>
        </div>
      )}
    </div>
  );
}

function ModelCard({ model, active = false, actionLabel = "Utiliser", onAction }) {
  return (
    <div className={`rounded-[24px] border bg-white p-3 shadow-sm transition-all ${active ? "border-blue-400 shadow-blue-100" : "border-slate-200"}`}>
      <div className={`aspect-[1.1] rounded-[20px] border border-slate-200 bg-gradient-to-br ${TONE_CLASSES[model.tone] || TONE_CLASSES.warm} p-4 flex items-end relative overflow-hidden`}>
        <div className="absolute right-3 top-3 rounded-full bg-white/80 px-3 py-1 text-[10px] font-bold text-slate-700">{model.badge}</div>
        <div className="max-w-[160px] text-xl font-black leading-tight text-slate-950 whitespace-pre-line">{model.headline}</div>
      </div>
      <div className="flex items-center justify-between px-1 pt-3">
        <div>
          <div className="text-sm font-semibold text-slate-900">{model.name}</div>
          <div className="mt-1 text-[11px] text-slate-500">{model.family} • {model.format}</div>
        </div>
        <button type="button" onClick={onAction} className={`rounded-xl px-3 py-2 text-[11px] font-semibold ${active ? "bg-blue-600 text-white" : "border border-blue-200 bg-blue-50 text-blue-700"}`}>
          {actionLabel}
        </button>
      </div>
    </div>
  );
}

function buildVariantMetrics(baseModel, index) {
  const tuning = [
    { title: "Energie", readability: 96, visibility: 98 },
    { title: "Chaleureux", readability: 94, visibility: 97 },
    { title: "Minimal", readability: 97, visibility: 95 },
    { title: "Prix fort", readability: 92, visibility: 99 },
  ][index];
  return {
    ...baseModel,
    variantId: `${baseModel.id}-${tuning.title}`,
    title: tuning.title,
    readability: tuning.readability,
    visibility: tuning.visibility,
    margin: 100,
    badge: tuning.title === "Prix fort" ? "1290 F" : baseModel.badge,
    accent: tuning.title === "Prix fort" ? "#ef7b3a" : baseModel.accent,
  };
}

function StudioPreview({ product, articles, model, fields, text, elements }) {
  const title = fields.showTitle ? (text.headline || model.headline || product?.name || "Bien chez vous,\nbien chez nous.") : "";
  const subtitle = fields.showSubtitle ? (text.subline || model.subline || "L'art de se sentir bien, tous les jours.") : "";
  const badge = fields.showBadge && elements.badgeRemise ? (text.badge || model.badge) : "";
  const price = fields.showPrice && elements.pricingBlock && product?.priceSell > 0 ? money(product.priceSell) : "";
  const cta = text.cta || "Voir l'offre";
  const articleCount = Array.isArray(articles) ? articles.length : 0;

  return (
    <div className="rounded-[28px] border border-slate-200 bg-[#fbf5ef] p-4 shadow-inner">
      <div className={`aspect-[1.12] rounded-[24px] border border-dashed border-blue-300 bg-gradient-to-br ${TONE_CLASSES[model.tone] || TONE_CLASSES.warm} p-6 flex`}>
        <div className={`w-[58%] rounded-[24px] ${elements.claimBlock ? "border-2 border-blue-400" : "border border-white/20"} bg-white/60 p-6 flex flex-col justify-between shadow-sm`}>
          <div className="space-y-3">
            {title && <div className="text-5xl font-black leading-[0.95] text-slate-950 whitespace-pre-line">{title}</div>}
            {price && <div className="text-lg font-bold text-slate-700">{price}</div>}
          </div>
          <div className="space-y-3">
            <div className="h-1 w-16 rounded" style={{ backgroundColor: model.accent || "#f6b000" }}/>
            {subtitle && <div className="max-w-[240px] text-sm text-slate-700">{subtitle}</div>}
            <div className="flex items-center gap-3">
              <div className="rounded-xl bg-slate-950 px-4 py-2 text-xs font-semibold text-white">{cta}</div>
              {articleCount > 1 && <div className="text-[11px] text-slate-500">{articleCount} articles selectionnes</div>}
            </div>
          </div>
        </div>
        <div className="relative flex-1">
          {badge && (
            <div className="absolute right-8 top-6 flex h-28 w-28 items-center justify-center rounded-full text-center text-slate-950 shadow-lg" style={{ backgroundColor: model.accent || "#f6b000" }}>
              <div>
                <div className="text-[11px] font-bold uppercase">{model.title || "Studio"}</div>
                <div className="text-3xl font-black">{badge}</div>
              </div>
            </div>
          )}
          {fields.showImage && (
            <div className="absolute bottom-8 right-8 h-56 w-44 rounded-[36px] bg-gradient-to-br from-[#0f6a79] to-[#163e52] shadow-2xl overflow-hidden">
              {product?.imageProxyUrl && <img src={product.imageProxyUrl} alt="" className="h-full w-full object-cover"/>}
            </div>
          )}
          {elements.plantDecor && <div className="absolute bottom-10 left-10 h-16 w-10 rounded-t-full bg-emerald-700/25"/>}
          {fields.showLogo && elements.logoSignature && <div className="absolute bottom-2 left-8 text-2xl font-black text-slate-950">Maison.</div>}
          {elements.legalNote && <div className="absolute bottom-4 right-4 text-[10px] text-slate-600">*voir conditions en magasin</div>}
        </div>
      </div>
    </div>
  );
}

export function OperationsStudioV21({ data, studioState, onStudioStateChange, onOpenVariants }) {
  const [libraryTab, setLibraryTab] = useState(studioState.selectedConceptTab || "concepts");
  const products = useMemo(() => data.products.filter((item) => item.name).slice(0, 120), [data.products]);
  const product = products.find((item) => item.ref === studioState.selectedProductRef) || products[0] || null;
  const selectedArticles = products.filter((item) => (studioState.selectedArticleRefs || []).includes(item.ref));
  const activeCollection = CONCEPT_SECTIONS[libraryTab] || [];
  const selectedModel = activeCollection.find((item) => item.id === studioState.selectedModelId)
    || MODEL_LIBRARY.find((item) => item.id === studioState.selectedModelId)
    || activeCollection[0]
    || MODEL_LIBRARY[0];

  const fields = studioState.fields || {
    showImage: true,
    showTitle: true,
    showPrice: true,
    showBadge: true,
    showSubtitle: true,
    showLogo: true,
  };
  const text = studioState.text || { headline: "", subline: "", badge: "", cta: "Voir l'offre" };
  const elements = studioState.elements || {
    badgeRemise: true,
    logoSignature: true,
    claimBlock: true,
    pricingBlock: true,
    plantDecor: false,
    legalNote: false,
  };

  const updateField = (key) => onStudioStateChange({ ...studioState, fields: { ...fields, [key]: !fields[key] } });
  const updateText = (key, value) => onStudioStateChange({ ...studioState, text: { ...text, [key]: value } });
  const updateElement = (key) => onStudioStateChange({ ...studioState, elements: { ...elements, [key]: !elements[key] } });

  const applyModel = (model) => onStudioStateChange({
    ...studioState,
    selectedModelId: model.id,
    selectedConceptTab: libraryTab,
    text: {
      ...text,
      headline: text.headline || model.headline || "",
      subline: text.subline || model.subline || "",
      badge: text.badge || model.badge || "",
    },
  });

  const toggleArticle = (ref) => {
    const next = new Set(studioState.selectedArticleRefs || []);
    if (next.has(ref)) next.delete(ref);
    else next.add(ref);
    onStudioStateChange({
      ...studioState,
      selectedArticleRefs: [...next],
      selectedProductRef: ref,
    });
  };

  const generateLabel = product && selectedModel ? `${selectedModel.name} applique a ${product.name}` : "Generation prete";

  return (
    <div className="flex-1 overflow-y-auto p-8 space-y-6">
      <header className="flex items-center justify-between">
        <div>
          <h2 className="text-2xl font-bold tracking-tight text-slate-900">Operations / Studio</h2>
          <p className="mt-1 text-xs text-slate-500">Concepts, mise en page, elements, apercu et generation des formats.</p>
        </div>
        <div className="flex items-center gap-3">
          <div className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-600">{generateLabel}</div>
          <button type="button" onClick={onOpenVariants} className="rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white shadow-sm">Generer les formats</button>
        </div>
      </header>

      <div className="grid grid-cols-1 xl:grid-cols-[320px_minmax(0,1fr)_360px] gap-6 items-start">
        <ShellPanel title="Bibliotheque de concepts" subtitle="Selectionnez un concept, une mise en page ou un element.">
          <div className="space-y-5">
            <div className="flex gap-2 text-[11px] font-semibold">
              {[["concepts", "Concepts"], ["layouts", "Mises en page"], ["elements", "Elements"]].map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    setLibraryTab(key);
                    onStudioStateChange({ ...studioState, selectedConceptTab: key });
                  }}
                  className={`rounded-xl px-3 py-2 ${libraryTab === key ? "bg-blue-50 text-blue-600" : "text-slate-500"}`}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-1 gap-3 max-h-[820px] overflow-auto pr-1">
              {activeCollection.map((item) => (
                <ModelCard
                  key={item.id}
                  model={item}
                  active={selectedModel?.id === item.id}
                  actionLabel={selectedModel?.id === item.id ? "Actif" : "Utiliser"}
                  onAction={() => applyModel(item)}
                />
              ))}
            </div>
          </div>
        </ShellPanel>

        <div className="space-y-6">
          <ShellPanel
            title="Mise en page active"
            subtitle="Le visuel evolue selon le produit, le modele, les textes et les elements."
            action={(
              <select
                value={product?.ref || ""}
                onChange={(e) => onStudioStateChange({ ...studioState, selectedProductRef: e.target.value })}
                className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700"
              >
                {products.map((item) => (
                  <option key={item.ref} value={item.ref}>{item.ref} • {item.name}</option>
                ))}
              </select>
            )}
          >
            <div className="space-y-4">
              <StudioPreview product={product} articles={selectedArticles} model={selectedModel} fields={fields} text={text} elements={elements}/>
              <div className="flex flex-wrap items-center gap-3 text-xs">
                {[["showImage", "Photo produit"], ["showTitle", "Titre"], ["showPrice", "Prix"], ["showBadge", "Badge remise"], ["showSubtitle", "Sous-titre"], ["showLogo", "Logo"]].map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => updateField(key)}
                    className={`rounded-xl px-4 py-2 font-semibold ${fields[key] ? "bg-blue-600 text-white" : "border border-slate-200 bg-white text-slate-700"}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </ShellPanel>

          <ShellPanel title="Produit cible" subtitle="Produit actuellement injecte dans la composition.">
            {product ? (
              <div className="space-y-4">
                <div className="flex items-start gap-4">
                  <ProductThumb product={product}/>
                  <div className="min-w-0">
                    <div className="text-lg font-bold text-slate-900">{product.name}</div>
                    <div className="mt-1 text-xs text-slate-500">Ref. {product.ref} • {product.family || "Sans famille"}</div>
                    <div className="mt-4 flex flex-wrap gap-2 text-xs">
                      <span className="rounded-xl bg-slate-100 px-3 py-2 font-semibold text-slate-700">{money(product.priceSell)}</span>
                      <span className="rounded-xl bg-emerald-50 px-3 py-2 font-semibold text-emerald-700">{product.stockQty} u. en stock</span>
                      <span className="rounded-xl bg-blue-50 px-3 py-2 font-semibold text-blue-700">{selectedModel?.name}</span>
                    </div>
                  </div>
                </div>
                <div>
                  <div className="mb-3 text-[11px] font-semibold uppercase tracking-[0.16em] text-slate-400">Choisir les articles</div>
                  <div className="grid grid-cols-1 gap-2 max-h-64 overflow-auto pr-1">
                    {products.slice(0, 18).map((item) => {
                      const active = (studioState.selectedArticleRefs || []).includes(item.ref);
                      return (
                        <button
                          key={item.ref}
                          type="button"
                          onClick={() => toggleArticle(item.ref)}
                          className={`flex items-center gap-3 rounded-2xl border px-3 py-3 text-left ${active ? "border-blue-300 bg-blue-50" : "border-slate-200 bg-slate-50"}`}
                        >
                          <ProductThumb product={item} small/>
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-xs font-semibold text-slate-900">{item.name}</div>
                            <div className="mt-1 text-[11px] text-slate-500">{item.ref} • {money(item.priceSell)}</div>
                          </div>
                          <i className={`fa-solid ${active ? "fa-circle-check text-blue-600" : "fa-circle text-slate-300"}`}/>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            ) : (
              <div className="text-xs text-slate-500">Aucun produit charge.</div>
            )}
          </ShellPanel>
        </div>

        <div className="space-y-6">
          <ShellPanel title="Proprietes du modele" subtitle="Reglages actifs de la composition courante.">
            <div className="space-y-5">
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-slate-400">Modele</div>
                <div className="mt-3 rounded-2xl border border-slate-200 bg-slate-50 p-4">
                  <div className="font-semibold text-slate-900">{selectedModel?.name}</div>
                  <div className="mt-1 text-xs text-slate-500">{selectedModel?.family} • {selectedModel?.format}</div>
                </div>
              </div>
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-slate-400">Edition du texte</div>
                <div className="mt-3 space-y-3">
                  <input value={text.headline} onChange={(e) => updateText("headline", e.target.value)} placeholder="Titre principal" className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-3 text-xs text-slate-800 focus:outline-none"/>
                  <textarea value={text.subline} onChange={(e) => updateText("subline", e.target.value)} placeholder="Sous-texte / descriptif" rows={3} className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-3 text-xs text-slate-800 focus:outline-none"/>
                  <div className="grid grid-cols-2 gap-3">
                    <input value={text.badge} onChange={(e) => updateText("badge", e.target.value)} placeholder="Texte badge" className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-3 text-xs text-slate-800 focus:outline-none"/>
                    <input value={text.cta} onChange={(e) => updateText("cta", e.target.value)} placeholder="Bouton CTA" className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-3 text-xs text-slate-800 focus:outline-none"/>
                  </div>
                </div>
              </div>
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-slate-400">Elements</div>
                <div className="mt-3 grid grid-cols-1 gap-2 text-xs text-slate-700">
                  {[
                    ["badgeRemise", "Badge remise"],
                    ["logoSignature", "Signature logo"],
                    ["claimBlock", "Bloc claim"],
                    ["pricingBlock", "Bloc prix"],
                    ["plantDecor", "Decor ambiance"],
                    ["legalNote", "Mention legale"],
                  ].map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => updateElement(key)}
                      className={`flex items-center justify-between rounded-xl border px-3 py-3 ${elements[key] ? "border-blue-200 bg-blue-50 text-blue-700" : "border-slate-200 bg-slate-50 text-slate-700"}`}
                    >
                      <span>{label}</span>
                      <i className={`fa-solid ${elements[key] ? "fa-toggle-on" : "fa-toggle-off"}`}/>
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-slate-400">Champs dynamiques</div>
                <div className="mt-3 space-y-2 text-xs text-slate-700">
                  {[["Photo produit", "showImage"], ["Titre", "showTitle"], ["Prix", "showPrice"], ["Remise", "showBadge"], ["Sous-titre", "showSubtitle"], ["Logo", "showLogo"]].map(([label, key]) => (
                    <button key={label} type="button" onClick={() => updateField(key)} className={`flex w-full items-center justify-between rounded-xl border px-3 py-3 ${fields[key] ? "border-blue-200 bg-blue-50 text-blue-700" : "border-slate-200 bg-slate-50 text-slate-700"}`}>
                      <span>{label}</span>
                      <i className={`fa-solid ${fields[key] ? "fa-toggle-on" : "fa-toggle-off"}`}/>
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-slate-400">Regles de marque</div>
                <div className="mt-3 space-y-2 text-xs">
                  {["Couleurs conformes", "Typographies conformes", "Logo protege"].map((item) => (
                    <div key={item} className="flex items-center gap-2 rounded-xl bg-emerald-50 px-3 py-3 text-emerald-700">
                      <i className="fa-solid fa-circle-check"/>
                      <span>{item}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </ShellPanel>

          <ShellPanel title="Generation" subtitle="Validez puis comparez les variantes creatives.">
            <div className="space-y-3">
              <button
                type="button"
                onClick={() => onStudioStateChange({ ...studioState, savedModelIds: [...new Set([...(studioState.savedModelIds || []), selectedModel?.id].filter(Boolean))] })}
                className="w-full rounded-2xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm font-semibold text-blue-700"
              >
                Enregistrer comme modele
              </button>
              <button type="button" onClick={onOpenVariants} className="w-full rounded-2xl bg-blue-600 px-4 py-3 text-sm font-semibold text-white shadow-sm">
                Appliquer puis ouvrir les variantes
              </button>
            </div>
          </ShellPanel>
        </div>
      </div>
    </div>
  );
}

export function BrandStudioV21() {
  const [section, setSection] = useState("logos");
  const palette = ["#111111", "#FFB400", "#FF6B6B", "#00A4A4", "#E6308D", "#2563EB", "#7CB342", "#6A43B0", "#FFFFFF"];

  return (
    <div className="flex-1 overflow-y-auto p-8 space-y-6">
      <header>
        <h2 className="text-2xl font-bold tracking-tight text-slate-900">Charte de marque</h2>
        <p className="mt-1 text-xs text-slate-500">Logos, palette, typographies, ton et regles d'utilisation.</p>
      </header>

      <div className="grid grid-cols-1 xl:grid-cols-[92px_minmax(0,1fr)] gap-6">
        <MiniSidebar active="Charte"/>
        <div className="space-y-6">
          <div className="flex flex-wrap gap-2">
            {BRAND_SECTIONS.map((item) => (
              <button key={item.key} type="button" onClick={() => setSection(item.key)} className={`rounded-xl px-4 py-2 text-xs font-semibold ${section === item.key ? "bg-blue-600 text-white" : "border border-slate-200 bg-white text-slate-600"}`}>
                {item.label}
              </button>
            ))}
          </div>

          {(section === "logos" || section === "palette") && (
            <ShellPanel title="Identite principale" subtitle="Elements pivots de la marque House / Maison.">
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="rounded-2xl border border-slate-200 bg-slate-50 p-5">
                  <div className="text-[11px] uppercase tracking-[0.16em] text-slate-400">Logo principal</div>
                  <div className="mt-4 text-5xl font-black text-slate-950">Maison<span className="text-amber-400">.</span></div>
                </div>
                <div className="rounded-2xl border border-slate-200 bg-slate-50 p-5">
                  <div className="text-[11px] uppercase tracking-[0.16em] text-slate-400">Logo secondaire</div>
                  <div className="mt-4 text-4xl font-black text-slate-950">M.</div>
                </div>
              </div>
            </ShellPanel>
          )}

          {(section === "palette" || section === "typography") && (
            <ShellPanel title="Palette et typographies" subtitle="Couleurs, typos d'accroche et textes de soutien.">
              <div className="space-y-6">
                <div className="grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-9 gap-3">
                  {palette.map((color) => (
                    <button key={color} type="button" className="space-y-2 text-left">
                      <div className="h-16 w-full rounded-2xl border border-slate-200 shadow-sm" style={{ backgroundColor: color }}/>
                      <div className="text-[10px] font-mono text-slate-500">{color}</div>
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="rounded-2xl border border-slate-200 bg-slate-50 p-5">
                    <div className="text-[11px] uppercase tracking-[0.16em] text-slate-400">Typographie titre</div>
                    <div className="mt-3 text-3xl font-black text-slate-950">Futura</div>
                    <div className="mt-2 text-xs text-slate-500">Titres et accroches</div>
                  </div>
                  <div className="rounded-2xl border border-slate-200 bg-slate-50 p-5">
                    <div className="text-[11px] uppercase tracking-[0.16em] text-slate-400">Typographie texte</div>
                    <div className="mt-3 text-3xl font-serif text-slate-950">Lubalin</div>
                    <div className="mt-2 text-xs text-slate-500">Textes et sous-titres</div>
                  </div>
                </div>
              </div>
            </ShellPanel>
          )}

          {(section === "tone" || section === "rules") && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <ShellPanel title="Ton de communication" subtitle="Territoires de message a conserver.">
                <div className="grid grid-cols-1 gap-3">
                  {[
                    ["Chaleureux et rassurant", "Un contenu qui parle au quotidien."],
                    ["Pratique et accessible", "Des offres claires et utiles."],
                    ["Inspirant et positif", "Des idees pour la maison et la vie."],
                  ].map(([title, body]) => (
                    <button key={title} type="button" className="rounded-2xl border border-slate-200 bg-slate-50 p-4 text-left">
                      <div className="font-semibold text-slate-900">{title}</div>
                      <div className="mt-1 text-xs text-slate-500">{body}</div>
                    </button>
                  ))}
                </div>
              </ShellPanel>

              <ShellPanel title="Regles d'utilisation" subtitle="Verifications rapides avant publication.">
                <div className="space-y-3 text-xs text-slate-600">
                  {["Respecter les contrastes de lecture", "Utiliser la palette validee", "Conserver le point jaune sur la signature", "Limiter les textes longs sur les visuels promo"].map((item) => (
                    <div key={item} className="flex items-center gap-2 rounded-xl bg-emerald-50 px-4 py-3 text-emerald-700">
                      <i className="fa-solid fa-circle-check"/>
                      <span>{item}</span>
                    </div>
                  ))}
                </div>
              </ShellPanel>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function ModelsStudioV21({ studioState, onUseModel, onOpenOperations }) {
  const [familyFilter, setFamilyFilter] = useState("all");
  const [formatFilter, setFormatFilter] = useState("all");
  const [search, setSearch] = useState("");

  const filteredModels = useMemo(() => MODEL_LIBRARY.filter((item) => {
    if (familyFilter !== "all" && item.family !== familyFilter) return false;
    if (formatFilter !== "all" && item.format !== formatFilter) return false;
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return item.name.toLowerCase().includes(q) || item.headline.toLowerCase().includes(q);
  }), [familyFilter, formatFilter, search]);

  const savedSet = new Set(studioState.savedModelIds || []);

  return (
    <div className="flex-1 overflow-y-auto p-8 space-y-6">
      <header className="flex items-center justify-between">
        <div>
          <h2 className="text-2xl font-bold tracking-tight text-slate-900">Bibliotheque de modeles</h2>
          <p className="mt-1 text-xs text-slate-500">Bibliotheque filtrable, apercus et usage rapide.</p>
        </div>
        <button type="button" className="rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white shadow-sm">Creer un modele</button>
      </header>

      <ShellPanel title="Catalogue de modeles" subtitle="Choisissez un modele puis ouvrez le studio d'operations.">
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            {[["all", "Tous"], ["promotion", "Promotion"], ["nouveaute", "Nouveaute"], ["inspiration", "Inspiration"], ["saisonnier", "Saisonnier"]].map(([key, label]) => (
              <button key={key} type="button" onClick={() => setFamilyFilter(key)} className={`rounded-xl px-3 py-2 text-xs font-semibold ${familyFilter === key ? "bg-blue-600 text-white" : "border border-slate-200 bg-white text-slate-600"}`}>
                {label}
              </button>
            ))}
            {[["all", "Tous formats"], ["carre", "Carre"], ["portrait", "Portrait"], ["paysage", "Paysage"]].map(([key, label]) => (
              <button key={key} type="button" onClick={() => setFormatFilter(key)} className={`rounded-xl px-3 py-2 text-xs font-semibold ${formatFilter === key ? "bg-slate-900 text-white" : "border border-slate-200 bg-white text-slate-600"}`}>
                {label}
              </button>
            ))}
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Rechercher un modele..."
              className="ml-auto min-w-[220px] rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700 focus:outline-none"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            {filteredModels.map((model) => (
              <div key={model.id} className="space-y-2">
                <ModelCard
                  model={model}
                  active={studioState.selectedModelId === model.id}
                  onAction={() => {
                    onUseModel(model);
                    onOpenOperations();
                  }}
                />
                {savedSet.has(model.id) && (
                  <div className="rounded-xl bg-emerald-50 px-3 py-2 text-[11px] font-semibold text-emerald-700">
                    Modele enregistre dans la session
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      </ShellPanel>
    </div>
  );
}

export function VariantsStudioV21({ data, studioState, onPickVariant }) {
  const product = data.products.find((item) => item.ref === studioState.selectedProductRef) || data.products[0] || null;
  const model = MODEL_LIBRARY.find((item) => item.id === studioState.selectedModelId) || MODEL_LIBRARY[0];
  const variants = useMemo(() => Array.from({ length: 4 }, (_, index) => buildVariantMetrics(model, index)), [model]);

  return (
    <div className="flex-1 overflow-y-auto p-8 space-y-6">
      <header className="flex items-center justify-between">
        <div>
          <h2 className="text-2xl font-bold tracking-tight text-slate-900">Variantes creatives</h2>
          <p className="mt-1 text-xs text-slate-500">Comparaison cote a cote avec indicateurs et choix de variante.</p>
        </div>
        <div className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-2 text-xs font-semibold text-blue-700">
          {model.name} • {product?.ref || "Aucun produit"}
        </div>
      </header>

      <div className="grid grid-cols-1 xl:grid-cols-[92px_minmax(0,1fr)] gap-6">
        <MiniSidebar active="Variantes"/>
        <ShellPanel title="Comparatif des variantes" subtitle={product ? `Produit : ${product.name}` : "Produit de reference"} padded={false}>
          <div className="border-b border-slate-100 px-6 py-4 text-xs text-slate-500">
            Campagne : Rentree 2026 • Modele : {model.name}
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-2 2xl:grid-cols-4 gap-4 p-6">
            {variants.map((variant) => (
              <div key={variant.variantId} className={`rounded-[24px] border bg-white p-3 shadow-sm ${studioState.selectedVariantId === variant.variantId ? "border-blue-400 shadow-blue-100" : "border-slate-200"}`}>
                <div className={`aspect-[0.8] rounded-[20px] bg-gradient-to-br ${TONE_CLASSES[variant.tone] || TONE_CLASSES.warm} p-4 text-white relative overflow-hidden`}>
                  <div className="absolute right-3 top-3 rounded-full bg-black/75 px-3 py-2 text-sm font-black">{variant.badge}</div>
                  <div className="flex h-full flex-col justify-between">
                    <div className="text-xs font-semibold">{variant.title}</div>
                    <div className="max-w-[160px] text-3xl font-black leading-tight whitespace-pre-line">{variant.headline}</div>
                    <div className="text-2xl font-black">Maison.</div>
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-2 px-1 py-4 text-center text-[11px]">
                  <div className="rounded-xl bg-slate-50 px-2 py-2"><div className="text-slate-400">Marge</div><div className="mt-1 font-bold text-slate-900">{variant.margin}%</div></div>
                  <div className="rounded-xl bg-slate-50 px-2 py-2"><div className="text-slate-400">Lisible</div><div className="mt-1 font-bold text-slate-900">{variant.readability}%</div></div>
                  <div className="rounded-xl bg-slate-50 px-2 py-2"><div className="text-slate-400">Visible</div><div className="mt-1 font-bold text-slate-900">{variant.visibility}%</div></div>
                </div>
                <button
                  type="button"
                  onClick={() => onPickVariant(variant.variantId)}
                  className={`w-full rounded-xl px-4 py-3 text-sm font-semibold ${studioState.selectedVariantId === variant.variantId ? "bg-blue-600 text-white" : "border border-blue-200 bg-blue-50 text-blue-700"}`}
                >
                  {studioState.selectedVariantId === variant.variantId ? "Variante choisie" : "Choisir cette variante"}
                </button>
              </div>
            ))}
          </div>
        </ShellPanel>
      </div>
    </div>
  );
}
