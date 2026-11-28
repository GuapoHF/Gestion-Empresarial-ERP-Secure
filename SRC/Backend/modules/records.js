const pool = require("../config/connection");
const { listCompanies } = require("../config/db");
const { canPerformAction, requireModuleAccess, resolveTenantCompanyId } = require("../config/permissions");
const { logSecurityEvent } = require("../config/audit");
const {
  assertAllowedFields,
  httpError,
  parsePagination,
  sanitizeText,
  validateModuleAndView,
} = require("../config/validator");

let recordsTablePromise = null;

// Limite de filas por conjunto. Antes era 500 y, al superarlo, la lectura paginada devolvia
// solo una parte y el siguiente guardado sobrescribia (borraba) el resto.
const MAX_DATASET_ROWS = 20000;

// Hooks que se ejecutan dentro de la misma transaccion cuando se guarda un conjunto
// (ej. foto diaria de inventario para el comparativo semanal/mensual).
const afterSaveHooks = [];
function onDatasetSaved(hook) {
  afterSaveHooks.push(hook);
}
async function runAfterSaveHooks(connection, companyId, moduleKey, viewKey, rows) {
  for (const hook of afterSaveHooks) {
    await hook(connection, companyId, moduleKey, viewKey, rows);
  }
}

async function assertActiveCompany(companyId) {
  const companies = await listCompanies();
  if (!companies.some((c) => Number(c.id) === Number(companyId))) {
    throw new Error("La empresa seleccionada no esta disponible.");
  }
}

async function ensureRecordsTable() {
  if (!recordsTablePromise) {
    recordsTablePromise = (async () => {
      await pool.query(`CREATE TABLE IF NOT EXISTS business_datasets (
        id BIGSERIAL PRIMARY KEY,
        company_id INT NOT NULL,
        module_key VARCHAR(40) NOT NULL,
        view_key VARCHAR(40) NOT NULL,
        rows_json TEXT NOT NULL,
        updated_by INT NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT uq_business_dataset UNIQUE (company_id, module_key, view_key)
      )`);
      await pool.query(`CREATE TABLE IF NOT EXISTS sync_applied_ops (
        company_id INT NOT NULL,
        op_id VARCHAR(64) NOT NULL,
        applied_by INT NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (company_id, op_id)
      )`);
      await pool.query(`CREATE TABLE IF NOT EXISTS business_serial_sequences (
        company_id INT NOT NULL, module_key VARCHAR(40) NOT NULL, view_key VARCHAR(40) NOT NULL,
        next_value BIGINT NOT NULL DEFAULT 1, updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (company_id, module_key, view_key)
      )`);
    })().catch((error) => {
      recordsTablePromise = null;
      throw error;
    });
  }
  return recordsTablePromise;
}

function serialPrefix(moduleKey, viewKey) {
  const part = (value) => value.replace(/[^a-z0-9]/gi, "").slice(0, 3).toUpperCase().padEnd(3, "X");
  return `SER-${part(moduleKey)}-${part(viewKey)}-`;
}

async function assignSerialNumbers(connection, companyId, moduleKey, viewKey, rows) {
  const prefix = serialPrefix(moduleKey, viewKey);
  await connection.query(
    `INSERT INTO business_serial_sequences (company_id, module_key, view_key, next_value)
     VALUES (?, ?, ?, 1) ON CONFLICT (company_id, module_key, view_key) DO NOTHING RETURNING next_value`,
    [companyId, moduleKey, viewKey]
  );
  const [sequences] = await connection.query(
    `SELECT next_value FROM business_serial_sequences
     WHERE company_id = ? AND module_key = ? AND view_key = ? FOR UPDATE`,
    [companyId, moduleKey, viewKey]
  );
  let nextValue = Number(sequences[0].next_value);
  const used = new Set();
  const numberedRows = rows.map((row) => {
    const values = [...row];
    const candidate = String(values.at(-1) || "");
    if (new RegExp(`^${prefix}\\d{6,}$`).test(candidate) && !used.has(candidate)) {
      const value = Number(candidate.slice(prefix.length));
      // Punto 8: Bloquear inyeccion de folios SER-* falsos mayores al contador oficial del servidor
      if (Number.isSafeInteger(value) && value > 0 && value < nextValue + rows.length + 10) {
        used.add(candidate);
        nextValue = Math.max(nextValue, value + 1);
        return values;
      }
      values.pop();
    }
    const serial = `${prefix}${String(nextValue).padStart(6, "0")}`;
    nextValue += 1;
    used.add(serial);
    if (candidate === "Asignando...") values.pop();
    values.push(serial);
    return values;
  });
  await connection.query(
    `UPDATE business_serial_sequences SET next_value = ?, updated_at = CURRENT_TIMESTAMP
     WHERE company_id = ? AND module_key = ? AND view_key = ?`,
    [nextValue, companyId, moduleKey, viewKey]
  );
  return numberedRows;
}

