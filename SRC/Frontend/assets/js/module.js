const modules = window.TEXTILES_MODULES || {};
const reports = window.TEXTILES_REPORTS || [];
const guides = window.TEXTILES_GUIDES || [];
const params = new URLSearchParams(window.location.search);
const requestedModule = params.get("modulo") || "compras";
const redirects = { administrador: "./admin.html", actividad: "./bitacora.html", configuracion: "./configuracion.html" };
const moduleSessionUser = window.gestionUserDb.getCurrentUser() || {};

const STORAGE_PREFIX = "textiles-clean-v2";

(function purgeLegacyLocalStorage() {
  try {
    const keysToRemove = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key && key.startsWith("textiles-gh-")) {
        keysToRemove.push(key);
      }
    }
    keysToRemove.forEach((key) => localStorage.removeItem(key));
  } catch (error) {
    // Ignore storage access errors
  }
})();

function activeUser() {
  return window.gestionUserDb.getCurrentUser() || moduleSessionUser || {};
}

function activeCompanyId() {
  return Number(activeUser().companyId || 1);
}

function localizeBusinessText(value) {
  let text = String(value ?? "");
  if (activeUser().countryCode === "MX") {
    text = text.replaceAll("RTN", "RFC").replaceAll("HNL", "MXN").replaceAll("ISV", "IVA").replaceAll("SAR", "SAT");
    text = text.replace(/(^|\s)L\s(?=\d)/g, "$1$ ");
    text = text.replace(/lempiras/gi, "pesos mexicanos");
  }
  return text;
}

if (redirects[requestedModule]) window.location.replace(redirects[requestedModule]);

const currentKey = modules[requestedModule] ? requestedModule : "compras";
const currentModule = modules[currentKey];

function getModulePermissionConfig(modKey = currentKey) {
  const u = activeUser();
  if (u?.isGlobalAdmin || u?.role === "Administrador") {
    return {
      actions: [true, true, true, true],
      views: Object.keys(modules[modKey]?.views || {}),
    };
  }
  const modPerm = u?.permissions?.[modKey];
  if (modPerm && Array.isArray(modPerm.actions)) {
    const allViews = Object.keys(modules[modKey]?.views || {});
    const allowedViews = Array.isArray(modPerm.views)
      ? modPerm.views.filter((v) => allViews.includes(v))
      : allViews;
    return {
      actions: [
        Boolean(modPerm.actions[0]),
        Boolean(modPerm.actions[1]),
        Boolean(modPerm.actions[2]),
        Boolean(modPerm.actions[3]),
      ],
      views: allowedViews,
    };
  }
  return {
    actions: [true, true, true, false],
    views: Object.keys(modules[modKey]?.views || {}),
  };
}

const currentPermConfig = getModulePermissionConfig(currentKey);
const requestedView = params.get("vista");
const resolvedDefaultView = currentPermConfig.views.includes(currentModule.defaultView)
  ? currentModule.defaultView
  : currentPermConfig.views[0] || currentModule.defaultView;
const currentViewKey =
  currentModule.views[requestedView] && currentPermConfig.views.includes(requestedView)
    ? requestedView
    : resolvedDefaultView;
const currentView = currentModule.views[currentViewKey];
const storageKey = rowsStorageKey(currentKey, currentViewKey);
const metricsContainer = document.querySelector("#module-metrics");
const tabs = document.querySelector("#module-tabs");
const toolbar = document.querySelector("#module-toolbar");
const searchInput = document.querySelector("#module-search");
const filterControl = document.querySelector(".module-filter");
const filterInput = document.querySelector("#module-filter");
const view = document.querySelector("#module-view");
const actionButton = document.querySelector("#module-primary-action");
const dialog = document.querySelector("#module-dialog");
const form = document.querySelector("#module-form");
const formFields = document.querySelector("#module-form-fields");
const formError = document.querySelector("#module-form-error");
const toast = document.querySelector("#module-toast");

function rowsWithSerialPlaceholder(datasetRows, viewDefinition = currentView) {
  if (!viewDefinition.columns) return datasetRows;
  const expectedDataColumns = viewDefinition.columns.length;
  return datasetRows.map((row) => (row.length >= expectedDataColumns ? row : [...row, "Asignando..."]));
}

let rows = rowsWithSerialPlaceholder(loadRows(currentKey, currentViewKey, currentView.rows || []));
let editIndex = null;
let posCart = [];
let posClient = "Publico general";
let posPayment = "Efectivo";
let posTaxName = activeUser().countryCode === "MX" ? "IVA" : "ISV";
let posTaxRate = Number(activeUser().taxRate ?? (activeUser().countryCode === "MX" ? 16 : 15));

function rowsStorageKey(moduleKey, viewKey) {
  return `${STORAGE_PREFIX}-c${activeCompanyId()}-${moduleKey}-${viewKey}-rows`;
}

function normalizeDatasetRows(moduleKey, viewKey, datasetRows) {
  if (!Array.isArray(datasetRows)) return [];
  if (moduleKey === "inventarios" && viewKey === "productos") {
    return datasetRows.map((row) => {
      if (!Array.isArray(row)) return row;
      if (row.length === 13) {
        return [row[0], row[1], row[3], row[5], row[7], row[7], row[7], row[11], row[12]];
      }
      // Legacy 7/8-col format: [code, name, cat, unit, stock, unitPrice, status, (serial)]
      if ((row.length === 7 || row.length === 8) && /^(activo|inactivo|bajo minimo)/i.test(String(row[6] || ""))) {
        const price = row[5] || "L 0";
        const base = [row[0], row[1], row[2], row[3], price, price, price, row[6]];
        if (row.length === 8) base.push(row[7]);
        return base;
      }
      return row;
    });
  }
  return datasetRows;
}

function loadRows(moduleKey, viewKey, defaults = []) {
  try {
    const saved = JSON.parse(localStorage.getItem(rowsStorageKey(moduleKey, viewKey)));
    if (Array.isArray(saved)) {
      return normalizeDatasetRows(moduleKey, viewKey, saved);
    }
  } catch (error) {
    // Fallback a filas base de la vista
  }
  return normalizeDatasetRows(
    moduleKey,
    viewKey,
    defaults.map((row) => row.map((cell) => localizeBusinessText(cell)))
  );
}

// Guarda un cambio de una fila. Funciona igual con o sin internet: el cambio entra a la bandeja de
// pendientes del equipo y se envia al servidor en cuanto hay conexion (ver offline-sync.js).
async function commitRowChange({ type, index, values }) {
  const offline = window.gestionOffline;
  const existing = index === null || index === undefined ? null : rows[index];
  const serial = existing ? String(existing.at(-1) || "") : "";
  const label = String(values?.[currentView.autoNumber?.index ?? 0] || existing?.[currentView.autoNumber?.index ?? 0] || "");
  const base = { companyId: activeCompanyId(), moduleKey: currentKey, viewKey: currentViewKey, label };

  if (!offline || (existing && !/^(SER-|PEND-)/.test(serial))) {
    // Registro antiguo sin folio de serie: se usa el guardado completo de la tabla.
    if (type === "add") rows.unshift([...values, "Asignando..."]);
    else if (type === "update") rows[index] = [...values, serial];
    else rows.splice(index, 1);
    refreshDataView();
    await saveRows();
    return { synced: true };
  }

  let item = null;
  if (type === "add") {
    item = offline.queueDatasetOp({ ...base, type: "add", row: values });
    rows.unshift([...values, item.tempSerial]);
  } else if (serial.startsWith("PEND-")) {
    // Aun no llega al servidor: se ajusta directamente en la bandeja.
    if (type === "update") {
      offline.amendPendingAdd(serial, values);
      rows[index] = [...values, serial];
    } else {
      offline.removePendingAdd(serial);
      rows.splice(index, 1);
    }
  } else if (type === "update") {
    item = offline.queueDatasetOp({ ...base, type: "update", target: serial, row: values });
    rows[index] = [...values, serial];
  } else {
    item = offline.queueDatasetOp({ ...base, type: "delete", target: serial });
    rows.splice(index, 1);
  }
  localStorage.setItem(storageKey, JSON.stringify(rows));
  refreshDataView();
  if (!item) {
    // Cambio sobre una fila que aun no se enviaba: se envia junto con ella.
    await offline.sync();
    return { synced: !offline.pending({ kind: "dataset" }).some((entry) => entry.tempSerial === serial) };
  }
  await offline.sync();
  const stillPending = offline.pending({ kind: "dataset" }).some((entry) => entry.id === item.id);
  return { synced: !stillPending };
}

function savedMessage(result, onlineText) {
  return result.synced ? onlineText : "Guardado en este equipo. Se enviara automaticamente cuando vuelva el internet.";
}

async function saveRows() {
  localStorage.setItem(storageKey, JSON.stringify(rows));
  try {
    const saved = await window.gestionUserDb.saveDataset(currentKey, currentViewKey, rows, activeCompanyId());
    rows = rowsWithSerialPlaceholder(normalizeDatasetRows(currentKey, currentViewKey, saved.rows));
    localStorage.setItem(storageKey, JSON.stringify(rows));
    refreshDataView();
  } catch (error) {
    showToast(`${error.message} Los cambios quedaron guardados localmente.`, true);
  }
}

