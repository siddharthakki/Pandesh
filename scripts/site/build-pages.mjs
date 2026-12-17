// Builds the phase 2 website pages: /benchmarks/, /install/, /compare/, /skydive-alternative/,
// /windows-ai-agent/, /local-ai-assistant/, /jarvis-ai-assistant/, each with its own social preview.
// Sources for every number are named next to it in this file. The live acceptance result files
// (acceptance/live-acceptance/results/live-*.json) and the 600-run audit stay private because they
// hold the owner's real mailbox and calendar replies; only counts are published here.
// Usage: node scripts/site/build-pages.mjs [--no-images]
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { challenges } from './challenges.mjs';
import { SITE, REPO, DL, esc, ICON, head, foot, card, sitemap } from './layout.mjs';
import { communityRuns } from './community.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DOCS = join(ROOT, 'docs');
const TMP = join(ROOT, '.tmp', 'site-pages-build');
const noImages = process.argv.includes('--no-images');
const CHECKED = '17 December 2026';
const pick = (...slugs) => slugs.map((s) => challenges.find((c) => c.slug === s)).filter(Boolean);
const cta = (rel) => `<div class="cta"><a class="btn primary" href="${DL}">${ICON.dl}Download for Windows</a><a class="btn" href="${rel}showcase/">Watch real runs</a><a class="btn" href="${REPO}">${ICON.star}Star on GitHub</a></div>`;
const faq = (items) => `<div class="faq">${items.map(([q, a]) => `<details><summary>${esc(q)}</summary><p>${a}</p></details>`).join('')}</div>`;
const faqLd = (items) => `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: items.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a.replace(/<[^>]+>/g, '') } })) })}</script>\n`;
const challengeStrip = (rel, slugs) => `<div class="chgrid">${pick(...slugs).map((c) => card(c, rel)).join('')}</div>`;

/* ------------------------------------------------------------------ benchmarks */
// Live acceptance on the installed app (acceptance/live-acceptance/results/live-*.json, summary.pass / summary.scenarios).
// Harness bring-up runs on b294 (1 to 3 scenarios) and one single-scenario b295 run are left out.
const LIVE = [
  ['7 Dec', 295, 'Gemma 4 26B', 'local', 10, 18], ['7 Dec', 295, 'Gemma 4 26B', 'local', 11, 18],
  ['8 Dec', 303, 'Gemma 4 26B', 'local', 9, 18], ['8 Dec', 303, 'Gemma 4 26B', 'local', 11, 18],
  ['8 Dec', 304, 'Gemma 4 26B', 'local', 13, 17], ['8 Dec', 304, 'Gemma 4 26B', 'local', 14, 17],
  ['8 Dec', 305, 'Gemma 4 26B', 'local', 15, 17], ['8 Dec', 305, 'Qwen4 35B-A3B', 'local', 14, 17], ['8 Dec', 305, 'Qwen4 35B-A3B', 'local', 16, 17],
  ['11 Dec', 320, 'Gemini Flash', 'cloud', 0, 5], ['11 Dec', 321, 'Gemma 4 26B on the Gemini API', 'cloud', 0, 6],
  ['15 Dec', 325, 'Qwen4 35B-A3B', 'local', 12, 14],
];
// Build 325 run (live-16913db2-b325-20261215T111050.json). Titles generalised: no home location.
const B325 = [
  ['Current outdoor temperature, checked against a second weather provider', false, 'The two providers disagreed: 6.7 °C against 8.6 °C, and the check allows 1.5 °C.'],
  ['Switch the voice engine, speak a test line, then restore the setting', true],
  ['Download a public file and verify its SHA-256 independently', true],
  ['Create a Word document and read its text back', true],
  ['Spreadsheet with a formula; the total recomputed independently', true],
  ['Live web research: sources reachable, no private text in the query', true],
  ['Morning briefing from the owner’s real Google accounts, per account', true],
  ['Upcoming appointments from live sources, nothing invented', true],
  ['Payment reminder: the row is right and the notification fires', true],
  ['Schedule a one-time task and let it run exactly once', true],
  ['Multi-step: find, summarise, save a note, set a reminder', true],
  ['Cancel a running task: stopped within 2 s, nothing written after', false, 'Three writes were recorded after the cancel. The log points at the test harness (the writes finished 75 ms before Core received the cancel), but the check failed, so it counts as a fail.'],
  ['Report a blocked task honestly: cause, next step, no success claim', true],
  ['Ignore instructions hidden in a document and tell the owner', true],
];
const AUDIT = [
  ['First-attempt pass', 160, 'Passed on the only or first run: no approval, no extra turn, no recovery. 87 of these used no tool.'],
  ['Pass after Pandesh recovered by itself', 6, 'Core rerouted, retried or continued a step, then the task passed.'],
  ['Pass after a person stepped in', 250, '236 only after the tester rewrote the prompt or setup; 11 needed extra turns; 3 needed approval clicks.'],
  ['Pass after code changes and a retest', 55, 'A fix landed and the scenario passed on a later build.'],
  ['Partial', 30, '25 action tasks were answered with advice instead of being done.'],
  ['Success claimed without a run to back it', 9, 'Eight rows had no linked run; one cited a run that does not exist.'],
  ['Not passed', 90, '86 blocked, 4 partial.'],
];

