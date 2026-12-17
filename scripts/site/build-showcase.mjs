// Builds the website showcase from scripts/site/challenges.mjs:
//   docs/showcase/index.html                 all challenges
//   docs/showcase/<slug>/index.html          one page per challenge, with its own social preview
//   docs/showcase/<slug>/{poster,thumb,og}.jpg
//   the challenge cards on docs/index.html   (between the challenges:start/end markers)
//   docs/sitemap.xml
// Needs ffmpeg on PATH and Microsoft Edge (or Chrome) for the preview images.
// Usage: node scripts/site/build-showcase.mjs [--no-images]
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { challenges, RIG, BUILD, RECORDED } from './challenges.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DOCS = join(ROOT, 'docs');
const OUT = join(DOCS, 'showcase');
const TMP = join(ROOT, '.tmp', 'site-build');
const SITE = 'https://siddharthakki.github.io/Pandesh/';
const REPO = 'https://github.com/siddharthakki/Pandesh';
const DL = REPO + '/releases/latest';
const noImages = process.argv.includes('--no-images');
const reencode = process.argv.includes('--reencode');
const CLIPS = process.env.SHOWCASE_CLIPS || join(ROOT, '.tmp', 'showcase-v2', 'clips');
const FONT = 'C\\:/Windows/Fonts/segoeui.ttf';
const speedText = (c) => c.cut ? 'waits cut' : c.speed === 1 ? 'real time' : `sped up ${c.speed}×`;
const shortModel = (c) => /Qwen4 35B/.test(c.model) ? 'Local Qwen4 35B-A3B' : c.model.split(';')[0].replace(/^No model ran.*/, 'No model').replace(/^Qwen4 writes the prompt.*/, 'Qwen4 + ComfyUI').replace(/^Qwen4 writes it.*/, 'Qwen4 + Piper + ComfyUI');

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const ISO = '2026-12-16';
const lead = (c) => c.ask ? `“${c.ask}”` : c.task;
const desc = (c) => `${c.title}: a real recording of Pandesh ${BUILD}. ${c.outcome}`;

function findBrowser() {
  const c = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'];
  return c.find(existsSync);
}

function ffmpeg(args) { execFileSync('ffmpeg', ['-v', 'error', '-y', ...args], { stdio: 'inherit' }); }

