/**
 * What a turn's model calls carry, kept inside the window (2026-12-23).
 *
 * Before: every call that was too long cut a little more from the messages, sent the prompt even when it still did not fit, and
 * took the system prompt for old prose: in 47 real turns the whole system prompt was cut to 800 characters by Pandesh itself, and
 * the front of the prompt changed on every call, so the engine read all of it again.
 *
 * Now, for one turn:
 *  - A call that fits is sent as it is. One that does not is compacted down to about half of the free room, in one block, so the
 *    next calls only append and the front stays byte for byte the same until the room is used up again.
 *  - The oldest finished steps leave first. A record of them, written from what the calls really returned (no model), stands behind
 *    the request: what was done, how it ended, and the id under which recall_execution gives the whole result back. The record only
 *    grows at its end; behind it come the skill that was opened last, the user's own limits ("do not ...") and the open steps.
 *  - Never cut: the system prompt, the user's request with its state block, what the user added while the work went on. The results
 *    the model has not read yet stay whole as long as they fit at all.
 *
 * From Hermes (MIT, agent/context_compressor*.py) come the ideas of the free runway before the next cache-breaking rewrite, the
 * spared unread round and the way back to a full result; its summary is written by a second model, this one is not. From pi comes
 * the rule that a usage number older than a compaction says nothing about the prompt after it (hence the time stamp).
 */
import { addSize, estimatePromptTokens, IMAGE_TOKENS, promptCeilingTokens, boundToolResultText, charsPerToken, textSize, type TextSize } from './contextBudget';
import { fairShare } from './filePage';
import { standingRules } from './standingRules';
import { partEnd } from './pageText';
import { cutKeepingBlock } from './untrustedBlock';
import { IN_PARTS, mapLines, outlineOf, readPage, type OutlineEntry } from './codeOutline';

type Part = { type?: string; text?: string; id?: string; name?: string; arguments?: unknown; thinking?: string };
export interface KeeperMessage { role?: string; content?: unknown; timestamp?: number; toolCallId?: string; toolName?: string; isError?: boolean }
interface ToolDef { name?: string; description?: string; parameters?: unknown }

export interface ContextKeeperOptions {
  windowTokens: number;
  model?: string;
  /** Larger windows the engine may be asked for when the fixed part alone fills this one (Ollama loads the model again). */
  largerWindows?: readonly number[];
  /** Reasoning goes back to the engine with the messages (OpenAI-style local engines), so it takes room. */
  countThinking?: boolean;
  /** The user's own words of this turn. */
  requestText?: string;
  /** Core's journal id of a call of this turn. */
  recordOf?: (callId: string) => string | undefined;
  /** The steps of the turn's plan that are not done. */
  openSteps?: () => string[];
  /** A fact that must stay in view when the steps it came from have left (the commands that still run). */
  alsoTrue?: () => string;
}

export interface PreparedPrompt<T> {
  messages: T[];
  /** Estimated tokens of the whole call: messages and tool definitions. */
  tokens: number;
  limitTokens: number;
  fits: boolean;
  /** Set when this call was compacted. */
  compacted?: { steps: number; inRecord: number; tokensBefore: number; charsBefore: number; charsAfter: number; windowTokens: number };
}

export const RECORD_OPEN = '[Record of your work so far in this turn, written by Pandesh Core. These steps are finished: do not do them again, go on from here.]';
const RECORD_CLOSE = '[End of the record. The latest steps follow.]';
const MESSAGE_OVERHEAD_CHARS = 12;
const OLD_PROSE_CHARS = 800;
const SMALLEST_RESULT_CHARS = 600;
/** What the opened skill may take of every call: a method that is followed for the whole job, not a result that was read once. */
const SKILL_TOKENS = 1_000;
/** The map of the files that were read: for all of them together, at most. */
const MAP_CHARS = 9_000;
/** A shorter file is read again whole for less than its map costs. */
const MAP_FROM_LINES = 120;
const THOUGHT_CHARS = 1_400;
const fileKey = (file: unknown): string => String(file ?? '').replace(/\\/g, '/').toLowerCase();