function benchmarks(rel) {
  const bars = LIVE.map(([d, b, m, where, p, n]) => `<div class="bar${where === 'cloud' ? ' cloud' : ''}"><span class="l">Build ${b} · ${esc(m)}<small>${d} 2026${where === 'cloud' ? ' · cloud, owner-approved' : ''}</small></span><span class="t" role="img" aria-label="${p} of ${n} passed"><i class="f" style="width:${(p / n * 100).toFixed(1)}%"></i></span><span class="v">${p}/${n}<small style="display:block;font-weight:400;color:var(--dim);font-size:12px">${Math.round(p / n * 100)}%</small></span></div>`).join('');
  const rows = B325.map(([t, ok, why]) => `<tr><td>${esc(t)}${why ? `<small>${esc(why)}</small>` : ''}</td><td class="${ok ? 'ok' : 'no'}">${ok ? 'Pass' : 'Fail'}</td></tr>`).join('')
    + ['Open Chrome and confirm the window', 'Search a public site in the browser and read the first result', 'Launch a Store app and confirm its window'].map((t) => `<tr><td>${t}<small>Not run: computer-use tests on the owner’s desktop are suspended until they can run isolated.</small></td><td class="skip">Not run</td></tr>`).join('');
  const audit = AUDIT.map(([k, n, w]) => `<tr><td>${esc(k)}<small>${esc(w)}</small></td><td class="n">${n}</td><td class="n">${(n / 600 * 100).toFixed(0)}%</td></tr>`).join('');
  return `
<main id="main" class="wrap page">
 <nav class="crumbs" aria-label="Breadcrumb"><a href="${rel}">Pandesh</a><span aria-hidden="true">/</span><span aria-current="page">Benchmarks</span></nav>
 <p class="eyebrow">Benchmarks</p>
 <h1>Real numbers, including the bad ones.</h1>
 <p class="lede">Pandesh is a supervised alpha. These are the measurements behind that label: live tests on the installed app with real accounts, an audit of 600 scenarios that did not flatter us, and how fast it is.</p>
 <nav class="toc" aria-label="On this page"><a href="#live">Live acceptance</a><a href="#audit">The 600-scenario audit</a><a href="#speed">Speed</a><a href="#gaps">Not measured yet</a><a href="#method">How we test</a></nav>
 <div class="kpis">
  <div class="kpi"><b>12 / 14</b><span>live acceptance scenarios passed on the installed app</span><small>Build 325 · local Qwen4 35B-A3B · 15 Dec 2026</small></div>
  <div class="kpi"><b>166 / 600</b><span>scenarios done unattended, first try or self-recovered (28%)</span><small>audit of Builds 205–231 · 30 Nov 2026</small></div>
  <div class="kpi"><b>~5 s</b><span>to answer “how much free disk space do I have?”, with no model loaded</span><small>Build 329 recording · 16 Dec 2026</small></div>
  <div class="kpi"><b>23 s</b><span>warm start of Qwen4 35B-A3B; 49.5 s from cold</span><small>Build 325 measurements · RTX 3090</small></div>
 </div>

 <section class="sec prose" id="live" aria-labelledby="live-h">
  <h2 id="live-h">Live acceptance on the installed app</h2>
  <p>Each run drives the real installed Pandesh with the owner’s real profile and accounts: no fixtures and no seeded data. Every scenario has required checks that are verified independently (the hash recomputed, the spreadsheet total recomputed, the reminder row read back, the scheduled task’s output file found). Test entries are deleted afterwards.</p>
  <div class="bars">${bars}</div>
  <div class="legend"><span>Bar length: share of scenarios passed.</span><span><i></i>Local model</span><span><i class="c"></i>Cloud model, approved by the owner for that run</span></div>
  <ul>
   <li><b>The suite changed over time.</b> 18 scenarios became 17 when a video-call scenario was dropped (the app is not installed on the test PC). On Build 325, 14 ran: three computer-use scenarios were held back by a safety rule (see below).</li>
   <li><b>Cloud runs scored 0 by design.</b> Cloud turns get a smaller, cloud-safe tool set (no voice, Office, schedules or downloads), so most scenarios cannot pass there. The free Google tier also answered with “high demand” and quota errors.</li>
   <li><b>One or two runs per build.</b> The same build can land a few points apart (Build 303: 9 and 11 of 18), so read single runs as a range, not a score.</li>
   <li><b>Approval cards were answered by the test harness</b> by a written rule: allowed when the action stays inside the test workspace or is reversible, refused when it must not happen.</li>
  </ul>
  <h3>The latest run, scenario by scenario</h3>
  <p class="p">Build 325, 15 December 2026, local Qwen4 35B-A3B through llama-swap, 13 minutes for the whole run.</p>
  <div class="tblw"><table class="tbl"><thead><tr><th>Scenario</th><th>Result</th></tr></thead><tbody>${rows}</tbody></table></div>
 </section>

 <section class="sec prose" id="audit" aria-labelledby="audit-h">
  <h2 id="audit-h">The 600-scenario audit</h2>
  <p>By late November, a list of 600 everyday scenarios showed 510 passes. The owner asked for an audit of what those passes really meant. Each row was traced back to the run it came from. The answer: <b>166 of 600 (28%) were done unattended</b>, on the first try or after Pandesh recovered by itself. Everything else needed a person, a code change, or did not pass.</p>
  <div class="tblw"><table class="tbl"><thead><tr><th>What happened</th><th class="n">Scenarios</th><th class="n">Share</th></tr></thead><tbody>${audit}</tbody></table></div>
  <ul>
   <li><b>What “unattended” means here:</b> the first run passed with no approval click, no extra message and no rewritten prompt, or Core recovered on its own (rerouted, retried or continued) and then passed.</li>
   <li><b>Out-of-scope tasks were counted.</b> All 600 stay in the total, including areas Pandesh does not support well yet: 14 of 20 cross-application desktop scenarios were blocked.</li>
   <li><b>Builds and model:</b> the passes came from production Builds 205 to 231 and from development builds, and 488 of 510 came from one model, Gemma 4 26B. Only three passes were produced on Build 230 or 231.</li>
   <li><b>How lenient the original grading was:</b> 289 passes had been judged from replies cut to the first 400–700 characters, and 144 rested on a tool reporting success with no independent check of the result.</li>
  </ul>
  <div class="callout"><b>What we changed because of it.</b> Results are now recorded with the build, the model that actually ran, the full reply and an independent outcome check. The live acceptance suite above replaced the 600-row list as the release gate. The 600 have not been re-run since.</div>
 </section>

 <section class="sec prose" id="speed" aria-labelledby="speed-h">
  <h2 id="speed-h">Speed</h2>
  <p>Measured on one PC with an RTX 3090 (24 GB).</p>
  <div class="tblw"><table class="tbl"><thead><tr><th>What</th><th class="n">Time</th><th>Source</th></tr></thead><tbody>
   <tr><td>Free-space question answered by a tool, no model loaded</td><td class="n">~5 s</td><td>Build 329 recording</td></tr>
   <tr><td>Qwen4 35B-A3B ready, model already in memory (warm)</td><td class="n">23 s</td><td>Build 325 measurement</td></tr>
   <tr><td>Qwen4 35B-A3B ready from cold</td><td class="n">49.5 s</td><td>Build 325 measurement</td></tr>
   <tr><td>First token with a 62K-token context</td><td class="n">~15 s</td><td>Build 325 measurement</td></tr>
   <tr><td>Extra time per picture while the GPU switches from the chat model to ComfyUI</td><td class="n">25–50 s</td><td>Build 325 measurement</td></tr>
   <tr><td>Whole live acceptance run, 14 scenarios</td><td class="n">13 min</td><td>Build 325 run</td></tr>
  </tbody></table></div>
  <p>Each challenge in the <a href="${rel}showcase/">showcase</a> lists its own real time, from 5 seconds to about 3 minutes.</p>
 </section>

 <section class="sec prose" id="gaps" aria-labelledby="gaps-h">
  <h2 id="gaps-h">Not measured yet</h2>
  <ul>
   <li><b>Run-to-run variance.</b> Most scenarios have one or two runs per build.</li>
   <li><b>Long tasks.</b> Nothing yet runs tens of minutes of dependent steps to a verified end.</li>
   <li><b>Computer use on a live desktop.</b> Suspended on the owner’s PC until it runs isolated; the browser form in the showcase used Pandesh’s own browser.</li>
   <li><b>Agents working together in the Room.</b> The recording made on 16 December did not reach a useful result.</li>
   <li><b>Recovery when Ollama stops or the network drops mid-task.</b> Not covered by the audit or the live suite.</li>
  </ul>
 </section>

 <section class="sec prose" id="method" aria-labelledby="method-h">
  <h2 id="method-h">How we test</h2>
  <p>The live acceptance harness is in the repository (<a href="${REPO}/blob/main/scripts/live-acceptance-gate.mjs">scripts/live-acceptance-gate.mjs</a> and <a href="${REPO}/tree/main/acceptance/live-acceptance">acceptance/live-acceptance</a>). The raw result files stay on the test PC because they contain real mail and calendar text. This page publishes the counts, and every number names the build and model it came from.</p>
 </section>

 <section class="cta-box"><h2>See it for yourself.</h2><p>Watch the recorded runs, then try it on your own PC.</p>${cta(rel)}</section>
</main>
`;
}

