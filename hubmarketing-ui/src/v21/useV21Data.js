import { useCallback, useEffect, useMemo, useState } from "react";
import { API_BASE, fetchJson } from "./api.js";

const CURRENCY = "XPF";

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const normalizeKey = (value = "") => String(value || "").trim().toUpperCase();

const normalizeTextKey = (value = "") => (
  String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Z0-9]+/gi, " ")
    .trim()
    .toUpperCase()
);

const colorAliases = new Map([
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

function buildColorCandidates(label = "") {
  const normalized = normalizeTextKey(label);
  if (!normalized) return [];
  const words = normalized.split(/\s+/).filter(Boolean);
  const compact = words.join("");
  const candidates = new Set([
    normalized,
    compact,
    compact.slice(0, 2),
    words.map((word) => word[0]).join("").slice(0, 2),
    ...words.map((word) => word.slice(0, 2)),
    ...(colorAliases.get(normalized) || []),
  ].filter(Boolean));
  return [...candidates];
}

function resolveBaseRef(ref, sageByRef) {
  const normalized = normalizeKey(ref);
  if (!normalized) return "";
  if (sageByRef.has(normalized)) return normalized;
  for (let len = normalized.length - 1; len >= 4; len -= 1) {
    const candidate = normalized.slice(0, len);
    if (sageByRef.has(candidate)) return candidate;
  }
  return "";
}

function resolveArticleColorEntry({ rawRef, baseRef, optionLabels, articleColors }) {
  const colors = articleColors.get(baseRef) || [];
  if (!colors.length) return null;

  const suffix = normalizeKey(rawRef).slice(baseRef.length).replace(/^[-_\s]+/, "");
  const byCandidate = new Map();
  for (const color of colors) {
    for (const candidate of buildColorCandidates(color.colorLabel || "")) {
      if (!byCandidate.has(candidate)) byCandidate.set(candidate, color);
    }
  }

  for (const label of optionLabels || []) {
    for (const candidate of buildColorCandidates(label)) {
      if (byCandidate.has(candidate)) return byCandidate.get(candidate);
    }
  }

  if (suffix && byCandidate.has(suffix)) return byCandidate.get(suffix);
  return null;
}

const buildPrestaImageProxyUrl = (productId, imageId) => {
  const pid = num(productId);
  const iid = num(imageId);
  return pid > 0 && iid > 0 ? `${API_BASE}/prestashop/image/${pid}/${iid}` : "";
};

const MOJIBAKE_MAP = [
  ["ÃƒÂ©", "Ã©"], ["ÃƒÂ¨", "Ã¨"], ["ÃƒÂª", "Ãª"], ["ÃƒÂ«", "Ã«"], ["Ãƒ ", "Ã "], ["ÃƒÂ¢", "Ã¢"],
  ["ÃƒÂ®", "Ã®"], ["ÃƒÂ¯", "Ã¯"], ["ÃƒÂ´", "Ã´"], ["ÃƒÂ¶", "Ã¶"], ["ÃƒÂ»", "Ã»"], ["ÃƒÂ¹", "Ã¹"],
  ["ÃƒÂ§", "Ã§"], ["Ãƒâ€°", "Ã‰"], ["ÃƒË†", "Ãˆ"], ["Ãƒâ‚¬", "Ã€"], ["Ãƒâ€", "Ã”"], ["Ãƒâ€¡", "Ã‡"],
  ["Ãƒâ€”", "Ã—"], ["Ã‚Â°", "Â°"], ["Ã¢â€šÂ¬", "â‚¬"], ["Ã…â€œ", "Å“"],
];

export const fixText = (value = "") => {
  let s = String(value || "");
  if (!s.includes("Ãƒ") && !s.includes("Ã‚") && !s.includes("Ã¢â€š")) return s;
  for (const [bad, good] of MOJIBAKE_MAP) s = s.split(bad).join(good);
  return s;
};

export const COMPLETENESS_FIELDS = [
  { key: "designation", label: "dÃ©signation", check: (p) => !!p.name },
  { key: "famille", label: "famille", check: (p) => !!p.family },
  { key: "prixVente", label: "prix de vente", check: (p) => p.priceSell > 0 },
  { key: "prixAchat", label: "prix d'achat", check: (p) => p.priceBuy > 0 },
  { key: "codeBarre", label: "code-barres", check: (p) => !!p.barcode },
  { key: "poids", label: "poids", check: (p) => p.weight > 0 },
  { key: "photo", label: "photo", check: (p) => p.hasPhoto },
  { key: "web", label: "publication web", check: (p) => p.webActive },
];

function computeCompleteness(product) {
  const missing = [];
  let filled = 0;
  for (const f of COMPLETENESS_FIELDS) {
    if (f.check(product)) filled += 1;
    else missing.push(f.label);
  }
  return { score: Math.round((filled / COMPLETENESS_FIELDS.length) * 100), missing };
}

export function useV21Data() {
  const [state, setState] = useState({
    loading: true,
    error: "",
    products: [],
    salesMonthly: [],
    webSalesMonthly: [],
    sageOk: false,
    prestaOk: false,
    loadedAt: null,
  });

  const load = useCallback(async () => {
    setState((prev) => ({ ...prev, loading: true, error: "" }));
    try {
      const [sageHealth, prestaHealth, sageProductsRes, sageStockRes, prestaProductsRes, prestaCombinationsRes, salesRes, webSalesRes, categoriesRes, prestaOptionValuesRes] = await Promise.all([
        fetchJson("/sage/health", { ok: false }, 10000),
        fetchJson("/prestashop/health", { ok: false }, 10000),
        fetchJson("/sage/products?limit=20000", { rows: [] }),
        fetchJson("/sage/stock?limit=20000", { rows: [] }),
        fetchJson("/prestashop/products?lite=1&limit=5000&batch=1000", { rows: [] }),
        fetchJson("/prestashop/combinations?lite=1&limit=20000&batch=1000", { rows: [] }),
        fetchJson("/sage/sales-monthly?months=24", { rows: [] }),
        fetchJson("/prestashop/sales-monthly?months=24", { rows: [] }),
        fetchJson("/prestashop/categories?lite=1&limit=5000", { rows: [] }),
        fetchJson("/prestashop/product-option-values?lite=1&limit=5000", { rows: [] }),
      ]);

      const categoryNameById = new Map();
      for (const c of categoriesRes.rows || []) {
        const id = Number(c.id);
        if (Number.isFinite(id)) categoryNameById.set(id, fixText(String(c.name || "").trim()));
      }

      const sageByRef = new Map();
      for (const row of sageProductsRes.rows || []) {
        const ref = normalizeKey(row.AR_Ref);
        if (!ref) continue;
        sageByRef.set(ref, row);
      }

      const stockByRef = new Map();
      for (const row of sageStockRes.rows || []) {
        const ref = normalizeKey(row.AR_Ref);
        if (!ref) continue;
        const agg = stockByRef.get(ref) || { qty: 0, qtyMin: 0, value: 0 };
        agg.qty += num(row.AS_QteSto);
        agg.qtyMin = Math.max(agg.qtyMin, num(row.AS_QteMini));
        agg.value += num(row.AS_MontSto);
        stockByRef.set(ref, agg);
      }

      const prestaProducts = prestaProductsRes.rows || [];
      const prestaById = new Map();
      const prestaByRef = new Map();
      const prestaVariationsByProductId = new Map();
      const optionValueNameById = new Map();

      for (const row of prestaOptionValuesRes.rows || []) {
        const id = num(row.id);
        const name = fixText(String(row.name || "").trim());
        if (id > 0 && name) optionValueNameById.set(id, name);
      }

      for (const row of prestaProducts) {
        const id = num(row.id);
        if (id > 0) prestaById.set(id, row);
        const ref = normalizeKey(row.reference);
        if (!ref) continue;
        prestaByRef.set(ref, row);
      }

      const combinationDrafts = [];

      for (const row of prestaCombinationsRes.rows || []) {
        const productId = num(row.id_product);
        if (productId <= 0) continue;

        const rawRef = String(row.reference || "").trim();
        const price = num(row.price);
        if (rawRef) {
          const normalizedRef = normalizeKey(rawRef);
          const optionValueIds = []
            .concat(row?.associations?.product_option_values?.product_option_value || [])
            .map((entry) => num(entry?.id || entry))
            .filter((id) => id > 0);
          const optionLabels = optionValueIds
            .map((id) => optionValueNameById.get(id) || "")
            .filter(Boolean);
          const baseRef = resolveBaseRef(normalizedRef, sageByRef);
          combinationDrafts.push({
            productId,
            id: num(row.id),
            rawRef,
            normalizedRef,
            price,
            optionLabels,
            baseRef,
          });
        }

        const ref = normalizeKey(rawRef);
        if (!ref || prestaByRef.has(ref)) continue;
        const parent = prestaById.get(productId) || null;
        if (parent) prestaByRef.set(ref, parent);
      }

      for (const draft of combinationDrafts) {
        const variations = prestaVariationsByProductId.get(draft.productId) || [];
        if (variations.some((item) => normalizeKey(item.ref) === draft.normalizedRef)) continue;

        const sageVariation = sageByRef.get(draft.normalizedRef) || null;
        const exactStock = stockByRef.get(draft.normalizedRef) || null;
        const variationStock = exactStock || { qty: 0, qtyMin: 0, value: 0 };

        variations.push({
          id: draft.id,
          ref: draft.rawRef,
          label: fixText(String(sageVariation?.AR_Design || "").trim()) || draft.optionLabels.join(" / ") || draft.rawRef,
          price: draft.price,
          stockQty: num(variationStock.qty),
          stockMin: num(variationStock.qtyMin),
          stockValue: num(variationStock.value),
          baseRef: draft.baseRef || "",
        });
        prestaVariationsByProductId.set(draft.productId, variations);
      }

      const products = (sageProductsRes.rows || [])
        .filter((row) => String(row.AR_Ref || "").trim())
        .map((row) => {
          const ref = String(row.AR_Ref || "").trim();
          const stock = stockByRef.get(normalizeKey(ref)) || { qty: 0, qtyMin: 0, value: 0 };
          const presta = prestaByRef.get(normalizeKey(ref)) || null;
          const webId = presta ? Number(presta.id) || null : null;
          const webImageId = presta ? Number(presta.id_default_image) || null : null;
          const imageProxyUrl = buildPrestaImageProxyUrl(webId, webImageId);
          const rawVariations = webId ? (prestaVariationsByProductId.get(webId) || []) : [];
          const variations = rawVariations.map((variation) => ({
            ...variation,
            price: variation.price > 0 ? variation.price : (presta ? num(presta.price) : 0),
          })).sort((a, b) => a.ref.localeCompare(b.ref));

          const base = {
            ref,
            name: fixText(String(row.AR_Design || "").trim()),
            family: String(row.FA_CodeFamille || "").trim(),
            priceSell: num(row.AR_PrixVen),
            priceBuy: num(row.AR_PrixAch),
            barcode: String(row.AR_CodeBarre || "").trim(),
            weight: num(row.AR_PoidsNet) || num(row.AR_PoidsBrut),
            hasPhoto: !!String(row.AR_Photo || "").trim() || !!(presta && num(presta.id_default_image)),
            sagePublished: num(row.AR_Publie) === 1,
            dormant: num(row.AR_Sommeil) === 1,
            stockQty: stock.qty,
            stockMin: stock.qtyMin,
            stockValue: stock.value,
            webLinked: !!presta,
            webActive: !!presta && String(presta.active) === "1",
            webName: presta ? fixText(String(presta.name || "")) : "",
            webId,
            webImageId,
            imageProxyUrl,
            variations,
            variationRefs: variations.map((variation) => variation.ref),
            webPrice: presta ? num(presta.price) : 0,
            webCategoryId: presta && presta.id_category_default ? Number(presta.id_category_default) || null : null,
            webCategoryName: presta && presta.id_category_default
              ? (categoryNameById.get(Number(presta.id_category_default)) || "")
              : "",
          };
          const { score, missing } = computeCompleteness(base);
          return { ...base, completeness: score, missing };
        })
        .filter((p) => !p.dormant);

      setState({
        loading: false,
        error: "",
        products,
        salesMonthly: salesRes.rows || [],
        webSalesMonthly: webSalesRes.rows || [],
        sageOk: !!sageHealth.ok,
        prestaOk: !!prestaHealth.ok,
        loadedAt: new Date(),
      });
    } catch (error) {
      setState((prev) => ({ ...prev, loading: false, error: String(error?.message || "Erreur de chargement") }));
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const patchProduct = useCallback((ref, patch) => {
    setState((prev) => ({
      ...prev,
      products: prev.products.map((p) => (p.ref === ref ? { ...p, ...patch } : p)),
    }));
  }, []);

  const kpis = useMemo(() => {
    const { products } = state;
    const total = products.length;
    const stockValue = products.reduce((sum, p) => sum + p.stockValue, 0);
    const ruptures = products.filter((p) => p.stockQty <= 0 && (p.webActive || p.stockMin > 0));
    const lowStock = products.filter((p) => p.stockMin > 0 && p.stockQty > 0 && p.stockQty <= p.stockMin);
    const toEnrich = products.filter((p) => p.completeness < 60);
    const unpublished = products.filter((p) => !p.webActive);
    const avgCompleteness = total
      ? Math.round(products.reduce((sum, p) => sum + p.completeness, 0) / total)
      : 0;
    return { total, stockValue, ruptures, lowStock, toEnrich, unpublished, avgCompleteness };
  }, [state]);

  return { ...state, kpis, reload: load, patchProduct };
}

export const money = (v) => `${Math.round(num(v)).toLocaleString("fr-FR")} ${CURRENCY}`;
