/**
 * A page at several moments, for the look at one's own work.
 *
 * Until 24 December 2026 Pandesh saw one picture of a page: how it opens. In a story where the reader decides, three endings had the sleigh cut
 * off in a corner; in a chain reaction a marble hung in the air for good after four seconds. Nobody had looked there. So the page is opened
 * once more in the isolated browser, pictured at the start, a little later and later again, and then clicked through: every page behind the
 * buttons that was not there before is pictured too. The pictures come back on numbered sheets. Nothing is judged here.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { browserOutputDir, evaluate, sleep, withInspectedPage, type CdpSession } from './browserInspection';
import { resolveHostBrowserBin } from './hostBrowserBin';
import { PAGE_GUARD } from './webArtifactCheck';
import { changedFraction, decodePng, encodePng, shrinkImage, type Rgba } from './visualTarget';

export interface Moment { /** "after 4 s", "after clicking "Ring the bell"" */ when: string; /** What the page says there. */ text: string; picture: Rgba }
export interface Sheet { file: string; moments: Array<{ when: string; text: string }> }

const TIMES = [1_200, 3_000, 6_000, 9_000, 13_000, 18_000];
export const PER_SHEET = 6;
const MAX_MOMENTS = 12;
const MAX_CLICKS = 40;
const WALK_MS = 25_000;
const GAP = 8;
/** Below this share of changed points two pictures show the same. */
const SAME = 0.015;

/** What can be pressed now, and what the page says. The buttons are kept in the page under their number. */
const SCREEN = `(() => {
  const seen = (e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 2 && r.height > 2 && s.visibility !== 'hidden' && s.display !== 'none' && !e.disabled; };
  window.__pdBtn = [...document.querySelectorAll('button, [role=button], input[type=button], [onclick], a[href^="#"]')].filter(seen).slice(0, 12);
  return { text: (document.body ? document.body.innerText : '').replace(/\\s+/g, ' ').trim().slice(0, 1200), buttons: window.__pdBtn.map((b) => (b.innerText || b.value || b.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().slice(0, 60)) };
})()`;
interface Screen { text: string; buttons: string[] }
/** The same page with another score or clock is the same page. */
export const screenKey = (text: string): string => text.replace(/[\d.,:%]+/g, '#').slice(0, 500);

/** Of the buttons here, the one pressed least on this very page; null when all were pressed twice. */
export function nextButton(screen: Screen, pressed: ReadonlyMap<string, number>): number | null {
  const counts = screen.buttons.map((b) => pressed.get(`${screenKey(screen.text)}|${b}`) ?? 0);
  const least = Math.min(...counts);
  return counts.length && least < 2 ? counts.indexOf(least) : null;
}

async function shot(cdp: CdpSession, sessionId: string): Promise<Buffer> {
  return Buffer.from(String((await cdp.send('Page.captureScreenshot', { format: 'png' }, sessionId)).data ?? ''), 'base64');
}

/** The moments of a page of the workspace; empty when no browser is here or the page does not open. */
export async function momentsOf(input: { workspaceRoot: string; relativePath: string; signal?: AbortSignal; browserBin?: string | null; times?: readonly number[] }): Promise<Moment[]> {
  const browserBin = input.browserBin ?? resolveHostBrowserBin(); if (!browserBin) return [];
  const root = path.resolve(input.workspaceRoot);
  return withInspectedPage({ workspaceRoot: root, relativePath: input.relativePath, outputDir: browserOutputDir(root), browserBin, viewportWidth: 1280, viewportHeight: 800 } as never, input.signal, async (cdp, sessionId) => {
    const moments: Moment[] = []; const started = Date.now();
    const look = async (): Promise<Screen> => (await evaluate(cdp, sessionId, SCREEN).catch(() => null) as Screen | null) ?? { text: '', buttons: [] };
    const keep = async (when: string, text: string): Promise<void> => {
      const picture = decodePng(await shot(cdp, sessionId)); const last = moments.at(-1);
      // Falling snow alone makes no new moment.
      if (last && last.text === text && (changedFraction(last.picture, picture) ?? 1) < SAME) return;
      moments.push({ when, text, picture });
    };
    for (const t of input.times ?? TIMES) {
      await sleep(Math.max(0, started + t - Date.now())); if (input.signal?.aborted) return moments;
      const now = await look(); await keep(`${Math.round(t / 1000)} s after opening`, now.text);
      if (t > 4_000 && now.buttons.length > 1) break; // pages to go through: what lies behind the buttons is worth more than waiting
    }
    const known = new Set<string>(); const pressed = new Map<string, number>(); const until = Date.now() + WALK_MS;
    let here = await look(); known.add(screenKey(here.text));
    for (let i = 0; i < MAX_CLICKS && moments.length < MAX_MOMENTS && Date.now() < until && !input.signal?.aborted; i++) {
      const n = nextButton(here, pressed); if (n === null) break;
      const key = `${screenKey(here.text)}|${here.buttons[n]}`; pressed.set(key, (pressed.get(key) ?? 0) + 1);
      const name = here.buttons[n];
      await evaluate(cdp, sessionId, `window.__pdBtn[${n}] && window.__pdBtn[${n}].click()`).catch(() => undefined);
      await sleep(450); here = await look();
      if (known.has(screenKey(here.text))) continue;
      known.add(screenKey(here.text)); await sleep(500); await keep(`after pressing "${name}"`, here.text);
    }
    return moments;
  }, async (cdp, sessionId) => {
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_GUARD }, sessionId);
    // Nothing leaves the PC: only the page and its own files are loaded.
    cdp.on('Fetch.requestPaused', (p, sid) => {
      if (sid !== sessionId) return;
      const url = String((p.request as { url?: string } | undefined)?.url ?? '');
      const own = /^(?:data|blob|about):/i.test(url) || /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\//i.test(url);
      void cdp.send(own ? 'Fetch.continueRequest' : 'Fetch.failRequest', { requestId: p.requestId, ...(own ? {} : { errorReason: 'BlockedByClient' }) }, sessionId).catch(() => undefined);
    });
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }, sessionId);
  });
}

