// Notas de venta del Punto de Venta con correccion controlada (estilo tienda de autoservicio).
//
// - Cada venta de mostrador genera una nota con folio consecutivo (NV-AAAA-000001), descuenta
//   existencias, registra la salida en el Kardex y crea la factura correspondiente en Ventas.
// - Si el cajero se equivoca (cantidad, precio, articulo, cliente o forma de pago) la nota se
//   CORRIGE: nunca se borra. Se guarda la version anterior, quien corrigio, cuando y por que, y el
//   inventario, el Kardex y la factura se ajustan solo por la diferencia.
// - Una nota tambien puede CANCELARSE (requiere permiso de eliminar): devuelve todo al inventario
//   y anula la factura, conservando el historial.

const pool = require("../config/connection");
const { listCompanies } = require("../config/db");
const { requireAction, requireModuleAccess, resolveTenantCompanyId } = require("../config/permissions");
const { assertAllowedFields, httpError, parsePagination, sanitizeText } = require("../config/validator");
const { logSecurityEvent } = require("../config/audit");
const { MAX_DATASET_ROWS, assertActiveCompany, ensureRecordsTable, nextSequenceValue, readDatasetForUpdate, writeDatasetInTransaction } = require("./records");
const { businessDate, displayDate, formatMoney, formatQuantity, isIsoDate, parseNumber, round2, unitShort } = require("./business-format");

const PAYMENT_METHODS = ["Efectivo", "Tarjeta", "Transferencia", "Credito autorizado"];
const NOTE_STATUSES = ["Vigente", "Corregida", "Cancelada"];
const MAX_ITEMS = 100;
const INVOICE_CORRELATIVE_PREFIX = "000-001-01";

let salesNotesTablesPromise = null;

async function ensureSalesNotesTables() {
  if (!salesNotesTablesPromise) {
    salesNotesTablesPromise = (async () => {
      await pool.query(`CREATE TABLE IF NOT EXISTS sales_notes (
        id BIGSERIAL PRIMARY KEY,
        company_id INT NOT NULL,
        folio VARCHAR(30) NOT NULL,
        invoice_number VARCHAR(30) NOT NULL DEFAULT '',
        note_date VARCHAR(10) NOT NULL,
        client VARCHAR(200) NOT NULL,
        payment_method VARCHAR(40) NOT NULL,
        items_json TEXT NOT NULL,
        subtotal DECIMAL(18,2) NOT NULL DEFAULT 0,
        tax_name VARCHAR(30) NOT NULL DEFAULT '',
        tax_rate DECIMAL(6,2) NOT NULL DEFAULT 0,
        tax_amount DECIMAL(18,2) NOT NULL DEFAULT 0,
        total DECIMAL(18,2) NOT NULL DEFAULT 0,
        status VARCHAR(20) NOT NULL DEFAULT 'Vigente',
        version INT NOT NULL DEFAULT 1,
        created_by INT NOT NULL,
        created_by_name VARCHAR(80) NOT NULL DEFAULT '',
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT uq_sales_note_folio UNIQUE (company_id, folio)
      )`);
      // Ventas capturadas sin internet: referencia unica del dispositivo para no duplicar al reintentar.
      await pool.query("ALTER TABLE sales_notes ADD COLUMN IF NOT EXISTS client_ref VARCHAR(64) NULL");
      await pool.query("ALTER TABLE sales_notes ADD COLUMN IF NOT EXISTS offline_ref VARCHAR(40) NULL");
      await pool.query(`CREATE TABLE IF NOT EXISTS sales_note_revisions (
        id BIGSERIAL PRIMARY KEY,
        note_id BIGINT NOT NULL,
        company_id INT NOT NULL,
        version INT NOT NULL,
        action VARCHAR(20) NOT NULL,
        reason VARCHAR(300) NOT NULL,
        previous_json TEXT NOT NULL,
        new_json TEXT NOT NULL,
        user_id INT NOT NULL,
        username VARCHAR(80) NOT NULL DEFAULT '',
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`);
      await pool.query("CREATE INDEX IF NOT EXISTS idx_sales_notes_company_date ON sales_notes (company_id, note_date)").catch(() => {});
      await pool.query("CREATE INDEX IF NOT EXISTS idx_sales_note_revisions_note ON sales_note_revisions (note_id)").catch(() => {});
    })().catch((error) => {
      salesNotesTablesPromise = null;
      throw error;
    });
  }
  return salesNotesTablesPromise;
}

