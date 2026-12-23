/**
 * A page made or restyled in the Workshop (everyday run of 2026-12-23): it was asked for as a JSON string and lost a quote in the
 * head, and "make it nicer, keep the text and the calculator" gave another page with other prices. No model runs here: the
 * answers of the writer are written down.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openCoreDatabase } from '../db/openCore';
import type { CoreDatabase } from '../db/connection';
import { createConversation } from '../domain/conversations';
import { submitRequest } from '../domain/submission';
import { listWorkshops, readWorkshopVersion } from '../domain/workshops';
import { createWorkshopCapabilityAdapter } from '../runtime/workshopCapability';
import { pageInAnswer, writeDesign } from '../runtime/workshopDesignWriter';
import { applyDesignEdits, checkDesignHtml } from '../shared/workshop/design';
import { closeQuotes, openQuote } from '../shared/workshop/htmlQuotes';
import { addedToPage, missingFromPage } from '../shared/workshop/pageKeeps';

const HEAD = (viewport: string) => `<!DOCTYPE html>\n<html lang="en">\n<head>\n    <meta charset="UTF-8">\n    <meta name="viewport" content="${viewport}>\n    <title>Boat hire</title>\n    <style>\n        body { font-family: "Segoe UI", sans-serif; }\n    </style>\n</head>\n<body><main class="a"><h1>Boats</h1></main></body>\n</html>`;
const OPEN = HEAD('width=device-width, initial-scale=1.0');
const CLOSED = HEAD('width=device-width, initial-scale=1.0"');

const SHOP = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Boat hire</title></head>
<body>
<h1>Boat hire at the mill</h1>
<p>Open since 2009. Dogs are welcome &amp; swim for free.</p>
<ul><li>Canoe, 1 hour: 14,50 €</li><li>Rowing boat, 1 hour: 18 €</li></ul>
<p><label>Hours: <input id="hours" type="number" value="2" min="1" max="8"></label> <button id="sum">Add it up</button></p>
<p id="total"></p>
<a href="tel:+4973100000">Call us</a>
<script>
// the price of a rowing boat
function price(h) { return h * 18; }
document.getElementById('sum').addEventListener('click', function () {
  document.getElementById('total').textContent = price(Number(document.getElementById('hours').value)) + ' € for the boat';
});
</script>
</body></html>`;

/** The same page in another layout: all is there, in other elements and with a script that is written differently. */
const NICER = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Boat hire</title><style>.card { padding: 20px; }</style></head>
<body><header><h1>Boat hire <em>at the mill</em></h1></header>
<section><p>Open since 2009.</p><p>Dogs are welcome & swim for free.</p></section>
<div class="card"><h3>Canoe</h3><span>1 hour</span><strong>14,50&nbsp;€</strong></div>
<div class="card"><h3>Rowing boat</h3><span>1 hour</span><strong>18 €</strong></div>
<div class="card"><label for="hours">Hours:</label><input class="big" type="number" id="hours" min="1" max="8" value="2"><button class="go" id="sum" type="button"><span>Add it up</span></button><p id="total"></p></div>
<footer><a class="call" href="tel:+4973100000">Call us</a></footer>
<script>
const price = (h) => h * 18;
document.getElementById("sum").addEventListener("click", () => {
  const h = Number(document.getElementById("hours").value);
  document.getElementById("total").textContent = \`\${price(h)} € for the boat\`;
});
</script></body></html>`;

/** What the writer of the run did: the name stays, the rest is made up. */
const INVENTED = `<!DOCTYPE html><html><head><title>Boat hire</title><style>h1{}</style></head><body><h1>Boat hire at the mill</h1><p>Canoe: £25 per hour</p><form><input type="email" id="mail"><button>Send</button></form></body></html>`;

describe('a quote that is never closed', () => {
  it('is found where a browser would lose the styles, and closed at the one place where it can belong', () => {
    expect(openQuote(OPEN)).toMatchObject({ tag: 'meta', attribute: 'content' });
    expect(checkDesignHtml(OPEN).errors.join(' ')).toMatch(/content attribute of <meta> has no closing quote/);
    expect(closeQuotes(OPEN)).toBe(CLOSED);
    expect(openQuote(CLOSED)).toBeNull();
    expect(checkDesignHtml(CLOSED).ok).toBe(true);
    // Also in the body, with a slash, at the very end, and more than one.
    expect(closeQuotes('<div class="card>\n<p class="x">Hi</p></div>')).toBe('<div class="card">\n<p class="x">Hi</p></div>');
    expect(closeQuotes(OPEN.replace('1.0>', '1.0 />'))).toBe(CLOSED.replace('1.0">', '1.0" />'));
    expect(closeQuotes('<main><p id="end>Bye</p></main>')).toBe('<main><p id="end">Bye</p></main>');
    expect(closeQuotes(OPEN.replace('charset="UTF-8">', 'charset="UTF-8>'))).toBe(CLOSED);
  });

  it('is not guessed at when it could belong in two places: the page is refused', () => {
    for (const head of ['<link rel="stylesheet href="a.css">', '<meta content="width=device-width name=viewport>\n<title>x</title><style>p{}</style><p class="a">']) {
      const page = `<html><head>${head}</head><body><p class="b">x</p></body></html>`;
      expect(openQuote(page), head).not.toBeNull();
      expect(closeQuotes(page), head).toBeNull();
      expect(checkDesignHtml(page).ok, head).toBe(false);
    }
  });

  it('leaves correct pages alone, also with ">" and markup in a value', () => {
    for (const fine of [
      SHOP, NICER,
      '<html><head><meta name="description" content="Prices > quality, always"><title>a "quoted > title</title><style>a::after { content: "<b>"; }</style></head><body></body></html>',
      '<main><iframe srcdoc="<html><style>p{}</style><body>x</body></html>"></iframe></main>',
      `<main><button onclick="if (a > b) { x.innerHTML = '<b>hi</b>'; }">Go</button><i data-t="<b>a</b> <i>c</i>"></i></main>`,
      '<main><!-- <p class="open> --><script>const s = \'<p class="open>\';</script><p title=\'He said "no"\'>x</p></main>',
      '<main><a href="?q=">x</a><input value="a = b"></main>',
    ]) { expect(openQuote(fine), fine.slice(0, 90)).toBeNull(); expect(closeQuotes(fine)).toBe(fine); }
  });

  it('an edit cannot leave one behind either', () => {
    const r = applyDesignEdits(CLOSED, { replacements: [{ find: 'content="width=device-width, initial-scale=1.0"', replace: 'content="width=device-width' }] });
    expect(r.ok && r.html).toContain('content="width=device-width">');
  });
});

describe('what a new look must keep', () => {
  it('all of it counts, however the layout and the way the script is written change', () => {
    expect(missingFromPage(SHOP, NICER)).toEqual([]);
    expect(addedToPage(SHOP, NICER)).toEqual([]);
  });

  it('names each thing that is gone: text, number, control, link, script', () => {
    const lost = missingFromPage(SHOP, INVENTED).join('\n');
    expect(lost).toMatch(/the text "Canoe, 1 hour: 14,50 €" \(.*14,50.*nowhere/);
    expect(lost).toMatch(/the input \(number\).*"hours"/);
    expect(lost).toMatch(/the button "Add it up"/);
    expect(lost).toMatch(/the link to tel:\+4973100000/);
    expect(lost).toMatch(/in the script: function price/);
    expect(addedToPage(SHOP, INVENTED)).toEqual(['£', '25']);
    // One change each.
    expect(missingFromPage(SHOP, NICER.replace('18 €</strong>', '19 €</strong>'))).toEqual(['the text "Rowing boat, 1 hour: 18 €" (18 is nowhere on the new page)']);
    expect(missingFromPage(SHOP, NICER.replace('h * 18', 'h * 20'))).toEqual(['in the script: the number 18']);
    expect(missingFromPage(SHOP, NICER.replace('max="8"', 'max="4"'))).toHaveLength(1);
  });
});

/** A local model that gives these answers one after the other; keeps what it was asked. */
function writer(...answers: string[]) {
  const asked: Array<Record<string, any>> = [];
  const fetchImpl = (async (_url: string, init: { body: string }) => {
    asked.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ message: { content: answers[Math.min(asked.length, answers.length) - 1] } }), { status: 200 });
  }) as unknown as typeof fetch;
  return { asked, options: { model: 'gemma4:26b', ollamaUrl: 'http://127.0.0.1:9', fetchImpl } };
}

