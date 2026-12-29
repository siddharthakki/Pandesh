/**
 * Pandesh looks at what it made before it says that it is done.
 *
 * Match of 23 December 2026: ordered was a cosy cabin in the snow with a moon and snowy fir trees. Pandesh rendered an orange box under a
 * cone, with no moon, opened the picture on the person's screen and called it finished. The same local model, shown the picture beside the
 * order, named every one of these faults in two seconds. So a picture, a rendered scene or a page made in this turn is shown to the model
 * that made it, once, and once more after it was changed. What it sees goes back as something to look at; the turn ends in any case.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ImageInspector } from './localVisionInspector';
import { succeeded, type Call } from './turnFacts';
import { isDrawn } from './drawnWork';
import { sheetQuestion, type Sheet } from './pageMoments';
import { decodePng } from './visualTarget';

export interface Look { file: string; /** What is shown to the model: the picture itself or the screenshot of a page. */ picture: string; faults: string[]; /** What was measured in the 3D scene behind it, not seen: "Earth (outside the picture)". */ measured?: string[]; /** Sheets with the moments and pages of it (pageMoments.ts). */ sheets?: string[]; /** What somebody saw who was not told the order. */ stranger?: Stranger[] }
export interface Stranger { when?: string; sees: string; odd: string[] }

export { isDrawn };
/** After this long in a turn nothing is improved any more: a story was still being polished after nine minutes, a machine after ten was not handed over at all. */
export const IMPROVE_UNTIL_MS = 300_000;
/** A long plan comes before the first version (circleGuard.ts): then the time to improve is counted from there, and all of it ends in time. */
export const improveUntil = (firstVersionMs: number | null): number => (firstVersionMs === null ? IMPROVE_UNTIL_MS : Math.min(450_000, Math.max(IMPROVE_UNTIL_MS, firstVersionMs + 170_000)));
/** A page, a drawing, a program that draws, or a scene: what the plan was for. A note or a small try is none. */
export function isFirstVersion(tool: string, args: unknown): boolean {
  const a = (args ?? {}) as { filePath?: unknown; content?: unknown; ops?: unknown };
  if (tool === 'blender_run') return !Array.isArray(a.ops) || a.ops.length >= 8;
  return tool === 'write_file' && /\.(?:html?|svg|py|m?js)$/i.test(String(a.filePath ?? '')) && typeof a.content === 'string' && a.content.length >= 2_000;
}
/**
 * The time to improve is over: is the work whole after this step? A page is, once it is saved. A script that builds the scene or the picture is
 * only an intention until it has run: eight changes to a Blender script were the last thing done, and the old picture was handed over
 * (25 December 2026).
 */
export class ImprovementEnd {
  private notRun = false;
  /** Called after each step that worked. `over` = the time is up. */
  after(tool: string, args: unknown, over: boolean): boolean {
    const file = String((args as { filePath?: unknown } | null)?.filePath ?? '');
    if (/^(?:write_file|edit_file)$/.test(tool)) { if (/\.py$/i.test(file)) this.notRun = true; return over && !this.notRun; }
    if (tool !== 'run_checks' && tool !== 'blender_run') return false;
    const ran = this.notRun; this.notRun = false; return over && (ran || tool === 'blender_run');
  }
  /** Said when the time is up and the changed script has not run yet, instead of "no more checks". */
  get note(): string { return this.notRun ? 'TIME: run the changed script now, once, so that the finished work shows your changes; then write the final answer.' : ''; }
}
/** The look that only says how it ended: the third one, or any once the time is up. A page to use gets one round: a small score page was ready and tried after 70 s and handed over after 224 (27 Dec 2026). */
export const isLastLook = (looksBefore: number, turnMs: number, until = IMPROVE_UNTIL_MS, pageToUse = false): boolean => looksBefore >= (pageToUse ? 1 : 2) || turnMs > until;
const PICTURE = /\.(?:png|jpe?g|webp)$/i;
export const DRAWING = /\.svg$/i;
const SCENE = /\.blend$/i;
/** Said once, when the first version is on the disk: sushi bar of 25 December 2026, written anew three times without having been seen, 300 s. */
export const FIRST_VERSION_NOTE = 'THE FIRST VERSION IS THERE. Check once that it runs and mend what fails with small replacements. Then end this step with one sentence: Pandesh opens the work, shows you pictures of it and what is wrong, and you improve it then. Do not write it anew before you have seen it.';

