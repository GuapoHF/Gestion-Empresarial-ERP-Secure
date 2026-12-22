// Comparativo de inventario por dia, semana o mes.
//
// Cada vez que se guarda el catalogo de productos (a mano, desde el Punto de Venta o por una
// correccion de nota) se guarda una "foto" completa del inventario de ese dia. El comparativo
// toma, para cada periodo, la ultima foto disponible y la compara con el periodo anterior.

const pool = require("../config/connection");
const { requireModuleAccess, resolveTenantCompanyId } = require("../config/permissions");
const { sanitizeText } = require("../config/validator");
const { assertActiveCompany, ensureRecordsTable, onDatasetSaved } = require("./records");
const { ensureSalesNotesTables } = require("./sales-notes");
const { businessDate, isIsoDate, parseNumber, round2 } = require("./business-format");

const MAX_PERIODS = 60;
const GRANULARITIES = ["day", "week", "month"];
const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

let inventoryTablesPromise = null;

async function ensureInventoryTables() {
  if (!inventoryTablesPromise) {
    inventoryTablesPromise = (async () => {
      await pool.query(`CREATE TABLE IF NOT EXISTS inventory_snapshots (
        id BIGSERIAL PRIMARY KEY,
        company_id INT NOT NULL,
        snapshot_date VARCHAR(10) NOT NULL,
        product_code VARCHAR(60) NOT NULL,
        product_name VARCHAR(200) NOT NULL,
        category VARCHAR(120) NOT NULL DEFAULT '',
        unit VARCHAR(40) NOT NULL DEFAULT '',
        quantity DECIMAL(18,3) NOT NULL DEFAULT 0,
        unit_price DECIMAL(18,2) NOT NULL DEFAULT 0,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`);
      await pool.query(
        "CREATE INDEX IF NOT EXISTS idx_inventory_snapshots_company_date ON inventory_snapshots (company_id, snapshot_date)"
      ).catch(() => {});
    })().catch((error) => {
      inventoryTablesPromise = null;
      throw error;
    });
  }
  return inventoryTablesPromise;
}

function isNewProductRow(row) {
  return Array.isArray(row) && row.length >= 9 && /^(activo|inactivo|bajo minimo)/i.test(String(row[7] || ""));
}

function productFromRow(row) {
  const newFormat = isNewProductRow(row);
  return {
    code: sanitizeText(row[0], 60) || "SIN-CODIGO",
    name: sanitizeText(row[1], 200) || "Producto sin nombre",
    category: sanitizeText(row[2], 120),
    unit: sanitizeText(row[3], 40),
    quantity: newFormat ? 0 : Math.round(parseNumber(row[4]) * 1000) / 1000,
    unitPrice: round2(parseNumber(newFormat ? row[4] : row[5])),
  };
}

// Reemplaza la foto del dia con el estado actual del catalogo de productos.
async function writeSnapshot(connection, companyId, productRows, date = businessDate()) {
  await ensureInventoryTables();
  await connection.query("DELETE FROM inventory_snapshots WHERE company_id = ? AND snapshot_date = ?", [companyId, date]);
  const products = productRows.filter((row) => Array.isArray(row)).map(productFromRow);
  for (let start = 0; start < products.length; start += 200) {
    const chunk = products.slice(start, start + 200);
    const placeholders = chunk.map(() => "(?, ?, ?, ?, ?, ?, ?, ?)").join(", ");
    const values = chunk.flatMap((p) => [companyId, date, p.code, p.name, p.category, p.unit, p.quantity, p.unitPrice]);
    await connection.query(
      `INSERT INTO inventory_snapshots (company_id, snapshot_date, product_code, product_name, category, unit, quantity, unit_price)
       VALUES ${placeholders}`,
      values
    );
  }
}

onDatasetSaved(async (connection, companyId, moduleKey, viewKey, rows) => {
  if (moduleKey === "inventarios" && viewKey === "productos") {
    await writeSnapshot(connection, companyId, rows);
  }
});

