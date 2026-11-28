// Notas de venta (Punto de Venta) con correccion controlada.
// Se carga antes de module.js y usa sus utilidades (escapeHtml, money, activeUser, showToast...)
// solo dentro de funciones, cuando module.js ya termino de cargar.

const SALES_NOTE_PAYMENTS = ["Efectivo", "Tarjeta", "Transferencia", "Credito autorizado"];

function noteStatusClass(status) {
  if (status === "Pendiente") return "pending-sync";
  if (status === "Cancelada") return "pending";
  if (status === "Corregida") return "processing";
  return "complete";
}

function noteStatusLabel(note) {
  if (note.status === "Pendiente") return "Sin enviar (sin internet)";
  return note.status === "Corregida" ? `Corregida (v${note.version})` : note.status;
}

function noteQuantity(value) {
  return Number(value || 0).toLocaleString(activeUser().locale || "es-HN", { maximumFractionDigits: 3 });
}

function isoToDisplay(iso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso || ""))) return String(iso || "");
  return new Intl.DateTimeFormat(activeUser().locale || "es-HN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })
    .format(new Date(`${iso}T12:00:00Z`))
    .replace(".", "");
}

function timestampToDisplay(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(activeUser().locale || "es-HN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function localIsoDate(date = new Date()) {
  const offset = date.getTimezoneOffset() * 60000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 10);
}

// ---------- Ticket imprimible ----------

function buildTicketHtml(note) {
  const user = activeUser();
  const items = note.items
    .map(
      (item) => `<tr><td>${escapeHtml(item.name)}<small>${escapeHtml(item.code)} · ${noteQuantity(item.quantity)} ${escapeHtml(
        String(item.unit || "").toLowerCase()
      )} x ${money(item.price)}</small></td><td>${money(item.subtotal)}</td></tr>`
    )
    .join("");
  const stamp =
    note.status === "Pendiente"
      ? '<p class="ticket-stamp corrected">VENTA SIN INTERNET · FOLIO PROVISIONAL</p>'
      : note.status === "Cancelada"
      ? '<p class="ticket-stamp cancelled">NOTA CANCELADA</p>'
      : note.status === "Corregida"
        ? `<p class="ticket-stamp corrected">NOTA CORREGIDA · VERSION ${note.version}</p>`
        : "";
  return `<div class="ticket">
    <header><strong>${escapeHtml(user.company || "Empresa")}</strong><span>${escapeHtml(user.taxIdLabel || "RTN")}: ${escapeHtml(
      user.taxId || ""
    )}</span><span>${escapeHtml(user.city || "")}</span></header>
    ${stamp}
    <dl>
      <div><dt>Nota</dt><dd>${escapeHtml(note.folio)}</dd></div>
      ${note.offlineRef && note.offlineRef !== note.folio ? `<div><dt>Ref. sin internet</dt><dd>${escapeHtml(note.offlineRef)}</dd></div>` : ""}
      <div><dt>Factura</dt><dd>${escapeHtml(note.invoiceNumber || "-")}</dd></div>
      <div><dt>Fecha</dt><dd>${escapeHtml(isoToDisplay(note.date))}</dd></div>
      <div><dt>Cliente</dt><dd>${escapeHtml(note.client)}</dd></div>
      <div><dt>Atendio</dt><dd>${escapeHtml(note.createdBy || "")}</dd></div>
    </dl>
    <table><tbody>${items}</tbody></table>
    <dl class="ticket-totals">
      <div><dt>Subtotal</dt><dd>${money(note.subtotal)}</dd></div>
      <div><dt>${escapeHtml(note.taxName || "Impuesto")} ${Number(note.taxRate)}%</dt><dd>${money(note.taxAmount)}</dd></div>
      <div class="ticket-total"><dt>Total</dt><dd>${money(note.total)}</dd></div>
      <div><dt>Forma de pago</dt><dd>${escapeHtml(note.paymentMethod)}</dd></div>
    </dl>
    <footer>Gracias por su compra</footer>
  </div>`;
}

function printTicket(note) {
  let area = document.querySelector("#print-ticket-area");
  if (!area) {
    area = document.createElement("div");
    area.id = "print-ticket-area";
    document.body.appendChild(area);
  }
  area.innerHTML = buildTicketHtml(note);
  document.body.classList.add("printing-ticket");
  const cleanup = () => {
    document.body.classList.remove("printing-ticket");
    window.removeEventListener("afterprint", cleanup);
  };
  window.addEventListener("afterprint", cleanup);
  window.print();
  window.setTimeout(cleanup, 1500);
}

