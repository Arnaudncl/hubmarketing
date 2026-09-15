import React, { useState, useEffect, useMemo, useCallback } from "react";

const API = "/api";
const REMOTION_BATCH_URL = "http://localhost:4001/";

const fmtPrice = (val, decimals = 0) => {
  const n = parseFloat(String(val || 0).replace(",", ".")) || 0;
  return n.toFixed(decimals).replace(".", ",") + " F";
};

const calcDiscountPrice = (price, pct) => {
  const p = parseFloat(String(price || 0)) || 0;
  const d = parseFloat(String(pct || 0)) || 0;
  return p * (1 - d / 100);
};

// ── Styles ────────────────────────────────────────────────────────────────────
const S = {
  root: {
    display: "flex", height: "100%", overflow: "hidden",
    background: "#f4f6f9", fontFamily: "'Outfit','Segoe UI',sans-serif", fontSize: 13,
    color: "#1f2d3d",
  },
  left: {
    width: 380, flexShrink: 0, display: "flex", flexDirection: "column",
    borderRight: "1px solid rgba(28,41,58,.10)", background: "#fff", overflow: "hidden",
  },
  right: {
    flex: 1, display: "flex", flexDirection: "column", overflow: "hidden",
  },
  panelHeader: {
    padding: "16px 20px 12px", borderBottom: "1px solid rgba(28,41,58,.08)",
    fontWeight: 700, fontSize: 11, letterSpacing: 1.5, textTransform: "uppercase",
    color: "#7b8c9f",
  },
  sectionTitle: {
    fontSize: 10, fontWeight: 700, letterSpacing: 1.5, textTransform: "uppercase",
    color: "#9aa9b7", marginBottom: 10, marginTop: 4,
  },
  input: {
    width: "100%", padding: "8px 10px", border: "1px solid rgba(28,41,58,.12)",
    borderRadius: 8, fontSize: 13, outline: "none", background: "#f8fafc",
    boxSizing: "border-box", color: "#1f2d3d",
  },
  badge: (color) => ({
    display: "inline-block", padding: "2px 8px", borderRadius: 999,
    fontSize: 10, fontWeight: 700, background: color + "22", color: color,
  }),
  btn: (primary) => ({
    padding: primary ? "11px 20px" : "9px 16px",
    borderRadius: 9, border: "none", cursor: "pointer", fontWeight: 700,
    fontSize: primary ? 13 : 12,
    background: primary ? "#1f2d3d" : "#f0f3f8",
    color: primary ? "#fff" : "#4c6278",
    letterSpacing: primary ? 0.5 : 0,
  }),
};

// ── Product row ───────────────────────────────────────────────────────────────
function ProductRow({ product, selected, onToggle, discountPct }) {
  const discounted = calcDiscountPrice(product.priceSageTtc, discountPct);
  return (
    <div
      onClick={() => onToggle(product.ref)}
      style={{
        display: "flex", alignItems: "center", gap: 10, padding: "8px 12px",
        cursor: "pointer", borderBottom: "1px solid rgba(28,41,58,.05)",
        background: selected ? "rgba(46,124,246,.06)" : "transparent",
        transition: "background .12s",
      }}
    >
      <div style={{
        width: 16, height: 16, borderRadius: 4, flexShrink: 0,
        border: `2px solid ${selected ? "#2e7cf6" : "rgba(28,41,58,.2)"}`,
        background: selected ? "#2e7cf6" : "transparent",
        display: "flex", alignItems: "center", justifyContent: "center",
      }}>
        {selected && <span style={{ color: "#fff", fontSize: 10, lineHeight: 1 }}>✓</span>}
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontWeight: 600, fontSize: 12, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
          {product.name}
        </div>
        <div style={{ fontSize: 10, color: "#7b8c9f", marginTop: 1 }}>
          {product.ref}{product.dimensions ? ` · ${product.dimensions}` : ""}
        </div>
      </div>
      <div style={{ textAlign: "right", flexShrink: 0 }}>
        <div style={{ fontSize: 11, color: "#9aa9b7", textDecoration: "line-through" }}>
          {fmtPrice(product.priceSageTtc)}
        </div>
        {discountPct > 0 && (
          <div style={{ fontSize: 12, fontWeight: 700, color: "#1f2d3d" }}>
            {fmtPrice(discounted)}
          </div>
        )}
      </div>
    </div>
  );
}