async function syncDataset() {
  try {
    const dataset = await window.gestionUserDb.getDataset(currentKey, currentViewKey, activeCompanyId());
    if (dataset.initialized && Array.isArray(dataset.rows) && dataset.rows.length > 0) {
      const withPending = window.gestionOffline
        ? window.gestionOffline.overlayPending(dataset.rows, activeCompanyId(), currentKey, currentViewKey)
        : dataset.rows;
      rows = rowsWithSerialPlaceholder(normalizeDatasetRows(currentKey, currentViewKey, withPending));
      if (rows.some((row) => row.at(-1) === "Asignando...")) {
        const saved = await window.gestionUserDb.saveDataset(currentKey, currentViewKey, rows, activeCompanyId());
        rows = rowsWithSerialPlaceholder(normalizeDatasetRows(currentKey, currentViewKey, saved.rows));
      }
    } else if (currentKey === "inventarios" && currentViewKey === "almacenes" && Array.isArray(currentView.rows) && currentView.rows.length) {
      const defaults = currentView.rows.map((r) => [...r.map((cell) => localizeBusinessText(cell)), "Asignando..."]);
      try {
        const saved = await window.gestionUserDb.saveDataset(currentKey, currentViewKey, defaults, activeCompanyId());
        rows = rowsWithSerialPlaceholder(saved.rows);
      } catch {
        rows = rowsWithSerialPlaceholder(defaults);
      }
    } else {
      rows = window.gestionOffline ? window.gestionOffline.overlayPending([], activeCompanyId(), currentKey, currentViewKey) : [];
    }
    localStorage.setItem(storageKey, JSON.stringify(rows));

    const extraPreloads = [];
    if (currentKey === "inventarios" && currentViewKey === "productos") {
      extraPreloads.push(["inventarios", "categorias"], ["inventarios", "unidades"], ["inventarios", "kardex"]);
    }
    if (typeof currentView.metrics === "string") {
      metricDependencies(currentView.metrics).forEach(([m, v]) => {
        if (m !== currentKey || v !== currentViewKey) extraPreloads.push([m, v]);
      });
    }
    if (extraPreloads.length) {
      await Promise.all(
        extraPreloads.map(async ([moduleKey, viewKey]) => {
          try {
            const related = await window.gestionUserDb.getDataset(moduleKey, viewKey, activeCompanyId());
            const cleanRelated =
              related.initialized && Array.isArray(related.rows)
                ? normalizeDatasetRows(moduleKey, viewKey, related.rows)
                : [];
            localStorage.setItem(rowsStorageKey(moduleKey, viewKey), JSON.stringify(cleanRelated));
          } catch (error) {
            // Conserva copia local en caso de error de red puntual.
          }
        })
      );
    }
    renderMetrics();
    if (Array.isArray(currentView.columns)) {
      renderFilterOptions();
      renderTable();
    }
  } catch (error) {
    showToast(
      error.isNetworkError
        ? "Sin internet: se muestra la ultima copia guardada en este equipo. Puedes seguir trabajando."
        : `${error.message} Se muestran los datos disponibles en este navegador.`,
      !error.isNetworkError
    );
  }
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function showToast(message, isError = false) {
  if (!toast) return;
  toast.textContent = message;
  toast.classList.toggle("error", Boolean(isError));
  toast.hidden = false;
  window.clearTimeout(showToast.timeout);
  showToast.timeout = window.setTimeout(() => {
    toast.hidden = true;
  }, 3200);
}

function navigate(moduleKey, viewKey) {
  window.location.href = `./modulo.html?modulo=${encodeURIComponent(moduleKey)}&vista=${encodeURIComponent(viewKey)}`;
}

function renderTabs() {
  const perm = getModulePermissionConfig(currentKey);
  const entries = Object.entries(currentModule.views).filter(([key]) => perm.views.includes(key));
  tabs.hidden = entries.length < 2;
  tabs.innerHTML = entries
    .map(
      ([key, section]) =>
        `<a href="./modulo.html?modulo=${escapeHtml(currentKey)}&vista=${escapeHtml(key)}"${
          key === currentViewKey ? ' class="active" aria-current="page"' : ""
        }>${escapeHtml(section.label)}</a>`
    )
    .join("");
}

function numericValue(value) {
  const normalized = String(value ?? "").replace(/[^\d,.-]/g, "").replaceAll(",", "");
  return Number.parseFloat(normalized) || 0;
}

function purchaseRows(viewKey) {
  if (currentKey === "compras" && viewKey === currentViewKey) return rows;
  const viewDefinition = modules.compras?.views?.[viewKey];
  return loadRows("compras", viewKey, viewDefinition?.rows || []);
}

function moduleRows(moduleKey, viewKey) {
  if (currentKey === moduleKey && viewKey === currentViewKey) return rows;
  const viewDefinition = modules[moduleKey]?.views?.[viewKey];
  return loadRows(moduleKey, viewKey, viewDefinition?.rows || []);
}

function metricDependencies(metricType) {
  const dependencies = {
    "purchase-suppliers": [["compras", "proveedores"], ["compras", "pagos"]],
    "purchase-payables": [["compras", "pagos"]],
    "sales-clients": [["ventas", "clientes"], ["ventas", "cobranza"]],
    "sales-invoices": [["ventas", "clientes"], ["ventas", "pedidos"], ["ventas", "facturas"]],
    "sales-receivables": [["ventas", "cobranza"]],
    "inventory-products": [["inventarios", "productos"], ["inventarios", "almacenes"], ["inventarios", "kardex"]],
    "accounting-summary": [["contabilidad", "bancos"], ["contabilidad", "movimientos"], ["ventas", "cobranza"], ["compras", "pagos"]],
    "cost-analysis": [["costos", "hojas"], ["costos", "margenes"], ["inventarios", "productos"]],
    "global-reports": [["ventas", "facturas"], ["inventarios", "productos"], ["inventarios", "kardex"], ["compras", "recepciones"], ["contabilidad", "movimientos"]],
  };
  return dependencies[metricType] || [];
}

function currency(value, decimals = 0) {
  const u = activeUser();
  return `${u.currencySymbol || "L"} ${Number(value || 0).toLocaleString(u.locale || "es-HN", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}`;
}

function totalAt(data, index) {
  return data.reduce((sum, row) => sum + numericValue(row[index]), 0);
}

function operationalMetrics(metricType) {
  if (metricType === "inventory-products") {
    const products = moduleRows("inventarios", "productos");
    const warehouses = moduleRows("inventarios", "almacenes").filter((row) => /activo/i.test(row[6]));
    const kardex = moduleRows("inventarios", "kardex");
    const active = products.filter((row) => /activo/i.test(row[7] || row[6]));
    const lowStock = products.filter((row) => /bajo minimo/i.test(row[7] || row[6]));
    const categories = new Set(active.map((row) => row[2]).filter(Boolean)).size;
    return [
      ["Productos activos", String(active.length), `${categories} categorias / materiales`],
      ["Almacenes activos", String(warehouses.length || 3), "Recepcion, Produccion y General"],
      ["Movimientos Kardex", String(kardex.length), "Existencias consultables en Kardex"],
      ["Bajo minimo", String(lowStock.length), "Requieren abastecimiento"],
    ];
  }

  if (metricType === "accounting-summary") {
    const bankRows = moduleRows("contabilidad", "bancos");
    const journalRows = moduleRows("contabilidad", "movimientos");
    const receivables = moduleRows("ventas", "cobranza").filter((row) => !/pagado/i.test(row[6]));
    const payables = moduleRows("compras", "pagos").filter((row) => !/pagado/i.test(row[6]));
    const reconciled = bankRows.filter((row) => /conciliado/i.test(row[6]));
    const balance = totalAt(bankRows, 5);
    return [
      ["Saldo en bancos", currency(balance), `${reconciled.length} de ${bankRows.length} movimientos conciliados`],
      ["Cuentas por cobrar", currency(totalAt(receivables, 4)), `${receivables.length} facturas abiertas`],
      ["Cuentas por pagar", currency(totalAt(payables, 4)), `${payables.length} documentos pendientes`],
      ["Polizas contables", String(journalRows.length), "Movimientos registrados en el diario"],
    ];
  }

  if (metricType === "cost-analysis") {
    const sheets = moduleRows("costos", "hojas");
    const marginsList = moduleRows("costos", "margenes");
    const avgCost = sheets.length ? totalAt(sheets, 5) / sheets.length : 0;
    const avgTargetMargin = marginsList.length ? totalAt(marginsList, 2) / marginsList.length : 0;
    return [
      ["Hojas de costo", String(sheets.length), "Lotes textiles costeados"],
      ["Costo unitario prom.", currency(avgCost, 2), `Sobre ${sheets.length} hojas registradas`],
      ["Politicas de margen", String(marginsList.length), "Categorias configuradas"],
      ["Margen objetivo prom.", `${avgTargetMargin.toFixed(1)}%`, "Meta comercial configurada"],
    ];
  }

  if (metricType === "global-reports") {
    const invoices = moduleRows("ventas", "facturas");
    const products = moduleRows("inventarios", "productos");
    const receipts = moduleRows("compras", "recepciones");
    return [
      ["Reportes disponibles", String(reports.length), "Ver en pantalla o descargar CSV"],
      ["Facturas emitidas", String(invoices.length), "En Ventas"],
      ["Telas en catalogo", String(products.length), "En Inventarios"],
      ["Recepciones de compra", String(receipts.length), "En Compras"],
    ];
  }
  return [];
}

function salesMetrics(metricType) {
  const clients = moduleRows("ventas", "clientes");
  const orders = moduleRows("ventas", "pedidos");
  const invoices = moduleRows("ventas", "facturas");
  const receivables = moduleRows("ventas", "cobranza");
  const activeClients = clients.filter((row) => /activo/i.test(row[6]));
  const openInvoices = invoices.filter((row) => !/pagada|anulada/i.test(row[5]));
  const pendingOrders = orders.filter((row) => !/entregado|cancelado/i.test(row[7]));
  const openReceivables = receivables.filter((row) => !/pagado/i.test(row[6]));
  const dueSoon = openReceivables.filter((row) => /por vencer|parcial/i.test(row[6]));
  const overdue = openReceivables.filter((row) => /vencido/i.test(row[6]));
  const total = (data, index) => data.reduce((sum, row) => sum + numericValue(row[index]), 0);
  const fmtCurrency = (value) => currency(Math.round(value), 0);
  const invoiceSales = total(invoices.filter((row) => !/anulada/i.test(row[5])), 4);
  const authorizedCredit = total(clients, 4);
  const usedCredit = total(clients, 5);
  const portfolio = total(openReceivables, 4);
  const healthyPortfolio = total(openReceivables.filter((row) => !/vencido/i.test(row[6])), 4);

  if (metricType === "sales-clients") {
    return [
      ["Clientes activos", String(activeClients.length), `${clients.length} clientes registrados`],
      ["Credito autorizado", fmtCurrency(authorizedCredit), `${authorizedCredit ? Math.round((usedCredit / authorizedCredit) * 100) : 0}% utilizado`],
      ["Cartera al dia", `${portfolio ? Math.round((healthyPortfolio / portfolio) * 100) : 100}%`, `${overdue.length} documentos vencidos`],
      ["Retencion", `${clients.length ? Math.round((activeClients.length / clients.length) * 100) : 0}%`, "Clientes activos del total registrado"],
    ];
  }
  if (metricType === "sales-invoices") {
    return [
      ["Ventas registradas", fmtCurrency(invoiceSales), `${invoices.length} facturas emitidas`],
      ["Facturas abiertas", String(openInvoices.length), `${fmtCurrency(total(openInvoices, 4))} por cobrar`],
      ["Pedidos por facturar", String(pendingOrders.length), `${fmtCurrency(total(pendingOrders, 6))} en pedidos abiertos`],
      ["Ticket promedio", fmtCurrency(invoices.length ? invoiceSales / invoices.length : 0), `${activeClients.length} clientes activos`],
    ];
  }
  if (metricType === "sales-receivables") {
    return [
      ["Cartera total", fmtCurrency(portfolio), `${openReceivables.length} facturas abiertas`],
      ["Por vencer", fmtCurrency(total(dueSoon, 4)), `${dueSoon.length} documentos vigentes o parciales`],
      ["Vencido", fmtCurrency(total(overdue, 4)), `${new Set(overdue.map((row) => row[1])).size} clientes`],
      ["Saldo promedio", fmtCurrency(openReceivables.length ? portfolio / openReceivables.length : 0), "Por factura abierta"],
    ];
  }
  return [];
}

function purchaseMetrics(metricType) {
  const suppliers = purchaseRows("proveedores");
  const payables = purchaseRows("pagos");
  const activeSuppliers = suppliers.filter((row) => String(row[6]).toLowerCase() === "activo");
  const fmtCurrency = (value) => currency(Math.round(value), 0);

  if (metricType === "purchase-suppliers") {
    return [
      ["Proveedores activos", String(activeSuppliers.length), `${suppliers.length} proveedores registrados`],
      ["Credito autorizado", fmtCurrency(suppliers.reduce((total, row) => total + numericValue(row[4]), 0)), `${suppliers.filter((row) => numericValue(row[4]) > 0).length} lineas autorizadas`],
      ["Con saldo abierto", String(new Set(payables.filter((row) => !/pagado/i.test(row[6]) && numericValue(row[4]) > 0).map((row) => row[1])).size), "Proveedores con saldo por pagar"],
      ["Saldo acumulado", fmtCurrency(payables.filter((row) => !/pagado/i.test(row[6])).reduce((total, row) => total + numericValue(row[4]), 0)), "En cuentas por pagar abiertas"],
    ];
  }
  if (metricType === "purchase-payables") {
    const openPayables = payables.filter((row) => !/pagado/i.test(row[6]));
    const overdue = openPayables.filter((row) => /vencido/i.test(row[6]));
    const partial = openPayables.filter((row) => /parcial/i.test(row[6]));
    return [
      ["Saldo total", fmtCurrency(openPayables.reduce((total, row) => total + numericValue(row[4]), 0)), `${openPayables.length} documentos abiertos`],
      ["Por vencer", fmtCurrency(openPayables.filter((row) => /por vencer/i.test(row[6])).reduce((total, row) => total + numericValue(row[4]), 0)), "Segun documentos registrados"],
      ["Pagos parciales", fmtCurrency(partial.reduce((total, row) => total + numericValue(row[4]), 0)), `${partial.length} documentos con abonos`],
      ["Vencido", fmtCurrency(overdue.reduce((total, row) => total + numericValue(row[4]), 0)), `${overdue.length} documentos requieren atencion`],
    ];
  }
  return [];
}

function renderMetrics() {
  const dynamicMetrics = currentKey === "ventas" ? salesMetrics : currentKey === "compras" ? purchaseMetrics : operationalMetrics;
  let metrics = typeof currentView.metrics === "string" ? dynamicMetrics(currentView.metrics) : currentView.metrics || [];
  if (Array.isArray(currentView.metrics)) {
    metrics = currentView.metrics.map(([label, value, detail]) => [
      localizeBusinessText(label),
      localizeBusinessText(value),
      localizeBusinessText(detail),
    ]);
  }
  metricsContainer.innerHTML = metrics
    .map(
      ([label, value, detail]) =>
        `<article><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong><small>${escapeHtml(detail)}</small></article>`
    )
    .join("");
  metricsContainer.hidden = metrics.length === 0;
}

function statusClass(value) {
  const normalized = String(value).toLowerCase();
  if (/activo|activa|aprobada|recibida|pagada|registrado|conciliado|validada|liberado|aplicada|acreditada|completado|recomendada|vigente/.test(normalized)) return "complete";
  if (/transito|preparacion|enviada|parcial|revision|proceso|alternativa|temporal|listo/.test(normalized)) return "processing";
  return "pending";
}

function renderActions(index) {
  const perm = getModulePermissionConfig(currentKey);
  const canEdit = perm.actions[2];
  const canDelete = perm.actions[3];
  const actions = [];
  if (currentView.workflow && canEdit) {
    actions.push(
      `<button class="module-workflow-action" type="button" data-action="workflow" title="${escapeHtml(currentView.workflow.label)}">${escapeHtml(currentView.workflow.label)}</button>`
    );
  }
  if (currentView.fields) {
    if (canEdit) {
      actions.push('<button type="button" data-action="edit" title="Editar" aria-label="Editar"><img src="./assets/icons/inventory-edit.svg" alt="" /></button>');
    }
    if (canDelete) {
      actions.push('<button type="button" data-action="delete" title="Eliminar" aria-label="Eliminar"><img src="./assets/icons/inventory-delete.svg" alt="" /></button>');
    }
  }
  return `<span class="row-actions" data-index="${index}">${actions.join("")}</span>`;
}

function filteredRows() {
  const term = searchInput.value.trim().toLowerCase();
  const status = filterInput.value;
  const statusIndex = Number.isInteger(currentView.statusIndex) ? currentView.statusIndex : -1;
  const category = document.querySelector("#inventory-category-filter")?.value || "";
  return rows
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => {
      return (
        row.join(" ").toLowerCase().includes(term) &&
        (!status || row[statusIndex] === status) &&
        (!category || row[2] === category)
      );
    });
}