// ---------- Dialogo reutilizable ----------

function notesDialog() {
  let dialog = document.querySelector("#notes-dialog");
  if (!dialog) {
    dialog = document.createElement("dialog");
    dialog.id = "notes-dialog";
    dialog.className = "module-dialog notes-dialog";
    document.body.appendChild(dialog);
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog || event.target.closest("[data-notes-close]")) dialog.close();
    });
  }
  return dialog;
}

function showTicketDialog(note, { title = "Nota de venta", withHistory = false } = {}) {
  const dialog = notesDialog();
  const history = withHistory && note.revisions?.length ? renderNoteHistory(note) : "";
  dialog.innerHTML = `<div class="module-dialog-form">
    <div class="module-dialog-heading"><div><h2>${escapeHtml(title)}</h2><p>${escapeHtml(note.folio)} · ${escapeHtml(
      noteStatusLabel(note)
    )}</p></div><button class="icon-close" type="button" data-notes-close aria-label="Cerrar">x</button></div>
    <div class="ticket-preview">${buildTicketHtml(note)}</div>
    ${history}
    <div class="module-dialog-actions"><button class="secondary-action" type="button" data-notes-close>Cerrar</button><button class="submit-button" type="button" id="notes-print">Imprimir nota</button></div>
  </div>`;
  dialog.querySelector("#notes-print").addEventListener("click", () => printTicket(note));
  if (!dialog.open) dialog.showModal();
}

function describeItemChanges(previous = {}, next = {}) {
  const before = new Map((previous.items || []).map((item) => [item.code, item]));
  const after = new Map((next.items || []).map((item) => [item.code, item]));
  const changes = [];
  for (const [code, item] of after) {
    const old = before.get(code);
    if (!old) changes.push(`Se agrego ${item.name}: ${noteQuantity(item.quantity)} x ${money(item.price)}`);
    else {
      if (old.quantity !== item.quantity) changes.push(`${item.name}: cantidad ${noteQuantity(old.quantity)} → ${noteQuantity(item.quantity)}`);
      if (old.price !== item.price) changes.push(`${item.name}: precio ${money(old.price)} → ${money(item.price)}`);
    }
  }
  for (const [code, item] of before) {
    if (!after.has(code)) changes.push(`Se quito ${item.name} (${noteQuantity(item.quantity)})`);
  }
  if (previous.client !== next.client) changes.push(`Cliente: ${previous.client} → ${next.client}`);
  if (previous.paymentMethod !== next.paymentMethod) changes.push(`Forma de pago: ${previous.paymentMethod} → ${next.paymentMethod}`);
  if (previous.total !== next.total) changes.push(`Total: ${money(previous.total)} → ${money(next.total)}`);
  return changes;
}

function renderNoteHistory(note) {
  const entries = note.revisions
    .slice()
    .reverse()
    .map((revision) => {
      const changes = revision.action === "Cancelacion" ? [`Se devolvio todo al inventario y se anulo la factura (${money(revision.previous.total)}).`] : describeItemChanges(revision.previous, revision.next);
      return `<li><div><strong>${escapeHtml(revision.action === "Cancelacion" ? "Cancelacion" : `Correccion v${revision.version}`)}</strong><span>${escapeHtml(
        timestampToDisplay(revision.createdAt)
      )} · ${escapeHtml(revision.username)}</span></div><p class="note-reason">Motivo: ${escapeHtml(revision.reason)}</p><ul>${changes
        .map((change) => `<li>${escapeHtml(change)}</li>`)
        .join("")}</ul></li>`;
    })
    .join("");
  return `<section class="note-history"><h3>Historial de correcciones</h3><ol>${entries}</ol><p class="note-history-origin">Nota original emitida por ${escapeHtml(
    note.createdBy || "-"
  )} el ${escapeHtml(timestampToDisplay(note.createdAt))}</p></section>`;
}

// ---------- Correccion ----------

function inventoryProductsForNotes() {
  return moduleRows("inventarios", "productos")
    .filter((row) => !/inactivo/i.test(String(row[6] || "")))
    .map((row) => ({ code: String(row[0] || ""), name: String(row[1] || ""), unit: String(row[3] || ""), price: numericValue(row[5]), stock: numericValue(row[4]) }))
    .filter((product) => product.code);
}

