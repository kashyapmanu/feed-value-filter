// audit.js — audit log viewer page.

import { listRecords, clearRecords, exportJSON } from "./src/audit.js";

const TEXT_MAX = 180;

const $ = (id) => document.getElementById(id);

// One shared formatter: avoids re-resolving locale/options per row.
const dateFmt = new Intl.DateTimeFormat(undefined, {
  dateStyle: "short",
  timeStyle: "short",
});

function setStatus(msg, isError = false) {
  const el = $("status");
  el.textContent = msg;
  el.classList.toggle("error", isError);
}

function truncate(text, max = TEXT_MAX) {
  const s = String(text ?? "");
  return s.length > max ? s.slice(0, max) + "…" : s;
}

function cell(row, className) {
  const td = document.createElement("td");
  if (className) td.className = className;
  row.appendChild(td);
  return td;
}

function renderSummary(total, shown) {
  const pct = total ? Math.round((shown / total) * 1000) / 10 : 0;
  $("summary").textContent =
    `Total hidden: ${total} · Shown by user later: ${shown} (${pct}%)`;
}

function render(records) {
  const tbody = $("rows");
  tbody.textContent = "";

  if (!records.length) {
    const tr = document.createElement("tr");
    const td = cell(tr, "empty");
    td.colSpan = 7;
    td.textContent = "No records yet.";
    tbody.appendChild(tr);
    renderSummary(0, 0);
    return;
  }

  // Single pass: count shown while building rows, append once via a
  // DocumentFragment so N rows cause one child-list mutation, not N.
  let shown = 0;
  const frag = document.createDocumentFragment();
  for (const rec of records) {
    if (rec.shown) shown++;
    const tr = document.createElement("tr");

    const time = cell(tr);
    time.textContent = rec.ts ? dateFmt.format(rec.ts) : "";

    cell(tr).textContent = rec.platform ?? "";

    cell(tr).textContent = rec.source ?? "";

    const text = cell(tr, "text");
    const full = String(rec.text ?? "");
    text.textContent = truncate(full);
    text.title = full; // full text on hover

    const reason = cell(tr);
    reason.textContent = rec.reason ?? "";
    reason.title = String(rec.reason ?? "");

    cell(tr).textContent = rec.model ?? "";

    const shownCell = cell(tr);
    shownCell.textContent = rec.shown ? "yes" : "no";
    shownCell.className = rec.shown ? "shown-yes" : "shown-no";

    frag.appendChild(tr);
  }
  tbody.appendChild(frag);
  renderSummary(records.length, shown);
}

async function refresh() {
  const platform = $("platform").value || null;
  try {
    const records = await listRecords({ limit: 500, platform });
    render(records);
    setStatus("");
  } catch (err) {
    setStatus(`Failed to load records: ${err.message || err}`, true);
  }
}

async function onExport() {
  try {
    const json = await exportJSON();
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `feed-value-filter-audit-${new Date()
      .toISOString()
      .slice(0, 19)
      .replace(/[:T]/g, "-")}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatus("Exported ✓");
  } catch (err) {
    setStatus(`Export failed: ${err.message || err}`, true);
  }
}

async function onClear() {
  if (!confirm("Delete all audit records? This cannot be undone.")) return;
  try {
    await clearRecords();
    setStatus("Cleared ✓");
    await refresh();
  } catch (err) {
    setStatus(`Clear failed: ${err.message || err}`, true);
  }
}

document.addEventListener("DOMContentLoaded", () => {
  $("platform").addEventListener("change", refresh);
  $("refresh").addEventListener("click", refresh);
  $("export").addEventListener("click", onExport);
  $("clear").addEventListener("click", onClear);
  refresh();
});
