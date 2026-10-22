// Export PDF de l'aperçu « Sélection produits » (A4 portrait), en mise en page magazine ou catalogue.
// Construit avec jsPDF (texte vectoriel, photos recadrées et recompressées en JPEG) plutôt que par
// capture d'écran : rendu net à l'impression et fichier léger.
import { jsPDF } from "jspdf";

const PAGE_W = 210;
const PAGE_H = 297;
const MARGIN = 14;
const CONTENT_W = PAGE_W - MARGIN * 2;
const INK = [31, 45, 61];
const INK_DIM = [76, 98, 120];
const INK_MUTED = [123, 140, 159];
const ACCENT = [30, 149, 172];
const RULE = [221, 227, 234];

const fmtPrice = (n) => `${Math.round(Number(n) || 0).toLocaleString("fr-FR").replace(/ | /g, " ")} F`;

// Photo recadrée au ratio voulu (comme object-fit: cover) et réduite, en JPEG data URL.
async function loadCoverImage(url, ratio, maxPx = 1400) {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const blob = await res.blob();
    const bitmap = await createImageBitmap(blob);
    const srcRatio = bitmap.width / bitmap.height;
    let sw = bitmap.width;
    let sh = bitmap.height;
    if (srcRatio > ratio) sw = sh * ratio; else sh = sw / ratio;
    const sx = (bitmap.width - sw) / 2;
    const sy = (bitmap.height - sh) / 2;
    const outW = Math.min(maxPx, Math.round(sw));
    const outH = Math.round(outW / ratio);
    const canvas = document.createElement("canvas");
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff"; // fond blanc sous les PNG transparents
    ctx.fillRect(0, 0, outW, outH);
    ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, outW, outH);
    bitmap.close?.();
    return canvas.toDataURL("image/jpeg", 0.85);
  } catch {
    return null;
  }
}

function drawHeader(doc, title, count) {
  doc.setFont("helvetica", "bold");
  doc.setFontSize(7.5);
  doc.setTextColor(...INK_MUTED);
  doc.text("HOUSE STORE · SÉLECTION", MARGIN, MARGIN + 3);
  doc.setFont("times", "bold");
  doc.setFontSize(24);
  doc.setTextColor(...INK);
  doc.text(doc.splitTextToSize(title || "Sélection", CONTENT_W - 45)[0], MARGIN, MARGIN + 13);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  doc.setTextColor(...INK_MUTED);
  doc.text(`${count} produit(s) · ${new Date().toLocaleDateString("fr-FR")}`, PAGE_W - MARGIN, MARGIN + 13, { align: "right" });
  doc.setDrawColor(...INK);
  doc.setLineWidth(0.6);
  doc.line(MARGIN, MARGIN + 17, PAGE_W - MARGIN, MARGIN + 17);
  return MARGIN + 25;
}

function drawFooter(doc, page, pages) {
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  doc.setTextColor(...INK_MUTED);
  doc.text(`${page} / ${pages}`, PAGE_W - MARGIN, PAGE_H - 8, { align: "right" });
}

function drawImageBox(doc, img, x, y, w, h) {
  if (img) doc.addImage(img, "JPEG", x, y, w, h, undefined, "FAST");
  else {
    doc.setFillColor(244, 246, 249);
    doc.rect(x, y, w, h, "F");
  }
}