function openCorrectionDialog(note, onSaved) {
  const dialog = notesDialog();
  const lines = note.items.map((item) => ({ ...item }));
  const products = inventoryProductsForNotes();
  const clients = ["Publico general", ...new Set(moduleRows("ventas", "clientes").map((row) => row[1]).filter(Boolean))];

  const totals = () => {
    const subtotal = lines.reduce((sum, line) => sum + (Number(line.quantity) || 0) * (Number(line.price) || 0), 0);
    const tax = subtotal * (Number(note.taxRate) / 100);
    return { subtotal, tax, total: subtotal + tax };
  };

  const drawLines = () => {
    const body = dialog.querySelector("#correction-lines");
    body.innerHTML = lines.length
      ? lines
          .map(
            (line, index) => `<div class="correction-line" data-line="${index}">
        <div><strong>${escapeHtml(line.name)}</strong><small>${escapeHtml(line.code)}</small></div>
        <label><span>Cantidad</span><input type="number" min="0.001" step="any" value="${escapeHtml(line.quantity)}" data-field="quantity" required /></label>
        <label><span>Precio</span><input type="number" min="0" step="0.01" value="${escapeHtml(line.price)}" data-field="price" required /></label>
        <button type="button" class="secondary-action" data-remove-line="${index}" aria-label="Quitar ${escapeHtml(line.name)}">Quitar</button>
      </div>`
          )
          .join("")
      : '<p class="module-empty-state">La nota debe tener al menos un articulo. Si la venta no procede, usa Cancelar nota.</p>';
    const t = totals();
    dialog.querySelector("#correction-totals").innerHTML = `<span>Subtotal <b>${money(t.subtotal)}</b></span><span>${escapeHtml(
      note.taxName
    )} ${Number(note.taxRate)}% <b>${money(t.tax)}</b></span><span class="correction-total">Nuevo total <b>${money(t.total)}</b></span><span class="correction-previous">Antes: ${money(note.total)}</span>`;
  };

  dialog.innerHTML = `<form class="module-dialog-form" id="correction-form" novalidate>
    <div class="module-dialog-heading"><div><h2>Corregir nota ${escapeHtml(note.folio)}</h2><p>El inventario, el Kardex y la factura ${escapeHtml(
      note.invoiceNumber || ""
    )} se ajustan solo por la diferencia. La version anterior queda guardada.</p></div><button class="icon-close" type="button" data-notes-close aria-label="Cerrar">x</button></div>
    <div class="module-form-grid">
      <label class="field"><span>Cliente</span><input id="correction-client" list="correction-client-list" value="${escapeHtml(note.client)}" maxlength="200" required /></label>
      <label class="field"><span>Forma de pago</span><select id="correction-payment">${SALES_NOTE_PAYMENTS.map(
        (method) => `<option${method === note.paymentMethod ? " selected" : ""}>${escapeHtml(method)}</option>`
      ).join("")}</select></label>
    </div>
    <datalist id="correction-client-list">${clients.map((name) => `<option value="${escapeHtml(name)}"></option>`).join("")}</datalist>
    <h3 class="correction-title">Articulos</h3>
    <div id="correction-lines" class="correction-lines"></div>
    <div class="correction-add">
      <label class="field"><span>Agregar producto</span><select id="correction-product"><option value="">Selecciona una tela...</option>${products
        .map((p) => `<option value="${escapeHtml(p.code)}">${escapeHtml(p.code)} · ${escapeHtml(p.name)} (${money(p.price)})</option>`)
        .join("")}</select></label>
      <button type="button" class="secondary-action" id="correction-add-btn">Agregar</button>
    </div>
    <div class="correction-totals" id="correction-totals"></div>
    <label class="field"><span>Motivo de la correccion (obligatorio)</span><textarea id="correction-reason" rows="2" maxlength="300" placeholder="Ej. Se cobraron 3 m y el cliente llevo 2 m" required></textarea></label>
    <p class="field-alert" id="correction-error" hidden></p>
    <div class="module-dialog-actions"><button class="secondary-action" type="button" data-notes-close>Cancelar</button><button class="submit-button" type="submit">Guardar correccion</button></div>
  </form>`;

  drawLines();
  const linesBox = dialog.querySelector("#correction-lines");
  linesBox.addEventListener("input", (event) => {
    const input = event.target.closest("input[data-field]");
    if (!input) return;
    const index = Number(input.closest("[data-line]").dataset.line);
    lines[index][input.dataset.field] = input.value === "" ? "" : Number(input.value);
    const t = totals();
    dialog.querySelector(".correction-total b").textContent = money(t.total);
  });
  linesBox.addEventListener("change", () => drawLines());
  linesBox.addEventListener("click", (event) => {
    const button = event.target.closest("[data-remove-line]");
    if (!button) return;
    lines.splice(Number(button.dataset.removeLine), 1);
    drawLines();
  });
  dialog.querySelector("#correction-add-btn").addEventListener("click", () => {
    const code = dialog.querySelector("#correction-product").value;
    const product = products.find((p) => p.code === code);
    if (!product) return;
    const existing = lines.find((line) => line.code === code);
    if (existing) existing.quantity = Number(existing.quantity || 0) + 1;
    else lines.push({ code: product.code, name: product.name, unit: product.unit, quantity: 1, price: product.price });
    drawLines();
  });

  const form = dialog.querySelector("#correction-form");
  const errorBox = dialog.querySelector("#correction-error");
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    errorBox.hidden = true;
    const reason = dialog.querySelector("#correction-reason").value.trim();
    const invalidLine = lines.find((line) => !(Number(line.quantity) > 0) || !(Number(line.price) >= 0) || line.price === "");
    let message = "";
    if (!lines.length) message = "Agrega al menos un articulo o cancela la nota.";
    else if (invalidLine) message = `Revisa la cantidad y el precio de ${invalidLine.name}.`;
    else if (reason.length < 5) message = "Escribe el motivo de la correccion (minimo 5 caracteres).";
    if (message) {
      errorBox.textContent = message;
      errorBox.hidden = false;
      return;
    }
    const submit = form.querySelector("button[type='submit']");
    submit.disabled = true;
    submit.textContent = "Guardando...";
    try {
      const updated = await window.gestionUserDb.correctSalesNote(
        note.id,
        {
          client: dialog.querySelector("#correction-client").value.trim() || "Publico general",
          paymentMethod: dialog.querySelector("#correction-payment").value,
          items: lines.map((line) => ({ code: line.code, quantity: Number(line.quantity), price: Number(line.price) })),
          reason,
        },
        activeCompanyId()
      );
      dialog.close();
      showToast(`Nota ${updated.folio} corregida. Nuevo total ${money(updated.total)}.`);
      onSaved?.(updated);
    } catch (error) {
      errorBox.textContent = error.message;
      errorBox.hidden = false;
      submit.disabled = false;
      submit.textContent = "Guardar correccion";
    }
  });
  if (!dialog.open) dialog.showModal();
}

