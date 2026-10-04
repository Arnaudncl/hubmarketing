import { useMemo } from "react";

const card = { border: "1px solid #e5eaf2", borderRadius: 14, background: "#fff", padding: 18 };
const grid = { display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(220px,1fr))", gap: 14 };
const number = value => Number.isFinite(Number(value)) ? Number(value) : 0;

export default function CatalogueInsights({ products, priceRows, money, unitCost, sellPriceHt, analysis = false, onFilter }) {
  const stats = useMemo(() => {
    const categories = new Map();
    const suppliers = new Map();
    let inStock = 0, low = 0, units = 0, value = 0, costKnown = 0, stocked = 0, linked = 0, sage = 0, presta = 0, marginSum = 0, marginCount = 0, negativeMargins = 0;
    for (const p of products) {
      const stock = Math.max(0, number(p.stock));
      if (stock > 0) { inStock++; stocked++; }
      if (stock > 0 && stock <= number(p.stockMin)) low++;
      units += stock;
      const cost = unitCost(p);
      const sell = sellPriceHt(p);
      if (sell > 0 && cost > 0) { marginSum += (sell - cost) / sell * 100; marginCount++; if (sell < cost) negativeMargins++; }
      if (stock > 0 && cost > 0) { value += stock * cost; costKnown++; }
      if (p.sage) sage++;
      if (p.presta) presta++;
      if (p.sage && p.presta) linked++;
      const category = p.categorySage || p.category || "Non renseignée";
      const supplier = p.supplier || "Non renseigné";
      categories.set(category, (categories.get(category) || 0) + 1);
      suppliers.set(supplier, (suppliers.get(supplier) || 0) + 1);
    }
    const sort = map => [...map].sort((a, b) => b[1] - a[1]);
    return { inStock, low, units, value, costKnown, stocked, linked, sage, presta, marginSum, marginCount, negativeMargins, categories: sort(categories), suppliers: sort(suppliers) };
  }, [products, unitCost, sellPriceHt]);
  const pct = value => products.length ? `${(value / products.length * 100).toFixed(1)} %` : "—";
  const metric = (label, value, hint, filter) => <button key={label} disabled={!filter} onClick={() => onFilter(filter)} style={{ ...card, textAlign: "left", color: "#102039", cursor: filter ? "pointer" : "default", font: "inherit" }}>
    <div style={{ color: "#64748b", fontSize: 12 }}>{label}</div><div style={{ fontSize: 25, fontWeight: 700, margin: "8px 0" }}>{value}</div><div style={{ color: "#64748b", fontSize: 11 }}>{hint}</div>
  </button>;
  const distribution = (title, entries) => <section style={card}><h3 style={{ margin: "0 0 16px", fontSize: 14 }}>{title}</h3>{entries.slice(0, 8).map(([label, count]) => <div key={label} style={{ marginBottom: 13 }}><div style={{ display: "flex", justifyContent: "space-between", gap: 10, fontSize: 12, marginBottom: 5 }}><span>{label}</span><span style={{ whiteSpace: "nowrap" }}>{count} · {pct(count)}</span></div><div style={{ height: 7, borderRadius: 10, background: "#edf2fa" }}><div style={{ height: "100%", width: `${products.length ? count / products.length * 100 : 0}%`, background: "#1677ff", borderRadius: 10 }} /></div></div>)}{!entries.length && <p>Aucune donnée pour ces filtres.</p>}{entries.length > 8 && <p style={{ fontSize: 11, color: "#64748b" }}>Les 8 premiers sur {entries.length} sont affichés.</p>}</section>;
  const higher = priceRows.filter(r => r.diff > 0);
  const lower = priceRows.filter(r => r.diff < 0);
  return <div style={{ display: "grid", gap: 14, gridColumn: "1 / -1" }}>
    <p style={{ margin: 0, color: "#64748b", fontSize: 12 }}>Périmètre : {products.length} produits sources après filtres, avant regroupement. Situation actuelle ; aucune variation mensuelle n’est calculée sans historique comparable.</p>
    {analysis ? <>
      <div style={grid}>
        {metric("Prix Presta supérieurs à Sage", higher.length, "Références et déclinaisons à vérifier", "price_mismatch")}
        {metric("Prix Presta inférieurs à Sage", lower.length, "Références et déclinaisons à vérifier", "price_mismatch")}
        {metric("Écart absolu moyen TTC", priceRows.length ? money(priceRows.reduce((sum, r) => sum + Math.abs(r.diff), 0) / priceRows.length) : "—", "Par référence en écart ; sans pondération par les ventes", "price_mismatch")}
        {metric("Produits sans liaison complète", products.length - stats.linked, "Présents dans une seule source ou non liés", "unsync")}
        {metric("Marge moyenne sur prix de vente HT", stats.marginCount ? `${(stats.marginSum / stats.marginCount).toFixed(1)} %` : "—", `Moyenne non pondérée sur ${stats.marginCount} produits avec coût connu`)}
        {metric("Produits à marge négative", stats.negativeMargins, `Sur ${stats.marginCount} produits avec prix HT et coût connus`)}
      </div>
      <section style={card}><h3 style={{ marginTop: 0, fontSize: 14 }}>Plus grands écarts de prix</h3>{[...priceRows].sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff)).slice(0, 8).map(r => <button key={`${r.productId}:${r.combinationId}`} onClick={() => onFilter("price_mismatch")} style={{ display: "flex", width: "100%", justifyContent: "space-between", gap: 15, textAlign: "left", padding: "12px 0", border: 0, borderBottom: "1px solid #e5eaf2", background: "none", cursor: "pointer" }}><span>{r.ref} · {r.designation || r.productName}<small style={{ display: "block", marginTop: 4, color: "#64748b" }}>Sage {money(r.sageTtc)} → Presta {money(r.prestaTtc)}</small></span><strong style={{ color: r.diff > 0 ? "#f59e0b" : "#1677ff", whiteSpace: "nowrap" }}>{r.diff > 0 ? "+" : ""}{money(r.diff)}</strong></button>)}{!priceRows.length && <p>Aucun écart de prix détecté dans ce périmètre.</p>}</section>
    </> : <>
      <div style={grid}>
        {metric("Produits totaux", products.length, "Produits sources dans le périmètre")}
        {metric("En stock", stats.inStock, `${pct(stats.inStock)} des produits`)}
        {metric("Stock faible", stats.low, "Stock positif, inférieur ou égal au seuil minimum")}
        {metric("Ruptures", products.length - stats.inStock, `${pct(products.length - stats.inStock)} des produits`, "rupture")}
        {metric("Unités en stock", stats.units.toLocaleString("fr-FR"), "Somme des stocks positifs")}
        {metric("Valeur du stock au coût HT", money(stats.value), `Coût disponible pour ${stats.costKnown}/${stats.stocked} produits en stock`)}
        {metric("Présents dans Sage", stats.sage, "Dans le périmètre actuel")}
        {metric("Présents dans PrestaShop", stats.presta, "Dans le périmètre actuel")}
        {metric("Liés Sage / Presta", stats.linked, `${pct(stats.linked)} des produits`, "sync")}
      </div>
      <div style={grid}>{distribution("Répartition par catégorie", stats.categories)}{distribution("Répartition par fournisseur", stats.suppliers)}</div>
    </>}
  </div>;
}
