// Puente minimo entre las pantallas locales del programa y el proceso principal.
// Las funciones de configuracion solo se exponen a las paginas locales (file://),
// nunca a las paginas que vienen del servidor.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("gestionDesktop", { isDesktop: true });

if (window.location.protocol === "file:") {
  contextBridge.exposeInMainWorld("desktopSetup", {
    getServer: () => ipcRenderer.invoke("desktop:get-server"),
    testAndSaveServer: (url) => ipcRenderer.invoke("desktop:test-and-save-server", url),
    retry: () => ipcRenderer.invoke("desktop:retry"),
    changeServer: () => ipcRenderer.invoke("desktop:change-server"),
  });
}