function openCancelDialog(note, onSaved) {
  const dialog = notesDialog();
  dialog.innerHTML = `<form class="module-dialog-form" id="cancel-note-form" novalidate>
    <div class="module-dialog-heading"><div><h2>Cancelar nota ${escapeHtml(note.folio)}</h2><p>Se devolveran al inventario todos los articulos y la factura ${escapeHtml(
      note.invoiceNumber || ""
    )} quedara Anulada. Esta accion no se puede deshacer, pero queda en el historial.</p></div><button class="icon-close" type="button" data-notes-close aria-label="Cerrar">x</button></div>
    <label class="field"><span>Motivo de la cancelacion (obligatorio)</span><textarea id="cancel-reason" rows="3" maxlength="300" placeholder="Ej. Venta registrada dos veces por error" required></textarea></label>
    <p class="field-alert" id="cancel-error" hidden></p>
    <div class="module-dialog-actions"><button class="secondary-action" type="button" data-notes-close>Volver</button><button class="submit-button danger-button" type="submit">Cancelar nota</button></div>
  </form>`;
  const form = dialog.querySelector("#cancel-note-form");
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const errorBox = dialog.querySelector("#cancel-error");
    const reason = dialog.querySelector("#cancel-reason").value.trim();
    if (reason.length < 5) {
      errorBox.textContent = "Escribe el motivo (minimo 5 caracteres).";
      errorBox.hidden = false;
      return;
    }
    const submit = form.querySelector("button[type='submit']");
    submit.disabled = true;
    try {
      const updated = await window.gestionUserDb.cancelSalesNote(note.id, reason, activeCompanyId());
      dialog.close();
      showToast(`Nota ${updated.folio} cancelada. Inventario devuelto.`);
      onSaved?.(updated);
    } catch (error) {
      errorBox.textContent = error.message;
      errorBox.hidden = false;
      submit.disabled = false;
    }
  });
  if (!dialog.open) dialog.showModal();
}

