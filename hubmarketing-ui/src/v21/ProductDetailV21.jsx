import { useEffect, useMemo, useState } from "react";
import { money } from "./useV21Data.js";
import { API_BASE, fetchJson, postJson } from "./api.js";

const TABS = [
  { key: "synthese", label: "Synthese" },
  { key: "donnees", label: "Donnees" },
  { key: "medias", label: "Medias" },
  { key: "historique", label: "Historique" },
];

const COLOR_ALIASES = new Map([
  ["BEIGE", ["BE"]],
  ["BLANC", ["BL"]],
  ["CARAMEL", ["CA"]],
  ["CHOCOLAT", ["CH"]],
  ["MASTIC", ["MA"]],
  ["PRUNE", ["PR"]],
  ["ROSE", ["RO"]],
  ["BLEU CIEL", ["BC", "CI", "PI"]],
  ["BLEU GRIS", ["BG", "GR"]],
  ["BLEU INDIGO", ["BI", "IN", "PI"]],
  ["GRIS CLAIR", ["GC", "GR"]],
  ["GRIS FONCE", ["GF", "GR"]],
  ["GRIS CARREAUX", ["GC", "GR"]],
  ["VERT EMERAUDE", ["VE"]],
  ["VERT MATCHA", ["VM", "VE"]],
]);

const normalizeKey = (value = "") => String(value || "").trim().toUpperCase();

const normalizeTextKey = (value = "") => (
  String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Z0-9]+/gi, " ")
    .trim()
    .toUpperCase()
);

function buildColorCandidates(label = "") {
  const normalized = normalizeTextKey(label);
  if (!normalized) return [];
  const words = normalized.split(/\s+/).filter(Boolean);
  const compact = words.join("");
  return [...new Set([
    normalized,
    compact,
    compact.slice(0, 2),
    words.map((word) => word.slice(0, 2)).join(""),
    ...words.map((word) => word.slice(0, 2)),
    ...(COLOR_ALIASES.get(normalized) || []),
  ].filter(Boolean))];
}

function resolveColorStock(variation, colors = []) {
  const baseRef = normalizeKey(variation.baseRef || "");
  if (!baseRef || !colors.length) return null;
  const suffix = normalizeKey(variation.ref).slice(baseRef.length).replace(/^[-_\s]+/, "");
  const byCandidate = new Map();
  for (const color of colors) {
    for (const candidate of buildColorCandidates(color.colorLabel || "")) {
      if (!byCandidate.has(candidate)) byCandidate.set(candidate, color);
    }
  }
  for (const candidate of buildColorCandidates(variation.label || "")) {
    if (byCandidate.has(candidate)) return byCandidate.get(candidate);
  }
  return suffix && byCandidate.has(suffix) ? byCandidate.get(suffix) : null;
}

function MetricCard({ label, value, hint, tone = "light" }) {
  const tones = {
    light: "bg-white border-slate-200 text-slate-900",
    dark: "bg-white/10 border-white/10 text-white",
  };

  return (
    <div className={`rounded-2xl border px-4 py-4 shadow-sm ${tones[tone]}`}>
      <div className={`text-[11px] uppercase tracking-[0.18em] ${tone === "dark" ? "text-slate-300" : "text-slate-400"}`}>{label}</div>
      <div className="mt-2 text-lg font-bold tabular-nums">{value}</div>
      {hint && <div className={`mt-1 text-[11px] ${tone === "dark" ? "text-slate-300" : "text-slate-500"}`}>{hint}</div>}
    </div>
  );
}

function StatusPill({ children, tone = "slate" }) {
  const tones = {
    slate: "bg-white/10 text-white border-white/10",
    blue: "bg-blue-50 text-blue-700 border-blue-200",
    emerald: "bg-emerald-50 text-emerald-700 border-emerald-200",
    amber: "bg-amber-50 text-amber-700 border-amber-200",
    rose: "bg-rose-50 text-rose-700 border-rose-200",
  };

  return (
    <span className={`inline-flex items-center gap-2 rounded-xl border px-3 py-1.5 text-xs font-semibold ${tones[tone]}`}>
      {children}
    </span>
  );
}

