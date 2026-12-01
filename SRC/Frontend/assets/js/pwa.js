// App instalable: registra el service worker y muestra el boton "Instalar app".
(function setupInstallableApp() {
  if ("serviceWorker" in navigator && (window.location.protocol === "https:" || window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1")) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    });
  }

  if (/GestionEmpresarialDesktop/.test(window.navigator.userAgent)) {
    document.documentElement.classList.add("is-desktop-app");
    return;
  }
  const isStandalone = window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
  if (isStandalone) {
    document.documentElement.classList.add("is-installed-app");
    return;
  }

  const isIos = /iphone|ipad|ipod/i.test(window.navigator.userAgent);
  let deferredPrompt = null;

  function host() {
    return document.querySelector(".topbar-actions") || document.querySelector("[data-install-slot]");
  }

  function showHelp(message) {
    let help = document.querySelector("#install-help");
    if (!help) {
      help = document.createElement("p");
      help.id = "install-help";
      help.className = "install-help";
      help.setAttribute("role", "status");
      document.body.appendChild(help);
    }
    help.textContent = message;
    help.hidden = false;
    window.clearTimeout(showHelp.timer);
    showHelp.timer = window.setTimeout(() => {
      help.hidden = true;
    }, 9000);
  }

  function addButton() {
    const target = host();
    if (!target || document.querySelector("#install-app-button")) return;
    const button = document.createElement("button");
    button.type = "button";
    button.id = "install-app-button";
    button.className = "install-app-button";
    button.innerHTML = '<img src="./assets/icons/install.svg" alt="" width="16" height="16" />Instalar app';
    button.addEventListener("click", async () => {
      if (deferredPrompt) {
        deferredPrompt.prompt();
        const choice = await deferredPrompt.userChoice.catch(() => null);
        deferredPrompt = null;
        if (choice?.outcome === "accepted") button.remove();
        return;
      }
      if (isIos) {
        showHelp("En iPhone/iPad: abre esta pagina en Safari, toca Compartir y luego \"Agregar a pantalla de inicio\".");
      } else {
        showHelp("Abre el menu del navegador (los tres puntos) y elige \"Instalar Gestion Empresarial\" o \"Agregar a pantalla de inicio\".");
      }
    });
    target.insertBefore(button, target.firstElementChild);
  }

  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferredPrompt = event;
    addButton();
  });
  window.addEventListener("appinstalled", () => {
    document.querySelector("#install-app-button")?.remove();
  });
  if (isIos) {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", addButton);
    else addButton();
  }
})();