async function companyById(companyId) {
  const companies = await listCompanies();
  return companies.find((company) => Number(company.id) === Number(companyId)) || {};
}

function parseItemsInput(rawItems, { allowPrice }) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw httpError("La nota debe tener al menos un articulo.");
  }
  if (rawItems.length > MAX_ITEMS) throw httpError(`La nota admite maximo ${MAX_ITEMS} articulos.`);
  const merged = new Map();
  for (const raw of rawItems) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw httpError("Uno de los articulos no es valido.");
    assertAllowedFields(raw, allowPrice ? ["code", "quantity", "price"] : ["code", "quantity"], "articulo de la nota");
    const code = sanitizeText(raw.code, 60);
    const quantity = Number(raw.quantity);
    if (!code) throw httpError("Cada articulo debe indicar el codigo del producto.");
    if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 1_000_000) {
      throw httpError(`La cantidad del articulo ${code} debe ser mayor a cero.`);
    }
    let price;
    if (allowPrice && raw.price !== undefined && raw.price !== null && raw.price !== "") {
      price = Number(raw.price);
      if (!Number.isFinite(price) || price < 0 || price > 999_999_999) {
        throw httpError(`El precio del articulo ${code} no es valido.`);
      }
    }
    const existing = merged.get(code);
    if (existing) {
      existing.quantity += quantity;
      if (price !== undefined) existing.price = price;
    } else {
      merged.set(code, { code, quantity, price });
    }
  }
  return [...merged.values()].map((item) => ({ ...item, quantity: Math.round(item.quantity * 1000) / 1000 }));
}

function findProductIndex(productRows, code) {
  return productRows.findIndex((row) => Array.isArray(row) && String(row[0]) === code);
}

function computeTotals(items, taxRate) {
  const subtotal = round2(items.reduce((sum, item) => sum + item.subtotal, 0));
  const taxAmount = round2(subtotal * (taxRate / 100));
  return { subtotal, taxAmount, total: round2(subtotal + taxAmount) };
}

function noteSnapshot(note) {
  return {
    client: note.client,
    paymentMethod: note.paymentMethod,
    items: note.items,
    subtotal: note.subtotal,
    taxName: note.taxName,
    taxRate: note.taxRate,
    taxAmount: note.taxAmount,
    total: note.total,
    status: note.status,
  };
}

