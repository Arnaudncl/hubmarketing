import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import JsBarcode from "jsbarcode";
import QRCode from "qrcode";

const API_BASE = "/api";
const SEARCH_DEBOUNCE_MS = 220;
const DEFAULT_STORE_FALLBACK = "https://www.house-store.com";
const PROMO_REFS_PAGE_SIZE = 12;
const QUEUE_PAGE_SIZE = 8;

const FORMAT_PRESETS = [
  { id: "70x206", label: "70 x 206 mm (verticale)", widthMm: 70, heightMm: 206, defaultPrinter: "Canon caisse" },
  { id: "50x80", label: "50 x 80 mm (compacte)", widthMm: 50, heightMm: 80, defaultPrinter: "Zebra 50x80" },
  {
    id: "A4",
    label: "A4 (planche 70x206)",
    widthMm: 210,
    heightMm: 297,
    labelWidthMm: 70,
    labelHeightMm: 206,
    pagePaddingMm: 8,
    gapMm: 6,
    defaultPrinter: "Canon A4",
  },
];

const PROMO_SETTINGS_KEY = 'hm_promo_label_settings_v1';
const DEFAULT_PROMO_SETTINGS = {
  brandFontSize: 1.8,
  brandWrapPadT: 4, brandWrapPadB: 3,
  bannerFontSize: 3.8, bannerPadT: 4, bannerPadB: 3,
  bodyPadT: 5, bodyPadB: 4, productTitleSize: 1.15,
  oldWrapPadT: 5, oldWrapPadB: 4, oldPriceSize: 1.85,
  priceBoxPadT: 6, priceBoxPadB: 5, mainPriceSize: 3.6,
  saveBannerPad: 3, saveBannerFontSize: 1.0,
  footerPadT: 5, footerPadB: 2, qrSize: 26,
  barcodePadB: 4,
};

const buildPromoCustomPrintCss = (s) => `
    .promo-brand-wrap{padding:${s.brandWrapPadT}mm 7mm ${s.brandWrapPadB}mm !important}
    .promo-brand{font-size:${s.brandFontSize}rem !important}
    .promo-banner{font-size:${s.bannerFontSize}rem !important;padding:${s.bannerPadT}mm 0 ${s.bannerPadB}mm !important}
    .promo-body{padding:${s.bodyPadT}mm 8mm ${s.bodyPadB}mm !important}
    .promo-old-wrap{padding:${s.oldWrapPadT}mm 8mm ${s.oldWrapPadB}mm !important}
    .promo-old-price{font-size:${s.oldPriceSize}rem !important}
    .promo-price-box{padding:${s.priceBoxPadT}mm 6mm ${s.priceBoxPadB}mm !important}
    .promo-main-price{font-size:${s.mainPriceSize}rem !important}
    .promo-save-banner{padding:${s.saveBannerPad}mm 6mm !important;font-size:${s.saveBannerFontSize}rem !important}
    .promo-footer{padding:${s.footerPadT}mm 8mm ${s.footerPadB}mm !important;grid-template-columns:1fr ${s.qrSize}mm !important}
    .promo-qr-box{width:${s.qrSize}mm !important;height:${s.qrSize}mm !important}
    .barcode-wrap.promo{padding:2mm 8mm ${s.barcodePadB}mm !important}
`;

const normalizeRef = (value = "") => String(value || "").trim().toUpperCase();
const normalizeText = (value = "") => String(value || "").trim();

const pickField = (row = {}, keys = []) => {
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(row || {}, key)) continue;
    const value = normalizeText(row?.[key]);
    if (value) return value;
  }
  return "";
};

const pickNumber = (row = {}, keys = []) => {
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(row || {}, key)) continue;
    const n = Number(row?.[key]);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return 0;
};

const formatDim = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return "";
  return Number.isInteger(n) ? `${n}` : `${n}`.replace(".", ",");
};

const formatPrice = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return "0 F";
  return `${Math.round(n).toLocaleString("fr-FR")} F`;
};

const clampPromoDiscount = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(95, Math.round(n)));
};

const computePromoPrice = (basePrice, promoDiscountPct) => {
  const base = Number(basePrice);
  const pct = clampPromoDiscount(promoDiscountPct);
  if (!Number.isFinite(base) || base <= 0 || pct <= 0) return Number.isFinite(base) ? Math.max(0, Math.round(base)) : 0;
  return Math.max(0, Math.round(base * (1 - (pct / 100))));
};

const getFormatLayout = (format = {}) => {
  const isA4 = String(format?.id || "") === "A4";
  const labelWidthMm = isA4 ? Number(format?.labelWidthMm || 70) : Number(format?.widthMm || 70);
  const labelHeightMm = isA4 ? Number(format?.labelHeightMm || 206) : Number(format?.heightMm || 206);
  const sheetWidthMm = Number(format?.widthMm || labelWidthMm || 70);
  const sheetHeightMm = Number(format?.heightMm || labelHeightMm || 206);
  const pagePaddingMm = isA4 ? Number(format?.pagePaddingMm || 8) : 6;
  const gapMm = isA4 ? Number(format?.gapMm || 6) : 0;
  const columns = isA4
    ? Math.max(1, Math.floor(((sheetWidthMm - (pagePaddingMm * 2)) + gapMm) / (labelWidthMm + gapMm)))
    : 1;
  const rows = isA4
    ? Math.max(1, Math.floor(((sheetHeightMm - (pagePaddingMm * 2)) + gapMm) / (labelHeightMm + gapMm)))
    : 1;
  return {
    isA4,
    labelWidthMm,
    labelHeightMm,
    sheetWidthMm,
    sheetHeightMm,
    pagePaddingMm,
    gapMm,
    columns,
    rows,
    labelsPerPage: Math.max(1, columns * rows),
  };
};

const buildFallbackUrl = (ref = "") => {
  const cleanRef = normalizeRef(ref);
  if (!cleanRef) return "";
  return `${DEFAULT_STORE_FALLBACK}/index.php?controller=search&s=${encodeURIComponent(cleanRef)}`;
};

const toCanonicalPrestaProductUrl = (rawUrl = "", productId = 0, combinationId = 0) => {
  const pid = Math.max(0, Number(productId || 0));
  const aid = Math.max(0, Number(combinationId || 0));
  if (!pid) return normalizeText(rawUrl);
  try {
    const base = normalizeText(rawUrl) || DEFAULT_STORE_FALLBACK;
    const parsed = new URL(base);
    const canonical = new URL("/index.php", `${parsed.protocol}//${parsed.host}`);
    canonical.searchParams.set("controller", "product");
    canonical.searchParams.set("id_product", String(pid));
    if (aid > 0) canonical.searchParams.set("id_product_attribute", String(aid));
    return canonical.toString();
  } catch {
    const fallback = new URL("/index.php", DEFAULT_STORE_FALLBACK);
    fallback.searchParams.set("controller", "product");
    fallback.searchParams.set("id_product", String(pid));
    if (aid > 0) fallback.searchParams.set("id_product_attribute", String(aid));
    return fallback.toString();
  }
};

const sanitizeFriendlyPart = (value = "") => {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/^\/+|\/+$/g, "")
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9\-_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
};

const buildFriendlyPrestaProductUrl = ({
  rawUrl = "",
  categorySlug = "",
  productSlug = "",
  productId = 0,
  combinationId = 0,
} = {}) => {
  const pid = Math.max(0, Number(productId || 0));
  const aid = Math.max(0, Number(combinationId || 0));
  const cat = sanitizeFriendlyPart(categorySlug);
  const slug = sanitizeFriendlyPart(productSlug);
  if (!pid || !cat || !slug) return "";
  try {
    const base = normalizeText(rawUrl) || DEFAULT_STORE_FALLBACK;
    const parsed = new URL(base);
    const root = `${parsed.protocol}//${parsed.host}`;
    const idPart = aid > 0 ? `${pid}-${aid}` : `${pid}`;
    return `${root}/${cat}/${idPart}-${slug}.html`;
  } catch {
    return "";
  }
};

const readLocalizedValue = (value) => {
  if (value === null || value === undefined) return "";
  if (typeof value === "string" || typeof value === "number") return String(value).trim();
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = readLocalizedValue(item);
      if (hit) return hit;
    }
    return "";
  }
  if (typeof value === "object") {
    if (Object.prototype.hasOwnProperty.call(value, "#text")) {
      const t = String(value["#text"] || "").trim();
      if (t) return t;
    }
    if (Object.prototype.hasOwnProperty.call(value, "language")) {
      return readLocalizedValue(value.language);
    }
    for (const entry of Object.values(value)) {
      const hit = readLocalizedValue(entry);
      if (hit) return hit;
    }
  }
  return "";
};

const isGenericUrl = (urlValue = "", ref = "") => {
  const url = String(urlValue || "").toLowerCase();
  const refLc = encodeURIComponent(normalizeRef(ref)).toLowerCase();
  if (!url || !refLc) return true;
  if (url.includes(`/p/${refLc}`)) return true;
  if (url.includes(`search&s=${refLc}`)) return true;
  return false;
};

const buildQrPayload = (product = {}) => {
  const ref = normalizeRef(product?.ref || "");
  const rawUrl = normalizeText(product?.url);
  if (!rawUrl) return buildFallbackUrl(ref);
  if (rawUrl.length > 120) return buildFallbackUrl(ref);
  return rawUrl;
};

const normalizeSageRowToLabelProduct = (row = {}, refFallback = "") => {
  const ref = normalizeRef(pickField(row, ["AR_Ref", "AR_Reference", "Reference", "Ref", "ref"]) || refFallback);
  const designation = pickField(row, ["AR_Design", "Designation", "design", "name"]) || "Article";
  const collection = pickField(row, ["sageFamilyLabel", "FA_Intitule", "FA_Intitule", "Famille", "collection"]);
  const material = pickField(row, ["Matiere", "Matiere", "Revetement", "Revetement", "AR_Compl"]);
  const price = pickNumber(row, ["AR_PrixVen", "AR_PrixVente", "Prix", "Price"]);
  const lengthCm = pickNumber(row, ["Longueur", "AR_Longueur"]);
  const depthCm = pickNumber(row, ["Profondeur", "AR_Profondeur", "Profondeur Largeur"]);
  const heightCm = pickNumber(row, ["Hauteur", "AR_Hauteur"]);
  const url = pickField(row, ["URL_FICHE_PRODUIT", "URL_Fiche_Produit", "urlFicheProduit", "urlProduit", "URL_Produit"]);
  return {
    ref,
    designation,
    collection,
    material,
    price,
    lengthCm,
    depthCm,
    heightCm,
    url: url || buildFallbackUrl(ref),
  };
};

const buildSpecRows = (product = {}) => {
  const rows = [];
  const l = formatDim(product?.lengthCm);
  const p = formatDim(product?.depthCm);
  const h = formatDim(product?.heightCm);
  const m = normalizeText(product?.material);
  if (l) rows.push({ label: "Longueur", value: `${l} cm` });
  if (p) rows.push({ label: "Profondeur", value: `${p} cm` });
  if (h) rows.push({ label: "Hauteur", value: `${h} cm` });
  if (m) rows.push({ label: "Revetement", value: m });
  return rows;
};

const paginateItems = (items = [], page = 1, pageSize = 10) => {
  const safePageSize = Math.max(1, Number(pageSize || 10));
  const totalPages = Math.max(1, Math.ceil(items.length / safePageSize));
  const safePage = Math.max(1, Math.min(Number(page || 1), totalPages));
  const start = (safePage - 1) * safePageSize;
  return {
    page: safePage,
    totalPages,
    items: items.slice(start, start + safePageSize),
  };
};

