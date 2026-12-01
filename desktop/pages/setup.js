const form = document.querySelector("#setup-form");
const input = document.querySelector("#server-url");
const submit = document.querySelector("#setup-submit");
const message = document.querySelector("#setup-msg");

const current = new URLSearchParams(window.location.search).get("current");
if (current) input.value = current;
else window.desktopSetup.getServer().then((url) => { if (url) input.value = url; });

function show(text, ok) {
  message.textContent = text;
  message.className = `msg ${ok ? "ok" : "error"}`;
  message.hidden = false;
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  submit.disabled = true;
  submit.textContent = "Verificando...";
  const result = await window.desktopSetup.testAndSaveServer(input.value);
  if (result.ok) {
    show(`Conectado (version ${result.version || ""}). Abriendo el sistema...`, true);
    return;
  }
  show(result.message, false);
  submit.disabled = false;
  submit.textContent = "Conectar";
});