function renderTable() {
  const statusIndex = Number.isInteger(currentView.statusIndex) ? currentView.statusIndex : -1;
  const visibleRows = filteredRows();
  const displayColumns = [...currentView.columns];
  const hasActionsColumn = displayColumns.at(-1) === "Acciones";
  if (hasActionsColumn) {
    displayColumns.splice(-1, 0, "No. de serie");
  } else {
    displayColumns.push("No. de serie");
  }
  const expectedDataCells = hasActionsColumn ? displayColumns.length - 1 : displayColumns.length;

  const body = visibleRows
    .map(({ row, index }) => {
      const alignedRow = row.slice(0, expectedDataCells);
      while (alignedRow.length < expectedDataCells) {
        alignedRow.push(alignedRow.length === expectedDataCells - 1 ? "Asignando..." : "-");
      }
      const serialIndex = alignedRow.length - 1;
      const cells = alignedRow
        .map((cell, cellIndex) => {
          const renderedText = escapeHtml(localizeBusinessText(cell));
          if (cellIndex === statusIndex) {
            return `<span><b class="status ${statusClass(cell)}">${renderedText}</b></span>`;
          }
          if (cellIndex === serialIndex && /^SER-/.test(String(cell))) {
            return `<span class="serial-cell"><code>${renderedText}</code></span>`;
          }
          if (cellIndex === serialIndex && /^PEND-/.test(String(cell))) {
            return '<span class="serial-cell"><b class="status pending-sync" title="Se enviara al servidor cuando haya internet">Sin enviar</b></span>';
          }
          return `<span>${renderedText}</span>`;
        })
        .join("");
      return `<div class="module-table-row" data-row-index="${index}">${cells}${hasActionsColumn ? renderActions(index) : ""}</div>`;
    })
    .join("");

  view.innerHTML = `<div class="module-table-wrap"><div class="module-table" style="--columns:${displayColumns.length}">
    <div class="module-table-row module-table-head">${displayColumns
      .map((column) => `<span>${escapeHtml(localizeBusinessText(column))}</span>`)
      .join("")}</div>${body}</div>
    ${visibleRows.length ? "" : '<p class="module-empty-state">Aun no hay registros en esta vista. Usa el boton superior para agregar el primero.</p>'}</div>`;
}

