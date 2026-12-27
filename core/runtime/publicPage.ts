/**
 * The text of a public page that is built by scripts. The notices of some companies are an empty frame for a plain request, and the person who sent
 * its address got an answer from other sites. It is opened in Pandesh's own invisible browser: an empty throwaway profile (no sign-ins, no cookies), nothing
 * is clicked, no pictures or films are loaded, and every address the page asks for passes the same guard as the page itself.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { evaluate, sleep, withInspectedPage } from './browserInspection';
import { resolveHostBrowserBin } from './hostBrowserBin';
import { assertSafeSource } from './researchRunner';

/** Public web addresses the person typed, in order, without the punctuation of the sentence. */
export function addressesIn(text: string, most = 2): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/https?:\/\/[^\s<>"'`]+/gi)) {
    let raw = m[0].replace(/[.,;:!?*_]+$/, ''); if (/\)$/.test(raw) && !raw.includes('(')) raw = raw.replace(/\)+$/, '');
    try { const u = new URL(raw); assertSafeSource(u); u.hash = ''; if (!out.includes(u.toString())) out.push(u.toString()); } catch { /* not a public page */ }
  }
  return out.slice(0, most);
}

/**
 * A message that is an address, with or without a question about it, asks to read the page. It was opened in the person's own browser at the PC as well,
 * while they sat somewhere else with their phone. Only a word for opening or showing asks for that.
 */
export function sentToBeRead(message: string, url: unknown): boolean {
  if (typeof url !== 'string') return false;
  const bare = (u: string) => u.replace(/^https?:\/\/(?:www\.)?/i, '').replace(/[/#]+$/, '').toLowerCase();
  if (!addressesIn(message, 5).some((a) => bare(a) === bare(url))) return false;
  const words = message.replace(/https?:\/\/\S+/gi, ' ');
  return !/(?<!\p{L})(?:open\p{L}*|show\p{L}*|launch|go\s+to|bring\s+up|pull\s+up|visit|load|browser|öffne\p{L}*|aufmachen|mach\p{L}*\s+auf|zeig\p{L}*|geh\p{L}*\s+auf|ruf\p{L}*\s+auf)(?!\p{L})/iu.test(words);
}

const allowed = (url: string): boolean => { if (/^(?:data|blob|about):/i.test(url)) return true; try { assertSafeSource(new URL(url)); return true; } catch { return false; } };
/** The words of the page: its main part when that says enough, menus and cookie questions left out. */
const READ = `(() => { const t = (e) => (e && e.innerText || '').replace(/[ \\t]+/g, ' ').replace(/\\n\\s*\\n+/g, '\\n').trim();
  const main = t(document.querySelector('main, [role=main], article')); return [location.href, main.length > 200 ? main : t(document.body), document.title]; })()`;

export async function readPublicPage(url: string, signal?: AbortSignal, browserBin: string | null = resolveHostBrowserBin()): Promise<{ finalUrl: string; text: string; title: string } | null> {
  if (!browserBin || !allowed(url)) return null;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-page-'));
  try {
    return await withInspectedPage({ workspaceRoot: dir, relativePath: '', viewportWidth: 1280, viewportHeight: 1600, steps: [], outputDir: path.join(dir, 'out'), screenshotName: '', browserBin, absoluteUrl: url }, signal, async (cdp, sessionId) => {
      // Scripts write the page after it has loaded: read until it says the same twice, 8 seconds at most.
      let last = ''; const until = Date.now() + 8_000;
      for (;;) {
        const [finalUrl, text, title] = (await evaluate(cdp, sessionId, READ).catch(() => ['', '', ''])) as string[];
        const settled = text && text.length >= 40 && text === last;
        if (settled || Date.now() > until) return text && text.length >= 40 && allowed(finalUrl) ? { finalUrl, text, title } : null;
        last = text; await sleep(700);
      }
    }, async (cdp, sessionId) => {
      let page = ''; // the frame of the page itself; frames inside it (advertising, other sites) are not loaded
      cdp.on('Fetch.requestPaused', (p, sid) => {
        if (sid !== undefined && sid !== sessionId) return;
        const kind = String(p.resourceType ?? ''); const target = String((p.request as { url?: string } | undefined)?.url ?? '');
        if (kind === 'Document' && !page) page = String(p.frameId ?? '');
        const pass = allowed(target) && !/^(?:Image|Media|Font|WebSocket)$/.test(kind) && (kind !== 'Document' || String(p.frameId ?? '') === page);
        void cdp.send(pass ? 'Fetch.continueRequest' : 'Fetch.failRequest', pass ? { requestId: p.requestId } : { requestId: p.requestId, errorReason: 'BlockedByClient' }, sessionId).catch(() => undefined);
      });
      await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }, sessionId);
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: "for (const k of ['WebSocket', 'RTCPeerConnection', 'webkitRTCPeerConnection', 'Worker', 'SharedWorker', 'EventSource']) try { delete window[k]; } catch {}" }, sessionId);
      await cdp.send('Browser.setDownloadBehavior', { behavior: 'deny' }).catch(() => undefined);
    });
  } catch { return null; } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); }
}