// Si hoy aun no hay foto (nadie ha modificado el inventario), se toma una del estado actual.
async function ensureTodaySnapshot(companyId) {
  const today = businessDate();
  const [existing] = await pool.query(
    "SELECT COUNT(*) total FROM inventory_snapshots WHERE company_id = ? AND snapshot_date = ?",
    [companyId, today]
  );
  if (Number(existing[0]?.total) > 0) return;
  const [datasets] = await pool.query(
    "SELECT rows_json FROM business_datasets WHERE company_id = ? AND module_key = 'inventarios' AND view_key = 'productos' LIMIT 1",
    [companyId]
  );
  if (!datasets.length) return;
  let rows = [];
  try {
    rows = JSON.parse(datasets[0].rows_json);
  } catch {
    rows = [];
  }
  if (!Array.isArray(rows) || !rows.length) return;
  const connection = await pool.getConnection({ companyId });
  try {
    await connection.beginTransaction();
    await writeSnapshot(connection, companyId, rows, today);
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

function addDays(isoDate, days) {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function shortLabel(isoDate) {
  const [, month, day] = isoDate.split("-").map(Number);
  return `${day} ${MONTHS[month - 1]}`;
}

function buildPeriods(granularity, from, to) {
  const periods = [];
  let cursor = from;
  if (granularity === "week") {
    const weekday = new Date(`${from}T00:00:00Z`).getUTCDay();
    cursor = addDays(from, -((weekday + 6) % 7)); // lunes de esa semana
  } else if (granularity === "month") {
    cursor = `${from.slice(0, 7)}-01`;
  }
  while (cursor <= to && periods.length < MAX_PERIODS) {
    let end;
    let label;
    if (granularity === "day") {
      end = cursor;
      label = `${shortLabel(cursor)} ${cursor.slice(0, 4)}`;
    } else if (granularity === "week") {
      end = addDays(cursor, 6);
      label = `${shortLabel(cursor)} - ${shortLabel(end)}`;
    } else {
      const [year, month] = cursor.split("-").map(Number);
      const next = month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, "0")}-01`;
      end = addDays(next, -1);
      label = `${MONTHS[month - 1]} ${year}`;
    }
    periods.push({ key: cursor, label, start: cursor, end });
    cursor = addDays(end, 1);
  }
  return periods;
}

function defaultRange(granularity, today) {
  if (granularity === "day") return { from: addDays(today, -13), to: today };
  if (granularity === "week") return { from: addDays(today, -7 * 7), to: today };
  const [year, month] = today.split("-").map(Number);
  const start = new Date(Date.UTC(year, month - 1 - 5, 1)).toISOString().slice(0, 10);
  return { from: start, to: today };
}

async function soldQuantitiesByPeriod(companyId, periods) {
  await ensureSalesNotesTables();
  const first = periods[0].start;
  const last = periods[periods.length - 1].end;
  const [notes] = await pool.query(
    `SELECT note_date, items_json FROM sales_notes
     WHERE company_id = ? AND status <> 'Cancelada' AND note_date >= ? AND note_date <= ?`,
    [companyId, first, last]
  );
  const sold = new Map(); // code -> Map(periodKey -> qty)
  for (const note of notes) {
    const period = periods.find((p) => note.note_date >= p.start && note.note_date <= p.end);
    if (!period) continue;
    let items = [];
    try {
      items = JSON.parse(note.items_json);
    } catch {
      items = [];
    }
    for (const item of Array.isArray(items) ? items : []) {
      const byPeriod = sold.get(item.code) || new Map();
      byPeriod.set(period.key, (byPeriod.get(period.key) || 0) + Number(item.quantity || 0));
      sold.set(item.code, byPeriod);
    }
  }
  return sold;
}

async function getInventoryComparison(user, query = {}) {
  await ensureRecordsTable();
  await ensureInventoryTables();
  requireModuleAccess(user, "inventarios", "comparativo");
  const companyId = resolveTenantCompanyId(user, query.companyId);
  await assertActiveCompany(companyId);

  const granularity = GRANULARITIES.includes(query.granularity) ? query.granularity : "week";
  const today = businessDate();
  const defaults = defaultRange(granularity, today);
  let from = isIsoDate(query.from) ? query.from : defaults.from;
  let to = isIsoDate(query.to) ? query.to : defaults.to;
  if (to > today) to = today;
  if (from > to) [from, to] = [to, from];

  await ensureTodaySnapshot(companyId);
  const periods = buildPeriods(granularity, from, to);
  const truncated = periods.length >= MAX_PERIODS && periods[periods.length - 1].end < to;

  const [dateRows] = await pool.query(
    "SELECT DISTINCT snapshot_date FROM inventory_snapshots WHERE company_id = ? AND snapshot_date <= ? ORDER BY snapshot_date",
    [companyId, periods.length ? periods[periods.length - 1].end : to]
  );
  const snapshotDates = dateRows.map((row) => row.snapshot_date);

  // Para cada periodo se usa la ultima foto disponible hasta su cierre (o hasta hoy si sigue en curso).
  for (const period of periods) {
    const limit = period.end < today ? period.end : today;
    let closing = null;
    for (const date of snapshotDates) {
      if (date <= limit) closing = date;
      else break;
    }
    period.snapshotDate = closing;
    period.inProgress = period.end >= today;
  }

  const neededDates = [...new Set(periods.map((p) => p.snapshotDate).filter(Boolean))];
  const snapshotsByDate = new Map();
  for (let start = 0; start < neededDates.length; start += 50) {
    const chunk = neededDates.slice(start, start + 50);
    const [rows] = await pool.query(
      `SELECT snapshot_date, product_code, product_name, category, unit, quantity, unit_price
       FROM inventory_snapshots WHERE company_id = ? AND snapshot_date IN (${chunk.map(() => "?").join(", ")})`,
      [companyId, ...chunk]
    );
    for (const row of rows) {
      const map = snapshotsByDate.get(row.snapshot_date) || new Map();
      const existing = map.get(row.product_code);
      const quantity = Number(row.quantity) + (existing ? existing.quantity : 0);
      map.set(row.product_code, {
        code: row.product_code,
        name: row.product_name,
        category: row.category,
        unit: row.unit,
        quantity,
        unitPrice: Number(row.unit_price),
      });
      snapshotsByDate.set(row.snapshot_date, map);
    }
  }

  const sold = periods.length ? await soldQuantitiesByPeriod(companyId, periods) : new Map();
  const productSearch = sanitizeText(query.product || "", 120).toLowerCase();
  const category = sanitizeText(query.category || "", 120);

  const catalog = new Map();
  for (const map of snapshotsByDate.values()) {
    for (const product of map.values()) catalog.set(product.code, product);
  }
  const categories = [...new Set([...catalog.values()].map((p) => p.category).filter(Boolean))].sort();

  const products = [...catalog.values()]
    .filter((p) => !productSearch || `${p.code} ${p.name}`.toLowerCase().includes(productSearch))
    .filter((p) => !category || p.category === category)
    .sort((a, b) => a.name.localeCompare(b.name, "es"))
    .map((product) => ({
      code: product.code,
      name: product.name,
      category: product.category,
      unit: product.unit,
      values: periods.map((period) => {
        const snap = period.snapshotDate ? snapshotsByDate.get(period.snapshotDate)?.get(product.code) : null;
        const soldQty = sold.get(product.code)?.get(period.key) || 0;
        if (!snap) return { quantity: null, value: null, sold: round2(soldQty) };
        return { quantity: snap.quantity, value: round2(snap.quantity * snap.unitPrice), sold: round2(soldQty) };
      }),
    }));

  const summary = periods.map((period, index) => {
    let quantity = 0;
    let value = 0;
    let soldTotal = 0;
    let count = 0;
    for (const product of products) {
      const cell = product.values[index];
      soldTotal += cell.sold || 0;
      if (cell.quantity === null) continue;
      quantity += cell.quantity;
      value += cell.value;
      count += 1;
    }
    return {
      key: period.key,
      label: period.label,
      start: period.start,
      end: period.end,
      snapshotDate: period.snapshotDate,
      inProgress: period.inProgress,
      totalQuantity: Math.round(quantity * 1000) / 1000,
      totalValue: round2(value),
      totalSold: round2(soldTotal),
      productCount: count,
    };
  });

  return {
    companyId,
    granularity,
    from,
    to,
    today,
    truncated,
    firstSnapshotDate: snapshotDates[0] || null,
    categories,
    periods: summary,
    products,
  };
}

module.exports = { ensureInventoryTables, getInventoryComparison, writeSnapshot };