function renderFilterOptions() {
  const statusIndex = Number.isInteger(currentView.statusIndex) ? currentView.statusIndex : -1;
  filterControl.hidden = statusIndex < 0;
  if (statusIndex >= 0) {
    const currentSelection = filterInput.value;
    const statuses = [...new Set(rows.map((row) => row[statusIndex]).filter(Boolean))];
    filterInput.innerHTML =
      '<option value="">Todos</option>' +
      statuses
        .map((status) => `<option value="${escapeHtml(status)}"${status === currentSelection ? " selected" : ""}>${escapeHtml(status)}</option>`)
        .join("");
  }
  if (currentKey === "inventarios" && currentViewKey === "productos") {
    const categories = [...new Set(rows.map((row) => row[2]).filter(Boolean))];
    let categorySelect = document.querySelector("#inventory-category-filter");
    if (!categorySelect) {
      filterControl.insertAdjacentHTML(
        "afterend",
        `<label class="module-filter"><span>Categoria</span><select id="inventory-category-filter"><option value="">Todas</option></select></label><a class="secondary-action" href="./modulo.html?modulo=inventarios&vista=kardex">Ver existencias en Kardex</a><a class="secondary-action" href="./registrar-ingreso.html">+ Costear lote</a><button class="secondary-action inventory-export" id="inventory-export" type="button">Exportar a Excel</button>`
      );
      categorySelect = document.querySelector("#inventory-category-filter");
      categorySelect.addEventListener("change", renderTable);
      document.querySelector("#inventory-export").addEventListener("click", exportInventory);
    }
    const previousCat = categorySelect.value;
    categorySelect.innerHTML =
      '<option value="">Todas</option>' +
      categories
        .map((category) => `<option value="${escapeHtml(category)}"${category === previousCat ? " selected" : ""}>${escapeHtml(category)}</option>`)
        .join("");
  }
}

function refreshDataView() {
  renderFilterOptions();
  renderTable();
  renderMetrics();
}

function handleStoredRowsChange(event) {
  if (!event.key?.startsWith(`${STORAGE_PREFIX}-c${activeCompanyId()}-`) || event.newValue === null) return;

  if (event.key === storageKey) {
    try {
      const savedRows = JSON.parse(event.newValue);
      if (Array.isArray(savedRows)) rows = normalizeDatasetRows(currentKey, currentViewKey, savedRows);
    } catch (error) {
      return;
    }
    refreshDataView();
    return;
  }

  if (
    typeof currentView.metrics === "string" &&
    metricDependencies(currentView.metrics).some(([moduleKey]) => event.key.startsWith(`${STORAGE_PREFIX}-c${activeCompanyId()}-${moduleKey}-`))
  ) {
    renderMetrics();
  }
}

const REPORT_SOURCES = [
  ["ventas", "facturas"],
  ["inventarios", "productos"],
  ["inventarios", "kardex"],
  ["compras", "recepciones"],
  ["costos", "hojas"],
  ["ventas", "cobranza"],
  ["contabilidad", "movimientos"],
];

function renderReports() {
  toolbar.hidden = true;
  view.innerHTML = `<div class="report-grid">${reports
    .map(
      ([title, description], index) =>
        `<article class="report-card"><h2>${escapeHtml(title)}</h2><p>${escapeHtml(description)}</p><div><small>${escapeHtml(
          activeUser().company || "Empresa activa"
        )}</small><span class="report-card-actions"><button type="button" class="report-screen-btn" data-report-view="${index}">Ver en pantalla</button><button type="button" data-report="${index}">Descargar CSV</button></span></div></article>`
    )
    .join("")}</div><section id="report-screen-viewer" class="report-screen-viewer" hidden></section>`;
}

async function openReportScreen(index = 0) {
  const viewer = document.querySelector("#report-screen-viewer");
  if (!viewer) return;
  const [targetModule, targetView] = REPORT_SOURCES[index] || ["ventas", "facturas"];
  const viewDef = modules[targetModule]?.views?.[targetView] || {};
  const title = reports[index]?.[0] || viewDef.label || "Reporte";

  viewer.hidden = false;
  viewer.innerHTML = `<div class="report-viewer-header"><div><h2>${escapeHtml(title)}</h2><p>Cargando datos de ${escapeHtml(
    activeUser().company || "la empresa activa"
  )}...</p></div></div>`;
  viewer.scrollIntoView({ behavior: "smooth", block: "start" });

  let datasetRows = moduleRows(targetModule, targetView);
  let extraSummaryHtml = "";
  try {
    const remote = await window.gestionUserDb.getDataset(targetModule, targetView, activeCompanyId());
    if (remote.initialized && Array.isArray(remote.rows)) {
      datasetRows = normalizeDatasetRows(targetModule, targetView, remote.rows);
      localStorage.setItem(rowsStorageKey(targetModule, targetView), JSON.stringify(datasetRows));
    }
    if (targetModule === "ventas" && targetView === "facturas") {
      const docRes = await window.gestionUserDb.listDocuments({ kind: "sales_invoice", limit: 500 }, activeCompanyId()).catch(() => null);
      if (docRes?.summary?.byType) {
        const byType = docRes.summary.byType;
        extraSummaryHtml = `<div class="report-viewer-kpis">
          <div><span>Factura local</span><strong>${currency(byType["Factura local"]?.total || 0, 2)}</strong><small>${byType["Factura local"]?.count || 0} facturas</small></div>
          <div><span>Transito interno</span><strong>${currency(byType["Factura de transito interno"]?.total || 0, 2)}</strong><small>${byType["Factura de transito interno"]?.count || 0} facturas</small></div>
          <div><span>Exportacion</span><strong>${currency(byType["Factura de exportacion"]?.total || 0, 2)}</strong><small>${byType["Factura de exportacion"]?.count || 0} facturas</small></div>
          <div><span>Total acumulado</span><strong>${currency(docRes.summary.grandTotal || 0, 2)}</strong><small>${docRes.summary.activeCount || 0} vigentes</small></div>
        </div>`;
      }
    } else if (targetModule === "compras" && targetView === "recepciones") {
      const docRes = await window.gestionUserDb.listDocuments({ kind: "purchase_receipt", limit: 500 }, activeCompanyId()).catch(() => null);
      if (docRes?.summary) {
        extraSummaryHtml = `<div class="report-viewer-kpis">
          <div><span>Entradas</span><strong>${docRes.summary.totalCount || 0}</strong><small>${docRes.summary.totalItems || 0} articulos</small></div>
          <div><span>Monto total</span><strong>${currency(docRes.summary.grandTotal || 0, 2)}</strong><small>Recepciones registradas</small></div>
          <div><span>Total Libras</span><strong>${Number(docRes.summary.totalLbs || 0).toLocaleString(activeUser().locale || "es-HN", { maximumFractionDigits: 3 })} lb</strong><small>Peso acumulado</small></div>
          <div><span>Total Kilos</span><strong>${Number(docRes.summary.totalKg || 0).toLocaleString(activeUser().locale || "es-HN", { maximumFractionDigits: 3 })} kg</strong><small>Peso acumulado</small></div>
        </div>`;
      }
    }
  } catch {
    // fallback a copia local
  }

  const headers = [...(viewDef.columns || ["Columna"])];
  if (headers.at(-1) === "Acciones") {
    headers.splice(-1, 0, "No. de serie");
    headers.pop();
  }

  const drawReportTable = (term = "") => {
    const q = term.trim().toLowerCase();
    const filtered = datasetRows.filter((r) => !q || r.join(" ").toLowerCase().includes(q));
    const tableBody = filtered.length
      ? filtered
          .map((row) => {
            const cells = headers.map((_, idx) => `<td>${escapeHtml(localizeBusinessText(row[idx] ?? "-"))}</td>`).join("");
            return `<tr>${cells}</tr>`;
          })
          .join("")
      : `<tr><td colspan="${headers.length}" class="report-empty-cell">No hay registros para mostrar en este reporte.</td></tr>`;
    const tbody = viewer.querySelector("#report-screen-tbody");
    if (tbody) tbody.innerHTML = tableBody;
    const countEl = viewer.querySelector("#report-screen-count");
    if (countEl) countEl.textContent = `${filtered.length} registro(s)`;
  };

  viewer.innerHTML = `
    <div class="report-viewer-header">
      <div>
        <h2>${escapeHtml(title)}</h2>
        <p>${escapeHtml(activeUser().company || "Empresa activa")} · <span id="report-screen-count">${datasetRows.length} registro(s)</span></p>
      </div>
      <div class="report-viewer-actions">
        <label class="search-control report-viewer-search">
          <img src="./assets/icons/inventory-search.svg" alt="" />
          <input id="report-screen-search" type="search" placeholder="Filtrar en pantalla..." />
        </label>
        <button type="button" class="secondary-action" id="report-screen-print">Imprimir</button>
        <button type="button" class="secondary-action" data-report="${index}">Descargar CSV</button>
        <button type="button" class="secondary-action" id="report-screen-close">Cerrar</button>
      </div>
    </div>
    ${extraSummaryHtml}
    <div class="report-screen-table-wrap">
      <table class="report-screen-table">
        <thead><tr>${headers.map((h) => `<th>${escapeHtml(localizeBusinessText(h))}</th>`).join("")}</tr></thead>
        <tbody id="report-screen-tbody"></tbody>
      </table>
    </div>`;

  drawReportTable("");
  viewer.querySelector("#report-screen-search")?.addEventListener("input", (e) => drawReportTable(e.target.value));
  viewer.querySelector("#report-screen-close")?.addEventListener("click", () => {
    viewer.hidden = true;
  });
  viewer.querySelector("#report-screen-print")?.addEventListener("click", () => window.print());
}

