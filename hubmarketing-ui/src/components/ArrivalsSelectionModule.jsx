import React, { useCallback, useEffect, useMemo, useState } from "react";
import { buildSelectionPdf } from "./selectionPdf.js";

const T = {
  bg: "#f4f6f9",
  panel: "#ffffff",
  panelRaised: "#f8fafc",
  border: "rgba(28,41,58,0.10)",
  blue: "#2e7cf6",
  green: "#21b573",
  red: "#eb5757",
  orange: "#f2994a",
  bronze: "#25b9d7",
  ink: "#1f2d3d",
  inkDim: "#4c6278",
  inkMuted: "#7b8c9f",
  inkDeep: "#9aa9b7",
};

const STORAGE_KEY = "hubmarketing:arrivals-selection:v1";
const PAGE_SIZE = 120;
const fmtPrice = (n) => `${Math.round(Number(n) || 0).toLocaleString("fr-FR")} F`;
const fmtDate = (iso) => (iso ? iso.split("-").reverse().join("/") : "—");
const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

const loadSaved = () => {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
    return raw && Array.isArray(raw.items) ? raw : null;
  } catch {
    return null;
  }
};

const Btn = ({ onClick, disabled, primary, small, children, title, style = {} }) => (
  <button type="button" title={title} onClick={onClick} disabled={disabled} style={{
    padding: small ? "5px 9px" : "8px 14px",
    borderRadius: 9,
    border: primary ? "none" : `1px solid ${T.border}`,
    background: primary ? T.blue : T.panel,
    color: primary ? "#fff" : T.inkDim,
    fontWeight: 700,
    fontSize: small ? 11 : 12.5,
    cursor: disabled ? "not-allowed" : "pointer",
    opacity: disabled ? 0.55 : 1,
    fontFamily: "inherit",
    whiteSpace: "nowrap",
    ...style,
  }}>{children}</button>
);

const fieldStyle = {
  padding: "7px 10px",
  borderRadius: 8,
  border: `1px solid ${T.border}`,
  background: T.panel,
  color: T.ink,
  fontSize: 12.5,
  fontFamily: "inherit",
};

