/**
 * The maker sees every picture of its own work at once, in the result of the call that made it.
 *
 * Match of 25 December 2026, the desk of a wizard in Blender, the same local model: the program that won looked at its render five times
 * ("the moon is blown out, the ball is hidden behind the hat"), changed two or three numbers each time and looked again. In Pandesh the
 * model worked blind; only after its last word somebody else looked and told it in words, once. Words about a picture are no picture.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { dimPicture, isFirstVersion, picturesMade } from './ownLook';
import type { Sheet } from './pageMoments';
import type { ImageInspector } from './localVisionInspector';

const PICTURE = /\.(?:png|jpe?g|webp)$/i;
/** Each picture stays in the conversation and is read again with every step. */
const MOST = 8;
/** A website is looked at more often: every step of an order, at the width of a phone and of a desk. */
const MOST_OF_PAGES = 16;
const MAX_BYTES = 4 * 1024 * 1024;

/**
 * How often a page is opened for its maker right after it was written as a whole. It never did that by itself: a picture book of 27 December 2026
 * was written three times in full, seven minutes, without having been seen once, and on every page the box with the rhyme stood in front of the dragon.
 */
const MOST_PAGES = 3;
const PAGE = /\.(?:html?|svg)$/i;
/** The page a call has written as a whole; null for a small change, a note or another file. */
export function pageOf(call: { tool: string; args: unknown }): string | null {
  const file = String((call.args as { filePath?: unknown } | null)?.filePath ?? '');
  return call.tool === 'write_file' && PAGE.test(file) && isFirstVersion(call.tool, call.args) ? file : null;
}

/** The picture a call has made or opened; null when there is none. */
export function pictureOf(call: { tool: string; args: unknown; text: string; from: number }, root: string): string | null {
  const there = (f: string | undefined): string | null => { if (!f || !PICTURE.test(f)) return null; const full = path.resolve(root, f); try { return fs.statSync(full).size <= MAX_BYTES ? full : null; } catch { return null; } };
  if (call.tool === 'verify_web_artifact' || call.tool === 'inspect_page') {
    const named = /^- Screenshot: (.+\.png)\s*$/m.exec(call.text)?.[1]; if (named) return there(named);
    // inspect_page answers in JSON, and its text may be cut behind the path.
    const path = /"screenshotPath"\s*:\s*("(?:[^"\\]|\\.)+")/.exec(call.text)?.[1]; try { return there(path ? JSON.parse(path) as string : undefined); } catch { return null; }
  }
  if (call.tool === 'read_file') { const a = call.args as { filePath?: string; path?: string } | null; return there(a?.filePath ?? a?.path); }
  // A render, by Blender's own tool or by a script that was run: the newest picture that was not there before.
  if (call.tool === 'blender_run' || call.tool === 'run_checks') return there(picturesMade(root, call.from, [])[0]);
  return null;
}

export class OwnEyes {
  private shown = 0; private pages = 0;
  private sees: boolean | null = null;
  constructor(private readonly deps: { root: string; inspect: ImageInspector; signal?: AbortSignal; /** Opens a page and pictures it at several moments and behind its buttons (pageMoments.ts). */ page?: (file: string, signal?: AbortSignal) => Promise<Sheet[]>; /** Only what these calls show: a website that is looked at while it is made, a picture that is opened. */ only?: readonly string[] }) {}

  /** How often the maker has seen its work. */
  get looks(): number { return this.shown; }

  /** The picture for the model and what is said with it; null when the call made none, the model cannot see, or it has seen enough. */
  async after(call: { tool: string; args: unknown; text: string; from: number }): Promise<{ images: Array<{ type: 'image'; data: string; mimeType: string }>; note: string } | null> {
    if (this.shown >= (this.deps.only ? MOST_OF_PAGES : MOST) || this.sees === false || (this.deps.only && !this.deps.only.includes(call.tool))) return null;
    const page = this.deps.page && this.pages < MOST_PAGES ? pageOf(call) : null;
    const sheets = page ? (await this.deps.page!(page, this.deps.signal).catch(() => [])).slice(0, 2) : []; const sheet = sheets[0];
    const file = sheet?.file ?? pictureOf(call, this.deps.root); if (!file) return null;
    // Asked once per turn: a model without eyes would only get a refusal for the whole request.
    this.sees ??= (await this.deps.inspect({ path: file, kind: 'image', onlyActive: true, question: 'Name the main thing in this picture in one word.', signal: this.deps.signal })).ok;
    if (!this.sees) return null;
    let data: Buffer; try { data = fs.readFileSync(file); } catch { return null; }
    this.shown += 1;
    if (sheet) {
      this.pages += 1; const measured = [dimPicture(sheet.close?.file ?? file), ...(sheet.hidden ?? [])].filter((m): m is string => Boolean(m));
      return {
        images: sheets.flatMap((s) => { try { return [{ type: 'image' as const, data: fs.readFileSync(s.file).toString('base64'), mimeType: 'image/png' }]; } catch { return []; } }),
        note: `Pandesh opened ${path.basename(page!)} and pressed its buttons. You see it attached: ${sheets.map((s, k) => `${sheets.length > 1 ? `sheet ${k + 1}: ` : ''}${s.moments.map((m, i) => `${i + 1} ${m.when}`).join('; ')}`).join('. ')}.${measured.length ? `\nMEASURED, so not a matter of taste; put this right first:\n${measured.map((m) => `- ${m}`).join('\n')}` : ''}\nLook at it as the person who ordered it: is each thing of the order there, in view, recognisable at once, large enough and beautiful? Change what is not right with edit_file, in small replacements. Do not write the whole file anew: that takes minutes and loses what is good. When it is good, finish.`,
      };
    }
    const dim = call.tool === 'read_file' || /MEASURED in/.test(call.text) ? null : dimPicture(file);
    return {
      images: [{ type: 'image', data: data.toString('base64'), mimeType: /\.jpe?g$/i.test(file) ? 'image/jpeg' : /\.webp$/i.test(file) ? 'image/webp' : 'image/png' }],
      note: this.deps.only && call.tool === 'read_file' ? `You see ${path.basename(file)} attached. Say about it only what you see in it.`
        : this.deps.only ? `You see this page attached as a guest sees it. Look before you go on: does something cover something else, run out of the page or stand crooked, is text hard to read, is it dull or empty where it should draw somebody in? Put that right, not only what the text of the page says, and look again.`
          : `${dim ? `MEASURED in ${path.basename(file)}: ${dim}.\n` : ''}You see ${path.basename(file)} attached. Look at it as the person who ordered it: is each thing of the order there, recognisable at once, large enough, lit, in its place, and is it beautiful? Change what is not right with small replacements and look again; when it is good, finish.`,
    };
  }
}
