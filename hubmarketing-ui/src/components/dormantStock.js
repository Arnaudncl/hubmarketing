// Stock dormant : en stock, dernier arrivage de plus de `minDays` jours et aucune vente sur la période lue.
const num = (v) => { const n = Number(v || 0); return Number.isFinite(n) ? n : 0; };
const key = (ref) => String(ref || "").trim().toUpperCase();

// Un article peut se vendre sous n'importe laquelle de ses références (déclinaisons comprises).
const refsOf = (p) => [p?.ref, p?.displayRef, ...(Array.isArray(p?.refs) ? p.refs : []), ...(Array.isArray(p?.variations) ? p.variations.map((v) => v?.ref) : [])]
  .map(key).filter(Boolean);

export function dormantStock(products, salesRows, minDays = 150) {
  const sold = new Set((salesRows || []).filter((r) => num(r.qty) > 0).map((r) => key(r.ref)));
  return (products || [])
    .map((p) => ({ product: p, ref: p?.displayRef || p?.ref || "", stock: num(p?.stockSage ?? p?.stock), days: num(p?.daysInStock) }))
    .filter((x) => x.stock > 0 && x.days > minDays && !refsOf(x.product).some((r) => sold.has(r)))
    .sort((a, b) => b.days - a.days || b.stock - a.stock);
}