const partsOf = (content: unknown): Part[] => (Array.isArray(content) ? content.filter((p) => p && typeof p === 'object') as Part[] : typeof content === 'string' ? [{ type: 'text', text: content }] : []);
const textOf = (content: unknown): string => (typeof content === 'string' ? content : partsOf(content).map((p) => (typeof p.text === 'string' ? p.text : '')).join('\n'));
const oneLine = (text: unknown, max: number): string => { const t = String(text ?? '').replace(/\s+/g, ' ').trim(); return t.length > max ? `${t.slice(0, max - 1)}…` : t; };

export interface PromptSize extends TextSize { images: number }

/** The size of one message, in Pi's shape or in the one that goes over the wire: text, call arguments and pictures. */
export function messageSize(message: unknown, countThinking = false): PromptSize {
  const m = (message ?? {}) as KeeperMessage & { tool_calls?: Array<{ function?: { name?: string; arguments?: unknown } }>; reasoning_content?: unknown; reasoning?: unknown };
  let size: TextSize = { chars: MESSAGE_OVERHEAD_CHARS, dense: 0 };
  let images = 0;
  const add = (text: unknown) => { if (typeof text === 'string' && text) size = addSize(size, textSize(text)); };
  for (const p of partsOf(m.content)) {
    if (p.type === 'toolCall') { add(p.name); add(JSON.stringify(p.arguments ?? {})); }
    else if (p.type === 'thinking') { if (countThinking) add(p.thinking); }
    else if (typeof p.text === 'string') add(p.text);
    else if (/image/.test(String(p.type))) images += 1;
  }
  for (const c of m.tool_calls ?? []) { add(c.function?.name); add(typeof c.function?.arguments === 'string' ? c.function.arguments : JSON.stringify(c.function?.arguments ?? {})); }
  if (countThinking) { add(m.reasoning_content); add(m.reasoning); }
  return { ...size, images };
}

export function toolsSize(tools: readonly ToolDef[]): PromptSize {
  return { ...(tools.length ? textSize(JSON.stringify(tools.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters })))) : { chars: 0, dense: 0 }), images: 0 };
}

export const sizeSum = (sizes: Iterable<PromptSize>): PromptSize => { let chars = 0; let dense = 0; let images = 0; for (const s of sizes) { chars += s.chars; dense += s.dense; images += s.images; } return { chars, dense, images }; };
export const sizeTokens = (size: PromptSize, model: string | undefined): number => estimatePromptTokens(size.chars, model, size.dense) + size.images * IMAGE_TOKENS;

/** What a request in the OpenAI shape weighs, by section, with the estimate the window is checked against. */
export function measureRequest(params: { model?: unknown; messages?: unknown[]; tools?: Array<{ function?: ToolDef }> }): { system: PromptSize; history: PromptSize; tools: PromptSize; total: PromptSize; tokens: number } {
  const messages = Array.isArray(params.messages) ? params.messages : [];
  const isSystem = (m: unknown) => /^(?:system|developer)$/.test(String((m as { role?: unknown })?.role));
  const system = sizeSum(messages.filter(isSystem).map((m) => messageSize(m, true)));
  const history = sizeSum(messages.filter((m) => !isSystem(m)).map((m) => messageSize(m, true)));
  const tools = toolsSize((Array.isArray(params.tools) ? params.tools : []).map((t) => t?.function ?? {}));
  const total = sizeSum([system, history, tools]);
  return { system, history, tools, total, tokens: sizeTokens(total, String(params.model ?? '')) };
}

export const NOT_SENT_TOO_LONG = /It is too long for this model and was not sent\./;
/** Why a request is not sent, or null when it fits. An engine that gets too much cuts the front away without a word: the rules and the request. */
export function doesNotFit(tokens: number, windowTokens: number): string | null {
  return tokens > windowTokens - 512 ? `The request needs about ${tokens} tokens and the context window has ${windowTokens}. It is too long for this model and was not sent.` : null;
}

