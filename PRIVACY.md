# Privacy Policy — Feed Value Filter

Short version: your feed item titles are sent to one classifier API so the extension can judge them; everything else stays on your machine.

**What is sent, and where.** When you browse YouTube, Reddit, or X with the extension enabled, the text of feed items (title/body, plus the platform and source such as channel or subreddit, truncated to about 300 characters) is sent to `https://api.meshapi.ai` for classification. Page URLs themselves are not sent — only item text and source labels.

**What stays local.**

- Your MeshAPI key and a cache of past verdicts are stored in `chrome.storage.local` on your device.
- The audit log of hidden items lives in an IndexedDB database in your browser profile. It never leaves your machine unless you explicitly export it as JSON.
- No analytics, tracking, or other network requests are made by the extension.

**On-device fallback.** If enabled in settings, classification may instead run on-device via Chrome's built-in AI (Gemini Nano); in that case item text does not leave your machine at all.

**Control.** Disable or remove the extension at any time to stop all data flows. Use the Clear button on the audit page to delete the local audit log.
