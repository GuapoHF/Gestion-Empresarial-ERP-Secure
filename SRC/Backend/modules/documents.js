// Documentos comerciales multi-articulo:
// - Recepciones de Compra (doc_kind = 'purchase_receipt')
// - Facturas de Venta (doc_kind = 'sales_invoice')
//
// Soporta multiples articulos por documento, moneda de captura (USD, HNL, MXN),
// pais y tipo de cambio (Honduras / Mexico), subtotal, descuento, impuesto,
// gastos operativos (en facturacion), total, suma en libras y kilos,
// acumulados de ventas por tipo de factura y registro automatico en Kardex.

const pool = require("../config/connection");
const { listCompanies } = require("../config/db");
const { requireAction, requireModuleAccess, resolveTenantCompanyId } = require("../config/permissions");
const { assertAllowedFields, httpError, parsePagination, sanitizeText } = require("../config/validator");
const { logSecurityEvent } = require("../config/audit");
const {
  MAX_DATASET_ROWS,
  assertActiveCompany,
  ensureRecordsTable,
  nextSequenceValue,
  readDatasetForUpdate,
  writeDatasetInTransaction,
} = require("./records");
const { businessDate, displayDate, formatQuantity, isIsoDate, parseNumber, round2, unitShort } = require("./business-format");

const DOC_KINDS = ["purchase_receipt", "sales_invoice"];
const CURRENCIES = ["USD", "HNL", "MXN"];
const CURRENCY_SYMBOLS = { USD: "$", HNL: "L", MXN: "MX$" };
const EXCHANGE_COUNTRIES = ["Honduras", "Mexico"];
const INVOICE_TYPES = ["Factura local", "Factura de transito interno", "Factura de exportacion"];
const RECEIPT_STATUSES = ["Validada", "Pendiente", "Con diferencia"];
const INVOICE_STATUSES = ["Pagada", "Pendiente", "Borrador", "Anulada"];
const MAX_ITEMS = 200;
const LB_TO_KG = 0.45359237;
const KG_TO_LB = 2.20462262;

const ALLOWED_DOC_FIELDS = [
  "companyId",
  "docKind",
  "docNumber",
  "referenceNumber",
  "invoiceType",
  "captureDate",
  "partyCode",
  "partyName",
  "warehouse",
  "currencyCode",
  "exchangeCountry",
  "exchangeRate",
  "items",
  "discount",
  "taxRate",
  "taxAmount",
  "operatingExpenses",
  "status",
  "notes",
];

let documentsTablePromise = null;

async function ensureDocumentsTable() {
  if (!documentsTablePromise) {
    documentsTablePromise = (async () => {
      await pool.query(`CREATE TABLE IF NOT EXISTS commercial_documents (
        id BIGSERIAL PRIMARY KEY,
        company_id INT NOT NULL,
        doc_kind VARCHAR(20) NOT NULL,
        doc_number VARCHAR(50) NOT NULL,
        reference_number VARCHAR(80) NOT NULL DEFAULT '',
        invoice_type VARCHAR(40) NOT NULL DEFAULT '',
        capture_date VARCHAR(10) NOT NULL,
        party_code VARCHAR(60) NOT NULL DEFAULT '',
        party_name VARCHAR(200) NOT NULL,
        warehouse VARCHAR(120) NOT NULL DEFAULT '',
        currency_code CHAR(3) NOT NULL DEFAULT 'HNL',
        exchange_country VARCHAR(20) NOT NULL DEFAULT 'Honduras',
        exchange_rate DECIMAL(12,4) NOT NULL DEFAULT 1,
        items_json TEXT NOT NULL,
        subtotal DECIMAL(18,2) NOT NULL DEFAULT 0,
        discount DECIMAL(18,2) NOT NULL DEFAULT 0,
        tax_rate DECIMAL(6,2) NOT NULL DEFAULT 0,
        tax_amount DECIMAL(18,2) NOT NULL DEFAULT 0,
        operating_expenses DECIMAL(18,2) NOT NULL DEFAULT 0,
        total DECIMAL(18,2) NOT NULL DEFAULT 0,
        total_lbs DECIMAL(18,3) NOT NULL DEFAULT 0,
        total_kg DECIMAL(18,3) NOT NULL DEFAULT 0,
        status VARCHAR(30) NOT NULL DEFAULT 'Registrada',
        notes VARCHAR(500) NOT NULL DEFAULT '',
        created_by INT NOT NULL,
        created_by_name VARCHAR(80) NOT NULL DEFAULT '',
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT uq_commercial_document UNIQUE (company_id, doc_kind, doc_number)
      )`);
      await pool.query(
        "CREATE INDEX IF NOT EXISTS idx_commercial_docs_company_kind ON commercial_documents (company_id, doc_kind, capture_date DESC)"
      ).catch(() => {});
    })().catch((error) => {
      documentsTablePromise = null;
      throw error;
    });
  }
  return documentsTablePromise;
}

