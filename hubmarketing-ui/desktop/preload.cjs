const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("desktopShell", {
  getStartupSettings: () => ipcRenderer.invoke("desktop:get-startup-settings"),
  setLaunchAtStartupBackground: (enabled) => ipcRenderer.invoke("desktop:set-launch-at-startup-background", !!enabled),
  quitApp: () => ipcRenderer.invoke("desktop:quit-app"),
  openModuleWindow: (moduleId) => ipcRenderer.invoke("desktop:open-module-window", String(moduleId || "")),
});

