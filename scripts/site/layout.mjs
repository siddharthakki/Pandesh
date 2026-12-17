// Shared layout for the generated website pages (showcase, benchmarks, install, guides, compare).
import { challenges } from './challenges.mjs';

export const SITE = 'https://siddharthakki.github.io/Pandesh/';
export const REPO = 'https://github.com/siddharthakki/Pandesh';
export const DL = REPO + '/releases/latest';

// Every generated page outside /showcase/, for the nav-independent sitemap.
export const PAGES = ['benchmarks/', 'install/', 'compare/', 'community/', 'press/', 'skydive-alternative/', 'windows-ai-agent/', 'local-ai-assistant/', 'jarvis-ai-assistant/'];

export const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export const speedText = (c) => c.cut ? 'waits cut' : c.speed === 1 ? 'real time' : `sped up ${c.speed}×`;
export const shortModel = (c) => /Qwen4 35B/.test(c.model) ? 'Local Qwen4 35B-A3B' : c.model.split(';')[0].replace(/^No model ran.*/, 'No model').replace(/^Qwen4 writes the prompt.*/, 'Qwen4 + ComfyUI').replace(/^Qwen4 writes it.*/, 'Qwen4 + Piper + ComfyUI');

export const ICON = {
  dl: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12m0 0l-5-5m5 5l5-5M4 20h16"/></svg>',
  star: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l2.7 5.6 6.1.8-4.5 4.2 1.1 6.1L12 16.8 6.6 19.7l1.1-6.1L3.2 9.4l6.1-.8z"/></svg>',
  link: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1"/></svg>',
};

export function head({ title, description, url, image, imageAlt, rel, extra = '' }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#090f11">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${url}">
<link rel="icon" type="image/svg+xml" href="${rel}brand/pandesh-icon-small.svg">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Pandesh">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${image}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${esc(imageAlt)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(description)}">
<meta name="twitter:image" content="${image}">
<link rel="stylesheet" href="${rel}site/showcase.css">
${extra}</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="nav"><div class="wrap">
 <a class="brand" href="${rel}"><img src="${rel}brand/pandesh-icon-small.svg" width="30" height="30" alt="">Pandesh</a>
 <nav aria-label="Main"><ul><li><a href="${rel}showcase/">Showcase</a></li><li><a href="${rel}benchmarks/">Benchmarks</a></li><li><a href="${rel}compare/">Compare</a></li><li><a href="${rel}install/">Install</a></li><li><a href="${rel}community/">Community</a></li><li><a href="${REPO}">GitHub</a></li></ul></nav>
 <a class="btn primary sm" href="${DL}">Download</a>
</div></header>
`;
}

export function foot(rel) {
  return `<footer><div class="wrap">
 <p>Pandesh is an independent open-source project under the <a href="${REPO}/blob/main/LICENSE">MIT license</a>. It is not affiliated with OpenAI, Google, Anthropic or any other company named on this site. Every recording comes from <a href="${REPO}/blob/main/docs/media/README.md">docs/media</a>, with how it was made.</p>
 <p><a href="${rel}">Home</a> &nbsp; <a href="${rel}showcase/">Showcase</a> &nbsp; <a href="${rel}benchmarks/">Benchmarks</a> &nbsp; <a href="${rel}compare/">Compare</a> &nbsp; <a href="${rel}install/">Install</a> &nbsp; <a href="${rel}community/">Community</a> &nbsp; <a href="${rel}press/">Press kit</a> &nbsp; <a href="${REPO}">Source</a></p>
</div></footer>
</body>
</html>
`;
}

export function card(c, rel) {
  return `<a class="ch" href="${rel}showcase/${c.slug}/">
  <span class="ch-img"><img loading="lazy" decoding="async" src="${rel}showcase/${c.slug}/thumb.jpg" width="640" height="400" alt=""><i class="ch-play" aria-hidden="true"></i></span>
  <span class="ch-k">${esc(c.kind)}</span>
  <span class="ch-t">${esc(c.title)}</span>
  <span class="ch-m">${esc(shortModel(c))} · ${esc(c.output ? 'the finished video' : speedText(c))}</span>
 </a>`;
}

export function sitemap() {
  const urls = [SITE, SITE + 'showcase/', ...challenges.map((c) => `${SITE}showcase/${c.slug}/`), ...PAGES.map((p) => SITE + p)];
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `<url><loc>${u}</loc><changefreq>monthly</changefreq></url>`).join('\n')}\n</urlset>\n`;
}