function guideHref(moduleKey, viewKey) {
  return moduleKey === "inventario.html"
    ? "./modulo.html?modulo=inventarios&vista=productos"
    : `./modulo.html?modulo=${encodeURIComponent(moduleKey)}&vista=${encodeURIComponent(viewKey)}`;
}

function renderGuides() {
  metricsContainer.hidden = true;
  toolbar.innerHTML = `<label class="search-control help-search" for="help-search"><img src="./assets/icons/inventory-search.svg" alt="" /><input id="help-search" type="search" placeholder="Buscar una guia, modulo o proceso textil..." /></label>`;
  const input = toolbar.querySelector("input");
  const draw = () => {
    const term = input.value.trim().toLowerCase();
    const matches = guides.filter((guide) => guide.join(" ").toLowerCase().includes(term));
    view.innerHTML = `<h2 class="module-section-title">Guias operativas por proceso</h2><div class="help-grid">${
      matches.length
        ? matches
            .map(
              ([title, description, route, moduleKey, viewKey]) =>
                `<a class="help-card" href="${guideHref(moduleKey, viewKey)}"><strong>${escapeHtml(title)}</strong><span>${escapeHtml(
                  description
                )}</span><small>${escapeHtml(route)} &gt;</small></a>`
            )
            .join("")
        : '<p class="module-empty-state">No se encontraron guias con ese criterio.</p>'
    }</div>`;
  };
  input.addEventListener("input", draw);
  draw();
}

function getPosProducts() {
  const inventoryRows = moduleRows("inventarios", "productos");
  if (!inventoryRows.length) return [];
  const unitLabel = (raw) => {
    const u = String(raw || "Metro").toLowerCase();
    if (u.startsWith("rollo")) return "rollo";
    if (u.startsWith("pieza")) return "pza";
    if (u.startsWith("libra")) return "lb";
    if (u.startsWith("kilo")) return "kg";
    if (u.startsWith("yarda")) return "yd";
    return "m";
  };
  return inventoryRows
    .filter((row) => {
      const isNew = row.length >= 9 && /^(activo|inactivo|bajo minimo)/i.test(String(row[7] || ""));
      return !/inactivo/i.test(String(isNew ? row[7] : row[6] || ""));
    })
    .map((row) => {
      const isNew = row.length >= 9 && /^(activo|inactivo|bajo minimo)/i.test(String(row[7] || ""));
      const priceVal = numericValue(isNew ? row[4] : row[5]);
      return {
        id: String(row[0] || "TELA-0001"),
        name: String(row[1] || "Tela comercial"),
        stock: isNew ? `Ver en Kardex (${row[3] || "Metro"})` : `${row[4] || "0"} ${String(row[3] || "m").toLowerCase()}`,
        price: Math.max(0.01, priceVal || 1),
        unit: unitLabel(row[3]),
      };
    });
}

function money(value) {
  const u = activeUser();
  return new Intl.NumberFormat(u.locale || "es-HN", {
    style: "currency",
    currency: u.currencyCode || "HNL",
    minimumFractionDigits: 2,
  }).format(value);
}

function renderPosProducts(products) {
  if (!products.length) {
    return '<p class="module-empty-state">Aun no hay telas registradas en Inventarios. Agrega productos en Inventarios &gt; Productos para vender en mostrador.</p>';
  }
  return products
    .map(
      (product) =>
        `<article class="pos-product-card"><span>${escapeHtml(product.id)}</span><h3>${escapeHtml(product.name)}</h3><small>Disponible: ${escapeHtml(
          product.stock
        )}</small><div><strong>${money(product.price)} / ${escapeHtml(product.unit)}</strong><button type="button" data-pos="add" data-id="${escapeHtml(
          product.id
        )}" aria-label="Agregar ${escapeHtml(product.name)}">+</button></div></article>`
    )
    .join("");
}

