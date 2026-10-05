const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("desktopShell", {
  getStartupSettings: () => ipcRenderer.invoke("desktop:get-startup-settings"),
  setLaunchAtStartupBackground: (enabled) => ipcRenderer.invoke("desktop:set-launch-at-startup-background", !!enabled),
  quitApp: () => ipcRenderer.invoke("desktop:quit-app"),
  openModuleWindow: (moduleId) => ipcRenderer.invoke("desktop:open-module-window", String(moduleId || "")),
  openCanvaStudio: (campaignId) => ipcRenderer.invoke("desktop:open-canva-studio", String(campaignId || "")),
});

// Studio Canva (volet produits) : photos téléchargées à l'avance, glissées comme de vrais fichiers
// ou copiées dans le presse-papiers. Le processus principal n'accepte ces appels que du volet Studio.
contextBridge.exposeInMainWorld("studioShell", {
  prefetch: (items) => ipcRenderer.invoke("studio:prefetch", Array.isArray(items) ? items : []),
  startDrag: (url) => ipcRenderer.send("studio:start-drag", String(url || "")),
  copyImage: (url, name) => ipcRenderer.invoke("studio:copy-image", String(url || ""), String(name || "")),
});

