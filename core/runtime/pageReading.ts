/**
 * What Core runs inside a page to read it: the whole text with its links and controls, or what is on screen now. The scripts only look
 * (and number the links); how much of it a model gets to see is decided outside (pageText.ts).
 */
/** Far more than a person's page has; a longer one is counted and said to be longer. */
export const MAX_PAGE_CHARS = 500_000;
const MAX_LINKS = 400;
const MAX_CONTROLS = 200;

/** The text with its lines kept: a line is where a part of a long page may end. */
const TIDY = "const tidy = (s) => String(s || '').replace(/[^\\S\\n]+/g, ' ').replace(/ ?\\n[ \\n]*/g, '\\n').trim();";

const ROOT_AND_ADS = `// In priority order, not document order: a results page whose first <article> is an ad must not become "the page"
      // (real-site test 2026-12-03, DuckDuckGo: only the sponsored welt.de block reached the model).
      const root = document.querySelector('main') || document.querySelector('[role=main]') || document.querySelector('#content') || document.body || document.documentElement;
      // Sponsored results are left out: an ad-tracking link or an "Ad / Sponsored / Anzeige" badge marks its block.
      const AD_HREF = /\\/y\\.js\\?ad_|[?&]ad_domain=|\\/aclick\\?|\\/aclk\\?|googleadservices\\.|doubleclick\\.net|\\/pagead\\//i;
      const AD_BADGE = /^(?:ad|ads|sponsored|sponsored links?|anzeige|anzeigen|gesponsert|werbung|annonce|publicit\\u00e9)$/i;
      const BLOCK = 'article, li, .result, [data-testid="result"], [data-testid="ad"]';
      const ads = new Set();
      const markAd = (el) => { const b = el.closest(BLOCK); if (b && b !== root && !b.contains(root)) ads.add(b); };
      for (const a of Array.from(root.querySelectorAll('a[href]'))) if (AD_HREF.test(a.href)) markAd(a);
      for (const el of Array.from(root.querySelectorAll('span, small, div, p, b, strong'))) if (el.children.length === 0 && AD_BADGE.test(clean(el.textContent))) markAd(el);
      const inAd = (n) => { for (const b of ads) if (b.contains(n)) return true; return false; };`;

/** Reads the main content (not banners/navigation) and numbers its links. */
export const PAGE_READ_SCRIPT = `(function () {
      const clean = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
      ${TIDY}
      ${ROOT_AND_ADS}
      document.querySelectorAll('[data-kdk-link]').forEach((el) => el.removeAttribute('data-kdk-link'));
      const seen = new Set();
      const links = [];
      for (const a of Array.from(root.querySelectorAll('a[href]'))) {
        if (links.length >= ${MAX_LINKS}) break;
        const href = a.href.split('#')[0];
        const text = clean(a.innerText || a.getAttribute('aria-label') || a.title).slice(0, 80);
        if (AD_HREF.test(href) || inAd(a)) continue;
        if (!href.startsWith('http') || !text || href === location.href.split('#')[0] || seen.has(href)) continue;
        seen.add(href);
        a.setAttribute('data-kdk-link', String(links.length + 1));
        links.push({ index: links.length + 1, text, href });
      }
      const kindOf = (el) => {
        const t = String(el.type || '').toLowerCase();
        if (el.tagName === 'BUTTON' || ['submit', 'button', 'reset', 'image'].includes(t)) return 'button';
        if (el.tagName === 'TEXTAREA') return 'text area';
        if (el.tagName === 'SELECT') return 'choice list';
        if (t === 'checkbox' || t === 'radio') return t;
        return 'text field';
      };
      const controls = Array.from(document.querySelectorAll('input:not([type=hidden]), textarea, select, button'))
        .map((el) => {
          const kind = kindOf(el);
          const t = String(el.type || '').toLowerCase();
          const value = kind === 'button' || t === 'password' ? '' : (t === 'checkbox' || t === 'radio' ? (el.checked ? 'checked' : '') : String(el.value || ''));
          return { kind,
            label: clean(el.getAttribute('aria-label') || (el.labels && el.labels[0] && el.labels[0].innerText) || el.placeholder || el.innerText || el.value || el.name).replace(/[\\s:*]+$/, '').slice(0, 60),
            name: String(el.name || '').slice(0, 40),
            value: clean(value).slice(0, 60) };
        })
        .filter((c) => c.label)
        .slice(0, ${MAX_CONTROLS});
      let text = String(root.innerText || '');
      for (const b of ads) { const t = String(b.innerText || ''); if (t) text = text.replace(t, ' '); }
      text = tidy(text);
      return { url: location.href, title: document.title,
        text: text.slice(0, ${MAX_PAGE_CHARS}), textTotal: text.length, links, controls, adsSkipped: ads.size };
    })()`;

