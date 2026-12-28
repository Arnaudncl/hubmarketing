// Téléchargement d'un indicateur : son image telle qu'affichée (PNG) et ses données (XLSX).
import React, { useEffect, useRef, useState } from "react";
import * as XLSX from "xlsx";

const fileName = (title, ext) => {
  const slug = String(title).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const d = new Date();
  return `ventes-${slug}-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}.${ext}`;
};

// sheets : tableau de lignes, ou { "Nom d'onglet": lignes }.
function downloadXlsx(title, sheets) {
  const book = XLSX.utils.book_new();
  Object.entries(Array.isArray(sheets) ? { Données: sheets } : sheets).forEach(([name, rows]) => {
    const sheet = XLSX.utils.aoa_to_sheet(rows);
    sheet["!cols"] = (rows[0] || []).map((_, i) => ({ wch: Math.min(60, Math.max(12, ...rows.map((r) => String(r[i] ?? "").length + 2))) }));
    XLSX.utils.book_append_sheet(book, sheet, name.slice(0, 31));
  });
  XLSX.writeFile(book, fileName(title, "xlsx"));
}

const SVG_PROPS = ["fill", "stroke", "stroke-width", "font-size", "font-weight", "font-family", "text-anchor"];

async function renderCanvas(node) {
  const { default: html2canvas } = await import("html2canvas");
  // html2canvas ignore le CSS des SVG et object-fit : on les reporte sur la copie qu'il dessine.
  const marked = [...node.querySelectorAll("svg *")];
  marked.forEach((el, i) => el.setAttribute("data-export-id", String(i)));
  try {
    return await html2canvas(node, {
      scale: 2, useCORS: true, backgroundColor: "#ffffff", logging: false,
      onclone: (doc) => {
        marked.forEach((el, i) => {
          const copy = doc.querySelector(`[data-export-id="${i}"]`);
          if (!copy) return;
          const style = getComputedStyle(el);
          SVG_PROPS.forEach((p) => copy.style.setProperty(p, style.getPropertyValue(p)));
        });
        doc.querySelectorAll(".sc-photo img").forEach((img) => {
          const box = doc.createElement("div");
          box.style.cssText = `position:absolute;inset:0;background:url("${img.src}") center/contain no-repeat`;
          img.replaceWith(box);
        });
      },
    });
  } finally {
    marked.forEach((el) => el.removeAttribute("data-export-id"));
  }
}

async function downloadPng(title, node) {
  const canvas = await renderCanvas(node);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("Image vide");
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName(title, "png");
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Une page A4 : la carte entière, réduite pour tenir dans les marges.
async function downloadPdf(title, node) {
  const [canvas, { jsPDF }] = await Promise.all([renderCanvas(node), import("jspdf")]);
  const pdf = new jsPDF({ unit: "mm", format: "a4" });
  const margin = 8;
  const scale = Math.min((210 - 2 * margin) / canvas.width, (297 - 2 * margin) / canvas.height);
  const width = canvas.width * scale;
  pdf.addImage(canvas.toDataURL("image/jpeg", 0.95), "JPEG", (210 - width) / 2, margin, width, canvas.height * scale);
  pdf.save(fileName(title, "pdf"));
}

// Bouton « … » : les deux choix défilent à son ouverture.
export function ExportMenu({ title, target, data, pdf }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const root = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const outside = (e) => { if (!root.current?.contains(e.target)) setOpen(false); };
    // Échap ferme d'abord ce menu, pas la fenêtre qui le contient.
    const escape = (e) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); } };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape, true);
    root.current?.querySelector(".sc-export-tray button")?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape, true);
    };
  }, [open]);
  const run = (action) => async () => {
    setError("");
    setOpen(false);
    try { await action(); } catch (e) { setError(e?.message || "Téléchargement impossible"); }
  };
  return (
    <span className={`sc-export${open ? " open" : ""}`} ref={root} data-html2canvas-ignore="true">
      {error && <small className="sc-down" role="alert">{error}</small>}
      <span className="sc-export-tray">
        {pdf && <button type="button" tabIndex={open ? 0 : -1} onClick={run(() => downloadPdf(title, target.current))}>PDF</button>}
        <button type="button" tabIndex={open ? 0 : -1} onClick={run(() => downloadPng(title, target.current))}>Image</button>
        {data && <button type="button" tabIndex={open ? 0 : -1} onClick={run(() => downloadXlsx(title, data()))}>Excel</button>}
      </span>
      <button type="button" className="sc-export-more" aria-expanded={open} aria-label={`Télécharger : ${title}`} title="Télécharger" onClick={() => setOpen((v) => !v)}>…</button>
    </span>
  );
}