// Bloc texte d'un produit (famille, désignation, texte, prix + réf.) ; renvoie la hauteur utilisée.
function drawProductText(doc, item, x, y, w, { nameSize = 12, textSize = 8.5, maxTextLines = 6 } = {}) {
  let cy = y;
  if (item.family) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(6.5);
    doc.setTextColor(...ACCENT);
    doc.text(String(item.family).toUpperCase(), x, cy + 2.5);
    cy += 4.5;
  }
  doc.setFont("times", "bold");
  doc.setFontSize(nameSize);
  doc.setTextColor(...INK);
  const nameLines = doc.splitTextToSize(item.designation || item.ref, w).slice(0, 3);
  doc.text(nameLines, x, cy + nameSize * 0.35);
  cy += nameLines.length * nameSize * 0.42 + 1.5;
  const text = String(item.text || "").trim();
  if (text) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(textSize);
    doc.setTextColor(...INK_DIM);
    let lines = doc.splitTextToSize(text, w);
    if (lines.length > maxTextLines) lines = [...lines.slice(0, maxTextLines - 1), `${lines[maxTextLines - 1].replace(/\s+\S*$/, "")}…`];
    doc.text(lines, x, cy + textSize * 0.35);
    cy += lines.length * textSize * 0.42 + 1.5;
  }
  doc.setDrawColor(...RULE);
  doc.setLineWidth(0.2);
  doc.line(x, cy + 1, x + w, cy + 1);
  doc.setFont("times", "bold");
  doc.setFontSize(nameSize > 14 ? 13 : 10.5);
  doc.setTextColor(...INK);
  doc.text(fmtPrice(item.price), x, cy + 5.5);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7);
  doc.setTextColor(...INK_MUTED);
  doc.text(`Réf. ${item.ref}`, x + w, cy + 5.5, { align: "right" });
  return cy + 7.5 - y;
}

export async function buildSelectionPdf({ title, items, layout = "editorial", imageUrl, onProgress }) {
  const doc = new jsPDF({ unit: "mm", format: "a4", orientation: "portrait" });
  doc.setProperties({ title: title || "Sélection", creator: "House Insight" });
  let y = drawHeader(doc, title, items.length);
  const newPage = () => { doc.addPage(); y = MARGIN; };

  if (layout === "catalog") {
    // Catalogue : une ligne par produit (photo carrée à gauche, texte à droite).
    const imgSize = 38; // 5 produits par page
    const rowH = imgSize + 7;
    for (const [i, item] of items.entries()) {
      onProgress?.(i + 1, items.length);
      if (y + rowH > PAGE_H - 16) newPage();
      const img = await loadCoverImage(imageUrl(item, item.mainImage), 1, 700);
      drawImageBox(doc, img, MARGIN, y, imgSize, imgSize);
      drawProductText(doc, item, MARGIN + imgSize + 7, y, CONTENT_W - imgSize - 7, { nameSize: 12, textSize: 8.5, maxTextLines: 5 });
      y += rowH;
      doc.setDrawColor(...RULE);
      doc.line(MARGIN, y - 4, PAGE_W - MARGIN, y - 4);
    }
  } else {
    // Magazine : premier produit en vedette pleine largeur, puis grille de 2 colonnes.
    const [hero, ...rest] = items;
    if (hero) {
      onProgress?.(1, items.length);
      const heroH = CONTENT_W * 0.5;
      const img = await loadCoverImage(imageUrl(hero, hero.mainImage), CONTENT_W / heroH, 1800);
      drawImageBox(doc, img, MARGIN, y, CONTENT_W, heroH);
      y += heroH + 5;
      y += drawProductText(doc, hero, MARGIN, y, CONTENT_W, { nameSize: 18, textSize: 10, maxTextLines: 6 }) + 8;
    }
    const gap = 8;
    const colW = (CONTENT_W - gap) / 2;
    // Hauteurs choisies pour tenir une rangée sous la vedette et deux rangées par page suivante.
    const cellImgH = colW * 0.66;
    const cellH = cellImgH + 44;
    for (let i = 0; i < rest.length; i += 2) {
      if (y + cellH > PAGE_H - 16) newPage();
      for (let c = 0; c < 2 && i + c < rest.length; c += 1) {
        const item = rest[i + c];
        onProgress?.(i + c + 2, items.length);
        const x = MARGIN + c * (colW + gap);
        const img = await loadCoverImage(imageUrl(item, item.mainImage), colW / cellImgH, 1000);
        drawImageBox(doc, img, x, y, colW, cellImgH);
        drawProductText(doc, item, x, y + cellImgH + 4, colW, { nameSize: 12, textSize: 8, maxTextLines: 4 });
      }
      y += cellH;
    }
  }

  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p += 1) {
    doc.setPage(p);
    drawFooter(doc, p, pages);
  }
  return doc;
}
