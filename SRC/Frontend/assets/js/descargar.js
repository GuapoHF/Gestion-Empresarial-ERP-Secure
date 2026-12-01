// Pagina de descargas: enlaces a la ultima version publicada en GitHub Releases.
// "releases/latest/download/<archivo>" siempre apunta a la version mas reciente.
const RELEASES_BASE = "https://github.com/GuapoHF/Gestion-Empresarial-ERP-Secure/releases/latest/download";
const FILES = {
  windows: { file: "Gestion-Empresarial-Setup.exe", label: "Descargar para Windows" },
  mac: { file: "Gestion-Empresarial-Mac.dmg", label: "Descargar para Mac" },
};

const ua = navigator.userAgent;
const platform = /android|iphone|ipad|ipod/i.test(ua) ? "mobile" : /mac os x|macintosh/i.test(ua) ? "mac" : /windows/i.test(ua) ? "windows" : "windows";

document.querySelector("#download-windows").href = `${RELEASES_BASE}/${FILES.windows.file}`;
document.querySelector("#download-mac").href = `${RELEASES_BASE}/${FILES.mac.file}`;

const primary = document.querySelector("#download-primary");
const note = document.querySelector("#download-primary-note");
if (platform === "mobile") {
  primary.textContent = "Abrir e instalar en este celular";
  primary.href = "./login.html";
  note.textContent = "En el navegador: Instalar app (Android) o Compartir → Agregar a inicio (iPhone).";
} else {
  primary.textContent = FILES[platform].label;
  primary.href = `${RELEASES_BASE}/${FILES[platform].file}`;
  note.textContent = platform === "windows" ? "Windows 10 y 11 · version mas reciente" : "macOS 12 o superior · version mas reciente";
}
document.querySelector(`.download-card[data-platform="${platform}"]`)?.classList.add("is-current");