const SHARED_CATALOG_VIEWS = new Set(["categorias", "unidades", "colores"]);

async function getDataset(user, query = {}) {
  await ensureRecordsTable();
  const { moduleKey, viewKey } = validateModuleAndView(query.module, query.view);
  requireModuleAccess(user, moduleKey, SHARED_CATALOG_VIEWS.has(viewKey) ? null : viewKey);
  const companyId = resolveTenantCompanyId(user, query.companyId);
  await assertActiveCompany(companyId);
  const { limit, offset } = parsePagination(query, MAX_DATASET_ROWS, MAX_DATASET_ROWS);
  const [rows] = await pool.query(
    "SELECT rows_json, updated_at FROM business_datasets WHERE company_id = ? AND module_key = ? AND view_key = ? LIMIT 1",
    [companyId, moduleKey, viewKey]
  );
  if (!rows.length) return { initialized: false, rows: [], companyId };
  let data = [];
  try { data = JSON.parse(rows[0].rows_json); } catch (error) { data = []; }
  const allRows = Array.isArray(data) ? data : [];
  return {
    initialized: true,
    rows: allRows.slice(offset, offset + limit),
    totalRows: allRows.length,
    companyId,
    updatedAt: rows[0].updated_at,
  };
}

async function saveDataset(user, body = {}) {
  await ensureRecordsTable();
  assertAllowedFields(body, ["moduleKey", "viewKey", "rows", "companyId"], "guardado de registros");
  const { moduleKey, viewKey } = validateModuleAndView(body.moduleKey, body.viewKey);
  requireModuleAccess(user, moduleKey, SHARED_CATALOG_VIEWS.has(viewKey) ? null : viewKey);
  if (!SHARED_CATALOG_VIEWS.has(viewKey) && ![1, 2, 3].some((action) => canPerformAction(user, moduleKey, viewKey, action))) {
    const error = new Error("Tu perfil solo permite consultar esta seccion; no puedes guardar cambios.");
    error.statusCode = 403;
    throw error;
  }
  const companyId = resolveTenantCompanyId(user, body.companyId);
  await assertActiveCompany(companyId);
  if (!Array.isArray(body.rows) || body.rows.length > MAX_DATASET_ROWS) {
    throw new Error(`El conjunto de registros no es valido o excede el limite permitido (${MAX_DATASET_ROWS} filas).`);
  }
  const submittedRows = body.rows.map((row) => {
    if (!Array.isArray(row) || row.length > 30) throw new Error("Uno de los registros no tiene el formato esperado.");
    return row.map((value) => sanitizeText(value ?? "", 500));
  });
  const connection = await pool.getConnection(user);
  let rows;
  try {
    await connection.beginTransaction();
    rows = await assignSerialNumbers(connection, companyId, moduleKey, viewKey, submittedRows);
    await connection.query(
      `INSERT INTO business_datasets (company_id, module_key, view_key, rows_json, updated_by)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (company_id, module_key, view_key) DO UPDATE
       SET rows_json = EXCLUDED.rows_json, updated_by = EXCLUDED.updated_by, updated_at = CURRENT_TIMESTAMP`,
      [companyId, moduleKey, viewKey, JSON.stringify(rows), user.id]
    );
    await runAfterSaveHooks(connection, companyId, moduleKey, viewKey, rows);
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
  await logSecurityEvent({
    companyId,
    userId: user.id,
    action: "DATASET_UPDATED",
    severity: "INFO",
    details: { moduleKey, viewKey, totalRows: rows.length, username: user.username },
  });
  return { saved: true, companyId, rows };
}

// ---------------------------------------------------------------------------
// Cambios por operacion (agregar / editar / eliminar una fila).
// Se usan para guardar desde la pantalla y para sincronizar lo capturado sin internet:
// - se aplican sobre la version MAS NUEVA del servidor (no se pisan cambios de otros usuarios);
// - cada operacion trae un id unico: si llega dos veces (reintento) no se duplica.
// ---------------------------------------------------------------------------
const MAX_OPS_PER_REQUEST = 200;
const OP_ACTIONS = { add: 1, update: 2, delete: 3 };

function cleanOpRow(row) {
  if (!Array.isArray(row) || row.length === 0 || row.length > 30) {
    throw httpError("Uno de los registros no tiene el formato esperado.");
  }
  const values = row.map((value) => sanitizeText(value ?? "", 500));
  const last = String(values.at(-1) || "");
  // El navegador puede mandar el marcador local del folio; el servidor asigna el real.
  if (last === "Asignando..." || last.startsWith("PEND-") || /^SER-/.test(last)) values.pop();
  return values;
}

async function applyDatasetOps(user, body = {}) {
  await ensureRecordsTable();
  assertAllowedFields(body, ["moduleKey", "viewKey", "companyId", "ops"], "sincronizacion de registros");
  const { moduleKey, viewKey } = validateModuleAndView(body.moduleKey, body.viewKey);
  requireModuleAccess(user, moduleKey, viewKey);
  const companyId = resolveTenantCompanyId(user, body.companyId);
  await assertActiveCompany(companyId);
  if (!Array.isArray(body.ops) || body.ops.length === 0 || body.ops.length > MAX_OPS_PER_REQUEST) {
    throw httpError(`Envia entre 1 y ${MAX_OPS_PER_REQUEST} cambios por solicitud.`);
  }
  const ops = body.ops.map((raw) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw httpError("Uno de los cambios no es valido.");
    assertAllowedFields(raw, ["id", "type", "target", "row"], "cambio de registro");
    const id = String(raw.id || "");
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) throw httpError("Uno de los cambios no tiene un identificador valido.");
    if (!OP_ACTIONS[raw.type]) throw httpError("Tipo de cambio no valido.");
    if (!canPerformAction(user, moduleKey, viewKey, OP_ACTIONS[raw.type])) {
      const labels = { add: "registrar", update: "editar", delete: "eliminar" };
      throw httpError(`Tu perfil no permite ${labels[raw.type]} en esta seccion.`, 403);
    }
    const op = { id, type: raw.type };
    if (raw.type !== "add") {
      op.serial = sanitizeText(raw.target, 60);
      if (!/^SER-/.test(op.serial)) throw httpError("El registro a modificar no tiene folio de serie valido.");
    }
    if (raw.type !== "delete") op.row = cleanOpRow(raw.row);
    return op;
  });

  const connection = await pool.getConnection(user);
  const results = [];
  let numbered;
  try {
    await connection.beginTransaction();
    const rows = await readDatasetForUpdate(connection, companyId, moduleKey, viewKey);
    const added = [];
    for (const op of ops) {
      const [already] = await connection.query("SELECT op_id FROM sync_applied_ops WHERE company_id = ? AND op_id = ? LIMIT 1", [companyId, op.id]);
      if (already.length) {
        results.push({ id: op.id, status: "duplicate" });
        continue;
      }
      if (op.type === "add") {
        const newRow = [...op.row];
        rows.unshift(newRow);
        added.push({ id: op.id, row: newRow });
        results.push({ id: op.id, status: "applied" });
      } else {
        const index = rows.findIndex((row) => Array.isArray(row) && String(row.at(-1)) === op.serial);
        if (index < 0) {
          results.push({ id: op.id, status: op.type === "delete" ? "applied" : "missing", serial: op.serial });
        } else if (op.type === "update") {
          rows[index] = [...op.row, op.serial];
          results.push({ id: op.id, status: "applied", serial: op.serial });
        } else {
          rows.splice(index, 1);
          results.push({ id: op.id, status: "applied", serial: op.serial });
        }
      }
      await connection.query("INSERT INTO sync_applied_ops (company_id, op_id, applied_by) VALUES (?, ?, ?) ON CONFLICT (company_id, op_id) DO NOTHING RETURNING op_id", [companyId, op.id, user.id]);
    }
    const positions = added.map((entry) => ({ id: entry.id, index: rows.indexOf(entry.row) }));
    numbered = await writeDatasetInTransaction(connection, user, companyId, moduleKey, viewKey, rows);
    for (const { id, index } of positions) {
      const result = results.find((item) => item.id === id);
      if (result && index >= 0) result.serial = String(numbered[index].at(-1));
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
  await logSecurityEvent({
    companyId,
    userId: user.id,
    action: "DATASET_UPDATED",
    severity: "INFO",
    details: { moduleKey, viewKey, totalRows: numbered.length, operations: ops.length, username: user.username },
  });
  return { saved: true, companyId, rows: numbered, results };
}

// Lee un conjunto dentro de una transaccion (bloqueando la fila) para modificarlo en servidor.
async function readDatasetForUpdate(connection, companyId, moduleKey, viewKey) {
  const [rows] = await connection.query(
    "SELECT rows_json FROM business_datasets WHERE company_id = ? AND module_key = ? AND view_key = ? LIMIT 1 FOR UPDATE",
    [companyId, moduleKey, viewKey]
  );
  if (!rows.length) return [];
  try {
    const data = JSON.parse(rows[0].rows_json);
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

// Guarda un conjunto desde el servidor dentro de una transaccion existente, asignando folios SER-*.
async function writeDatasetInTransaction(connection, user, companyId, moduleKey, viewKey, rows) {
  if (rows.length > MAX_DATASET_ROWS) {
    throw new Error(`El conjunto ${moduleKey}/${viewKey} excede el limite de ${MAX_DATASET_ROWS} filas.`);
  }
  const cleanRows = rows.map((row) => row.map((value) => sanitizeText(value ?? "", 500)));
  const numbered = await assignSerialNumbers(connection, companyId, moduleKey, viewKey, cleanRows);
  await connection.query(
    `INSERT INTO business_datasets (company_id, module_key, view_key, rows_json, updated_by)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (company_id, module_key, view_key) DO UPDATE
     SET rows_json = EXCLUDED.rows_json, updated_by = EXCLUDED.updated_by, updated_at = CURRENT_TIMESTAMP`,
    [companyId, moduleKey, viewKey, JSON.stringify(numbered), user.id]
  );
  await runAfterSaveHooks(connection, companyId, moduleKey, viewKey, numbered);
  return numbered;
}

// Siguiente folio consecutivo por empresa (ej. NV-2026-000001), seguro ante ventas simultaneas.
async function nextSequenceValue(connection, companyId, moduleKey, viewKey) {
  await connection.query(
    `INSERT INTO business_serial_sequences (company_id, module_key, view_key, next_value)
     VALUES (?, ?, ?, 1) ON CONFLICT (company_id, module_key, view_key) DO NOTHING RETURNING next_value`,
    [companyId, moduleKey, viewKey]
  );
  const [sequences] = await connection.query(
    `SELECT next_value FROM business_serial_sequences
     WHERE company_id = ? AND module_key = ? AND view_key = ? FOR UPDATE`,
    [companyId, moduleKey, viewKey]
  );
  const value = Number(sequences[0].next_value);
  await connection.query(
    `UPDATE business_serial_sequences SET next_value = ?, updated_at = CURRENT_TIMESTAMP
     WHERE company_id = ? AND module_key = ? AND view_key = ?`,
    [value + 1, companyId, moduleKey, viewKey]
  );
  return value;
}

module.exports = {
  MAX_DATASET_ROWS,
  assertActiveCompany,
  ensureRecordsTable,
  applyDatasetOps,
  getDataset,
  nextSequenceValue,
  onDatasetSaved,
  readDatasetForUpdate,
  saveDataset,
  writeDatasetInTransaction,
};