function round3(value) {
  return Math.round((Number(value) || 0) * 1000) / 1000;
}

function formatDocMoney(amount, currencyCode = "HNL", locale = "es-HN") {
  const symbol = CURRENCY_SYMBOLS[currencyCode] || currencyCode;
  return `${symbol} ${round2(amount).toLocaleString(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function moduleViewForKind(docKind) {
  if (docKind === "purchase_receipt") return { moduleKey: "compras", viewKey: "recepciones" };
  if (docKind === "sales_invoice") return { moduleKey: "ventas", viewKey: "facturas" };
  throw httpError("El tipo de documento no es valido.");
}

async function companyById(companyId) {
  const companies = await listCompanies();
  return companies.find((c) => Number(c.id) === Number(companyId)) || {};
}

function parseDocumentItems(rawItems) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw httpError("Agrega al menos un articulo al documento.");
  }
  if (rawItems.length > MAX_ITEMS) {
    throw httpError(`El documento admite maximo ${MAX_ITEMS} articulos.`);
  }
  return rawItems.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw httpError(`El articulo en la linea ${index + 1} no es valido.`);
    }
    assertAllowedFields(raw, ["code", "description", "quantity", "unit", "unitPrice"], "linea de documento");
    const code = sanitizeText(raw.code, 60);
    const description = sanitizeText(raw.description, 200);
    const unit = sanitizeText(raw.unit, 40) || "Metro";
    const quantity = Number(raw.quantity);
    const unitPrice = Number(raw.unitPrice);
    if (!code && !description) {
      throw httpError(`Indica el articulo o descripcion en la linea ${index + 1}.`);
    }
    if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 10_000_000) {
      throw httpError(`La cantidad de la linea ${index + 1} debe ser mayor a cero.`);
    }
    if (!Number.isFinite(unitPrice) || unitPrice < 0 || unitPrice > 999_999_999) {
      throw httpError(`El precio de la linea ${index + 1} no es valido.`);
    }
    const cleanQty = round3(quantity);
    const cleanPrice = round2(unitPrice);
    return {
      code: code || `ART-${index + 1}`,
      description: description || code,
      quantity: cleanQty,
      unit,
      unitPrice: cleanPrice,
      lineTotal: round2(cleanQty * cleanPrice),
    };
  });
}

function computeWeights(items) {
  let lbs = 0;
  let kg = 0;
  for (const item of items) {
    const unit = String(item.unit || "").trim().toLowerCase();
    if (/^(libra|libras|lb|lbs)$/.test(unit)) {
      lbs += item.quantity;
      kg += item.quantity * LB_TO_KG;
    } else if (/^(kilogramo|kilogramos|kilo|kilos|kg|kgs)$/.test(unit)) {
      kg += item.quantity;
      lbs += item.quantity * KG_TO_LB;
    }
  }
  return { totalLbs: round3(lbs), totalKg: round3(kg) };
}

function computeDocumentTotals(docKind, items, { discount = 0, taxRate = 0, taxAmount = null, operatingExpenses = 0 }) {
  const subtotal = round2(items.reduce((sum, item) => sum + item.lineTotal, 0));
  const cleanDiscount = round2(Math.max(0, Number(discount) || 0));
  const taxableBase = Math.max(0, round2(subtotal - cleanDiscount));
  const cleanTaxRate = Number.isFinite(Number(taxRate)) ? Math.min(100, Math.max(0, Number(taxRate))) : 0;
  const cleanTaxAmount =
    taxAmount !== null && taxAmount !== undefined && taxAmount !== ""
      ? round2(Math.max(0, Number(taxAmount) || 0))
      : round2(taxableBase * (cleanTaxRate / 100));
  const cleanExpenses = docKind === "sales_invoice" ? round2(Math.max(0, Number(operatingExpenses) || 0)) : 0;
  const total = round2(taxableBase + cleanTaxAmount + cleanExpenses);
  return {
    subtotal,
    discount: cleanDiscount,
    taxRate: cleanTaxRate,
    taxAmount: cleanTaxAmount,
    operatingExpenses: cleanExpenses,
    total,
  };
}

function publicDocument(row) {
  let items = [];
  try {
    items = JSON.parse(row.items_json);
  } catch {
    items = [];
  }
  return {
    id: Number(row.id),
    companyId: Number(row.company_id),
    docKind: row.doc_kind,
    docNumber: row.doc_number,
    referenceNumber: row.reference_number || "",
    invoiceType: row.invoice_type || "",
    captureDate: row.capture_date,
    partyCode: row.party_code || "",
    partyName: row.party_name,
    warehouse: row.warehouse || "",
    currencyCode: String(row.currency_code || "HNL").trim(),
    exchangeCountry: row.exchange_country || "Honduras",
    exchangeRate: Number(row.exchange_rate || 1),
    items: Array.isArray(items) ? items : [],
    subtotal: Number(row.subtotal || 0),
    discount: Number(row.discount || 0),
    taxRate: Number(row.tax_rate || 0),
    taxAmount: Number(row.tax_amount || 0),
    operatingExpenses: Number(row.operating_expenses || 0),
    total: Number(row.total || 0),
    totalLbs: Number(row.total_lbs || 0),
    totalKg: Number(row.total_kg || 0),
    status: row.status,
    notes: row.notes || "",
    createdBy: row.created_by_name || "",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function buildSummaryDatasetRow(doc, company) {
  const dateLabel = displayDate(doc.captureDate, company.locale || "es-HN");
  const totalStr = formatDocMoney(doc.total, doc.currencyCode, company.locale || "es-HN");
  const partyLabel = doc.partyCode ? `${doc.partyCode} - ${doc.partyName}` : doc.partyName;
  if (doc.docKind === "purchase_receipt") {
    return [
      doc.docNumber,
      partyLabel,
      doc.referenceNumber || "-",
      dateLabel,
      `${doc.items.length} art.`,
      `${formatQuantity(doc.totalLbs)} lb / ${formatQuantity(doc.totalKg)} kg`,
      totalStr,
      doc.status,
    ];
  }
  return [
    doc.docNumber,
    partyLabel,
    doc.invoiceType || "Factura local",
    dateLabel,
    totalStr,
    doc.status,
  ];
}

async function syncSummaryDataset(connection, user, companyId, docKind, company) {
  const { moduleKey, viewKey } = moduleViewForKind(docKind);
  const [rows] = await connection.query(
    "SELECT * FROM commercial_documents WHERE company_id = ? AND doc_kind = ? ORDER BY capture_date DESC, id DESC",
    [companyId, docKind]
  );
  const summaryRows = rows.map((row) => buildSummaryDatasetRow(publicDocument(row), company));
  await writeDatasetInTransaction(connection, user, companyId, moduleKey, viewKey, summaryRows);
}

async function appendKardexForDocument(connection, user, companyId, doc, company, { reverse = false } = {}) {
  if (doc.docKind === "sales_invoice" && (doc.status === "Borrador" || doc.status === "Anulada")) return;
  const kardexRows = await readDatasetForUpdate(connection, companyId, "inventarios", "kardex");
  const dateLabel = displayDate(doc.captureDate, company.locale || "es-HN");
  const isEntry = doc.docKind === "purchase_receipt" ? !reverse : reverse;
  const movementLabel =
    doc.docKind === "purchase_receipt"
      ? reverse
        ? "Reversion de entrada de compra"
        : "Entrada por compra"
      : reverse
        ? "Devolucion por anulacion de factura"
        : "Salida por factura";

  const newEntries = [];
  for (const item of doc.items) {
    const unit = unitShort(item.unit);
    const qtyLabel = `${formatQuantity(item.quantity)} ${unit}`.trim();
    const productLabel = `${item.code} - ${item.description}`;
    const prevKardex = [...newEntries, ...kardexRows].find(
      (k) => String(k?.[1] || "").startsWith(`${item.code} -`) || String(k?.[1] || "") === item.code
    );
    const prevBalance = prevKardex ? parseNumber(prevKardex[6]) : 0;
    const nextBalance = round3(prevBalance + (isEntry ? item.quantity : -item.quantity));
    newEntries.unshift([
      dateLabel,
      productLabel,
      doc.docNumber,
      movementLabel,
      isEntry ? qtyLabel : "-",
      isEntry ? "-" : qtyLabel,
      `${formatQuantity(nextBalance)} ${unit}`.trim(),
      formatDocMoney(item.unitPrice, doc.currencyCode, company.locale || "es-HN"),
    ]);
  }
  kardexRows.unshift(...newEntries);
  if (kardexRows.length > MAX_DATASET_ROWS) kardexRows.length = MAX_DATASET_ROWS;
  await writeDatasetInTransaction(connection, user, companyId, "inventarios", "kardex", kardexRows);
}

function validateDocumentPayload(body, docKind, company) {
  assertAllowedFields(body, ALLOWED_DOC_FIELDS, "documento comercial");
  const partyCode = sanitizeText(body.partyCode, 60);
  const partyName = sanitizeText(body.partyName, 200);
  if (!partyName) {
    throw httpError(docKind === "purchase_receipt" ? "Indica el nombre del proveedor." : "Indica el nombre del cliente.");
  }
  const captureDate = isIsoDate(body.captureDate) ? body.captureDate : businessDate();
  const referenceNumber = sanitizeText(body.referenceNumber, 80);
  const warehouse = sanitizeText(body.warehouse, 120) || (docKind === "purchase_receipt" ? "Almacen de recepcion" : "Almacen general");
  const currencyCode = String(body.currencyCode || company.currencyCode || "HNL").trim().toUpperCase();
  if (!CURRENCIES.includes(currencyCode)) {
    throw httpError("Selecciona una moneda valida (USD, HNL o MXN).");
  }
  const exchangeCountryRaw = sanitizeText(body.exchangeCountry, 20) || (company.countryCode === "MX" ? "Mexico" : "Honduras");
  const exchangeCountry = EXCHANGE_COUNTRIES.includes(exchangeCountryRaw) ? exchangeCountryRaw : "Honduras";
  const exchangeRate = Number(body.exchangeRate ?? 1);
  if (!Number.isFinite(exchangeRate) || exchangeRate <= 0 || exchangeRate > 100_000) {
    throw httpError("El tipo de cambio debe ser un numero mayor a cero.");
  }
  let invoiceType = "";
  let status;
  if (docKind === "sales_invoice") {
    invoiceType = sanitizeText(body.invoiceType, 40) || "Factura local";
    if (!INVOICE_TYPES.includes(invoiceType)) {
      throw httpError("Selecciona un tipo de factura valido (Factura local, Factura de transito interno o Factura de exportacion).");
    }
    status = sanitizeText(body.status, 30) || "Pagada";
    if (!INVOICE_STATUSES.includes(status)) {
      throw httpError("Selecciona un estado de factura valido.");
    }
  } else {
    status = sanitizeText(body.status, 30) || "Validada";
    if (!RECEIPT_STATUSES.includes(status)) {
      throw httpError("Selecciona un estado de recepcion valido.");
    }
  }
  const items = parseDocumentItems(body.items);
  const weights = computeWeights(items);
  const totals = computeDocumentTotals(docKind, items, {
    discount: body.discount,
    taxRate: body.taxRate ?? company.taxRate ?? 0,
    taxAmount: body.taxAmount,
    operatingExpenses: body.operatingExpenses,
  });
  const docNumber = sanitizeText(body.docNumber, 50);
  const notes = sanitizeText(body.notes, 500);
  return {
    docNumber,
    referenceNumber,
    invoiceType,
    captureDate,
    partyCode,
    partyName,
    warehouse,
    currencyCode,
    exchangeCountry,
    exchangeRate: Math.round(exchangeRate * 10000) / 10000,
    items,
    ...totals,
    ...weights,
    status,
    notes,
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

function computeListSummary(docKind, docs) {
  if (docKind === "sales_invoice") {
    const active = docs.filter((d) => d.status !== "Anulada");
    const byType = {
      "Factura local": { count: 0, total: 0 },
      "Factura de transito interno": { count: 0, total: 0 },
      "Factura de exportacion": { count: 0, total: 0 },
    };
    let grandTotal = 0;
    let totalLbs = 0;
    let totalKg = 0;
    for (const doc of active) {
      const key = byType[doc.invoiceType] ? doc.invoiceType : "Factura local";
      byType[key].count += 1;
      byType[key].total = round2(byType[key].total + doc.total);
      grandTotal = round2(grandTotal + doc.total);
      totalLbs = round3(totalLbs + doc.totalLbs);
      totalKg = round3(totalKg + doc.totalKg);
    }
    return {
      totalCount: docs.length,
      activeCount: active.length,
      grandTotal,
      totalLbs,
      totalKg,
      byType,
    };
  }
  let grandTotal = 0;
  let totalLbs = 0;
  let totalKg = 0;
  let totalItems = 0;
  for (const doc of docs) {
    grandTotal = round2(grandTotal + doc.total);
    totalLbs = round3(totalLbs + doc.totalLbs);
    totalKg = round3(totalKg + doc.totalKg);
    totalItems += doc.items.length;
  }
  return {
    totalCount: docs.length,
    grandTotal,
    totalLbs,
    totalKg,
    totalItems,
  };
}

async function listDocuments(user, query = {}) {
  await ensureRecordsTable();
  await ensureDocumentsTable();
  const docKind = String(query.kind || "purchase_receipt").trim();
  const { moduleKey, viewKey } = moduleViewForKind(docKind);
  requireModuleAccess(user, moduleKey, viewKey);
  const companyId = resolveTenantCompanyId(user, query.companyId);
  await assertActiveCompany(companyId);
  const { limit, offset } = parsePagination(query, 200, 1000);

  const conditions = ["company_id = ?", "doc_kind = ?"];
  const values = [companyId, docKind];
  if (query.invoiceType && INVOICE_TYPES.includes(query.invoiceType)) {
    conditions.push("invoice_type = ?");
    values.push(query.invoiceType);
  }
  if (query.status) {
    conditions.push("status = ?");
    values.push(sanitizeText(query.status, 30));
  }
  values.push(limit, offset);

  const [rows] = await pool.query(
    `SELECT * FROM commercial_documents WHERE ${conditions.join(" AND ")} ORDER BY capture_date DESC, id DESC LIMIT ? OFFSET ?`,
    values
  );
  const documents = rows.map(publicDocument);

  const [allRows] = await pool.query(
    "SELECT * FROM commercial_documents WHERE company_id = ? AND doc_kind = ?",
    [companyId, docKind]
  );
  const summary = computeListSummary(docKind, allRows.map(publicDocument));
  return { companyId, docKind, documents, summary };
}

async function getDocument(user, id, companyIdRaw) {
  await ensureRecordsTable();
  await ensureDocumentsTable();
  const companyId = resolveTenantCompanyId(user, companyIdRaw);
  await assertActiveCompany(companyId);
  const docId = Number(id);
  if (!Number.isSafeInteger(docId) || docId <= 0) throw httpError("El documento solicitado no es valido.");
  const [rows] = await pool.query("SELECT * FROM commercial_documents WHERE id = ? AND company_id = ? LIMIT 1", [docId, companyId]);
  if (!rows.length) throw httpError("El documento no existe en la empresa seleccionada.", 404);
  const doc = publicDocument(rows[0]);
  const { moduleKey, viewKey } = moduleViewForKind(doc.docKind);
  requireModuleAccess(user, moduleKey, viewKey);
  return doc;
}

async function createDocument(user, body = {}, ipAddress = "local") {
  await ensureRecordsTable();
  await ensureDocumentsTable();
  const docKind = String(body.docKind || "").trim();
  const { moduleKey, viewKey } = moduleViewForKind(docKind);
  requireAction(user, moduleKey, viewKey, 1);
  const companyId = resolveTenantCompanyId(user, body.companyId);
  await assertActiveCompany(companyId);
  const company = await companyById(companyId);
  const valid = validateDocumentPayload(body, docKind, company);

  const created = await withTransaction(user, async (connection) => {
    const seqKey = docKind === "purchase_receipt" ? "recepciones-num" : "facturas-num";
    const prefix = docKind === "purchase_receipt" ? "ENT" : "FAC";
    let docNumber = valid.docNumber;
    if (!docNumber) {
      const seq = await nextSequenceValue(connection, companyId, moduleKey, seqKey);
      docNumber = `${prefix}-${valid.captureDate.slice(0, 4)}-${String(seq).padStart(4, "0")}`;
    }
    try {
      await connection.query(
        `INSERT INTO commercial_documents (
          company_id, doc_kind, doc_number, reference_number, invoice_type, capture_date,
          party_code, party_name, warehouse, currency_code, exchange_country, exchange_rate,
          items_json, subtotal, discount, tax_rate, tax_amount, operating_expenses, total,
          total_lbs, total_kg, status, notes, created_by, created_by_name
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          companyId,
          docKind,
          docNumber,
          valid.referenceNumber,
          valid.invoiceType,
          valid.captureDate,
          valid.partyCode,
          valid.partyName,
          valid.warehouse,
          valid.currencyCode,
          valid.exchangeCountry,
          valid.exchangeRate,
          JSON.stringify(valid.items),
          valid.subtotal,
          valid.discount,
          valid.taxRate,
          valid.taxAmount,
          valid.operatingExpenses,
          valid.total,
          valid.totalLbs,
          valid.totalKg,
          valid.status,
          valid.notes,
          user.id,
          user.username || "",
        ]
      );
    } catch (error) {
      if (error.code === "23505") {
        throw httpError(`Ya existe un documento con el numero ${docNumber} en esta empresa.`, 409);
      }
      throw error;
    }
    const [saved] = await connection.query(
      "SELECT * FROM commercial_documents WHERE company_id = ? AND doc_kind = ? AND doc_number = ? LIMIT 1",
      [companyId, docKind, docNumber]
    );
    const doc = publicDocument(saved[0]);
    await syncSummaryDataset(connection, user, companyId, docKind, company);
    await appendKardexForDocument(connection, user, companyId, doc, company);
    return doc;
  });

  await logSecurityEvent({
    companyId,
    userId: user.id,
    action: docKind === "purchase_receipt" ? "PURCHASE_RECEIPT_CREATED" : "SALES_INVOICE_CREATED",
    severity: "INFO",
    ipAddress,
    details: { docNumber: created.docNumber, total: created.total, currency: created.currencyCode, items: created.items.length },
  });
  return created;
}

