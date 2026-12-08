import { useEffect, useMemo, useRef, useState } from "react";

// Liste déroulante avec recherche : on clique, on tape, la liste se filtre (sans tenir compte
// des accents ni des majuscules, n'importe où dans le libellé). Flèches + Entrée pour choisir,
// Échap pour fermer.
//   options : [{ value, label }]
//   value   : valeur sélectionnée (affichée dans le champ quand il est fermé)
//   onChange(value)
const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

export default function SearchSelect({
  options = [], value = "", onChange = () => {}, placeholder = "Rechercher…",
  displayLabel = null, style = {}, disabled = false, maxHeight = 280,
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const rootRef = useRef(null);
  const listRef = useRef(null);
  const inputRef = useRef(null);

  const selected = options.find((o) => String(o.value) === String(value));
  const shown = displayLabel ?? (selected ? selected.label : "");

  const filtered = useMemo(() => {
    const q = norm(query).trim();
    if (!q) return options;
    const words = q.split(/\s+/);
    return options.filter((o) => { const l = norm(o.label); return words.every((w) => l.includes(w)); });
  }, [options, query]);

  useEffect(() => { setActive(0); }, [query, open]);
  useEffect(() => {
    if (!open) return undefined;
    const onDoc = (e) => { if (rootRef.current && !rootRef.current.contains(e.target)) { setOpen(false); setQuery(""); } };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);
  useEffect(() => {
    const el = listRef.current?.children?.[active];
    if (el && typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "nearest" });
  }, [active]);

  const pick = (o) => {
    if (!o || o.disabled) return;
    onChange(o.value);
    setOpen(false);
    setQuery("");
    inputRef.current?.blur();
  };

  const onKeyDown = (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); setActive((i) => Math.min(i + 1, filtered.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => Math.max(i - 1, 0)); }
    else if (e.key === "Enter") { e.preventDefault(); if (open) pick(filtered[active]); else setOpen(true); }
    else if (e.key === "Escape") { setOpen(false); setQuery(""); }
    else if (e.key === "Tab") { setOpen(false); setQuery(""); }
  };

  return (
    <div ref={rootRef} style={{ position: "relative", width: "100%" }}>
      <input
        ref={inputRef}
        type="text"
        value={open ? query : shown}
        placeholder={open ? (shown || placeholder) : placeholder}
        disabled={disabled}
        onFocus={() => { setOpen(true); setQuery(""); }}
        onClick={() => setOpen(true)}
        onChange={(e) => { setQuery(e.target.value); setOpen(true); }}
        onKeyDown={onKeyDown}
        role="combobox"
        aria-expanded={open}
        aria-autocomplete="list"
        autoComplete="off"
        style={{ ...style, width: "100%", boxSizing: "border-box", cursor: disabled ? "not-allowed" : "text", textOverflow: "ellipsis" }}
      />
      {open && !disabled && (
        <div
          ref={listRef}
          role="listbox"
          style={{
            position: "absolute", top: "calc(100% + 4px)", left: 0, right: 0, zIndex: 1200,
            maxHeight, overflowY: "auto", background: "#fff", border: "1px solid rgba(203,213,225,.95)",
            borderRadius: 10, boxShadow: "0 10px 28px rgba(15,23,42,.14)", padding: 4,
            textTransform: "none", letterSpacing: 0, textAlign: "left",
          }}
        >
          {filtered.length === 0 && (
            <div style={{ padding: "8px 10px", fontSize: 12, color: "#94a3b8" }}>Aucun résultat</div>
          )}
          {filtered.map((o, i) => (
            <div
              key={`${o.value}-${i}`}
              role="option"
              aria-selected={String(o.value) === String(value)}
              onMouseDown={(e) => { e.preventDefault(); pick(o); }}
              onMouseEnter={() => setActive(i)}
              style={{
                padding: "7px 10px", borderRadius: 7, fontSize: 12.5, cursor: o.disabled ? "default" : "pointer",
                color: o.disabled ? "#94a3b8" : "#334155",
                background: i === active ? "rgba(14,165,233,.12)" : "transparent",
                fontWeight: String(o.value) === String(value) ? 700 : 400,
                whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
              }}
            >
              {o.label}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
