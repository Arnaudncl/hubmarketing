import { useState } from "react";
import "./CompactProductPanel.css";

function Picture({ src, name = "", small = false }) {
  const [failed, setFailed] = useState(false);
  return src && !failed ? <img src={src} alt={name} onError={() => setFailed(true)} /> : (
    <svg width={small ? 18 : 38} height={small ? 18 : 38} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-label="Aucune image">
      <rect x="2" y="2" width="20" height="20" rx="2" /><circle cx="8" cy="8" r="1.5" /><path d="m3 18 6-7 4 4 3-3 5 6" />
    </svg>
  );
}

export default function CompactProductPanel({ product, gallery, setGallery, categories, apiBase, refresh, money, status, stockSage, stockPresta, cost, syncStock, syncPrice, canSyncStock, canSyncPrice, stockState, priceState, onAdvanced, uploadInput, onPickImages, uploadState }) {
  const [tab, setTab] = useState("info");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(null);
  const [saved, setSaved] = useState({});
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const name = saved.name ?? product.name;
  const categoryId = saved.categoryId ?? product.categoryPrestaId ?? product.categoryId ?? product.idCategoryDefault ?? 0;
  const images = gallery.images.length ? gallery.images : (product.imageProxyUrl || product.imageUrl) ? [{ src: product.imageProxyUrl || product.imageUrl }] : [];
  const variations = Array.isArray(product.variations) ? product.variations : [];
  const index = Math.min(gallery.index, Math.max(0, images.length - 1));
  const fields = [
    ["Référence", product.displayRef || product.ref || "—"],
    ["Désignation", name || "—"],
    ["Catégorie Sage", product.categorySage || product.category || "—"],
    ["Catégorie Presta", categories.find(c => Number(c.id) === Number(categoryId))?.name || product.categoryPresta || "—"],
    ["Fournisseur", product.supplier || "—"],
  ];
  const startEdit = () => { setDraft({ name: name || "", categoryId: String(categoryId || "") }); setNotice(""); setTab("info"); setEditing(true); };
  const save = async (event) => {
    event.preventDefault();
    if (saving || !product.presta || !draft.name.trim()) return;
    setSaving(true); setNotice("");
    const updates = {};
    try {
      const post = async (path, body) => {
        const response = await fetch(`${apiBase}/prestashop/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ productId: Number(product.id), ...body }) });
        const result = await response.json();
        if (!response.ok || !result.ok) throw new Error(result.message || "Enregistrement impossible.");
      };
      if (draft.name.trim() !== name) { await post("update-designation", { designation: draft.name.trim() }); updates.name = draft.name.trim(); }
      if (draft.categoryId && Number(draft.categoryId) !== Number(categoryId)) { await post("update-category", { categoryId: Number(draft.categoryId) }); updates.categoryId = Number(draft.categoryId); }
      setSaved(prev => ({ ...prev, ...updates })); setEditing(false); setNotice("Modifications enregistrées dans PrestaShop.");
      try { await refresh?.(); } catch { setNotice("Modifications enregistrées. Actualisez le catalogue pour recharger les données."); }
    } catch (error) { setSaved(prev => ({ ...prev, ...updates })); setNotice(`${Object.keys(updates).length ? "Enregistrement partiel. " : ""}${error.message}`); }
    finally { setSaving(false); }
  };
  const rows = (items) => <dl className="compact-product-rows">{items.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
  return <div className="compact-product">
    <div className="compact-product-scroll">
      <div className="compact-product-photo"><Picture key={images[index]?.src || "empty"} src={images[index]?.src} name={name} />{images.length > 0 && <span>{index + 1} / {images.length}</span>}</div>
      {gallery.loading && <p role="status">Chargement des images…</p>}
      {gallery.error && <p role="alert">{gallery.error}</p>}
      <div className="compact-product-thumbs">{images.map((img, i) => <button key={img.src} aria-label={`Afficher l’image ${i + 1}`} aria-pressed={index === i} onClick={() => setGallery(prev => ({ ...prev, index: i }))}><Picture key={img.src} src={img.src} small /></button>)}</div>
      <span className="compact-product-status" style={{ color: status.c, background: `${status.c}15` }}>{status.label}</span>
      <p className="compact-product-ref">Réf. {product.displayRef || product.ref || "—"}</p>
      <div className="compact-product-tabs" role="tablist" aria-label="Détails du produit">{[["info", "Informations"], ["images", `Images (${images.length})`], ["price", "Prix"], ["stock", "Stocks"], ["history", "Historique"]].map(([id, label]) => <button key={id} role="tab" aria-selected={tab === id} disabled={editing || saving} onClick={() => setTab(id)}>{label}</button>)}</div>
      <div role="tabpanel">
        {tab === "info" && (editing ? <form id="compact-product-edit" onSubmit={save} className="compact-product-form">
          {fields.map(([label, value], i) => <label key={label}>{label}{i === 1 ? <input required value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} disabled={saving} /> : i === 3 ? <select value={draft.categoryId} onChange={e => setDraft({ ...draft, categoryId: e.target.value })} disabled={saving}><option value="">{product.categoryPresta || "Choisir une catégorie"}</option>{categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select> : <input value={value} readOnly />}</label>)}
          <p>La référence, la catégorie Sage et le fournisseur proviennent de Sage et sont en lecture seule.</p>
        </form> : rows(fields))}
        {tab === "images" && <div className="compact-product-section"><p>{images.length ? `${images.length} image(s) disponible(s). Sélectionnez une miniature ci-dessus.` : "Aucune image disponible."}</p><button disabled={uploadState.loading || !product.presta} onClick={() => uploadInput.current?.click()}>Ajouter des images</button><input ref={uploadInput} type="file" accept="image/*" multiple hidden onChange={onPickImages} />{uploadState.error || uploadState.success}</div>}
        {tab === "price" && <>{rows([["Prix Sage", money(product.priceSageTtc || product.price)], ["Prix boutique", money(product.priceShop)], ["CMUP", money(cost)]])}<button disabled={!canSyncPrice} onClick={syncPrice}>{priceState.loading ? "Synchronisation…" : "Synchroniser le prix"}</button><p role="status">{priceState.error || priceState.success}</p></>}
        {tab === "stock" && <>{rows([["Stock Sage", stockSage], ["Stock Presta", stockPresta], ["Stock minimum", product.stockMin || 0]])}{variations.length > 0 && <table className="compact-product-variants">
          <caption>Stock par déclinaison ({variations.length})</caption>
          <thead><tr><th scope="col">Déclinaison</th><th scope="col">Sage</th><th scope="col">Presta</th></tr></thead>
          <tbody>{variations.map(v => { const sage = Number(v.stockSage) || 0; const presta = Number(v.stockPresta) || 0; return <tr key={v.id || v.ref} className={sage !== presta ? "is-diff" : undefined}>
            <th scope="row"><span>{v.label}</span>{v.ref && v.ref !== v.label && <small>{v.ref}</small>}</th>
            <td>{sage}</td><td title={sage !== presta ? "Écart avec Sage" : undefined}>{presta}</td>
          </tr>; })}</tbody>
        </table>}<button disabled={!canSyncStock} onClick={syncStock}>{stockState.loading ? "Synchronisation…" : "Synchroniser le stock"}</button><p role="status">{stockState.error || stockState.success}</p></>}
        {tab === "history" && <div className="compact-product-section"><p>Aucun journal de modifications disponible pour ce produit.</p>{rows([["Ventes Sage", product.salesSage || 0], ["Ventes Presta", product.salesPresta || 0]])}</div>}
      </div>
      {notice && <p role="status">{notice}</p>}
      {!editing && <button className="compact-product-more" onClick={onAdvanced}>Ouvrir la fiche complète</button>}
    </div>
    <footer>{editing ? <><button disabled={saving} onClick={() => { setEditing(false); setDraft(null); setNotice(""); }}>Annuler</button><button className="primary" type="submit" form="compact-product-edit" disabled={saving || !draft.name.trim()}>{saving ? "Enregistrement…" : "Enregistrer"}</button></> : <><button onClick={startEdit} disabled={!product.presta} title={!product.presta ? "Lier le produit à PrestaShop depuis la fiche complète pour le modifier" : undefined}>Modifier</button><button disabled title="La duplication de produit n’est pas disponible">Dupliquer</button><button disabled={!product.productUrl} onClick={() => window.open(product.productUrl, "_blank", "noopener,noreferrer")}>Voir sur PrestaShop</button></>}</footer>
  </div>;
}