function renderPos() {
  toolbar.hidden = true;
  const availableProducts = getPosProducts();
  const clientRows = moduleRows("ventas", "clientes");
  const clientNames = ["Publico general", ...new Set(clientRows.map((row) => row[1]).filter(Boolean))];
  const subtotal = posCart.reduce((sum, item) => sum + item.price * item.quantity, 0);
  const taxRate = Number.isFinite(posTaxRate) ? Math.min(100, Math.max(0, posTaxRate)) : 0;
  const tax = subtotal * (taxRate / 100);
  const total = subtotal + tax;
  view.innerHTML = `<div class="pos-layout"><section class="pos-products">
    <div class="pos-section-heading"><div><h2>Catalogo de telas en mostrador</h2><p>Selecciona rollos o metros registrados en inventario para agregar a la venta.</p></div><label class="search-control pos-search"><img src="./assets/icons/inventory-search.svg" alt="" /><input id="pos-search" type="search" placeholder="Buscar tela o codigo..." /></label></div>
    <div class="pos-product-grid" id="pos-product-grid">${renderPosProducts(availableProducts)}</div></section>
    <aside class="pos-cart"><div class="pos-cart-heading"><div><h2>Venta de mostrador</h2><p>${escapeHtml(
      activeUser().company || "Sucursal Principal"
    )}</p></div><button type="button" data-pos="clear"${posCart.length ? "" : " disabled"}>Vaciar</button></div>
    <label class="pos-field"><span>Cliente</span><select id="pos-client-select">${clientNames
      .map((name) => `<option value="${escapeHtml(name)}"${name === posClient ? " selected" : ""}>${escapeHtml(name)}</option>`)
      .join("")}</select></label>
    <div class="pos-cart-items">${
      posCart.length
        ? posCart
            .map(
              (item) =>
                `<div class="pos-cart-row"><div><strong>${escapeHtml(item.name)}</strong><small>${money(item.price)} / ${escapeHtml(
                  item.unit
                )}</small></div><div class="pos-quantity"><button type="button" data-pos="decrease" data-id="${escapeHtml(
                  item.id
                )}" aria-label="Reducir cantidad">-</button><input class="pos-qty-input" type="number" min="0.001" step="any" value="${item.quantity}" data-pos-qty="${escapeHtml(
                  item.id
                )}" aria-label="Cantidad de ${escapeHtml(item.name)}" /><button type="button" data-pos="increase" data-id="${escapeHtml(
                  item.id
                )}" aria-label="Aumentar cantidad">+</button></div><strong>${money(item.price * item.quantity)}</strong></div>`
            )
            .join("")
        : '<div class="pos-empty"><strong>Sin telas en la orden</strong><span>Selecciona telas del catalogo izquierdo para iniciar el corte o venta.</span></div>'
    }</div>
    <div class="pos-summary"><div><span>Subtotal</span><strong>${money(subtotal)}</strong></div>
    <div class="pos-tax-editor"><label><span>Impuesto</span><input id="pos-tax-name" type="text" value="${escapeHtml(
      posTaxName
    )}" maxlength="30" placeholder="Impuesto" aria-label="Nombre del impuesto" /></label><label><span>Porcentaje</span><span class="pos-tax-rate"><input id="pos-tax-rate" type="number" value="${taxRate}" min="0" max="100" step="0.01" aria-label="Porcentaje del impuesto" /><b>%</b></span></label></div>
    <div><span id="pos-tax-label">${escapeHtml(posTaxName || "Impuesto")} ${taxRate}%</span><strong id="pos-tax-amount">${money(
      tax
    )}</strong></div><div class="pos-total"><span>Total</span><strong id="pos-total-amount">${money(total)}</strong></div></div>
    <label class="pos-field"><span>Forma de pago</span><select id="pos-payment-method">${["Efectivo", "Tarjeta", "Transferencia", "Credito autorizado"]
      .map((method) => `<option${method === posPayment ? " selected" : ""}>${method}</option>`)
      .join("")}</select></label>
    <button class="primary-action pos-complete" type="button" data-pos="complete"${
      posCart.length ? "" : " disabled"
    }>Cobrar y emitir factura</button></aside></div>`;

  const posSearch = document.querySelector("#pos-search");
  posSearch.addEventListener("input", () => {
    const term = posSearch.value.toLowerCase().trim();
    document.querySelector("#pos-product-grid").innerHTML = renderPosProducts(
      availableProducts.filter((product) => `${product.id} ${product.name}`.toLowerCase().includes(term))
    );
  });
  const taxNameInput = document.querySelector("#pos-tax-name");
  const taxRateInput = document.querySelector("#pos-tax-rate");
  const updateTax = () => {
    posTaxName = taxNameInput.value;
    const enteredRate = Number(taxRateInput.value);
    posTaxRate = Number.isFinite(enteredRate) ? Math.min(100, Math.max(0, enteredRate)) : 0;
    const updatedTax = subtotal * (posTaxRate / 100);
    document.querySelector("#pos-tax-label").textContent = `${posTaxName.trim() || "Impuesto"} ${posTaxRate}%`;
    document.querySelector("#pos-tax-amount").textContent = money(updatedTax);
    document.querySelector("#pos-total-amount").textContent = money(subtotal + updatedTax);
  };
  document.querySelector("#pos-client-select").addEventListener("change", (event) => {
    posClient = event.target.value;
  });
  document.querySelector("#pos-payment-method").addEventListener("change", (event) => {
    posPayment = event.target.value;
  });
  taxNameInput.addEventListener("input", updateTax);
  taxRateInput.addEventListener("input", updateTax);
}

async function handlePosAction(button) {
  const action = button.dataset.pos;
  const availableProducts = getPosProducts();
  const product = availableProducts.find((item) => item.id === button.dataset.id);
  const cartItem = posCart.find((item) => item.id === button.dataset.id);
  if (action === "add" && product) {
    cartItem ? (cartItem.quantity += 1) : posCart.push({ ...product, quantity: 1 });
  }
  if (action === "increase" && cartItem) cartItem.quantity = Math.round((cartItem.quantity + 1) * 1000) / 1000;
  if (action === "decrease" && cartItem) {
    cartItem.quantity = Math.round((cartItem.quantity - 1) * 1000) / 1000;
    if (cartItem.quantity <= 0) posCart = posCart.filter((item) => item.id !== cartItem.id);
  }
  if (action === "clear") posCart = [];
  if (action === "complete" && posCart.length) {
    const client = document.querySelector("#pos-client-select")?.value || "Publico general";
    const paymentMethod = document.querySelector("#pos-payment-method")?.value || "Efectivo";
    button.disabled = true;
    button.textContent = "Registrando venta...";
    try {
      // El servidor calcula precios y totales, descuenta inventario, registra el Kardex,
      // emite la factura y guarda la nota (corregible desde Ventas > Notas de Venta).
      const payload = {
        companyId: activeCompanyId(),
        client,
        paymentMethod,
        taxName: posTaxName.trim() || "Impuesto",
        taxRate: Number.isFinite(posTaxRate) ? posTaxRate : 0,
        items: posCart.map((item) => ({ code: item.id, quantity: item.quantity })),
      };
      const offline = window.gestionOffline;
      const queuedSales = offline ? offline.pending({ kind: "sale", companyId: activeCompanyId() }).length : 0;
      let note;
      if (offline && (!navigator.onLine || queuedSales)) {
        note = registerOfflineSale(payload);
      } else {
        try {
          note = await window.gestionUserDb.createSalesNote(payload, activeCompanyId());
        } catch (error) {
          if (!error.isNetworkError || !offline) throw error;
          note = registerOfflineSale(payload);
        }
      }
      if (note.status === "Pendiente") {
        posCart = [];
        posClient = "Publico general";
        posPayment = "Efectivo";
        window.SalesNotesUI.showTicketDialog(note, { title: "Venta guardada sin internet" });
        showToast(`Venta ${note.folio} guardada en este equipo. Se enviara sola cuando vuelva el internet.`);
        offline.sync();
        renderPos();
        return;
      }
      posCart = [];
      posClient = "Publico general";
      posPayment = "Efectivo";
      await refreshPosInventory();
      window.SalesNotesUI.showTicketDialog(note, { title: "Venta registrada" });
      const warning = note.stockWarnings?.length ? ` Atencion: existencia negativa en ${note.stockWarnings.join(", ")}.` : "";
      showToast(`Nota ${note.folio} y factura ${note.invoiceNumber} registradas.${warning}`, Boolean(warning));
    } catch (error) {
      showToast(error.message || "No se pudo registrar la venta.", true);
    }
  }
  renderPos();
}

// Venta sin internet: se guarda en la bandeja y se descuenta en la copia local del inventario.
// El servidor confirma precios, existencias, folio y factura al sincronizar.
function registerOfflineSale(payload) {
  const items = posCart.map((item) => ({
    code: item.id,
    name: item.name,
    unit: item.unit,
    quantity: item.quantity,
    price: item.price,
    subtotal: Math.round(item.price * item.quantity * 100) / 100,
  }));
  const subtotal = Math.round(items.reduce((sum, item) => sum + item.subtotal, 0) * 100) / 100;
  const taxAmount = Math.round(subtotal * (payload.taxRate / 100) * 100) / 100;
  const total = Math.round((subtotal + taxAmount) * 100) / 100;
  const queued = window.gestionOffline.queueSale(payload, { totalText: money(total), total, items });
  const productRows = applyPendingSalesToStock(moduleRows("inventarios", "productos"), [queued]);
  localStorage.setItem(rowsStorageKey("inventarios", "productos"), JSON.stringify(productRows));
  return {
    id: null,
    folio: queued.offlineRef,
    invoiceNumber: "Se asigna al conectarse",
    date: queued.payload.offlineDate,
    client: payload.client,
    paymentMethod: payload.paymentMethod,
    items,
    subtotal,
    taxName: payload.taxName,
    taxRate: payload.taxRate,
    taxAmount,
    total,
    status: "Pendiente",
    version: 1,
    createdBy: activeUser().username || "",
  };
}

function applyPendingSalesToStock(productRows, sales) {
  const result = productRows.map((row) => [...row]);
  sales.forEach((sale) => {
    (sale.payload?.items || []).forEach((item) => {
      const row = result.find((entry) => String(entry[0]) === item.code);
      if (row) row[4] = String(Math.round((numericValue(row[4]) - Number(item.quantity || 0)) * 1000) / 1000);
    });
  });
  return result;
}

async function refreshPosInventory() {
  try {
    const dataset = await window.gestionUserDb.getDataset("inventarios", "productos", activeCompanyId());
    let cleanRows = dataset.initialized && Array.isArray(dataset.rows) ? normalizeDatasetRows("inventarios", "productos", dataset.rows) : [];
    if (window.gestionOffline) {
      cleanRows = window.gestionOffline.overlayPending(cleanRows, activeCompanyId(), "inventarios", "productos");
      cleanRows = applyPendingSalesToStock(cleanRows, window.gestionOffline.pending({ kind: "sale", companyId: activeCompanyId() }));
    }
    localStorage.setItem(rowsStorageKey("inventarios", "productos"), JSON.stringify(cleanRows));
  } catch (error) {
    // Se conserva la copia local si falla la red.
  }
}

function handlePosQuantityChange(input) {
  const item = posCart.find((entry) => entry.id === input.dataset.posQty);
  if (!item) return;
  const quantity = Math.round(Number(input.value) * 1000) / 1000;
  if (!Number.isFinite(quantity) || quantity <= 0) {
    posCart = posCart.filter((entry) => entry.id !== item.id);
  } else {
    item.quantity = quantity;
  }
  renderPos();
}

function normalizeInputValue(value, type) {
  if (type === "number") return String(value ?? "").replace(/[^\d.]/g, "");
  if (type === "quantity") return String(value ?? "").replace(/[^\d.-]/g, "");
  if (type !== "date" || /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const months = {
    ene: "01",
    feb: "02",
    mar: "03",
    abr: "04",
    may: "05",
    jun: "06",
    jul: "07",
    ago: "08",
    sept: "09",
    sep: "09",
    oct: "10",
    nov: "11",
    dic: "12",
  };
  const match = String(value).toLowerCase().match(/(\d{1,2})\s+([a-z]+)\s+(\d{4})/);
  return match && months[match[2]] ? `${match[3]}-${months[match[2]]}-${match[1].padStart(2, "0")}` : "";
}

function getMergedCatalogOptions(catalogKey, defaults = []) {
  const catalogRows = moduleRows("inventarios", catalogKey);
  const custom = catalogRows
    .filter((r) => Array.isArray(r) && r[0] && r[2] !== "Inactivo")
    .map((r) => String(r[0]).trim())
    .filter(Boolean);
  return [...new Set([...defaults, ...custom])];
}

async function addQuickMaterial(materialName) {
  const clean = String(materialName || "").trim();
  if (!clean) return false;
  const current = moduleRows("inventarios", "categorias");
  const exists = current.some((r) => String(r[0] || "").trim().toLowerCase() === clean.toLowerCase());
  if (!exists) {
    const nextRows = [[clean, "Material agregado desde catalogo de productos.", "Activo", "", "Asignando..."], ...current];
    localStorage.setItem(rowsStorageKey("inventarios", "categorias"), JSON.stringify(nextRows));
    try {
      const saved = await window.gestionUserDb.saveDataset("inventarios", "categorias", nextRows, activeCompanyId());
      localStorage.setItem(rowsStorageKey("inventarios", "categorias"), JSON.stringify(saved.rows));
    } catch {
      // Se conserva localmente hasta sincronizar
    }
  }
  return true;
}

function buildForm(row = []) {
  formFields.innerHTML = currentView.fields
    .map(([label, type, option], index) => {
      const generatedValue = editIndex === null ? automaticFieldValue(index) : "";
      const rawCellValue = row[index] !== undefined ? localizeBusinessText(row[index]) : generatedValue;
      const value = normalizeInputValue(rawCellValue, type);
      if (type === "category-select") {
        const options = getMergedCatalogOptions("categorias", Array.isArray(option) ? option : window.TEXTILES_DEFAULT_CATEGORIES || []);
        if (value && !options.includes(value)) options.push(value);
        return `<div class="field field-with-adder">
          <label><span>${escapeHtml(localizeBusinessText(label))}</span>
            <select name="field-${index}" id="product-category-select" required>${options
              .map((item) => `<option value="${escapeHtml(item)}"${item === value ? " selected" : ""}>${escapeHtml(item)}</option>`)
              .join("")}</select>
          </label>
          <div class="inline-material-adder">
            <input type="text" id="new-material-input" placeholder="Nuevo material (ej. Popelina)" maxlength="80" />
            <button type="button" class="secondary-action" id="add-material-btn">+ Agregar</button>
          </div>
        </div>`;
      }
      if (type === "unit-select") {
        const options = getMergedCatalogOptions("unidades", Array.isArray(option) ? option : window.TEXTILES_DEFAULT_UNITS || []);
        if (value && !options.includes(value)) options.push(value);
        return `<label class="field"><span>${escapeHtml(localizeBusinessText(label))}</span><select name="field-${index}" required>${options
          .map((item) => `<option value="${escapeHtml(item)}"${item === value ? " selected" : ""}>${escapeHtml(item)}</option>`)
          .join("")}</select></label>`;
      }
      if (type === "select") {
        const localizedOptions = option.map((item) => localizeBusinessText(item));
        return `<label class="field"><span>${escapeHtml(localizeBusinessText(label))}</span><select name="field-${index}" required>${localizedOptions
          .map((item) => `<option value="${escapeHtml(item)}"${item === value ? " selected" : ""}>${escapeHtml(item)}</option>`)
          .join("")}</select></label>`;
      }
      const isAutomatic = currentView.autoNumber?.index === index || currentView.autoCorrelative?.index === index;
      const inputType = type === "quantity" ? "number" : type;
      const isClient = currentKey === "ventas" && /^cliente$/i.test(label);
      const list = isClient ? ' list="sales-client-list" autocomplete="off"' : "";
      return `<label class="field"><span>${escapeHtml(localizeBusinessText(label))}</span><input name="field-${index}" type="${escapeHtml(
        inputType
      )}" value="${escapeHtml(value)}"${type === "quantity" ? ' step="any"' : ""}${type === "number" ? ' step="0.01" min="0"' : ""} placeholder="${escapeHtml(
        localizeBusinessText(option)
      )}"${list}${isAutomatic ? ' readonly aria-readonly="true"' : ""} required /></label>`;
    })
    .join("");

  const addMatBtn = formFields.querySelector("#add-material-btn");
  const newMatInput = formFields.querySelector("#new-material-input");
  const catSelect = formFields.querySelector("#product-category-select");
  if (addMatBtn && newMatInput && catSelect) {
    addMatBtn.addEventListener("click", async () => {
      const material = newMatInput.value.trim();
      if (!material) {
        newMatInput.focus();
        return;
      }
      addMatBtn.disabled = true;
      await addQuickMaterial(material);
      const existingOpt = [...catSelect.options].find((o) => o.value.toLowerCase() === material.toLowerCase());
      if (existingOpt) {
        catSelect.value = existingOpt.value;
      } else {
        const opt = document.createElement("option");
        opt.value = material;
        opt.textContent = material;
        catSelect.appendChild(opt);
        catSelect.value = material;
      }
      newMatInput.value = "";
      addMatBtn.disabled = false;
      showToast(`Material "${material}" agregado a categorias.`);
    });
  }

  if (currentKey === "ventas" && currentView.fields.some(([label]) => /^cliente$/i.test(label))) {
    const clientNames = moduleRows("ventas", "clientes")
      .map((client) => client[1])
      .filter(Boolean);
    formFields.insertAdjacentHTML(
      "beforeend",
      `<datalist id="sales-client-list">${clientNames.map((name) => `<option value="${escapeHtml(name)}"></option>`).join("")}</datalist>`
    );
  }
}