async function updateDocument(user, id, body = {}, ipAddress = "local") {
  await ensureRecordsTable();
  await ensureDocumentsTable();
  const companyId = resolveTenantCompanyId(user, body.companyId);
  await assertActiveCompany(companyId);
  const company = await companyById(companyId);
  const docId = Number(id);
  if (!Number.isSafeInteger(docId) || docId <= 0) throw httpError("El documento solicitado no es valido.");

  const [existingRows] = await pool.query("SELECT * FROM commercial_documents WHERE id = ? AND company_id = ? LIMIT 1", [docId, companyId]);
  if (!existingRows.length) throw httpError("El documento no existe en la empresa seleccionada.", 404);
  const current = publicDocument(existingRows[0]);
  const { moduleKey, viewKey } = moduleViewForKind(current.docKind);
  requireAction(user, moduleKey, viewKey, 2);

  const valid = validateDocumentPayload({ ...body, docKind: current.docKind }, current.docKind, company);
  const docNumber = valid.docNumber || current.docNumber;

  const updated = await withTransaction(user, async (connection) => {
    await connection.query(
      `UPDATE commercial_documents SET
        doc_number = ?, reference_number = ?, invoice_type = ?, capture_date = ?,
        party_code = ?, party_name = ?, warehouse = ?, currency_code = ?,
        exchange_country = ?, exchange_rate = ?, items_json = ?, subtotal = ?,
        discount = ?, tax_rate = ?, tax_amount = ?, operating_expenses = ?,
        total = ?, total_lbs = ?, total_kg = ?, status = ?, notes = ?,
        updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND company_id = ?`,
      [
        docNumber,
        valid.referenceNumber,
        valid.invoiceType,
        valid.captureDate,
        valid.partyCode,
        valid.partyName,
        valid.warehouse,
        valid.currencyCode,
        valid.exchangeCountry,
        valid.exchangeRate,
        JSON.stringify(valid.items),
        valid.subtotal,
        valid.discount,
        valid.taxRate,
        valid.taxAmount,
        valid.operatingExpenses,
        valid.total,
        valid.totalLbs,
        valid.totalKg,
        valid.status,
        valid.notes,
        docId,
        companyId,
      ]
    );
    const [saved] = await connection.query("SELECT * FROM commercial_documents WHERE id = ? AND company_id = ? LIMIT 1", [docId, companyId]);
    const doc = publicDocument(saved[0]);
    await syncSummaryDataset(connection, user, companyId, current.docKind, company);
    return doc;
  });

  await logSecurityEvent({
    companyId,
    userId: user.id,
    action: current.docKind === "purchase_receipt" ? "PURCHASE_RECEIPT_UPDATED" : "SALES_INVOICE_UPDATED",
    severity: "INFO",
    ipAddress,
    details: { id: updated.id, docNumber: updated.docNumber, total: updated.total },
  });
  return updated;
}