function LabelCard({ product, format, logoDataUrl = "", compact = false, templateType = "standard", promoDiscountPct = 0, promoSettings = DEFAULT_PROMO_SETTINGS }) {
  const barcodeRef = useRef(null);
  const [qrDataUrl, setQrDataUrl] = useState("");
  const specRows = useMemo(() => buildSpecRows(product), [product]);
  const hasSpecRows = specRows.length > 0;
  const hasCollection = !!normalizeText(product?.collection);
  const promoPct = clampPromoDiscount(promoDiscountPct);
  const hasPromoTemplate = String(templateType || "standard") === "promo" && promoPct > 0;
  const basePrice = Number(product?.price || 0);
  const promoPrice = hasPromoTemplate ? computePromoPrice(basePrice, promoPct) : basePrice;

  useEffect(() => {
    const el = barcodeRef.current;
    if (!el) return;
    try {
      JsBarcode(el, String(product?.ref || ""), {
        format: "CODE128",
        width: compact ? 1 : 1.2,
        height: compact ? 28 : 34,
        displayValue: false,
        margin: 0,
      });
    } catch {}
  }, [compact, product?.ref]);

  useEffect(() => {
    let alive = true;
    const url = buildQrPayload(product);
    if (!url) {
      setQrDataUrl("");
      return () => {};
    }
    QRCode.toDataURL(url, {
      width: compact ? 96 : 112,
      margin: 2,
      errorCorrectionLevel: "M",
      color: { dark: "#000000", light: "#ffffff" },
    })
      .then((dataUrl) => {
        if (alive) setQrDataUrl(dataUrl);
      })
      .catch(() => {
        if (alive) setQrDataUrl("");
      });
    return () => {
      alive = false;
    };
  }, [compact, product?.url]);

  const { labelWidthMm, labelHeightMm } = getFormatLayout(format);
  const promoSavings = Math.max(0, Math.round(basePrice - promoPrice));
  const ps = promoSettings || DEFAULT_PROMO_SETTINGS;
  const titleLen = String(product?.designation || "").length;
  const baseTitleFs = Number(ps.productTitleSize) || 1.15;
  const titleFontSize = titleLen > 35 ? (baseTitleFs * 0.72).toFixed(2) + 'rem' : titleLen > 25 ? (baseTitleFs * 0.87).toFixed(2) + 'rem' : baseTitleFs + 'rem';

  if (hasPromoTemplate) {
    return (
      <article
        className="hm-label-card promo"
        style={{ width: `${labelWidthMm}mm`, height: `${labelHeightMm}mm` }}
      >
        <div className="hm-promo-brand-wrap">
          {logoDataUrl ? (
            <img src={logoDataUrl} alt="Logo" className="hm-promo-logo" />
          ) : (
            <div className="hm-promo-brand">HOUSE.</div>
          )}
        </div>

        <div className="hm-promo-banner" style={{ fontSize: ps.bannerFontSize + 'rem', paddingTop: ps.bannerPadT + 'mm', paddingBottom: ps.bannerPadB + 'mm' }}>PROMO</div>

        <div className="hm-promo-body">
          <div className="hm-promo-product-title" style={{ fontSize: titleFontSize }}>{String(product?.designation || "").toUpperCase() || "ARTICLE"}</div>
          {hasCollection ? (
            <div className="hm-promo-collection">{String(product?.collection || "").toUpperCase()}</div>
          ) : null}
          {hasSpecRows ? (
            <div className="hm-promo-meta">{specRows.map((row) => row.value).join(" / ")}</div>
          ) : null}
        </div>

        <div className="hm-promo-rule" />

        <div className="hm-promo-old-wrap">
          <div className="hm-promo-old-price" style={{ fontSize: ps.oldPriceSize + 'rem' }}>{formatPrice(basePrice)}</div>
          <span className="hm-promo-old-strike" />
        </div>

        <div className="hm-promo-price-box">
          <div className="hm-promo-main-price" style={{ fontSize: ps.mainPriceSize + 'rem' }}>{formatPrice(promoPrice)}</div>
        </div>

        <div className="hm-promo-save-banner" style={{ fontSize: ps.saveBannerFontSize + 'rem', padding: ps.saveBannerPad + 'mm 6mm' }}>ECONOMISEZ {formatPrice(promoSavings)}</div>

        <div className="hm-promo-footer">
          <div className="hm-promo-ref-block">
            <div className="hm-label-block-title">Reference interne</div>
            <div className="hm-promo-ref">{product?.ref || "-"}</div>
          </div>
          <div className="hm-promo-qr-box">
            {qrDataUrl ? <img src={qrDataUrl} alt="QR code produit" /> : <div className="hm-qr-placeholder">QR</div>}
          </div>
        </div>

        <div className="hm-barcode-wrap promo">
          <svg ref={barcodeRef} />
        </div>
      </article>
    );
  }

  return (
    <article
      className="hm-label-card"
      style={{ width: `${labelWidthMm}mm`, height: `${labelHeightMm}mm` }}
    >
      <div className="hm-label-head">
        <div>
          {logoDataUrl ? (
            <img src={logoDataUrl} alt="Logo" className="hm-logo" />
          ) : (
            <div className="hm-brand">HOUSE.</div>
          )}
        </div>
        <div className="hm-qr-box">
          {qrDataUrl ? <img src={qrDataUrl} alt="QR code produit" /> : <div className="hm-qr-placeholder">QR</div>}
        </div>
      </div>

      <div className="hm-label-block-title">Produit</div>
      <div className="hm-product-title">{String(product?.designation || "").toUpperCase() || "ARTICLE"}</div>
      {hasCollection ? (
        <div className="hm-collection">{String(product?.collection || "").toUpperCase()}</div>
      ) : null}

      {hasSpecRows ? (
        <>
          <div className="hm-divider" />
          <div className="hm-label-block-title">Specifications</div>
          <div className="hm-spec-grid">
            {specRows.map((row) => (
              <React.Fragment key={`${row.label}-${row.value}`}>
                <div>{row.label}</div>
                <div>{row.value}</div>
              </React.Fragment>
            ))}
          </div>
        </>
      ) : null}

      <div className="hm-divider" />
      <div className="hm-label-block-title">Reference Interne</div>
      <div className="hm-ref">{product?.ref || "-"}</div>

      <div className={`hm-price-wrap${hasPromoTemplate ? " promo" : ""}`}>
        {hasPromoTemplate ? <div className="hm-promo-chip">PROMO -{promoPct}%</div> : null}
        {hasPromoTemplate ? <div className="hm-price-old">{formatPrice(basePrice)}</div> : null}
        <div className="hm-price">{formatPrice(promoPrice)}</div>
        <div className="hm-price-sub">Scan QR pour voir la disponibilite en ligne</div>
      </div>

      <div className="hm-barcode-wrap">
        <svg ref={barcodeRef} />
        <div className="hm-web-link">www.house-store.com</div>
      </div>
    </article>
  );
}