const FONT: Record<string, string[]> = { 0: ['111', '101', '101', '101', '111'], 1: ['010', '110', '010', '010', '111'], 2: ['111', '001', '111', '100', '111'], 3: ['111', '001', '111', '001', '111'], 4: ['101', '101', '111', '001', '001'], 5: ['111', '100', '111', '001', '111'], 6: ['111', '100', '111', '101', '111'], 7: ['111', '001', '010', '010', '010'], 8: ['111', '101', '111', '101', '111'], 9: ['111', '101', '111', '001', '111'] };

/** Pictures in two columns, each with its number in a yellow field in the corner. */
export function sheetOf(pictures: readonly Rgba[], first = 1): Rgba {
  const small = pictures.map((p) => shrinkImage(p, 2)); const w = Math.max(...small.map((p) => p.width)); const h = Math.max(...small.map((p) => p.height));
  const cols = small.length > 1 ? 2 : 1; const rows = Math.ceil(small.length / cols); const width = cols * w + (cols - 1) * GAP; const height = rows * h + (rows - 1) * GAP;
  const data = Buffer.alloc(width * height * 4, 255);
  const dot = (x: number, y: number, c: readonly number[]) => { const i = (y * width + x) * 4; data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; };
  small.forEach((p, n) => {
    const x0 = (n % cols) * (w + GAP); const y0 = Math.floor(n / cols) * (h + GAP);
    for (let y = 0; y < p.height; y++) p.data.copy(data, ((y0 + y) * width + x0) * 4, y * p.width * 4, (y + 1) * p.width * 4);
    const text = String(first + n); const px = 5;
    for (let y = 0; y < 7 * px && y < p.height; y++) for (let x = 0; x < (text.length * 4 + 1) * px && x < p.width; x++) {
      const cx = Math.floor(x / px) - 1; const cy = Math.floor(y / px) - 1; const digit = FONT[text[Math.floor(cx / 4)]];
      dot(x0 + x, y0 + y, cx >= 0 && cx % 4 < 3 && digit?.[cy]?.[cx % 4] === '1' ? [0, 0, 0] : [255, 220, 0]);
    }
  });
  return { width, height, data };
}

/** Writes the sheets beside the other pictures of the check. One moment alone needs no sheet: that picture is there already. */
export function writeSheets(root: string, name: string, moments: readonly Moment[]): Sheet[] {
  if (moments.length < 2) return [];
  const dir = browserOutputDir(path.resolve(root)); fs.mkdirSync(dir, { recursive: true });
  const sheets: Sheet[] = [];
  for (let i = 0; i < moments.length; i += PER_SHEET) {
    const part = moments.slice(i, i + PER_SHEET); const file = path.join(dir, `moments-${path.basename(name).replace(/[^\w.-]/g, '_')}-${Date.now()}-${i / PER_SHEET + 1}.png`);
    fs.writeFileSync(file, encodePng(sheetOf(part.map((m) => m.picture)))); sheets.push({ file, moments: part.map((m) => ({ when: m.when, text: m.text })) });
  }
  return sheets;
}

/** What the eye is told about a sheet. */
export const sheetQuestion = (order: string, name: string, sheet: Sheet): string => `The order:\n<<<\n${order.trim().slice(0, 2_000)}\n>>>\n\nThe picture is a sheet with ${sheet.moments.length} numbered moments of ${path.basename(name)}, made for it:\n${sheet.moments.map((m, i) => `${i + 1}: ${m.when}${m.text ? `. The page says: "${m.text.slice(0, 260)}"` : ''}`).join('\n')}\n\nGo through the numbers one by one. Look for three things. (1) Drawn wrong: cut off, floating, in the wrong place, twice in one picture. (2) Picture against text: something the text of that moment speaks of is not there, or something is there that must not be there yet or any more (lost glasses on a nose, a sleeping one awake, an empty plate after "done"). (3) One moment against the next: what moves goes the right way with its front ahead, stays where it belongs (a boat on the water, not over rock or a house) and gets where it should; what was done stays done. Begin each line with the number, like "- 3: ... -> ...". The buttons and the lower end of a long page may lie outside the picture; that is no fault.`;