function ScoreCard({ score }) {
  const tone = score >= 85 ? "emerald" : score >= 60 ? "amber" : "rose";
  const label = score >= 85 ? "Fiche complete" : score >= 60 ? "A renforcer" : "A corriger";
  return (
    <div className="rounded-[24px] border border-white/10 bg-white/10 p-5 text-white">
      <div className="text-[11px] uppercase tracking-[0.18em] text-slate-300">Qualite des donnees</div>
      <div className="mt-3 flex items-end justify-between gap-4">
        <div>
          <div className="text-4xl font-bold leading-none">{score}%</div>
          <div className="mt-2 text-sm text-slate-300">{label}</div>
        </div>
        <StatusPill tone={tone}>{label}</StatusPill>
      </div>
    </div>
  );
}

function Panel({ title, subtitle, action, children, padded = true }) {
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

export default function ProductDetailV21({ product, data, onBack }) {
  const [tab, setTab] = useState("synthese");
  const [gallery, setGallery] = useState([]);
  const [descriptionState, setDescriptionState] = useState({ loading: false, hasDescription: null });
  const [activeImage, setActiveImage] = useState(null);
  const [displayVariations, setDisplayVariations] = useState(Array.isArray(product.variations) ? product.variations : []);
  const [designation, setDesignation] = useState(product.webName || product.name || "");
  const [savingName, setSavingName] = useState(false);
  const [togglingWeb, setTogglingWeb] = useState(false);
  const [message, setMessage] = useState(null);

  useEffect(() => {
    const initialImage = product.imageProxyUrl || (product.webId ? `${API_BASE}/prestashop/product-cover/${product.webId}` : null);
    setTab("synthese");
    setDesignation(product.webName || product.name || "");
    setMessage(null);
    setGallery([]);
    setActiveImage(initialImage);
    setDisplayVariations(Array.isArray(product.variations) ? product.variations : []);
    setDescriptionState({ loading: !!product.webId, hasDescription: null });

    if (!product.webId) return undefined;
    let cancelled = false;

    fetchJson(`/prestashop/product-gallery/${product.webId}`, { rows: [] }).then((res) => {
      if (cancelled) return;
      const rows = (res.rows || []).map((r) => ({ id: r.id, src: `${API_BASE}/prestashop/image/${product.webId}/${r.id}` }));
      setGallery(rows);
      if (rows.length > 0) setActiveImage((cur) => cur || rows[0].src);
    });

    fetchJson(`/prestashop/product-text?productId=${product.webId}`, null).then((res) => {
      if (cancelled) return;
      const text = String(res?.description || res?.descriptionShort || "").replace(/<[^>]*>/g, "").trim();
      setDescriptionState({ loading: false, hasDescription: text.length > 20 });
    });

    return () => { cancelled = true; };
  }, [product.ref, product.webId, product.webImageId, product.webName, product.name, product.imageProxyUrl]);

  useEffect(() => {
    const variations = Array.isArray(product.variations) ? product.variations : [];
    setDisplayVariations(variations);
    const refs = [...new Set(
      variations
        .map((variation) => normalizeKey(variation.baseRef || ""))
        .filter(Boolean),
    )];
    if (!refs.length) return undefined;

    let cancelled = false;
    fetchJson(`/sage/article-colors?refs=${encodeURIComponent(refs.join(","))}`, { byRef: {} }).then((res) => {
      if (cancelled) return;
      const next = variations.map((variation) => {
        if (Number(variation.stockQty || 0) > 0 || !variation.baseRef) return variation;
        const color = resolveColorStock(variation, res?.byRef?.[variation.baseRef] || []);
        if (!color) return variation;
        return {
          ...variation,
          stockQty: Number(color.qty || 0),
          stockValue: Number(color.value || 0),
          label: variation.label || color.colorLabel || variation.ref,
        };
      });
      setDisplayVariations(next);
    });

    return () => { cancelled = true; };
  }, [product.ref, product.variations]);

  const toggleWeb = async () => {
    if (!product.webId || togglingWeb) return;
    setTogglingWeb(true);
    setMessage(null);
    try {
      const next = !product.webActive;
      await postJson("/prestashop/update-publication", { productId: product.webId, publish: next });
      data.patchProduct(product.ref, { webActive: next });
      setMessage({ type: "ok", text: next ? "Produit publie sur le web." : "Produit depublie du web." });
    } catch (error) {
      setMessage({ type: "error", text: error?.message || "Echec de la publication." });
    } finally {
      setTogglingWeb(false);
    }
  };

  const saveDesignation = async () => {
    if (!product.webId || savingName) return;
    const name = designation.trim();
    if (!name || name === product.webName) return;
    setSavingName(true);
    setMessage(null);
    try {
      await postJson("/prestashop/update-designation", { productId: product.webId, designation: name });
      data.patchProduct(product.ref, { webName: name });
      setMessage({ type: "ok", text: "Designation web mise a jour." });
    } catch (error) {
      setMessage({ type: "error", text: error?.message || "Echec de la mise a jour." });
    } finally {
      setSavingName(false);
    }
  };

  const priceMismatch = product.webLinked && product.webPrice > 0 && product.priceSell > 0
    && Math.abs(product.webPrice - product.priceSell) / product.priceSell > 0.01;

  const fields = useMemo(() => ([
    { label: "Reference", sageOk: true, webOk: product.webLinked },
    { label: "Designation", sageOk: !!product.name, webOk: product.webLinked && !!product.webName },
    {
      label: "Prix",
      sageOk: product.priceSell > 0,
      webOk: product.webLinked && product.webPrice > 0 && !priceMismatch,
      webHint: priceMismatch ? `ecart vs ${money(product.priceSell)}` : null,
    },
    { label: "Stock", sageOk: true, webOk: product.webLinked },
    { label: "Categorie", sageOk: !!product.family, webOk: product.webLinked && !!product.webCategoryName },
    {
      label: "Description",
      sageOk: !!product.name,
      webOk: product.webLinked ? descriptionState.hasDescription === true : false,
      webHint: descriptionState.loading ? "verification..." : null,
    },
  ]), [product, priceMismatch, descriptionState]);

  const webGaps = fields.filter((f) => !f.webOk && !descriptionState.loading).map((f) => f.label);
  const loadedAtLabel = data.loadedAt
    ? `Charge a ${data.loadedAt.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}`
    : "";

  const stockState = product.stockQty <= 0
    ? { text: "Rupture", tone: "rose" }
    : product.stockMin > 0 && product.stockQty <= product.stockMin
      ? { text: "Stock faible", tone: "amber" }
      : { text: "En stock", tone: "emerald" };

  const variations = Array.isArray(displayVariations) ? displayVariations : [];

  return (
    <div className="flex-1 overflow-y-auto p-8 space-y-6">
      <header className="rounded-[32px] bg-gradient-to-br from-[#081327] via-[#10203d] to-[#17386f] text-white shadow-[0_24px_60px_rgba(10,22,50,0.18)] overflow-hidden">
        <div className="border-b border-white/10 px-6 py-4">
          <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={onBack}
                className="w-10 h-10 rounded-xl border border-white/10 bg-white/5 hover:bg-white/10 text-white flex items-center justify-center transition-all"
                aria-label="Retour au catalogue"
              >
                <i className="fa-solid fa-arrow-left text-xs"/>
              </button>
              <div>
                <div className="flex items-center gap-2 text-[11px] font-medium text-blue-100/70">
                  <button type="button" onClick={onBack} className="hover:text-white">Articles</button>
                  <i className="fa-solid fa-chevron-right text-[9px]"/>
                  <span>{product.ref}</span>
                </div>
                <h2 className="mt-2 text-3xl font-bold tracking-tight">{product.name || product.ref}</h2>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <StatusPill tone="slate">{product.ref}</StatusPill>
              <StatusPill tone="slate">{product.webLinked ? "PrestaShop lie" : "Non lie"}</StatusPill>
              <StatusPill tone={stockState.tone}>{stockState.text}</StatusPill>
              {product.webLinked && (
                <button
                  type="button"
                  onClick={toggleWeb}
                  disabled={togglingWeb}
                  className="rounded-xl bg-white px-4 py-2 text-xs font-semibold text-slate-900 shadow-sm transition-all hover:bg-slate-100 disabled:opacity-60"
                >
                  {togglingWeb ? "..." : product.webActive ? "Depublier" : "Publier"}
                </button>
              )}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-[1.2fr_0.8fr] gap-6 px-6 py-6">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <MetricCard label="Prix vente" value={product.priceSell > 0 ? money(product.priceSell) : "—"} hint={product.webPrice > 0 ? `Web ${money(product.webPrice)}` : "Prix web absent"} tone="dark"/>
            <MetricCard label="Prix achat" value={product.priceBuy > 0 ? money(product.priceBuy) : "—"} hint="Base Sage" tone="dark"/>
            <MetricCard label="Stock" value={`${product.stockQty} u.`} hint={product.stockMin > 0 ? `Mini ${product.stockMin}` : "Sans seuil"} tone="dark"/>
            <MetricCard label="Valeur stock" value={money(product.stockValue)} hint={loadedAtLabel || "Synchronisation"} tone="dark"/>
          </div>
          <ScoreCard score={product.completeness}/>
        </div>
      </header>

      <div className="grid grid-cols-1 xl:grid-cols-[260px_minmax(0,1fr)_340px] gap-6 items-start">
        <Panel title="Apercu produit" subtitle="Visuels et media relies a la fiche web.">
          <div className="space-y-4">
            <div className="rounded-[24px] bg-slate-50 border border-slate-200 h-[220px] overflow-hidden flex items-center justify-center">
              {activeImage ? (
                <img src={activeImage} alt="" className="w-full h-full object-cover"/>
              ) : (
                <div className="flex flex-col items-center gap-3 text-slate-300">
                  <i className="fa-regular fa-image text-5xl"/>
                  <span className="text-xs text-slate-400">Aucun visuel principal</span>
                </div>
              )}
            </div>

            {gallery.length > 1 && (
              <div className="grid grid-cols-3 gap-2">
                {gallery.slice(0, 6).map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    onClick={() => setActiveImage(g.src)}
                    className={`aspect-square rounded-2xl overflow-hidden border-2 transition-all ${
                      activeImage === g.src ? "border-blue-600 shadow-sm" : "border-slate-200 opacity-80 hover:opacity-100"
                    }`}
                  >
                    <img src={g.src} alt="" className="w-full h-full object-cover"/>
                  </button>
                ))}
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <MetricCard label="Categorie Sage" value={product.family || "—"} hint={product.webCategoryName || "Categorie web absente"}/>
              <MetricCard label="Code-barres" value={product.barcode || "—"} hint="Reference logistique"/>
            </div>
          </div>
        </Panel>

        <div className="space-y-6 min-w-0">
          <Panel
            title="Edition rapide"
            subtitle="Nom web, coherence catalogue et controle des sources."
            action={product.webLinked ? (
              <button
                type="button"
                onClick={saveDesignation}
                disabled={savingName || !designation.trim() || designation.trim() === product.webName}
                className="rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-blue-700 disabled:opacity-50"
              >
                {savingName ? "Enregistrement..." : "Enregistrer"}
              </button>
            ) : null}
          >
            <div className="space-y-5">
              <div className="grid grid-cols-1 lg:grid-cols-[1fr_220px] gap-4">
                <div>
                  <label className="text-[11px] uppercase tracking-[0.16em] text-slate-400">Designation web</label>
                  <input
                    value={designation}
                    onChange={(e) => setDesignation(e.target.value)}
                    aria-label="Designation web"
                    className="mt-2 w-full min-w-0 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                  />
                </div>
                <div className="grid grid-cols-1 gap-3">
                  <MetricCard label="Poids" value={product.weight > 0 ? `${product.weight} kg` : "—"} hint="Logistique"/>
                  <MetricCard label="Publication" value={product.webActive ? "Active" : "Inactive"} hint={product.sagePublished ? "Publie cote Sage" : "Non publie cote Sage"}/>
                </div>
              </div>

              <div className="rounded-2xl border border-slate-200 overflow-hidden">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 uppercase tracking-[0.16em] text-[10px]">
                      <th className="py-3 px-4">Champ</th>
                      <th className="py-3 px-4">Sage 100</th>
                      <th className="py-3 px-4">PrestaShop</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {fields.map((f) => (
                      <tr key={f.label}>
                        <td className="py-3 px-4 font-semibold text-slate-800">{f.label}</td>
                        <td className={`py-3 px-4 ${f.sageOk ? "text-emerald-600" : "text-amber-600"}`}>
                          <i className={`fa-solid mr-2 ${f.sageOk ? "fa-circle-check" : "fa-triangle-exclamation"}`}/>
                          {f.sageOk ? "Disponible" : "A verifier"}
                        </td>
                        <td className={`py-3 px-4 ${f.webOk ? "text-emerald-600" : "text-amber-600"}`}>
                          <i className={`fa-solid mr-2 ${f.webOk ? "fa-circle-check" : "fa-triangle-exclamation"}`}/>
                          {f.webOk ? "Synchronise" : "A completer"}
                          {f.webHint && <span className="ml-2 text-[10px] text-slate-400">({f.webHint})</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {webGaps.length > 0 && (
                <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800">
                  <div className="font-semibold flex items-center gap-2">
                    <i className="fa-solid fa-triangle-exclamation"/>
                    Points a completer cote web
                  </div>
                  <div className="mt-2">{webGaps.join(", ")}</div>
                </div>
              )}
            </div>
          </Panel>

          {product.webLinked && (
            <Panel
              title="Declinaisons web"
              subtitle="References de combinaisons PrestaShop rattachees a cette fiche."
              action={(
                <span className="rounded-xl bg-slate-100 px-3 py-1 text-[11px] font-semibold text-slate-600">
                  {variations.length} variante{variations.length > 1 ? "s" : ""}
                </span>
              )}
              padded={false}
            >
              {variations.length === 0 ? (
                <div className="p-6">
                  <div className="rounded-2xl bg-slate-50 border border-slate-200 px-4 py-4 text-xs text-slate-500">
                    Aucune declinaison PrestaShop detectee pour ce produit.
                  </div>
                </div>
              ) : (
                <div className="overflow-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 z-10">
                      <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 uppercase tracking-[0.16em] text-[10px]">
                        <th className="px-4 py-3">Reference</th>
                        <th className="px-4 py-3">Libelle</th>
                        <th className="px-4 py-3 text-right">Stock</th>
                        <th className="px-4 py-3 text-right">Prix</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {variations.map((variation) => (
                        <tr key={variation.id || variation.ref} className="hover:bg-slate-50/70">
                          <td className="px-4 py-3 font-mono text-slate-700">{variation.ref || "—"}</td>
                          <td className="px-4 py-3 text-slate-700">{variation.label || variation.ref || "—"}</td>
                          <td className="px-4 py-3 text-right font-semibold text-slate-700 tabular-nums">
                            {Number.isFinite(Number(variation.stockQty)) ? variation.stockQty : "—"}
                          </td>
                          <td className="px-4 py-3 text-right font-semibold text-slate-900 tabular-nums">
                            {variation.price > 0 ? money(variation.price) : "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Panel>
          )}
        </div>

        <div className="space-y-6">
          <Panel title="Actions studio" subtitle="Actions prioritaires sur la fiche et la publication.">
            <div className="space-y-3">
              {product.webLinked && (
                <a
                  href={`https://www.house-store.com/index.php?controller=AdminProducts&id_product=${product.webId}&updateproduct`}
                  target="_blank"
                  rel="noreferrer"
                  className="flex items-center justify-between rounded-2xl border border-slate-200 bg-slate-50 px-4 py-4 text-sm font-semibold text-slate-800 hover:bg-slate-100"
                >
                  <span>Ouvrir dans PrestaShop</span>
                  <i className="fa-solid fa-arrow-up-right-from-square text-xs"/>
                </a>
              )}
              <button
                type="button"
                onClick={toggleWeb}
                disabled={!product.webId || togglingWeb}
                className="w-full rounded-2xl bg-blue-600 px-4 py-4 text-sm font-semibold text-white shadow-sm hover:bg-blue-700 disabled:opacity-50"
              >
                {togglingWeb ? "Traitement..." : product.webActive ? "Depublier la fiche" : "Publier la fiche"}
              </button>
            </div>
          </Panel>

          <Panel title="Checklist" subtitle="Points manquants ou critiques a traiter.">
            <div className="space-y-2">
              {product.missing.length > 0 ? product.missing.map((m) => (
                <div key={m} className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-3 text-xs text-slate-700">
                  <i className="fa-solid fa-circle text-[6px] text-slate-400"/>
                  <span>{m}</span>
                </div>
              )) : (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-3 text-xs text-emerald-700">
                  Aucun manque critique detecte.
                </div>
              )}
            </div>
          </Panel>

          {message && (
            <div className={`rounded-[24px] border px-4 py-4 text-xs font-medium ${
              message.type === "ok" ? "bg-emerald-50 text-emerald-700 border-emerald-200" : "bg-rose-50 text-rose-700 border-rose-200"
            }`}>
              {message.text}
            </div>
          )}
        </div>
      </div>

      <section className="rounded-[28px] border border-slate-200/80 bg-white shadow-sm overflow-hidden">
        <div className="px-6 pt-5">
          <div className="flex flex-wrap items-center gap-2 border-b border-slate-100">
            {TABS.map((t) => (
              <button
                key={t.key}
                type="button"
                onClick={() => setTab(t.key)}
                className={`px-4 py-3 text-xs font-semibold rounded-t-xl transition-all ${
                  tab === t.key
                    ? "text-blue-600 bg-blue-50 border border-blue-100 border-b-transparent"
                    : "text-slate-500 hover:text-slate-800"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        <div className="p-6">
          {tab === "synthese" && (
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
              <MetricCard label="Designation Sage" value={product.name || "—"} hint="Fiche locale"/>
              <MetricCard label="Designation web" value={product.webName || "—"} hint="Fiche PrestaShop"/>
              <MetricCard label="Categorie web" value={product.webCategoryName || "—"} hint="Taxonomie"/>
              <MetricCard label="Prix web" value={product.webPrice > 0 ? money(product.webPrice) : "—"} hint={priceMismatch ? "Prix a realigner" : "Prix coherent"}/>
            </div>
          )}

          {tab === "donnees" && (
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-3 text-xs">
              {[
                ["Reference", product.ref || "—"],
                ["Designation Sage", product.name || "—"],
                ["Designation web", product.webName || "—"],
                ["Famille Sage", product.family || "—"],
                ["Categorie web", product.webCategoryName || "—"],
                ["Prix vente Sage", product.priceSell > 0 ? money(product.priceSell) : "—"],
                ["Prix web", product.webPrice > 0 ? money(product.webPrice) : "—"],
                ["Code-barres", product.barcode || "—"],
                ["Poids", product.weight > 0 ? `${product.weight} kg` : "—"],
                ["Actif web", product.webActive ? "Oui" : "Non"],
              ].map(([label, value]) => (
                <div key={label} className="rounded-2xl border border-slate-200 bg-slate-50 px-4 py-4">
                  <div className="text-[11px] uppercase tracking-[0.14em] text-slate-400">{label}</div>
                  <div className="mt-2 font-semibold text-slate-900 tabular-nums">{value}</div>
                </div>
              ))}
            </div>
          )}

          {tab === "medias" && (
            !product.webLinked ? (
              <p className="text-xs text-slate-500">Produit non lie au web: aucune image disponible.</p>
            ) : gallery.length === 0 ? (
              <p className="text-xs text-slate-500">Aucune image sur la fiche PrestaShop.</p>
            ) : (
              <div className="grid grid-cols-3 sm:grid-cols-5 xl:grid-cols-8 gap-3">
                {gallery.map((g) => (
                  <div key={g.id} className="aspect-square rounded-xl overflow-hidden border border-slate-200 bg-slate-50">
                    <img src={g.src} alt="" className="w-full h-full object-cover"/>
                  </div>
                ))}
              </div>
            )
          )}

          {tab === "historique" && (
            <div className="rounded-2xl border border-slate-200 bg-slate-50 px-4 py-4 text-xs text-slate-500">
              L'historique detaille des modifications n'est pas encore expose dans cette version 2.1.
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