/** These are meant to hang in the air. */
const AIRBORNE = /^\W*(?:earth|moon|sun|stars?|planet|saturn|mars|galaxy|comet|meteor|clouds?|smoke|steam|puff|snow|flakes?|rain|birds?|bat|bee|butterfl|balloon|kite|plane\d|aircraft|drone|ufo|bubble|spark|fire|flame|dust|particle)/i;
const UNSEEN = /\((?:outside the picture|behind the camera)\)$/;
/** Something whose look was ordered, not a file that happens to be a picture. */
const FOR_THE_EYE = /\.(?:png|jpe?g|webp|svg|html?)\b|(?<!\p{L})(?:blender|draw\w*|paint\w*|render\w*|scenes?|3-?d|pictures?|images?|illustrat\w*|logos?|posters?|icons?|animations?|models?|world|landscape|diagrams?|charts?|cards?|banners?|cover|flyers?|website|web ?pages?|pages?|games?|zeichne\w*|male?|bild\w*|szenen?|plakate?|karten?|seiten?|webseiten?|spiele?|diagramme?)(?!\p{L})/iu;
/**
 * Four works of 24 December 2026, same local model: Pandesh's were a third to a half as large as those of another program, with parts that
 * hung in the air, figures of three shapes and murky light. Its rules said "be concise" and nothing about how a work should look.
 */
export const LOOKS_RULE = 'THIS IS MADE TO BE LOOKED AT: being concise is for the chat, not for the work. Before you write it, decide where everything stands, how large it is and what touches what, and use the whole picture. Everything the user named is there, large enough and recognisable at once: a figure or an object has its typical parts, colours, light and shade, not three plain shapes. What stands, stands on something; what drives something, touches it. Night has light too: the main things are lit. A 3D scene has soft shadows, a warm main light and a cooler second one, tone mapping where the library offers it, and surfaces that differ: rough wood, smooth glass, more than one shade of a colour on what is large. In a three.js page give each main thing a name (cook.name = "cat cook"): Pandesh then measures whether it can be seen from the first camera. Nothing hangs or stands between the camera and the main things. On a page the drawing, its words and its buttons fit together into a window of 1280 x 720 without scrolling. No counters, state or other technical text in the picture. Write it complete in one go; there is room for a long file.';

/** These bring a picture from somewhere else: nobody made it here. */
const BROUGHT = /^(?:move_file|copy_file|download_file|gmail_save_attachment|sandbox_export|image_edit|image_generate|operate_|desktop_)/;
const SKIP = new Set(['.git', '.tmp', 'node_modules']);
/** What the build of a program puts out: its pictures are copies. The poster in dist/assets was judged as a page without buttons (29 December 2026). */
const BUILT = /^(?:dist|build|out|public_html)$/i;

/** The pictures this turn made in the open folder, the newest first. `kind`: DRAWING for drawings (.svg), which have to be opened in a browser first. */
export function picturesMade(root: string, since: number, calls: readonly Call[], kind = PICTURE): string[] {
  const brought = JSON.stringify(calls.filter((c) => BROUGHT.test(c.tool)).map((c) => [c.args ?? null, c.result ?? null])).toLowerCase();
  const found: Array<{ file: string; at: number }> = []; let seen = 0;
  const walk = (dir: string, depth: number): void => {
    let entries: fs.Dirent[]; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (++seen > 4_000) return;
      const at = path.join(dir, e.name);
      if (e.isDirectory() && BUILT.test(e.name) && entries.some((x) => x.name === 'package.json')) continue;
      if (e.isDirectory()) { if (depth < 3 && !SKIP.has(e.name) && !e.name.startsWith('.')) walk(at, depth + 1); continue; }
      if (!kind.test(e.name) || brought.includes(e.name.toLowerCase())) continue;
      try { const s = fs.statSync(at); if (s.mtimeMs >= since && s.size > 200) found.push({ file: at, at: s.mtimeMs }); } catch { /* gone */ }
    }
  };
  walk(root, 0);
  return found.sort((a, b) => b.at - a.at).map((f) => f.file);
}

