/**
 * The maker sees every picture of its own work at once, in the result of the call that made it.
 *
 * Match of 25 December 2026, the desk of a wizard in Blender, the same local model: the program that won looked at its render five times
 * ("the moon is blown out, the ball is hidden behind the hat"), changed two or three numbers each time and looked again. In Pandesh the
 * model worked blind; only after its last word somebody else looked and told it in words, once. Words about a picture are no picture.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { dimPicture, picturesMade } from './ownLook';
import type { ImageInspector } from './localVisionInspector';

const PICTURE = /\.(?:png|jpe?g|webp)$/i;
/** Each picture stays in the conversation and is read again with every step. */
const MOST = 8;
const MAX_BYTES = 4 * 1024 * 1024;

/** The picture a call has made or opened; null when there is none. */
export function pictureOf(call: { tool: string; args: unknown; text: string; from: number }, root: string): string | null {
  const there = (f: string | undefined): string | null => { if (!f || !PICTURE.test(f)) return null; const full = path.resolve(root, f); try { return fs.statSync(full).size <= MAX_BYTES ? full : null; } catch { return null; } };
  if (call.tool === 'verify_web_artifact' || call.tool === 'inspect_page') return there(/^- Screenshot: (.+\.png)\s*$/m.exec(call.text)?.[1]);
  if (call.tool === 'read_file') { const a = call.args as { filePath?: string; path?: string } | null; return there(a?.filePath ?? a?.path); }
  // A render, by Blender's own tool or by a script that was run: the newest picture that was not there before.
  if (call.tool === 'blender_run' || call.tool === 'run_checks') return there(picturesMade(root, call.from, [])[0]);
  return null;
}

export class OwnEyes {
  private shown = 0;
  private sees: boolean | null = null;
  constructor(private readonly deps: { root: string; inspect: ImageInspector; signal?: AbortSignal }) {}

  /** How often the maker has seen its work. */
  get looks(): number { return this.shown; }

  /** The picture for the model and what is said with it; null when the call made none, the model cannot see, or it has seen enough. */
  async after(call: { tool: string; args: unknown; text: string; from: number }): Promise<{ image: { type: 'image'; data: string; mimeType: string }; note: string } | null> {
    if (this.shown >= MOST || this.sees === false) return null;
    const file = pictureOf(call, this.deps.root); if (!file) return null;
    // Asked once per turn: a model without eyes would only get a refusal for the whole request.
    this.sees ??= (await this.deps.inspect({ path: file, kind: 'image', onlyActive: true, question: 'Name the main thing in this picture in one word.', signal: this.deps.signal })).ok;
    if (!this.sees) return null;
    let data: Buffer; try { data = fs.readFileSync(file); } catch { return null; }
    this.shown += 1;
    const dim = call.tool === 'read_file' || /MEASURED in/.test(call.text) ? null : dimPicture(file);
    return {
      image: { type: 'image', data: data.toString('base64'), mimeType: /\.jpe?g$/i.test(file) ? 'image/jpeg' : /\.webp$/i.test(file) ? 'image/webp' : 'image/png' },
      note: `${dim ? `MEASURED in ${path.basename(file)}: ${dim}.\n` : ''}You see ${path.basename(file)} attached. Look at it as the person who ordered it: is each thing of the order there, recognisable at once, large enough, lit, in its place, and is it beautiful? Change what is not right with small replacements and look again; when it is good, finish.`,
    };
  }
}