describe('the page writer', () => {
  it('asks for the page as plain text, not as a string in a JSON schema', async () => {
    const w = writer(`Here is the page:\n\`\`\`html\n${CLOSED}\n\`\`\`\nHave fun!`);
    expect(await writeDesign('a page for a boat hire', w.options)).toMatchObject({ ok: true, html: CLOSED, title: 'Boat hire' });
    expect(w.asked).toHaveLength(1);
    expect(w.asked[0]).not.toHaveProperty('format');
    expect(pageInAnswer('```html\n<main>x</main>\n```').html).toBe('<main>x</main>');
  });

  it('closes a missing quote itself, and has a page that it cannot mend written once more', async () => {
    const mended = writer(OPEN);
    expect(await writeDesign('a page', mended.options)).toMatchObject({ ok: true, html: CLOSED });
    expect(mended.asked).toHaveLength(1);
    const unclear = OPEN.replace('<meta charset="UTF-8">', '<link rel="icon href="data:,">');
    const again = writer(unclear, CLOSED);
    expect(await writeDesign('a page', again.options)).toMatchObject({ ok: true, html: CLOSED });
    expect(again.asked[1].messages.at(-1).content).toMatch(/no closing quote[\s\S]*whole page/);
    const never = writer(unclear);
    expect((await writeDesign('a page', never.options)).ok).toBe(false);
    expect(never.asked).toHaveLength(2);
  });

  it('a page that stops in the middle is not taken for a page', async () => {
    const w = writer(CLOSED.slice(0, -40), CLOSED);
    expect(await writeDesign('a page', w.options)).toMatchObject({ ok: true, html: CLOSED });
    expect(w.asked[1].messages.at(-1).content).toMatch(/stops before <\/html>/);
  });

  it('gets the old page for a new look, and one chance to put back what it lost', async () => {
    const w = writer(INVENTED, NICER);
    expect(await writeDesign('make it nicer', { ...w.options, source: SHOP })).toMatchObject({ ok: true, html: NICER });
    expect(w.asked[0].messages[1].content).toContain('Canoe, 1 hour: 14,50 €');
    expect(w.asked[1].messages.at(-1).content).toMatch(/lacks these parts[\s\S]*Rowing boat[\s\S]*take them out: £, 25/);
    const bad = writer(INVENTED);
    const r = await writeDesign('make it nicer', { ...bad.options, source: SHOP });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.missing?.length).toBeGreaterThan(4);
    expect(bad.asked).toHaveLength(2);
  });
});