/**
 * Told the order, the eye sees what it expects. Fireworks of 24 December 2026: a second city hung upside down from the sky, and in a film the
 * head of the robot never touched its body; asked twice with the order beside it, the model named neither. The same model, shown the same
 * pictures and told nothing, named both in three seconds. So the work is also shown once without a word about what it should be.
 */
const BLIND_QUESTION = 'What do you see, and what is odd?';
export function strangerIn(answer: string, when?: string): Stranger | null {
  const lines = answer.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const sees = lines.filter((l) => !/^[-*•]\s/.test(l)).map((l) => l.replace(/^I see:\s*/i, '')).join(' ').slice(0, 700);
  const odd = lines.filter((l) => /^[-*•]\s+\S/.test(l)).map((l) => l.replace(/^[-*•]\s+/, '').slice(0, 220)).filter((l) => !/^nothing\b/i.test(l)).slice(0, 5);
  return sees || odd.length ? { ...(when ? { when } : {}), sees, odd } : null;
}
/** Oddities that are worth another round by themselves; a matter of taste is only told along. */
const PLAINLY_ODD = /\b(?:upside[- ]down|hang(?:s|ing)? from|float(?:s|ing)?|detached|mid-?air|in the air|not (?:touch|connect|attach)\w*|without (?:touching|any (?:visible )?support)|cut off|duplicat\w+|two (?:identical|moons|suns)|twice|mirrored|backwards)\b/i;

/**
 * An animation can be polished for ever: a silent film was still being checked scene by scene after ten minutes and never handed over
 * (24 December 2026). From here on every result says that it is time.
 */
export const handOverNote = (turnMs: number, made: boolean, until = IMPROVE_UNTIL_MS): string => (made && turnMs > until + 30_000 ? `TIME: ${Math.round(turnMs / 60_000)} minutes on this already. No more checks, probes or small improvements now. Only if something that was ordered is missing or broken, put that right with one change; then write the final answer.` : '');

/** The faults the model named, one per line; none when it called the work good. */
export function faultsIn(answer: string): string[] {
  const lines = answer.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (/^\W*good\W*$/i.test(lines[0] ?? '')) return [];
  return lines.filter((l) => /^(?:[-*•]|\d+[.)])\s+\S/.test(l)).map((l) => l.replace(/^(?:[-*•]|\d+[.)])\s+/, '').slice(0, 300)).filter((l) => l.length > 8).slice(0, 6);
}

/**
 * The faults that a second, closer look does not rule out. Rocket page of 24 December 2026: "the flames are at the top of the rocket" was
 * said of flames at the bottom, and a good drawing was changed for it. Asked about its own remarks, the same model takes such a one back.
 */
export function faultsThatStand(faults: readonly string[], answer: string): string[] {
  const no = new Set([...answer.matchAll(/^\s*(\d+)[.)].*\|\s*\W*contradicts\W*$/gim)].map((m) => Number(m[1])));
  return faults.filter((_, i) => !no.has(i + 1));
}

/**
 * A night scene is dark, but what matters in it is lit. Of fifteen pictures of the matches (24 December 2026) the ones called murky had
 * hardly a point brighter than 107 of 255, the good night scenes reached 119 to 200. The eye called a carousel good whose horses nobody could see.
 */
const DIM = 112;
export function dimPicture(file: string): string | null {
  try {
    const { width, height, data } = decodePng(fs.readFileSync(file)); const count = new Array<number>(256).fill(0); let all = 0;
    const step = Math.max(1, Math.floor(Math.sqrt((width * height) / 60_000)));
    for (let y = 0; y < height; y += step) for (let x = 0; x < width; x += step) { const i = (y * width + x) * 4; count[Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2])]++; all++; }
    // Two ramen shops at night were black on 69 and 77 of 100 points, the good one on 50, every other picture of the matches on 37 at most (25 December 2026).
    const black = count.slice(0, 16).reduce((a, b) => a + b, 0) / all;
    if (black > 0.6) return `${Math.round(black * 100)} % of the picture is plain black, with nothing to see there. Night is dark blue, not black: give the sky and the surroundings a colour and a soft light, let street, walls and roof catch the light of the lamps, and light the main things`;
    let left = all * 0.02; let level = 255; while (level > 0 && (left -= count[level]) > 0) level--;
    return level < DIM ? `the picture is murky: hardly a point in it is brighter than ${level} of 255. Also at night the main things have to be lit well enough to see their shapes and colours` : null;
  } catch { return null; }
}

