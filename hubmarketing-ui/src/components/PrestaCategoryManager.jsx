import { useCallback, useEffect, useMemo, useState } from "react";

// Gestion des catégories PrestaShop : nombre de produits, afficher/masquer, supprimer.
// La suppression n'est proposée que pour une catégorie vide et sans sous-catégorie ;
// le serveur revérifie sur PrestaShop avant de supprimer.

const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const PROTECTED = new Set([1, 2]);

const readName = (raw) => {
  if (raw == null) return "";
  if (typeof raw === "string" || typeof raw === "number") return String(raw);
  if (Array.isArray(raw)) return readName(raw[0]?.value ?? raw[0]);
  if (typeof raw === "object") return readName(raw.value ?? raw.language ?? raw["#text"] ?? "");
  return "";
};
const assocCount = (node) => {
  if (!node) return null;
  if (Array.isArray(node)) return node.length;
  if (typeof node === "object") return 1;
  return 0;
};

export default function PrestaCategoryManager({ apiBase = "/api", countsById = {}, mojibakeFix = (s) => s, onClose = () => {}, onChanged = () => {} }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [busyId, setBusyId] = useState(0);
  const [query, setQuery] = useState("");
  const [onlyEmpty, setOnlyEmpty] = useState(false);
  const [changed, setChanged] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const r = await fetch(`${apiBase}/prestashop/categories?limit=3000&nocache=1`);
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j?.ok) throw new Error(j?.message || `HTTP ${r.status}`);
      setRows(Array.isArray(j.rows) ? j.rows : []);
    } catch (e) {
      setError(`Chargement des catégories impossible : ${e?.message || "erreur"}`);
    } finally {
      setLoading(false);
    }
  }, [apiBase]);

  useEffect(() => { load(); }, [load]);

  const list = useMemo(() => {
    const byId = new Map(rows.map((c) => [Number(c.id), c]));
    const childCount = new Map();
    rows.forEach((c) => {
      const p = Number(c.id_parent || 0);
      if (p) childCount.set(p, (childCount.get(p) || 0) + 1);
    });
    return rows
      .map((c) => {
        const id = Number(c.id);
        const name = mojibakeFix(readName(c.name)) || `Catégorie #${id}`;
        const parent = byId.get(Number(c.id_parent || 0));
        const fromPresta = assocCount(c.associations?.products);
        const products = fromPresta != null ? fromPresta : (countsById[id] || 0);
        return {
          id, name,
          parentName: parent ? mojibakeFix(readName(parent.name)) : "",
          active: String(c.active) === "1" || c.active === true,
          products,
          children: childCount.get(id) || 0,
          protected: PROTECTED.has(id),
        };
      })
      .filter((c) => c.id !== 1)
      .sort((a, b) => a.name.localeCompare(b.name, "fr", { sensitivity: "base" }));
  }, [rows, countsById, mojibakeFix]);

  const shown = useMemo(() => {
    const words = norm(query).trim().split(/\s+/).filter(Boolean);
    return list.filter((c) => {
      if (onlyEmpty && (c.products > 0 || c.children > 0)) return false;
      if (!words.length) return true;
      const hay = norm(`${c.name} ${c.parentName}`);
      return words.every((w) => hay.includes(w));
    });
  }, [list, query, onlyEmpty]);

  const post = async (path, body) => {
    const r = await fetch(`${apiBase}/prestashop/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j?.ok) throw new Error(j?.message || `HTTP ${r.status}`);
    return j;
  };

  const toggle = async (c) => {
    setBusyId(c.id); setError(""); setNote("");
    try {
      await post("category-active", { categoryId: c.id, active: !c.active });
      setRows((prev) => prev.map((r) => (Number(r.id) === c.id ? { ...r, active: c.active ? "0" : "1" } : r)));
      setNote(`« ${c.name} » est maintenant ${c.active ? "masquée" : "affichée"} sur le site.`);
      setChanged(true);
    } catch (e) {
      setError(`${c.name} : ${e?.message || "échec"}`);
    } finally {
      setBusyId(0);
    }
  };

  const remove = async (c) => {
    if (!window.confirm(`Supprimer définitivement la catégorie PrestaShop « ${c.name} » ?\nCette action est irréversible.`)) return;
    setBusyId(c.id); setError(""); setNote("");
    try {
      await post("delete-category", { categoryId: c.id });
      setRows((prev) => prev.filter((r) => Number(r.id) !== c.id));
      setNote(`« ${c.name} » a été supprimée.`);
      setChanged(true);
    } catch (e) {
      setError(`${c.name} : ${e?.message || "échec"}`);
    } finally {
      setBusyId(0);
    }
  };

  const close = () => { if (changed) onChanged(); onClose(); };

  const btn = { padding: "5px 10px", borderRadius: 8, border: "1px solid rgba(203,213,225,.95)", background: "#fff", fontSize: 11.5, fontWeight: 600, cursor: "pointer", whiteSpace: "nowrap" };

  return (
    <div onClick={() => !busyId && close()} style={{ position: "fixed", inset: 0, background: "rgba(2,6,23,.44)", zIndex: 940, display: "grid", placeItems: "center", padding: 18, backdropFilter: "blur(6px)" }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: "min(760px,96vw)", maxHeight: "88vh", background: "#fff", border: "1px solid rgba(203,213,225,.95)", borderRadius: 16, display: "flex", flexDirection: "column" }}>
        <div style={{ padding: "12px 16px", borderBottom: "1px solid rgba(226,232,240,1)", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
          <div style={{ fontSize: 14, fontWeight: 700, color: "#0f172a" }}>Catégories PrestaShop</div>
          <button onClick={close} disabled={!!busyId} style={btn}>Fermer</button>
        </div>
        <div style={{ padding: "10px 16px", display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", borderBottom: "1px solid rgba(226,232,240,1)" }}>
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Tapez pour chercher une catégorie…"
            style={{ flex: 1, minWidth: 220, height: 36, border: "1px solid rgba(203,213,225,.95)", borderRadius: 10, padding: "0 10px", fontSize: 12.5, outline: "none", fontFamily: "inherit" }}
          />
          <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "#475569", cursor: "pointer" }}>
            <input type="checkbox" checked={onlyEmpty} onChange={(e) => setOnlyEmpty(e.target.checked)} />
            Seulement les catégories vides
          </label>
          <button onClick={load} disabled={loading || !!busyId} style={btn}>{loading ? "Chargement…" : "Actualiser"}</button>
        </div>
        {(error || note) && (
          <div role="status" style={{ padding: "8px 16px", fontSize: 12, color: error ? "#b91c1c" : "#047857" }}>{error || note}</div>
        )}
        <div style={{ overflowY: "auto", flex: 1 }}>
          {loading && !rows.length ? (
            <div style={{ padding: 24, textAlign: "center", fontSize: 12.5, color: "#64748b" }}>Chargement des catégories PrestaShop…</div>
          ) : shown.length === 0 ? (
            <div style={{ padding: 24, textAlign: "center", fontSize: 12.5, color: "#64748b" }}>Aucune catégorie ne correspond.</div>
          ) : (
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
              <thead>
                <tr style={{ position: "sticky", top: 0, background: "#f8fafc", zIndex: 1 }}>
                  {["Catégorie", "Produits", "Site", ""].map((h, i) => (
                    <th key={i} style={{ textAlign: i === 1 ? "right" : "left", padding: "8px 12px", fontSize: 10.5, color: "#94a3b8", textTransform: "uppercase", letterSpacing: 1, fontWeight: 700 }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {shown.map((c) => {
                  const busy = busyId === c.id;
                  const deleteBlocked = c.protected ? "Catégorie système, non supprimable"
                    : c.products > 0 ? `${c.products} produit(s) encore dans cette catégorie : déplacez-les d'abord`
                    : c.children > 0 ? `${c.children} sous-catégorie(s) : supprimez-les ou déplacez-les d'abord`
                    : "";
                  return (
                    <tr key={c.id} style={{ borderTop: "1px solid rgba(226,232,240,1)", opacity: busy ? 0.55 : 1 }}>
                      <td style={{ padding: "8px 12px" }}>
                        <div style={{ fontWeight: 600, color: "#0f172a" }}>{c.name}</div>
                        <div style={{ fontSize: 11, color: "#94a3b8" }}>
                          {c.parentName ? `dans ${c.parentName}` : ""}{c.children ? `${c.parentName ? " · " : ""}${c.children} sous-catégorie(s)` : ""}
                        </div>
                      </td>
                      <td style={{ padding: "8px 12px", textAlign: "right", fontVariantNumeric: "tabular-nums", fontWeight: 600, color: c.products ? "#0f172a" : "#94a3b8" }}>{c.products}</td>
                      <td style={{ padding: "8px 12px" }}>
                        <span style={{ fontSize: 11, fontWeight: 700, padding: "2px 8px", borderRadius: 999, background: c.active ? "#ecfdf5" : "#f1f5f9", color: c.active ? "#047857" : "#64748b" }}>
                          {c.active ? "Affichée" : "Masquée"}
                        </span>
                      </td>
                      <td style={{ padding: "8px 12px", textAlign: "right" }}>
                        <div style={{ display: "inline-flex", gap: 6 }}>
                          <button
                            onClick={() => toggle(c)}
                            disabled={busy || !!busyId || c.protected}
                            title={c.protected ? "Catégorie système" : undefined}
                            style={{ ...btn, opacity: c.protected ? 0.45 : 1, cursor: c.protected ? "not-allowed" : "pointer" }}
                          >
                            {busy ? "…" : c.active ? "Masquer" : "Afficher"}
                          </button>
                          <button
                            onClick={() => remove(c)}
                            disabled={busy || !!busyId || !!deleteBlocked}
                            title={deleteBlocked || "Supprimer cette catégorie vide"}
                            style={{ ...btn, color: deleteBlocked ? "#94a3b8" : "#b91c1c", borderColor: deleteBlocked ? "rgba(203,213,225,.95)" : "#fecaca", cursor: deleteBlocked ? "not-allowed" : "pointer" }}
                          >
                            Supprimer
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
        <div style={{ padding: "8px 16px", borderTop: "1px solid rgba(226,232,240,1)", fontSize: 11, color: "#64748b" }}>
          Produits = articles associés à la catégorie sur PrestaShop. Seules les catégories vides et sans sous-catégorie peuvent être supprimées.
        </div>
      </div>
    </div>
  );
}