describe('a new look for a page of the folder, through the tool', () => {
  let dir: string; let folder: string; let db: CoreDatabase; let conversationId: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-look-')); folder = path.join(dir, 'site'); fs.mkdirSync(folder);
    db = openCoreDatabase(path.join(dir, 'core.db')).db;
    conversationId = createConversation(db, { mode: 'baat_kar', actor: 'test' }).id;
    submitRequest(db, {
      clientId: 'desktop', currentMessage: 'Make this page look nicer.', requestedMode: 'baat_kar', conversationId, workspaceRoot: folder,
      requestedProvider: 'ollama', requestedModel: 'gemma4:26b', selectedModel: 'gemma4:26b', toolPermissionPolicy: { profile: 'confirm-mutations' }, capability: { hasWorkspace: false, gitCapable: false }, correlationId: 'c1',
    });
  });
  afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const adapterWith = (...answers: string[]) => {
    const w = writer(...answers);
    return { asked: w.asked, adapter: createWorkshopCapabilityAdapter({ db, dataDir: path.join(dir, 'data'), commandTimeoutMs: 50, pageLook: async () => [], pageWriter: (d, o) => writeDesign(d, { ...o, ...w.options }) }) };
  };
  const go = async (a: ReturnType<typeof adapterWith>['adapter'], args: Record<string, unknown>) => {
    const ready = await a.prepare!('create_design', args, { correlationId: conversationId, cwd: folder });
    const refused = a.precheck!('create_design', ready, { cwd: folder });
    return refused ? { status: 'refused', output: refused } : a.run({ name: 'create_design', arguments: ready }, { cwd: folder, correlationId: conversationId, attemptId: 'att_test' });
  };

  it('asks which page is meant before any card when the folder has one, and never when it has none', async () => {
    fs.writeFileSync(path.join(folder, 'index.html'), SHOP);
    const { adapter, asked } = adapterWith(NICER);
    const r = await go(adapter, { description: 'Redesign the page' });
    expect(r).toMatchObject({ status: 'refused' });
    expect(r.output).toMatch(/index\.html \("Boat hire"\)[\s\S]*page = its file name[\s\S]*newPage: true/);
    expect(asked).toHaveLength(0);
    expect((await go(adapter, { description: 'Another page', newPage: true })).status).toBe('succeeded');
    fs.rmSync(path.join(folder, 'index.html'));
    expect((await go(adapter, { description: 'A page' })).status).toBe('succeeded');
    expect((await go(adapter, { description: 'A page', page: 'gone.html' })).output).toMatch(/there is no page gone\.html/);
    expect((await go(adapter, { description: 'A page', page: '../core.html' })).status).toBe('refused');
  });

  it('gives the writer the page with its own script file, and saves only a version that kept everything', async () => {
    const code = /<script>([\s\S]*?)<\/script>/.exec(SHOP)![1];
    fs.writeFileSync(path.join(folder, 'sum.js'), code);
    fs.writeFileSync(path.join(folder, 'index.html'), SHOP.replace(/<script>[\s\S]*?<\/script>/, '<script src="sum.js"></script>'));
    const { adapter, asked } = adapterWith(NICER);
    const r = await go(adapter, { description: 'Make it nicer', page: 'index.html' });
    expect(r.status).toBe('succeeded');
    expect(r.output).toMatch(/index\.html in a new look; Pandesh compared the two[\s\S]*index\.html itself is unchanged/);
    expect(asked[0].messages[1].content).toContain('return h * 18');
    expect(readWorkshopVersion(db, listWorkshops(db, { conversationId })[0].latestArtifactId).bytes.toString('utf8')).toBe(NICER);
  });

  it('is not done when something is still missing after the second try, and says what', async () => {
    fs.writeFileSync(path.join(folder, 'index.html'), SHOP);
    const { adapter } = adapterWith(INVENTED);
    const r = await go(adapter, { description: 'Make it nicer', page: 'index.html' });
    expect(r.status).toBe('failed');
    expect(r.output).toMatch(/^NOT DONE: the new look of index\.html lacks parts[\s\S]*14,50 €[\s\S]*button "Add it up"[\s\S]*Tell the user/);
    expect(listWorkshops(db, { conversationId })).toHaveLength(0);
    // A page the chat model wrote itself is held to the same.
    expect((await go(adapter, { html: INVENTED, page: 'index.html' })).output).toMatch(/^NOT DONE/);
    expect(fs.readFileSync(path.join(folder, 'index.html'), 'utf8')).toBe(SHOP);
  });
});