/**
 * "It does not show any mechanism for saving; there are no checkboxes" was said of an empty to-do page that saved and ticked, both tried in a browser a
 * moment before (27 Dec 2026). A still picture of a page to use shows how it opens. What it does is tried, not looked at.
 */
export const lookQuestion = (order: string, file: string): string => `The order:\n<<<\n${order.trim().slice(0, 2_500)}\n>>>\n\nThe picture shows ${path.basename(file)}, made for it${isPageToUse(order, file) ? '. It is a page to use: it may be empty or hold a few entries of a trial, and what it does (saving, ticking off, buttons) was tried separately. Judge only how it is laid out' : ''}. What is wrong?`;
export const isPageToUse = (order: string, file: string): boolean => /\.html?$/i.test(file) && !isDrawn(order);
/** What a picture can show of such a page: how it is laid out. "There are no checkboxes", "it shows 450 ml though nobody has drunk" are about its state. */
const LAID_OUT = /\b(?:overlap\w*|on top of each other|cut (?:off|short)|cropped|outside|runs? (?:out|over|off)|spills?|overflow\w*|cover(?:s|ed|ing)|unreadable|illegible|hard to read|too (?:small|tiny|large|big|narrow|wide|close|dark|bright|pale|light)|contrast|misaligned|crooked|squashed|stretched|blurr\w+|garbled|broken (?:image|picture|layout))\b/i;
export const seenOnAPageToUse = (faults: readonly string[]): string[] => faults.filter((f) => LAID_OUT.test(f.replace(/\s*->.*$/, '')));

/** The maker sees the work itself, not only what is said about it: at most two pictures, none too large to send. */
export const picturesToShow = (looks: readonly Look[]): string[] => looks.flatMap((l) => (l.sheets?.length ? l.sheets : [l.picture])).filter((f) => { try { return PICTURE.test(f) && fs.statSync(f).size <= 4 * 1024 * 1024; } catch { return false; } }).slice(0, 2);

export function lookMessage(looks: readonly Look[], again: boolean): string {
  const strangers = looks.flatMap((l) => (l.stranger ?? []).map((s) => `${path.basename(l.file)}${s.when ? `, ${s.when}` : ''}: "${s.sees}"${s.odd.length ? `\nOdd to them:\n${s.odd.map((o) => `- ${o}`).join('\n')}` : ''}`));
  const stranger = strangers.length ? `\n\nSomebody who was NOT told the order looked at it too:\n\n${strangers.join('\n\n')}\n\nA main thing of the order that this description does not name cannot be recognised in the work: make it larger, clearer or bring it into view. What is odd to somebody without the order is mostly really wrong (a part apart from its body, something upside down or twice); what was ordered that way is fine.` : '';
  const seen = looks.filter((l) => l.faults.length).map((l) => `${path.basename(l.file)}:\n${l.faults.map((f) => `- ${f}`).join('\n')}`).join('\n\n');
  // What was measured is certain, and it was passed over when it stood at the end of a list of impressions: a picture that was black on 71 of 100 points, a dragon behind the text on every page.
  const measured = looks.filter((l) => l.measured?.length).map((l) => `${path.basename(l.file)}:\n${l.measured!.map((m) => `- ${m}`).join('\n')}`).join('\n\n');
  const first = measured ? `\n\nMEASURED by Pandesh, so not a matter of taste. Put this right first:\n\n${measured}` : '';
  return `Pandesh looked at what you made and compared it with the order.${picturesToShow(looks).length ? ' The picture is attached: look at it yourself first, as somebody who gets it as a present, and judge the whole of it: does it look the way the order says, is the main thing large and clear, is anything crooked, empty, hidden or ugly?' : ''} ${first ? `${first.trimStart()}\n\n` : ''}What Pandesh saw:\n\n${seen || (measured ? 'Nothing else at first sight.' : 'Nothing wrong at first sight.')}${stranger}\n\nCheck each point against what you built and put right what is really wrong${again ? '; this is the last look, so do the most important first' : ''}. Keep what is good, change the existing work and do not start over, then ${looks.some((l) => /\.html?$/i.test(l.file)) ? 'save the page again' : 'render or save it again under the same name'}. A point that is a matter of taste or of the viewing angle needs no change. The user has seen neither these points nor an earlier version: write the final answer as if it were your first one, about what was made, what it shows and where it is. No "fixed", "changed", "now" or "in this pass". Say plainly what is still not as ordered.`;
}

