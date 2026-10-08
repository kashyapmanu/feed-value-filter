# Feed Value Filter

<img src="extension/icons/icon128.png" width="96">

A Manifest V3 Chrome extension that hides low-value items in your YouTube, Reddit, and X feeds, using an LLM to judge each item against your own goals.

## How it works

1. A content script (`extension/content.js`) spots feed items on the page using per-site adapters (`extension/src/adapters.js`) and extracts each item's title/text plus its source (channel, subreddit, handle).
2. Items are sent in small batches to the background service worker (`extension/background.js`), which classifies them through MeshAPI (`POST /v1/evaluate` for Jev models, chat-completions for others). If MeshAPI is unconfigured or fails and the nano fallback is on, it tries on-device Gemini Nano instead.
3. Items judged low-value are hidden on the page, and each hiding is recorded in a local audit log. Anything uncertain is shown, never hidden — the extension fails open.

## Supported sites

- YouTube (`*.youtube.com`)
- Reddit (`*.reddit.com`)
- X / Twitter (`x.com`, `twitter.com`)

## Install

1. Open `chrome://extensions`.
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select the `extension/` folder in this repo.

## Configuration

Open the options page (extension **Details → Extension options**) and set:

| Field | Storage key | Default |
|---|---|---|
| Mesh API key | `meshKey` | _(empty)_ |
| Model | `model` | `typesafe/jev-1.13` |
| Enabled | `enabled` | on |
| Use nano (cheaper) model | `useNano` | on |
| Goals (what you want from your feed) | `goals` | career growth and skills, AI/engineering, personal finance and investing, health and fitness |

Edit **Goals** to tune the filter to you (e.g. "embedded systems, climbing, cooking"). Changing it clears cached verdicts.

Without an API key the extension falls back to the on-device nano model where available; with neither configured, items are left visible.

## Audit log

`extension/audit.html` lists every hidden item (time, platform, source, text, reason, model, whether you later chose to show it). You can filter by platform, export the log as JSON, or clear it. Open it via the **View audit log →** link on the options page or by clicking the toolbar icon.

## Benchmark

```
node bench/run.mjs <model> [<model>...]
```

The key is read from a local `.env` file in the repo root containing `MESH_API_KEY=...`. `.env` is gitignored — never commit it. The script scores `fixtures/labeled.json` if you create one (private, gitignored), otherwise the synthetic `fixtures/sample.json`, and prints one JSON line per model (precision, recall, latency percentiles, cost estimate).

## Rubric

`rubric.md` documents the default classification rubric implemented in `extension/src/prompt.js`. Only the goals line is user-configurable.

## Privacy

Feed item titles/text (plus platform and source, truncated to ~300 chars) are sent to `api.meshapi.ai` for classification. The API key and a verdict cache live in `chrome.storage.local`; the audit log stays in a local IndexedDB database. Nothing else leaves your machine. See `PRIVACY.md`.

## Known limitations

- Feed sites change their markup often; the DOM selectors in `src/adapters.js` can break and need updating.
- Classification failures fail open (items stay visible), so coverage degrades silently if the API is down.
- YouTube Shorts links are hidden by a local rule (no LLM call, not audited).

## Project layout

```
extension/          load this folder unpacked in Chrome
  manifest.json     MV3 manifest (YouTube/Reddit/X content scripts)
  content.js        feed scanning + hiding
  background.js     classification worker (MeshAPI / nano), verdict cache
  options.html/js   settings page (key, model, toggles)
  audit.html/js     audit log viewer
  src/adapters.js   per-site item extraction
  src/prompt.js     rubric prompt shared by extension and bench
  src/audit.js      IndexedDB audit store
  SPEC.md           internal interface spec
bench/run.mjs       model benchmark (reads MESH_API_KEY from .env)
fixtures/sample.json   synthetic labeled items for the benchmark
rubric.md           default value rubric (docs)
```