function openForm(index = null) {
  if (!currentView.fields) return;
  if (index === null && currentView.maxRows && rows.length >= currentView.maxRows) {
    showToast(`Solo se permiten ${currentView.maxRows} almacenes (Recepcion, Produccion en proceso y General). Puedes editar los existentes.`, true);
    return;
  }
  editIndex = index;
  document.querySelector("#module-form-title").textContent = index === null ? currentView.action.replace("+ ", "") : "Editar registro";
  document.querySelector("#module-form-help").textContent = `Completa la informacion de ${currentView.label.toLowerCase()} para ${
    activeUser().company || "la empresa activa"
  }.`;
  formError.hidden = true;
  buildForm(index === null ? [] : rows[index]);
  dialog.showModal();
}

function closeForm() {
  dialog.close();
  form.reset();
  editIndex = null;
}

function formatFieldValue(value, type) {
  const u = activeUser();
  if (type === "quantity") return String(value).trim();
  if (type === "date") {
    return new Intl.DateTimeFormat(u.locale || "es-HN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })
      .format(new Date(`${value}T12:00:00Z`))
      .replace(".", "");
  }
  if (type === "number") {
    return `${u.currencySymbol || "L"} ${Number(value).toLocaleString(u.locale || "es-HN", {
      minimumFractionDigits: 0,
      maximumFractionDigits: 2,
    })}`;
  }
  return String(value).trim();
}

async function appendTargetRow(moduleKey, viewKey, row) {
  const targetView = modules[moduleKey].views[viewKey];
  let targetRows = loadRows(moduleKey, viewKey, targetView.rows || []);
  try {
    const dataset = await window.gestionUserDb.getDataset(moduleKey, viewKey, activeCompanyId());
    if (dataset.initialized && Array.isArray(dataset.rows)) {
      targetRows = normalizeDatasetRows(moduleKey, viewKey, dataset.rows);
    }
  } catch (error) {
    // Se conserva la copia sincronizada en caso de fallo de red temporal.
  }
  targetRows.unshift([...row, "Asignando..."]);
  localStorage.setItem(rowsStorageKey(moduleKey, viewKey), JSON.stringify(targetRows));
  const saved = await window.gestionUserDb.saveDataset(moduleKey, viewKey, targetRows, activeCompanyId());
  localStorage.setItem(rowsStorageKey(moduleKey, viewKey), JSON.stringify(saved.rows));
}

function renderAccountingHub() {
  toolbar.hidden = true;
  metricsContainer.hidden = true;
  const documents = [
    ["income-statement", "Estado de resultados", "Ingresos por venta de tela, costo de ventas, gastos operativos y utilidad neta."],
    ["balance-sheet", "Balance general", "Activos circulantes (inventario de rollos, bancos), pasivos y capital contable."],
    ["trial-balance", "Balanza de comprobacion", "Saldos iniciales, cargos, abonos y saldos finales por cuenta contable."],
    ["payroll-catalog", "Percepciones y deducciones", "Catalogo fiscal de conceptos y acumulados de nomina segun pais de la empresa."],
    ["sales-profit", "Ventas y utilidad por tela", "Metros/rollos vendidos, costo total, precio de venta, utilidad y margen comercial."],
    ["purchase-invoice", "Factura de importacion / compra", "Desglose de factura de proveedor textil, orden de trabajo, pesos e impuestos."],
  ];
  view.innerHTML = `<div class="accounting-document-grid">${documents
    .map(
      ([type, title, description]) => `
    <a class="accounting-document-card" href="./reportes-contables.html?tipo=${type}"><span>Documento contable</span><h2>${escapeHtml(
        title
      )}</h2><p>${escapeHtml(description)}</p><strong>Abrir documento &gt;</strong></a>`
    )
    .join("")}</div>`;
}

function sequentialNumber(definition, sourceRows = rows) {
  const year = new Date().getFullYear();
  const prefixes = [definition.prefix, ...(definition.aliases || [])];
  const highest = sourceRows.reduce((maximum, row) => {
    const value = String(row[definition.index ?? 0] || "");
    const matchesPrefix = prefixes.some((prefix) => value.startsWith(`${prefix}-`));
    if (!matchesPrefix) return maximum;
    const match = value.match(/(\d+)$/);
    return match ? Math.max(maximum, Number(match[1])) : maximum;
  }, 0);
  const sequence = String(highest + 1).padStart(definition.digits, "0");
  return definition.year ? `${definition.prefix}-${year}-${sequence}` : `${definition.prefix}-${sequence}`;
}

function automaticFieldValue(index) {
  if (currentView.autoNumber?.index === index) return sequentialNumber(currentView.autoNumber);
  if (currentView.autoCorrelative?.index === index) {
    const source = sequentialNumber(currentView.autoNumber);
    const sequence = source.match(/(\d+)$/)?.[1] || "1";
    return `${currentView.autoCorrelative.prefix}-${sequence.padStart(currentView.autoCorrelative.digits, "0")}`;
  }
  return "";
}

async function nextTargetDocument(moduleKey, viewKey) {
  const targetView = modules[moduleKey].views[viewKey];
  let targetRows = loadRows(moduleKey, viewKey, targetView.rows || []);
  try {
    const dataset = await window.gestionUserDb.getDataset(moduleKey, viewKey, activeCompanyId());
    if (dataset.initialized && Array.isArray(dataset.rows)) {
      targetRows = normalizeDatasetRows(moduleKey, viewKey, dataset.rows);
    }
  } catch (error) {
    // Utiliza la copia local si el servidor no responde.
  }
  const documentNumber = sequentialNumber(targetView.autoNumber, targetRows);
  return { targetView, documentNumber };
}

async function runWorkflow(index) {
  const row = rows[index];
  const type = currentView.workflow.type;
  if (type === "requisition-to-receipt") {
    sessionStorage.setItem("textiles-gh-flash", `Captura la recepcion correspondiente a la requisicion ${row[0]}.`);
    navigate("compras", "recepciones");
  } else if (type === "receipt-to-stock") {
    sessionStorage.setItem("textiles-gh-flash", `Recepcion ${row[0]} verificada en inventario.`);
    navigate("inventarios", "productos");
  } else if (type === "quote-to-order") {
    const { documentNumber } = await nextTargetDocument("ventas", "pedidos");
    const detail = String(row[2] || "");
    const quantity = detail.match(/[+-]?\d+(?:[.,]\d+)?/)?.[0] || "1";
    const product = detail.replace(/^[+-]?\d+(?:[.,]\d+)?\s*(?:m|metros?|rollos?|piezas?|libras?)?\s*/i, "") || detail;
    await appendTargetRow("ventas", "pedidos", [documentNumber, row[1], product, quantity, "Detalle", row[3], row[4], "Pendiente"]);
    navigate("ventas", "pedidos");
  } else if (type === "order-to-invoice") {
    sessionStorage.setItem("textiles-gh-flash", `Captura la factura del pedido ${row[0]} para ${row[1]}.`);
    navigate("ventas", "facturas");
  } else if (type === "invoice-to-payment") {
    await appendTargetRow("ventas", "cobranza", [row[0], row[1], row[3], row[4], row[4], "0-15 dias", "Por vencer"]);
    navigate("ventas", "cobranza");
  } else if (type === "client-to-collections") {
    navigate("ventas", "cobranza");
  }
}

function exportInventory() {
  const dataRows = filteredRows().map(({ row }) => row);
  const headers = [...currentView.columns];
  headers.splice(-1, 0, "No. de serie");
  headers.pop();
  const xmlCell = (value) => `<Cell><Data ss:Type="String">${escapeHtml(localizeBusinessText(value))}</Data></Cell>`;
  const xml = `<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="Inventario Textil"><Table><Row>${headers
    .map(xmlCell)
    .join("")}</Row>${dataRows.map((row) => `<Row>${row.map(xmlCell).join("")}</Row>`).join("")}</Table></Worksheet></Workbook>`;
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([xml], { type: "application/vnd.ms-excel;charset=utf-8" }));
  link.download = `inventario-textil-${(activeUser().companySlug || "empresa")}-${new Date().toISOString().slice(0, 10)}.xls`;
  link.click();
  URL.revokeObjectURL(link.href);
  showToast(`${dataRows.length} registros exportados a Excel.`);
}

