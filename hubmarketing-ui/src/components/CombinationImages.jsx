// Attribution des photos PrestaShop aux déclinaisons d'un produit.
import { useCallback, useEffect, useState } from "react";

const imageSrc = (apiBase, productId, imageId) => `${apiBase}/prestashop/image/${productId}/${imageId}`;

export function useCombinationImages({ apiBase, productId, active }) {
  const [state, setState] = useState({ productId: 0, byCombo: null, error: "" });

  useEffect(() => {
    if (!active || !productId) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const r = await fetch(`${apiBase}/prestashop/combination-images/${productId}`);
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j?.ok) throw new Error(j?.message || "Lecture des photos des déclinaisons impossible.");
        const byCombo = {};
        (j.rows || []).forEach((row) => { byCombo[row.id] = row.imageIds || []; });
        if (!cancelled) setState({ productId, byCombo, error: "" });
      } catch (error) {
        if (!cancelled) setState({ productId, byCombo: null, error: String(error?.message || "Lecture impossible.") });
      }
    })();
    return () => { cancelled = true; };
  }, [apiBase, productId, active]);

  const save = useCallback(async (comboId, imageIds) => {
    const r = await fetch(`${apiBase}/prestashop/combinations/${comboId}/images`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ imageIds }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j?.ok) throw new Error(j?.message || "Attribution des photos échouée.");
    setState((prev) => ({ ...prev, byCombo: { ...prev.byCombo, [comboId]: j.imageIds || [] } }));
  }, [apiBase]);

  const current = state.productId === productId ? state : { byCombo: null, error: "" };
  return { byCombo: current.byCombo, error: current.error, save };
}

export function CombinationImageButton({ apiBase, productId, imageIds, open, disabled, onClick }) {
  const first = imageIds?.[0];
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-expanded={open}
      title={first ? "Modifier les photos de cette déclinaison" : "Attribuer une photo à cette déclinaison"}
      style={{ position: "relative", width: 44, height: 44, padding: 0, borderRadius: 10, overflow: "hidden", background: "#fff", border: open ? "2px solid #3b82f6" : first ? "1px solid rgba(203,213,225,.95)" : "1px dashed #94a3b8", color: "#94a3b8", cursor: disabled ? "not-allowed" : "pointer" }}
    >
      {first
        ? <img src={imageSrc(apiBase, productId, first)} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
        : <i className="fa-regular fa-image" />}
      {imageIds?.length > 1 && (
        <span style={{ position: "absolute", right: 0, bottom: 0, fontSize: 9, fontWeight: 800, background: "#0f172a", color: "#fff", borderRadius: "6px 0 0 0", padding: "1px 4px" }}>{imageIds.length}</span>
      )}
    </button>
  );
}

export function CombinationImagePicker({ apiBase, productId, galleryIds, initialIds, onSave, onClose }) {
  const [selected, setSelected] = useState(() => initialIds.filter((id) => galleryIds.includes(id)));
  const [status, setStatus] = useState({ loading: false, error: "" });
  const toggle = (id) => setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const submit = async () => {
    setStatus({ loading: true, error: "" });
    try {
      await onSave(selected);
      onClose();
    } catch (error) {
      setStatus({ loading: false, error: String(error?.message || "Attribution impossible.") });
    }
  };

  const actionStyle = { fontSize: 11, padding: "6px 10px", borderRadius: 6, fontWeight: 700, cursor: status.loading ? "not-allowed" : "pointer" };

  return (
    <div style={{ display: "grid", gap: 8 }}>
      {galleryIds.length === 0 ? (
        <div style={{ fontSize: 11, color: "#64748b" }}>Aucune photo sur PrestaShop : ajoutez-en dans l'onglet Média.</div>
      ) : (
        <>
          <div style={{ fontSize: 11, color: "#64748b" }}>Cliquez sur les photos à attribuer à cette déclinaison.</div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {galleryIds.map((id) => {
              const on = selected.includes(id);
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => toggle(id)}
                  disabled={status.loading}
                  aria-pressed={on}
                  aria-label={`Photo ${id}`}
                  style={{ position: "relative", width: 76, height: 76, padding: 0, borderRadius: 10, overflow: "hidden", background: "#fff", border: on ? "3px solid #3b82f6" : "1px solid rgba(203,213,225,.95)", cursor: "pointer" }}
                >
                  <img src={imageSrc(apiBase, productId, id)} alt="" loading="lazy" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                  {on && <i className="fa-solid fa-circle-check" style={{ position: "absolute", top: 4, right: 4, color: "#3b82f6", background: "#fff", borderRadius: "50%" }} />}
                </button>
              );
            })}
          </div>
        </>
      )}
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        {galleryIds.length > 0 && (
          <button type="button" onClick={submit} disabled={status.loading} style={{ ...actionStyle, border: "1px solid #3b82f6", background: "#eff6ff", color: "#3b82f6" }}>
            {status.loading ? "Enregistrement..." : "Enregistrer les photos"}
          </button>
        )}
        <button type="button" onClick={onClose} disabled={status.loading} style={{ ...actionStyle, border: "1px solid rgba(203,213,225,.95)", background: "#fff", color: "#64748b" }}>
          Annuler
        </button>
        {status.error && <span style={{ fontSize: 10, color: "#ef4444" }}>{status.error}</span>}
      </div>
    </div>
  );
}
