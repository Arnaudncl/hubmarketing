// Fenêtre H-Social : le module occupe toute la fenêtre ; dans son onglet Studio, Canva s'affiche à droite.
// Les téléchargements de visuels faits dans Canva sont envoyés au bac du serveur H-Social au lieu d'ouvrir
// « Enregistrer sous ». En cas d'échec, le fichier est gardé dans Téléchargements : l'export n'est jamais perdu.
const path = require("path");
const fs = require("fs");
const { randomUUID } = require("crypto");
const { app, BaseWindow, WebContentsView, ipcMain, clipboard, nativeImage, session, shell } = require("electron");

const CANVA_PARTITION = "persist:canva";
const VISUAL_TYPES = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
  ".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm", ".zip": "application/zip",
};
const VISUAL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_DRAG_FILE = 50 * 1024 * 1024;
const LEFT_RATIO = 0.42;
const LEFT_MIN = 460;
const safeName = (name) => String(name || "visuel").replace(/[<>:"/\\|?*\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 90) || "visuel";
const isHttp = (url) => /^https?:\/\//i.test(String(url || ""));

function createHSocialWindow({ baseUrl, preload, icon, setupCanvaView, isForeignCanvaView = () => false, canvaUrl = "https://www.canva.com/" }) {
  let current = null; // { win, left, right, canvaShown }
  let captureInstalled = false;
  const visualFiles = new Map(); // id du visuel -> fichier temporaire pour le glisser vers Canva
  const tempRoot = () => path.join(app.getPath("temp"), "house-insight-hsocial");
  const alive = () => !!current && !current.win.isDestroyed();
  const notify = (message) => { if (alive()) current.left.webContents.send("hsocial:visuals", message); };

  function layout() {
    if (!alive()) return;
    const { width, height } = current.win.getContentBounds();
    const leftWidth = current.canvaShown ? Math.max(LEFT_MIN, Math.round(width * LEFT_RATIO)) : width;
    current.left.setBounds({ x: 0, y: 0, width: leftWidth, height });
    if (current.right) current.right.setBounds({ x: leftWidth, y: 0, width: Math.max(0, width - leftWidth), height });
  }

  function setCanvaShown(shown) {
    if (!alive()) return;
    if (shown && !current.right) {
      const right = new WebContentsView({ webPreferences: { contextIsolation: true, sandbox: true, partition: CANVA_PARTITION } });
      setupCanvaView(right);
      current.win.contentView.addChildView(right);
      current.right = right;
      right.webContents.loadURL(canvaUrl);
    }
    if (current.right) current.right.setVisible(shown);
    current.canvaShown = shown;
    layout();
  }

  async function sendToStudio(file, name, type) {
    const r = await fetch(`${baseUrl()}/api/studio/visuals?source=canva&name=${encodeURIComponent(name)}`, {
      method: "POST", headers: { "Content-Type": type }, body: fs.readFileSync(file), signal: AbortSignal.timeout(300_000),
    }).catch((err) => { throw new Error(`Serveur H-Social injoignable (${err.message}).`); });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(body.error || `Serveur H-Social : HTTP ${r.status}.`);
    return body.added || [];
  }

  function keepInDownloads(file, name) {
    const dir = app.getPath("downloads");
    const { name: base, ext } = path.parse(name);
    let target = path.join(dir, name);
    for (let i = 1; fs.existsSync(target); i++) target = path.join(dir, `${base} (${i})${ext}`);
    fs.copyFileSync(file, target);
    return target;
  }

  async function onDownloadDone(file, name, type, state) {
    try {
      if (state === "cancelled") return;
      if (state !== "completed") { notify({ error: `Téléchargement interrompu depuis Canva : ${name}.` }); return; }
      try {
        const added = await sendToStudio(file, name, type);
        notify({ count: added.length });
      } catch (err) {
        console.error("[H-Social] Envoi au Studio :", err.message);
        const kept = keepInDownloads(file, name);
        notify({ error: `${err.message} Le fichier est gardé dans Téléchargements : ${path.basename(kept)}.` });
      }
    } catch (err) {
      console.error("[H-Social] Export Canva :", err.message);
      notify({ error: `Export Canva non récupéré : ${err.message}` });
    } finally {
      fs.rm(path.dirname(file), { recursive: true, force: true }, () => {});
    }
  }

  // Seuls les visuels sont interceptés : un PDF (ou tout autre format) garde le téléchargement normal.
  function installCapture() {
    if (captureInstalled) return;
    captureInstalled = true;
    session.fromPartition(CANVA_PARTITION).on("will-download", (_event, item, contents) => {
      if (!alive() || !current.canvaShown || isForeignCanvaView(contents)) return;
      const name = safeName(item.getFilename());
      const type = VISUAL_TYPES[path.extname(name).toLowerCase()];
      if (!type) return;
      const dir = path.join(tempRoot(), `dl-${randomUUID()}`);
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, name);
      item.setSavePath(file);
      item.once("done", (_e, state) => { onDownloadDone(file, name, type, state); });
    });
  }

  function open(hash = "") {
    installCapture();
    if (alive()) {
      if (hash) current.left.webContents.loadURL(`${baseUrl()}/${hash}`);
      if (current.win.isMinimized()) current.win.restore();
      current.win.show();
      current.win.focus();
      return { ok: true, reused: true };
    }
    const win = new BaseWindow({
      width: 1680, height: 980, minWidth: 1100, minHeight: 700,
      title: "H-Social — House Insight", backgroundColor: "#f4f6f9", icon: icon(), autoHideMenuBar: true,
    });
    const left = new WebContentsView({ webPreferences: { contextIsolation: true, sandbox: true, preload } });
    win.contentView.addChildView(left);
    const instance = { win, left, right: null, canvaShown: false };
    current = instance;
    const target = `${baseUrl()}/${hash}`;
    const origin = new URL(target).origin;
    layout();
    win.on("resize", layout);

    // La vue a accès aux fonctions de l'application : elle ne quitte jamais H-Social.
    left.webContents.on("will-navigate", (event, url) => {
      if (url.startsWith(`${origin}/`)) return;
      event.preventDefault();
      if (isHttp(url)) shell.openExternal(url);
    });
    left.webContents.setWindowOpenHandler(({ url }) => {
      if (isHttp(url)) shell.openExternal(url);
      return { action: "deny" };
    });
    left.webContents.on("before-input-event", (event, input) => {
      if (input.type === "keyDown" && (input.key === "F5" || (input.control && input.key.toLowerCase() === "r"))) {
        event.preventDefault();
        left.webContents.loadURL(left.webContents.getURL().startsWith(origin) ? left.webContents.getURL() : target);
      }
    });
    left.webContents.on("did-fail-load", (_event, code, description, _url, isMainFrame) => {
      if (!isMainFrame || code === -3) return; // -3 : chargement remplacé par un autre
      console.error("[H-Social] Chargement :", description);
      const html = `<!doctype html><meta charset="utf-8"><title>H-Social</title><body style="font-family:Segoe UI,sans-serif;display:grid;place-items:center;height:100vh;margin:0;color:#334155;text-align:center"><div><h1 style="font-size:20px">H-Social ne répond pas</h1><p>Le serveur H-Social est peut-être arrêté.<br>Appuyez sur F5 pour réessayer.</p></div>`;
      left.webContents.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    });
    win.on("closed", () => {
      try { left.webContents.close(); } catch {}
      try { instance.right?.webContents.close(); } catch {}
      if (current === instance) current = null;
    });
    left.webContents.loadURL(target);
    return { ok: true, reused: false };
  }

  const isOwnSender = (event) => alive() && event.sender === current.left.webContents;

  async function fetchVisual(id, name) {
    if (!VISUAL_ID.test(id)) return null;
    const known = visualFiles.get(id);
    if (known && fs.existsSync(known)) return known;
    const r = await fetch(`${baseUrl()}/api/studio/visuals/${id}/file`, { signal: AbortSignal.timeout(120_000) });
    if (!r.ok || Number(r.headers.get("content-length") || 0) > MAX_DRAG_FILE) return null;
    const dir = path.join(tempRoot(), id);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, safeName(name));
    fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
    visualFiles.set(id, file);
    return file;
  }

  function registerIpc() {
    ipcMain.on("hsocial:set-canva", (event, shown) => { if (isOwnSender(event)) setCanvaShown(!!shown); });
    ipcMain.handle("hsocial:prefetch", async (event, items) => {
      if (!isOwnSender(event)) return { ok: false };
      const list = (Array.isArray(items) ? items : []).slice(0, 60);
      for (let i = 0; i < list.length; i += 4) {
        await Promise.all(list.slice(i, i + 4).map(({ id, name }) => fetchVisual(String(id || ""), name).catch(() => null)));
      }
      return { ok: true };
    });
    ipcMain.on("hsocial:start-drag", (event, id) => {
      if (!isOwnSender(event)) return;
      const file = visualFiles.get(String(id || ""));
      if (!file || !fs.existsSync(file)) return;
      let image = nativeImage.createFromPath(file);
      image = image.isEmpty() ? nativeImage.createFromPath(icon() || "") : image.resize({ width: 96 });
      event.sender.startDrag({ file, icon: image });
    });
    ipcMain.handle("hsocial:copy-image", async (event, id, name) => {
      if (!isOwnSender(event)) return { ok: false };
      const file = await fetchVisual(String(id || ""), name).catch(() => null);
      const image = file ? nativeImage.createFromPath(file) : null;
      if (!image || image.isEmpty()) return { ok: false };
      clipboard.writeImage(image);
      return { ok: true };
    });
  }

  return { open, registerIpc };
}

module.exports = { createHSocialWindow };