export default function ArrivalsSelectionModule({ apiBase = "/api" }) {
  const api = `${apiBase}/arrivals-selection`;
  const saved = useMemo(loadSaved, []);
  const [newMonths, setNewMonths] = useState(0); // 0 = tout le catalogue
  const [inStock, setInStock] = useState(false);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [data, setData] = useState({ loading: true, error: "", products: [], source: "" });
  const [search, setSearch] = useState("");
  const [supplier, setSupplier] = useState("all");
  const [family, setFamily] = useState("all");
  const [mode, setMode] = useState("library"); // library | preview
  const [layout, setLayout] = useState("editorial"); // editorial | catalog
  const [title, setTitle] = useState(saved?.title || "Nouveaux arrivages");
  const [items, setItems] = useState(saved?.items || []); // fiches retenues, éditables
  const [busy, setBusy] = useState({}); // ref -> true pendant la rédaction
  const [bulk, setBulk] = useState("");
  const [exporting, setExporting] = useState(false);
  const [pdfProgress, setPdfProgress] = useState("");
  const [notice, setNotice] = useState(null);

  const load = useCallback(async (refresh = false) => {
    setData((d) => ({ ...d, loading: true, error: "" }));
    try {
      const r = await fetch(`${api}/products${refresh ? "?refresh=1" : ""}`);
      const json = await r.json();
      if (!r.ok || !json.ok) throw new Error(json.message || `Erreur ${r.status}`);
      setData({ loading: false, error: "", products: json.products || [], source: json.source });
    } catch (e) {
      setData({ loading: false, error: e.message, products: [], source: "" });
    }
  }, [api]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ title, items })); } catch { /* stockage indisponible */ }
  }, [title, items]);

  useEffect(() => {
    if (!notice) return undefined;
    const t = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(t);
  }, [notice]);

  const suppliers = useMemo(() => [...new Set(data.products.map((p) => p.supplier).filter(Boolean))].sort(), [data.products]);
  const families = useMemo(() => [...new Set(data.products.map((p) => p.family).filter(Boolean))].sort(), [data.products]);

  // Nouveautés = fiche créée ou réception achat depuis N mois.
  const newSinceMin = useMemo(() => {
    if (!newMonths) return "";
    const d = new Date();
    d.setMonth(d.getMonth() - newMonths);
    return d.toISOString().slice(0, 10);
  }, [newMonths]);

  const filtered = useMemo(() => {
    const q = norm(search);
    return data.products.filter((p) => (
      (!q || norm(`${p.ref} ${p.supplierRef} ${p.designation} ${p.supplier} ${p.family}`).includes(q))
      && (supplier === "all" || p.supplier === supplier)
      && (family === "all" || p.family === family)
      && (!newSinceMin || p.newSince >= newSinceMin)
      && (!inStock || p.stock > 0)
    ));
  }, [data.products, search, supplier, family, newSinceMin, inStock]);

  useEffect(() => { setLimit(PAGE_SIZE); }, [search, supplier, family, newSinceMin, inStock]);

  const selectedRefs = useMemo(() => new Set(items.map((i) => i.ref)), [items]);

  // Photos PrestaShop : une image précise de la galerie, sinon la couverture trouvée par référence.
  const imageUrl = useCallback((item, imageId) => (
    item.productId && imageId
      ? `${apiBase}/prestashop/image/${item.productId}/${imageId}`
      : `${api}/cover/${encodeURIComponent(item.ref)}`
  ), [api, apiBase]);

  const patchItem = (ref, patch) => setItems((list) => list.map((i) => (i.ref === ref ? { ...i, ...patch } : i)));
  // Galerie + description courte du site. refresh : relecture sans cache (photo ajoutée entre-temps sur la fiche).
  const loadGallery = useCallback((ref, refresh = false) => {
    setItems((list) => list.map((i) => (i.ref === ref ? { ...i, galleryLoading: true } : i)));
    fetch(`${api}/gallery/${encodeURIComponent(ref)}${refresh ? "?refresh=1" : ""}`)
      .then((r) => r.json())
      .then((json) => setItems((list) => list.map((i) => {
        if (i.ref !== ref) return i;
        const images = json.images || [];
        return {
          ...i,
          productId: json.productId || 0,
          images,
          // La photo principale choisie est conservée si elle existe toujours sur le site.
          mainImage: images.includes(i.mainImage) ? i.mainImage : (images[0] || 0),
          shortText: json.shortText || "",
          // La description courte du site sert de texte de départ, sans écraser un texte déjà saisi.
          text: String(i.text || "").trim() ? i.text : (json.shortText || ""),
          galleryLoading: false,
        };
      })))
      .catch(() => setItems((list) => list.map((i) => (i.ref === ref ? { ...i, galleryLoading: false } : i))));
  }, [api]);
  const toggle = (p) => {
    if (items.some((i) => i.ref === p.ref)) {
      setItems((list) => list.filter((i) => i.ref !== p.ref));
      return;
    }
    setItems((list) => [...list, { ...p, productId: 0, images: [], mainImage: 0, text: "" }]);
    loadGallery(p.ref);
  };
  // Sélection reprise d'une visite précédente : les photos ont pu changer sur le site.
  useEffect(() => {
    (saved?.items || []).forEach((i) => loadGallery(i.ref, true));
  }, [saved, loadGallery]);
  const move = (index, delta) => setItems((list) => {
    const next = [...list];
    const target = index + delta;
    if (target < 0 || target >= next.length) return list;
    [next[index], next[target]] = [next[target], next[index]];
    return next;
  });

  const describe = useCallback(async (item) => {
    setBusy((b) => ({ ...b, [item.ref]: true }));
    try {
      const r = await fetch(`${api}/describe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ref: item.ref,
          designation: item.designation,
          family: item.family,
          productId: item.productId || 0,
          imageId: item.mainImage || 0,
        }),
      });
      const json = await r.json();
      if (!r.ok || !json.ok) throw new Error(json.message || `Erreur ${r.status}`);
      patchItem(item.ref, { text: json.text });
      return true;
    } catch (e) {
      setNotice({ tone: "error", text: `${item.ref} : ${e.message}` });
      return false;
    } finally {
      setBusy((b) => ({ ...b, [item.ref]: false }));
    }
  }, [api]);

  const describeMissing = async () => {
    const todo = items.filter((i) => !String(i.text || "").trim());
    for (const [n, item] of todo.entries()) {
      setBulk(`${n + 1}/${todo.length}`);
      const ok = await describe(item);
      if (!ok) break;
    }
    setBulk("");
  };

  const exportZip = async () => {
    setExporting(true);
    try {
      const r = await fetch(`${api}/export`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title,
          items,
        }),
      });
      if (!r.ok) {
        const json = await r.json().catch(() => ({}));
        throw new Error(json.message || `Erreur ${r.status}`);
      }
      const blob = await r.blob();
      const disposition = r.headers.get("content-disposition") || "";
      const match = /filename\*=UTF-8''([^;]+)/.exec(disposition);
      const fileName = match ? decodeURIComponent(match[1]) : "selection-arrivages.zip";
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      setNotice({ tone: "ok", text: `${fileName} téléchargé (${items.length} produits).` });
    } catch (e) {
      setNotice({ tone: "error", text: `Export impossible : ${e.message}` });
    } finally {
      setExporting(false);
    }
  };

  const exportPdf = async () => {
    setPdfProgress("0/" + items.length);
    try {
      const doc = await buildSelectionPdf({
        title,
        items,
        layout,
        imageUrl,
        onProgress: (n, total) => setPdfProgress(`${n}/${total}`),
      });
      const slug = String(title || "selection").normalize("NFD").replace(/[̀-ͯ]/g, "")
        .replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "") || "selection";
      const fileName = `${slug}-${layout === "catalog" ? "catalogue" : "magazine"}-${new Date().toISOString().slice(0, 10)}.pdf`;
      doc.save(fileName);
      setNotice({ tone: "ok", text: `${fileName} téléchargé.` });
    } catch (e) {
      setNotice({ tone: "error", text: `PDF impossible : ${e.message}` });
    } finally {
      setPdfProgress("");
    }
  };

  const missingTexts = items.filter((i) => !String(i.text || "").trim()).length;

  const Thumb = ({ item, name, size, onClick, active }) => (
    <img
      src={imageUrl(item, name)}
      alt=""
      onClick={onClick}
      onError={(e) => { e.currentTarget.style.visibility = "hidden"; }}
      style={{
        width: size, height: size, objectFit: "cover", borderRadius: 7, background: T.panelRaised, flexShrink: 0,
        cursor: onClick ? "pointer" : "default",
        outline: active ? `2px solid ${T.blue}` : "none", outlineOffset: 1,
      }}
    />
  );

  /* ── Bibliothèque ───────────────────────────────────────────────────────── */
  const library = (
    <div style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) 420px", gap: 14, minHeight: 0, flex: 1 }}>
      <section style={{ background: T.panel, border: `1px solid ${T.border}`, borderRadius: 14, display: "flex", flexDirection: "column", minHeight: 0 }}>
        <div style={{ padding: 12, borderBottom: `1px solid ${T.border}`, display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Rechercher référence, désignation…" style={{ ...fieldStyle, flex: "1 1 200px" }} />
          <select value={newMonths} onChange={(e) => setNewMonths(Number(e.target.value))} style={fieldStyle}>
            <option value={0}>Tout le catalogue</option>
            <option value={1}>Nouveautés · 1 mois</option>
            <option value={3}>Nouveautés · 3 mois</option>
            <option value={6}>Nouveautés · 6 mois</option>
            <option value={12}>Nouveautés · 12 mois</option>
          </select>
          <label style={{ fontSize: 12, color: T.inkDim, display: "flex", alignItems: "center", gap: 5 }}>
            <input type="checkbox" checked={inStock} onChange={(e) => setInStock(e.target.checked)} /> En stock
          </label>
          <select value={supplier} onChange={(e) => setSupplier(e.target.value)} style={{ ...fieldStyle, maxWidth: 180 }}>
            <option value="all">Tous les fournisseurs</option>
            {suppliers.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
          <select value={family} onChange={(e) => setFamily(e.target.value)} style={{ ...fieldStyle, maxWidth: 180 }}>
            <option value="all">Toutes les familles</option>
            {families.map((f) => <option key={f} value={f}>{f}</option>)}
          </select>
          <Btn small onClick={() => load(true)} disabled={data.loading}>Actualiser</Btn>
        </div>
        <div style={{ padding: "6px 12px", fontSize: 11.5, color: T.inkMuted }}>
          {data.loading ? "Chargement du catalogue…" : `${filtered.length} produit(s) sur ${data.products.length} · les plus récents d'abord (création ou réception)`}
        </div>
        <div style={{ flex: 1, overflowY: "auto", padding: 12, paddingTop: 4 }}>
          {data.error && <div style={{ color: T.red, fontSize: 13 }}>{data.error}</div>}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: 12 }}>
            {filtered.slice(0, limit).map((p) => {
              const isSel = selectedRefs.has(p.ref);
              return (
                <div key={p.ref} onClick={() => toggle(p)} style={{
                  border: `1px solid ${isSel ? T.blue : T.border}`, boxShadow: isSel ? `0 0 0 1px ${T.blue}` : "none",
                  borderRadius: 12, overflow: "hidden", cursor: "pointer", background: T.panel, display: "flex", flexDirection: "column",
                }}>
                  <div style={{ position: "relative", aspectRatio: "1 / 1", background: T.panelRaised }}>
                    <img src={imageUrl(p, 0)} alt="" loading="lazy"
                      onError={(e) => { e.currentTarget.style.visibility = "hidden"; }}
                      style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                    <span style={{
                      position: "absolute", top: 8, right: 8, width: 28, height: 28, borderRadius: 999,
                      background: isSel ? T.blue : "rgba(255,255,255,0.92)", color: isSel ? "#fff" : T.ink,
                      display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 800, fontSize: 15,
                      boxShadow: "0 1px 4px rgba(0,0,0,0.15)",
                    }}>{isSel ? "✓" : "+"}</span>
                  </div>
                  <div style={{ padding: 10, display: "flex", flexDirection: "column", gap: 3, flex: 1 }}>
                    <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: 0.8, color: T.inkMuted, textTransform: "uppercase" }}>{p.ref} · {p.family || "—"}</div>
                    <div style={{ fontSize: 12.5, fontWeight: 650, color: T.ink, lineHeight: 1.3 }}>{p.designation}</div>
                    <div style={{ marginTop: "auto", paddingTop: 6, display: "flex", justifyContent: "space-between", fontSize: 11.5 }}>
                      <b style={{ color: T.ink }}>{fmtPrice(p.price)}</b>
                      <span style={{ color: p.stock > 0 ? T.green : T.inkMuted }}>stock {p.stock}</span>
                    </div>
                    <div style={{ fontSize: 10.5, color: T.inkMuted }}>
                      {p.lastReceiptDate && p.lastReceiptDate === p.newSince ? `reçu le ${fmtDate(p.lastReceiptDate)}` : `créé le ${fmtDate(p.createdAt)}`}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          {filtered.length > limit && (
            <div style={{ display: "flex", justifyContent: "center", padding: 14 }}>
              <Btn onClick={() => setLimit((n) => n + PAGE_SIZE)}>Afficher plus ({filtered.length - limit} restants)</Btn>
            </div>
          )}
        </div>
      </section>

      <section style={{ background: T.panel, border: `1px solid ${T.border}`, borderRadius: 14, display: "flex", flexDirection: "column", minHeight: 0 }}>
        <div style={{ padding: 12, borderBottom: `1px solid ${T.border}`, display: "flex", flexDirection: "column", gap: 8 }}>
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Nom de la sélection" style={{ ...fieldStyle, fontWeight: 700, fontSize: 14 }} />
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <span style={{ fontSize: 12, color: T.inkDim, flex: 1 }}><b style={{ color: T.blue }}>{items.length}</b> produit(s) · {missingTexts} texte(s) à rédiger</span>
            <Btn small onClick={describeMissing} disabled={!missingTexts || !!bulk}>{bulk ? `Rédaction ${bulk}…` : "Rédiger les textes manquants"}</Btn>
            <Btn small onClick={() => setItems([])} disabled={!items.length} style={{ color: T.red }}>Vider</Btn>
          </div>
        </div>
        <div style={{ flex: 1, overflowY: "auto", padding: 12, display: "flex", flexDirection: "column", gap: 10 }}>
          {!items.length && (
            <div style={{ border: `2px dashed ${T.border}`, borderRadius: 12, padding: 24, textAlign: "center", color: T.inkMuted, fontSize: 12.5 }}>
              Cliquez sur un produit à gauche pour l'ajouter à la sélection.
            </div>
          )}
          {items.map((item, index) => (
            <div key={item.ref} style={{ border: `1px solid ${T.border}`, borderRadius: 12, padding: 10, display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ display: "flex", gap: 10 }}>
                <Thumb item={item} name={item.mainImage} size={64} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 10, fontWeight: 700, color: T.inkMuted }}>{index + 1}. {item.ref}</div>
                  <div style={{ fontSize: 12.5, fontWeight: 650, color: T.ink, lineHeight: 1.3 }}>{item.designation}</div>
                  <div style={{ fontSize: 11.5, color: T.inkDim }}>{fmtPrice(item.price)}{item.priceIsTtc ? " TTC" : " (prix Sage HT)"} · {item.supplier} · {item.images.length} photo(s)</div>
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                  <Btn small title="Monter" onClick={() => move(index, -1)} disabled={index === 0}>↑</Btn>
                  <Btn small title="Descendre" onClick={() => move(index, 1)} disabled={index === items.length - 1}>↓</Btn>
                  <Btn small title="Retirer" onClick={() => toggle(item)} style={{ color: T.red }}>✕</Btn>
                </div>
              </div>
              {item.galleryLoading && <div style={{ fontSize: 11, color: T.inkMuted }}>Chargement des photos du site…</div>}
              {!item.galleryLoading && !item.images.length && <div style={{ fontSize: 11, color: T.orange }}>Aucune photo sur le site pour ce produit.</div>}
              {item.images.length > 1 && (
                <div style={{ display: "flex", gap: 5, overflowX: "auto" }} title="Cliquez pour choisir la photo principale">
                  {item.images.map((id) => (
                    <Thumb key={id} item={item} name={id} size={38} active={id === item.mainImage} onClick={() => patchItem(item.ref, { mainImage: id })} />
                  ))}
                </div>
              )}
              <textarea
                value={item.text}
                onChange={(e) => patchItem(item.ref, { text: e.target.value })}
                placeholder="Texte de présentation…"
                rows={3}
                style={{ ...fieldStyle, resize: "vertical", lineHeight: 1.4 }}
              />
              <div style={{ display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 6 }}>
                {!item.galleryLoading && !item.shortText && (
                  <span style={{ fontSize: 10.5, color: T.inkMuted, marginRight: "auto" }}>Pas de description courte sur le site</span>
                )}
                <Btn small title="Relire les photos et la description sur le site" onClick={() => loadGallery(item.ref, true)} disabled={!!item.galleryLoading}>↻ Photos</Btn>
                {item.shortText && item.text !== item.shortText && (
                  <Btn small title="Reprendre la description courte de la fiche PrestaShop" onClick={() => patchItem(item.ref, { text: item.shortText })}>Texte du site</Btn>
                )}
                <Btn small onClick={() => describe(item)} disabled={!!busy[item.ref]}>
                  {busy[item.ref] ? "Rédaction…" : item.text ? "Réécrire avec l'IA" : "Rédiger avec l'IA"}
                </Btn>
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );

  /* ── Aperçu ─────────────────────────────────────────────────────────────── */
  const preview = (
    <div style={{ flex: 1, overflowY: "auto", minHeight: 0 }}>
      <div style={{ maxWidth: 1080, margin: "0 auto", background: "#fff", borderRadius: 6, boxShadow: "0 12px 30px rgba(28,41,58,0.12)", padding: "40px 44px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", borderBottom: `2px solid ${T.ink}`, paddingBottom: 12, marginBottom: 28 }}>
          <div>
            <div style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: 2, color: T.inkMuted }}>HOUSE STORE · SÉLECTION</div>
            <div style={{ fontFamily: "Georgia, 'Times New Roman', serif", fontSize: 32, fontWeight: 700, color: T.ink }}>{title || "Sélection"}</div>
          </div>
          <div style={{ fontSize: 11.5, color: T.inkMuted }}>{items.length} produit(s) · {new Date().toLocaleDateString("fr-FR")}</div>
        </div>
        {!items.length && <div style={{ textAlign: "center", color: T.inkMuted, padding: 60 }}>La sélection est vide.</div>}
        {layout === "editorial" ? (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0,1fr))", gap: 26 }}>
            {items.map((item, idx) => (
              <article key={item.ref} style={{ gridColumn: idx === 0 ? "span 2" : "auto", gridRow: idx === 0 ? "span 2" : "auto", display: "flex", flexDirection: "column", gap: 10 }}>
                <div style={{ aspectRatio: idx === 0 ? "4 / 3" : "1 / 1", background: T.panelRaised, overflow: "hidden" }}>
                  <img src={imageUrl(item, item.mainImage)} alt="" onError={(e) => { e.currentTarget.style.visibility = "hidden"; }} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                </div>
                <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: 1.5, color: T.bronze, textTransform: "uppercase" }}>{item.family || item.supplier}</div>
                <div style={{ fontFamily: "Georgia, 'Times New Roman', serif", fontSize: idx === 0 ? 24 : 16, fontWeight: 700, color: T.ink, lineHeight: 1.25 }}>{item.designation}</div>
                {item.text && <p style={{ margin: 0, fontSize: idx === 0 ? 14 : 12.5, color: T.inkDim, lineHeight: 1.55 }}>{item.text}</p>}
                <div style={{ marginTop: "auto", borderTop: `1px solid ${T.border}`, paddingTop: 8, display: "flex", justifyContent: "space-between", fontSize: 12 }}>
                  <b style={{ fontFamily: "Georgia, serif", fontSize: 15, color: T.ink }}>{fmtPrice(item.price)}</b>
                  <span style={{ color: T.inkDeep }}>Réf. {item.ref}</span>
                </div>
              </article>
            ))}
          </div>
        ) : (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0,1fr))", gap: "18px 30px" }}>
            {items.map((item) => (
              <article key={item.ref} style={{ display: "flex", gap: 14, borderBottom: `1px solid ${T.border}`, paddingBottom: 16 }}>
                <img src={imageUrl(item, item.mainImage)} alt="" onError={(e) => { e.currentTarget.style.visibility = "hidden"; }} style={{ width: 120, height: 120, objectFit: "cover", background: T.panelRaised, flexShrink: 0 }} />
                <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 0 }}>
                  <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: 1.2, color: T.bronze, textTransform: "uppercase" }}>{item.family}</div>
                  <div style={{ fontFamily: "Georgia, serif", fontSize: 15, fontWeight: 700, color: T.ink }}>{item.designation}</div>
                  {item.text && <p style={{ margin: 0, fontSize: 12, color: T.inkDim, lineHeight: 1.5 }}>{item.text}</p>}
                  <div style={{ marginTop: "auto", display: "flex", gap: 12, fontSize: 12 }}>
                    <b style={{ color: T.ink }}>{fmtPrice(item.price)}</b>
                    <span style={{ color: T.inkDeep }}>Réf. {item.ref}</span>
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}
      </div>
    </div>
  );

  const tabStyle = (active) => ({
    padding: "7px 14px", borderRadius: 8, border: "none", fontWeight: 700, fontSize: 12.5, cursor: "pointer", fontFamily: "inherit",
    background: active ? T.blue : "transparent", color: active ? "#fff" : T.inkDim,
  });

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14, height: "calc(100vh - 120px)", minHeight: 560 }}>
      <header style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <div style={{ flex: 1, minWidth: 220 }}>
          <div style={{ fontSize: 18, fontWeight: 800, color: T.ink }}>Sélection produits</div>
          <div style={{ fontSize: 12, color: T.inkMuted }}>Choisissez librement dans le catalogue (filtres nouveautés, stock, fournisseur, famille), rédigez les textes, vérifiez l'aperçu puis exportez le dossier ZIP.</div>
        </div>
        <div style={{ display: "flex", background: T.panel, border: `1px solid ${T.border}`, borderRadius: 10, padding: 3 }}>
          <button type="button" style={tabStyle(mode === "library")} onClick={() => setMode("library")}>Bibliothèque</button>
          <button type="button" style={tabStyle(mode === "preview")} onClick={() => setMode("preview")}>Aperçu ({items.length})</button>
        </div>
        {mode === "preview" && (
          <select value={layout} onChange={(e) => setLayout(e.target.value)} style={fieldStyle}>
            <option value="editorial">Mise en page magazine</option>
            <option value="catalog">Mise en page catalogue</option>
          </select>
        )}
        {mode === "preview" && (
          <Btn onClick={exportPdf} disabled={!items.length || !!pdfProgress}>{pdfProgress ? `PDF ${pdfProgress}…` : "Exporter en PDF"}</Btn>
        )}
        <Btn primary onClick={exportZip} disabled={!items.length || exporting}>{exporting ? "Préparation du ZIP…" : "Exporter en ZIP"}</Btn>
      </header>
      {notice && (
        <div style={{ padding: "8px 12px", borderRadius: 9, fontSize: 12.5, fontWeight: 600, background: notice.tone === "error" ? "#fdecec" : "#e8f7ef", color: notice.tone === "error" ? T.red : T.green }}>
          {notice.text}
        </div>
      )}
      {mode === "library" ? library : preview}
    </div>
  );
}