/** The page itself, or the largest panel that scrolls when the page does not. */
const SCROLLER = `const kdkScroller = () => {
        const doc = document.scrollingElement || document.documentElement;
        if (doc.scrollHeight > window.innerHeight + 4) return { el: doc, top: 0, height: window.innerHeight };
        let best = null; let area = 0;
        for (const el of document.querySelectorAll('body *')) {
          if (el.clientHeight < 100 || el.scrollHeight <= el.clientHeight + 4 || el.clientWidth * el.clientHeight <= area) continue;
          if (!/^(?:auto|scroll|overlay)$/.test(getComputedStyle(el).overflowY)) continue;
          best = el; area = el.clientWidth * el.clientHeight;
        }
        return best ? { el: best, top: best.getBoundingClientRect().top, height: best.clientHeight } : { el: doc, top: 0, height: window.innerHeight };
      };`;

/** Scrolls by most of a screen; the answer is whether anything moved. */
export const scrollScript = (direction: 'down' | 'up'): string => `(function () {
      ${SCROLLER}
      const s = kdkScroller();
      const before = s.el.scrollTop;
      s.el.scrollBy({ top: ${direction === 'up' ? -1 : 1} * s.height * 0.9, behavior: 'instant' });
      return Math.abs(s.el.scrollTop - before) > 1;
    })()`;

/** The text that is on screen now, line by line, and where on the page that is (in pixels). */
export const SCREEN_READ_SCRIPT = `(function () {
      const clean = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
      ${TIDY}
      ${ROOT_AND_ADS}
      ${SCROLLER}
      const s = kdkScroller();
      const read = (from) => {
        const range = document.createRange();
        const walker = document.createTreeWalker(from, NodeFilter.SHOW_TEXT);
        const blockOf = (e) => { while (e.parentElement && /^inline/.test(getComputedStyle(e).display)) e = e.parentElement; return e; };
        let text = ''; let last = null;
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const p = node.parentElement;
          const value = String(node.nodeValue);
          if (!p || !value.trim() || /^(?:SCRIPT|STYLE|NOSCRIPT|TEMPLATE|TEXTAREA)$/.test(p.tagName)) continue;
          const inside = s.el.contains(p);
          const top = Math.max(0, inside ? s.top : 0);
          const bottom = Math.min(window.innerHeight, inside ? s.top + s.height : window.innerHeight);
          range.selectNodeContents(node);
          const r = range.getBoundingClientRect();
          if (r.width < 1 || r.height < 1 || r.bottom <= top + 1 || r.top >= bottom - 1) continue;
          const style = getComputedStyle(p);
          if (style.visibility === 'hidden' || inAd(p)) continue;
          // A long text that reaches beyond the screen: from its first line on screen to its last one.
          let a = 0; let b = value.length;
          if (r.top < top || r.bottom > bottom) {
            const lineAt = (i) => { for (let k = i; k < value.length && k < i + 200; k += 1) { range.setStart(node, k); range.setEnd(node, k + 1); const c = range.getBoundingClientRect(); if (c.height > 0) return c; } return r; };
            const first = (ok) => { let lo = 0; let hi = value.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (ok(lineAt(mid))) hi = mid; else lo = mid + 1; } return lo; };
            if (r.top < top) a = first((c) => c.bottom > top + 1);
            if (r.bottom > bottom) b = first((c) => c.top >= bottom - 1);
          }
          if (b <= a) continue;
          const block = blockOf(p);
          const part = value.slice(a, b);
          text += !last ? '' : r.top >= last.bottom - 2 ? '\\n' : block !== last.block ? ' ' : '';
          text += /^(?:pre|break-spaces)/.test(style.whiteSpace) ? part : part.replace(/\\s+/g, ' ');
          last = { bottom: r.bottom, block };
        }
        return tidy(text);
      };
      return { text: read(root) || read(document.body || document.documentElement), top: Math.round(s.el.scrollTop), bottom: Math.round(s.el.scrollTop + s.height), height: Math.round(s.el.scrollHeight) };
    })()`;
