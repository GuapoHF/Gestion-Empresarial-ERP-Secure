// Gestion Empresarial — aplicacion de escritorio (Windows / macOS / Linux).
//
// El programa es una ventana propia que abre el sistema publicado en internet (Render + Supabase).
// No guarda contrasenas de la base de datos ni secretos: solo la direccion del servidor.
// Como las pantallas vienen del servidor, cada actualizacion del sistema llega sola a todas las PCs;
// el instalador solo se vuelve a descargar si cambia el propio programa (rara vez).
const { app, BrowserWindow, Menu, dialog, ipcMain, net, shell } = require("electron");
const fs = require("fs");
const path = require("path");

const APP_NAME = "Gestion Empresarial";
const UA_SUFFIX = ` GestionEmpresarialDesktop/${app.getVersion()}`;
let mainWindow = null;

// ---------- Configuracion: direccion del servidor ----------

function settingsPath() {
  return path.join(app.getPath("userData"), "settings.json");
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return {};
  }
}

function normalizeServerUrl(value) {
  let text = String(value || "").trim();
  if (!text) return "";
  if (!/^https?:\/\//i.test(text)) text = `https://${text}`;
  try {
    const url = new URL(text);
    const isLocal = ["localhost", "127.0.0.1"].includes(url.hostname) || /^192\.168\.|^10\./.test(url.hostname);
    if (url.protocol !== "https:" && !isLocal) return "";
    return url.origin;
  } catch {
    return "";
  }
}

function configuredServerUrl() {
  // 1) La que eligio el usuario en este equipo; 2) la que trae el instalador (app-config.json).
  const saved = normalizeServerUrl(readJson(settingsPath()).serverUrl);
  if (saved) return saved;
  return normalizeServerUrl(readJson(path.join(__dirname, "app-config.json")).serverUrl);
}

function saveServerUrl(url) {
  fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
  fs.writeFileSync(settingsPath(), JSON.stringify({ serverUrl: url }, null, 2));
}

async function checkServer(url) {
  const response = await net.fetch(`${url}/api/health`, { cache: "no-store" });
  if (!response.ok) throw new Error(`El servidor respondio ${response.status}.`);
  const data = await response.json();
  if (data?.service !== "Gestion Empresarial") throw new Error("Esa direccion no es un servidor de Gestion Empresarial.");
  return data;
}

// ---------- Ventana ----------

function loadLocalPage(name, query = {}) {
  return mainWindow.loadFile(path.join(__dirname, "pages", name), { query });
}

function openSystem() {
  const serverUrl = configuredServerUrl();
  if (!serverUrl) return loadLocalPage("setup.html");
  return mainWindow.loadURL(`${serverUrl}/login.html`).catch(() => {});
}

function isAppUrl(target) {
  const serverUrl = configuredServerUrl();
  try {
    const url = new URL(target);
    return url.protocol === "file:" || (serverUrl && url.origin === serverUrl);
  } catch {
    return false;
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 960,
    minHeight: 640,
    title: APP_NAME,
    backgroundColor: "#f8f8f7",
    icon: path.join(__dirname, "build", "icon.png"),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });
  mainWindow.webContents.setUserAgent(mainWindow.webContents.getUserAgent() + UA_SUFFIX);
  mainWindow.once("ready-to-show", () => mainWindow.show());

  // Enlaces a otros sitios se abren en el navegador normal, no dentro del programa.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isAppUrl(url)) return { action: "allow" };
    if (/^https?:|^mailto:/i.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (isAppUrl(url)) return;
    event.preventDefault();
    if (/^https?:|^mailto:/i.test(url)) shell.openExternal(url);
  });

  // Sin internet y sin copia guardada: pantalla propia con boton de reintentar.
  mainWindow.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3 /* cancelado por otra navegacion */) return;
    if (String(validatedURL).startsWith("file:")) return;
    loadLocalPage("offline.html", { error: errorDescription || String(errorCode) });
  });

  openSystem();
}

// ---------- Menu ----------

async function askServerChange() {
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: "question",
    buttons: ["Cambiar servidor", "Cancelar"],
    defaultId: 1,
    cancelId: 1,
    title: "Cambiar servidor",
    message: "¿Quieres conectar este programa a otro servidor?",
    detail: `Servidor actual: ${configuredServerUrl() || "ninguno"}`,
  });
  if (response === 0) loadLocalPage("setup.html", { current: configuredServerUrl() });
}

function buildMenu() {
  const isMac = process.platform === "darwin";
  const template = [
    ...(isMac ? [{ role: "appMenu" }] : []),
    {
      label: "Archivo",
      submenu: [
        { label: "Inicio", accelerator: "CmdOrCtrl+H", click: () => openSystem() },
        { label: "Imprimir", accelerator: "CmdOrCtrl+P", click: () => mainWindow?.webContents.print() },
        { type: "separator" },
        { label: "Cambiar servidor...", click: () => askServerChange() },
        { type: "separator" },
        isMac ? { role: "close", label: "Cerrar ventana" } : { role: "quit", label: "Salir" },
      ],
    },
    { label: "Editar", submenu: [{ role: "undo", label: "Deshacer" }, { role: "redo", label: "Rehacer" }, { type: "separator" }, { role: "cut", label: "Cortar" }, { role: "copy", label: "Copiar" }, { role: "paste", label: "Pegar" }, { role: "selectAll", label: "Seleccionar todo" }] },
    {
      label: "Ver",
      submenu: [
        { role: "reload", label: "Recargar" },
        { type: "separator" },
        { role: "resetZoom", label: "Tamano normal" },
        { role: "zoomIn", label: "Acercar" },
        { role: "zoomOut", label: "Alejar" },
        { type: "separator" },
        { role: "togglefullscreen", label: "Pantalla completa" },
      ],
    },
    {
      label: "Ayuda",
      submenu: [
        {
          label: "Acerca de",
          click: () =>
            dialog.showMessageBox(mainWindow, {
              type: "info",
              title: APP_NAME,
              message: `${APP_NAME} ${app.getVersion()}`,
              detail: `Servidor: ${configuredServerUrl() || "sin configurar"}\nLas actualizaciones del sistema llegan automaticamente desde el servidor.`,
            }),
        },
        { label: "Herramientas de diagnostico", accelerator: "CmdOrCtrl+Shift+I", click: () => mainWindow?.webContents.toggleDevTools() },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------- Comunicacion con las paginas locales (setup / sin conexion) ----------

ipcMain.handle("desktop:get-server", () => configuredServerUrl());
ipcMain.handle("desktop:test-and-save-server", async (_event, rawUrl) => {
  const url = normalizeServerUrl(rawUrl);
  if (!url) return { ok: false, message: "Escribe una direccion valida que empiece con https://" };
  try {
    const health = await checkServer(url);
    saveServerUrl(url);
    setTimeout(() => openSystem(), 300);
    return { ok: true, version: health.version };
  } catch (error) {
    return { ok: false, message: `No se pudo conectar con ${url}. ${error.message || ""}`.trim() };
  }
});
ipcMain.handle("desktop:retry", () => openSystem());
ipcMain.handle("desktop:change-server", () => loadLocalPage("setup.html", { current: configuredServerUrl() }));

// ---------- Arranque ----------

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
  app.setAppUserModelId("com.gestionempresarial.erp");
  app.whenReady().then(() => {
    buildMenu();
    createWindow();
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}