function exportReport(index = 0) {
  const [targetModule, targetView] = currentView.type === "reports" ? REPORT_SOURCES[index] || ["ventas", "facturas"] : [currentKey, currentViewKey];
  const viewDef = modules[targetModule]?.views?.[targetView] || currentView;
  const datasetRows = targetModule === currentKey && targetView === currentViewKey ? rows : moduleRows(targetModule, targetView);
  const headers = [...(viewDef.columns || ["Columna"])];
  if (headers.at(-1) === "Acciones") {
    headers.splice(-1, 0, "No. de serie");
    headers.pop();
  }
  const csvCell = (val) => `"${String(localizeBusinessText(val ?? "")).replaceAll('"', '""')}"`;
  const csvLines = [headers.map(csvCell).join(","), ...datasetRows.map((row) => row.map(csvCell).join(","))];
  const title = reports[index]?.[0] || currentView.label;
  const blob = new Blob([`\ufeff${csvLines.join("\r\n")}`], { type: "text/csv;charset=utf-8" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `${title.toLowerCase().replace(/\s+/g, "-")}-${activeUser().companySlug || "erp"}.csv`;
  link.click();
  URL.revokeObjectURL(link.href);
  showToast(`Reporte "${title}" exportado en CSV (${datasetRows.length} registros).`);
}

function handlePrimaryAction() {
  if (currentView.type === "accounting-hub") {
    window.location.href = "./reportes-contables.html";
    return;
  }
  if (currentView.fields) return openForm();
  if (/exportar/i.test(currentView.action || "")) return exportReport();
}

function initializePage() {
  document.title = `Gestion Empresarial | ${currentModule.title} - ${currentView.label}`;
  document.querySelector("#module-title").textContent = currentModule.title;
  document.querySelector("#crumb-title").textContent = `${currentModule.title} / ${currentView.label}`;
  document.querySelector("#module-description").textContent = localizeBusinessText(currentView.description);
  document.querySelectorAll(".side-nav a").forEach((link) => link.classList.toggle("active", link.dataset.module === currentKey));
  renderTabs();
  renderMetrics();

  const perm = getModulePermissionConfig(currentKey);
  const canCreate = perm.actions[1];
  const hasValidPrimaryAction =
    (Boolean(currentView.fields) && canCreate) ||
    currentView.type === "accounting-hub" ||
    /exportar/i.test(currentView.action || "");
  actionButton.hidden = !currentView.action || !hasValidPrimaryAction;
  actionButton.textContent = currentView.action || "";
  actionButton.addEventListener("click", handlePrimaryAction);

  const flash = sessionStorage.getItem("textiles-gh-flash");
  if (flash) {
    sessionStorage.removeItem("textiles-gh-flash");
    showToast(flash);
  }

  if (currentView.type === "purchase-receipts") {
    return window.CommercialDocumentsUI.renderCommercialDocumentsView("purchase_receipt");
  }
  if (currentView.type === "sales-invoices") {
    return window.CommercialDocumentsUI.renderCommercialDocumentsView("sales_invoice");
  }
  if (currentView.type === "reports") {
    renderReports();
    syncDataset();
    return;
  }
  if (currentView.type === "help") return renderGuides();
  if (currentView.type === "pos") {
    renderPos();
    view.addEventListener("change", (event) => {
      const qtyInput = event.target.closest("[data-pos-qty]");
      if (qtyInput) handlePosQuantityChange(qtyInput);
    });
    Promise.all([
      refreshPosInventory(),
      window.gestionUserDb
        .getDataset("ventas", "clientes", activeCompanyId())
        .then((dataset) => {
          const cleanRows = dataset.initialized && Array.isArray(dataset.rows) ? dataset.rows : [];
          localStorage.setItem(rowsStorageKey("ventas", "clientes"), JSON.stringify(cleanRows));
        })
        .catch(() => {}),
    ]).then(() => renderPos());
    return;
  }
  if (currentView.type === "accounting-hub") return renderAccountingHub();
  if (currentView.type === "sales-notes") return window.SalesNotesUI.renderSalesNotesView();
  if (currentView.type === "inventory-comparison") return window.InventoryComparisonUI.renderInventoryComparisonView();

  toolbar.hidden = false;
  searchInput.placeholder = localizeBusinessText(currentView.search || "Buscar...");
  renderFilterOptions();
  renderTable();
  searchInput.addEventListener("input", renderTable);
  filterInput.addEventListener("change", renderTable);
  syncDataset();
}

view.addEventListener("click", async (event) => {
  const posButton = event.target.closest("[data-pos]");
  if (posButton) return handlePosAction(posButton);
  const reportViewButton = event.target.closest("[data-report-view]");
  if (reportViewButton) return openReportScreen(Number(reportViewButton.dataset.reportView));
  const reportButton = event.target.closest("[data-report]");
  if (reportButton) return exportReport(Number(reportButton.dataset.report));
  const button = event.target.closest("[data-action]");
  if (!button) return;
  const index = Number(button.closest(".row-actions")?.dataset.index);
  if (!Number.isInteger(index) || index < 0 || index >= rows.length) return;
  if (button.dataset.action === "edit") openForm(index);
  if (button.dataset.action === "workflow") {
    button.disabled = true;
    const prevText = button.textContent;
    button.textContent = "Procesando...";
    try {
      await runWorkflow(index);
    } catch (error) {
      button.disabled = false;
      button.textContent = prevText;
      showToast(error.message, true);
    }
  }
  if (button.dataset.action === "delete") {
    const label = rows[index]?.[currentView.autoNumber?.index ?? 0] || rows[index]?.[1] || "este registro";
    if (!window.confirm(`¿Eliminar ${label}? Esta accion no se puede deshacer.`)) return;
    button.disabled = true;
    try {
      const result = await commitRowChange({ type: "delete", index });
      showToast(savedMessage(result, "Registro eliminado correctamente."));
    } catch (error) {
      showToast(error.message, true);
    }
  }
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!form.checkValidity()) {
    formError.hidden = false;
    form.reportValidity();
    return;
  }
  const submitBtn = form.querySelector("button[type='submit']");
  const wasEditing = editIndex !== null;
  const data = new FormData(form);
  const values = currentView.fields.map(([, type], index) => formatFieldValue(data.get(`field-${index}`), type));
  const targetIndex = editIndex;

  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = "Guardando...";
  }
  try {
    closeForm();
    const result = await commitRowChange({ type: wasEditing ? "update" : "add", index: targetIndex, values });
    showToast(savedMessage(result, wasEditing ? "Registro actualizado correctamente." : "Registro guardado correctamente."));
  } catch (error) {
    showToast(error.message, true);
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = "Guardar";
    }
  }
});

document.querySelector("#module-dialog-close").addEventListener("click", closeForm);
document.querySelector("#module-dialog-cancel").addEventListener("click", closeForm);
dialog.addEventListener("click", (event) => {
  if (event.target === dialog) closeForm();
});
window.addEventListener("storage", handleStoredRowsChange);
window.gestionOffline?.on((event) => {
  if (event.type === "dataset-synced" && Number(event.companyId) === activeCompanyId()) {
    if (event.moduleKey === currentKey && event.viewKey === currentViewKey && Array.isArray(currentView.columns)) {
      rows = rowsWithSerialPlaceholder(normalizeDatasetRows(currentKey, currentViewKey, event.rows));
      refreshDataView();
    } else if (typeof currentView.metrics === "string") {
      renderMetrics();
    }
    const missing = (event.results || []).filter((result) => result.status === "missing").length;
    if (missing) showToast(`${missing} cambio(s) no se aplicaron porque otro usuario elimino el registro. Revisa el indicador de pendientes.`, true);
  }
  if (event.type === "sale-synced") {
    showToast(`Venta ${event.item.offlineRef} enviada: nota ${event.note.folio}, factura ${event.note.invoiceNumber}.`);
    if (currentView.type === "pos") refreshPosInventory().then(() => renderPos());
  }
  if (event.type === "failed") showToast(`No se pudo aplicar un cambio pendiente: ${event.error}`, true);
});
initializePage();