export interface OwnLookInput {
  requestText: string; root: string; since: number; calls: readonly Call[];
  /** Pages that ran, with the screenshot of each. */
  pages: ReadonlyArray<{ file: string; screenshot: string; /** What was measured on it (pageFit.ts). */ misfits?: readonly string[] }>;
  inspect: ImageInspector; signal?: AbortSignal;
  /** Measures a Blender scene; left out where no Blender is. */
  measure?: (file: string, signal?: AbortSignal) => Promise<{ not_whole?: string[]; loose?: string[]; sunk?: string[]; covered?: string[] } | null>;
  /** Also show it without the order (not on the last look, whose words go to the person). */
  blind?: boolean;
  /** Drawn pages at several moments and behind their buttons (pageMoments.ts); left out where no browser is. */
  moments?: (file: string, signal?: AbortSignal) => Promise<Sheet[]>;
}
const MOST_FAULTS = 9;

/** Looks at the work of this turn. Null when there is nothing for the eye, or nobody here who can see. */
export async function lookAtOwnWork(input: OwnLookInput): Promise<Look[] | null> {
  if (!FOR_THE_EYE.test(input.requestText) || !succeeded(input.calls).length) return null;
  const pages = input.pages.filter((p) => fs.existsSync(p.screenshot)).map((p) => ({ file: path.resolve(input.root, p.file), picture: p.screenshot, misfits: p.misfits ?? [] }));
  const shown = [...pages, ...picturesMade(input.root, input.since, input.calls).map((f) => ({ file: f, picture: f, misfits: [] as readonly string[] }))].slice(0, 2);
  const looks: Look[] = [];
  for (const s of shown) {
    if (input.signal?.aborted) break;
    const sheets = /\.html?$/i.test(s.file) && input.moments && isDrawn(input.requestText) ? await input.moments(s.file, input.signal).catch(() => []) : [];
    const views = sheets.length ? sheets.map((sheet) => ({ picture: sheet.file, question: sheetQuestion(input.requestText, s.file, sheet), sheet })) : [{ picture: s.picture, question: lookQuestion(input.requestText, s.file), sheet: null }];
    let faults: string[] = []; let answered = false;
    for (const v of views) {
      const r = await input.inspect({ path: v.picture, kind: 'own_work', onlyActive: true, question: v.question, signal: input.signal });
      if (!r.ok) continue;
      answered = true; let found = faultsIn(r.text); if (isPageToUse(input.requestText, s.file)) found = seenOnAPageToUse(found);
      // On a sheet it now and then just tells what is there ("2: the countdown number 2 is displayed"). A fault says what it should be instead.
      if (v.sheet) found = found.filter((f) => /->/.test(f) && !/->\s*(?:this is |it is )?(?:correct|fine|right|good|as (?:it should|ordered))\b/i.test(f));
      if (found.length) {
        const check = await input.inspect({ path: v.picture, kind: 'own_work_check', onlyActive: true, question: found.map((f, i) => `${i + 1}. ${v.sheet ? f.replace(/^(\d+)\s*[:.)]\s*/, 'In the picture with the yellow number $1: ') : f}`.replace(/\s*->.*$/, '')).join('\n'), signal: input.signal });
        if (check.ok) found = faultsThatStand(found, check.text);
      }
      // The number of a sheet means nothing to the maker: the moment is named.
      faults.push(...found.map((f) => { const m = /^(\d+)\s*[:.)]\s*(.+)$/s.exec(f); const at = m && v.sheet?.moments[Number(m[1]) - 1]; return at ? `${at.when}: ${m[2]}` : f; }));
    }
    if (!answered) continue;
    const stranger: Stranger[] = [];
    if (input.blind && isDrawn(input.requestText)) for (const b of sheets.length ? sheets.flatMap((x) => (x.close ? [{ picture: x.close.file, when: x.close.when as string | undefined }] : [])) : [{ picture: s.picture, when: undefined }]) {
      const r = await input.inspect({ path: b.picture, kind: 'own_work_blind', onlyActive: true, question: BLIND_QUESTION, signal: input.signal });
      const t = r.ok ? strangerIn(r.text, b.when) : null; if (t) stranger.push(t);
    }
    faults = faults.slice(0, MOST_FAULTS);
    const dim = dimPicture(s.picture); const measured = [...(dim ? [dim] : []), ...sheets.flatMap((x) => x.hidden ?? []), ...s.misfits];
    looks.push({ file: s.file, picture: s.picture, faults, ...(sheets.length ? { sheets: sheets.map((x) => x.file) } : {}), ...(measured.length ? { measured } : {}), ...(stranger.length ? { stranger } : {}) });
  }
  // Only what is wholly out of the picture or hangs loose starts another round; a cut edge is told along with it.
  const scene = looks.length && input.measure ? picturesMade(input.root, input.since, input.calls, SCENE)[0] : undefined;
  const m = scene ? await input.measure!(scene, input.signal) : null;
  const loose = (m?.loose ?? []).filter((l) => !AIRBORNE.test(l));
  // What is covered may belong inside another thing: it is told, and starts no round by itself.
  const measured = m ? [...(m.not_whole ?? []), ...loose.map((l) => `${l}, touches nothing`), ...(m.sunk ?? []).map((x) => `${x}, partly inside it: transform with "on" lays it on the surface`), ...(m.covered ?? []).map((c) => `${c}, cannot be seen`)] : [];
  if (measured.some((x) => UNSEEN.test(x)) || loose.length || m?.sunk?.length || (measured.length && looks[0].faults.length)) looks[0].measured = [...measured.sort((a, b) => Number(UNSEEN.test(b)) - Number(UNSEEN.test(a))).slice(0, 8), ...(looks[0].measured ?? [])];
  return looks.length ? looks : null;
}