// ---------- Vista principal ----------

function renderSalesNotesView() {
  const perm = getModulePermissionConfig("ventas");
  const canCorrect = perm.actions[2];
  const canCancel = perm.actions[3];
  const today = localIsoDate();
  const monthStart = `${today.slice(0, 8)}01`;
  let notes = [];

  toolbar.hidden = false;
  toolbar.innerHTML = `<label class="search-control module-search" for="notes-search"><img src="./assets/icons/inventory-search.svg" alt="" /><input id="notes-search" type="search" placeholder="Buscar folio, cliente o factura..." /></label>
    <label class="module-filter"><span>Estado</span><select id="notes-status"><option value="">Todas</option><option>Vigente</option><option>Corregida</option><option>Cancelada</option></select></label>
    <label class="module-filter"><span>Desde</span><input id="notes-from" type="date" value="${monthStart}" /></label>
    <label class="module-filter"><span>Hasta</span><input id="notes-to" type="date" value="${today}" /></label>`;
  const searchBox = toolbar.querySelector("#notes-search");
  const statusBox = toolbar.querySelector("#notes-status");
  const fromBox = toolbar.querySelector("#notes-from");
  const toBox = toolbar.querySelector("#notes-to");

  const drawMetrics = () => {
    const valid = notes.filter((note) => note.status !== "Cancelada");
    const todayNotes = valid.filter((note) => note.date === today);
    metricsContainer.innerHTML = [
      ["Notas en el periodo", String(notes.length), `${todayNotes.length} emitidas hoy`],
      ["Total vendido", money(valid.reduce((sum, note) => sum + note.total, 0)), "Sin contar notas canceladas"],
      ["Corregidas", String(notes.filter((note) => note.status === "Corregida").length), "Con historial de cambios"],
      ["Canceladas", String(notes.filter((note) => note.status === "Cancelada").length), "Inventario devuelto"],
    ]
      .map(([label, value, detail]) => `<article><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong><small>${escapeHtml(detail)}</small></article>`)
      .join("");
    metricsContainer.hidden = false;
  };

  const drawTable = () => {
    const term = searchBox.value.trim().toLowerCase();
    const visible = notes.filter((note) => !term || `${note.folio} ${note.client} ${note.invoiceNumber}`.toLowerCase().includes(term));
    const columns = ["Folio", "Fecha", "Cliente", "Articulos", "Total", "Pago", "Estado", "Acciones"];
    const body = visible
      .map((note) => {
        if (note.pendingId) {
          return `<div class="module-table-row"><span><code>${escapeHtml(note.folio)}</code><small class="cell-sub">Folio provisional</small></span><span>${escapeHtml(
            isoToDisplay(note.date)
          )}</span><span>${escapeHtml(note.client)}</span><span>${note.items.length}</span><span>${money(note.total)}</span><span>${escapeHtml(
            note.paymentMethod
          )}</span><span><b class="status pending-sync">${escapeHtml(noteStatusLabel(note))}</b></span><span class="row-actions notes-actions"><button type="button" class="module-workflow-action" data-note-action="view-pending" data-id="${escapeHtml(
            note.pendingId
          )}">Ver / Imprimir</button></span></div>`;
        }
        const actions = [`<button type="button" class="module-workflow-action" data-note-action="view" data-id="${note.id}">Ver / Imprimir</button>`];
        if (canCorrect && note.status !== "Cancelada") actions.push(`<button type="button" class="module-workflow-action" data-note-action="correct" data-id="${note.id}">Corregir</button>`);
        if (canCancel && note.status !== "Cancelada") actions.push(`<button type="button" class="module-workflow-action danger-link" data-note-action="cancel" data-id="${note.id}">Cancelar</button>`);
        const units = note.items.reduce((sum, item) => sum + Number(item.quantity || 0), 0);
        return `<div class="module-table-row"><span><code>${escapeHtml(note.folio)}</code><small class="cell-sub">${escapeHtml(note.invoiceNumber || "")}</small></span><span>${escapeHtml(
          isoToDisplay(note.date)
        )}</span><span>${escapeHtml(note.client)}</span><span>${note.items.length} (${noteQuantity(units)} unid.)</span><span>${money(note.total)}</span><span>${escapeHtml(
          note.paymentMethod
        )}</span><span><b class="status ${noteStatusClass(note.status)}">${escapeHtml(noteStatusLabel(note))}</b></span><span class="row-actions notes-actions">${actions.join("")}</span></div>`;
      })
      .join("");
    view.innerHTML = `<div class="module-table-wrap"><div class="module-table" style="--columns:${columns.length}"><div class="module-table-row module-table-head">${columns
      .map((column) => `<span>${escapeHtml(column)}</span>`)
      .join("")}</div>${body}</div>${
      visible.length ? "" : '<p class="module-empty-state">No hay notas con esos filtros. Las notas se generan al cobrar en Ventas &gt; Punto de Venta.</p>'
    }</div>`;
  };

  const pendingNotes = () =>
    (window.gestionOffline?.pending({ kind: "sale", companyId: activeCompanyId() }) || []).map((item) => ({
      id: item.id,
      pendingId: item.id,
      folio: item.offlineRef,
      invoiceNumber: "Se asigna al conectarse",
      date: item.payload.offlineDate,
      client: item.payload.client,
      paymentMethod: item.payload.paymentMethod,
      items: item.summary?.items || [],
      subtotal: 0,
      taxName: item.payload.taxName,
      taxRate: item.payload.taxRate,
      taxAmount: 0,
      total: item.summary?.total || 0,
      status: "Pendiente",
      version: 1,
      createdBy: activeUser().username || "",
    })).map((note) => {
      note.subtotal = Math.round(note.items.reduce((sum, item) => sum + item.subtotal, 0) * 100) / 100;
      note.taxAmount = Math.round((note.total - note.subtotal) * 100) / 100;
      return note;
    });

  const load = async () => {
    view.innerHTML = '<p class="module-empty-state">Cargando notas...</p>';
    try {
      let serverNotes = [];
      try {
        serverNotes = await window.gestionUserDb.listSalesNotes(
          { from: fromBox.value, to: toBox.value, status: statusBox.value, limit: 1000 },
          activeCompanyId()
        );
      } catch (error) {
        if (!error.isNetworkError) throw error;
        showToast("Sin internet: solo se muestran las ventas guardadas en este equipo.", true);
      }
      notes = [...(statusBox.value && statusBox.value !== "Pendiente" ? [] : pendingNotes()), ...serverNotes];
      drawMetrics();
      drawTable();
    } catch (error) {
      view.innerHTML = `<p class="module-empty-state">${escapeHtml(error.message)}</p>`;
    }
  };

  const replaceNote = (updated) => {
    notes = notes.map((note) => (note.id === updated.id ? updated : note));
    drawMetrics();
    drawTable();
  };

  searchBox.addEventListener("input", drawTable);
  [statusBox, fromBox, toBox].forEach((input) => input.addEventListener("change", load));
  view.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-note-action]");
    if (!button) return;
    if (button.dataset.noteAction === "view-pending") {
      const pendingNote = notes.find((note) => note.pendingId === button.dataset.id);
      if (pendingNote) showTicketDialog(pendingNote, { title: "Venta sin enviar" });
      return;
    }
    const id = Number(button.dataset.id);
    button.disabled = true;
    try {
      const note = await window.gestionUserDb.getSalesNote(id, activeCompanyId());
      if (button.dataset.noteAction === "view") showTicketDialog(note, { withHistory: true });
      if (button.dataset.noteAction === "correct") openCorrectionDialog(note, replaceNote);
      if (button.dataset.noteAction === "cancel") openCancelDialog(note, replaceNote);
    } catch (error) {
      showToast(error.isNetworkError ? "Ver el historial, corregir o cancelar una nota requiere internet." : error.message, true);
    } finally {
      button.disabled = false;
    }
  });

  // Catalogos usados por el dialogo de correccion.
  Promise.all(
    [["inventarios", "productos"], ["ventas", "clientes"]].map(async ([moduleKey, viewKey]) => {
      try {
        const dataset = await window.gestionUserDb.getDataset(moduleKey, viewKey, activeCompanyId());
        const clean = dataset.initialized && Array.isArray(dataset.rows) ? dataset.rows : [];
        localStorage.setItem(rowsStorageKey(moduleKey, viewKey), JSON.stringify(clean));
      } catch (error) {
        // Sin permiso a esa seccion: se usa la copia local si existe.
      }
    })
  );
  window.gestionOffline?.on((event) => {
    if (event.type === "sale-synced") load();
  });
  load();
}

window.SalesNotesUI = { buildTicketHtml, printTicket, renderSalesNotesView, showTicketDialog };
