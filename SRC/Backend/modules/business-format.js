// Utilidades de fechas, montos y cantidades compartidas por los modulos de negocio.
// Los formatos coinciden con los que genera el frontend (module.js) para que las filas
// creadas en servidor se vean igual que las capturadas a mano.

const DEFAULT_OFFSET_HOURS = -6; // Honduras y Ciudad de Mexico (UTC-6, sin horario de verano)

function businessOffsetHours() {
  const raw = Number(process.env.BUSINESS_UTC_OFFSET_HOURS);
  return Number.isFinite(raw) && raw >= -12 && raw <= 14 ? raw : DEFAULT_OFFSET_HOURS;
}

// Fecha de negocio (YYYY-MM-DD) en la zona horaria de las empresas, no la del servidor.
function businessDate(date = new Date()) {
  return new Date(date.getTime() + businessOffsetHours() * 3600 * 1000).toISOString().slice(0, 10);
}

function businessDateTime(date = new Date()) {
  return new Date(date.getTime() + businessOffsetHours() * 3600 * 1000).toISOString().slice(0, 16).replace("T", " ");
}

function isIsoDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ""))) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function displayDate(isoDate, locale = "es-HN") {
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })
    .format(new Date(`${isoDate}T12:00:00Z`))
    .replace(".", "");
}

function round2(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function parseNumber(value) {
  const normalized = String(value ?? "").replace(/[^\d,.-]/g, "").replaceAll(",", "");
  const parsed = Number.parseFloat(normalized);
  return Number.isFinite(parsed) ? parsed : 0;
}

function formatMoney(amount, company = {}) {
  const symbol = company.currencySymbol || "L";
  return `${symbol} ${round2(amount).toLocaleString(company.locale || "es-HN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatQuantity(value) {
  const rounded = Math.round((Number(value) || 0) * 1000) / 1000;
  return String(rounded);
}

const UNIT_SHORT = {
  metro: "m",
  metros: "m",
  rollo: "rollos",
  rollos: "rollos",
  yarda: "yd",
  yardas: "yd",
  kilogramo: "kg",
  kilogramos: "kg",
  kilo: "kg",
  kilos: "kg",
  pieza: "pza",
  piezas: "pza",
  libra: "lb",
  libras: "lb",
};

function unitShort(unit) {
  const key = String(unit || "").trim().toLowerCase();
  return UNIT_SHORT[key] || key;
}

module.exports = {
  unitShort,
  businessDate,
  businessDateTime,
  displayDate,
  formatMoney,
  formatQuantity,
  isIsoDate,
  parseNumber,
  round2,
};