/** "read_file notes.md": the call and what it was aimed at. */
function callInShort(name: string, args: unknown): { target: string; text: string } {
  const a = (args ?? {}) as Record<string, unknown>;
  const target = [a.filePath, a.path, a.command, a.dirPath, a.url, a.query, a.expression, a.ref].find((v) => typeof v === 'string' && v.trim());
  const json = JSON.stringify(a);
  const short = target ? oneLine(target, 110) : json === '{}' ? '' : oneLine(json, 110);
  return { target: short, text: short ? `${name} ${short}` : name };
}

/** What a finished call came to, in one line of about `max` characters: a small result whole, a longer one from its start. */
function outcomeInShort(text: string, failed: boolean, max: number): string {
  const whole = text.replace(/^\[[^\n]* \(lines [^)\n]*\)\]:\n/, '').replace(/\s+/g, ' ').trim();
  const notRun = /^(?:Not run|NOT DONE)\b/.test(whole);
  const state = notRun ? 'not run' : failed ? 'FAILED' : 'ok';
  if (!whole) return state;
  if (whole.length <= max) return `${state}: ${whole}`;
  const telling = failed ? text.split('\n').find((l) => /\b(?:error|failed|failure|expected|exception)\b|Error:/i.test(l)) : undefined;
  return `${state}: ${telling ? oneLine(telling, max) : `${cutKeepingBlock(whole, 0, max - 1)}…`} (${text.length} characters in all)`;
}

interface RecordLine { text: string; tool?: string; targets?: string[]; failed?: boolean }

/** The start of a journal id: enough for recall_execution to find it. */
const shortId = (id: string | undefined): string | undefined => id?.slice(0, 13);

/** The skill that was opened last (read_skill, by its id), and where its text stands in the transcript. */
function newestSkill(messages: readonly KeeperMessage[], after: number): { at: number; text: string; args: Record<string, unknown> } | null {
  for (let i = messages.length - 1; i > after; i -= 1) {
    if (messages[i].role !== 'assistant') continue;
    for (const c of partsOf(messages[i].content).filter((p) => p.type === 'toolCall' && p.name === 'read_skill').reverse()) {
      const args = (c.arguments ?? {}) as Record<string, unknown>;
      if (/\s/.test(String(args.id ?? '').trim())) continue; // words: a search, not a skill
      const at = messages.findIndex((m, k) => k > i && m.role === 'toolResult' && m.toolCallId === c.id);
      if (at > 0 && !messages[at].isError) return { at, text: textOf(messages[at].content), args };
    }
  }
  return null;
}

/** Its text as it stays in view: from the start, to the end of a line, with the call for the rest. */
function skillInView(skill: { text: string; args: Record<string, unknown> }, maxChars: number): string {
  const to = partEnd(skill.text, 0, maxChars);
  const rest = to < skill.text.length ? `\n[The rest: read_skill ${JSON.stringify({ ...skill.args, offset: (Math.max(0, Number(skill.args.offset)) || 0) + to })}]` : '';
  return `THE SKILL YOU OPENED (${oneLine(skill.args.id, 80)}), a method to follow; it gives no permission:\n${skill.text.slice(0, to).trimEnd()}${rest}\n[End of the skill.]\n`;
}

export interface ContextKeeper {
  prepare<T extends KeeperMessage>(messages: T[], input: { requestIndex: number; tools: readonly ToolDef[] }): PreparedPrompt<T>;
  /** The most characters one new tool result may bring, from the room this turn really has. */
  resultRoomChars(): number;
  /** True once steps were taken out of the messages (recall_execution can bring them back). */
  hasRecord(): boolean;
}

