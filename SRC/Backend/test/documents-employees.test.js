process.env.SUPABASE_DB_URL = "local";
process.env.NODE_ENV = "test";
process.env.PASSWORD_PEPPER = "test-pepper-secret-2026";

const test = require("node:test");
const assert = require("node:assert/strict");
const { ensureAuthTables } = require("../config/db");
const { getDataset } = require("../modules/records");
const { createEmployee, updateEmployee } = require("../modules/employees");
const { createDocument, deleteDocument, listDocuments, updateDocument } = require("../modules/documents");

const admin = { id: 1, username: "admin", role: "Administrador", isGlobalAdmin: true, companyId: 1 };

test.before(async () => {
  await ensureAuthTables();
});

test("Empleados: soporta area operativa Produccion y tipo Permanente / Eventual", async () => {
  const created = await createEmployee(admin, {
    companyId: 1,
    firstName: "Carlos",
    lastName: "Mendez",
    email: "carlos.produccion@vicmar.hn",
    position: "Operador de Corte",
    branch: "Bodega Central",
    systemRole: "Produccion",
    employmentType: "Eventual",
  });
  assert.equal(created.systemRole, "Produccion");
  assert.equal(created.employmentType, "Eventual");

  const updated = await updateEmployee(admin, created.id, {
    firstName: "Carlos",
    lastName: "Mendez",
    email: "carlos.produccion@vicmar.hn",
    position: "Supervisor de Produccion",
    branch: "Bodega Central",
    systemRole: "Produccion",
    employmentType: "Permanente",
  });
  assert.equal(updated.employmentType, "Permanente");

  await assert.rejects(
    createEmployee(admin, {
      companyId: 1,
      firstName: "Ana",
      lastName: "Lopez",
      email: "ana.invalida@vicmar.hn",
      position: "Auxiliar",
      branch: "Bodega Central",
      systemRole: "Produccion",
      employmentType: "TemporalInvalido",
    }),
    /Permanente o Eventual/i
  );
});

test("Compras Recepcion: captura multi-articulo, moneda USD/HNL/MXN, TC, totales, libras/kilos y Kardex", async () => {
  const receipt = await createDocument(admin, {
    companyId: 1,
    docKind: "purchase_receipt",
    referenceNumber: "FAC-PROV-9001",
    captureDate: "2026-05-10",
    partyCode: "PRV-001",
    partyName: "Textiles del Norte",
    warehouse: "Almacen de recepcion",
    currencyCode: "USD",
    exchangeCountry: "Honduras",
    exchangeRate: 24.75,
    discount: 10,
    taxRate: 15,
    status: "Validada",
    items: [
      { code: "SHIF-01", description: "Shifon Azul", quantity: 100, unit: "Libra", unitPrice: 2.5 },
      { code: "WIP-02", description: "Wipers Industriales", quantity: 10, unit: "Kilogramo", unitPrice: 5 },
    ],
  });

  assert.match(receipt.docNumber, /^ENT-2026-\d{4}$/);
  assert.equal(receipt.items.length, 2);
  assert.equal(receipt.subtotal, 300); // 250 + 50
  assert.equal(receipt.discount, 10);
  assert.equal(receipt.taxAmount, 43.5); // (300 - 10) * 15%
  assert.equal(receipt.total, 333.5);
  assert.equal(receipt.currencyCode, "USD");
  assert.equal(receipt.exchangeCountry, "Honduras");
  assert.equal(receipt.exchangeRate, 24.75);
  // 100 lb + 10 kg (22.046 lb) = 122.046 lb; 100 lb (45.359 kg) + 10 kg = 55.359 kg
  assert.ok(Math.abs(receipt.totalLbs - 122.046) < 0.01);
  assert.ok(Math.abs(receipt.totalKg - 55.359) < 0.01);

  const kardex = await getDataset(admin, { module: "inventarios", view: "kardex", companyId: 1 });
  assert.ok(kardex.rows.some((r) => r[2] === receipt.docNumber && r[3] === "Entrada por compra"));

  const listed = await listDocuments(admin, { companyId: 1, kind: "purchase_receipt" });
  assert.equal(listed.documents.length, 1);
  assert.equal(listed.summary.totalCount, 1);
  assert.ok(Math.abs(listed.summary.totalLbs - 122.046) < 0.01);
});