async function deleteDocument(user, id, companyIdRaw, ipAddress = "local") {
  await ensureRecordsTable();
  await ensureDocumentsTable();
  const companyId = resolveTenantCompanyId(user, companyIdRaw);
  await assertActiveCompany(companyId);
  const company = await companyById(companyId);
  const docId = Number(id);
  if (!Number.isSafeInteger(docId) || docId <= 0) throw httpError("El documento solicitado no es valido.");

  const [existingRows] = await pool.query("SELECT * FROM commercial_documents WHERE id = ? AND company_id = ? LIMIT 1", [docId, companyId]);
  if (!existingRows.length) throw httpError("El documento no existe en la empresa seleccionada.", 404);
  const current = publicDocument(existingRows[0]);
  const { moduleKey, viewKey } = moduleViewForKind(current.docKind);
  requireAction(user, moduleKey, viewKey, 3);

  await withTransaction(user, async (connection) => {
    await connection.query("DELETE FROM commercial_documents WHERE id = ? AND company_id = ?", [docId, companyId]);
    await syncSummaryDataset(connection, user, companyId, current.docKind, company);
    await appendKardexForDocument(connection, user, companyId, current, company, { reverse: true });
  });

  await logSecurityEvent({
    companyId,
    userId: user.id,
    action: current.docKind === "purchase_receipt" ? "PURCHASE_RECEIPT_DELETED" : "SALES_INVOICE_DELETED",
    severity: "WARN",
    ipAddress,
    details: { id: docId, docNumber: current.docNumber },
  });
  return { deleted: true, id: docId };
}

module.exports = {
  CURRENCIES,
  DOC_KINDS,
  EXCHANGE_COUNTRIES,
  INVOICE_STATUSES,
  INVOICE_TYPES,
  RECEIPT_STATUSES,
  createDocument,
  deleteDocument,
  ensureDocumentsTable,
  getDocument,
  listDocuments,
  updateDocument,
};
