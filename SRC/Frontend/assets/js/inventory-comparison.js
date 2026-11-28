// Comparativo de inventario por dia, semana o mes.
// Se carga antes de module.js y usa sus utilidades solo dentro de funciones.

function comparisonNumber(value, decimals = 2) {
  return Number(value || 0).toLocaleString(activeUser().locale || "es-HN", { maximumFractionDigits: decimals });
}

function comparisonDelta(current, base, { asMoney = false } = {}) {
  if (current === null || current === undefined || base === null || base === undefined) return { text: "Sin dato", tone: "neutral" };
  const diff = current - base;
  const pct = base ? (diff / Math.abs(base)) * 100 : null;
  const sign = diff > 0 ? "+" : diff < 0 ? "−" : "";
  const amount = asMoney ? money(Math.abs(diff)) : comparisonNumber(Math.abs(diff));
  const pctText = pct === null ? "" : ` (${sign}${comparisonNumber(Math.abs(pct), 1)}%)`;
  return { text: diff === 0 ? "Sin cambio" : `${sign}${amount}${pctText}`, tone: diff > 0 ? "up" : diff < 0 ? "down" : "neutral" };
}

function renderInventoryComparisonView() {
  const today = localIsoDate();
  const state = { granularity: "week", baseline: "previous", data: null };

  toolbar.hidden = false;
  toolbar.classList.add("comparison-toolbar");
  toolbar.innerHTML = `<label class="module-filter"><span>Agrupar por</span><select id="cmp-granularity"><option value="day">Dia</option><option value="week" selected>Semana</option><option value="month">Mes</option></select></label>
    <label class="module-filter"><span>Desde</span><input id="cmp-from" type="date" max="${today}" /></label>
    <label class="module-filter"><span>Hasta</span><input id="cmp-to" type="date" max="${today}" value="${today}" /></label>
    <label class="module-filter"><span>Comparar contra</span><select id="cmp-baseline"><option value="previous">Periodo anterior</option><option value="first">Primer periodo</option></select></label>
    <label class="module-filter"><span>Categoria</span><select id="cmp-category"><option value="">Todas</option></select></label>
    <label class="search-control module-search" for="cmp-search"><img src="./assets/icons/inventory-search.svg" alt="" /><input id="cmp-search" type="search" placeholder="Filtrar por codigo o tela..." /></label>
    <button class="secondary-action" id="cmp-export" type="button">Exportar CSV</button>`;
  const $ = (selector) => toolbar.querySelector(selector);
  const granularityBox = $("#cmp-granularity");
  const fromBox = $("#cmp-from");
  const toBox = $("#cmp-to");
  const baselineBox = $("#cmp-baseline");
  const categoryBox = $("#cmp-category");
  const searchBox = $("#cmp-search");

  const baselineIndex = (index) => (state.baseline === "first" ? 0 : index - 1);

  const visibleProducts = () => {
    const term = searchBox.value.trim().toLowerCase();
    return (state.data?.products || []).filter((product) => !term || `${product.code} ${product.name}`.toLowerCase().includes(term));
  };

  const draw = () => {
    const data = state.data;
    if (!data) return;
    const periods = data.periods;
    const products = visibleProducts();
    const withData = periods.map((period, index) => ({ period, index })).filter(({ period }) => period.snapshotDate);
    const last = withData.at(-1);
    const previous = withData.at(-2);
    const first = withData[0];
    const reference = state.baseline === "first" ? first : previous;
    const qtyDelta = last && reference && reference !== last ? comparisonDelta(last.period.totalQuantity, reference.period.totalQuantity) : { text: "—", tone: "neutral" };
    const valueDelta = last && reference && reference !== last ? comparisonDelta(last.period.totalValue, reference.period.totalValue, { asMoney: true }) : { text: "", tone: "neutral" };
    const soldTotal = periods.reduce((sum, period) => sum + period.totalSold, 0);

    metricsContainer.innerHTML = [
      ["Existencia al cierre", last ? `${comparisonNumber(last.period.totalQuantity)} unid.` : "Sin datos", last ? `${last.period.label}${last.period.inProgress ? " (en curso)" : ""}` : "Aun no hay fotos de inventario"],
      ["Valor del inventario", last ? money(last.period.totalValue) : "-", valueDelta.text || "Valor a precio de venta"],
      [state.baseline === "first" ? "Cambio vs primer periodo" : "Cambio vs periodo anterior", qtyDelta.text, reference && reference !== last ? reference.period.label : "Se necesita mas de un periodo"],
      ["Vendido en el rango", `${comparisonNumber(soldTotal)} unid.`, "Segun notas del Punto de Venta"],
    ]
      .map(([label, value, detail]) => `<article><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong><small>${escapeHtml(detail)}</small></article>`)
      .join("");
    metricsContainer.hidden = false;

    const maxValue = Math.max(1, ...periods.map((p) => p.totalValue));
    const chart = `<figure class="cmp-chart" aria-label="Valor del inventario por periodo"><figcaption>Valor del inventario al cierre de cada periodo</figcaption><div class="cmp-bars">${periods
      .map(
        (period) => `<div class="cmp-bar${period.snapshotDate ? "" : " empty"}" title="${escapeHtml(period.label)}: ${period.snapshotDate ? escapeHtml(money(period.totalValue)) : "sin datos"}">
          <span class="cmp-bar-value">${period.snapshotDate ? escapeHtml(money(period.totalValue)) : "—"}</span>
          <span class="cmp-bar-fill" style="height:${period.snapshotDate ? Math.max(2, Math.round((period.totalValue / maxValue) * 100)) : 0}%"></span>
          <span class="cmp-bar-label">${escapeHtml(period.label)}</span></div>`
      )
      .join("")}</div></figure>`;

    const historyNote =
      data.firstSnapshotDate && data.firstSnapshotDate > periods[0]?.start
        ? `<p class="cmp-note">El historial de inventario comienza el ${escapeHtml(isoToDisplay(data.firstSnapshotDate))}. Los periodos anteriores aparecen sin datos. A partir de ahora el sistema guarda una foto del inventario cada dia que hay movimientos.</p>`
        : "";
    const truncatedNote = data.truncated ? '<p class="cmp-note">Se muestran los primeros 60 periodos. Reduce el rango o agrupa por semana o mes para ver todo.</p>' : "";

    const head = `<tr><th class="cmp-sticky">Producto</th>${periods
      .map((period) => `<th>${escapeHtml(period.label)}${period.inProgress ? '<small>en curso</small>' : ""}</th>`)
      .join("")}<th>Cambio total</th></tr>`;
    const totalsRow = `<tr class="cmp-total-row"><th class="cmp-sticky">Total (${products.length} productos)</th>${periods
      .map((period, index) => {
        if (!period.snapshotDate) return '<td class="cmp-empty">Sin datos</td>';
        const base = periods[baselineIndex(index)];
        const delta = index > 0 && base?.snapshotDate ? comparisonDelta(period.totalValue, base.totalValue, { asMoney: true }) : null;
        return `<td><strong>${escapeHtml(money(period.totalValue))}</strong><small>${comparisonNumber(period.totalQuantity)} unid.</small>${
          delta ? `<small class="cmp-delta ${delta.tone}">${escapeHtml(delta.text)}</small>` : ""
        }</td>`;
      })
      .join("")}<td>${last && first && last !== first ? `<span class="cmp-delta ${comparisonDelta(last.period.totalValue, first.period.totalValue).tone}">${escapeHtml(
      comparisonDelta(last.period.totalValue, first.period.totalValue, { asMoney: true }).text
    )}</span>` : "-"}</td></tr>`;
    const body = products
      .map((product) => {
        const cells = product.values
          .map((cell, index) => {
            const sold = cell.sold ? `<small class="cmp-sold">Vendido: ${comparisonNumber(cell.sold)}</small>` : "";
            if (cell.quantity === null) return `<td class="cmp-empty">—${sold}</td>`;
            const base = product.values[baselineIndex(index)];
            const delta = index > 0 && base && base.quantity !== null ? comparisonDelta(cell.quantity, base.quantity) : null;
            return `<td><strong>${comparisonNumber(cell.quantity)}</strong>${delta ? `<small class="cmp-delta ${delta.tone}">${escapeHtml(delta.text)}</small>` : ""}${sold}</td>`;
          })
          .join("");
        const firstCell = product.values.find((cell) => cell.quantity !== null);
        const lastCell = [...product.values].reverse().find((cell) => cell.quantity !== null);
        const total = firstCell && lastCell && firstCell !== lastCell ? comparisonDelta(lastCell.quantity, firstCell.quantity) : null;
        return `<tr><th class="cmp-sticky"><span>${escapeHtml(product.name)}</span><small>${escapeHtml(product.code)} · ${escapeHtml(product.category || "Sin categoria")} · ${escapeHtml(
          product.unit
        )}</small></th>${cells}<td>${total ? `<span class="cmp-delta ${total.tone}">${escapeHtml(total.text)}</span>` : "-"}</td></tr>`;
      })
      .join("");

    view.innerHTML = `${historyNote}${truncatedNote}${chart}<div class="cmp-table-wrap"><table class="cmp-table"><thead>${head}</thead><tbody>${totalsRow}${
      body || `<tr><td colspan="${periods.length + 2}" class="module-empty-state">No hay productos con esos filtros. Registra telas en Inventarios &gt; Productos.</td></tr>`
    }</tbody></table></div>`;
  };

  const load = async () => {
    view.innerHTML = '<p class="module-empty-state">Calculando comparativo...</p>';
    try {
      state.data = await window.gestionUserDb.getInventoryComparison(
        { granularity: granularityBox.value, from: fromBox.value, to: toBox.value, category: categoryBox.value },
        activeCompanyId()
      );
      if (!fromBox.value) fromBox.value = state.data.from;
      const selected = categoryBox.value;
      categoryBox.innerHTML = `<option value="">Todas</option>${state.data.categories
        .map((category) => `<option${category === selected ? " selected" : ""}>${escapeHtml(category)}</option>`)
        .join("")}`;
      draw();
    } catch (error) {
      view.innerHTML = `<p class="module-empty-state">${escapeHtml(error.message)}</p>`;
    }
  };

  const exportCsv = () => {
    const data = state.data;
    if (!data) return;
    const csvCell = (value) => `"${String(value ?? "").replaceAll('"', '""')}"`;
    const header = ["Codigo", "Producto", "Categoria", "Unidad", ...data.periods.flatMap((p) => [`${p.label} existencia`, `${p.label} vendido`])];
    const lines = visibleProducts().map((product) => [
      product.code,
      product.name,
      product.category,
      product.unit,
      ...product.values.flatMap((cell) => [cell.quantity ?? "", cell.sold || 0]),
    ]);
    const csv = [header, ...lines].map((line) => line.map(csvCell).join(",")).join("\r\n");
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([`﻿${csv}`], { type: "text/csv;charset=utf-8" }));
    link.download = `comparativo-inventario-${data.granularity}-${data.from}-a-${data.to}.csv`;
    link.click();
    URL.revokeObjectURL(link.href);
    showToast(`Comparativo exportado (${lines.length} productos).`);
  };

  granularityBox.addEventListener("change", () => {
    fromBox.value = "";
    load();
  });
  [fromBox, toBox, categoryBox].forEach((input) => input.addEventListener("change", load));
  baselineBox.addEventListener("change", () => {
    state.baseline = baselineBox.value;
    draw();
  });
  searchBox.addEventListener("input", draw);
  $("#cmp-export").addEventListener("click", exportCsv);
  load();
}

window.InventoryComparisonUI = { renderInventoryComparisonView };
