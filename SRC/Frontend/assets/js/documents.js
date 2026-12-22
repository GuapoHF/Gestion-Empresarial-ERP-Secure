// Captura y administracion de documentos multi-articulo:
// - Compras -> Recepciones (docKind = 'purchase_receipt')
// - Ventas  -> Facturas    (docKind = 'sales_invoice')
//
// Usa utilidades definidas en module.js (escapeHtml, activeUser, activeCompanyId,
// showToast, moduleRows, rowsStorageKey, getModulePermissionConfig, view, toolbar,
// metricsContainer, actionButton) dentro de funciones ya cargado el DOM.

(function () {
  const DOC_CURRENCIES = [
    { code: "HNL", label: "Lempira (HNL)", symbol: "L" },
    { code: "USD", label: "Dolar (USD)", symbol: "$" },
    { code: "MXN", label: "Peso mexicano (MXN)", symbol: "MX$" },
  ];
  const DOC_COUNTRIES = ["Honduras", "Mexico"];
  const DOC_INVOICE_TYPES = ["Factura local", "Factura de transito interno", "Factura de exportacion"];
  const DOC_RECEIPT_STATUSES = ["Validada", "Pendiente", "Con diferencia"];
  const DOC_INVOICE_STATUSES = ["Pagada", "Pendiente", "Borrador", "Anulada"];
  const LB_TO_KG = 0.45359237;
  const KG_TO_LB = 2.20462262;

  function docSymbol(code) {
    return DOC_CURRENCIES.find((c) => c.code === code)?.symbol || code || "L";
  }

  function docMoney(amount, currencyCode = null) {
    const u = activeUser();
    const code = currencyCode || u.currencyCode || "HNL";
    const sym = docSymbol(code);
    return `${sym} ${Number(amount || 0).toLocaleString(u.locale || "es-HN", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  }

  function docQty(value) {
    return Number(value || 0).toLocaleString(activeUser().locale || "es-HN", {
      minimumFractionDigits: 0,
      maximumFractionDigits: 3,
    });
  }

  function docIsoToday() {
    const now = new Date();
    const offset = now.getTimezoneOffset() * 60000;
    return new Date(now.getTime() - offset).toISOString().slice(0, 10);
  }

  function docDisplayDate(iso) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso || ""))) return String(iso || "");
    return new Intl.DateTimeFormat(activeUser().locale || "es-HN", {
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    })
      .format(new Date(`${iso}T12:00:00Z`))
      .replace(".", "");
  }

  function docRound2(v) {
    return Math.round((Number(v) || 0) * 100) / 100;
  }

  function docRound3(v) {
    return Math.round((Number(v) || 0) * 1000) / 1000;
  }

  function calcWeights(items) {
    let lbs = 0;
    let kg = 0;
    items.forEach((item) => {
      const qty = Number(item.quantity) || 0;
      const unit = String(item.unit || "").trim().toLowerCase();
      if (/^(libra|libras|lb|lbs)$/.test(unit)) {
        lbs += qty;
        kg += qty * LB_TO_KG;
      } else if (/^(kilogramo|kilogramos|kilo|kilos|kg|kgs)$/.test(unit)) {
        kg += qty;
        lbs += qty * KG_TO_LB;
      }
    });
    return { totalLbs: docRound3(lbs), totalKg: docRound3(kg) };
  }

  function availableUnits() {
    const defaults = window.TEXTILES_DEFAULT_UNITS || ["Metro", "Rollo", "Yarda", "Kilogramo", "Pieza", "Libra"];
    const catalogRows = moduleRows("inventarios", "unidades");
    const extras = catalogRows.map((r) => String(r[0] || "").trim()).filter(Boolean);
    return [...new Set([...defaults, ...extras])];
  }

  function availableProducts() {
    const raw = moduleRows("inventarios", "productos");
    return raw
      .filter((row) => Array.isArray(row) && row[0])
      .map((row) => {
        const isNew = row.length >= 9 && /^(activo|inactivo|bajo minimo)/i.test(String(row[7] || ""));
        const salePrice = numericValue(isNew ? row[4] : row[5]);
        const liqPrice = isNew ? numericValue(row[5]) : salePrice;
        const offerPrice = isNew ? numericValue(row[6]) : salePrice;
        const status = String(isNew ? row[7] : row[6] || "Activo");
        return {
          code: String(row[0] || ""),
          description: String(row[1] || ""),
          category: String(row[2] || ""),
          unit: String(row[3] || "Metro"),
          salePrice,
          liqPrice,
          offerPrice,
          status,
        };
      })
      .filter((p) => !/inactivo/i.test(p.status));
  }

  function availableParties(docKind) {
    const isPurchase = docKind === "purchase_receipt";
    const rowsData = isPurchase ? moduleRows("compras", "proveedores") : moduleRows("ventas", "clientes");
    return rowsData
      .filter((r) => Array.isArray(r) && (r[0] || r[1]))
      .map((r) => ({ code: String(r[0] || ""), name: String(r[1] || "") }));
  }

  function ensureDocDialog() {
    let dialog = document.querySelector("#commercial-doc-dialog");
    if (!dialog) {
      dialog = document.createElement("dialog");
      dialog.id = "commercial-doc-dialog";
      dialog.className = "module-dialog doc-editor-dialog";
      document.body.appendChild(dialog);
      dialog.addEventListener("click", (event) => {
        if (event.target === dialog || event.target.closest("[data-doc-close]")) dialog.close();
      });
    }
    return dialog;
  }

  function defaultRateFor(currencyCode, country) {
    if (currencyCode === "HNL" && country === "Honduras") return 1;
    if (currencyCode === "MXN" && country === "Mexico") return 1;
    if (currencyCode === "USD" && country === "Mexico") return 19.85;
    if (currencyCode === "USD" && country === "Honduras") return 24.75;
    return 1;
  }

  function buildDocPrintHtml(doc) {
    const u = activeUser();
    const isPurchase = doc.docKind === "purchase_receipt";
    const title = isPurchase ? "DOCUMENTO DE ENTRADA / RECEPCION DE COMPRA" : `FACTURA DE VENTA — ${String(doc.invoiceType || "Factura local").toUpperCase()}`;
    const partyLabel = isPurchase ? "Proveedor" : "Cliente";
    const linesHtml = doc.items
      .map(
        (item, idx) => `<tr>
          <td>${idx + 1}</td>
          <td><code>${escapeHtml(item.code)}</code></td>
          <td>${escapeHtml(item.description)}</td>
          <td class="num">${docQty(item.quantity)}</td>
          <td>${escapeHtml(item.unit)}</td>
          <td class="num">${docMoney(item.unitPrice, doc.currencyCode)}</td>
          <td class="num"><strong>${docMoney(item.lineTotal, doc.currencyCode)}</strong></td>
        </tr>`
      )
      .join("");

    return `<div class="doc-print-sheet">
      <header class="doc-print-header">
        <div>
          <strong>${escapeHtml(u.company || "Empresa")}</strong>
          <span>${escapeHtml(u.taxIdLabel || "RTN")}: ${escapeHtml(u.taxId || "-")} · ${escapeHtml(u.city || "")}</span>
        </div>
        <div class="doc-print-meta">
          <b>${escapeHtml(title)}</b>
          <span>No. Documento: <strong>${escapeHtml(doc.docNumber)}</strong></span>
          <span>Fecha: ${escapeHtml(docDisplayDate(doc.captureDate))}</span>
        </div>
      </header>
      <dl class="doc-print-info">
        <div><dt>${partyLabel}</dt><dd>${doc.partyCode ? `<code>${escapeHtml(doc.partyCode)}</code> — ` : ""}${escapeHtml(doc.partyName)}</dd></div>
        ${isPurchase ? `<div><dt>Factura compra / recepcion</dt><dd>${escapeHtml(doc.referenceNumber || "-")}</dd></div>` : `<div><dt>Tipo de factura</dt><dd>${escapeHtml(doc.invoiceType || "Factura local")}</dd></div>`}
        <div><dt>Almacen</dt><dd>${escapeHtml(doc.warehouse || "-")}</dd></div>
        <div><dt>Moneda / Tipo de cambio</dt><dd>${escapeHtml(doc.currencyCode)} · ${escapeHtml(doc.exchangeCountry)} (TC: ${Number(doc.exchangeRate || 1).toFixed(4)})</dd></div>
        <div><dt>Estado</dt><dd>${escapeHtml(doc.status)}</dd></div>
        <div><dt>Capturo</dt><dd>${escapeHtml(doc.createdBy || "-")}</dd></div>
      </dl>
      <table class="doc-print-table">
        <thead>
          <tr><th>#</th><th>Articulo</th><th>Descripcion</th><th class="num">Cantidad</th><th>Unidad</th><th class="num">Precio</th><th class="num">Importe</th></tr>
        </thead>
        <tbody>${linesHtml}</tbody>
      </table>
      <div class="doc-print-footer">
        <div class="doc-print-weights">
          <strong>Resumen de peso del documento</strong>
          <span>Total en Libras: <b>${docQty(doc.totalLbs)} lb</b></span>
          <span>Total en Kilos: <b>${docQty(doc.totalKg)} kg</b></span>
          ${doc.notes ? `<p class="doc-print-notes">Observaciones: ${escapeHtml(doc.notes)}</p>` : ""}
        </div>
        <dl class="doc-print-totals">
          <div><dt>Sub total</dt><dd>${docMoney(doc.subtotal, doc.currencyCode)}</dd></div>
          <div><dt>Descuento</dt><dd>- ${docMoney(doc.discount, doc.currencyCode)}</dd></div>
          <div><dt>Impuesto (${Number(doc.taxRate || 0)}%)</dt><dd>${docMoney(doc.taxAmount, doc.currencyCode)}</dd></div>
          ${!isPurchase ? `<div><dt>Gastos operativos</dt><dd>${docMoney(doc.operatingExpenses, doc.currencyCode)}</dd></div>` : ""}
          <div class="doc-grand-total"><dt>Total</dt><dd>${docMoney(doc.total, doc.currencyCode)}</dd></div>
        </dl>
      </div>
    </div>`;
  }

  function showDocumentPreview(doc) {
    const dialog = ensureDocDialog();
    const isPurchase = doc.docKind === "purchase_receipt";
    dialog.innerHTML = `<div class="module-dialog-form">
      <div class="module-dialog-heading">
        <div>
          <h2>${isPurchase ? "Documento de Entrada" : "Factura de Venta"} ${escapeHtml(doc.docNumber)}</h2>
          <p>${escapeHtml(doc.partyName)} · ${escapeHtml(docDisplayDate(doc.captureDate))}</p>
        </div>
        <button class="icon-close" type="button" data-doc-close aria-label="Cerrar">x</button>
      </div>
      <div class="doc-preview-wrap">${buildDocPrintHtml(doc)}</div>
      <div class="module-dialog-actions">
        <button class="secondary-action" type="button" data-doc-close>Cerrar</button>
        <button class="submit-button" type="button" id="doc-print-btn">Imprimir documento</button>
      </div>
    </div>`;
    dialog.querySelector("#doc-print-btn").addEventListener("click", () => {
      let area = document.querySelector("#print-ticket-area");
      if (!area) {
        area = document.createElement("div");
        area.id = "print-ticket-area";
        document.body.appendChild(area);
      }
      area.innerHTML = buildDocPrintHtml(doc);
      document.body.classList.add("printing-ticket");
      const cleanup = () => {
        document.body.classList.remove("printing-ticket");
        window.removeEventListener("afterprint", cleanup);
      };
      window.addEventListener("afterprint", cleanup);
      window.print();
      window.setTimeout(cleanup, 1500);
    });
    if (!dialog.open) dialog.showModal();
  }

  function openDocumentForm(docKind, existingDoc, onSaved) {
    const dialog = ensureDocDialog();
    const isPurchase = docKind === "purchase_receipt";
    const u = activeUser();
    const products = availableProducts();
    const parties = availableParties(docKind);
    const units = availableUnits();
    const warehouses = window.TEXTILES_DEFAULT_WAREHOUSES || [
      "Almacen de recepcion",
      "Almacen de produccion en proceso",
      "Almacen general",
    ];
    const defaultCountry = u.countryCode === "MX" ? "Mexico" : "Honduras";
    const defaultCurrency = existingDoc?.currencyCode || u.currencyCode || "HNL";
    const defaultTaxRate = existingDoc ? Number(existingDoc.taxRate) : Number(u.taxRate ?? (u.countryCode === "MX" ? 16 : 15));

    const lines = existingDoc?.items?.length
      ? existingDoc.items.map((item) => ({ ...item }))
      : [{ code: "", description: "", quantity: 1, unit: units[0] || "Metro", unitPrice: 0, lineTotal: 0 }];

    const partyLabel = isPurchase ? "Proveedor" : "Cliente";
    const statusOptions = isPurchase ? DOC_RECEIPT_STATUSES : DOC_INVOICE_STATUSES;

    dialog.innerHTML = `<form class="module-dialog-form doc-form" id="commercial-doc-form" novalidate>
      <div class="module-dialog-heading">
        <div>
          <h2>${existingDoc ? `Editar ${isPurchase ? "Recepcion" : "Factura"} ${escapeHtml(existingDoc.docNumber)}` : isPurchase ? "Nueva Recepcion de Compra" : "Nueva Factura de Venta"}</h2>
          <p>Captura de multiples articulos con moneda, tipo de cambio, impuestos y calculo automatico de importes y peso (lb / kg).</p>
        </div>
        <button class="icon-close" type="button" data-doc-close aria-label="Cerrar">x</button>
      </div>

      <section class="doc-section">
        <h3>1. Moneda, Tipo de Cambio y Datos Generales</h3>
        <div class="doc-header-grid">
          <label class="field">
            <span>Moneda de captura</span>
            <select id="doc-currency" name="currencyCode">
              ${DOC_CURRENCIES.map(
                (c) => `<option value="${c.code}"${c.code === defaultCurrency ? " selected" : ""}>${escapeHtml(c.label)}</option>`
              ).join("")}
            </select>
          </label>
          <label class="field">
            <span>Pais (Tipo de cambio)</span>
            <select id="doc-country" name="exchangeCountry">
              ${DOC_COUNTRIES.map(
                (country) => `<option value="${country}"${country === (existingDoc?.exchangeCountry || defaultCountry) ? " selected" : ""}>${country}</option>`
              ).join("")}
            </select>
          </label>
          <label class="field">
            <span>Tipo de cambio</span>
            <input id="doc-rate" name="exchangeRate" type="number" step="0.0001" min="0.0001" value="${escapeHtml(
              existingDoc ? existingDoc.exchangeRate : defaultRateFor(defaultCurrency, existingDoc?.exchangeCountry || defaultCountry)
            )}" required />
          </label>
          <label class="field">
            <span>${isPurchase ? "Numero de entrada" : "Numero de factura"}</span>
            <input id="doc-number" name="docNumber" type="text" value="${escapeHtml(existingDoc?.docNumber || "")}" placeholder="Automatico si se deja vacio" />
          </label>
          <label class="field">
            <span>Fecha de captura</span>
            <input id="doc-date" name="captureDate" type="date" value="${escapeHtml(existingDoc?.captureDate || docIsoToday())}" required />
          </label>
          ${
            isPurchase
              ? `<label class="field">
                  <span>Factura de recepcion o compra</span>
                  <input id="doc-ref" name="referenceNumber" type="text" value="${escapeHtml(existingDoc?.referenceNumber || "")}" placeholder="Ej. FAC-PROV-0045" />
                </label>`
              : `<label class="field">
                  <span>Tipo de factura</span>
                  <select id="doc-invoice-type" name="invoiceType">
                    ${DOC_INVOICE_TYPES.map(
                      (t) => `<option value="${t}"${t === (existingDoc?.invoiceType || "Factura local") ? " selected" : ""}>${t}</option>`
                    ).join("")}
                  </select>
                </label>`
          }
          <label class="field">
            <span>Catalogo de ${partyLabel}s</span>
            <select id="doc-party-picker">
              <option value="">-- Seleccionar ${partyLabel.toLowerCase()} registrado --</option>
              ${parties
                .map(
                  (p) =>
                    `<option value="${escapeHtml(p.code)}||${escapeHtml(p.name)}"${
                      existingDoc && existingDoc.partyName === p.name ? " selected" : ""
                    }>${escapeHtml(p.code ? `${p.code} - ${p.name}` : p.name)}</option>`
                )
                .join("")}
            </select>
          </label>
          <label class="field">
            <span>Clave del ${partyLabel.toLowerCase()}</span>
            <input id="doc-party-code" name="partyCode" type="text" value="${escapeHtml(existingDoc?.partyCode || "")}" placeholder="${isPurchase ? "Ej. PRV-001" : "Ej. CLI-001"}" />
          </label>
          <label class="field">
            <span>Nombre del ${partyLabel.toLowerCase()}</span>
            <input id="doc-party-name" name="partyName" type="text" value="${escapeHtml(existingDoc?.partyName || "")}" placeholder="Nombre o razon social" required />
          </label>
          <label class="field">
            <span>Almacen</span>
            <select id="doc-warehouse" name="warehouse">
              ${warehouses
                .map(
                  (w) =>
                    `<option value="${escapeHtml(w)}"${
                      w === (existingDoc?.warehouse || (isPurchase ? "Almacen de recepcion" : "Almacen general")) ? " selected" : ""
                    }>${escapeHtml(w)}</option>`
                )
                .join("")}
            </select>
          </label>
          <label class="field">
            <span>Estado</span>
            <select id="doc-status" name="status">
              ${statusOptions
                .map((st) => `<option value="${st}"${st === (existingDoc?.status || statusOptions[0]) ? " selected" : ""}>${st}</option>`)
                .join("")}
            </select>
          </label>
        </div>
      </section>

      <section class="doc-section">
        <div class="doc-section-head">
          <h3>2. Articulos del Documento</h3>
          <button type="button" class="secondary-action" id="doc-add-line">+ Agregar articulo</button>
        </div>
        <datalist id="doc-products-datalist">
          ${products.map((p) => `<option value="${escapeHtml(p.code)}">${escapeHtml(p.description)}</option>`).join("")}
        </datalist>
        <div class="doc-lines-wrap">
          <div class="doc-lines-head ${isPurchase ? "" : "with-tier"}">
            <span>Articulo (Codigo)</span>
            <span>Descripcion (automatica)</span>
            <span>Cantidad</span>
            <span>Unidad</span>
            ${isPurchase ? "" : "<span>Tarifa</span>"}
            <span>Precio</span>
            <span>Importe</span>
            <span></span>
          </div>
          <div id="doc-lines-body"></div>
        </div>
      </section>

      <section class="doc-section doc-summary-layout">
        <div class="doc-weights-box">
          <h3>Totales de Peso del Documento</h3>
          <div class="doc-weight-pills">
            <div><span>Total en Libras</span><strong id="doc-total-lbs">0 lb</strong></div>
            <div><span>Total en Kilos</span><strong id="doc-total-kg">0 kg</strong></div>
          </div>
          <label class="field">
            <span>Observaciones</span>
            <input id="doc-notes" name="notes" type="text" maxlength="500" value="${escapeHtml(existingDoc?.notes || "")}" placeholder="Notas adicionales del documento..." />
          </label>
        </div>
        <div class="doc-totals-box">
          <div class="doc-total-row">
            <span>Sub total</span>
            <strong id="doc-subtotal-display">${docMoney(0, defaultCurrency)}</strong>
          </div>
          <label class="doc-total-input-row">
            <span>Descuento</span>
            <input id="doc-discount" name="discount" type="number" min="0" step="0.01" value="${escapeHtml(existingDoc?.discount ?? 0)}" />
          </label>
          <div class="doc-total-input-row">
            <span>Impuesto (%)</span>
            <div class="doc-tax-inline">
              <input id="doc-tax-rate" name="taxRate" type="number" min="0" max="100" step="0.01" value="${escapeHtml(defaultTaxRate)}" />
              <strong id="doc-tax-display">${docMoney(0, defaultCurrency)}</strong>
            </div>
          </div>
          ${
            !isPurchase
              ? `<label class="doc-total-input-row">
                  <span>Gastos operativos</span>
                  <input id="doc-expenses" name="operatingExpenses" type="number" min="0" step="0.01" value="${escapeHtml(existingDoc?.operatingExpenses ?? 0)}" />
                </label>`
              : ""
          }
          <div class="doc-total-row doc-grand-row">
            <span>Total</span>
            <strong id="doc-total-display">${docMoney(0, defaultCurrency)}</strong>
          </div>
        </div>
      </section>

      <p class="field-alert" id="doc-form-error" hidden></p>
      <div class="module-dialog-actions">
        <button class="secondary-action" type="button" data-doc-close>Cancelar</button>
        <button class="submit-button" type="submit" id="doc-submit-btn">${existingDoc ? "Guardar cambios" : isPurchase ? "Guardar recepcion" : "Emitir factura"}</button>
      </div>
    </form>`;

    const currencySelect = dialog.querySelector("#doc-currency");
    const countrySelect = dialog.querySelector("#doc-country");
    const rateInput = dialog.querySelector("#doc-rate");
    const partyPicker = dialog.querySelector("#doc-party-picker");
    const partyCodeInput = dialog.querySelector("#doc-party-code");
    const partyNameInput = dialog.querySelector("#doc-party-name");
    const linesBody = dialog.querySelector("#doc-lines-body");
    const discountInput = dialog.querySelector("#doc-discount");
    const taxRateInput = dialog.querySelector("#doc-tax-rate");
    const expensesInput = dialog.querySelector("#doc-expenses");
    const errorBox = dialog.querySelector("#doc-form-error");

    const recalcTotals = () => {
      const cur = currencySelect.value || "HNL";
      let subtotal = 0;
      lines.forEach((line, idx) => {
        line.lineTotal = docRound2((Number(line.quantity) || 0) * (Number(line.unitPrice) || 0));
        subtotal += line.lineTotal;
        const el = linesBody.querySelector(`[data-line-total="${idx}"]`);
        if (el) el.textContent = docMoney(line.lineTotal, cur);
      });
      subtotal = docRound2(subtotal);
      const discount = docRound2(Math.max(0, Number(discountInput.value) || 0));
      const taxRate = Math.min(100, Math.max(0, Number(taxRateInput.value) || 0));
      const base = Math.max(0, docRound2(subtotal - discount));
      const taxAmount = docRound2(base * (taxRate / 100));
      const expenses = expensesInput ? docRound2(Math.max(0, Number(expensesInput.value) || 0)) : 0;
      const total = docRound2(base + taxAmount + expenses);
      const weights = calcWeights(lines);

      dialog.querySelector("#doc-subtotal-display").textContent = docMoney(subtotal, cur);
      dialog.querySelector("#doc-tax-display").textContent = docMoney(taxAmount, cur);
      dialog.querySelector("#doc-total-display").textContent = docMoney(total, cur);
      dialog.querySelector("#doc-total-lbs").textContent = `${docQty(weights.totalLbs)} lb`;
      dialog.querySelector("#doc-total-kg").textContent = `${docQty(weights.totalKg)} kg`;
    };

    const drawLines = () => {
      const cur = currencySelect.value || "HNL";
      linesBody.innerHTML = lines
        .map((line, idx) => {
          const prod = products.find((p) => p.code.toLowerCase() === String(line.code || "").toLowerCase());
          const tierSelect = !isPurchase
            ? `<select data-line-tier="${idx}" aria-label="Lista de precio">
                <option value="">Personalizado</option>
                ${
                  prod
                    ? `<option value="${prod.salePrice}">Venta (${docMoney(prod.salePrice, cur)})</option>
                       <option value="${prod.liqPrice}">Liquidacion (${docMoney(prod.liqPrice, cur)})</option>
                       <option value="${prod.offerPrice}">Oferta (${docMoney(prod.offerPrice, cur)})</option>`
                    : ""
                }
              </select>`
            : "";
          return `<div class="doc-line-row ${isPurchase ? "" : "with-tier"}" data-line-idx="${idx}">
            <input type="text" list="doc-products-datalist" data-field="code" value="${escapeHtml(line.code)}" placeholder="Codigo" required />
            <input type="text" data-field="description" value="${escapeHtml(line.description)}" placeholder="Descripcion automatica" required />
            <input type="number" min="0.001" step="any" data-field="quantity" value="${escapeHtml(line.quantity)}" required />
            <select data-field="unit">
              ${units
                .map((un) => `<option value="${escapeHtml(un)}"${un === line.unit ? " selected" : ""}>${escapeHtml(un)}</option>`)
                .join("")}
            </select>
            ${tierSelect}
            <input type="number" min="0" step="0.01" data-field="unitPrice" value="${escapeHtml(line.unitPrice)}" title="Precio unitario editable" required />
            <strong class="doc-line-total" data-line-total="${idx}">${docMoney(line.lineTotal, cur)}</strong>
            <button type="button" class="doc-remove-line" data-remove-line="${idx}" title="Quitar linea" aria-label="Quitar linea">&times;</button>
          </div>`;
        })
        .join("");
      recalcTotals();
    };

    partyPicker.addEventListener("change", () => {
      if (!partyPicker.value) return;
      const [code, name] = partyPicker.value.split("||");
      partyCodeInput.value = code || "";
      partyNameInput.value = name || "";
    });

    const syncRateSuggestion = () => {
      rateInput.value = String(defaultRateFor(currencySelect.value, countrySelect.value));
      recalcTotals();
    };
    currencySelect.addEventListener("change", syncRateSuggestion);
    countrySelect.addEventListener("change", syncRateSuggestion);
    [discountInput, taxRateInput, expensesInput].filter(Boolean).forEach((el) => el.addEventListener("input", recalcTotals));

    dialog.querySelector("#doc-add-line").addEventListener("click", () => {
      lines.push({ code: "", description: "", quantity: 1, unit: units[0] || "Metro", unitPrice: 0, lineTotal: 0 });
      drawLines();
    });

    linesBody.addEventListener("input", (event) => {
      const rowEl = event.target.closest("[data-line-idx]");
      if (!rowEl) return;
      const idx = Number(rowEl.dataset.lineIdx);
      const field = event.target.dataset.field;
      if (!field) return;
      if (field === "quantity" || field === "unitPrice") {
        lines[idx][field] = event.target.value === "" ? "" : Number(event.target.value);
      } else {
        lines[idx][field] = event.target.value;
      }
      if (field === "code") {
        const match = products.find((p) => p.code.toLowerCase() === event.target.value.trim().toLowerCase());
        if (match) {
          lines[idx].code = match.code;
          lines[idx].description = match.description;
          lines[idx].unit = match.unit || lines[idx].unit;
          if (!isPurchase && (!Number(lines[idx].unitPrice) || Number(lines[idx].unitPrice) === 0)) {
            lines[idx].unitPrice = match.salePrice;
          }
          drawLines();
          return;
        }
      }
      recalcTotals();
    });

    linesBody.addEventListener("change", (event) => {
      const rowEl = event.target.closest("[data-line-idx]");
      if (!rowEl) return;
      const idx = Number(rowEl.dataset.lineIdx);
      if (event.target.dataset.lineTier !== undefined && event.target.value !== "") {
        lines[idx].unitPrice = Number(event.target.value);
        const priceInput = rowEl.querySelector('[data-field="unitPrice"]');
        if (priceInput) priceInput.value = String(lines[idx].unitPrice);
        recalcTotals();
        return;
      }
      if (event.target.dataset.field === "unit") {
        lines[idx].unit = event.target.value;
        recalcTotals();
      }
    });

    linesBody.addEventListener("click", (event) => {
      const btn = event.target.closest("[data-remove-line]");
      if (!btn) return;
      if (lines.length <= 1) {
        showToast("El documento debe tener al menos un articulo.", true);
        return;
      }
      lines.splice(Number(btn.dataset.removeLine), 1);
      drawLines();
    });

    const docForm = dialog.querySelector("#commercial-doc-form");
    docForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      errorBox.hidden = true;
      const partyName = partyNameInput.value.trim();
      if (!partyName) {
        errorBox.textContent = `Indica el nombre del ${partyLabel.toLowerCase()}.`;
        errorBox.hidden = false;
        partyNameInput.focus();
        return;
      }
      const cleanItems = lines.map((l) => ({
        code: String(l.code || "").trim(),
        description: String(l.description || "").trim(),
        quantity: Number(l.quantity),
        unit: String(l.unit || "Metro").trim(),
        unitPrice: Number(l.unitPrice),
      }));
      const badIdx = cleanItems.findIndex((i) => (!i.code && !i.description) || !(i.quantity > 0) || !(i.unitPrice >= 0));
      if (badIdx >= 0) {
        errorBox.textContent = `Revisa los datos de la linea ${badIdx + 1} (articulo, cantidad > 0 y precio >= 0).`;
        errorBox.hidden = false;
        return;
      }

      const payload = {
        docKind,
        docNumber: dialog.querySelector("#doc-number").value.trim(),
        referenceNumber: isPurchase ? dialog.querySelector("#doc-ref").value.trim() : "",
        invoiceType: !isPurchase ? dialog.querySelector("#doc-invoice-type").value : "",
        captureDate: dialog.querySelector("#doc-date").value,
        partyCode: partyCodeInput.value.trim(),
        partyName,
        warehouse: dialog.querySelector("#doc-warehouse").value,
        currencyCode: currencySelect.value,
        exchangeCountry: countrySelect.value,
        exchangeRate: Number(rateInput.value || 1),
        items: cleanItems,
        discount: Number(discountInput.value || 0),
        taxRate: Number(taxRateInput.value || 0),
        operatingExpenses: expensesInput ? Number(expensesInput.value || 0) : 0,
        status: dialog.querySelector("#doc-status").value,
        notes: dialog.querySelector("#doc-notes").value.trim(),
      };

      const submitBtn = dialog.querySelector("#doc-submit-btn");
      submitBtn.disabled = true;
      submitBtn.textContent = "Guardando...";
      try {
        const saved = existingDoc
          ? await window.gestionUserDb.updateDocument(existingDoc.id, payload, activeCompanyId())
          : await window.gestionUserDb.createDocument(payload, activeCompanyId());
        dialog.close();
        showToast(
          existingDoc
            ? `Documento ${saved.docNumber} actualizado correctamente.`
            : `Documento ${saved.docNumber} registrado correctamente.`
        );
        onSaved?.(saved);
      } catch (error) {
        errorBox.textContent = error.message || "No se pudo guardar el documento.";
        errorBox.hidden = false;
        submitBtn.disabled = false;
        submitBtn.textContent = existingDoc ? "Guardar cambios" : isPurchase ? "Guardar recepcion" : "Emitir factura";
      }
    });

    drawLines();
    if (!dialog.open) dialog.showModal();
  }

  function renderCommercialDocumentsView(docKind) {
    const isPurchase = docKind === "purchase_receipt";
    const modKey = isPurchase ? "compras" : "ventas";
    const perm = getModulePermissionConfig(modKey);
    const canCreate = perm.actions[1];
    const canEdit = perm.actions[2];
    const canDelete = perm.actions[3];
    let docs = [];
    let summary = {};

    actionButton.hidden = !canCreate;
    actionButton.textContent = isPurchase ? "+ Nueva Recepcion" : "+ Nueva Factura";
    actionButton.onclick = () => openDocumentForm(docKind, null, () => load());

    toolbar.hidden = false;
    toolbar.innerHTML = `<label class="search-control module-search" for="doc-search">
        <img src="./assets/icons/inventory-search.svg" alt="" />
        <input id="doc-search" type="search" placeholder="${
          isPurchase ? "Buscar entrada, proveedor, factura o articulo..." : "Buscar factura, cliente o tipo..."
        }" />
      </label>
      ${
        !isPurchase
          ? `<label class="module-filter"><span>Tipo de factura</span><select id="doc-type-filter">
              <option value="">Todos los tipos</option>
              ${DOC_INVOICE_TYPES.map((t) => `<option value="${t}">${t}</option>`).join("")}
            </select></label>`
          : ""
      }
      <label class="module-filter"><span>Estado</span><select id="doc-status-filter">
        <option value="">Todos</option>
        ${(isPurchase ? DOC_RECEIPT_STATUSES : DOC_INVOICE_STATUSES).map((s) => `<option value="${s}">${s}</option>`).join("")}
      </select></label>`;

    const searchBox = toolbar.querySelector("#doc-search");
    const typeFilter = toolbar.querySelector("#doc-type-filter");
    const statusFilter = toolbar.querySelector("#doc-status-filter");

    const drawMetrics = () => {
      const u = activeUser();
      const defaultCur = u.currencyCode || "HNL";
      if (isPurchase) {
        metricsContainer.innerHTML = [
          ["Entradas registradas", String(summary.totalCount || 0), `${summary.totalItems || 0} lineas de articulos`],
          ["Monto acumulado", docMoney(summary.grandTotal || 0, defaultCur), "Total de recepciones"],
          ["Total en Libras", `${docQty(summary.totalLbs || 0)} lb`, "Suma acumulada de entradas"],
          ["Total en Kilos", `${docQty(summary.totalKg || 0)} kg`, "Equivalencia acumulada"],
        ]
          .map(
            ([label, value, detail]) =>
              `<article><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong><small>${escapeHtml(detail)}</small></article>`
          )
          .join("");
      } else {
        const byType = summary.byType || {};
        const local = byType["Factura local"] || { count: 0, total: 0 };
        const transit = byType["Factura de transito interno"] || { count: 0, total: 0 };
        const exp = byType["Factura de exportacion"] || { count: 0, total: 0 };
        metricsContainer.innerHTML = [
          ["Factura local", docMoney(local.total, defaultCur), `${local.count} factura(s) acumulada(s)`],
          ["Transito interno", docMoney(transit.total, defaultCur), `${transit.count} factura(s) acumulada(s)`],
          ["Exportacion", docMoney(exp.total, defaultCur), `${exp.count} factura(s) acumulada(s)`],
          ["Total facturado", docMoney(summary.grandTotal || 0, defaultCur), `${summary.activeCount || 0} facturas vigentes`],
        ]
          .map(
            ([label, value, detail]) =>
              `<article><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong><small>${escapeHtml(detail)}</small></article>`
          )
          .join("");
      }
      metricsContainer.hidden = false;
    };

    const drawTable = () => {
      const term = searchBox.value.trim().toLowerCase();
      const selectedType = typeFilter?.value || "";
      const selectedStatus = statusFilter.value;
      const visible = docs.filter((doc) => {
        if (selectedType && doc.invoiceType !== selectedType) return false;
        if (selectedStatus && doc.status !== selectedStatus) return false;
        if (!term) return true;
        const hay = [
          doc.docNumber,
          doc.referenceNumber,
          doc.invoiceType,
          doc.partyCode,
          doc.partyName,
          doc.currencyCode,
          ...doc.items.map((i) => `${i.code} ${i.description}`),
        ]
          .join(" ")
          .toLowerCase();
        return hay.includes(term);
      });

      const columns = isPurchase
        ? ["No. Entrada", "Proveedor", "Factura Compra", "Fecha", "Articulos", "Peso (lb / kg)", "Total", "Estado", "Acciones"]
        : ["Documento", "Cliente", "Tipo de factura", "Fecha", "Articulos", "Total", "Estado", "Acciones"];

      const body = visible
        .map((doc) => {
          const actions = [`<button type="button" class="module-workflow-action" data-doc-action="view" data-id="${doc.id}">Ver / Imprimir</button>`];
          if (canEdit) {
            actions.push(
              `<button type="button" data-doc-action="edit" data-id="${doc.id}" title="Editar" aria-label="Editar"><img src="./assets/icons/inventory-edit.svg" alt="" /></button>`
            );
          }
          if (canDelete) {
            actions.push(
              `<button type="button" data-doc-action="delete" data-id="${doc.id}" title="Eliminar" aria-label="Eliminar"><img src="./assets/icons/inventory-delete.svg" alt="" /></button>`
            );
          }
          const partyText = doc.partyCode ? `${doc.partyCode} · ${doc.partyName}` : doc.partyName;
          if (isPurchase) {
            return `<div class="module-table-row">
              <span><code>${escapeHtml(doc.docNumber)}</code></span>
              <span>${escapeHtml(partyText)}</span>
              <span>${escapeHtml(doc.referenceNumber || "-")}</span>
              <span>${escapeHtml(docDisplayDate(doc.captureDate))}</span>
              <span>${doc.items.length} art.</span>
              <span>${docQty(doc.totalLbs)} lb / ${docQty(doc.totalKg)} kg</span>
              <span><strong>${docMoney(doc.total, doc.currencyCode)}</strong></span>
              <span><b class="status ${statusClass(doc.status)}">${escapeHtml(doc.status)}</b></span>
              <span class="row-actions notes-actions">${actions.join("")}</span>
            </div>`;
          }
          return `<div class="module-table-row">
            <span><code>${escapeHtml(doc.docNumber)}</code></span>
            <span>${escapeHtml(partyText)}</span>
            <span>${escapeHtml(doc.invoiceType || "Factura local")}</span>
            <span>${escapeHtml(docDisplayDate(doc.captureDate))}</span>
            <span>${doc.items.length} art.</span>
            <span><strong>${docMoney(doc.total, doc.currencyCode)}</strong></span>
            <span><b class="status ${statusClass(doc.status)}">${escapeHtml(doc.status)}</b></span>
            <span class="row-actions notes-actions">${actions.join("")}</span>
          </div>`;
        })
        .join("");

      view.innerHTML = `<div class="module-table-wrap"><div class="module-table" style="--columns:${columns.length}">
        <div class="module-table-row module-table-head">${columns.map((c) => `<span>${escapeHtml(c)}</span>`).join("")}</div>
        ${body}
      </div>${
        visible.length
          ? ""
          : `<p class="module-empty-state">Aun no hay ${isPurchase ? "recepciones" : "facturas"} registradas. Haz clic en el boton superior para capturar el primer documento.</p>`
      }</div>`;
    };

    const load = async () => {
      view.innerHTML = '<p class="module-empty-state">Cargando documentos...</p>';
      try {
        // Preload catalogs needed by the form (products, suppliers/clients, units)
        await Promise.all(
          [
            ["inventarios", "productos"],
            ["inventarios", "unidades"],
            isPurchase ? ["compras", "proveedores"] : ["ventas", "clientes"],
          ].map(async ([m, v]) => {
            try {
              const ds = await window.gestionUserDb.getDataset(m, v, activeCompanyId());
              if (ds.initialized && Array.isArray(ds.rows)) {
                localStorage.setItem(rowsStorageKey(m, v), JSON.stringify(ds.rows));
              }
            } catch {
              // fallback to local cache
            }
          })
        );
        const data = await window.gestionUserDb.listDocuments({ kind: docKind, limit: 500 }, activeCompanyId());
        docs = data.documents || [];
        summary = data.summary || {};
        drawMetrics();
        drawTable();
      } catch (error) {
        view.innerHTML = `<p class="module-empty-state">${escapeHtml(error.message)}</p>`;
      }
    };

    searchBox.addEventListener("input", drawTable);
    typeFilter?.addEventListener("change", drawTable);
    statusFilter.addEventListener("change", drawTable);

    view.addEventListener("click", async (event) => {
      const btn = event.target.closest("[data-doc-action]");
      if (!btn) return;
      const id = Number(btn.dataset.id);
      const action = btn.dataset.docAction;
      if (action === "view") {
        const doc = docs.find((d) => d.id === id);
        if (doc) showDocumentPreview(doc);
      } else if (action === "edit") {
        const doc = docs.find((d) => d.id === id);
        if (doc) openDocumentForm(docKind, doc, () => load());
      } else if (action === "delete") {
        const doc = docs.find((d) => d.id === id);
        if (!doc) return;
        if (!window.confirm(`¿Eliminar ${doc.docNumber}? Se revertira su movimiento en el Kardex.`)) return;
        btn.disabled = true;
        try {
          await window.gestionUserDb.deleteDocument(id, activeCompanyId());
          showToast(`Documento ${doc.docNumber} eliminado.`);
          load();
        } catch (error) {
          showToast(error.message, true);
          btn.disabled = false;
        }
      }
    });

    load();
  }

  window.CommercialDocumentsUI = {
    openDocumentForm,
    renderCommercialDocumentsView,
    showDocumentPreview,
  };
})();