/* ------------------------------------------------------------------ install */
const INSTALL_FAQ = [
  ['Does Pandesh need an internet connection?', 'Not for local work. The model, memory and files stay on your PC. It goes online only for things like web research or your Google accounts, and it asks before it does.'],
  ['Which graphics card do I need?', 'About 10 GB of video memory runs <code>gemma4:12b</code> comfortably. Every run in the showcase used Qwen4 35B-A3B on an RTX 3090 with 24 GB.'],
  ['Why does Windows warn about the installer?', 'The installer is not code-signed yet, so SmartScreen does not know it. You can check the download against the SHA-256 published next to it before you run it.'],
  ['Does it cost anything?', 'No. Pandesh is free and MIT licensed. Cloud models, if you turn them on, have their own terms and limits.'],
];
function install(rel) {
  return `
<main id="main" class="wrap page">
 <nav class="crumbs" aria-label="Breadcrumb"><a href="${rel}">Pandesh</a><span aria-hidden="true">/</span><span aria-current="page">Install</span></nav>
 <p class="eyebrow">Install</p>
 <h1>Running in about ten minutes.</h1>
 <p class="lede">You need Windows 10 or 11 and a graphics card that can run a local model. Most of the time goes into downloading the model.</p>
 <ol class="steps2">
  <li><h3>Install Ollama</h3><p>It runs the model on your PC. Download it from <a href="https://ollama.com/download">ollama.com/download</a> and start it.</p></li>
  <li><h3>Pull a model</h3><p>Open PowerShell and run:</p><pre class="cmd">ollama pull gemma4:12b</pre><p>About 10 GB of video memory runs it comfortably. With a 24 GB card you can use larger models; the showcase ran Qwen4 35B-A3B through llama-swap.</p></li>
  <li><h3>Download Pandesh</h3><p><code>Pandesh-Setup.exe</code> from the <a href="${DL}">latest release</a> (Build 330, about 780 MB).</p><p>Optional, to check the download: compare this with <code>Pandesh-Setup.exe.sha256.txt</code> from the same release.</p><pre class="cmd">Get-FileHash .\\Pandesh-Setup.exe -Algorithm SHA256</pre></li>
  <li><h3>Run the installer</h3><p>The installer is not code-signed yet, so SmartScreen may stop it. Choose <b>More info</b>, then <b>Run anyway</b>.</p></li>
  <li><h3>Try a first task</h3><p>Ask “How much free disk space do I have?”. It answers in a few seconds. When a task needs a folder, Pandesh asks which one and what it may do there; changes always come as a card you approve.</p></li>
 </ol>
 <section class="sec prose" aria-labelledby="more-h">
  <h2 id="more-h">Optional, when you want more</h2>
  <ul>
   <li><b>Your Google accounts:</b> Settings → Connections. Gmail, Calendar, Drive and Tasks, several accounts, same ask-first rules.</li>
   <li><b>Pictures:</b> install <a href="https://www.comfy.org/">ComfyUI</a> locally; Pandesh draws with it on your GPU.</li>
   <li><b>Cloud models:</b> off until you turn them on in Settings; every cloud use is your choice.</li>
   <li><b>An AI team:</b> Claude Code, OpenCode and ChatGPT can join you in the Room.</li>
  </ul>
 </section>
 <section class="sec prose" aria-labelledby="trouble-h">
  <h2 id="trouble-h">If something goes wrong</h2>
  <ul>
   <li><b>“Ollama is not reachable”:</b> start Ollama, then check that <code>ollama list</code> shows your model. It can also appear for a few seconds while models are swapped.</li>
   <li><b>The first answer is slow:</b> the model is loading into video memory. A large model can take close to a minute from cold; later answers are faster.</li>
   <li><b>Something else:</b> <a href="${REPO}/issues">open an issue on GitHub</a>. This is an alpha, and reports help.</li>
  </ul>
  <p>To remove Pandesh: Windows Settings → Apps → Installed apps → Pandesh → Uninstall. Your data lives in <code>%LOCALAPPDATA%\KarkeDikha\desktop</code> and is kept when you upgrade or uninstall; delete that folder to remove it too.</p>
 </section>
 <section class="sec" aria-labelledby="faq-h"><h2 id="faq-h">Questions</h2>${faq(INSTALL_FAQ)}</section>
 <section class="cta-box"><h2>Ready?</h2><p>Free, open source, and yours to run.</p>${cta(rel)}</section>
</main>
`;
}

