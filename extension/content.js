(async () => {
  const { adapterFor } = await import(chrome.runtime.getURL('src/adapters.js'));
  const ad = adapterFor(location.hostname);
  if (!ad) return;
  // dev hooks: expose extension id, allow reload from the page (document.dispatchEvent(new Event('fvf-reload')))
  document.documentElement.setAttribute('data-fvf-ext-id', chrome.runtime.id);
  document.addEventListener('fvf-audit', async () => { const r = await chrome.runtime.sendMessage({ type: 'auditList' }); document.documentElement.setAttribute('data-fvf-audit', JSON.stringify(r)); });
  document.addEventListener('fvf-reload', () => chrome.runtime.sendMessage({ type: 'reload' }).catch(() => {}));
  const { enabled = true, showStubs = false, hideShorts = true } = await chrome.storage.local.get(['enabled', 'showStubs', 'hideShorts']);
  if (enabled === false) return;

  if (ad.platform === 'youtube' && hideShorts) {
    const css = document.createElement('style');
    css.textContent = 'ytd-reel-shelf-renderer, ytd-rich-section-renderer:has(ytd-rich-shelf-renderer[is-shorts]), ytd-guide-entry-renderer:has(a[title="Shorts"]), ytd-mini-guide-entry-renderer[aria-label="Shorts"] { display: none !important; }';
    document.documentElement.appendChild(css);
  }

  const BATCH = 2, MAX_PARALLEL = 6;
  const verdicts = new Map(); // itemId -> {verdict, reason}
  const pending = new Set();  // itemIds in flight
  const overridden = new Set(); // itemIds the user chose to show
  let inflight = 0, timer = null;

  // Keep the candidate set incremental. Feed sites append a few nodes at a time,
  // so querying the whole document on every render is needlessly expensive.
  const candidates = new Set();
  const extracted = new WeakMap();
  const dirty = new Set();
  let fullScan = true;

  const isCandidate = (el) => el && el.nodeType === 1 && el.matches(ad.selector);
  // Native closest() is one C++ ancestor walk; cheaper than matches() per level in JS.
  const topLevel = (el) => !el.parentElement || !el.parentElement.closest(ad.selector);
  function candidateAncestor(node) {
    const el = node && (node.nodeType === 1 ? node : node.parentElement);
    return (el && el.closest ? el.closest(ad.selector) : null);
  }

  // Returns the number of newly added candidates.
  function addCandidates(root) {
    if (!root || root.nodeType !== 1) return 0;
    let n = 0;
    for (const el of root.querySelectorAll(ad.selector)) {
      if (!candidates.has(el)) { candidates.add(el); n++; }
    }
    return n;
  }

  function unhide(el) {
    const t = ad.target(el);
    if (el.__fvfStub) { el.__fvfStub.remove(); el.__fvfStub = null; }
    if (t.hasAttribute('data-fvf-hidden')) {
      t.style.removeProperty('display');
      t.removeAttribute('data-fvf-hidden');
    }
  }

  function hide(el, item, v) {
    const t = ad.target(el);
    if (el.__fvfStub || t.hasAttribute('data-fvf-hidden')) return;
    if (!showStubs) { t.setAttribute('data-fvf-hidden', '1'); t.style.setProperty('display', 'none', 'important'); return; }
    const stub = document.createElement('div');
    stub.setAttribute('data-fvf-stub', '1');
    stub.style.cssText = 'display:flex;gap:8px;align-items:center;margin:4px 0;padding:6px 10px;border:1px dashed #888;border-radius:8px;font:12px system-ui,sans-serif;color:#888;background:transparent;';
    const label = document.createElement('span');
    label.textContent = 'Hidden: ' + (v.reason || 'low value') + ' · ' + item.text.slice(0, 50);
    label.style.cssText = 'flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
    const btn = document.createElement('button');
    btn.textContent = 'Show';
    btn.style.cssText = 'cursor:pointer;border:1px solid #888;border-radius:6px;background:transparent;color:inherit;padding:1px 8px;font:inherit;';
    btn.addEventListener('click', (e) => {
      e.preventDefault(); e.stopPropagation();
      overridden.add(item.id);
      unhide(el);
      chrome.runtime.sendMessage({ type: 'shown', platform: ad.platform, itemId: item.id }).catch(() => {});
    });
    stub.append(label, btn);
    t.setAttribute('data-fvf-hidden', '1');
    t.style.setProperty('display', 'none', 'important');
    t.parentElement.insertBefore(stub, t);
    el.__fvfStub = stub;
  }

  function apply(el, item) {
    const v = verdicts.get(item.id);
    if (v && el.getAttribute('data-fvf-verdict') !== v.verdict) el.setAttribute('data-fvf-verdict', v.verdict);
    if (v && v.verdict === 'hide' && !overridden.has(item.id)) hide(el, item, v);
  }

  function scan() {
    const todo = [];
    if (fullScan) {
      for (const el of document.querySelectorAll(ad.selector)) candidates.add(el);
      fullScan = false;
    }
    for (const el of candidates) {
      if (!el.isConnected) { candidates.delete(el); dirty.delete(el); continue; }
      const wasDirty = dirty.delete(el);
      // Nesting barely changes; cache it and only re-walk on real changes.
      if (wasDirty || el.__fvfTop === undefined) el.__fvfTop = topLevel(el);
      if (!el.__fvfTop) continue;
      let item = extracted.get(el);
      if (!item || wasDirty) {
        item = ad.extract(el);
        if (item) extracted.set(el, item);
      }
      if (!item) continue;
      if (el.__fvfId && el.__fvfId !== item.id) { unhide(el); el.__fvfApplied = null; el.removeAttribute('data-fvf-verdict'); } // element recycled by the site for another item
      el.__fvfId = item.id; el.__fvfItem = item;
      if (el.getAttribute('data-fvf-id') !== item.id) el.setAttribute('data-fvf-id', item.id);
      if (el.__fvfApplied === item.id) continue; // verdict already applied; nothing left to do
      if (ad.platform === 'youtube' && hideShorts && item.url.includes('/shorts/')) { hide(el, item, { reason: 'Short' }); el.__fvfApplied = item.id; continue; } // rule, no LLM, not audited
      if (verdicts.has(item.id)) { apply(el, item); el.__fvfApplied = item.id; continue; }
      if (!pending.has(item.id)) {
        pending.add(item.id);
        todo.push({ el, item: { ...item, platform: ad.platform } });
      }
    }

    // Do all layout reads together, after extraction and before request work.
    // This avoids interleaving reads with our hide/stub writes.
    for (const entry of todo) {
      entry.top = entry.el.getBoundingClientRect().top;
      entry.visible = entry.top >= -200;
    }
    todo.sort((a, b) => {
      if (a.visible !== b.visible) return a.visible ? -1 : 1;
      return a.visible ? a.top - b.top : 0;
    });
    const batches = [];
    for (let i = 0; i < todo.length; i += BATCH) batches.push(todo.slice(i, i + BATCH).map(({ item }) => item));
    queue.splice(queueHead, 0, ...batches); // newest (on-screen) batches go ahead of the backlog
    pump();
  }

  const queue = [];
  let queueHead = 0;
  function pump() {
    while (inflight < MAX_PARALLEL && queueHead < queue.length) {
      const items = queue[queueHead++]; inflight++;
      chrome.runtime.sendMessage({ type: 'classify', items }).then((r) => {
        for (const it of items) { pending.delete(it.id); verdicts.set(it.id, { verdict: 'keep', reason: '' }); } // default: show
        if (r && r.ok) for (const [id, v] of Object.entries(r.verdicts)) verdicts.set(id, v);
      }).catch(() => { for (const it of items) { pending.delete(it.id); verdicts.set(it.id, { verdict: 'keep', reason: '' }); } }) // fail open
        .finally(() => { inflight--; scanSoon(); pump(); });
    }
    if (queueHead > 32 && queueHead * 2 > queue.length) { queue.splice(0, queueHead); queueHead = 0; }
  }

  function scanSoon() { clearTimeout(timer); timer = setTimeout(scan, 80); }
  new MutationObserver((records) => {
    let needsScan = false;
    for (const record of records) {
      const t = record.target;
      // Ignore anything inside the stub UI we insert ourselves; otherwise every
      // hidden item triggers a feedback scan (closest() includes self, so a stub
      // target itself is skipped too).
      if (t && t.nodeType === 1 && t.closest('[data-fvf-stub]')) continue;
      if (record.type === 'attributes') {
        const name = record.attributeName || '';
        if (name === 'style' || name.startsWith('data-fvf-')) continue; // our own writes
        const el = candidateAncestor(t);
        if (!el) continue;
        // Extraction only reads links/titles/text plus the id-ish attributes on
        // the item itself; deep class/aria churn can't change it, so don't
        // re-extract for that.
        if (el !== t && name !== 'href' && name !== 'title') continue;
        dirty.add(el); needsScan = true;
        continue;
      }
      const el = candidateAncestor(t);
      if (el) { dirty.add(el); needsScan = true; }
      for (const node of record.addedNodes) {
        if (node.nodeType !== 1 || node.hasAttribute('data-fvf-stub')) continue;
        if (isCandidate(node)) { candidates.add(node); dirty.add(node); needsScan = true; continue; } // also covers moves/reparents
        const above = node.parentElement ? candidateAncestor(node.parentElement) : null;
        if (above) { dirty.add(above); needsScan = true; } // small leaf inside a known item: no subtree search
        else if (addCandidates(node) > 0) needsScan = true;
      }
      // removedNodes need no work: disconnects are cleaned lazily in scan(),
      // and content removals already dirtied the parent via record.target.
    }
    if (needsScan) scanSoon();
  }).observe(document.documentElement, { childList: true, subtree: true, attributes: true });
  window.addEventListener('yt-navigate-finish', () => { fullScan = true; scanSoon(); });
  scan();
})();