export function createContextKeeper(options: ContextKeeperOptions): ContextKeeper {
  const { model } = options;
  let windowTokens = options.windowTokens;
  /** Messages from the one after the request up to here are in the record. */
  let cutEnd = 0;
  let steps = 0;
  let lines: RecordLine[] = [];
  let binding = '';
  let skill = '';
  /** The files whose text has left: what stands where in them, and whether the turn has changed them since. */
  const filesRead = new Map<string, { name: string; of: number; entries: Map<number, OutlineEntry>; changed: boolean }>();
  let fileMap = '';
  let thought = '';
  let stampedAt = 0;
  /** Messages that go out shortened, by their place in the transcript (it only grows at its end). */
  const replaced = new Map<number, KeeperMessage>();
  let dropEarlier = false;
  let fixedTokens = 0;
  const sizes = new WeakMap<object, PromptSize>();
  const sizeOf = (m: KeeperMessage): PromptSize => {
    let s = sizes.get(m);
    if (!s) { s = messageSize(m, options.countThinking); sizes.set(m, s); }
    return s;
  };

  const recordText = (): string => (lines.length ? `${RECORD_OPEN}\n${lines.map((l) => l.text).join('\n')}\n${thought}${fileMap}${skill}${binding}${RECORD_CLOSE}` : binding ? `[From Pandesh Core: earlier messages are shortened.]\n${binding}`.trim() : '');

  /** The transcript as it goes out: the system messages, earlier prose, the request with the record, the steps still open. */
  const assemble = <T extends KeeperMessage>(messages: T[], request: number): T[] => {
    if (!cutEnd && !replaced.size && !dropEarlier) return messages;
    const out: T[] = [];
    messages.forEach((m, i) => {
      const current = (replaced.get(i) as T | undefined) ?? m;
      if (m.role === 'system') { out.push(m); return; }
      if (i < request && dropEarlier) return;
      if (i === request) {
        const text = recordText();
        out.push(text ? { ...current, content: [...partsOf(current.content), { type: 'text', text }], timestamp: stampedAt } : current);
        return;
      }
      if (i > request && i < cutEnd) return;
      out.push(current);
    });
    return out;
  };

  /** Moves the messages of finished steps into the record. */
  const fold = (messages: KeeperMessage[], from: number, to: number, roomChars: number): void => {
    const calls = messages.slice(from, to).reduce((n, m) => n + (m.role === 'toolResult' ? 1 : 0), 0);
    // Few steps are told in more words than many: a small file that was read stays readable.
    const perResult = Math.min(500, Math.max(140, Math.floor(roomChars / Math.max(1, calls)) - 120));
    const results = new Map<string, KeeperMessage>();
    for (let i = from; i < to; i += 1) if (messages[i].role === 'toolResult') results.set(String(messages[i].toolCallId ?? ''), messages[i]);
    for (let i = from; i < to; i += 1) {
      const m = messages[i];
      if (m.role === 'user') {
        const said = textOf(m.content).trim();
        // The user's own words during the work stay whole; Core's own prompts to the model only need their gist.
        lines.push({ text: /^\[(?:Added by the user while|Written by the user while|CORRECTION from the user)/.test(said) ? `- ${said}` : `- Pandesh asked: ${oneLine(said, 200)}` });
        continue;
      }
      if (m.role !== 'assistant') continue;
      const calls = partsOf(m.content).filter((p) => p.type === 'toolCall');
      const said = textOf(m.content).trim();
      if (said.length > 20) lines.push({ text: `- You wrote: ${oneLine(said, calls.length ? 200 : 400)}` });
      for (const c of calls) {
        steps += 1;
        const result = results.get(String(c.id ?? ''));
        const { text, target } = callInShort(String(c.name ?? 'tool'), c.arguments);
        const id = shortId(options.recordOf?.(String(c.id ?? '')));
        lines.push({ text: `${steps}. ${text} → ${result ? outcomeInShort(textOf(result.content), result.isError === true, perResult) : 'no result'}${id ? ` [${id}]` : ''}`, tool: String(c.name ?? 'tool'), targets: target ? [target] : [], failed: result?.isError === true });
      }
    }
  };

  /** What stands where in the files whose text leaves with these steps, and the last longer thought of the model. */
  const remember = (messages: KeeperMessage[], from: number, to: number, maxChars: number): void => {
    const paths = new Map<string, string>(); const writtenLater = new Set<string>();
    for (let i = from; i < messages.length; i += 1) {
      const m = messages[i];
      if (m.role === 'assistant') for (const p of partsOf(m.content)) {
        if (i < to && p.type === 'thinking' && (p.thinking?.trim().length ?? 0) > 400) thought = `YOUR THOUGHTS AT THAT TIME (your own, not checked):\n${p.thinking!.trim().slice(-THOUGHT_CHARS)}\n`;
        if (p.type !== 'toolCall') continue;
        const file = (p.arguments as { filePath?: unknown; path?: unknown } | undefined)?.filePath ?? (p.arguments as { path?: unknown } | undefined)?.path;
        if (typeof file !== 'string') continue;
        if (p.name === 'read_file') paths.set(String(p.id ?? ''), file); else if (/^(?:write_file|edit_file|append_file)$/.test(String(p.name))) writtenLater.add(fileKey(file));
      }
      if (m.role !== 'toolResult' || m.isError || i >= to || !paths.has(String(m.toolCallId ?? ''))) continue;
      const page = readPage(textOf(m.content));
      if (!page || page.of < MAP_FROM_LINES) continue;
      const key = fileKey(page.path); const known = filesRead.get(key);
      const entries = new Map([...(known && known.of === page.of ? known.entries : [])].filter(([line]) => line < page.from || line > page.to));
      for (const e of outlineOf(page.lines)) entries.set(e.line, e);
      filesRead.delete(key); // the one read last goes to the end
      filesRead.set(key, { name: paths.get(String(m.toolCallId))!, of: page.of, entries, changed: false });
    }
    for (const [key, f] of filesRead) if ([...writtenLater].some((w) => key.endsWith(w) || w.endsWith(key))) f.changed = true;
    const shown = mapLines([...filesRead.values()].map((f) => ({ name: f.name, of: f.of, entries: [...f.entries.values()].sort((a, b) => a.line - b.line), note: f.changed ? 'you changed it since, so lines have moved: find the place with search_content' : undefined })), maxChars);
    fileMap = shown.length ? `WHAT STANDS WHERE in files you read (line and name; their text is no longer here):
${shown.join('\n')}
${IN_PARTS}
` : '';
  };

  /** A record that has itself grown long keeps its newer half line by line; the older half becomes one line per tool. */
  const shortenRecord = (maxChars: number): void => {
    while (lines.length > 8 && lines.reduce((n, l) => n + l.text.length + 1, 0) > maxChars) {
      const older = lines.slice(0, Math.ceil(lines.length / 2));
      const newer = lines.slice(older.length);
      const byTool = new Map<string, { ok: string[]; failed: number }>();
      const kept: RecordLine[] = [];
      for (const l of older) {
        if (!l.tool) { if (!/^- (?:You wrote|Pandesh asked):/.test(l.text)) kept.push(l); continue; }
        const entry = byTool.get(l.tool) ?? { ok: [], failed: 0 };
        if (l.failed) entry.failed += 1; else entry.ok.push(...(l.targets ?? []));
        byTool.set(l.tool, entry);
      }
      const gathered = [...byTool].map(([tool, e]): RecordLine => {
        const names = [...new Set(e.ok)];
        let used = 0;
        for (let chars = 0; used < names.length && (chars += names[used].length + 2) <= 420;) used += 1;
        const shown = names.slice(0, used).join('; ');
        const left = names.length - used;
        return { text: `- Earlier, ${tool}: ${shown || 'done'}${left > 0 ? `; and ${left} more` : ''}${e.failed ? ` (${e.failed} failed)` : ''}`, tool, targets: names.slice(-60) };
      });
      if (gathered.length + kept.length >= older.length) break;
      lines = [...kept, ...gathered, ...newer];
    }
  };

  const shortProse = (m: KeeperMessage): KeeperMessage => {
    const text = textOf(m.content);
    return { ...m, content: [{ type: 'text', text: `${text.slice(0, 560)}\n[… ${text.length - 760} characters of this earlier message are left out …]\n${text.slice(-200)}` }, ...partsOf(m.content).filter((p) => p.type === 'toolCall')] };
  };

  return {
    hasRecord: () => lines.length > 0,

    resultRoomChars: () => Math.max(2_000, Math.floor((promptCeilingTokens(windowTokens) - fixedTokens) * 0.5 * charsPerToken(model))),

    prepare(messages, { requestIndex, tools }) {
      const request = requestIndex >= 0 ? requestIndex : messages.map((m) => m.role).lastIndexOf('user');
      const toolSize = toolsSize(tools);
      const tokensOf = (list: KeeperMessage[]): number => sizeTokens(sizeSum([toolSize, ...list.map(sizeOf)]), model);
      const always = messages.filter((m, i) => m.role === 'system' || i === request);
      const bare = tokensOf(always);
      // The fixed part alone (a long text the user pasted) nearly fills the window: a larger one, once for the turn.
      if (bare > promptCeilingTokens(windowTokens) * 0.8) windowTokens = options.largerWindows?.find((w) => w > windowTokens && bare <= promptCeilingTokens(w) * 0.7) ?? windowTokens;
      const limitTokens = promptCeilingTokens(windowTokens);

      let out = assemble(messages, request);
      const tokensBefore = tokensOf(out);
      fixedTokens = tokensOf([...always, ...(dropEarlier ? [] : messages.slice(0, Math.max(0, request)).map((m, i) => replaced.get(i) ?? m).filter((m) => m.role !== 'system'))]);
      if (tokensBefore <= limitTokens) return { messages: out, tokens: tokensBefore, limitTokens, fits: true };

      const charsBefore = sizeSum(out.map(sizeOf)).chars;
      const room = Math.max(0, limitTokens - fixedTokens);
      const target = limitTokens - Math.floor(room * 0.5);
      stampedAt = Math.max(Date.now(), ...messages.map((m) => Number(m.timestamp) || 0)) + 1;
      const earlierWords: string[] = [];
      const bind = () => {
        const rules = standingRules([options.requestText ?? '', ...earlierWords]);
        const open = options.openSteps?.() ?? [];
        const fact = options.alsoTrue?.() ?? '';
        binding = `${fact ? `${fact}\n` : ''}${rules.length ? `STILL BINDING, in the user's own words:\n${rules.map((r) => `- ${r}`).join('\n')}\n` : ''}${open.length ? `OPEN STEPS of your plan: ${open.join('; ')}\n` : ''}`;
      };
      bind();
      const measure = (): number => { out = assemble(messages, request); return tokensOf(out); };

      // 1. Finished steps, oldest first, a block at a time: down to the target while two steps stay, further only when it must be.
      const starts: number[] = [];
      messages.forEach((m, i) => { if (m.role === 'assistant' && i > request && i >= cutEnd) starts.push(i); });
      const stepTokens = (from: number, to: number): number => sizeTokens(sizeSum(messages.slice(from, to).map((m, k) => sizeOf(replaced.get(from + k) ?? m))), model);
      const recordRoom = Math.min(8_000, Math.max(2_000, Math.floor(room * 0.3 * charsPerToken(model))));
      const opened = newestSkill(messages, request);
      const skillTokens = Math.min(SKILL_TOKENS, Math.floor(room * 0.15));
      const mapChars = Math.min(MAP_CHARS, Math.floor(room * 0.1 * charsPerToken(model)));
      let next = 0;
      let left = tokensBefore + Math.ceil((recordRoom * 0.7 + mapChars * 0.7) / charsPerToken(model)) + (opened ? skillTokens : 0);
      let from = cutEnd || request + 1;
      while (next < starts.length - 2 && left > target) { next += 1; left -= stepTokens(from, starts[next]); from = starts[next]; }
      const foldTo = (index: number): void => {
        if (index <= 0) return;
        remember(messages, cutEnd || request + 1, starts[index], mapChars);
        fold(messages, cutEnd || request + 1, starts[index], recordRoom);
        for (const k of [...replaced.keys()]) if (k > request && k < starts[index]) replaced.delete(k);
        cutEnd = starts[index];
        // Only once its step has left: before that the model still has the result itself.
        skill = opened && opened.at < cutEnd ? skillInView(opened, Math.floor(skillTokens * charsPerToken(model))) : '';
        shortenRecord(recordRoom);
      };
      foldTo(next);
      let tokens = measure();

      // 2. Long earlier messages of the conversation, all at once.
      if (tokens > limitTokens) {
        for (let i = 0; i < request; i += 1) {
          const m = messages[i];
          if ((m.role !== 'user' && m.role !== 'assistant') || replaced.has(i) || textOf(m.content).length <= OLD_PROSE_CHARS) continue;
          if (m.role === 'user') earlierWords.push(textOf(m.content));
          replaced.set(i, shortProse(m));
        }
        bind();
        tokens = measure();
      }
      const kept = () => messages.map((_, i) => i).slice(cutEnd || request + 1);
      // 3. Long texts inside the calls of the steps that stay: a written file is on the disk.
      if (tokens > limitTokens) {
        for (const i of kept()) if (messages[i].role === 'assistant') replaced.set(i, shortArguments(messages[i]));
        tokens = measure();
      }
      // 4. All steps but the last one.
      if (tokens > limitTokens && next < starts.length - 1) {
        starts.splice(0, next);
        foldTo(starts.length - 1);
        tokens = measure();
      }
      // 5. The earlier conversation leaves, the limits the user set in it stay.
      if (tokens > limitTokens && request > 0) {
        for (let i = 0; i < request; i += 1) if (messages[i].role === 'user') earlierWords.push(textOf(messages[i].content));
        dropEarlier = true;
        bind();
        tokens = measure();
      }
      // 6. The results of the last step itself, the largest first.
      if (tokens > limitTokens) {
        const results = kept().filter((i) => messages[i].role === 'toolResult');
        if (results.length) {
          const others = tokens - results.reduce((n, i) => n + sizeTokens(sizeOf(messages[i]), model), 0);
          let cap = fairShare(results.map((i) => sizeTokens(sizeOf(messages[i]), model)), Math.max(0, limitTokens - others));
          for (let round = 0; round < 6 && tokens > limitTokens; round += 1) {
            for (const i of results) {
              const size = sizeOf(messages[i]);
              const own = sizeTokens(size, model);
              if (own <= cap) continue;
              const text = textOf(messages[i].content);
              const chars = Math.max(SMALLEST_RESULT_CHARS, Math.floor(text.length * (cap / own)) - 420);
              const id = shortId(options.recordOf?.(String(messages[i].toolCallId ?? '')));
              replaced.set(i, { ...messages[i], content: [{ type: 'text', text: boundToolResultText(text, chars, id).text }] });
            }
            tokens = measure();
            cap = Math.floor(cap * 0.8);
          }
        }
      }
      return {
        messages: out, tokens, limitTokens, fits: tokens <= limitTokens,
        compacted: { steps, inRecord: lines.length, tokensBefore, charsBefore, charsAfter: sizeSum(out.map(sizeOf)).chars, windowTokens },
      };
    },
  };
}


/** The message with the long texts inside its calls shortened. */
function shortArguments(message: KeeperMessage): KeeperMessage {
  const short = (v: unknown): unknown => typeof v === 'string' && v.length > 700 ? `${v.slice(0, 300)}[… ${v.length - 400} characters are not shown here; the call ran with the whole text …]${v.slice(-100)}`
    : Array.isArray(v) ? v.map(short) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, short(x)])) : v;
  return { ...message, content: partsOf(message.content).map((p) => (p.type === 'toolCall' ? { ...p, arguments: short(p.arguments) } : p)) };
}
