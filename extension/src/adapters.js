// One adapter per site: where items live, how to read them, which element to collapse.
const txt = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');

const youtube = {
  platform: 'youtube',
  selector: 'ytd-rich-item-renderer, ytd-video-renderer, ytd-compact-video-renderer, yt-lockup-view-model',
  extract(el) {
    const a = el.querySelector('a[href*="/watch?v="], a[href*="/shorts/"]');
    if (!a) return null;
    const href = a.getAttribute('href');
    const m = href.match(/[?&]v=([\w-]{6,})/) || href.match(/\/shorts\/([\w-]{6,})/);
    if (!m) return null;
    const t = el.querySelector('h3, #video-title, #video-title-link');
    const title = (t && (t.getAttribute('title') || txt(t))) || a.getAttribute('title') || '';
    if (!title) return null;
    const channel = txt(el.querySelector('ytd-channel-name, yt-content-metadata-view-model a, #channel-name'));
    return { id: m[1], text: href.includes('/shorts/') ? title + ' (Short)' : title, extra: channel, url: 'https://www.youtube.com' + href.split('&')[0] };
  },
  target: (el) => el,
};

const reddit = {
  platform: 'reddit',
  selector: 'shreddit-post',
  extract(el) {
    const id = el.getAttribute('id');
    const title = el.getAttribute('post-title');
    if (!id || !title) return null;
    const body = txt(el.querySelector('[slot="text-body"]')).slice(0, 300);
    return { id, text: body ? title + '. ' + body : title, extra: el.getAttribute('subreddit-prefixed-name') || '', url: 'https://www.reddit.com' + (el.getAttribute('permalink') || '') };
  },
  target: (el) => el,
};

const x = {
  platform: 'x',
  selector: 'article[data-testid="tweet"]',
  extract(el) {
    let link = '';
    for (const a of el.querySelectorAll('a[href*="/status/"]')) {
      const href = a.getAttribute('href');
      if (/\/status\/\d+$/.test(href)) { link = href; break; }
    }
    const text = txt(el.querySelector('[data-testid="tweetText"]'));
    if (!link || !text) return null;
    // textContent, not innerText: innerText forces layout/style recalc. The @handle
    // token is found the same way (whitespace-split instead of line-split).
    const nameEl = el.querySelector('[data-testid="User-Name"]');
    const user = nameEl ? ((nameEl.textContent || '').match(/@\w+/) || [''])[0] : '';
    return { id: link.match(/(\d+)$/)[1], text, extra: user, url: 'https://x.com' + link };
  },
  // Cache the container: closest() runs on every hide/unhide/apply otherwise.
  target: (el) => el.__fvfTarget || (el.__fvfTarget = el.closest('[data-testid="cellInnerDiv"]') || el),
};

export function adapterFor(host) {
  if (/(^|\.)youtube\.com$/.test(host)) return youtube;
  if (/(^|\.)reddit\.com$/.test(host)) return reddit;
  if (/^(x|twitter)\.com$|\.twitter\.com$/.test(host)) return x;
  return null;
}