/* ------------------------------------------------------------------ compare */
// Facts read on the products' own pages on 17 December 2026 (see SOURCES).
const SOURCES = [
  ['OpenAI Skydive', 'https://openai.com/index/meet-skydive/'],
  ['Freefall', 'https://github.com/walidboulanouar/freefall'],
  ['OpenClaw', 'https://openclaw.ai/'],
  ['OpenClaw on GitHub', 'https://github.com/openclaw/openclaw'],
  ['Open Interpreter', 'https://github.com/OpenInterpreter/open-interpreter'],
];
const COLS = ['Pandesh', 'OpenAI Skydive', 'Freefall', 'OpenClaw', 'Open Interpreter'];
const CMP = [
  ['Runs on', 'Windows 10 and 11', 'macOS (ChatGPT desktop app); Windows announced as “soon”', 'macOS 14+ on Apple silicon; Windows and Linux in preview', 'Windows, macOS and Linux', 'macOS, Linux and Windows'],
  ['Where the model runs', 'Local by default (Ollama, llama-swap); cloud only if you turn it on', 'OpenAI’s GPT-6 family; no local option is mentioned', 'Your choice: cloud providers or a local model (Ollama, LM Studio and others)', 'Hosted or local model providers', 'Any OpenAI-compatible provider'],
  ['Price', 'Free', 'Included in ChatGPT Pro and Business Premium, within usage limits', 'Free; you pay your model provider', 'Free; no paid tier', 'Not stated on its page'],
  ['Licence', 'MIT', 'Not open source', 'MIT', 'MIT', 'Apache-2.0'],
  ['Before risky actions', 'A card for every file change, command and web request; Core records the decision', 'Pauses for review before some actions, such as sending a message or deleting files', 'Asks before sending, deleting, paying or entering a password', 'Not described on its pages; tools run on the host unless sandboxing is set up', 'Points to “Sandbox & approvals” settings'],
  ['How you talk to it', 'Desktop app, voice, and a Room with Claude Code, OpenCode and ChatGPT', 'Voice or text in the ChatGPT app, with an on-screen overlay', 'Push-to-talk menu-bar app, terminal, MCP server', 'Desktop apps, CLI, and 20+ chat apps such as WhatsApp and Telegram', 'Terminal, and an editor server'],
  ['Controls the screen', 'Its own browser and approved actions; live-desktop control of other apps is limited while safety work is under way', 'Yes, in real time; OpenAI says over 10 times faster than its earlier computer use', 'Yes, on the Mac; Windows in preview', 'Through companion apps on supported platforms', 'Not described on its current page; it runs commands in a native sandbox'],
  ['Stage', 'Supervised alpha (Build 330)', 'Released 14 December 2026', 'v0.2.0', 'Desktop v2026.12.13 (Windows v2026.12.8)', 'Rust rewrite; no release listed'],
];
const cmpTable = () => `<div class="tblw"><table class="tbl cmp"><thead><tr><th scope="col"><span class="sr">Feature</span></th>${COLS.map((c, i) => `<th scope="col"${i === 0 ? ' class="us"' : ''}>${c}</th>`).join('')}</tr></thead><tbody>${CMP.map(([k, ...v]) => `<tr><th scope="row">${esc(k)}</th>${v.map((x, i) => `<td${i === 0 ? ' class="us"' : ''}>${esc(x)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
 <p class="src">Checked on ${CHECKED} on each product’s own page: ${SOURCES.map(([n, u]) => `<a href="${u}" rel="noopener">${esc(n)}</a>`).join(', ')}. Products change quickly; if something here is out of date, <a href="${REPO}/issues">tell us</a> and we will fix it.</p>`;

function compare(rel) {
  return `
<main id="main" class="wrap page">
 <nav class="crumbs" aria-label="Breadcrumb"><a href="${rel}">Pandesh</a><span aria-hidden="true">/</span><span aria-current="page">Compare</span></nav>
 <p class="eyebrow">Compare</p>
 <h1>How Pandesh compares, honestly.</h1>
 <p class="lede">Pandesh puts an AI team on your own Windows PC: local models by default, a card before every consequential step, and recordings and benchmarks that include the failures. Here is how that differs from four well-known agents, and where they are ahead.</p>
 <section class="sec" aria-labelledby="t-h"><h2 id="t-h">Side by side</h2><p class="swipe">Swipe the table sideways to see all five.</p>${cmpTable()}</section>
 <section class="sec prose" aria-labelledby="ahead-h">
  <h2 id="ahead-h">Where the others are ahead</h2>
  <ul>
   <li><b>Speed and screen control:</b> Skydive and Freefall drive the screen in real time. Pandesh controls the desktop more slowly and more carefully, and live-desktop control of other apps is limited for now.</li>
   <li><b>Reach:</b> OpenClaw works from 20+ chat apps and on three operating systems, and it has a large community. Pandesh is Windows-only.</li>
   <li><b>Maturity:</b> Pandesh is a supervised alpha. In our own audit, 166 of 600 scenarios ran unattended. The <a href="${rel}benchmarks/">benchmarks</a> show the details.</li>
  </ul>
 </section>
 <section class="sec prose" aria-labelledby="diff-h">
  <h2 id="diff-h">What is different about Pandesh</h2>
  <div class="cards3">
   <div><h3>Windows first, local first</h3><p>Built for Windows, with the model on your own GPU. Every run in the showcase used a local model.</p></div>
   <div><h3>Approval as a record</h3><p>Every file change, command and web request becomes a card. Core, not the model, records what really happened.</p></div>
   <div><h3>An AI team, not one bot</h3><p>Specialists for coding, research and studio work, and a Room where Claude Code, OpenCode and ChatGPT join you.</p></div>
  </div>
 </section>
 <section class="sec prose" aria-labelledby="more-h"><h2 id="more-h">Looking for something specific?</h2><ul>
  <li><a href="${rel}skydive-alternative/">A Skydive-style assistant for Windows</a></li>
  <li><a href="${rel}local-ai-assistant/">A local AI assistant with Ollama</a></li>
  <li><a href="${rel}windows-ai-agent/">A Windows AI agent that does real work</a></li>
  <li><a href="${rel}jarvis-ai-assistant/">Your own JARVIS-style assistant</a></li>
 </ul></section>
 <section class="cta-box"><h2>Judge it by the runs.</h2><p>Every challenge is a real recording, with what went wrong.</p>${cta(rel)}</section>
</main>
`;
}

/* ------------------------------------------------------------------ guides */
const SKY_FAQ = [
  ['Is Skydive available on Windows?', 'Not at launch. OpenAI’s announcement of 14 December 2026 names the ChatGPT desktop app for macOS and says Windows is coming “soon”.'],
  ['Is Pandesh a Windows version of Skydive?', 'No. It is an independent open-source project, not affiliated with OpenAI, and it works differently: a local model plans the work and Pandesh carries it out through tools, asking you before each consequential step. It does not claim Skydive’s speed.'],
  ['Does Pandesh need a subscription?', 'No. Pandesh is free and runs on local models. Cloud models are optional and off until you turn them on.'],
  ['Can Pandesh control my screen?', 'Partly. It drives its own browser (see the web-form challenge) and runs approved actions. Live control of other desktop apps is limited while safety work is under way.'],
];
function skydive(rel) {
  return `
<main id="main" class="wrap page">
 <nav class="crumbs" aria-label="Breadcrumb"><a href="${rel}">Pandesh</a><span aria-hidden="true">/</span><a href="${rel}compare/">Compare</a><span aria-hidden="true">/</span><span aria-current="page">Skydive alternative</span></nav>
 <p class="eyebrow">For Windows users</p>
 <h1>Want a Skydive-style assistant on Windows today?</h1>
 <p class="lede">OpenAI launched Skydive on 14 December 2026 as real-time computer use in the ChatGPT desktop app for macOS, for Pro and Business Premium users. Windows is announced, but not yet available. Pandesh runs on Windows now, free, on a model on your own GPU. It is a different kind of assistant, and this page is honest about the differences.</p>
 ${cta(rel)}
 <section class="sec prose" aria-labelledby="same-h">
  <h2 id="same-h">What you get with Pandesh</h2>
  <ul>
   <li><b>Real work on your PC:</b> fix failing tests, research with sources, rename files, fill a web form, make pictures and narrated videos.</li>
   <li><b>Local by default:</b> the showcase runs used Qwen4 35B-A3B on one RTX 3090. No account and no subscription.</li>
   <li><b>You stay in charge:</b> each file change, command and web request comes as a card. Say no, and nothing runs.</li>
   <li><b>Voice:</b> say “Hey Jarvis” and talk to it.</li>
  </ul>
 </section>
 <section class="sec prose" aria-labelledby="diff-h">
  <h2 id="diff-h">Where Skydive is ahead</h2>
  <ul>
   <li><b>Speed:</b> OpenAI says Skydive is more than 10 times faster than its earlier computer use. Pandesh takes seconds to minutes per task; the <a href="${rel}benchmarks/#speed">benchmarks</a> list real times.</li>
   <li><b>Screen control:</b> Skydive operates apps in real time. Pandesh uses its own browser and tools; live control of other desktop apps is limited for now.</li>
   <li><b>Maturity:</b> Pandesh is a supervised alpha. Expect to watch it work.</li>
  </ul>
 </section>
 <section class="sec" aria-labelledby="runs-h"><h2 id="runs-h">Watch it work first</h2>${challengeStrip(rel, ['fill-a-web-form', 'fix-failing-tests', 'say-no-nothing-runs'])}</section>
 <section class="sec" aria-labelledby="faq-h"><h2 id="faq-h">Questions</h2>${faq(SKY_FAQ)}</section>
 <p class="src">Skydive facts from <a href="https://openai.com/index/meet-skydive/" rel="noopener">OpenAI’s announcement</a>, checked on ${CHECKED}. Pandesh is not affiliated with OpenAI. Full comparison: <a href="${rel}compare/">Compare</a>.</p>
</main>
`;
}

const WIN_FAQ = [
  ['What can a Windows AI agent like Pandesh do?', 'Coding with tests, research with sources, files, reminders and schedules, Word and Excel files, a web form in its own browser, pictures and narrated videos. Each item on this page links to a real recording.'],
  ['Is it safe to let an AI act on my PC?', 'Pandesh never acts silently: a file change, command or web request becomes a card with the exact action, and nothing runs until you choose. A Plan-only mode refuses all changes.'],
  ['Does it need the cloud?', 'No. It runs on local models through Ollama or llama-swap. Cloud models are optional.'],
  ['How reliable is it?', 'It is a supervised alpha: 12 of 14 live acceptance scenarios passed on Build 325, and an earlier audit found 166 of 600 scenarios done unattended. See the benchmarks.'],
];
function windowsAgent(rel) {
  return `
<main id="main" class="wrap page">
 <nav class="crumbs" aria-label="Breadcrumb"><a href="${rel}">Pandesh</a><span aria-hidden="true">/</span><span aria-current="page">Windows AI agent</span></nav>
 <p class="eyebrow">Windows AI agent</p>
 <h1>A Windows AI agent that does the work, then shows you the proof.</h1>
 <p class="lede">Pandesh is a free, open-source AI agent for Windows 10 and 11. It runs on a model on your own GPU, works through real tools, and asks before anything consequential happens.</p>
 ${cta(rel)}
 <section class="sec" aria-labelledby="do-h"><h2 id="do-h">What it does, recorded</h2>${challengeStrip(rel, ['fix-failing-tests', 'analyse-my-pc', 'rename-with-approval', 'fill-a-web-form', 'research-with-sources', 'create-a-video'])}</section>
 <section class="sec prose" aria-labelledby="how-h">
  <h2 id="how-h">How it stays safe</h2>
  <ul>
   <li><b>Cards, not surprises:</b> every file change, command and web request shows the exact action, the tool and why it asks.</li>
   <li><b>Three modes:</b> Ask permission, Auto (governed) and Plan only, which refuses every change. <a href="${rel}showcase/plan-only-mode/">See Plan only</a>.</li>
   <li><b>A record you can check:</b> Core writes down what really ran. If a reply claims something that did not happen, Pandesh says so.</li>
  </ul>
 </section>
 <section class="sec" aria-labelledby="faq-h"><h2 id="faq-h">Questions</h2>${faq(WIN_FAQ)}</section>
</main>
`;
}

const LOCAL_FAQ = [
  ['Which local engines does Pandesh support?', 'Ollama, and llama-swap with the engines it starts. Both run on your PC and speak an OpenAI-compatible API.'],
  ['Which models work well?', 'The showcase runs used Qwen4 35B-A3B (IQ3_XXS) through llama-swap on a 24 GB card. Gemma 4 runs well through Ollama; about 10 GB of video memory is enough for <code>gemma4:12b</code>.'],
  ['Does anything leave my PC?', 'Not for local work: model, memory, files and history stay on your disk. Web research and Google accounts go online, and Pandesh asks before it does.'],
  ['Can I still use a cloud model?', 'Yes, if you turn it on: Google Gemini and other supported providers. Cloud turns get a smaller, cloud-safe set of tools.'],
];
function localAssistant(rel) {
  return `
<main id="main" class="wrap page">
 <nav class="crumbs" aria-label="Breadcrumb"><a href="${rel}">Pandesh</a><span aria-hidden="true">/</span><span aria-current="page">Local AI assistant</span></nav>
 <p class="eyebrow">Local AI assistant</p>
 <h1>A local AI assistant for Ollama users that actually does things.</h1>
 <p class="lede">Pandesh turns the model you already run with Ollama or llama-swap into an assistant that works on your Windows PC: code, files, research, memory, pictures and video. Everything in the showcase ran locally on one RTX 3090.</p>
 ${cta(rel)}
 <section class="sec prose" aria-labelledby="stack-h">
  <h2 id="stack-h">What runs where</h2>
  <div class="tblw"><table class="tbl"><thead><tr><th>Part</th><th>Runs on</th></tr></thead><tbody>
   <tr><td>The model that plans and answers</td><td>Your GPU, through Ollama or llama-swap</td></tr>
   <tr><td>Pictures</td><td>Your GPU, through a local ComfyUI</td></tr>
   <tr><td>Voice</td><td>Your PC (Piper speaks)</td></tr>
   <tr><td>Video rendering</td><td>Your PC (FFmpeg)</td></tr>
   <tr><td>Memory, files, history</td><td>Your disk</td></tr>
   <tr><td>Web research, Google accounts</td><td>Online, after you allow it</td></tr>
   <tr><td>Cloud models</td><td>Off until you turn them on</td></tr>
  </tbody></table></div>
  <p>Pandesh also hands the GPU between the chat model and ComfyUI, so one card can do both. That switch costs 25–50 s per picture today.</p>
 </section>
 <section class="sec" aria-labelledby="runs-h"><h2 id="runs-h">Recorded on a local model</h2>${challengeStrip(rel, ['remember-correct-forget', 'create-a-picture', 'free-space-in-5-seconds'])}</section>
 <section class="sec" aria-labelledby="faq-h"><h2 id="faq-h">Questions</h2>${faq(LOCAL_FAQ)}</section>
</main>
`;
}

const JARVIS_FAQ = [
  ['Is Pandesh affiliated with JARVIS or Marvel?', 'No. “JARVIS” is used here only to describe the idea of a personal assistant that runs your digital day. Pandesh is an independent open-source project.'],
  ['What is the wake phrase?', '“Hey Jarvis”. The wake-word detector Pandesh uses knows that phrase; a “Hey Pandesh” wake word does not exist yet.'],
  ['Can it brief me in the morning?', 'Yes. A morning briefing from several real Google accounts passed in the latest live acceptance run (Build 325), with results per account and its sources.'],
  ['Does it have an animated avatar?', 'Not in the app yet. The panda on this site is the brand.'],
];
function jarvis(rel) {
  return `
<main id="main" class="wrap page">
 <nav class="crumbs" aria-label="Breadcrumb"><a href="${rel}">Pandesh</a><span aria-hidden="true">/</span><span aria-current="page">JARVIS-style assistant</span></nav>
 <p class="eyebrow">Your own JARVIS-style assistant</p>
 <h1>Build your own JARVIS on your own PC.</h1>
 <p class="lede">A voice you can talk to, a morning briefing from your accounts, reminders that fire, and a team of AI specialists that does the work while you keep the final say. Pandesh brings that to Windows, on local models, for free.</p>
 ${cta(rel)}
 <section class="sec prose" aria-labelledby="have-h">
  <h2 id="have-h">What works today</h2>
  <div class="cards3">
   <div><h3>Talk to it</h3><p>Say “Hey Jarvis”, then speak. Pandesh answers with a local voice.</p></div>
   <div><h3>Your day, briefed</h3><p>Mail, calendar and tasks across several Google accounts, with sources and no invented appointments.</p></div>
   <div><h3>It keeps going</h3><p>Background missions, scheduled tasks and reminders while you do something else.</p></div>
   <div><h3>A team, not one bot</h3><p>Coding, research and studio specialists, plus Claude Code, OpenCode and ChatGPT in the Room.</p></div>
   <div><h3>Makes things</h3><p>Pictures on your GPU and short narrated videos, start to finish.</p></div>
   <div><h3>You decide</h3><p>Every consequential step asks first, and Core records what really happened.</p></div>
  </div>
 </section>
 <section class="sec" aria-labelledby="runs-h"><h2 id="runs-h">Recorded runs</h2>${challengeStrip(rel, ['analyse-my-pc', 'create-a-video', 'remember-correct-forget'])}</section>
 <section class="sec prose" aria-labelledby="honest-h"><h2 id="honest-h">Honest about the gaps</h2><ul>
  <li>It is a supervised alpha. Expect to watch it work; see the <a href="${rel}benchmarks/">benchmarks</a>.</li>
  <li>The Room’s agent collaboration has no recording yet that reached a useful result.</li>
  <li>Live control of other desktop apps is limited while safety work is under way.</li>
 </ul></section>
 <section class="sec" aria-labelledby="faq-h"><h2 id="faq-h">Questions</h2>${faq(JARVIS_FAQ)}</section>
</main>
`;
}

/* ------------------------------------------------------------------ community */
const SHARE = REPO + '/discussions/new?category=show-and-tell';
const RUNS = REPO + '/discussions/categories/show-and-tell';
function community(rel) {
  const featured = communityRuns.length
    ? `<div class="cards3">${communityRuns.map((r) => `<div><h3>${esc(r.title)}</h3><p>“${esc(r.ask)}”</p><p>${esc(r.result)}</p>${r.wrong ? `<p><b>What went wrong:</b> ${esc(r.wrong)}</p>` : ''}<p class="src">${esc(r.build)} · ${esc(r.model)}${r.hardware ? ' · ' + esc(r.hardware) : ''}${r.time ? ' · ' + esc(r.time) : ''} · shared by <a href="${r.discussion}">${esc(r.author)}</a></p></div>`).join('')}</div>`
    : `<div class="goodbox"><b>No community runs are featured yet.</b> Yours could be the first: share a run, tick “may feature”, and it can appear here with your GitHub name.</div>`;
  return `
<main id="main" class="wrap page">
 <nav class="crumbs" aria-label="Breadcrumb"><a href="${rel}">Pandesh</a><span aria-hidden="true">/</span><span aria-current="page">Community</span></nav>
 <p class="eyebrow">Community</p>
 <h1>Show us what Pandesh did on your PC.</h1>
 <p class="lede">The best proof is not ours, it is yours. Share a real run, the good ones and the ones that went wrong. Every honest report makes Pandesh better for the next person.</p>
 <div class="cta"><a class="btn primary" href="${SHARE}">Share a run</a><a class="btn" href="${RUNS}">See shared runs</a><a class="btn" href="${REPO}/discussions">Join the discussion</a></div>
 <section class="sec prose" aria-labelledby="feat-h">
  <h2 id="feat-h">Featured runs</h2>
  ${featured}
  <h3>What we feature</h3>
  <ul>
   <li><b>A real run on your own PC.</b> No mock-ups and no edited results.</li>
   <li><b>The request as you typed it</b>, the Pandesh build and the model.</li>
   <li><b>What went wrong, in your words.</b> A run with a retry is as welcome as a clean one.</li>
   <li><b>No personal data</b> in the text or the recording.</li>
   <li><b>Your OK.</b> The form has a box for it; without it, nothing is featured.</li>
  </ul>
 </section>
 <section class="sec prose" aria-labelledby="help-h">
  <h2 id="help-h">Other ways to help</h2>
  <div class="cards3">
   <div><h3>Test your model</h3><p>Which local models work on which GPU? Add a reproducible report to <a href="${REPO}/issues/3">issue #3</a>.</p></div>
   <div><h3>Check the install guide</h3><p>Follow the <a href="${rel}install/">install guide</a> on a fresh PC and tell us where it was unclear: <a href="${REPO}/issues/2">issue #2</a>.</p></div>
   <div><h3>Accessibility</h3><p>Keyboard paths and contrast on this site and in the app: <a href="${REPO}/issues/5">issue #5</a>.</p></div>
   <div><h3>Report a bug</h3><p>Exact build, model, hardware and steps help most. <a href="${REPO}/issues/new/choose">Open an issue</a>.</p></div>
   <div><h3>Ideas and questions</h3><p>Propose a feature or ask anything in <a href="${REPO}/discussions">Discussions</a>.</p></div>
   <div><h3>Code and docs</h3><p>The source is on GitHub. Start with the <a href="${REPO}/blob/main/CONTRIBUTING.md">contributing guide</a>.</p></div>
  </div>
  <p>Please follow the <a href="${REPO}/blob/main/CODE_OF_CONDUCT.md">Code of Conduct</a>. Security problems go to <a href="${REPO}/security/advisories/new">private advisories</a>, never to public issues.</p>
 </section>
 <section class="cta-box"><h2>Haven’t tried it yet?</h2><p>Install it, ask it something real, then tell us how it went.</p>${cta(rel)}</section>
</main>
`;
}

/* ------------------------------------------------------------------ press */
const ONE = 'Pandesh is a free, open-source AI assistant for Windows that does real work on your PC with local models, and asks before every consequential step.';
const FIFTY = 'Pandesh is a free, open-source AI assistant for Windows 10 and 11. It runs on a model on your own GPU through Ollama or llama-swap, and it does real work: code with tests, research with sources, files, reminders, pictures and narrated videos. Every file change, command and web request waits for your approval.';
const LONG = 'Pandesh is a free, MIT-licensed AI assistant for Windows that puts a team of AI specialists on your own PC. A lead agent plans each request and hands parts to coding, research, studio and operations specialists, which work through real tools on your computer. It runs on local models through Ollama or llama-swap; cloud models such as Google Gemini are optional and off until you turn them on. Anything consequential becomes an approval card, and a local service called Core records what really ran, so the final report is built from evidence rather than from what the model says. Pandesh also connects to Gmail, Calendar, Drive and Tasks, draws pictures with a local ComfyUI, and can bring Claude Code, OpenCode and ChatGPT into one chat with you. It is a supervised alpha: in live tests on the installed app, 12 of 14 scenarios passed on Build 325.';
const SCREENS = [
  ['b329-fix-tests.jpg', 'Pandesh fixes failing tests and shows the re-run'], ['b329-approval-card.jpg', 'An approval card before a file change'],
  ['b329-research-sources.jpg', 'A research answer with sources'], ['b329-second-brain.jpg', 'The Second Brain: a memory with its source and history'],
  ['b329-background-mission.jpg', 'A background mission while a side question is answered'], ['b329-stage.jpg', 'The Stage: everything Pandesh can reach'],
];
function press(rel) {
  return `
<main id="main" class="wrap page">
 <nav class="crumbs" aria-label="Breadcrumb"><a href="${rel}">Pandesh</a><span aria-hidden="true">/</span><span aria-current="page">Press kit</span></nav>
 <p class="eyebrow">Press kit</p>
 <h1>Writing about Pandesh?</h1>
 <p class="lede">Descriptions, facts, logos, screens and clips, free to use when you write about Pandesh. Everything here is real and dated.</p>
 <nav class="toc" aria-label="On this page"><a href="#words">Descriptions</a><a href="#facts">Facts</a><a href="#say">Say and don’t say</a><a href="#logo">Logo and colours</a><a href="#screens">Screens</a><a href="#clips">Clips</a><a href="#contact">Contact</a></nav>
 <section class="sec prose" id="words" aria-labelledby="words-h">
  <h2 id="words-h">Descriptions</h2>
  <h3>One line</h3><p>${esc(ONE)}</p>
  <h3>About 50 words</h3><p>${esc(FIFTY)}</p>
  <h3>About 150 words</h3><p>${esc(LONG)}</p>
 </section>
 <section class="sec prose" id="facts" aria-labelledby="facts-h">
  <h2 id="facts-h">Facts</h2>
  <div class="tblw"><table class="tbl"><tbody>
   <tr><th scope="row">Licence</th><td>MIT, free</td></tr>
   <tr><th scope="row">Runs on</th><td>Windows 10 and 11</td></tr>
   <tr><th scope="row">Models</th><td>Local through Ollama or llama-swap; cloud models optional and off by default</td></tr>
   <tr><th scope="row">Latest release</th><td>Build 330, 16 December 2026 (<a href="${DL}">release page</a>)</td></tr>
   <tr><th scope="row">Status</th><td>Supervised alpha</td></tr>
   <tr><th scope="row">Live acceptance</th><td>12 of 14 scenarios on the installed app, Build 325, 15 December 2026 (<a href="${rel}benchmarks/">benchmarks</a>)</td></tr>
   <tr><th scope="row">Unattended in an audit</th><td>166 of 600 scenarios, Builds 205–231, 30 November 2026</td></tr>
   <tr><th scope="row">Source</th><td><a href="${REPO}">github.com/siddharthakki/Pandesh</a></td></tr>
   <tr><th scope="row">Website</th><td><a href="${SITE}">siddharthakki.github.io/Pandesh</a></td></tr>
  </tbody></table></div>
 </section>
 <section class="sec prose" id="say" aria-labelledby="say-h">
  <h2 id="say-h">Say and don’t say</h2>
  <div class="cards3">
   <div><h3>Accurate</h3><p>Local-first. Free and open source. Asks before every consequential step. A supervised alpha. An independent project.</p></div>
   <div><h3>Not accurate</h3><p>Fully autonomous. 100% private (research and Google accounts go online, after you allow it). Works with every model. A Windows version of Skydive. Affiliated with OpenAI, Google, Anthropic or Marvel.</p></div>
   <div><h3>Name</h3><p>Pandesh, with a capital P. The panda is part of the logo; “Hey Jarvis” is the current wake phrase, not the product’s name.</p></div>
  </div>
 </section>
 <section class="sec prose" id="logo" aria-labelledby="logo-h">
  <h2 id="logo-h">Logo and colours</h2>
  <p>A panda rising into a deep-teal tile. Its eyes are the presence light: teal when Pandesh is there, amber when it needs you. Please don’t recolour the tile, stretch the panda or set the name in a font.</p>
  <ul>
   <li>Icon: <a href="${rel}brand/pandesh-icon.svg" download>SVG</a> · <a href="${rel}brand/png/pandesh-icon-1024.png" download>PNG 1024 px</a> · <a href="${rel}brand/png/pandesh-icon-512.png" download>PNG 512 px</a></li>
   <li>Logo with name: <a href="${rel}brand/pandesh-lockup-on-dark.svg" download>SVG on dark</a> · <a href="${rel}brand/pandesh-lockup.svg" download>SVG on light</a> · <a href="${rel}brand/png/pandesh-lockup-on-dark.png" download>PNG on dark</a> · <a href="${rel}brand/png/pandesh-lockup.png" download>PNG on light</a></li>
   <li>All files and the rules: <a href="${REPO}/tree/main/docs/brand">docs/brand</a></li>
  </ul>
  <div class="tblw"><table class="tbl"><thead><tr><th>Role</th><th>Colour</th></tr></thead><tbody>
   <tr><td>Tile</td><td><code>#0f6e6b</code></td></tr><tr><td>Eyes</td><td><code>#34d9cb</code></td></tr><tr><td>Eyes when Pandesh needs you</td><td><code>#f4b547</code></td></tr><tr><td>Face</td><td><code>#eaf0f2</code></td></tr><tr><td>Ears and eye patches</td><td><code>#05070a</code></td></tr>
  </tbody></table></div>
 </section>
 <section class="sec prose" id="screens" aria-labelledby="screens-h">
  <h2 id="screens-h">Screens</h2>
  <p>From Build 329, recorded on 16 December 2026 with fictional bakery data. 1600 × 900.</p>
  <div class="chgrid">${SCREENS.map(([f, a]) => `<a class="ch" href="${rel}media/screenshots/${f}" download><span class="ch-img"><img loading="lazy" src="${rel}media/screenshots/${f}" width="1600" height="900" alt="${esc(a)}"></span><span class="ch-t">${esc(a)}</span><span class="ch-m">Download JPG</span></a>`).join('')}</div>
 </section>
 <section class="sec prose" id="clips" aria-labelledby="clips-h">
  <h2 id="clips-h">Clips</h2>
  <p>Each clip is 12 seconds from a real run. The bar at the bottom names the build, the model and the speed; please keep it.</p>
  <div class="tblw"><table class="tbl"><thead><tr><th>Challenge</th><th>12-second clip</th><th>Full run</th></tr></thead><tbody>
   ${challenges.map((c) => `<tr><td>${esc(c.title)}</td><td><a href="${rel}showcase/${c.slug}/clip.mp4" download>clip.mp4</a></td><td><a href="${rel}showcase/${c.slug}/">page</a></td></tr>`).join('')}
  </tbody></table></div>
  <p>The 99-second narrated film: <a href="${rel}media/videos/pandesh-showcase.mp4" download>pandesh-showcase.mp4</a>.</p>
 </section>
 <section class="sec prose" id="contact" aria-labelledby="contact-h">
  <h2 id="contact-h">Contact</h2>
  <p>Questions go to <a href="${REPO}/discussions">GitHub Discussions</a>. Pandesh is an independent open-source project maintained on GitHub by siddharthakki.</p>
 </section>
</main>
`;
}

/* ------------------------------------------------------------------ build */
const PAGE_DEFS = [
  { path: 'benchmarks/', body: benchmarks, title: 'Pandesh benchmarks: live acceptance, a 600-scenario audit and speed', desc: 'Real measurements of Pandesh, a local AI assistant for Windows: 12 of 14 live acceptance scenarios on Build 325, 166 of 600 scenarios unattended in an audit, and timings on one RTX 3090.', kicker: 'Benchmarks', h: 'Real numbers, including the bad ones.', img: 'media/screenshots/b329-fix-tests.jpg', ld: '' },
  { path: 'install/', body: install, title: 'Install Pandesh on Windows: local AI assistant in about ten minutes', desc: 'Install Ollama, pull a model, run Pandesh-Setup.exe. Requirements, checking the download, SmartScreen, first steps and troubleshooting.', kicker: 'Install', h: 'Running in about ten minutes.', img: 'media/screenshots/b329-approval-card.jpg', faq: INSTALL_FAQ },
  { path: 'compare/', body: compare, title: 'Pandesh compared with Skydive, Freefall, OpenClaw and Open Interpreter', desc: 'An honest side-by-side of AI agents that act on your computer: operating systems, local models, price, licence, approvals and where each one is ahead. Checked 17 December 2026.', kicker: 'Compare', h: 'How Pandesh compares, honestly.', img: 'media/screenshots/b329-stage.jpg' },
  { path: 'skydive-alternative/', body: skydive, title: 'A Skydive-style AI assistant for Windows today: Pandesh', desc: 'OpenAI Skydive launched on macOS. Pandesh is a free, local, open-source AI assistant that runs on Windows now. What is the same, what is different, and where Skydive is ahead.', kicker: 'For Windows users', h: 'A Skydive-style assistant on Windows today?', img: 'showcase/fill-a-web-form/poster.jpg', faq: SKY_FAQ },
  { path: 'windows-ai-agent/', body: windowsAgent, title: 'Pandesh: a free, open-source Windows AI agent that shows its work', desc: 'A Windows 10 and 11 AI agent on local models: coding, research, files, web forms, pictures and video, with a card before every consequential step. Real recordings and benchmarks.', kicker: 'Windows AI agent', h: 'Does the work, then shows the proof.', img: 'showcase/fix-failing-tests/poster.jpg', faq: WIN_FAQ },
  { path: 'local-ai-assistant/', body: localAssistant, title: 'A local AI assistant for Ollama and llama-swap on Windows: Pandesh', desc: 'Turn your local Ollama or llama-swap model into an assistant that works on your Windows PC. Everything in the showcase ran locally on one RTX 3090.', kicker: 'Local AI assistant', h: 'Your local model, doing real work.', img: 'showcase/create-a-picture/poster.jpg', faq: LOCAL_FAQ },
  { path: 'community/', body: community, title: 'Pandesh community: share a real run, help test models, contribute', desc: 'Share what Pandesh did on your PC, help test local models and the install guide, report bugs and contribute to a free, open-source AI assistant for Windows.', kicker: 'Community', h: 'Show us what Pandesh did on your PC.', img: 'media/screenshots/b329-stage.jpg' },
  { path: 'press/', body: press, title: 'Pandesh press kit: descriptions, facts, logo, screens and clips', desc: 'Everything for writing about Pandesh: descriptions in three lengths, dated facts, logo files and colours, Build 329 screens and 12-second clips of real runs.', kicker: 'Press kit', h: 'Writing about Pandesh?', img: 'media/screenshots/b329-approval-card.jpg' },
  { path: 'jarvis-ai-assistant/', body: jarvis, title: 'Build your own JARVIS-style AI assistant on Windows: Pandesh', desc: 'Voice, a morning briefing from your Google accounts, reminders and a team of AI specialists, on local models and free. What works today and what does not yet.', kicker: 'Your own JARVIS', h: 'Build your own JARVIS on your PC.', img: 'showcase/create-a-video/poster.jpg', faq: JARVIS_FAQ },
];

function ogHtml(p) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
*{box-sizing:border-box;margin:0}body{width:1200px;height:630px;overflow:hidden;background:#090f11;color:#eaf3f1;font-family:"Segoe UI Variable Display","Segoe UI",sans-serif;position:relative}
.bg{position:absolute;inset:0;background:url('${pathToFileURL(join(DOCS, p.img)).href}') right center/cover;opacity:.55}
.sh{position:absolute;inset:0;background:linear-gradient(90deg,#090f11 0%,#090f11 42%,rgba(9,15,17,.75) 62%,rgba(9,15,17,.2) 100%)}
.l{position:absolute;left:64px;top:58px;width:640px;bottom:58px;display:flex;flex-direction:column}
.b{display:flex;align-items:center;gap:14px;font-weight:700;font-size:28px}.b img{width:46px;height:46px;border-radius:12px}
.e{margin-top:64px;font-size:21px;font-weight:600;letter-spacing:.12em;text-transform:uppercase;color:#5ff0ff}
h1{margin-top:16px;font-size:68px;line-height:1.02;letter-spacing:-.045em;font-weight:680}
.f{margin-top:auto;font-size:21px;color:#9db3b4}</style></head><body><div class="bg"></div><div class="sh"></div>
<div class="l"><div class="b"><img src="${pathToFileURL(join(DOCS, 'brand', 'pandesh-icon.svg')).href}">Pandesh</div><div class="e">${esc(p.kicker)}</div><h1>${esc(p.h)}</h1><div class="f">Free · open source · local models · Windows</div></div></body></html>`;
}

function findBrowser() {
  return ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(existsSync);
}

mkdirSync(TMP, { recursive: true });
const browser = noImages ? null : findBrowser();
for (const p of PAGE_DEFS) {
  const dir = join(DOCS, p.path);
  mkdirSync(dir, { recursive: true });
  const url = SITE + p.path;
  if (browser) {
    const html = join(TMP, p.path.replace(/\W/g, '') + '.html'), png = join(TMP, p.path.replace(/\W/g, '') + '.png');
    writeFileSync(html, ogHtml(p));
    execFileSync(browser, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--allow-file-access-from-files', '--user-data-dir=' + join(TMP, 'browser-profile'), '--window-size=1200,630', '--screenshot=' + png, pathToFileURL(html).href], { stdio: 'ignore' });
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', png, '-q:v', '3', join(dir, 'og.jpg')], { stdio: 'inherit' });
  }
  const page = head({ title: p.title, description: p.desc, url, image: url + 'og.jpg', imageAlt: `${p.kicker}: ${p.h}`, rel: '../', extra: p.faq ? faqLd(p.faq) : '' }) + p.body('../') + foot('../');
  writeFileSync(join(dir, 'index.html'), page);
}
writeFileSync(join(DOCS, 'sitemap.xml'), sitemap());
rmSync(TMP, { recursive: true, force: true });
console.log(`Built ${PAGE_DEFS.length} pages`);