test("Facturacion: 3 tipos de factura, precios libres, gastos operativos y acumulados por tipo", async () => {
  const f1 = await createDocument(admin, {
    companyId: 1,
    docKind: "sales_invoice",
    invoiceType: "Factura local",
    captureDate: "2026-05-11",
    partyCode: "CLI-001",
    partyName: "Confecciones Centro",
    currencyCode: "HNL",
    exchangeCountry: "Honduras",
    exchangeRate: 1,
    discount: 50,
    taxRate: 15,
    operatingExpenses: 120,
    status: "Pagada",
    items: [
      { code: "FELP-10", description: "Felpa Gris", quantity: 20, unit: "Libra", unitPrice: 45 },
      { code: "PIQ-05", description: "Pique Blanco", quantity: 10, unit: "Pieza", unitPrice: 30 },
    ],
  });
  // subtotal = 900 + 300 = 1200; base = 1150; tax = 172.5; expenses = 120; total = 1442.5
  assert.equal(f1.subtotal, 1200);
  assert.equal(f1.operatingExpenses, 120);
  assert.equal(f1.total, 1442.5);

  const f2 = await createDocument(admin, {
    companyId: 1,
    docKind: "sales_invoice",
    invoiceType: "Factura de transito interno",
    captureDate: "2026-05-11",
    partyCode: "CLI-002",
    partyName: "Maquila Norte",
    currencyCode: "USD",
    exchangeCountry: "Honduras",
    exchangeRate: 24.75,
    taxRate: 0,
    operatingExpenses: 25,
    status: "Pendiente",
    items: [{ code: "CARD-01", description: "Cardigan Negro", quantity: 50, unit: "Libra", unitPrice: 4 }],
  });
  assert.equal(f2.total, 225);

  const f3 = await createDocument(admin, {
    companyId: 1,
    docKind: "sales_invoice",
    invoiceType: "Factura de exportacion",
    captureDate: "2026-05-12",
    partyCode: "CLI-003",
    partyName: "Textiles MX SA",
    currencyCode: "MXN",
    exchangeCountry: "Mexico",
    exchangeRate: 19.85,
    taxRate: 0,
    operatingExpenses: 500,
    status: "Pagada",
    items: [{ code: "WIP-02", description: "Wipers Industriales", quantity: 100, unit: "Kilogramo", unitPrice: 30 }],
  });
  assert.equal(f3.total, 3500);

  const listed = await listDocuments(admin, { companyId: 1, kind: "sales_invoice" });
  assert.equal(listed.summary.byType["Factura local"].count, 1);
  assert.equal(listed.summary.byType["Factura local"].total, 1442.5);
  assert.equal(listed.summary.byType["Factura de transito interno"].count, 1);
  assert.equal(listed.summary.byType["Factura de transito interno"].total, 225);
  assert.equal(listed.summary.byType["Factura de exportacion"].count, 1);
  assert.equal(listed.summary.byType["Factura de exportacion"].total, 3500);

  // Actualizar y eliminar
  const updated = await updateDocument(admin, f2.id, {
    companyId: 1,
    docKind: "sales_invoice",
    docNumber: f2.docNumber,
    invoiceType: f2.invoiceType,
    captureDate: f2.captureDate,
    partyCode: f2.partyCode,
    partyName: f2.partyName,
    currencyCode: f2.currencyCode,
    exchangeCountry: f2.exchangeCountry,
    exchangeRate: f2.exchangeRate,
    taxRate: 0,
    operatingExpenses: 50,
    status: "Pagada",
    items: [{ code: "CARD-01", description: "Cardigan Negro", quantity: 50, unit: "Libra", unitPrice: 4 }],
  });
  assert.equal(updated.total, 250);

  const deleted = await deleteDocument(admin, f2.id, 1);
  assert.equal(deleted.deleted, true);
});
