/**
 * "... show knots when I put --knots at the end, like: node boats.mjs show --knots". The person gave the proof along with the
 * order, and the turn ended without it: the program's own tests passed, and the new option did nothing or printed NaN. So the command is
 * tried once after the last change, with run_checks and all its rules and cards. If the model ran the same command after its last change,
 * that output is taken.
 *
 * Only two things are said, because only these are certain: the run fails or shows a value that could not be worked out, or the option
 * changes nothing. Whether a number is the right one is not judged here. A program that writes, deletes, sends, waits for input or
 * serves is never started by Core.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { snapshotFiles } from './delegationVerification';
import { brokenValue } from './pageValues';
import { extractToolResultText } from './replyReading';
import { diffsOf, type Call } from './turnFacts';

export interface AskedCommand { command: string; /** The same without its last option. */ without: string; option: string; /** What it is given to read. */ files: string[]; script: string }
export interface Trial { command: string; option: string; kind: 'fails' | 'broken' | 'same'; shown: string }

const CODE = /\.(?:[cm]?js|[cm]?ts|py|rb|php)$/i;
const TEST = /(?:^|\/)(?:tests?|__tests__|specs?|fixtures?)\/|[._-](?:test|spec)\.\w+$|(?:^|\/)test_[^/]*$/i;
const RUNNER = String.raw`(?:node|python3?|py|ruby|php|bun|deno\s+run)`;
const WORD = /^[\p{L}\p{N}_./\\:=@%+,-]+$/u;
const GOES_ON = /^(?:and|or|then|it|to|for|so|with|when|that|this|should|shall|must|will|the|in|as|und|oder|dann|es|soll\w*|damit|wenn|dass|die|der|das|mit|im|als)$/i;
/** A word in the command that says it does more than show something. */
const DOES_MORE = /(?:^|[\s_./=-])(?:delet\w*|remov\w*|rm|drop|purge|wipe|clean\w*|reset|send\w*|mail\w*|post|push|upload\w*|deploy\w*|publish\w*|pay\w*|order-?now|install\w*|uninstall\w*|writ\w*|save\w*|apply|force|fix|migrat\w*|overwrite|watch|serve\w*|start|lösch\w*|send\w*|schick\w*|speicher\w*)(?=$|[\s_./=-])/iu;
/** Code that does: changes files, talks to the network, starts programs, waits. */
const ACTS = /\b(?:writeFile|appendFile|createWriteStream|unlink|rmdir|rmSync|copyFile|rename(?:Sync)?|mkdir|truncate|rm)(?:Sync)?\s*\(|\bfetch\s*\(|\bhttps?\.(?:get|request|createServer)|\.listen\s*\(|\bnode:(?:net|http|https|child_process|readline|dgram)\b|['"](?:child_process|net|http|https|readline|axios|nodemailer|express)['"]|\bsetInterval\s*\(|\bprocess\.stdin\b|\bopen\s*\([^)\n]*,\s*(?:mode\s*=\s*)?['"][^'"\n]*[wax+]|\bos\.(?:remove|unlink|rename|rmdir|mkdir|makedirs|system)\b|\b(?:shutil|subprocess|smtplib|socket|requests|urllib|sqlite3|flask|http\.server)\b|\.write_(?:text|bytes)\s*\(|\binput\s*\(|\bwhile\s+(?:True|true|1)\b|\b(?:better-sqlite3|node:sqlite|mysql|pg)\b|\bfile_put_contents\b|\bFile\.(?:write|delete)\b/;
/** The command could not start here, which says nothing about the change. */
const NOT_HERE = /is not recognized|command not found|not installed|No module named|ModuleNotFoundError|Cannot find (?:package|module) '(?![./A-Za-z]:?[\\/.])|Python was not found/i;

/** The first command in the request that runs a program of this folder with an option; null when it is not plain where it ends. */
export function askedCommand(request: string, root: string): AskedCommand | null {
  for (const m of request.matchAll(new RegExp(String.raw`(?<![\w./\\-])(${RUNNER})\s+([^\r\n]+)`, 'giu'))) {
    const quoted = /[\x60"]/.exec(request[(m.index ?? 0) - 1] ?? '')?.[0];
    let rest = m[2]; if (quoted) { if (!rest.includes(quoted)) continue; rest = rest.slice(0, rest.indexOf(quoted)); }
    const words: string[] = []; let ended = Boolean(quoted);
    for (const raw of rest.trim().split(/\s+/)) {
      const w = quoted ? raw : raw.replace(/[?!,;:.)"'\x60]+$/, '');
      if (!w || !WORD.test(w)) { ended = ended && words.length > 0 && !w; break; }
      words.push(w);
      if (w !== raw) { ended = true; break; }
      ended = true; // the end of the line ends it too
    }
    if (quoted && words.length !== rest.trim().split(/\s+/).length) continue;
    const isOption = (w: string) => /^--?[\p{L}]/u.test(w);
    const last = words.map(isOption).lastIndexOf(true); if (last < 1 || !ended) continue;
    const after = words.slice(last + 1);
    // "--knots and ..." ends at the option; "--lang de" keeps its value; anything else could be either.
    if (after.length && GOES_ON.test(after[0])) words.splice(last + 1); else if (after.length > 1) continue;
    const script = words[0].replace(/\\/g, '/'); if (!CODE.test(script) || path.isAbsolute(script) || script.split('/').includes('..')) continue;
    const start = m[1].replace(/\s+/g, ' ');
    const files = words.slice(1).filter((w, i) => i + 1 !== last && /\.\p{L}[\p{L}\p{N}]{1,4}$/u.test(w) && !isOption(w));
    if (![script, ...files].every((f) => !path.isAbsolute(f) && !f.split(/[\\/]/).includes('..') && fs.existsSync(path.join(root, f)))) continue;
    return { command: [start, ...words].join(' '), without: [start, ...words.slice(0, last)].join(' '), option: words[last].replace(/=.*/, ''), files, script };
  }
  return null;
}

/** Whether Core may start it by itself: it only shows something, by its name and by the code of the folder. */
export function onlyShows(asked: AskedCommand, root: string): boolean {
  if (DOES_MORE.test(asked.command)) return false;
  const code = [...snapshotFiles(root).keys()].filter((f) => CODE.test(f) && !TEST.test(f)); if (code.length > 200) return false;
  return code.every((f) => { try { const file = path.join(root, f); return fs.statSync(file).size <= 400_000 && !ACTS.test(fs.readFileSync(file, 'utf8')); } catch { return false; } });
}

/**
 * "Make the list and the receipt show francs, like: shop.mjs receipt 1.json --chf": the example shows one of the two. The other words of
 * that sentence which the program itself knows as commands are tried with the option as well, without the example's files first.
 */
export function siblingCommands(asked: AskedCommand, request: string, root: string): Array<{ command: string; without: string }> {
  let source: string; try { source = fs.readFileSync(path.join(root, asked.script), 'utf8'); } catch { return []; }
  const known = new Set([...source.matchAll(/['"`]([a-z][\w-]{2,30})['"`]/g)].map((m) => m[1]));
  const words = asked.command.split(' '); const at = words.findIndex((w) => w.replace(/\\/g, '/') === asked.script) + 1; const own = words[at];
  if (!own || !known.has(own)) return [];
  const sentence = request.split(/(?<=[.!?])\s+(?=\p{Lu})|\n+/u).find((s) => s.includes(asked.option)) ?? '';
  // "but the list stays in euros": then the same output is right.
  if (/\b(?:not|except|only|stays?|remains?|unchanged|as before|without)\b|(?<!\p{L})(?:nicht|außer|nur|bleib\p{L}*|wie bisher|ohne)(?!\p{L})/iu.test(sentence.replace(asked.command, ''))) return [];
  const named = [...new Set(sentence.match(/[\p{L}\d_-]+/gu) ?? [])].map((w) => w.toLowerCase()).filter((w) => w !== own && known.has(w));
  const optAt = words.map((w) => w === asked.option || w.startsWith(`${asked.option}=`)).lastIndexOf(true);
  const option = words.slice(optAt < 0 ? words.length : optAt);
  return named.slice(0, 2).map((w) => { const base = [...words.slice(0, at), w]; return { command: [...base, ...option].join(' '), without: base.join(' ') }; });
}

export interface Ran { ok: boolean; text: string }
const plain = (command: unknown): string => String(command ?? '').trim().replace(/\s+/g, ' ').replace(/\\/g, '/').replace(/(^| )\.\//g, '$1');
const body = (text: string): string => text.replace(/^Check (?:passed with output:|failed\.[^\n]*)\n?/, '').trim();
const started = (r: Ran): boolean => /^Check (?:passed|failed)/.test(r.text) && !/time limit|still running|Stopped before/i.test(r.text.slice(0, 400));

/** Where the last change of program code stands among the calls; -1 when there was none. */
export function lastChange(calls: readonly Call[]): number {
  for (let i = calls.length - 1; i >= 0; i -= 1) if (diffsOf([calls[i]]).some((d) => CODE.test(d.file)) || (calls[i].tool === 'delegate_to_opencode' && calls[i].status === 'completed')) return i;
  return -1;
}

/** Tries the command, or reads what the model's own run of it showed. null: nothing certain to say. */
export async function tryAsked(q: { requestText: string; root: string; calls: readonly Call[]; run: (command: string, how: { /** Whether a card may be shown for it. */ mayAsk: boolean }) => Promise<Ran | null> }): Promise<Trial | null> {
  const from = lastChange(q.calls); if (from < 0) return null;
  const asked = askedCommand(q.requestText, q.root); if (!asked) return null;
  const inRoot = (p: unknown) => typeof p !== 'string' || !p.trim() || path.resolve(q.root, p).toLowerCase() === path.resolve(q.root).toLowerCase();
  let may: boolean | null = null;
  // The comparison never costs the person a card, and nothing does that they already decided about in this turn.
  const show = async (command: string, mayAsk: boolean): Promise<Ran | null> => {
    const own = q.calls.slice(from + 1).filter((c) => c.tool === 'run_checks' && plain((c.args as { command?: unknown })?.command) === plain(command) && inRoot((c.args as { workspacePath?: unknown })?.workspacePath)
      && started({ ok: true, text: extractToolResultText(c.result) })).pop(); // a repeat that was refused showed nothing
    const r = own ? { ok: own.status === 'completed' && !(own.result as { isError?: boolean } | undefined)?.isError, text: extractToolResultText(own.result) } : (may ??= onlyShows(asked, q.root)) ? await q.run(command, { mayAsk: mayAsk && !q.calls.some((c) => c.tool === 'run_checks' && plain((c.args as { command?: unknown })?.command) === plain(command)) }) : null;
    return r && started(r) ? r : null;
  };
  const say = (kind: Trial['kind'], shown: string): Trial => ({ command: asked.command, option: asked.option, kind, shown: shown.slice(0, 800) });
  const on = await show(asked.command, true); if (!on) return null;
  const text = body(on.text);
  if (!on.ok) return NOT_HERE.test(text) || /\b(?:exit\s*code|exits?|fails?|errors?|invalid|abort\w*|fehler\w*|ungültig\w*)\b/i.test(q.requestText) ? null : say('fails', text.split('\n').slice(-12).join('\n') || on.text);
  // In what a program prints, NaN has no other meaning; "undefined" can be a word of a sentence.
  const broken = text.split('\n').filter((l) => /(?<![\w-])NaN(?![\w-])|\[object \w+\]/.test(l) || (/undefined/.test(l) && brokenValue(l)));
  if (broken.length && !/\bNaN\b|\bundefined\b|\[object/.test(q.requestText)) return say('broken', broken.slice(0, 5).map((l) => l.trim()).join('\n'));
  if (!text) return null;
  const off = await show(asked.without, false);
  if (off?.ok && body(off.text) === text) return say('same', text.split('\n').slice(0, 8).join('\n'));
  for (const s of siblingCommands(asked, q.requestText, q.root)) {
    const [with_, plainly] = [await show(s.command, false), await show(s.without, false)];
    const shown = with_?.ok ? body(with_.text) : '';
    if (shown && plainly?.ok && shown === body(plainly.text)) return { ...say('same', shown.split('\n').slice(0, 8).join('\n')), command: s.command };
  }
  return null;
}

/** For the model. */
export const trialFinding = (t: Trial): string => (t.kind === 'same'
  ? `The command from the request, \`${t.command}\`, prints exactly the same with and without ${t.option}, so the option has no effect there. Find out why and put it right, unless the same output is right for this input.`
  : `The command from the request, \`${t.command}\`, ${t.kind === 'fails' ? 'fails' : 'shows a value that could not be worked out'}:\n${t.shown}\nFind the cause in the code and put it right.`);
/** For the person, when it stays that way. */
export const trialLeft = (t: Trial): string => (t.kind === 'fails' ? `\`${t.command}\` fails` : t.kind === 'broken' ? `\`${t.command}\` shows "${t.shown.split('\n')[0].replace(/\s+/g, ' ').slice(0, 80)}"` : `\`${t.command}\` prints the same with and without ${t.option}`);

// ---- What the program prints, once, for the model to compare with the request

/** A command that runs a program of this folder, as it stands in code marks: of the request, the reply or a call. */
export function programCommand(text: string, root: string): { command: string; script: string; without: string | null } | null {
  const m = new RegExp(`^(?:[$>]\\s+)?(${RUNNER})\\s+(\\S[^\\r\\n]*)$`, 'iu').exec(text.trim()); if (!m) return null;
  const words = m[2].trim().split(/\s+/); if (!words.every((w) => WORD.test(w))) return null;
  const script = words[0].replace(/\\/g, '/').replace(/^\.\//, ''); if (!CODE.test(script) || TEST.test(script)) return null;
  const files = words.slice(1).filter((w) => /\.\p{L}[\p{L}\p{N}]{1,4}$/u.test(w) && !w.startsWith('-') && !w.includes('='));
  if (![script, ...files].every((f) => !path.isAbsolute(f) && !f.split(/[\\/]/).includes('..') && fs.existsSync(path.join(root, f)))) return null;
  const last = words.map((w) => /^--?\p{L}/u.test(w)).lastIndexOf(true); const start = m[1].replace(/\s+/g, ' ');
  return { command: [start, ...words].join(' '), script, without: last === words.length - 1 && last > 0 ? [start, ...words.slice(0, last)].join(' ') : null };
}
/** The commands a reply tells the person to use. */
export function commandsIn(reply: string, root: string): string[] {
  const marked = [...reply.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].flatMap((m) => m[1].split(/\r?\n/)).concat([...reply.replace(/```[\s\S]*?```/g, '').matchAll(/`([^`\n]+)`/g)].map((m) => m[1]));
  return [...new Set(marked.map((t) => programCommand(t, root)?.command).filter((c): c is string => Boolean(c)))];
}

export interface Printed { command: string; output: string }
const MAX_SHOWN = 4; const MAX_OUTPUT = 900;
const squeeze = (s: string): string => s.replace(/[\s|*`]+/g, ' ').trim();
/** The reply shows these lines itself, so the model has looked at them. */
function shownIn(reply: string, output: string): boolean {
  const lines = output.split('\n').map(squeeze).filter((l) => /\d/.test(l)); const said = squeeze(reply);
  return lines.length > 0 && lines.filter((l) => said.includes(l)).length >= Math.max(1, Math.ceil(Math.min(lines.length, 6) / 2));
}

/** What the program prints after the last change; null when nothing was run, or the reply already shows it. `run` never asks. */
export async function printedNow(q: { requestText: string; reply: string; root: string; calls: readonly Call[]; run: (command: string) => Promise<Ran | null> }): Promise<Printed[] | null> {
  const from = lastChange(q.calls); if (from < 0) return null;
  const inRoot = (p: unknown) => typeof p !== 'string' || !p.trim() || path.resolve(q.root, p).toLowerCase() === path.resolve(q.root).toLowerCase();
  const seen = new Map<string, Printed | null>(); // by the plain command; null: tried, nothing to show
  const keep = (command: string, r: Ran | null) => { const output = r && r.ok && started(r) ? body(r.text) : ''; seen.set(plain(command), output ? { command, output } : null); };
  for (const c of q.calls.slice(from + 1)) {
    const a = c.args as { command?: unknown; workspacePath?: unknown } | undefined; const p = c.tool === 'run_checks' && inRoot(a?.workspacePath) ? programCommand(String(a?.command ?? ''), q.root) : null;
    if (p) keep(p.command, { ok: c.status === 'completed' && !(c.result as { isError?: boolean } | undefined)?.isError, text: extractToolResultText(c.result) });
  }
  let runs = 0;
  const show = async (command: string): Promise<void> => {
    if (seen.has(plain(command)) || runs >= MAX_SHOWN) return;
    const p = programCommand(command, q.root); if (!p || !onlyShows({ command, without: command, option: '', files: [], script: p.script }, q.root)) return;
    runs += 1; keep(command, await q.run(command));
  };
  const asked = askedCommand(q.requestText, q.root);
  for (const c of [...(asked ? [asked.command] : []), ...commandsIn(q.reply, q.root)]) await show(c);
  const main = [...seen.values()].filter((p): p is Printed => p !== null);
  if (!main.length || main.every((p) => shownIn(q.reply, p.output))) return null;
  const out: Printed[] = [];
  const add = (p: Printed | null | undefined) => { if (p && out.length < MAX_SHOWN && !out.some((o) => plain(o.command) === plain(p.command))) out.push(p); };
  // The one with the option first, the one without right after it. What is asked about comes before the rest.
  for (const p of [...main].sort((a, b) => Number(shownIn(q.reply, a.output)) - Number(shownIn(q.reply, b.output)))) {
    const without = programCommand(p.command, q.root)?.without; if (without) await show(without);
    if (out.some((o) => plain(o.command) === plain(p.command))) continue;
    add(p); if (without) add(seen.get(plain(without)));
  }
  return out;
}
/** Whether the folder holds anything but code that was there before: only then there are numbers to work a figure out from. */
export function hasOwnNumbers(root: string, made: readonly string[]): boolean {
  const own = new Set(made.map((f) => path.resolve(root, f).toLowerCase()));
  return [...snapshotFiles(root).keys()].some((f) => !CODE.test(f) && !/\.(?:md|png|jpe?g|gif|svg|blend1?|stl|glb|html?|css)$/i.test(f) && !own.has(path.resolve(root, f).toLowerCase()));
}
/** What the model says when the look changed nothing; the answer it gave before then stays. */
export const ALL_RIGHT = 'ALL RIGHT';
/**
 * 2026-12-24, a cookie cutter that was finished after 170 s: "take one figure and work it out" from no data at all became seven rounds of thinking
 * and an answer that began with "nothing to fix". So a figure is only asked for when there is something to work it out from, and once.
 */
export const printedMessage = (printed: readonly Printed[], ownNumbers = true): string => `This is what the program prints now.\n${printed.map((p) => `\`${p.command}\`\n\`\`\`text\n${p.output.length > MAX_OUTPUT ? `${p.output.slice(0, MAX_OUTPUT)}\n(cut here)` : p.output}\n\`\`\``).join('\n')}\nCompare it with the request, point by point.${ownNumbers ? " Take one figure and work it out yourself with one call of calculate, from the numbers in the project's own files: it must be the printed one, also in its size." : ''} If a line is wrong, put the code right.`;