function publicNote(row, revisions = null) {
  let items = [];
  try {
    items = JSON.parse(row.items_json);
  } catch {
    items = [];
  }
  const note = {
    id: Number(row.id),
    companyId: Number(row.company_id),
    folio: row.folio,
    invoiceNumber: row.invoice_number,
    date: row.note_date,
    client: row.client,
    paymentMethod: row.payment_method,
    items: Array.isArray(items) ? items : [],
    subtotal: Number(row.subtotal),
    taxName: row.tax_name,
    taxRate: Number(row.tax_rate),
    taxAmount: Number(row.tax_amount),
    total: Number(row.total),
    status: row.status,
    version: Number(row.version),
    createdBy: row.created_by_name,
    offlineRef: row.offline_ref || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  if (revisions) {
    note.revisions = revisions.map((rev) => {
      let previous = {};
      let next = {};
      try {
        previous = JSON.parse(rev.previous_json);
        next = JSON.parse(rev.new_json);
      } catch {
        // Historial ilegible: se devuelve vacio.
      }
      return {
        version: Number(rev.version),
        action: rev.action,
        reason: rev.reason,
        username: rev.username,
        createdAt: rev.created_at,
        previous,
        next,
      };
    });
  }
  return note;
}

function cleanClient(value) {
  return sanitizeText(value, 200) || "Publico general";
}

function cleanPayment(value) {
  const payment = sanitizeText(value, 40);
  if (!PAYMENT_METHODS.includes(payment)) throw httpError("Selecciona una forma de pago valida.");
  return payment;
}

function cleanReason(value) {
  const reason = sanitizeText(value, 300);
  if (reason.length < 5) throw httpError("Escribe el motivo de la correccion (minimo 5 caracteres). Queda registrado en el historial.");
  return reason;
}

function invoiceStatusFor(paymentMethod) {
  return paymentMethod === "Credito autorizado" ? "Pendiente" : "Pagada";
}

function isNewProductRow(row) {
  return Array.isArray(row) && row.length >= 9 && /^(activo|inactivo|bajo minimo)/i.test(String(row[7] || ""));
}

function productStatusFromRow(row) {
  return String(isNewProductRow(row) ? row[7] : row[6] || "");
}

function productPriceFromRow(row) {
  return round2(parseNumber(isNewProductRow(row) ? row[4] : row[5]));
}

// Aplica cambios de existencia y agrega lineas al Kardex. deltas: [{ code, quantity }] donde
// quantity > 0 es salida de inventario y quantity < 0 es devolucion (entrada).
function applyStockDeltas(productRows, kardexRows, deltas, { folio, movementOut, movementIn, dateLabel, company }) {
  const newKardex = [];
  for (const delta of deltas) {
    if (!delta.quantity) continue;
    const index = findProductIndex(productRows, delta.code);
    if (index < 0) continue; // Producto eliminado del catalogo: la nota conserva el dato historico.
    const row = [...productRows[index]];
    const unit = unitShort(row[3]);
    const newFormat = isNewProductRow(row);
    let balanceLabel = "-";
    if (!newFormat) {
      const newQuantity = Math.round((parseNumber(row[4]) - delta.quantity) * 1000) / 1000;
      row[4] = formatQuantity(newQuantity);
      productRows[index] = row;
      balanceLabel = `${formatQuantity(newQuantity)} ${unit}`.trim();
    } else {
      const prevKardex = kardexRows.find((k) => String(k?.[1] || "").startsWith(`${row[0]} -`) || String(k?.[1] || "") === row[0]);
      const prevBalance = prevKardex ? parseNumber(prevKardex[6]) : 0;
      const nextBalance = Math.round((prevBalance - delta.quantity) * 1000) / 1000;
      balanceLabel = `${formatQuantity(nextBalance)} ${unit}`.trim();
    }
    const quantityLabel = `${formatQuantity(Math.abs(delta.quantity))} ${unit}`.trim();
    newKardex.push([
      dateLabel,
      `${row[0]} - ${row[1]}`,
      folio,
      delta.quantity > 0 ? movementOut : movementIn,
      delta.quantity > 0 ? "-" : quantityLabel,
      delta.quantity > 0 ? quantityLabel : "-",
      balanceLabel,
      formatMoney(delta.price || 0, company),
    ]);
  }
  kardexRows.unshift(...newKardex);
  // El Kardex es una bitacora: si supera el limite se descartan las lineas mas antiguas en lugar
  // de impedir la venta (la nota y su historial conservan el detalle completo).
  if (kardexRows.length > MAX_DATASET_ROWS) kardexRows.length = MAX_DATASET_ROWS;
}

function nextInvoiceNumber(invoiceRows, year) {
  const highest = invoiceRows.reduce((maximum, row) => {
    const value = String(row?.[0] || "");
    if (!/^(FAC)-/.test(value)) return maximum;
    const match = value.match(/(\d+)$/);
    return match ? Math.max(maximum, Number(match[1])) : maximum;
  }, 0);
  const sequence = highest + 1;
  return {
    number: `FAC-${year}-${String(sequence).padStart(4, "0")}`,
    correlative: `${INVOICE_CORRELATIVE_PREFIX}-${String(sequence).padStart(7, "0")}`,
  };
}

async function withTransaction(user, work) {
  const connection = await pool.getConnection(user);
  try {
    await connection.beginTransaction();
    const result = await work(connection);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function loadNoteForUpdate(connection, companyId, id) {
  const noteId = Number(id);
  if (!Number.isSafeInteger(noteId) || noteId <= 0) throw httpError("La nota solicitada no es valida.");
  const [rows] = await connection.query("SELECT * FROM sales_notes WHERE id = ? AND company_id = ? LIMIT 1 FOR UPDATE", [noteId, companyId]);
  if (!rows.length) throw httpError("La nota no existe en la empresa seleccionada.", 404);
  return publicNote(rows[0]);
}

async function prepare(user, companyIdRaw) {
  await ensureRecordsTable();
  await ensureSalesNotesTables();
  const companyId = resolveTenantCompanyId(user, companyIdRaw);
  await assertActiveCompany(companyId);
  return { companyId, company: await companyById(companyId) };
}

async function createSalesNote(user, body = {}, ipAddress = "local") {
  assertAllowedFields(body, ["companyId", "client", "paymentMethod", "taxName", "taxRate", "items", "clientRef", "offlineDate", "offlineRef"], "nota de venta");
  requireAction(user, "ventas", "pos", 1);
  const { companyId, company } = await prepare(user, body.companyId);
  const client = cleanClient(body.client);
  const paymentMethod = cleanPayment(body.paymentMethod || "Efectivo");
  const taxName = sanitizeText(body.taxName, 30) || (company.countryCode === "MX" ? "IVA" : "ISV");
  const taxRate = Number(body.taxRate ?? company.taxRate ?? 0);
  if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100) throw httpError("El porcentaje de impuesto no es valido.");
  const requested = parseItemsInput(body.items, { allowPrice: false });
  const clientRef = body.clientRef === undefined ? null : String(body.clientRef);
  if (clientRef !== null && !/^[A-Za-z0-9_-]{8,64}$/.test(clientRef)) throw httpError("La referencia de la venta no es valida.");
  const offlineRef = clientRef ? sanitizeText(body.offlineRef || "", 40) || null : null;
  let today = businessDate();
  // Venta hecha sin internet: se registra con la fecha real en que ocurrio (maximo 30 dias atras).
  if (clientRef && isIsoDate(body.offlineDate) && body.offlineDate <= today) {
    const oldest = new Date(Date.parse(`${today}T00:00:00Z`) - 30 * 86400000).toISOString().slice(0, 10);
    if (body.offlineDate >= oldest) today = body.offlineDate;
  }
  const dateLabel = displayDate(today, company.locale);

  let duplicate = false;
  const note = await withTransaction(user, async (connection) => {
    if (clientRef) {
      const [existing] = await connection.query("SELECT * FROM sales_notes WHERE company_id = ? AND client_ref = ? LIMIT 1", [companyId, clientRef]);
      if (existing.length) {
        duplicate = true;
        return { ...publicNote(existing[0], []), stockWarnings: [], duplicate: true };
      }
    }
    const productRows = await readDatasetForUpdate(connection, companyId, "inventarios", "productos");
    const kardexRows = await readDatasetForUpdate(connection, companyId, "inventarios", "kardex");
    const invoiceRows = await readDatasetForUpdate(connection, companyId, "ventas", "facturas");

    const items = requested.map((item) => {
      const index = findProductIndex(productRows, item.code);
      if (index < 0) throw httpError(`El producto ${item.code} ya no existe en Inventarios. Actualiza la pantalla.`);
      const row = productRows[index];
      if (/inactivo/i.test(productStatusFromRow(row))) throw httpError(`El producto ${row[1]} esta inactivo y no se puede vender.`);
      const price = productPriceFromRow(row);
      return {
        code: item.code,
        name: String(row[1] || ""),
        unit: String(row[3] || ""),
        quantity: item.quantity,
        price,
        subtotal: round2(price * item.quantity),
      };
    });
    const totals = computeTotals(items, taxRate);
    const sequence = await nextSequenceValue(connection, companyId, "ventas", "notas-folio");
    const folio = `NV-${today.slice(0, 4)}-${String(sequence).padStart(6, "0")}`;

    applyStockDeltas(productRows, kardexRows, items.map((i) => ({ code: i.code, quantity: i.quantity, price: i.price })), {
      folio,
      movementOut: "Salida por venta",
      movementIn: "Devolucion de venta",
      dateLabel,
      company,
    });
    const invoice = nextInvoiceNumber(invoiceRows, today.slice(0, 4));
    invoiceRows.unshift([invoice.number, client, invoice.correlative, dateLabel, formatMoney(totals.total, company), invoiceStatusFor(paymentMethod)]);

    await writeDatasetInTransaction(connection, user, companyId, "inventarios", "productos", productRows);
    await writeDatasetInTransaction(connection, user, companyId, "inventarios", "kardex", kardexRows);
    await writeDatasetInTransaction(connection, user, companyId, "ventas", "facturas", invoiceRows);

    await connection.query(
      `INSERT INTO sales_notes (company_id, folio, invoice_number, note_date, client, payment_method, items_json,
       subtotal, tax_name, tax_rate, tax_amount, total, status, version, created_by, created_by_name, client_ref, offline_ref)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Vigente', 1, ?, ?, ?, ?)`,
      [companyId, folio, invoice.number, today, client, paymentMethod, JSON.stringify(items), totals.subtotal, taxName, taxRate, totals.taxAmount, totals.total, user.id, user.username || "", clientRef, offlineRef]
    );
    const [saved] = await connection.query("SELECT * FROM sales_notes WHERE company_id = ? AND folio = ? LIMIT 1", [companyId, folio]);
    const negative = items
      .map((item) => productRows[findProductIndex(productRows, item.code)])
      .filter((row) => row && !isNewProductRow(row) && parseNumber(row[4]) < 0)
      .map((row) => row[1]);
    return { ...publicNote(saved[0], []), stockWarnings: negative };
  });

  if (duplicate) return note;
  await logSecurityEvent({
    companyId,
    userId: user.id,
    action: "SALES_NOTE_CREATED",
    severity: "INFO",
    ipAddress,
    details: { folio: note.folio, total: note.total, items: note.items.length, username: user.username, offline: Boolean(clientRef) },
  });
  return note;
}

async function correctSalesNote(user, id, body = {}, ipAddress = "local") {
  assertAllowedFields(body, ["companyId", "client", "paymentMethod", "items", "reason"], "correccion de nota");
  requireAction(user, "ventas", "notas", 2);
  const { companyId, company } = await prepare(user, body.companyId);
  const reason = cleanReason(body.reason);
  const requested = parseItemsInput(body.items, { allowPrice: true });
  const dateLabel = displayDate(businessDate(), company.locale);

  const result = await withTransaction(user, async (connection) => {
    const current = await loadNoteForUpdate(connection, companyId, id);
    if (current.status === "Cancelada") throw httpError("La nota esta cancelada y ya no se puede corregir.", 409);
    const client = body.client === undefined ? current.client : cleanClient(body.client);
    const paymentMethod = body.paymentMethod === undefined ? current.paymentMethod : cleanPayment(body.paymentMethod);

    const productRows = await readDatasetForUpdate(connection, companyId, "inventarios", "productos");
    const kardexRows = await readDatasetForUpdate(connection, companyId, "inventarios", "kardex");
    const invoiceRows = await readDatasetForUpdate(connection, companyId, "ventas", "facturas");

    const previousByCode = new Map(current.items.map((item) => [item.code, item]));
    const items = requested.map((item) => {
      const previous = previousByCode.get(item.code);
      const index = findProductIndex(productRows, item.code);
      if (!previous && index < 0) throw httpError(`El producto ${item.code} no existe en Inventarios.`);
      const row = index >= 0 ? productRows[index] : null;
      const price = round2(item.price ?? previous?.price ?? (row ? productPriceFromRow(row) : 0));
      return {
        code: item.code,
        name: previous?.name || String(row?.[1] || ""),
        unit: previous?.unit || String(row?.[3] || ""),
        quantity: item.quantity,
        price,
        subtotal: round2(price * item.quantity),
      };
    });
    const totals = computeTotals(items, current.taxRate);

    const codes = new Set([...previousByCode.keys(), ...items.map((i) => i.code)]);
    const deltas = [...codes].map((code) => {
      const before = previousByCode.get(code)?.quantity || 0;
      const after = items.find((i) => i.code === code)?.quantity || 0;
      const price = items.find((i) => i.code === code)?.price ?? previousByCode.get(code)?.price ?? 0;
      return { code, quantity: Math.round((after - before) * 1000) / 1000, price };
    });
    const unchanged =
      deltas.every((d) => !d.quantity) &&
      items.every((i) => previousByCode.get(i.code)?.price === i.price) &&
      client === current.client &&
      paymentMethod === current.paymentMethod;
    if (unchanged) throw httpError("No hay cambios que corregir en la nota.");

    applyStockDeltas(productRows, kardexRows, deltas, {
      folio: `${current.folio} (corr. v${current.version + 1})`,
      movementOut: "Ajuste por correccion de nota",
      movementIn: "Ajuste por correccion de nota",
      dateLabel,
      company,
    });
    const invoiceIndex = invoiceRows.findIndex((row) => String(row?.[0]) === current.invoiceNumber);
    if (invoiceIndex >= 0) {
      const row = [...invoiceRows[invoiceIndex]];
      row[1] = client;
      row[4] = formatMoney(totals.total, company);
      row[5] = invoiceStatusFor(paymentMethod);
      invoiceRows[invoiceIndex] = row;
    }

    await writeDatasetInTransaction(connection, user, companyId, "inventarios", "productos", productRows);
    await writeDatasetInTransaction(connection, user, companyId, "inventarios", "kardex", kardexRows);
    await writeDatasetInTransaction(connection, user, companyId, "ventas", "facturas", invoiceRows);

    const nextVersion = current.version + 1;
    const updated = { ...current, client, paymentMethod, items, ...totals, status: "Corregida" };
    await connection.query(
      `UPDATE sales_notes SET client = ?, payment_method = ?, items_json = ?, subtotal = ?, tax_amount = ?, total = ?,
       status = 'Corregida', version = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND company_id = ?`,
      [client, paymentMethod, JSON.stringify(items), totals.subtotal, totals.taxAmount, totals.total, nextVersion, current.id, companyId]
    );
    await connection.query(
      `INSERT INTO sales_note_revisions (note_id, company_id, version, action, reason, previous_json, new_json, user_id, username)
       VALUES (?, ?, ?, 'Correccion', ?, ?, ?, ?, ?)`,
      [current.id, companyId, nextVersion, reason, JSON.stringify(noteSnapshot(current)), JSON.stringify(noteSnapshot(updated)), user.id, user.username || ""]
    );
    return { folio: current.folio, id: current.id, previousTotal: current.total, total: totals.total };
  });

  await logSecurityEvent({
    companyId,
    userId: user.id,
    action: "SALES_NOTE_CORRECTED",
    severity: "WARN",
    ipAddress,
    details: { ...result, reason, username: user.username },
  });
  return getSalesNote(user, result.id, companyId);
}

async function cancelSalesNote(user, id, body = {}, ipAddress = "local") {
  assertAllowedFields(body, ["companyId", "reason"], "cancelacion de nota");
  requireAction(user, "ventas", "notas", 3);
  const { companyId, company } = await prepare(user, body.companyId);
  const reason = cleanReason(body.reason);
  const dateLabel = displayDate(businessDate(), company.locale);

  const result = await withTransaction(user, async (connection) => {
    const current = await loadNoteForUpdate(connection, companyId, id);
    if (current.status === "Cancelada") throw httpError("La nota ya estaba cancelada.", 409);
    const productRows = await readDatasetForUpdate(connection, companyId, "inventarios", "productos");
    const kardexRows = await readDatasetForUpdate(connection, companyId, "inventarios", "kardex");
    const invoiceRows = await readDatasetForUpdate(connection, companyId, "ventas", "facturas");

    applyStockDeltas(productRows, kardexRows, current.items.map((i) => ({ code: i.code, quantity: -i.quantity, price: i.price })), {
      folio: `${current.folio} (cancelada)`,
      movementOut: "Ajuste por correccion de nota",
      movementIn: "Devolucion por cancelacion de nota",
      dateLabel,
      company,
    });
    const invoiceIndex = invoiceRows.findIndex((row) => String(row?.[0]) === current.invoiceNumber);
    if (invoiceIndex >= 0) {
      const row = [...invoiceRows[invoiceIndex]];
      row[5] = "Anulada";
      invoiceRows[invoiceIndex] = row;
    }
    await writeDatasetInTransaction(connection, user, companyId, "inventarios", "productos", productRows);
    await writeDatasetInTransaction(connection, user, companyId, "inventarios", "kardex", kardexRows);
    await writeDatasetInTransaction(connection, user, companyId, "ventas", "facturas", invoiceRows);

    const nextVersion = current.version + 1;
    await connection.query(
      "UPDATE sales_notes SET status = 'Cancelada', version = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND company_id = ?",
      [nextVersion, current.id, companyId]
    );
    await connection.query(
      `INSERT INTO sales_note_revisions (note_id, company_id, version, action, reason, previous_json, new_json, user_id, username)
       VALUES (?, ?, ?, 'Cancelacion', ?, ?, ?, ?, ?)`,
      [current.id, companyId, nextVersion, reason, JSON.stringify(noteSnapshot(current)), JSON.stringify({ ...noteSnapshot(current), status: "Cancelada" }), user.id, user.username || ""]
    );
    return { folio: current.folio, id: current.id, total: current.total };
  });

  await logSecurityEvent({
    companyId,
    userId: user.id,
    action: "SALES_NOTE_CANCELLED",
    severity: "WARN",
    ipAddress,
    details: { ...result, reason, username: user.username },
  });
  return getSalesNote(user, result.id, companyId);
}

async function listSalesNotes(user, query = {}) {
  requireModuleAccess(user, "ventas", "notas");
  const { companyId } = await prepare(user, query.companyId);
  const { limit, offset } = parsePagination(query, 200, 1000);
  const conditions = ["company_id = ?"];
  const values = [companyId];
  if (isIsoDate(query.from)) {
    conditions.push("note_date >= ?");
    values.push(query.from);
  }
  if (isIsoDate(query.to)) {
    conditions.push("note_date <= ?");
    values.push(query.to);
  }
  if (NOTE_STATUSES.includes(query.status)) {
    conditions.push("status = ?");
    values.push(query.status);
  }
  const search = sanitizeText(query.search || "", 80).toLowerCase();
  if (search) {
    conditions.push("(LOWER(folio) LIKE ? OR LOWER(client) LIKE ? OR LOWER(invoice_number) LIKE ?)");
    values.push(`%${search}%`, `%${search}%`, `%${search}%`);
  }
  values.push(limit, offset);
  const [rows] = await pool.query(
    `SELECT * FROM sales_notes WHERE ${conditions.join(" AND ")} ORDER BY id DESC LIMIT ? OFFSET ?`,
    values
  );
  return { companyId, notes: rows.map((row) => publicNote(row)) };
}

async function getSalesNote(user, id, companyIdRaw) {
  requireModuleAccess(user, "ventas", "notas");
  const { companyId } = await prepare(user, companyIdRaw);
  const noteId = Number(id);
  if (!Number.isSafeInteger(noteId) || noteId <= 0) throw httpError("La nota solicitada no es valida.");
  const [rows] = await pool.query("SELECT * FROM sales_notes WHERE id = ? AND company_id = ? LIMIT 1", [noteId, companyId]);
  if (!rows.length) throw httpError("La nota no existe en la empresa seleccionada.", 404);
  const [revisions] = await pool.query(
    "SELECT * FROM sales_note_revisions WHERE note_id = ? AND company_id = ? ORDER BY version ASC",
    [noteId, companyId]
  );
  return publicNote(rows[0], revisions);
}

module.exports = {
  PAYMENT_METHODS,
  cancelSalesNote,
  correctSalesNote,
  createSalesNote,
  ensureSalesNotesTables,
  getSalesNote,
  listSalesNotes,
};