export default function LabelPrintModule() {
  const [formatId, setFormatId] = useState(FORMAT_PRESETS[0].id);
  const [printerName, setPrinterName] = useState(FORMAT_PRESETS[0].defaultPrinter);
  const [printerManuallyEdited, setPrinterManuallyEdited] = useState(false);
  const [printColumns, setPrintColumns] = useState(1);
  const [labelsTab, setLabelsTab] = useState("search");
  const [refInput, setRefInput] = useState("");
  const [query, setQuery] = useState("");
  const [suggestions, setSuggestions] = useState([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [queue, setQueue] = useState([]);
  const [previewIndex, setPreviewIndex] = useState(0);
  const [logoDataUrl, setLogoDataUrl] = useState("");
  const [logoFileName, setLogoFileName] = useState("");
  const [promotionsLoading, setPromotionsLoading] = useState(false);
  const [promotionsError, setPromotionsError] = useState("");
  const [activePromotions, setActivePromotions] = useState([]);
  const [activePromoId, setActivePromoId] = useState(0);
  const [promoRefsLoading, setPromoRefsLoading] = useState(false);
  const [promoRefs, setPromoRefs] = useState([]);
  const [promoSelectedRefs, setPromoSelectedRefs] = useState(() => new Set());
  const [promoRefsQuery, setPromoRefsQuery] = useState("");
  const [promoRefsPage, setPromoRefsPage] = useState(1);
  const [queueQuery, setQueueQuery] = useState("");
  const [queuePage, setQueuePage] = useState(1);
  const [promoSettings, setPromoSettings] = useState(() => {
    try {
      const saved = localStorage.getItem(PROMO_SETTINGS_KEY);
      if (saved) return { ...DEFAULT_PROMO_SETTINGS, ...JSON.parse(saved) };
    } catch {}
    return { ...DEFAULT_PROMO_SETTINGS };
  });
  const [showPromoSettings, setShowPromoSettings] = useState(false);
  const [previewCount, setPreviewCount] = useState(1);

  const searchTimerRef = useRef(null);
  const labelsSearchApiUnavailableRef = useRef(false);
  const labelsProductApiUnavailableRef = useRef(false);
  const sageRowsCacheRef = useRef([]);
  const sageRowsLoadedRef = useRef(false);
  const sageRowsLoadPromiseRef = useRef(null);
  const prestaUrlCacheRef = useRef(new Map());
  const prestaCategorySlugByIdRef = useRef(new Map());
  const prestaCategoryLoadPromiseRef = useRef(null);

  const selectedFormat = useMemo(
    () => FORMAT_PRESETS.find((f) => f.id === formatId) || FORMAT_PRESETS[0],
    [formatId]
  );

  useEffect(() => {
    if (!printerManuallyEdited) setPrinterName(selectedFormat.defaultPrinter);
  }, [printerManuallyEdited, selectedFormat.defaultPrinter]);

  useEffect(() => {
    return () => {
      if (searchTimerRef.current) {
        clearTimeout(searchTimerRef.current);
        searchTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    setPreviewIndex((prev) => {
      if (queue.length <= 0) return 0;
      return Math.max(0, Math.min(prev, queue.length - 1));
    });
  }, [queue]);

  useEffect(() => {
    setPromoRefsPage(1);
  }, [promoRefsQuery, promoRefs.length, activePromoId]);

  useEffect(() => {
    setQueuePage(1);
  }, [queueQuery, queue.length]);

  const getSageRowsIndex = useCallback(async () => {
    if (sageRowsLoadedRef.current) return sageRowsCacheRef.current;
    if (sageRowsLoadPromiseRef.current) return sageRowsLoadPromiseRef.current;

    sageRowsLoadPromiseRef.current = (async () => {
      const response = await fetch(`${API_BASE}/sage/products?limit=25000`);
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload?.ok || !Array.isArray(payload?.rows)) {
        throw new Error(payload?.message || "Index Sage indisponible.");
      }
      sageRowsCacheRef.current = payload.rows;
      sageRowsLoadedRef.current = true;
      return sageRowsCacheRef.current;
    })();

    try {
      return await sageRowsLoadPromiseRef.current;
    } finally {
      sageRowsLoadPromiseRef.current = null;
    }
  }, []);

  const resolvePrestaUrlByRef = useCallback(async (refValue) => {
    const ref = normalizeRef(refValue);
    if (!ref) return "";
    if (prestaUrlCacheRef.current.has(ref)) {
      return String(prestaUrlCacheRef.current.get(ref) || "");
    }
    try {
      const response = await fetch(`${API_BASE}/prestashop/url-by-reference?ref=${encodeURIComponent(ref)}`);
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload?.ok || !payload?.url) {
        prestaUrlCacheRef.current.set(ref, "");
        return "";
      }
      let categorySlug = String(payload.categorySlug || "");
      const productId = Number(payload.productId || 0);
      const combinationId = Number(payload.combinationId || 0);
      const productSlug = String(payload.slug || "");

      if (!categorySlug && productId > 0) {
        try {
          const detailsRes = await fetch(`${API_BASE}/prestashop/products-by-ids`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ids: [productId] }),
          });
          const detailsPayload = await detailsRes.json().catch(() => ({}));
          const row = Array.isArray(detailsPayload?.rows) ? detailsPayload.rows[0] : null;
          const categoryId = Number(row?.id_category_default || payload?.categoryId || 0);
          if (categoryId > 0) {
            if (prestaCategorySlugByIdRef.current.has(categoryId)) {
              categorySlug = String(prestaCategorySlugByIdRef.current.get(categoryId) || "");
            } else {
              if (!prestaCategoryLoadPromiseRef.current) {
                prestaCategoryLoadPromiseRef.current = (async () => {
                  const catRes = await fetch(`${API_BASE}/prestashop/categories?limit=6000`);
                  const catPayload = await catRes.json().catch(() => ({}));
                  const rows = Array.isArray(catPayload?.rows) ? catPayload.rows : [];
                  const map = new Map();
                  rows.forEach((c) => {
                    const id = Number(c?.id || 0);
                    if (!id) return;
                    const slug = readLocalizedValue(c?.link_rewrite || "");
                    if (!slug) return;
                    map.set(id, slug);
                  });
                  return map;
                })();
              }
              let catMap = new Map();
              try {
                catMap = await prestaCategoryLoadPromiseRef.current;
              } finally {
                prestaCategoryLoadPromiseRef.current = null;
              }
              for (const [id, slug] of catMap.entries()) {
                prestaCategorySlugByIdRef.current.set(id, slug);
              }
              categorySlug = String(prestaCategorySlugByIdRef.current.get(categoryId) || "");
            }
          }
        } catch {}
      }

      const friendlyUrl = buildFriendlyPrestaProductUrl({
        rawUrl: String(payload.url || ""),
        categorySlug,
        productSlug,
        productId,
        combinationId,
      });
      const url = friendlyUrl || toCanonicalPrestaProductUrl(
        String(payload.url || ""),
        productId,
        combinationId
      );
      prestaUrlCacheRef.current.set(ref, url);
      return url;
    } catch {
      prestaUrlCacheRef.current.set(ref, "");
      return "";
    }
  }, []);

  const fetchSuggestions = useCallback(async (nextQuery) => {
    const q = normalizeText(nextQuery);
    if (q.length < 2) {
      setSuggestions([]);
      return;
    }

    setSearchLoading(true);
    try {
      if (!labelsSearchApiUnavailableRef.current) {
        const r = await fetch(`${API_BASE}/labels/products/search?q=${encodeURIComponent(q)}&limit=12`);
        if (r.status === 404) {
          labelsSearchApiUnavailableRef.current = true;
          throw new Error("labels-search-not-available");
        }
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j?.ok) throw new Error(j?.message || `HTTP ${r.status}`);
        setSuggestions(Array.isArray(j.rows) ? j.rows : []);
        return;
      }
      throw new Error("labels-search-not-available");
    } catch {
      try {
        const rows = await getSageRowsIndex();
        const qNorm = normalizeRef(q);
        const fallbackRows = rows
          .filter((row) => {
            const ref = normalizeRef(pickField(row, ["AR_Ref", "AR_Reference", "Reference", "Ref", "ref"]));
            const design = normalizeRef(pickField(row, ["AR_Design", "Designation", "design", "name"]));
            return ref.includes(qNorm) || design.includes(qNorm);
          })
          .slice(0, 12)
          .map((row) => ({
            ref: normalizeRef(pickField(row, ["AR_Ref", "AR_Reference", "Reference", "Ref", "ref"])),
            designation: pickField(row, ["AR_Design", "Designation", "design", "name"]),
            price: pickNumber(row, ["AR_PrixVen", "AR_PrixVente", "Prix", "Price"]),
            collection: pickField(row, ["sageFamilyLabel", "FA_Intitule", "Famille"]),
          }));
        setSuggestions(fallbackRows);
      } catch {
        setSuggestions([]);
      }
    } finally {
      setSearchLoading(false);
    }
  }, [getSageRowsIndex]);

  const fetchProductByRef = useCallback(async (refValue) => {
    const ref = normalizeRef(refValue);
    if (!ref) return null;

    try {
      if (labelsProductApiUnavailableRef.current) throw new Error("labels-product-not-available");
      const response = await fetch(`${API_BASE}/labels/product/${encodeURIComponent(ref)}?nocache=1`);
      if (response.status === 404) {
        labelsProductApiUnavailableRef.current = true;
        throw new Error("labels-product-not-available");
      }
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload?.ok || !payload?.product) {
        throw new Error(payload?.message || `Reference ${ref} introuvable.`);
      }
      const product = { ...payload.product };
      const urlFromPresta = await resolvePrestaUrlByRef(ref);
      if (urlFromPresta && (!product.url || isGenericUrl(product.url, ref))) {
        product.url = urlFromPresta;
      } else if (!product.url) {
        product.url = buildFallbackUrl(ref);
      }
      return product;
    } catch {
      const rows = await getSageRowsIndex();
      const row = rows.find((r) => (
        normalizeRef(pickField(r, ["AR_Ref", "AR_Reference", "Reference", "Ref", "ref"])) === ref
      ));
      if (!row) throw new Error(`Reference ${ref} introuvable.`);
      const product = normalizeSageRowToLabelProduct(row, ref);
      const urlFromPresta = await resolvePrestaUrlByRef(ref);
      if (urlFromPresta) product.url = urlFromPresta;
      return product;
    }
  }, [getSageRowsIndex, resolvePrestaUrlByRef]);

  const addProductToQueue = useCallback((product, options = {}) => {
    const ref = normalizeRef(product?.ref || "");
    if (!ref) return;
    const incomingTemplateType = String(options?.templateType || "standard").toLowerCase() === "promo" ? "promo" : "standard";
    const incomingPromoDiscountPct = clampPromoDiscount(options?.promoDiscountPct || 0);
    setQueue((prev) => {
      const idx = prev.findIndex((row) => normalizeRef(row?.product?.ref || "") === ref);
      if (idx >= 0) {
        const next = [...prev];
        const current = next[idx] || {};
        next[idx] = {
          ...current,
          copies: Math.min(999, Number(current.copies || 1) + 1),
          templateType: incomingTemplateType === "promo" ? "promo" : (current.templateType || "standard"),
          promoDiscountPct: incomingTemplateType === "promo"
            ? incomingPromoDiscountPct
            : clampPromoDiscount(current.promoDiscountPct || 0),
        };
        return next;
      }
      return [...prev, {
        product,
        copies: 1,
        templateType: incomingTemplateType,
        promoDiscountPct: incomingTemplateType === "promo" ? incomingPromoDiscountPct : 0,
      }];
    });
  }, []);

  const onAddFromRef = useCallback(async () => {
    const ref = normalizeRef(refInput);
    if (!ref) return;
    setLoading(true);
    setError("");
    setInfo("");
    try {
      const product = await fetchProductByRef(ref);
      addProductToQueue(product);
      setInfo(`Reference ${ref} ajoutee.`);
    } catch (err) {
      setError(String(err?.message || "Impossible de charger l'article."));
    } finally {
      setLoading(false);
    }
  }, [addProductToQueue, fetchProductByRef, refInput]);

  const onSelectSuggestion = useCallback(async (row) => {
    const ref = normalizeRef(row?.ref || row?.AR_Ref || "");
    if (!ref) return;
    setLoading(true);
    setError("");
    setInfo("");
    try {
      const product = await fetchProductByRef(ref);
      addProductToQueue(product);
      setInfo(`Reference ${ref} ajoutee.`);
    } catch (err) {
      setError(String(err?.message || "Impossible de charger l'article."));
    } finally {
      setLoading(false);
    }
  }, [addProductToQueue, fetchProductByRef]);

  const selectedPromo = useMemo(() => {
    const forcedId = Number(activePromoId || 0);
    if (forcedId > 0) {
      return activePromotions.find((p) => Number(p?.id || 0) === forcedId) || null;
    }
    return activePromotions[0] || null;
  }, [activePromoId, activePromotions]);

  const loadActivePromotions = useCallback(async () => {
    setPromotionsLoading(true);
    setPromotionsError("");
    try {
      const response = await fetch(`${API_BASE}/sage/promotions?active=1&limit=200&nocache=1`);
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload?.ok) {
        throw new Error(payload?.message || `HTTP ${response.status}`);
      }
      const rows = Array.isArray(payload?.rows) ? payload.rows : [];
      const ordered = [...rows].sort((a, b) => {
        const statusOrder = (status) => {
          const s = String(status || "").toLowerCase();
          if (s === "en_cours") return 0;
          if (s === "a_venir") return 1;
          return 2;
        };
        const sDelta = statusOrder(a?.status) - statusOrder(b?.status);
        if (sDelta !== 0) return sDelta;
        return String(b?.dateDebut || "").localeCompare(String(a?.dateDebut || ""));
      });
      setActivePromotions(ordered);
      if (!ordered.some((p) => Number(p?.id || 0) === Number(activePromoId || 0))) {
        setActivePromoId(Number(ordered[0]?.id || 0));
      }
    } catch (err) {
      setActivePromotions([]);
      setPromotionsError(String(err?.message || "Impossible de charger les promotions en cours."));
    } finally {
      setPromotionsLoading(false);
    }
  }, [activePromoId]);

  useEffect(() => {
    if (labelsTab !== "promos") return;
    loadActivePromotions();
  }, [labelsTab, loadActivePromotions]);

  useEffect(() => {
    if (labelsTab !== "promos") return;
    const promoId = Number(selectedPromo?.id || 0);
    if (!promoId) {
      setPromoRefs([]);
      setPromoSelectedRefs(new Set());
      return;
    }
    let alive = true;
    const run = async () => {
      setPromoRefsLoading(true);
      setPromotionsError("");
      try {
        const response = await fetch(`${API_BASE}/sage/promotion-details?promoId=${promoId}&nocache=1`);
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || !payload?.ok) {
          throw new Error(payload?.message || `HTTP ${response.status}`);
        }
        const rows = Array.isArray(payload?.rows) ? payload.rows : [];
        const normalized = rows
          .map((row) => ({
            ref: normalizeRef(row?.ref || ""),
            designation: normalizeText(row?.designation || ""),
            qtyDuring: Number(row?.qtyDuring || 0),
          }))
          .filter((row) => row.ref);
        if (!alive) return;
        setPromoRefs(normalized);
        setPromoSelectedRefs(new Set(normalized.map((row) => row.ref)));
      } catch (err) {
        if (!alive) return;
        setPromoRefs([]);
        setPromoSelectedRefs(new Set());
        setPromotionsError(String(err?.message || "Impossible de charger les references promo."));
      } finally {
        if (alive) setPromoRefsLoading(false);
      }
    };
    run();
    return () => { alive = false; };
  }, [labelsTab, selectedPromo]);

  const togglePromoRefSelection = useCallback((refValue, checked) => {
    const ref = normalizeRef(refValue);
    if (!ref) return;
    setPromoSelectedRefs((prev) => {
      const next = new Set(prev);
      if (checked) next.add(ref);
      else next.delete(ref);
      return next;
    });
  }, []);

  const addSelectedPromoRefsToQueue = useCallback(async () => {
    const selectedRefs = promoRefs
      .map((row) => normalizeRef(row?.ref || ""))
      .filter((ref) => ref && promoSelectedRefs.has(ref));
    if (!selectedRefs.length) {
      setPromotionsError("Aucune reference promo selectionnee.");
      return;
    }

    setLoading(true);
    setError("");
    setInfo("");
    setPromotionsError("");
    const promoPct = clampPromoDiscount(selectedPromo?.remise || 0);
    const results = await Promise.allSettled(
      selectedRefs.map(async (ref) => {
        const product = await fetchProductByRef(ref);
        return { ref, product };
      })
    );

    let added = 0;
    const failed = [];
    results.forEach((result, idx) => {
      if (result.status === "fulfilled") {
        added += 1;
        addProductToQueue(result.value.product, { templateType: "promo", promoDiscountPct: promoPct });
        return;
      }
      failed.push(selectedRefs[idx]);
    });

    if (added > 0) {
      setInfo(`${added} reference(s) ajoutee(s) avec template promo.`);
    }
    if (failed.length > 0) {
      const preview = failed.slice(0, 8).join(", ");
      setPromotionsError(`${failed.length} reference(s) non ajoutee(s): ${preview}${failed.length > 8 ? "..." : ""}`);
    }
    setLoading(false);
  }, [addProductToQueue, fetchProductByRef, promoRefs, promoSelectedRefs, selectedPromo?.remise]);

  const labelsToPrint = useMemo(() => {
    const rows = [];
    queue.forEach((entry) => {
      const copies = Math.max(1, Math.min(999, Number(entry?.copies || 1)));
      for (let i = 0; i < copies; i += 1) {
        rows.push({
          product: entry.product,
          templateType: String(entry?.templateType || "standard"),
          promoDiscountPct: clampPromoDiscount(entry?.promoDiscountPct || 0),
        });
      }
    });
    return rows;
  }, [queue]);

  const filteredPromoRefs = useMemo(() => {
    const q = normalizeRef(promoRefsQuery);
    if (!q) return promoRefs;
    return promoRefs.filter((row) => {
      const ref = normalizeRef(row?.ref || "");
      const designation = normalizeRef(row?.designation || "");
      return ref.includes(q) || designation.includes(q);
    });
  }, [promoRefs, promoRefsQuery]);

  const promoRefsPageData = useMemo(
    () => paginateItems(filteredPromoRefs, promoRefsPage, PROMO_REFS_PAGE_SIZE),
    [filteredPromoRefs, promoRefsPage]
  );

  const filteredQueueEntries = useMemo(() => {
    const q = normalizeRef(queueQuery);
    const rows = queue.map((entry, index) => ({ entry, index }));
    if (!q) return rows;
    return rows.filter(({ entry }) => {
      const ref = normalizeRef(entry?.product?.ref || "");
      const designation = normalizeRef(entry?.product?.designation || "");
      const template = normalizeRef(
        String(entry?.templateType || "standard") === "promo"
          ? `Promo ${clampPromoDiscount(entry?.promoDiscountPct || 0)}`
          : "Standard"
      );
      return ref.includes(q) || designation.includes(q) || template.includes(q);
    });
  }, [queue, queueQuery]);

  const queuePageData = useMemo(
    () => paginateItems(filteredQueueEntries, queuePage, QUEUE_PAGE_SIZE),
    [filteredQueueEntries, queuePage]
  );

  useEffect(() => {
    try { localStorage.setItem(PROMO_SETTINGS_KEY, JSON.stringify(promoSettings)); } catch {}
  }, [promoSettings]);

  const updatePromoSetting = useCallback((key, rawValue) => {
    setPromoSettings((prev) => ({ ...prev, [key]: Number(rawValue) }));
  }, []);

  const resetPromoSettings = useCallback(() => {
    setPromoSettings({ ...DEFAULT_PROMO_SETTINGS });
  }, []);

  const previewEntry = queue[previewIndex] || null;

  const handleLogoFileChange = useCallback((event) => {
    const file = event?.target?.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || "");
      if (!dataUrl) return;
      setLogoDataUrl(dataUrl);
      setLogoFileName(String(file.name || "logo"));
    };
    reader.readAsDataURL(file);
  }, []);

  const handlePrintLabelsOnly = useCallback(() => {
    if (!labelsToPrint.length) return;
    const printWindow = window.open("", "_blank", "width=900,height=700");
    if (!printWindow) {
      setError("Popup bloquee: impossible d'ouvrir la fenetre d'impression.");
      return;
    }

    const payload = labelsToPrint.map((entry) => ({
      ref: String(entry?.product?.ref || ""),
      designation: String(entry?.product?.designation || ""),
      collection: String(entry?.product?.collection || ""),
      material: String(entry?.product?.material || ""),
      lengthCm: Number(entry?.product?.lengthCm || 0),
      depthCm: Number(entry?.product?.depthCm || 0),
      heightCm: Number(entry?.product?.heightCm || 0),
      price: Number(entry?.product?.price || 0),
      url: String(entry?.product?.url || ""),
      templateType: String(entry?.templateType || "standard"),
      promoDiscountPct: clampPromoDiscount(entry?.promoDiscountPct || 0),
    }));

    const printCols = Math.max(1, Math.min(3, Number(printColumns) || 1));
    const isA4Format = selectedFormat.id === "A4";
    const outerPagePaddingMm = isA4Format ? Number(selectedFormat.pagePaddingMm || 8) : 5;
    const outerGapMm = isA4Format ? Number(selectedFormat.gapMm || 6) : 5;
    const outerLabelWidthMm = isA4Format ? Number(selectedFormat.labelWidthMm || 70) : Number(selectedFormat.widthMm || 70);
    const outerLabelHeightMm = isA4Format ? Number(selectedFormat.labelHeightMm || 206) : Number(selectedFormat.heightMm || 206);
    const pageSizeCss = isA4Format
      ? "size:A4 portrait;"
      : `size:${((printCols * outerLabelWidthMm) + ((printCols - 1) * outerGapMm) + (outerPagePaddingMm * 2)).toFixed(2)}mm ${(outerLabelHeightMm + (outerPagePaddingMm * 2)).toFixed(2)}mm;`;

    const printData = {
      labels: payload,
      format: selectedFormat,
      logoDataUrl: logoDataUrl || "",
      promoSettings: promoSettings,
      printColumns: printCols,
    };

    const html = `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Impression etiquettes</title>
  <script src="https://cdn.jsdelivr.net/npm/jsbarcode@3.11.6/dist/JsBarcode.all.min.js"></script>
  <script src="https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js"></script>
  <style>
    body{margin:0;background:#f1f5f9;font-family:Arial,sans-serif}
    #preview-bar{position:sticky;top:0;z-index:100;background:#111827;color:#fff;display:flex;align-items:center;justify-content:space-between;padding:10px 20px;gap:12px;box-shadow:0 2px 8px rgba(0,0,0,.3)}
    #preview-bar .pb-title{font-size:15px;font-weight:700;letter-spacing:.03em}
    #preview-bar .pb-count{font-size:12px;opacity:.7}
    #preview-bar .pb-print{background:#c1121f;color:#fff;border:none;padding:8px 22px;border-radius:6px;font-size:13px;font-weight:700;cursor:pointer;letter-spacing:.04em}
    #preview-bar .pb-print:hover{background:#a01018}
    #preview-grid{display:flex;flex-wrap:wrap;gap:20px;padding:24px;justify-content:flex-start;background:#f1f5f9}
    .pv-item{display:flex;flex-direction:column;align-items:center;gap:6px}
    .pv-num{font-size:11px;color:#64748b;font-weight:600}
    @media print{
      #preview-bar{display:none}
      body{background:#fff}
      #preview-grid{display:block;padding:0;gap:0;background:#fff}
      .pv-item{display:block}
      .pv-num{display:none}
    }
    .print-page{display:flex;justify-content:center;align-items:flex-start;padding:6mm;page-break-after:always;break-after:page;box-sizing:border-box}
    .print-page:last-child{page-break-after:auto;break-after:auto}
    .print-page.sheet{padding:0}
    .sheet-grid{display:grid;box-sizing:border-box;align-content:flex-start}
    .sheet-slot{display:flex;justify-content:center;align-items:flex-start}
    .cut-wrap{position:relative;display:inline-flex}
    .label-card{background:#fff;border:1px solid #000;padding:8mm;display:flex;flex-direction:column;color:#000;box-sizing:border-box}
    .label-card.promo{padding:0}
    .cut-mark{position:absolute;width:7mm;height:7mm;pointer-events:none}
    .cut-mark i,.cut-mark b{position:absolute;display:block;background:#000}
    .cut-mark i{height:.25mm;width:7mm}
    .cut-mark b{width:.25mm;height:7mm}
    .cut-mark.tl{left:-4mm;top:-4mm}.cut-mark.tl i{left:0;top:0}.cut-mark.tl b{left:0;top:0}
    .cut-mark.tr{right:-4mm;top:-4mm}.cut-mark.tr i{right:0;top:0}.cut-mark.tr b{right:0;top:0}
    .cut-mark.bl{left:-4mm;bottom:-4mm}.cut-mark.bl i{left:0;bottom:0}.cut-mark.bl b{left:0;bottom:0}
    .cut-mark.br{right:-4mm;bottom:-4mm}.cut-mark.br i{right:0;bottom:0}.cut-mark.br b{right:0;bottom:0}
    .label-head{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:6mm}
    .brand{font-family:Georgia,'Times New Roman',serif;font-size:1.8rem;font-weight:700;line-height:1}
    .brand-sub{margin-top:1.5mm;font-size:8px;text-transform:uppercase;letter-spacing:.2em;font-weight:600;color:#444}
    .logo{display:block;max-width:30mm;max-height:14mm;object-fit:contain}
    .qr-box{width:23mm;height:23mm;border:1px solid #111;display:flex;align-items:center;justify-content:center;padding:1.4mm;box-sizing:border-box;background:#fff}
    .qr-box canvas,.qr-box img,.promo-qr-box canvas,.promo-qr-box img{width:100% !important;height:100% !important;image-rendering:pixelated}
    .title{font-size:8px;text-transform:uppercase;letter-spacing:.2em;color:#666;font-weight:700;margin-bottom:2mm}
    .product-title{font-size:1.45rem;line-height:1.12;font-weight:300;text-transform:uppercase}
    .collection{margin-top:1.4mm;font-size:10px;font-weight:700;color:#9ca3af;text-transform:uppercase}
    .divider{border-top:.5pt solid #000;margin:4.2mm 0}
    .spec-grid{display:grid;grid-template-columns:34mm 1fr;gap:1.1mm 2.2mm;font-size:12px}
    .spec-grid .k{color:#444;font-weight:400}
    .spec-grid .v{font-weight:700}
    .ref{font-size:22px;font-weight:800;letter-spacing:.04em;margin-top:1mm}
    .price-wrap{margin-top:auto;text-align:center;border-top:1px solid #000;border-bottom:1px solid #000;padding:4mm 0}
    .price{font-size:2.1rem;font-weight:800;letter-spacing:-.05em;line-height:1}
    .price-sub{margin-top:1.4mm;font-size:7px;letter-spacing:.13em;text-transform:uppercase;color:#666;font-weight:700;font-style:italic}
    .barcode-wrap{margin-top:4mm;text-align:center}
    .web-link{margin-top:3mm;font-size:8px;letter-spacing:.14em;color:#d1d5db;text-transform:uppercase}
    .promo-brand-wrap{padding:4mm 7mm 3mm;text-align:center}
    .promo-brand{font-family:Georgia,'Times New Roman',serif;font-size:1.8rem;font-weight:700;line-height:1}
    .promo-brand-sub{margin-top:1.5mm;font-size:8px;letter-spacing:.2em;font-weight:700}
    .promo-logo{display:block;max-width:34mm;max-height:14mm;object-fit:contain;margin:0 auto}
    .promo-banner{background:#000;color:#fff;text-align:center;font-size:3.8rem;font-weight:900;letter-spacing:.05em;line-height:1;padding:4mm 0 3mm}
    .promo-body{padding:5mm 8mm 4mm;text-align:center}
    .promo-product-title{font-size:1.15rem;line-height:1.12;font-weight:900;text-transform:uppercase}
    .promo-collection{margin-top:2mm;font-size:10px;letter-spacing:.12em;font-weight:800;text-transform:uppercase}
    .promo-meta{margin-top:2mm;font-size:9px;letter-spacing:.08em;color:#475569;text-transform:uppercase}
    .promo-rule{margin:0 8mm;border-top:.5pt solid #111}
    .promo-old-wrap{position:relative;padding:5mm 8mm 4mm;text-align:center}
    .promo-old-price{font-size:1.85rem;font-weight:900;letter-spacing:-.05em;line-height:1}
    .promo-old-strike{position:absolute;left:17mm;right:17mm;top:50%;height:2px;background:#c1121f;transform:rotate(-8deg)}
    .promo-price-box{background:#c1121f;color:#fff;padding:6mm 6mm 5mm;text-align:center}
    .promo-main-price{font-size:3.6rem;font-weight:900;letter-spacing:-.08em;line-height:1}
    .promo-save-banner{background:#000;color:#fff;text-align:center;padding:3mm 6mm;font-size:1rem;font-weight:900;letter-spacing:.04em}
    .promo-footer{display:grid;grid-template-columns:1fr 26mm;gap:5mm;align-items:end;padding:5mm 8mm 2mm}
    .promo-ref{font-size:1.7rem;font-weight:900;letter-spacing:.04em;line-height:1.05;margin-top:2mm}
    .promo-qr-box{width:26mm;height:26mm;border:1px solid #111;display:flex;align-items:center;justify-content:center;padding:1.5mm;background:#fff;box-sizing:border-box}
    .barcode-wrap.promo{margin-top:auto;padding:2mm 8mm 4mm}
    @page{${pageSizeCss}margin:0}
  </style>
  <style>${buildPromoCustomPrintCss(promoSettings)}</style>
</head>
<body>
  <div id="preview-bar">
    <div>
      <div class="pb-title">Apercu avant impression</div>
      <div class="pb-count" id="pb-count"></div>
    </div>
    <button class="pb-print" onclick="window.print()">Lancer l&apos;impression</button>
  </div>
  <div id="root"></div>
  <script type="application/json" id="print-data">${JSON.stringify(printData).replace(/</g, "\\u003c")}</script>
  <script>
    const data = JSON.parse(document.getElementById("print-data").textContent || "{}");
    const labels = Array.isArray(data.labels) ? data.labels : [];
    const format = data.format || { id:"70x206", widthMm:70, heightMm:206 };
    const logoDataUrl = String(data.logoDataUrl || "");
    const root = document.getElementById("root");

    const fmtDim = (v) => {
      const n = Number(v);
      if (!Number.isFinite(n) || n <= 0) return "";
      return Number.isInteger(n) ? String(n) : String(n).replace(".", ",");
    };
    const fmtPrice = (v) => {
      const n = Number(v);
      if (!Number.isFinite(n) || n <= 0) return "0 F";
      return Math.round(n).toLocaleString("fr-FR") + " F";
    };
    const clampPromo = (v) => {
      const n = Number(v);
      if (!Number.isFinite(n)) return 0;
      return Math.max(0, Math.min(95, Math.round(n)));
    };
    const getLayout = (fmt, printColumns) => {
      const isA4 = String(fmt?.id || "") === "A4";
      const labelWidthMm = isA4 ? Number(fmt?.labelWidthMm || 70) : Number(fmt?.widthMm || 70);
      const labelHeightMm = isA4 ? Number(fmt?.labelHeightMm || 206) : Number(fmt?.heightMm || 206);
      const sheetWidthMmBase = Number(fmt?.widthMm || labelWidthMm || 70);
      const sheetHeightMmBase = Number(fmt?.heightMm || labelHeightMm || 206);
      const pagePaddingMm = isA4 ? Number(fmt?.pagePaddingMm || 8) : 5;
      const gapMm = isA4 ? Number(fmt?.gapMm || 6) : 5;
      const columns = isA4
        ? Math.max(1, Math.floor(((sheetWidthMmBase - (pagePaddingMm * 2)) + gapMm) / (labelWidthMm + gapMm)))
        : Math.max(1, Math.min(3, Number(printColumns) || 1));
      const rows = isA4
        ? Math.max(1, Math.floor(((sheetHeightMmBase - (pagePaddingMm * 2)) + gapMm) / (labelHeightMm + gapMm)))
        : 1;
      const sheetWidthMm = isA4 ? sheetWidthMmBase : (columns * labelWidthMm) + ((columns - 1) * gapMm) + (pagePaddingMm * 2);
      const sheetHeightMm = isA4 ? sheetHeightMmBase : labelHeightMm + (pagePaddingMm * 2);
      return { isA4, labelWidthMm, labelHeightMm, sheetWidthMm, sheetHeightMm, pagePaddingMm, gapMm, columns, rows, labelsPerPage: Math.max(1, columns * rows) };
    };
    const qrPayload = (p) => {
      const ref = String(p.ref || "").trim().toUpperCase();
      const url = String(p.url || "").trim();
      if (!url) return "${DEFAULT_STORE_FALLBACK}/index.php?controller=search&s=" + encodeURIComponent(ref);
      if (url.length > 120) return "${DEFAULT_STORE_FALLBACK}/index.php?controller=search&s=" + encodeURIComponent(ref);
      return url;
    };
    const specs = (p) => {
      const out = [];
      const l = fmtDim(p.lengthCm), d = fmtDim(p.depthCm), h = fmtDim(p.heightCm), m = String(p.material || "").trim();
      if (l) out.push(["Longueur", l + " cm"]);
      if (d) out.push(["Profondeur", d + " cm"]);
      if (h) out.push(["Hauteur", h + " cm"]);
      if (m) out.push(["Revetement", m]);
      return out;
    };

    const layout = getLayout(format, data.printColumns);

    const createLabelNode = (p, idx) => {
      const wrap = document.createElement("div");
      wrap.className = "cut-wrap";
      wrap.innerHTML = '<span class="cut-mark tl"><i></i><b></b></span><span class="cut-mark tr"><i></i><b></b></span><span class="cut-mark bl"><i></i><b></b></span><span class="cut-mark br"><i></i><b></b></span>';

      const card = document.createElement("article");
      card.className = "label-card";
      card.style.width = layout.labelWidthMm + "mm";
      card.style.height = layout.labelHeightMm + "mm";

      const rows = specs(p);
      const hasCollection = String(p.collection || "").trim().length > 0;
      const promoPct = clampPromo(p.promoDiscountPct || 0);
      const hasPromoTemplate = String(p.templateType || "standard") === "promo" && promoPct > 0;
      const basePrice = Number(p.price || 0);
      const finalPrice = hasPromoTemplate ? Math.max(0, Math.round(basePrice * (1 - promoPct / 100))) : basePrice;
      const savings = Math.max(0, Math.round(basePrice - finalPrice));

      if (hasPromoTemplate) {
        card.className = "label-card promo";
        card.innerHTML = \`
          <div class="promo-brand-wrap">
            \${logoDataUrl ? '<img class="promo-logo" src="' + logoDataUrl + '" alt="logo" />' : '<div class="promo-brand">HOUSE.</div>'}
          </div>
          <div class="promo-banner">PROMO</div>
          <div class="promo-body">
            <div class="promo-product-title">\${String(p.designation || "").toUpperCase()}</div>
            \${hasCollection ? '<div class="promo-collection">' + String(p.collection || "").toUpperCase() + '</div>' : ''}
            \${rows.length ? '<div class="promo-meta">' + rows.map((row) => row[1]).join(' / ') + '</div>' : ''}
          </div>
          <div class="promo-rule"></div>
          <div class="promo-old-wrap">
            <div class="promo-old-price">\${fmtPrice(basePrice)}</div>
            <span class="promo-old-strike"></span>
          </div>
          <div class="promo-price-box">
            <div class="promo-main-price">\${fmtPrice(finalPrice)}</div>
          </div>
          <div class="promo-save-banner">ECONOMISEZ \${fmtPrice(savings)}</div>
          <div class="promo-footer">
            <div>
              <div class="title">Reference interne</div>
              <div class="promo-ref">\${String(p.ref || "-")}</div>
            </div>
            <div class="promo-qr-box"><div id="qr-\${idx}"></div></div>
          </div>
          <div class="barcode-wrap promo">
            <svg id="barcode-\${idx}"></svg>
          </div>
        \`;
        const ps = data.promoSettings || {};
        const titleEl = card.querySelector('.promo-product-title');
        if (titleEl) {
          const tLen = String(p.designation || '').length;
          const tBase = Number(ps.productTitleSize) || 1.15;
          titleEl.style.fontSize = tLen > 35 ? (tBase * 0.72).toFixed(2) + 'rem' : tLen > 25 ? (tBase * 0.87).toFixed(2) + 'rem' : tBase + 'rem';
        }
      } else {
        card.innerHTML = \`
          <div class="label-head">
            <div>\${logoDataUrl ? '<img class="logo" src="' + logoDataUrl + '" alt="logo" />' : '<div class="brand">HOUSE.</div>'}</div>
            <div class="qr-box"><div id="qr-\${idx}"></div></div>
          </div>
          <div class="title">Produit</div>
          <div class="product-title">\${String(p.designation || "").toUpperCase()}</div>
          \${hasCollection ? '<div class="collection">' + String(p.collection || "").toUpperCase() + '</div>' : ''}
          \${rows.length ? '<div class="divider"></div><div class="title">Specifications</div><div class="spec-grid" id="spec-' + idx + '"></div>' : ''}
          <div class="divider"></div>
          <div class="title">Reference Interne</div>
          <div class="ref">\${String(p.ref || "-")}</div>
          <div class="price-wrap">
            <div class="price">\${fmtPrice(finalPrice)}</div>
            <div class="price-sub">Scan QR pour voir la disponibilite en ligne</div>
          </div>
          <div class="barcode-wrap">
            <svg id="barcode-\${idx}"></svg>
            <div class="web-link">www.house-store.com</div>
          </div>
        \`;
      }

      wrap.appendChild(card);

      if (rows.length && !hasPromoTemplate) {
        const grid = card.querySelector("#spec-" + idx);
        rows.forEach(([k, v]) => {
          const kEl = document.createElement("div");
          kEl.className = "k";
          kEl.textContent = k;
          const vEl = document.createElement("div");
          vEl.className = "v";
          vEl.textContent = v;
          grid.appendChild(kEl);
          grid.appendChild(vEl);
        });
      }

      try {
        const barcodeEl = card.querySelector("#barcode-" + idx);
        if (barcodeEl) JsBarcode(barcodeEl, String(p.ref || ""), { format: "CODE128", width: 1, height: 30, displayValue: false, margin: 0 });
      } catch {}
      try {
        const qrTarget = card.querySelector("#qr-" + idx);
        new QRCode(qrTarget, { text: qrPayload(p), width: 84, height: 84, colorDark:"#000", colorLight:"#fff", correctLevel: QRCode.CorrectLevel.M });
      } catch {}

      return wrap;
    };

    const countEl = document.getElementById("pb-count");
    if (countEl) countEl.textContent = labels.length + " etiquette" + (labels.length > 1 ? "s" : "") + " a imprimer";

    const previewGrid = document.createElement("div");
    previewGrid.id = "preview-grid";

    for (let start = 0; start < labels.length; start += layout.labelsPerPage) {
      const pageLabels = labels.slice(start, start + layout.labelsPerPage);

      const item = document.createElement("div");
      item.className = "pv-item";
      const num = document.createElement("div");
      num.className = "pv-num";
      num.textContent = pageLabels.map((p, i) => (start + i + 1) + "/" + labels.length + " · " + String(p.ref || "")).join("   ");
      item.appendChild(num);

      const page = document.createElement("section");
      page.className = "print-page sheet";
      page.style.width = layout.sheetWidthMm + "mm";
      page.style.minHeight = layout.sheetHeightMm + "mm";

      const grid = document.createElement("div");
      grid.className = "sheet-grid";
      grid.style.width = layout.sheetWidthMm + "mm";
      grid.style.minHeight = layout.sheetHeightMm + "mm";
      grid.style.padding = layout.pagePaddingMm + "mm";
      grid.style.gridTemplateColumns = "repeat(" + layout.columns + ", " + layout.labelWidthMm + "mm)";
      grid.style.gridAutoRows = layout.labelHeightMm + "mm";
      grid.style.columnGap = layout.gapMm + "mm";
      grid.style.rowGap = layout.gapMm + "mm";

      pageLabels.forEach((p, offset) => {
        const slot = document.createElement("div");
        slot.className = "sheet-slot";
        slot.appendChild(createLabelNode(p, start + offset));
        grid.appendChild(slot);
      });

      page.appendChild(grid);
      item.appendChild(page);
      previewGrid.appendChild(item);
    }

    root.appendChild(previewGrid);
  </script>
</body>
</html>`;

    printWindow.document.open();
    printWindow.document.write(html);
    printWindow.document.close();
  }, [labelsToPrint, selectedFormat, logoDataUrl, promoSettings, printColumns, setError]);

  return (
    <div style={{ display: "grid", gap: 14 }}>
      <style>{`
        .hm-label-page{display:flex;align-items:flex-start;gap:24px;flex-wrap:nowrap;overflow-x:auto}
        .hm-panel{background:#fff;border:1px solid rgba(15,23,42,.1);border-radius:14px;padding:14px;min-width:350px;max-width:440px;box-shadow:0 10px 22px rgba(15,23,42,.06);flex-shrink:0}
        @media (max-width: 860px){
          /* Téléphone : panneau de réglages pleine largeur, aperçu en dessous (défile dans son cadre). */
          .hm-label-page{flex-direction:column;align-items:stretch;gap:14px;overflow-x:visible}
          .hm-panel{min-width:0;max-width:none;width:100%;box-sizing:border-box}
          .hm-preview-wrap{overflow-x:auto;width:100%;box-sizing:border-box}
          .hm-panel input:not([type=checkbox]):not([type=radio]),.hm-panel select{font-size:16px;max-width:100%}
          .hm-panel button{min-height:40px}
        }
        .hm-title{margin:0;font-size:16px;font-weight:800;color:#1f2937}
        .hm-sub{margin-top:4px;font-size:11px;color:#64748b}
        .hm-row{display:grid;gap:6px;margin-top:12px}
        .hm-row label{font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#64748b}
        .hm-tabs{margin-top:12px;display:inline-flex;gap:6px;padding:4px;border:1px solid rgba(15,23,42,.12);background:#f8fafc;border-radius:10px}
        .hm-tab-btn{height:34px;padding:0 12px;border-radius:8px;border:1px solid transparent;background:transparent;color:#334155;font-size:12px;font-weight:800;cursor:pointer}
        .hm-tab-btn.active{background:#111827;color:#fff;border-color:#111827}
        .hm-inline{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
        .hm-input,.hm-select{height:38px;border:1px solid rgba(15,23,42,.16);border-radius:9px;padding:0 10px;background:#fff;color:#111827;font-size:13px;font-family:inherit}
        .hm-input{width:100%}
        .hm-select{min-width:220px}
        .hm-btn{height:38px;border:1px solid #111827;border-radius:9px;background:#111827;color:#fff;font-size:12px;font-weight:800;letter-spacing:.03em;padding:0 12px;cursor:pointer}
        .hm-btn.alt{background:#fff;color:#111827}
        .hm-btn:disabled{opacity:.6;cursor:not-allowed}
        .hm-alert{margin-top:10px;font-size:12px;border-radius:9px;padding:8px 10px}
        .hm-alert.err{border:1px solid rgba(220,38,38,.25);background:rgba(220,38,38,.08);color:#b91c1c}
        .hm-alert.ok{border:1px solid rgba(22,163,74,.25);background:rgba(22,163,74,.08);color:#166534}
        .hm-suggestions{margin-top:6px;border:1px solid rgba(15,23,42,.12);border-radius:9px;background:#fff;max-height:180px;overflow:auto}
        .hm-suggestion{width:100%;border:0;border-bottom:1px solid rgba(15,23,42,.08);background:#fff;text-align:left;padding:8px 10px;cursor:pointer}
        .hm-suggestion:last-child{border-bottom:0}
        .hm-suggestion b{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px}
        .hm-suggestion span{display:block;font-size:11px;color:#64748b;margin-top:2px}
        .hm-queue{margin-top:12px;border:1px solid rgba(15,23,42,.1);border-radius:10px;overflow:hidden}
        .hm-queue table{width:100%;border-collapse:collapse;font-size:12px}
        .hm-queue th,.hm-queue td{border-bottom:1px solid rgba(15,23,42,.08);padding:7px 8px;vertical-align:middle;text-align:left}
        .hm-queue th{background:#f8fafc;font-size:10px;text-transform:uppercase;letter-spacing:.08em;color:#64748b}
        .hm-queue tr:last-child td{border-bottom:0}
        .hm-queue tbody tr{cursor:pointer}
        .hm-queue tbody tr.active{background:rgba(15,23,42,.05)}
        .hm-qty{width:64px;height:30px;border:1px solid rgba(15,23,42,.16);border-radius:8px;padding:0 8px}
        .hm-promo-list{margin-top:12px;border:1px solid rgba(15,23,42,.1);border-radius:10px;overflow:hidden;max-height:280px;overflow-y:auto}
        .hm-promo-row{display:grid;grid-template-columns:auto 1fr auto;gap:8px;align-items:center;padding:7px 8px;border-bottom:1px solid rgba(15,23,42,.08)}
        .hm-promo-row:last-child{border-bottom:0}
        .hm-list-toolbar{margin-top:12px;display:grid;gap:8px}
        .hm-list-meta{font-size:11px;color:#64748b}
        .hm-pagination{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-top:10px}
        .hm-pagination-info{font-size:11px;color:#64748b}
        .hm-preview-wrap{background:#eef2f7;border:1px solid rgba(15,23,42,.08);border-radius:14px;padding:14px;flex:1;min-width:0}
        .hm-preview-head{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px}
        .hm-preview-title{font-size:13px;font-weight:800;color:#1f2937}
        .hm-preview-meta{font-size:11px;color:#64748b}
        .hm-preview-nav{display:flex;gap:8px;align-items:center}
        .hm-preview-strip{display:flex;gap:6px;overflow-x:auto;overflow-y:hidden;padding-top:12px;padding-bottom:4px;margin-top:12px;border-top:1px solid rgba(15,23,42,.08)}
        .hm-preview-pill{flex:0 0 auto;min-width:90px;max-width:150px;border:1px solid rgba(15,23,42,.12);background:#fff;border-radius:8px;padding:6px 8px;text-align:left;cursor:pointer}
        .hm-preview-pill.active{border-color:#111827;background:#111827;color:#fff}
        .hm-preview-pill-ref{display:block;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:10px;font-weight:800}
        .hm-preview-pill-name{display:block;margin-top:2px;font-size:10px;line-height:1.2;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .hm-preview-pill-meta{display:block;margin-top:2px;font-size:9px;opacity:.75}
        .hm-cut-wrap{position:relative;display:inline-flex}
        .hm-cut-mark{position:absolute;width:20px;height:20px;pointer-events:none}
        .hm-cut-mark i,.hm-cut-mark b{position:absolute;display:block;background:#111}
        .hm-cut-mark i{height:1px;width:20px}
        .hm-cut-mark b{width:1px;height:20px}
        .hm-cut-mark.tl{left:-12px;top:-12px}.hm-cut-mark.tl i{left:0;top:0}.hm-cut-mark.tl b{left:0;top:0}
        .hm-cut-mark.tr{right:-12px;top:-12px}.hm-cut-mark.tr i{right:0;top:0}.hm-cut-mark.tr b{right:0;top:0}
        .hm-cut-mark.bl{left:-12px;bottom:-12px}.hm-cut-mark.bl i{left:0;bottom:0}.hm-cut-mark.bl b{left:0;bottom:0}
        .hm-cut-mark.br{right:-12px;bottom:-12px}.hm-cut-mark.br i{right:0;bottom:0}.hm-cut-mark.br b{right:0;bottom:0}
        .hm-label-card{background:#fff;border:1px solid #d1d5db;box-shadow:0 8px 26px rgba(15,23,42,.14);padding:8mm;display:flex;flex-direction:column;color:#000}
        .hm-label-head{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:6mm}
        .hm-brand{font-family:Georgia,'Times New Roman',serif;font-size:1.8rem;font-weight:700;line-height:1}
        .hm-brand-sub{margin-top:1.5mm;font-size:8px;text-transform:uppercase;letter-spacing:.2em;font-weight:600;color:#444}
        .hm-logo{display:block;max-width:30mm;max-height:14mm;object-fit:contain}
        .hm-qr-box{width:23mm;height:23mm;border:1px solid #111;display:flex;align-items:center;justify-content:center;padding:1.4mm;background:#fff}
        .hm-qr-box img{width:100%;height:100%;object-fit:contain;display:block;image-rendering:pixelated}
        .hm-qr-placeholder{font-size:10px;font-weight:700;color:#666}
        .hm-label-block-title{font-size:8px;text-transform:uppercase;letter-spacing:.2em;color:#666;font-weight:700;margin-bottom:2mm}
        .hm-product-title{font-size:1.45rem;line-height:1.12;font-weight:300;text-transform:uppercase}
        .hm-collection{margin-top:1.4mm;font-size:10px;font-weight:700;color:#9ca3af;text-transform:uppercase}
        .hm-divider{border-top:.5pt solid #000;margin:4.2mm 0}
        .hm-spec-grid{display:grid;grid-template-columns:34mm 1fr;gap:1.1mm 2.2mm;font-size:12px}
        .hm-spec-grid div:nth-child(odd){color:#444;font-weight:400}
        .hm-spec-grid div:nth-child(even){font-weight:700}
        .hm-ref{font-size:22px;font-weight:800;letter-spacing:.04em;margin-top:1mm}
        .hm-price-wrap{margin-top:auto;text-align:center;border-top:1px solid #000;border-bottom:1px solid #000;padding:4mm 0}
        .hm-price-wrap.promo{border-top:1.6px solid #b91c1c;border-bottom:1.6px solid #b91c1c;background:#fff7f7}
        .hm-promo-chip{display:inline-block;margin-bottom:1.5mm;padding:1.1mm 2.2mm;border-radius:999px;background:#b91c1c;color:#fff;font-size:8px;font-weight:800;letter-spacing:.1em}
        .hm-price-old{font-size:10px;color:#6b7280;text-decoration:line-through;letter-spacing:.04em;margin-bottom:1mm}
        .hm-price{font-size:2.1rem;font-weight:800;letter-spacing:-.05em;line-height:1}
        .hm-price-sub{margin-top:1.4mm;font-size:7px;letter-spacing:.13em;text-transform:uppercase;color:#666;font-weight:700;font-style:italic}
        .hm-barcode-wrap{margin-top:4mm;text-align:center}
        .hm-web-link{margin-top:3mm;font-size:8px;letter-spacing:.14em;color:#d1d5db;text-transform:uppercase}
        .hm-label-card.promo{padding:0;overflow:hidden}
        .hm-promo-brand-wrap{padding:4mm 7mm 3mm;text-align:center}
        .hm-promo-brand{font-family:Georgia,'Times New Roman',serif;font-size:1.8rem;font-weight:700;line-height:1}
        .hm-promo-brand-sub{margin-top:1.5mm;font-size:8px;letter-spacing:.2em;font-weight:700}
        .hm-promo-logo{display:block;max-width:34mm;max-height:14mm;object-fit:contain;margin:0 auto}
        .hm-promo-banner{background:#000;color:#fff;text-align:center;font-size:3.8rem;font-weight:900;letter-spacing:.05em;line-height:1;padding:4mm 0 3mm}
        .hm-promo-body{padding:5mm 8mm 4mm;text-align:center}
        .hm-promo-product-title{font-size:1.15rem;line-height:1.12;font-weight:900;text-transform:uppercase}
        .hm-promo-collection{margin-top:2mm;font-size:10px;letter-spacing:.12em;font-weight:800;text-transform:uppercase}
        .hm-promo-meta{margin-top:2mm;font-size:9px;letter-spacing:.08em;color:#475569;text-transform:uppercase}
        .hm-promo-rule{margin:0 8mm;border-top:.5pt solid #111}
        .hm-promo-old-wrap{position:relative;padding:5mm 8mm 4mm;text-align:center}
        .hm-promo-old-price{font-size:1.85rem;font-weight:900;letter-spacing:-.05em;line-height:1}
        .hm-promo-old-strike{position:absolute;left:17mm;right:17mm;top:50%;height:2px;background:#c1121f;transform:rotate(-8deg)}
        .hm-promo-price-box{background:#c1121f;color:#fff;padding:6mm 6mm 5mm;text-align:center}
        .hm-promo-main-price{font-size:3.6rem;font-weight:900;letter-spacing:-.08em;line-height:1}
        .hm-promo-save-banner{background:#000;color:#fff;text-align:center;padding:3mm 6mm;font-size:1rem;font-weight:900;letter-spacing:.04em}
        .hm-promo-footer{display:grid;grid-template-columns:1fr 26mm;gap:5mm;align-items:end;padding:5mm 8mm 2mm}
        .hm-promo-ref{font-size:1.7rem;font-weight:900;letter-spacing:.04em;line-height:1.05;margin-top:2mm}
        .hm-promo-qr-box{width:26mm;height:26mm;border:1px solid #111;display:flex;align-items:center;justify-content:center;padding:1.5mm;background:#fff;box-sizing:border-box}
        .hm-promo-qr-box img{width:100%;height:100%;object-fit:contain;display:block;image-rendering:pixelated}
        .hm-barcode-wrap.promo{margin-top:auto;padding:2mm 8mm 4mm}
      `}</style>

      <section className="hm-label-page">
        <div className="hm-panel">
          <h3 className="hm-title">Etiquettes produit</h3>
          <div className="hm-sub">Recherche rapide + impression etiquette seule + QR fiche produit.</div>

          <div className="hm-row">
            <label>Format etiquette</label>
            <div className="hm-inline">
              <select
                className="hm-select"
                value={formatId}
                onChange={(e) => setFormatId(String(e.target.value || FORMAT_PRESETS[0].id))}
              >
                {FORMAT_PRESETS.map((fmt) => (
                  <option key={fmt.id} value={fmt.id}>{fmt.label}</option>
                ))}
              </select>
              <button
                type="button"
                className="hm-btn alt"
                onClick={() => {
                  setPrinterName(selectedFormat.defaultPrinter);
                  setPrinterManuallyEdited(false);
                }}
              >
                Defaut format
              </button>
            </div>
          </div>

          {selectedFormat.id !== "A4" ? (
            <div className="hm-row">
              <label>Etiquettes cote a cote (impression)</label>
              <div className="hm-inline">
                {[1, 2, 3].map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setPrintColumns(n)}
                    style={{
                      width: 32, height: 32, borderRadius: 6, border: "1px solid",
                      borderColor: printColumns === n ? "#111827" : "rgba(15,23,42,.16)",
                      background: printColumns === n ? "#111827" : "#fff",
                      color: printColumns === n ? "#fff" : "#334155",
                      fontSize: 13, fontWeight: 700, cursor: "pointer",
                    }}
                  >{n}</button>
                ))}
              </div>
            </div>
          ) : null}

          <div className="hm-row">
            <label>Imprimante conseillee</label>
            <input
              className="hm-input"
              value={printerName}
              onChange={(e) => {
                setPrinterName(String(e.target.value || ""));
                setPrinterManuallyEdited(true);
              }}
              placeholder="Nom imprimante"
            />
          </div>

          <div className="hm-row">
            <label>Logo</label>
            <div className="hm-inline">
              <input type="file" accept="image/*" onChange={handleLogoFileChange} />
              {logoFileName ? <span style={{ fontSize: 11, color: "#64748b" }}>{logoFileName}</span> : null}
              {logoDataUrl ? (
                <button
                  type="button"
                  className="hm-btn alt"
                  onClick={() => {
                    setLogoDataUrl("");
                    setLogoFileName("");
                  }}
                >
                  Retirer logo
                </button>
              ) : null}
            </div>
          </div>

          <div className="hm-row">
            <button
              type="button"
              style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%", background: "none", border: "1px solid rgba(15,23,42,.14)", borderRadius: 8, padding: "7px 10px", cursor: "pointer", fontSize: 12, fontWeight: 700, color: "#334155" }}
              onClick={() => setShowPromoSettings((p) => !p)}
            >
              <span>Polices &amp; espacements — étiquette promo</span>
              <span style={{ fontSize: 10, opacity: .7 }}>{showPromoSettings ? "▲ Fermer" : "▼ Régler"}</span>
            </button>
            {showPromoSettings ? (
              <div style={{ border: "1px solid rgba(15,23,42,.1)", borderRadius: 10, padding: "10px 12px", display: "grid", gap: 7, background: "#f8fafc" }}>
                <div style={{ fontSize: 10, fontWeight: 800, textTransform: "uppercase", letterSpacing: ".08em", color: "#64748b" }}>Tailles de police (rem)</div>
                {[
                  ["Titre produit", "productTitleSize", 0.05, 0.5, 3.0],
                  ["Bandeau PROMO", "bannerFontSize", 0.1, 1.0, 7.0],
                  ["Prix promo (rouge)", "mainPriceSize", 0.1, 1.0, 7.0],
                  ["Ancien prix barré", "oldPriceSize", 0.05, 0.5, 4.0],
                  ["ECONOMISEZ", "saveBannerFontSize", 0.05, 0.5, 3.0],
                ].map(([label, key, step, min, max]) => (
                  <div key={key} style={{ display: "grid", gridTemplateColumns: "1fr 64px 26px", gap: 5, alignItems: "center" }}>
                    <span style={{ fontSize: 11, color: "#334155" }}>{label}</span>
                    <input type="number" style={{ height: 27, border: "1px solid rgba(15,23,42,.16)", borderRadius: 6, padding: "0 5px", fontSize: 12, textAlign: "right", width: "100%", background: "#fff" }} value={promoSettings[key]} step={step} min={min} max={max} onChange={(e) => updatePromoSetting(key, e.target.value)} />
                    <span style={{ fontSize: 10, color: "#94a3b8" }}>rem</span>
                  </div>
                ))}
                <div style={{ fontSize: 10, fontWeight: 800, textTransform: "uppercase", letterSpacing: ".08em", color: "#64748b", marginTop: 4 }}>Espacements (mm)</div>
                {[
                  ["Corps produit — haut", "bodyPadT", 0.5, 0, 20],
                  ["Corps produit — bas", "bodyPadB", 0.5, 0, 20],
                  ["Prix rouge — haut", "priceBoxPadT", 0.5, 0, 20],
                  ["Prix rouge — bas", "priceBoxPadB", 0.5, 0, 20],
                  ["Economisez — pad", "saveBannerPad", 0.5, 0, 15],
                  ["Pied de page — haut", "footerPadT", 0.5, 0, 20],
                  ["Pied de page — bas", "footerPadB", 0.5, 0, 15],
                  ["QR code (taille)", "qrSize", 1, 15, 40],
                  ["Code-barres — bas", "barcodePadB", 0.5, 0, 20],
                ].map(([label, key, step, min, max]) => (
                  <div key={key} style={{ display: "grid", gridTemplateColumns: "1fr 64px 26px", gap: 5, alignItems: "center" }}>
                    <span style={{ fontSize: 11, color: "#334155" }}>{label}</span>
                    <input type="number" style={{ height: 27, border: "1px solid rgba(15,23,42,.16)", borderRadius: 6, padding: "0 5px", fontSize: 12, textAlign: "right", width: "100%", background: "#fff" }} value={promoSettings[key]} step={step} min={min} max={max} onChange={(e) => updatePromoSetting(key, e.target.value)} />
                    <span style={{ fontSize: 10, color: "#94a3b8" }}>mm</span>
                  </div>
                ))}
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 4 }}>
                  <button type="button" className="hm-btn alt" style={{ height: 27, fontSize: 11, padding: "0 10px" }} onClick={resetPromoSettings}>Réinitialiser</button>
                  <span style={{ fontSize: 10, color: "#94a3b8" }}>✓ Sauvegardé automatiquement</span>
                </div>
              </div>
            ) : null}
          </div>

          <div className="hm-tabs">
            <button
              type="button"
              className={`hm-tab-btn${labelsTab === "search" ? " active" : ""}`}
              onClick={() => setLabelsTab("search")}
            >
              Recherche
            </button>
            <button
              type="button"
              className={`hm-tab-btn${labelsTab === "promos" ? " active" : ""}`}
              onClick={() => setLabelsTab("promos")}
            >
              Promotions en cours
            </button>
          </div>

          {labelsTab === "search" ? (
            <div className="hm-row">
              <label>Recherche Sage (reference ou designation)</label>
              <div className="hm-inline">
                <input
                  className="hm-input"
                  style={{ maxWidth: 260 }}
                  value={query}
                  onChange={(e) => {
                    const next = String(e.target.value || "");
                    setQuery(next);
                    setRefInput(next);
                    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
                    searchTimerRef.current = setTimeout(() => {
                      fetchSuggestions(next);
                    }, SEARCH_DEBOUNCE_MS);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      onAddFromRef();
                    }
                  }}
                  placeholder="Ex: 952110"
                />
                <button type="button" className="hm-btn" onClick={onAddFromRef} disabled={loading || !normalizeRef(refInput)}>
                  {loading ? "Chargement..." : "Ajouter"}
                </button>
              </div>
              {searchLoading ? <div style={{ fontSize: 11, color: "#64748b" }}>Recherche...</div> : null}
              {suggestions.length > 0 ? (
                <div className="hm-suggestions">
                  {suggestions.map((row, idx) => (
                    <button
                      type="button"
                      className="hm-suggestion"
                      key={`sugg-${row?.ref || row?.AR_Ref || idx}`}
                      onClick={() => onSelectSuggestion(row)}
                    >
                      <b>{normalizeRef(row?.ref || row?.AR_Ref || "-")}</b>
                      <span>{String(row?.designation || row?.AR_Design || "-")}</span>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : (
            <div className="hm-row">
              <label>Promotion active</label>
              <div className="hm-inline">
                <select
                  className="hm-select"
                  value={Number(selectedPromo?.id || 0)}
                  onChange={(e) => setActivePromoId(Number(e.target.value || 0))}
                  disabled={promotionsLoading || activePromotions.length === 0}
                >
                  {activePromotions.length === 0 ? (
                    <option value={0}>Aucune promotion active</option>
                  ) : (
                    activePromotions.map((promo) => (
                      <option key={`label-promo-${promo?.id}`} value={Number(promo?.id || 0)}>
                        {`${String(promo?.intitule || `Promo #${promo?.id || ""}`).trim()} (-${clampPromoDiscount(promo?.remise || 0)}%)`}
                      </option>
                    ))
                  )}
                </select>
                <button type="button" className="hm-btn alt" onClick={loadActivePromotions} disabled={promotionsLoading}>
                  {promotionsLoading ? "Actualisation..." : "Actualiser"}
                </button>
              </div>
              <div style={{ fontSize: 11, color: "#64748b" }}>
                {selectedPromo
                  ? `${Math.max(0, promoSelectedRefs.size)} référence(s) sélectionnée(s) sur ${promoRefs.length}.`
                  : "Choisissez une promotion active pour charger ses références."}
              </div>
              <div className="hm-list-toolbar">
                <input
                  className="hm-input"
                  value={promoRefsQuery}
                  onChange={(e) => setPromoRefsQuery(String(e.target.value || ""))}
                  placeholder="Rechercher dans les references promo"
                />
                <div className="hm-list-meta">
                  {filteredPromoRefs.length === promoRefs.length
                    ? `${filteredPromoRefs.length} reference(s) visibles`
                    : `${filteredPromoRefs.length} reference(s) visibles sur ${promoRefs.length}`}
                </div>
              </div>
              <div className="hm-inline">
                <button
                  type="button"
                  className="hm-btn alt"
                  onClick={() => {
                    setPromoSelectedRefs((prev) => {
                      const next = new Set(prev);
                      filteredPromoRefs.forEach((row) => {
                        const ref = normalizeRef(row?.ref || "");
                        if (ref) next.add(ref);
                      });
                      return next;
                    });
                  }}
                  disabled={promoRefsLoading || filteredPromoRefs.length === 0}
                >
                  Tout sélectionner
                </button>
                <button
                  type="button"
                  className="hm-btn alt"
                  onClick={() => {
                    setPromoSelectedRefs((prev) => {
                      const next = new Set(prev);
                      filteredPromoRefs.forEach((row) => {
                        const ref = normalizeRef(row?.ref || "");
                        if (ref) next.delete(ref);
                      });
                      return next;
                    });
                  }}
                  disabled={promoRefsLoading || filteredPromoRefs.length === 0}
                >
                  Tout désélectionner
                </button>
                <button
                  type="button"
                  className="hm-btn"
                  onClick={addSelectedPromoRefsToQueue}
                  disabled={loading || promoRefsLoading || promoSelectedRefs.size === 0}
                >
                  {loading ? "Ajout..." : "Ajouter sélection promo"}
                </button>
              </div>
              <div className="hm-promo-list">
                {promoRefsLoading ? (
                  <div style={{ padding: "10px 12px", fontSize: 12, color: "#64748b" }}>Chargement des références promo...</div>
                ) : promoRefs.length === 0 ? (
                  <div style={{ padding: "10px 12px", fontSize: 12, color: "#64748b" }}>Aucune référence sur cette promotion.</div>
                ) : filteredPromoRefs.length === 0 ? (
                  <div style={{ padding: "10px 12px", fontSize: 12, color: "#64748b" }}>Aucun resultat pour cette recherche.</div>
                ) : (
                  promoRefsPageData.items.map((row, idx) => {
                    const ref = normalizeRef(row?.ref || "");
                    const checked = promoSelectedRefs.has(ref);
                    return (
                      <label className="hm-promo-row" key={`promo-ref-${ref || idx}`}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => togglePromoRefSelection(ref, !!e.target.checked)}
                        />
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace", fontSize: 12, fontWeight: 700 }}>{ref || "-"}</div>
                          <div style={{ fontSize: 11, color: "#64748b", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                            {String(row?.designation || "-").toUpperCase()}
                          </div>
                        </div>
                        <div style={{ fontSize: 11, color: "#475569", fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" }}>
                          {Number(row?.qtyDuring || 0)} v.
                        </div>
                      </label>
                    );
                  })
                )}
              </div>
              {filteredPromoRefs.length > 0 ? (
                <div className="hm-pagination">
                  <div className="hm-pagination-info">
                    Page {promoRefsPageData.page} / {promoRefsPageData.totalPages}
                  </div>
                  <div className="hm-inline">
                    <button
                      type="button"
                      className="hm-btn alt"
                      disabled={promoRefsPageData.page <= 1}
                      onClick={() => setPromoRefsPage((prev) => Math.max(1, prev - 1))}
                    >
                      Precedente
                    </button>
                    <button
                      type="button"
                      className="hm-btn alt"
                      disabled={promoRefsPageData.page >= promoRefsPageData.totalPages}
                      onClick={() => setPromoRefsPage((prev) => Math.min(promoRefsPageData.totalPages, prev + 1))}
                    >
                      Suivante
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          )}

          {promotionsError ? <div className="hm-alert err">{promotionsError}</div> : null}
          {error ? <div className="hm-alert err">{error}</div> : null}
          {info ? <div className="hm-alert ok">{info}</div> : null}

          <div className="hm-queue">
            <div className="hm-list-toolbar" style={{ padding: "10px 10px 0" }}>
              <input
                className="hm-input"
                value={queueQuery}
                onChange={(e) => setQueueQuery(String(e.target.value || ""))}
                placeholder="Rechercher dans la selection"
              />
              <div className="hm-list-meta">
                {filteredQueueEntries.length === queue.length
                  ? `${filteredQueueEntries.length} ligne(s) visibles`
                  : `${filteredQueueEntries.length} ligne(s) visibles sur ${queue.length}`}
              </div>
            </div>
            <table>
              <thead>
                <tr>
                  <th>Ref</th>
                  <th>Designation</th>
                  <th>Template</th>
                  <th>Qte</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {queuePageData.items.map(({ entry, index: idx }) => (
                  <tr
                    key={`queue-${entry?.product?.ref || idx}`}
                    className={idx === previewIndex ? "active" : ""}
                    onClick={() => setPreviewIndex(idx)}
                  >
                    <td style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace", fontWeight: 700 }}>
                      {entry?.product?.ref || "-"}
                    </td>
                    <td>{String(entry?.product?.designation || "-").toUpperCase()}</td>
                    <td style={{ fontSize: 11 }}>
                      {String(entry?.templateType || "standard") === "promo"
                        ? `Promo -${clampPromoDiscount(entry?.promoDiscountPct || 0)}%`
                        : "Standard"}
                    </td>
                    <td>
                      <input
                        type="number"
                        className="hm-qty"
                        min={1}
                        max={999}
                        value={Math.max(1, Number(entry?.copies || 1))}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => {
                          const nextValue = Math.max(1, Math.min(999, Number(e.target.value || 1)));
                          setQueue((prev) => {
                            const next = [...prev];
                            next[idx] = { ...next[idx], copies: nextValue };
                            return next;
                          });
                        }}
                      />
                    </td>
                    <td>
                      <button
                        type="button"
                        className="hm-btn alt"
                        style={{ height: 30, padding: "0 8px", fontSize: 11 }}
                        onClick={(e) => {
                          e.stopPropagation();
                          setQueue((prev) => prev.filter((_, i) => i !== idx));
                        }}
                      >
                        Retirer
                      </button>
                    </td>
                  </tr>
                ))}
                {queue.length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ color: "#64748b", fontSize: 11 }}>
                      Aucune reference selectionnee.
                    </td>
                  </tr>
                ) : filteredQueueEntries.length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ color: "#64748b", fontSize: 11 }}>
                      Aucun resultat pour cette recherche.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
          {filteredQueueEntries.length > 0 ? (
            <div className="hm-pagination">
              <div className="hm-pagination-info">
                Page {queuePageData.page} / {queuePageData.totalPages}
              </div>
              <div className="hm-inline">
                <button
                  type="button"
                  className="hm-btn alt"
                  disabled={queuePageData.page <= 1}
                  onClick={() => setQueuePage((prev) => Math.max(1, prev - 1))}
                >
                  Precedente
                </button>
                <button
                  type="button"
                  className="hm-btn alt"
                  disabled={queuePageData.page >= queuePageData.totalPages}
                  onClick={() => setQueuePage((prev) => Math.min(queuePageData.totalPages, prev + 1))}
                >
                  Suivante
                </button>
              </div>
            </div>
          ) : null}

          <div className="hm-inline" style={{ marginTop: 12 }}>
            <button
              type="button"
              className="hm-btn"
              disabled={labelsToPrint.length === 0}
              onClick={handlePrintLabelsOnly}
            >
              Imprimer etiquettes ({labelsToPrint.length})
            </button>
            <button
              type="button"
              className="hm-btn alt"
              onClick={() => {
                setQueue([]);
                setPreviewIndex(0);
                setError("");
                setInfo("");
              }}
            >
              Vider la selection
            </button>
          </div>
        </div>

        <div className="hm-preview-wrap">
          <div className="hm-preview-head">
            <div>
              <div className="hm-preview-title">Apercu de la selection</div>
              <div className="hm-preview-meta">
                {queue.length > 0
                  ? `Modele ${previewIndex + 1} sur ${queue.length} · ${labelsToPrint.length} etiquette(s) a imprimer`
                  : "Ajoutez des references pour generer les apercus."}
              </div>
            </div>
            <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
              <div style={{ display: "flex", gap: 3, alignItems: "center" }}>
                <span style={{ fontSize: 11, color: "#64748b", marginRight: 2 }}>Vue</span>
                {[1, 2, 3, 4, 5].map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setPreviewCount(n)}
                    style={{
                      width: 26, height: 26, borderRadius: 5, border: "1px solid",
                      borderColor: previewCount === n ? "#111827" : "rgba(15,23,42,.16)",
                      background: previewCount === n ? "#111827" : "#fff",
                      color: previewCount === n ? "#fff" : "#334155",
                      fontSize: 11, fontWeight: 700, cursor: "pointer", lineHeight: 1,
                    }}
                  >{n}</button>
                ))}
              </div>
              <div className="hm-preview-nav">
                <button
                  type="button"
                  className="hm-btn alt"
                  disabled={queue.length <= 1}
                  onClick={() => setPreviewIndex((prev) => (queue.length ? (prev - 1 + queue.length) % queue.length : 0))}
                >
                  Precedente
                </button>
                <button
                  type="button"
                  className="hm-btn alt"
                  disabled={queue.length <= 1}
                  onClick={() => setPreviewIndex((prev) => (queue.length ? (prev + 1) % queue.length : 0))}
                >
                  Suivante
                </button>
              </div>
            </div>
          </div>

          {queue.length > 0 ? (
            <>
              <div style={{ display: "flex", gap: previewCount > 1 ? 12 : 0, alignItems: "flex-start", overflowX: "auto", paddingBottom: 4 }}>
                {Array.from({ length: Math.min(previewCount, queue.length) }, (_, i) => {
                  const qi = (previewIndex + i) % queue.length;
                  const qEntry = queue[qi];
                  if (!qEntry?.product) return null;
                  const zf = previewCount === 1 ? 1 : previewCount === 2 ? 0.88 : previewCount === 3 ? 0.72 : previewCount === 4 ? 0.6 : 0.5;
                  return (
                    <div key={`mprev-${i}`} style={{ flexShrink: 0 }}>
                      <div className="hm-cut-wrap" style={{ zoom: zf }}>
                        <span className="hm-cut-mark tl"><i></i><b></b></span>
                        <span className="hm-cut-mark tr"><i></i><b></b></span>
                        <span className="hm-cut-mark bl"><i></i><b></b></span>
                        <span className="hm-cut-mark br"><i></i><b></b></span>
                        <LabelCard
                          product={qEntry.product}
                          format={selectedFormat}
                          logoDataUrl={logoDataUrl}
                          templateType={qEntry?.templateType || "standard"}
                          promoDiscountPct={qEntry?.promoDiscountPct || 0}
                          promoSettings={promoSettings}
                        />
                      </div>
                      {previewCount > 1 && (
                        <div style={{ textAlign: "center", fontSize: 10, color: "#64748b", marginTop: 3 }}>
                          {qEntry.product.ref}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {filteredQueueEntries.length > 1 ? (
                <div className="hm-preview-strip">
                  {filteredQueueEntries.map(({ entry, index: idx }) => (
                    <button
                      key={`preview-pill-${entry?.product?.ref || idx}`}
                      type="button"
                      className={`hm-preview-pill${idx === previewIndex ? " active" : ""}`}
                      onClick={() => setPreviewIndex(idx)}
                    >
                      <span className="hm-preview-pill-ref">{entry?.product?.ref || "-"}</span>
                      <span className="hm-preview-pill-name">{String(entry?.product?.designation || "-").toUpperCase()}</span>
                      <span className="hm-preview-pill-meta">
                        {String(entry?.templateType || "standard") === "promo"
                          ? `Promo -${clampPromoDiscount(entry?.promoDiscountPct || 0)}%`
                          : "Standard"}
                      </span>
                    </button>
                  ))}
                </div>
              ) : null}
            </>
          ) : (
            <div style={{ width: "70mm", minHeight: "120mm", display: "grid", placeItems: "center", color: "#64748b", fontSize: 12 }}>
              Previsualisation etiquette
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
