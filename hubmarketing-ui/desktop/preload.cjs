const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("desktopShell", {
  getStartupSettings: () => ipcRenderer.invoke("desktop:get-startup-settings"),
  setLaunchAtStartupBackground: (enabled) => ipcRenderer.invoke("desktop:set-launch-at-startup-background", !!enabled),
  quitApp: () => ipcRenderer.invoke("desktop:quit-app"),
  openModuleWindow: (moduleId) => ipcRenderer.invoke("desktop:open-module-window", String(moduleId || "")),
  openCanvaStudio: (campaignId) => ipcRenderer.invoke("desktop:open-canva-studio", String(campaignId || "")),
  // Recherche tapée dans Bulle : la fenêtre principale calcule les suggestions et ouvre la fiche.
  onBulleSearch: (callback) => {
    const handler = (_event, payload) => callback(payload || {});
    ipcRenderer.on("desktop:bulle-search", handler);
    return () => ipcRenderer.removeListener("desktop:bulle-search", handler);
  },
  sendBulleSearchResults: (payload) => ipcRenderer.send("desktop:bulle-search-results", payload || {}),
  onOpenProduct: (callback) => {
    const handler = (_event, payload) => callback(payload || {});
    ipcRenderer.on("desktop:open-product", handler);
    return () => ipcRenderer.removeListener("desktop:open-product", handler);
  },
});

// Bulle sur le bureau : fenêtre transparente pilotée par la page (souris, déplacement).
// Le processus principal n'accepte ces appels que de la fenêtre Bulle.
contextBridge.exposeInMainWorld("bulleShell", {
  setInteractive: (interactive) => ipcRenderer.send("bulle:set-interactive", !!interactive),
  dragBy: (dx, dy) => ipcRenderer.send("bulle:drag-by", Number(dx) || 0, Number(dy) || 0),
  dragEnd: () => ipcRenderer.send("bulle:drag-end"),
  openApp: () => ipcRenderer.send("bulle:open-app"),
  hide: () => ipcRenderer.send("bulle:hide"),
  showMenu: () => ipcRenderer.send("bulle:show-menu"),
  focus: () => ipcRenderer.send("bulle:focus"),
  search: (requestId, query) => ipcRenderer.send("bulle:search", Number(requestId) || 0, String(query || "")),
  onSearchResults: (callback) => {
    const handler = (_event, payload) => callback(payload || {});
    ipcRenderer.on("bulle:search-results", handler);
    return () => ipcRenderer.removeListener("bulle:search-results", handler);
  },
  openProduct: (product) => ipcRenderer.send("bulle:open-product", product || {}),
  onStartSearch: (callback) => {
    const handler = () => callback();
    ipcRenderer.on("bulle:start-search", handler);
    return () => ipcRenderer.removeListener("bulle:start-search", handler);
  },
});

// Studio Canva (volet produits) : photos téléchargées à l'avance, glissées comme de vrais fichiers
// ou copiées dans le presse-papiers. Le processus principal n'accepte ces appels que du volet Studio.
contextBridge.exposeInMainWorld("studioShell", {
  prefetch: (items) => ipcRenderer.invoke("studio:prefetch", Array.isArray(items) ? items : []),
  startDrag: (url) => ipcRenderer.send("studio:start-drag", String(url || "")),
  copyImage: (url, name) => ipcRenderer.invoke("studio:copy-image", String(url || ""), String(name || "")),
});

