process.env.SUPABASE_DB_URL = "local";
process.env.NODE_ENV = "test";
process.env.PASSWORD_PEPPER = "test-pepper-secret-2026";

const test = require("node:test");
const assert = require("node:assert/strict");
const { ensureAuthTables } = require("../config/db");
const { getDataset, saveDataset } = require("../modules/records");
const { getInventoryComparison } = require("../modules/inventory");
const { cancelSalesNote, correctSalesNote, createSalesNote, getSalesNote } = require("../modules/sales-notes");

const admin = { id: 1, username: "admin", role: "Administrador", isGlobalAdmin: true, companyId: 1 };
const cashier = {
  id: 2,
  username: "cajero",
  role: "Ventas",
  isGlobalAdmin: false,
  companyId: 1,
  permissions: { ventas: { actions: [true, true, false, false], views: ["pos", "notas"] } },
};
const otherCompanyCashier = { ...cashier, id: 3, companyId: 2 };

async function stock(code) {
  const dataset = await getDataset(admin, { module: "inventarios", view: "productos", companyId: 1 });
  return Number(dataset.rows.find((row) => row[0] === code)[4]);
}

test.before(async () => {
  await ensureAuthTables();
  await saveDataset(admin, {
    moduleKey: "inventarios",
    viewKey: "productos",
    companyId: 1,
    rows: [
      ["TELA-00001", "Gabardina azul", "Algodon", "Metro", "100", "L 50", "Activo"],
      ["TELA-00002", "Lino blanco", "Lino", "Metro", "40", "L 80", "Activo"],
    ],
  });
});

test("Venta de mostrador: descuenta inventario, registra kardex y factura", async () => {
  const note = await createSalesNote(cashier, {
    companyId: 1,
    paymentMethod: "Efectivo",
    taxName: "ISV",
    taxRate: 15,
    items: [{ code: "TELA-00001", quantity: 2.5 }, { code: "TELA-00002", quantity: 1 }],
  });
  assert.match(note.folio, /^NV-\d{4}-000001$/);
  assert.equal(note.subtotal, 205);
  assert.equal(note.total, 235.75);
  assert.equal(await stock("TELA-00001"), 97.5);
  const kardex = await getDataset(admin, { module: "inventarios", view: "kardex", companyId: 1 });
  assert.equal(kardex.rows.length, 2);
  const invoices = await getDataset(admin, { module: "ventas", view: "facturas", companyId: 1 });
  assert.equal(invoices.rows[0][0], note.invoiceNumber);
});

test("El precio lo define el inventario, no el navegador", async () => {
  await assert.rejects(
    createSalesNote(cashier, { companyId: 1, paymentMethod: "Efectivo", items: [{ code: "TELA-00001", quantity: 1, price: 0.01 }] }),
    /no permitido/i
  );
});

test("Correccion: requiere permiso de editar y motivo, ajusta solo la diferencia y guarda historial", async () => {
  await assert.rejects(
    correctSalesNote(cashier, 1, { companyId: 1, items: [{ code: "TELA-00001", quantity: 1 }], reason: "Error de captura" }),
    /permiso/i
  );
  await assert.rejects(
    correctSalesNote(admin, 1, { companyId: 1, items: [{ code: "TELA-00001", quantity: 1 }], reason: "x" }),
    /motivo/i
  );
  const corrected = await correctSalesNote(admin, 1, {
    companyId: 1,
    items: [{ code: "TELA-00001", quantity: 1, price: 50 }, { code: "TELA-00002", quantity: 1, price: 70 }],
    reason: "Se capturaron 2.5 m en lugar de 1 m",
  });
  assert.equal(corrected.status, "Corregida");
  assert.equal(corrected.version, 2);
  assert.equal(corrected.total, 138);
  assert.equal(corrected.revisions.length, 1);
  assert.equal(corrected.revisions[0].previous.total, 235.75);
  assert.equal(await stock("TELA-00001"), 99);
  const invoices = await getDataset(admin, { module: "ventas", view: "facturas", companyId: 1 });
  assert.match(invoices.rows[0][4], /138/);
});

test("Cancelacion: devuelve el inventario, anula la factura y no permite corregir despues", async () => {
  const cancelled = await cancelSalesNote(admin, 1, { companyId: 1, reason: "Venta duplicada" });
  assert.equal(cancelled.status, "Cancelada");
  assert.equal(await stock("TELA-00001"), 100);
  assert.equal(await stock("TELA-00002"), 40);
  const invoices = await getDataset(admin, { module: "ventas", view: "facturas", companyId: 1 });
  assert.equal(invoices.rows[0][5], "Anulada");
  await assert.rejects(
    correctSalesNote(admin, 1, { companyId: 1, items: [{ code: "TELA-00001", quantity: 1 }], reason: "Otro intento" }),
    /cancelada/i
  );
});

test("Aislamiento por empresa: no se puede ver una nota de otra empresa", async () => {
  await assert.rejects(getSalesNote(otherCompanyCashier, 1, 1), /Anti-IDOR|autorizacion/i);
  await assert.rejects(getSalesNote(otherCompanyCashier, 1), /no existe/i);
});

test("Comparativo de inventario: agrupa por semana y mes con la foto diaria", async () => {
  const weekly = await getInventoryComparison(admin, { companyId: 1, granularity: "week" });
  assert.equal(weekly.granularity, "week");
  const last = weekly.periods.at(-1);
  assert.ok(last.snapshotDate, "El periodo actual debe tener foto del inventario");
  assert.equal(last.totalQuantity, 140);
  assert.equal(last.totalValue, 100 * 50 + 40 * 80);
  const monthly = await getInventoryComparison(admin, { companyId: 1, granularity: "month", from: "2026-01-01", to: "2026-03-31" });
  assert.deepEqual(monthly.periods.map((p) => p.key), ["2026-01-01", "2026-02-01", "2026-03-01"]);
});

test("Mas de 500 filas: la lectura devuelve todo y no se pierden registros al guardar", async () => {
  const rows = Array.from({ length: 750 }, (_, i) => ["Banco", `Ref ${i}`, "Concepto", "L 1", "L 0", "Pendiente", "Pendiente"]);
  await saveDataset(admin, { moduleKey: "contabilidad", viewKey: "bancos", companyId: 1, rows });
  const dataset = await getDataset(admin, { module: "contabilidad", view: "bancos", companyId: 1 });
  assert.equal(dataset.rows.length, 750);
});

test("Un usuario de solo consulta no puede sobrescribir datos", async () => {
  const viewer = { ...cashier, id: 9, permissions: { inventarios: { actions: [true, false, false, false], views: ["productos"] } }, role: "Inventarios" };
  await assert.rejects(
    saveDataset(viewer, { moduleKey: "inventarios", viewKey: "productos", companyId: 1, rows: [] }),
    /solo permite consultar/i
  );
});