/** What is reason enough for another round. */
export const toPutRight = (looks: readonly Look[]): string[] => looks.flatMap((l) => [...l.faults, ...(l.measured ?? []), ...(l.stranger ?? []).flatMap((s) => s.odd.filter((o) => PLAINLY_ODD.test(o)))]);

/**
 * The line under the answer when the last look still found something; '' when all is well. Of a page only what was measured is told: what the eye
 * said of pages was wrong four times out of four ("no checkboxes" in an empty list, "no mechanism for persistence"; read back on 29 December 2026).
 */
export function lookNote(looks: readonly Look[] | null, order?: string): string {
  // Of what the camera misses, only what was asked for: the front legs of a table are nobody's loss.
  const words = order === undefined ? null : new Set((order.toLowerCase().match(/\p{L}{3,}/gu) ?? []).map((w) => w.replace(/s$/, '')));
  const wanted = (measured: string) => !words || (measured.split(' (')[0].toLowerCase().match(/\p{L}{3,}/gu) ?? []).some((w) => words.has(w.replace(/s$/, '')));
  const open = (looks ?? []).map((l) => ({ ...l, faults: [...(l.measured ?? []).filter((x) => UNSEEN.test(x) && wanted(x)).slice(0, 2), ...(/\.html?$/i.test(l.file) ? [] : l.faults)] })).filter((l) => l.faults.length);
  return open.length ? `**Pandesh looked at it:** ${open.map((l) => `in ${path.basename(l.file)} it still sees: ${l.faults.slice(0, 3).map((f) => f.replace(/\s*->.*$/, '').replace(/[.\s]+$/, '')).join('; ')}`).join('. ')}.` : '';
}