// ── Main component ────────────────────────────────────────────────────────────
export default function RemotionExportModule() {
  const [products, setProducts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState(new Set());
  const [sending, setSending] = useState(false);
  const [sendResult, setSendResult] = useState("");

  // Promo config
  const [discountPct, setDiscountPct] = useState("20");
  const [line1, setLine1] = useState("SUR COUETTES");
  const [line2, setLine2] = useState("ET OREILLERS");
  const [date, setDate] = useState("A PARTIR DU 16/05");
  const [ctaText, setCtaText] = useState("VOIR L'OFFRE");
  const [format, setFormat] = useState("story");
  const [quality, setQuality] = useState("standard");

  // Load products: Sage (refs/names) + PrestaShop (real prices), merged by reference
  useEffect(() => {
    setLoading(true);
    Promise.all([
      fetch(`${API}/sage/products`).then((r) => r.json()),
      fetch(`${API}/prestashop/products?limit=5000&lite=1`).then((r) => r.json()).catch(() => ({ rows: [] })),
    ])
      .then(([sageData, psData]) => {
        // Sage rows
        const sageRaw = Array.isArray(sageData?.rows) ? sageData.rows
                      : Array.isArray(sageData)        ? sageData
                      : [];

        // PrestaShop rows → map by reference for O(1) lookup
        const psRaw = Array.isArray(psData?.rows) ? psData.rows
                    : Array.isArray(psData)        ? psData
                    : [];
        const psMap = new Map();
        psRaw.forEach((p) => {
          const ref = String(p.reference || p.ref || "").trim().toUpperCase();
          if (ref) psMap.set(ref, p);
        });

        const list = sageRaw.map((p) => {
          const ref = String(p.AR_Ref ?? p.ref ?? "").trim();
          const ps  = psMap.get(ref.toUpperCase());
          // Prefer PrestaShop HT price, fall back to Sage AR_PrixVen
          const priceHt = parseFloat(String(ps?.price ?? p.AR_PrixVen ?? 0).replace(",", ".")) || 0;
          return {
            ref,
            name:         p.AR_Design ?? p.name ?? ref,
            priceSageTtc: priceHt,
            dimensions:   p.dimensions ?? p.AR_Carac01 ?? "",
          };
        });

        setProducts(list);
        setLoading(false);
      })
      .catch((e) => {
        setError("Impossible de charger les produits : " + e.message);
        setLoading(false);
      });
  }, []);

  const filtered = useMemo(() => {
    if (!search.trim()) return products;
    const q = search.toLowerCase();
    return products.filter(
      (p) => p.name?.toLowerCase().includes(q) || p.ref?.toLowerCase().includes(q) || p.category?.toLowerCase().includes(q)
    );
  }, [products, search]);

  const toggleProduct = useCallback((ref) => {
    setSelected((prev) => {
      const next = new Set(prev);
      next.has(ref) ? next.delete(ref) : next.add(ref);
      return next;
    });
  }, []);

  const toggleAll = () => {
    if (selected.size === filtered.length) {
      setSelected(new Set());
    } else {
      setSelected(new Set(filtered.map((p) => p.ref)));
    }
  };

  const selectedProducts = useMemo(
    () => products.filter((p) => selected.has(p.ref)),
    [products, selected]
  );

  const buildRows = useCallback(() => {
    const pct = parseFloat(discountPct) || 0;
    return selectedProducts.map((p) => {
      const basePrice = p.priceSageTtc || 0;
      const promoPrice = calcDiscountPrice(basePrice, pct);
      return {
        format,
        productImageUrl: "",
        discount: pct > 0 ? `-${Math.round(pct)}%` : "",
        line1,
        line2,
        date,
        productName: p.name || "",
        productSize: p.dimensions || "",
        originalPrice: fmtPrice(basePrice),
        discountPrice: fmtPrice(promoPrice),
        ctaText,
      };
    });
  }, [selectedProducts, discountPct, line1, line2, date, ctaText, format]);

  const ensureRemotionRunning = useCallback(async () => {
    const res = await fetch(`${API}/remotion/ensure-running`, { method: "POST" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.ok) {
      throw new Error(data?.message || `Impossible de demarrer Remotion (HTTP ${res.status})`);
    }
    return data;
  }, []);

  const handleExport = async () => {
    if (selected.size === 0) return;
    setSending(true);
    setSendResult("");
    try {
      const remotionState = await ensureRemotionRunning();
      if (remotionState?.started) {
        setSendResult("Remotion demarre, envoi des produits...");
      }
      const rows = buildRows();
      const sharedConfig = { quality };
      const res = await fetch(`${API}/remotion/export-queue`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rows, sharedConfig }),
      });
      if (!res.ok) throw new Error(await res.text());
      // Open Remotion page (+ fallback compat if an old /batch URL is reused)
      const targetUrl = String(remotionState?.appUrl || REMOTION_BATCH_URL).replace(/\/+$/, "") + "/batch";
      window.open(targetUrl, "_blank");
      setSendResult(`${rows.length} produit${rows.length > 1 ? "s" : ""} envoyé${rows.length > 1 ? "s" : ""} vers Remotion.`);
    } catch (e) {
      setSendResult("Erreur : " + e.message);
    } finally {
      setSending(false);
    }
  };

  return (
    <div style={S.root}>
      {/* ── Left panel — product list ─────────────────────────────────────── */}
      <div style={S.left}>
        <div style={S.panelHeader}>
          Sélection produits
          {selected.size > 0 && (
            <span style={{ ...S.badge("#2e7cf6"), marginLeft: 8 }}>{selected.size} sélectionné{selected.size > 1 ? "s" : ""}</span>
          )}
        </div>

        {/* Search */}
        <div style={{ padding: "10px 12px", borderBottom: "1px solid rgba(28,41,58,.06)" }}>
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Rechercher…"
            style={{ ...S.input, background: "#f4f6f9" }}
          />
        </div>

        {/* Select all */}
        {filtered.length > 0 && (
          <div
            onClick={toggleAll}
            style={{
              padding: "6px 12px", fontSize: 11, color: "#2e7cf6", cursor: "pointer",
              borderBottom: "1px solid rgba(28,41,58,.06)", fontWeight: 600,
              display: "flex", alignItems: "center", gap: 6,
            }}
          >
            {selected.size === filtered.length ? "✗ Tout désélectionner" : "✓ Tout sélectionner"}
            <span style={{ color: "#9aa9b7", fontWeight: 400 }}>({filtered.length})</span>
          </div>
        )}

        {/* Product list */}
        <div style={{ flex: 1, overflowY: "auto" }}>
          {loading && (
            <div style={{ padding: "32px 20px", textAlign: "center", color: "#9aa9b7" }}>Chargement…</div>
          )}
          {!loading && error && (
            <div style={{ padding: "20px 16px", color: "#eb5757", fontSize: 12 }}>{error}</div>
          )}
          {!loading && !error && filtered.length === 0 && (
            <div style={{ padding: "32px 20px", textAlign: "center", color: "#9aa9b7" }}>Aucun produit</div>
          )}
          {!loading && !error && filtered.map((p) => (
            <ProductRow
              key={p.ref}
              product={p}
              selected={selected.has(p.ref)}
              onToggle={toggleProduct}
              discountPct={parseFloat(discountPct) || 0}
            />
          ))}
        </div>
      </div>

      {/* ── Right panel — configuration + export ─────────────────────────── */}
      <div style={S.right}>
        {/* Config header */}
        <div style={S.panelHeader}>Configuration de l'export</div>

        <div style={{ flex: 1, overflowY: "auto", padding: "20px 28px" }}>

          {/* Promo text */}
          <div style={S.sectionTitle}>Texte promotionnel (commun à toutes les vidéos)</div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginBottom: 20 }}>
            {[
              { label: "Ligne 1", val: line1, set: setLine1, placeholder: "SUR COUETTES" },
              { label: "Ligne 2", val: line2, set: setLine2, placeholder: "ET OREILLERS" },
              { label: "Date de l'offre", val: date, set: setDate, placeholder: "A PARTIR DU 16/05" },
              { label: "Texte bouton", val: ctaText, set: setCtaText, placeholder: "VOIR L'OFFRE" },
            ].map(({ label, val, set, placeholder }) => (
              <div key={label}>
                <div style={{ fontSize: 11, color: "#7b8c9f", marginBottom: 5, fontWeight: 600 }}>{label}</div>
                <input value={val} onChange={(e) => set(e.target.value)} placeholder={placeholder} style={S.input} />
              </div>
            ))}
          </div>

          {/* Discount */}
          <div style={S.sectionTitle}>Remise</div>
          <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 20 }}>
            <div style={{ position: "relative", width: 120 }}>
              <input
                type="number" min="0" max="99" step="1"
                value={discountPct}
                onChange={(e) => setDiscountPct(e.target.value)}
                style={{ ...S.input, paddingRight: 28 }}
              />
              <span style={{ position: "absolute", right: 10, top: "50%", transform: "translateY(-50%)", color: "#7b8c9f", fontSize: 13 }}>%</span>
            </div>
            {parseFloat(discountPct) > 0 && (
              <span style={S.badge("#2e7cf6")}>Badge : -{Math.round(parseFloat(discountPct))}%</span>
            )}
          </div>

          {/* Format + Quality */}
          <div style={S.sectionTitle}>Format & qualité</div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginBottom: 28 }}>
            <div>
              <div style={{ fontSize: 11, color: "#7b8c9f", marginBottom: 5, fontWeight: 600 }}>Format</div>
              <select value={format} onChange={(e) => setFormat(e.target.value)} style={S.input}>
                <option value="story">Story 9:16 — MP4</option>
                <option value="square">Carré 1:1 — PNG</option>
              </select>
            </div>
            <div>
              <div style={{ fontSize: 11, color: "#7b8c9f", marginBottom: 5, fontWeight: 600 }}>Qualité</div>
              <select value={quality} onChange={(e) => setQuality(e.target.value)} style={S.input}>
                <option value="rapide">Rapide (CRF 32)</option>
                <option value="standard">Standard (CRF 23)</option>
                <option value="haute">Haute (CRF 18)</option>
                <option value="maximum">Maximum (CRF 12)</option>
              </select>
            </div>
          </div>

          {/* Preview of selected */}
          {selectedProducts.length > 0 && (
            <>
              <div style={S.sectionTitle}>Aperçu des lignes batch ({selectedProducts.length})</div>
              <div style={{
                border: "1px solid rgba(28,41,58,.1)", borderRadius: 10, overflow: "hidden", marginBottom: 24,
              }}>
                <div style={{
                  display: "grid", gridTemplateColumns: "2fr 1fr 1fr 1fr 80px",
                  padding: "6px 12px", background: "#f8fafc",
                  fontSize: 10, fontWeight: 700, color: "#9aa9b7", textTransform: "uppercase", letterSpacing: 1,
                }}>
                  <span>Produit</span><span>Dimensions</span><span>Prix base</span><span>Prix promo</span><span>Format</span>
                </div>
                {buildRows().slice(0, 8).map((row, i) => (
                  <div key={i} style={{
                    display: "grid", gridTemplateColumns: "2fr 1fr 1fr 1fr 80px",
                    padding: "7px 12px", borderTop: "1px solid rgba(28,41,58,.06)",
                    fontSize: 12, background: i % 2 === 0 ? "#fff" : "#fafbfc",
                  }}>
                    <span style={{ fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{row.productName}</span>
                    <span style={{ color: "#7b8c9f" }}>{row.productSize || "—"}</span>
                    <span style={{ color: "#9aa9b7", textDecoration: "line-through" }}>{row.originalPrice}</span>
                    <span style={{ fontWeight: 700 }}>{row.discountPrice}</span>
                    <span style={{ ...S.badge(row.format === "square" ? "#6859a3" : "#2e7cf6") }}>{row.format === "square" ? "PNG" : "MP4"}</span>
                  </div>
                ))}
                {buildRows().length > 8 && (
                  <div style={{ padding: "6px 12px", fontSize: 11, color: "#9aa9b7", background: "#f8fafc", borderTop: "1px solid rgba(28,41,58,.06)" }}>
                    + {buildRows().length - 8} autres…
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        {/* Footer — export button */}
        <div style={{
          padding: "16px 28px", borderTop: "1px solid rgba(28,41,58,.08)",
          display: "flex", alignItems: "center", gap: 12, background: "#fff",
        }}>
          <button
            onClick={handleExport}
            disabled={selected.size === 0 || sending}
            style={{
              ...S.btn(true),
              opacity: selected.size === 0 || sending ? 0.5 : 1,
              cursor: selected.size === 0 || sending ? "not-allowed" : "pointer",
              display: "flex", alignItems: "center", gap: 8,
            }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <polygon points="5 3 19 12 5 21 5 3"/>
            </svg>
            {sending ? "Envoi…" : `Ouvrir dans Remotion (${selected.size} produit${selected.size > 1 ? "s" : ""})`}
          </button>

          {sendResult && (
            <span style={{ fontSize: 12, color: sendResult.startsWith("Erreur") ? "#eb5757" : "#21b573", fontWeight: 600 }}>
              {sendResult}
            </span>
          )}

          {selected.size === 0 && (
            <span style={{ fontSize: 12, color: "#9aa9b7" }}>Sélectionne au moins un produit</span>
          )}
        </div>
      </div>
    </div>
  );
}
