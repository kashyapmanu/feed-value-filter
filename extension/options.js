// options.js — settings page for Feed Value Filter.

const DEFAULT_MODEL = "typesafe/jev-1.13";
const DEFAULTS = {
  meshKey: "",
  model: DEFAULT_MODEL,
  enabled: true,
  useNano: true,
  goals: "",
};

const $ = (id) => document.getElementById(id);

function setStatus(msg, isError = false) {
  const el = $("status");
  el.textContent = msg;
  el.classList.toggle("error", isError);
}

async function load() {
  const stored = await chrome.storage.local.get(DEFAULTS);
  if (stored.model === "deepseek/deepseek-v4-flash") {
    stored.model = DEFAULT_MODEL;
    await chrome.storage.local.set({ model: DEFAULT_MODEL });
  }
  $("meshKey").value = stored.meshKey ?? DEFAULTS.meshKey;
  $("model").value = stored.model || DEFAULT_MODEL;
  $("goals").value = stored.goals ?? "";
  $("enabled").checked = stored.enabled !== false;
  $("useNano").checked = stored.useNano !== false;
}

async function save() {
  const model = $("model").value.trim() || DEFAULT_MODEL;
  const settings = {
    meshKey: $("meshKey").value.trim(),
    model,
    enabled: $("enabled").checked,
    useNano: $("useNano").checked,
    goals: $("goals").value.trim(),
  };
  try {
    await chrome.storage.local.set(settings);
    setStatus("Saved ✓");
    setTimeout(() => setStatus(""), 2000);
  } catch (err) {
    setStatus(`Save failed: ${err.message || err}`, true);
  }
}

// Module scripts are deferred, so the DOM is parsed by the time this runs:
// wire up listeners immediately instead of waiting for DOMContentLoaded, and
// let the async storage read populate fields without blocking first paint.
$("showKey").addEventListener("change", (e) => {
  $("meshKey").type = e.target.checked ? "text" : "password";
});
$("save").addEventListener("click", save);
load();
