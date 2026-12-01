const detail = new URLSearchParams(window.location.search).get("error");
if (detail) document.querySelector("#detail").textContent = `Detalle: ${detail}`;
document.querySelector("#retry").addEventListener("click", () => window.desktopSetup.retry());
document.querySelector("#change").addEventListener("click", () => window.desktopSetup.changeServer());
window.addEventListener("online", () => window.desktopSetup.retry());
