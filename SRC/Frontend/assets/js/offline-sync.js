// Trabajo sin internet: bandeja de pendientes y sincronizacion automatica.
//
// Los cambios (agregar / editar / eliminar filas y ventas del Punto de Venta) se guardan primero en
// este equipo. Cuando hay internet se envian al servidor en el mismo orden en que se hicieron.
// Cada cambio lleva un identificador unico: si un envio se repite, el servidor no lo duplica.
(function setupOfflineSync() {
  const db = window.gestionUserDb;
  if (!db) return;

  const ROWS_PREFIX = "textiles-clean-v2"; // Debe coincidir con STORAGE_PREFIX de module.js
  const PREFETCH_KEY = "gestion-offline-prefetch-at";
  const listeners = new Set();
  let syncing = null;
  let retryTimer = null;

  function userKey() {
    const user = db.getCurrentUser();
    return user?.id ? `u${user.id}` : "anon";
  }
  const queueKey = () => `gestion-outbox-v1-${userKey()}`;
  const failedKey = () => `gestion-outbox-failed-v1-${userKey()}`;

  function read(key) {
    try {
      const value = JSON.parse(localStorage.getItem(key) || "[]");
      return Array.isArray(value) ? value : [];
    } catch {
      return [];
    }
  }
  function write(key, value) {
    localStorage.setItem(key, JSON.stringify(value));
  }
  const readQueue = () => read(queueKey());
  const writeQueue = (items) => write(queueKey(), items);
  const readFailed = () => read(failedKey());
  const writeFailed = (items) => write(failedKey(), items);

  function newId(prefix = "") {
    const random = window.crypto?.randomUUID
      ? window.crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    return `${prefix}${random}`;
  }

  function rowsKey(companyId, moduleKey, viewKey) {
    return `${ROWS_PREFIX}-c${companyId}-${moduleKey}-${viewKey}-rows`;
  }

  function emit(type, detail = {}) {
    listeners.forEach((listener) => {
      try {
        listener({ type, ...detail });
      } catch {
        // Un error en una pantalla no debe detener la sincronizacion.
      }
    });
    renderIndicator();
  }

  // Aplica sobre las filas del servidor los cambios de este equipo que aun no se envian,
  // para que la pantalla muestre lo que el usuario capturo.
  function overlayPending(rows, companyId, moduleKey, viewKey) {
    const result = Array.isArray(rows) ? rows.map((row) => [...row]) : [];
    readQueue()
      .filter((item) => item.kind === "dataset" && Number(item.companyId) === Number(companyId) && item.moduleKey === moduleKey && item.viewKey === viewKey)
      .forEach(({ op, tempSerial }) => {
        if (op.type === "add") {
          result.unshift([...op.row, tempSerial]);
          return;
        }
        const index = result.findIndex((row) => String(row.at(-1)) === op.target);
        if (index < 0) return;
        if (op.type === "update") result[index] = [...op.row, op.target];
        else result.splice(index, 1);
      });
    return result;
  }

  function queueDatasetOp({ companyId, moduleKey, viewKey, type, target, row, label }) {
    const id = newId("op-");
    const op = { id, type };
    if (target) op.target = target;
    if (row) op.row = row;
    const item = { id, kind: "dataset", companyId, moduleKey, viewKey, op, label: label || "", createdAt: new Date().toISOString() };
    if (type === "add") item.tempSerial = `PEND-${id.slice(3, 15)}`;
    const queue = readQueue();
    queue.push(item);
    writeQueue(queue);
    renderIndicator();
    return item;
  }

  // Editar o borrar una fila que se capturo sin internet y aun no se envia: se ajusta en la bandeja.
  function amendPendingAdd(tempSerial, row) {
    const queue = readQueue();
    const item = queue.find((entry) => entry.tempSerial === tempSerial);
    if (!item) return false;
    item.op.row = row;
    writeQueue(queue);
    return true;
  }
  function removePendingAdd(tempSerial) {
    const queue = readQueue();
    const next = queue.filter((entry) => entry.tempSerial !== tempSerial);
    if (next.length === queue.length) return false;
    writeQueue(next);
    renderIndicator();
    return true;
  }

  function queueSale(payload, summary = {}) {
    const id = newId("sale-");
    const offlineRef = `OFF-${id.slice(5, 11).toUpperCase()}`;
    const now = new Date();
    const offlineDate = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    const item = {
      id,
      kind: "sale",
      companyId: payload.companyId,
      payload: { ...payload, clientRef: id, offlineDate, offlineRef },
      offlineRef,
      summary,
      label: `Venta ${offlineRef}`,
      createdAt: now.toISOString(),
    };
    const queue = readQueue();
    queue.push(item);
    writeQueue(queue);
    renderIndicator();
    return item;
  }

  function pending(filter = {}) {
    return readQueue().filter((item) =>
      Object.entries(filter).every(([key, value]) => (key === "companyId" ? Number(item.companyId) === Number(value) : item[key] === value))
    );
  }

  function moveToFailed(items, message) {
    const failed = readFailed();
    items.forEach((item) => failed.push({ ...item, error: message, failedAt: new Date().toISOString() }));
    writeFailed(failed.slice(-200));
  }

  function removeFromQueue(ids) {
    const set = new Set(ids);
    writeQueue(readQueue().filter((item) => !set.has(item.id)));
  }

  async function sendDatasetBatch(batch) {
    const { companyId, moduleKey, viewKey } = batch[0];
    const response = await db.applyDatasetOps(moduleKey, viewKey, batch.map((item) => item.op), companyId);
    removeFromQueue(batch.map((item) => item.id));
    const missing = response.results.filter((result) => result.status === "missing");
    if (missing.length) {
      const missingItems = batch.filter((item) => missing.some((result) => result.id === item.id));
      moveToFailed(missingItems, "Otro usuario elimino este registro antes de que llegara tu cambio.");
    }
    const rows = overlayPending(response.rows, companyId, moduleKey, viewKey);
    localStorage.setItem(rowsKey(companyId, moduleKey, viewKey), JSON.stringify(rows));
    emit("dataset-synced", { companyId, moduleKey, viewKey, rows, results: response.results });
  }

  async function processQueue() {
    for (;;) {
      const queue = readQueue();
      if (!queue.length) return { done: true };
      const head = queue[0];
      try {
        if (head.kind === "sale") {
          const note = await db.createSalesNote(head.payload, head.companyId);
          removeFromQueue([head.id]);
          emit("sale-synced", { item: head, note });
          continue;
        }
        const batch = [];
        for (const item of queue) {
          if (item.kind !== "dataset" || item.companyId !== head.companyId || item.moduleKey !== head.moduleKey || item.viewKey !== head.viewKey || batch.length >= 200) break;
          batch.push(item);
        }
        try {
          await sendDatasetBatch(batch);
        } catch (error) {
          if (error.isNetworkError || error.status === 401 || batch.length === 1) throw error;
          // Un cambio invalido no debe bloquear a los demas: se envian uno por uno.
          for (const single of batch) {
            try {
              await sendDatasetBatch([single]);
            } catch (singleError) {
              if (singleError.isNetworkError || singleError.status === 401) throw singleError;
              removeFromQueue([single.id]);
              moveToFailed([single], singleError.message);
            }
          }
        }
      } catch (error) {
        if (error.isNetworkError) return { offline: true };
        if (error.status === 401) return { needsLogin: true };
        removeFromQueue([head.id]);
        moveToFailed([head], error.message);
        emit("failed", { item: head, error: error.message });
      }
    }
  }

  function scheduleRetry() {
    window.clearTimeout(retryTimer);
    if (!readQueue().length) return;
    retryTimer = window.setTimeout(() => sync(), navigator.onLine ? 20000 : 60000);
  }

  async function sync() {
    if (syncing) return syncing;
    if (!readQueue().length) {
      renderIndicator();
      return { done: true };
    }
    syncing = (async () => {
      renderIndicator(true);
      const run = () => processQueue();
      let result;
      if (navigator.locks?.request) {
        // Evita que dos pestanas abiertas envien la misma bandeja al mismo tiempo.
        result = await navigator.locks.request("gestion-offline-sync", { ifAvailable: true }, (lock) => (lock ? run() : { busy: true }));
      } else {
        result = await run();
      }
      return result;
    })().finally(() => {
      syncing = null;
      renderIndicator();
      scheduleRetry();
    });
    return syncing;
  }

  // Guarda en el equipo los catalogos que el Punto de Venta necesita para vender sin internet.
  async function prefetchEssentials(force = false) {
    const user = db.getCurrentUser();
    if (!user?.companyId || !navigator.onLine) return;
    const last = Number(sessionStorage.getItem(`${PREFETCH_KEY}-${user.companyId}`) || 0);
    if (!force && Date.now() - last < 5 * 60 * 1000) return;
    sessionStorage.setItem(`${PREFETCH_KEY}-${user.companyId}`, String(Date.now()));
    for (const [moduleKey, viewKey] of [["inventarios", "productos"], ["ventas", "clientes"]]) {
      try {
        const dataset = await db.getDataset(moduleKey, viewKey, user.companyId);
        const rows = dataset.initialized && Array.isArray(dataset.rows) ? dataset.rows : [];
        localStorage.setItem(rowsKey(user.companyId, moduleKey, viewKey), JSON.stringify(overlayPending(rows, user.companyId, moduleKey, viewKey)));
      } catch {
        // Sin permiso o sin conexion: se conserva la copia que hubiera.
      }
    }
  }

  // ---------- Indicador en la barra superior ----------

  function escapeText(value) {
    return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" })[char]);
  }

  function describe(item) {
    if (item.kind === "sale") return `${item.label} · ${item.summary?.totalText || ""}`;
    const action = { add: "Nuevo registro", update: "Cambio", delete: "Eliminacion" }[item.op.type] || "Cambio";
    return `${action} en ${item.moduleKey} / ${item.viewKey}${item.label ? ` · ${item.label}` : ""}`;
  }

  function renderIndicator(isSyncing = false) {
    const host = document.querySelector(".topbar-actions");
    if (!host) return;
    let chip = document.querySelector("#sync-indicator");
    if (!chip) {
      chip = document.createElement("button");
      chip.type = "button";
      chip.id = "sync-indicator";
      chip.className = "sync-indicator";
      chip.addEventListener("click", openPanel);
      host.insertBefore(chip, host.firstElementChild);
    }
    const count = readQueue().length;
    const failed = readFailed().length;
    const offline = !navigator.onLine;
    let text = "";
    let tone = "";
    if (failed) {
      text = `${failed} ${failed === 1 ? "cambio no aplicado" : "cambios no aplicados"}`;
      tone = "error";
    } else if (offline) {
      text = count ? `Sin internet · ${count} pendiente${count === 1 ? "" : "s"}` : "Sin internet";
      tone = "offline";
    } else if (count) {
      text = isSyncing || syncing ? `Sincronizando ${count}...` : `${count} pendiente${count === 1 ? "" : "s"} de enviar`;
      tone = "pending";
    }
    chip.hidden = !text;
    chip.textContent = text;
    chip.dataset.tone = tone;
    chip.title = offline
      ? "Puedes seguir capturando y vendiendo. Los cambios se enviaran solos cuando vuelva el internet."
      : "Ver cambios pendientes";
  }

  function openPanel() {
    let dialog = document.querySelector("#sync-dialog");
    if (!dialog) {
      dialog = document.createElement("dialog");
      dialog.id = "sync-dialog";
      dialog.className = "module-dialog sync-dialog";
      document.body.appendChild(dialog);
      dialog.addEventListener("click", (event) => {
        if (event.target === dialog || event.target.closest("[data-sync-close]")) dialog.close();
      });
    }
    const queue = readQueue();
    const failed = readFailed();
    const list = (items, withError) =>
      items.length
        ? `<ul class="sync-list">${items
            .map(
              (item) => `<li><strong>${escapeText(describe(item))}</strong><small>${escapeText(new Date(item.createdAt).toLocaleString())}</small>${
                withError ? `<span class="sync-error">${escapeText(item.error)}</span>` : ""
              }</li>`
            )
            .join("")}</ul>`
        : '<p class="sync-empty">Nada por aqui.</p>';
    dialog.innerHTML = `<div class="module-dialog-form">
      <div class="module-dialog-heading"><div><h2>Cambios guardados en este equipo</h2><p>${
        navigator.onLine ? "Hay internet: se envian automaticamente." : "Sin internet: se enviaran solos cuando vuelva la conexion. No cierres sesion ni borres los datos del navegador."
      }</p></div><button class="icon-close" type="button" data-sync-close aria-label="Cerrar">x</button></div>
      <h3 class="sync-title">Pendientes de enviar (${queue.length})</h3>${list(queue, false)}
      ${failed.length ? `<h3 class="sync-title">No se pudieron aplicar (${failed.length})</h3><p class="sync-help">Revisa estos casos y capturalos de nuevo si hace falta.</p>${list(failed, true)}` : ""}
      <div class="module-dialog-actions">${failed.length ? '<button class="secondary-action" type="button" id="sync-clear-failed">Ya los revise, quitar de la lista</button>' : ""}<button class="submit-button" type="button" id="sync-now"${
        queue.length && navigator.onLine ? "" : " disabled"
      }>Enviar ahora</button></div>
    </div>`;
    dialog.querySelector("#sync-clear-failed")?.addEventListener("click", () => {
      writeFailed([]);
      dialog.close();
      renderIndicator();
    });
    dialog.querySelector("#sync-now").addEventListener("click", async () => {
      dialog.close();
      await sync();
    });
    if (!dialog.open) dialog.showModal();
  }

  window.addEventListener("online", () => {
    renderIndicator();
    sync();
    prefetchEssentials(true);
  });
  window.addEventListener("offline", () => renderIndicator());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") sync();
  });
  window.addEventListener("storage", (event) => {
    if (event.key === queueKey() || event.key === failedKey()) renderIndicator();
  });
  const start = () => {
    renderIndicator();
    sync();
    prefetchEssentials();
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();

  window.gestionOffline = {
    amendPendingAdd,
    on: (listener) => listeners.add(listener),
    overlayPending,
    pending,
    queueDatasetOp,
    queueSale,
    removePendingAdd,
    sync,
  };
})();