function ogCardHtml(c, posterUrl) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
*{box-sizing:border-box;margin:0}
body{width:1200px;height:630px;overflow:hidden;background:#090f11;color:#eaf3f1;font-family:"Segoe UI Variable Display","Segoe UI",sans-serif;position:relative}
body::before{content:"";position:absolute;inset:0;background:radial-gradient(60% 80% at 85% 40%,rgba(15,110,107,.55),transparent 70%),radial-gradient(40% 50% at 0% 100%,rgba(15,110,107,.3),transparent 70%)}
.l{position:absolute;left:64px;top:58px;width:470px;bottom:58px;display:flex;flex-direction:column}
.b{display:flex;align-items:center;gap:14px;font-weight:700;font-size:28px;letter-spacing:-.02em}
.b img{width:46px;height:46px;border-radius:12px}
.e{margin-top:58px;font-size:20px;font-weight:600;letter-spacing:.12em;text-transform:uppercase;color:#5ff0ff}
h1{margin-top:14px;font-size:62px;line-height:1.02;letter-spacing:-.045em;font-weight:680}
.m{margin-top:auto;display:flex;flex-wrap:wrap;gap:10px}
.m span{font-size:17px;padding:8px 14px;border-radius:999px;border:1px solid rgba(190,240,240,.25);background:rgba(255,255,255,.05);color:#cfe3e2}
.m span.r{border-color:rgba(111,240,168,.5);color:#6ff0a8;background:rgba(111,240,168,.08)}
.f{position:absolute;right:-30px;top:64px;width:680px;padding:10px;border-radius:22px;background:linear-gradient(160deg,rgba(255,255,255,.22),rgba(255,255,255,.04) 45%,rgba(95,240,255,.25));box-shadow:0 40px 90px -20px #000,0 0 90px -20px rgba(95,240,255,.5)}
.f img{display:block;width:100%;border-radius:14px}
.v{height:500px;border-radius:14px;background-repeat:no-repeat;background-size:185% auto}
</style></head><body>
<div class="l"><div class="b"><img src="${pathToFileURL(join(DOCS, 'brand', 'pandesh-icon.svg')).href}">Pandesh</div>
<div class="e">Challenge · ${esc(c.kind)}</div><h1>${esc(c.title)}</h1>
<div class="m"><span class="r">● Real recording</span><span>${esc(shortModel(c))}</span><span>${BUILD}</span></div></div>
<div class="f">${c.focus ? `<div class="v" style="background-image:url('${posterUrl}');background-position:${c.focus[0]}% ${c.focus[1]}%"></div>` : `<img src="${posterUrl}">`}</div>
</body></html>`;
}

function encode(src, out, { speed = 1, audio = false, caption = '' }) {
  if (existsSync(out) && !reencode) return;
  if (!existsSync(src)) throw new Error('Recording not found: ' + src + ' (set SHOWCASE_CLIPS)');
  const vf = ['scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2:color=0x090f11'];
  if (speed !== 1) vf.push(`setpts=PTS/${speed}`);
  if (caption) vf.push(`drawbox=x=0:y=ih-34:w=iw:h=34:color=0x061012@0.82:t=fill,drawtext=fontfile='${FONT}':text='${caption.replace(/:/g, '\\:')}':x=16:y=h-25:fontsize=17:fontcolor=0xd8f2f0`);
  const args = ['-i', src, '-vf', vf.join(','), '-r', '30', '-c:v', 'libx264', '-preset', 'slow', '-crf', '27', '-pix_fmt', 'yuv420p', '-movflags', '+faststart'];
  if (audio && speed === 1) args.push('-c:a', 'aac', '-b:a', '96k'); else args.push('-an');
  ffmpeg([...args, out]);
}

function images(c, browser) {
  const dir = join(OUT, c.slug);
  const cap = (x) => `Real run · Pandesh ${BUILD} · ${shortModel(c)} · ${x}`;
  encode(join(CLIPS, c.src), join(dir, 'run.mp4'), { speed: c.speed, audio: c.audio, caption: c.output ? '' : cap(speedText(c)) });
  if (c.run) encode(join(CLIPS, c.run.src), join(dir, 'making-of.mp4'), { speed: c.run.speed, caption: cap(`sped up ${c.run.speed}×`) });
  const src = join(dir, 'run.mp4');
  ffmpeg(['-ss', String(c.posterAt), '-i', src, '-frames:v', '1', '-vf', 'scale=1280:-2', '-q:v', '4', join(dir, 'poster.jpg')]);
  const [fx, fy] = c.focus || [50, 50];
  const crop = c.focus ? `crop=800:500:min(max(0\\,${fx / 100}*iw-400)\\,iw-800):min(max(0\\,${fy / 100}*ih-250)\\,ih-500),` : 'crop=1152:720,';
  ffmpeg(['-ss', String(c.posterAt), '-i', src, '-frames:v', '1', '-vf', crop + 'scale=640:400', '-q:v', '4', join(dir, 'thumb.jpg')]);
  if (!browser) { console.warn('No Edge or Chrome found: skipping og.jpg for', c.slug); return; }
  const html = join(TMP, c.slug + '.html'), png = join(TMP, c.slug + '.png');
  writeFileSync(html, ogCardHtml(c, pathToFileURL(join(dir, 'poster.jpg')).href));
  execFileSync(browser, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--allow-file-access-from-files', '--user-data-dir=' + join(TMP, 'browser-profile'),
    '--window-size=1200,630', '--screenshot=' + png, pathToFileURL(html).href], { stdio: 'ignore' });
  ffmpeg(['-i', png, '-q:v', '3', join(dir, 'og.jpg')]);
}

const ICON = {
  dl: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12m0 0l-5-5m5 5l5-5M4 20h16"/></svg>',
  star: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l2.7 5.6 6.1.8-4.5 4.2 1.1 6.1L12 16.8 6.6 19.7l1.1-6.1L3.2 9.4l6.1-.8z"/></svg>',
  link: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1"/></svg>',
};

function head({ title, description, url, image, imageAlt, rel, extra = '' }) {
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
 <nav aria-label="Main"><ul><li><a href="${rel}showcase/">Showcase</a></li><li><a href="${rel}#start">Get started</a></li><li><a href="${REPO}">GitHub</a></li></ul></nav>
 <a class="btn primary sm" href="${DL}">Download</a>
</div></header>
`;
}

function foot(rel) {
  return `<footer><div class="wrap">
 <p>Pandesh is an independent open-source project under the <a href="${REPO}/blob/main/LICENSE">MIT license</a>. Every recording here comes from <a href="${REPO}/blob/main/docs/media/README.md">docs/media</a>, with how it was made.</p>
 <p><a href="${rel}">Home</a> &nbsp; <a href="${rel}showcase/">Showcase</a> &nbsp; <a href="${REPO}">Source</a> &nbsp; <a href="${DL}">Releases</a></p>
</div></footer>
</body>
</html>
`;
}

function card(c, rel) {
  return `<a class="ch" href="${rel}showcase/${c.slug}/">
  <span class="ch-img"><img loading="lazy" decoding="async" src="${rel}showcase/${c.slug}/thumb.jpg" width="640" height="400" alt=""><i class="ch-play" aria-hidden="true"></i></span>
  <span class="ch-k">${esc(c.kind)}</span>
  <span class="ch-t">${esc(c.title)}</span>
  <span class="ch-m">${esc(shortModel(c))} · ${esc(c.output ? 'the finished video' : speedText(c))}</span>
 </a>`;
}

function challengePage(c, i) {
  const url = `${SITE}showcase/${c.slug}/`;
  const rel = '../../';
  const share = encodeURIComponent(url);
  const shareText = encodeURIComponent(`Pandesh, a local AI assistant for Windows: ${c.title}. A real recording.`);
  const ld = { '@context': 'https://schema.org', '@type': 'VideoObject', name: `Pandesh: ${c.title}`, description: desc(c),
    thumbnailUrl: `${url}poster.jpg`, uploadDate: ISO, contentUrl: `${url}run.mp4`, isFamilyFriendly: true };
  const facts = [
    ['Recorded', RECORDED], ['Build', `Pandesh ${BUILD}`], ['Model', c.model], ['Machine', RIG],
    ['Real time', c.realTime], ['Video', c.output ? 'The finished video, with its own sound' : speedText(c)], ['Approvals', c.approvals],
  ];
  const others = challenges.filter((o) => o.slug !== c.slug);
  const next = challenges[(i + 1) % challenges.length];
  const more = [next, ...others.filter((o) => o.slug !== next.slug)].slice(0, 3);
  return head({ title: `${c.title} · Challenge Pandesh`, description: desc(c), url, image: `${url}og.jpg`,
    imageAlt: `${c.title}: a frame from the real Pandesh recording`, rel,
    extra: `<script type="application/ld+json">${JSON.stringify(ld)}</script>\n` }) + `
<main id="main">
<article class="wrap chpage">
 <nav class="crumbs" aria-label="Breadcrumb"><a href="${rel}">Pandesh</a><span aria-hidden="true">/</span><a href="${rel}showcase/">Showcase</a><span aria-hidden="true">/</span><span aria-current="page">${esc(c.title)}</span></nav>
 <p class="eyebrow">Challenge · ${esc(c.kind)}</p>
 <h1>${esc(c.title)}</h1>
 <div class="req"><span class="req-l">${c.ask ? 'The request, as typed' : 'The task'}</span><p>${esc(lead(c))}</p>${c.askNote ? `<p class="req-n">${esc(c.askNote)}</p>` : ''}</div>
 <div class="player">
  <video controls preload="metadata" playsinline${c.audio ? '' : ' muted'} poster="poster.jpg" width="1280" height="720">
   <source src="run.mp4" type="video/mp4">
   <a href="run.mp4">Download the recording</a>
  </video>
 </div>
 <p class="real"><i aria-hidden="true"></i>${c.output ? 'The video Pandesh made, exactly as it came out (with sound).' : 'Screen recording of the running app, no sound. Nothing is mocked or animated; the bar at the bottom says the build, the model and the speed.'}</p>
 ${c.run ? `<details class="making"><summary>Watch it being made (sped up ${c.run.speed}×)</summary><div class="player"><video controls preload="none" playsinline muted poster="poster.jpg" width="1280" height="720"><source src="making-of.mp4" type="video/mp4"></video></div></details>` : ''}
 <div class="cols">
  <section aria-labelledby="res"><h2 id="res">Result</h2><p class="out">${esc(c.outcome)}</p>
   <h2>What happens</h2><ol class="steps">${c.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
   ${c.notes.length ? `<h2>Honest notes</h2><ul class="notes">${c.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
  </section>
  <aside aria-labelledby="facts"><h2 id="facts">The run</h2><dl class="facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
   <p class="older">Recorded on ${BUILD}, the build before today’s Build 330.</p>
   <div class="share" data-url="${url}" data-title="${esc(c.title)} · Pandesh">
    <h2>Share this challenge</h2>
    <div class="share-b">
     <button class="btn sm copy" type="button">${ICON.link}<span>Copy link</span></button>
     <a class="btn sm" href="https://twitter.com/intent/tweet?url=${share}&amp;text=${shareText}" rel="noopener" target="_blank">X</a>
     <a class="btn sm" href="https://www.linkedin.com/sharing/share-offsite/?url=${share}" rel="noopener" target="_blank">LinkedIn</a>
     <a class="btn sm" href="https://www.reddit.com/submit?url=${share}&amp;title=${shareText}" rel="noopener" target="_blank">Reddit</a>
     <a class="btn sm" href="https://wa.me/?text=${shareText}%20${share}" rel="noopener" target="_blank">WhatsApp</a>
    </div>
   </div>
  </aside>
 </div>
 <section class="cta-box">
  <h2>Run it on your own PC.</h2>
  <p>Free and open source, on local models. Every consequential step asks you first.</p>
  <div class="cta"><a class="btn primary" href="${DL}">${ICON.dl}Download for Windows</a><a class="btn" href="${REPO}">${ICON.star}Star on GitHub</a></div>
 </section>
 <section class="more" aria-labelledby="more"><h2 id="more">More challenges</h2><div class="chgrid">
 ${more.map((o) => card(o, rel)).join('\n ')}
 </div><p class="all"><a href="${rel}showcase/">All ${challenges.length} challenges</a></p></section>
</article>
</main>
<script src="${rel}site/showcase.js" defer></script>
` + foot(rel);
}

function indexPage() {
  const url = `${SITE}showcase/`;
  const rel = '../';
  return head({ title: 'Challenge Pandesh · Real recordings of a local AI assistant for Windows',
    description: `${challenges.length} real recordings of Pandesh doing work on one Windows PC with local models: coding, approvals, research, memory, files, a web form, a picture and a narrated video. Each one says which model ran, how long it took and what went wrong.`,
    url, image: `${SITE}site/og.jpg`, imageAlt: 'The Pandesh Stage', rel }) + `
<main id="main">
<div class="wrap chpage">
 <nav class="crumbs" aria-label="Breadcrumb"><a href="${rel}">Pandesh</a><span aria-hidden="true">/</span><span aria-current="page">Showcase</span></nav>
 <p class="eyebrow">Challenge Pandesh</p>
 <h1>Pick a challenge. Watch the real run.</h1>
 <p class="lede">Every challenge is a recording of Pandesh ${BUILD}, made on ${RECORDED} on one Windows PC with local models. Each page shows the request as it was typed, the model, the time it took, the approvals it asked for, and what did not go well.</p>
 <div class="chgrid big">
 ${challenges.map((c) => card(c, rel)).join('\n ')}
 </div>
 <p class="older">Not here yet: Claude Code, OpenCode and ChatGPT working together in the Room. The recording made that day did not reach a useful result, so it is not shown. Reminders are missing too, because their alert is a Windows notification the recorder cannot see.</p>
</div>
</main>
` + foot(rel);
}

function homeCards(html) {
  const a = '<!-- challenges:start -->', b = '<!-- challenges:end -->';
  const i = html.indexOf(a), j = html.indexOf(b);
  if (i < 0 || j < 0) { console.warn('docs/index.html has no challenge markers: cards not injected'); return html; }
  const cards = '\n' + challenges.map((c) => '  ' + card(c, '')).join('\n') + '\n  ';
  return html.slice(0, i + a.length) + cards + html.slice(j);
}

function sitemap() {
  const urls = [SITE, SITE + 'showcase/', ...challenges.map((c) => `${SITE}showcase/${c.slug}/`)];
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `<url><loc>${u}</loc><changefreq>monthly</changefreq></url>`).join('\n')}\n</urlset>\n`;
}

mkdirSync(TMP, { recursive: true });
const browser = noImages ? null : findBrowser();
challenges.forEach((c, i) => {
  const dir = join(OUT, c.slug);
  mkdirSync(dir, { recursive: true });
  if (!noImages) images(c, browser);
  writeFileSync(join(dir, 'index.html'), challengePage(c, i));
});
writeFileSync(join(OUT, 'index.html'), indexPage());
const home = join(DOCS, 'index.html');
writeFileSync(home, homeCards(readFileSync(home, 'utf8')));
writeFileSync(join(DOCS, 'sitemap.xml'), sitemap());
rmSync(TMP, { recursive: true, force: true });
console.log(`Built ${challenges.length} challenge pages in docs/showcase`);
