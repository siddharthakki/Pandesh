/**
 * A tool call whose arguments nobody could read never ends a turn. Ollama ends the whole answer with an error for it ("invalid
 * arguments in call to tool ..."), llama.cpp behind llama-swap answers with an error of its own or passes the broken text on, and
 * the agent library makes the best of broken text and would run the call with half of what was meant. Here all of them become the
 * same thing: that one call, marked as unreadable, which the tool pipeline answers with a refusal the model can act on.
 */

/** Stands in the arguments of a call that could not be read; its value says why. Never reaches a tool. */
export const UNREADABLE = '__unreadable_arguments';
/** The name of a call when not even the tool can be told. */
export const UNNAMED_CALL = 'unreadable_tool_call';

export const unreadableArguments = (why: string): Record<string, unknown> => ({ [UNREADABLE]: why.replace(/\s+/g, ' ').trim().slice(0, 300) || 'the arguments are not valid JSON' });

/** Takes the mark out of the arguments and returns why they could not be read; null for any other call. */
export function takeUnreadable(args: unknown): string | null {
  if (!args || typeof args !== 'object' || !(UNREADABLE in args)) return null;
  const why = String((args as Record<string, unknown>)[UNREADABLE]);
  delete (args as Record<string, unknown>)[UNREADABLE];
  return why;
}

/** Control characters written raw inside a JSON text, escaped. */
function escapedControls(text: string): string {
  let out = ''; let inside = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inside && ch === '\\') { out += ch + (text[i + 1] ?? ''); i += 1; continue; }
    if (ch === '"') inside = !inside;
    out += inside && ch < ' ' ? `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}` : ch;
  }
  return out;
}

/** Arguments sent as text: the object, or the mark. Only slips that lose nothing are put right (raw line breaks, a comma too many). */
export function readArguments(text: string): Record<string, unknown> {
  if (!text.trim()) return {};
  const escaped = escapedControls(text);
  let why = 'the arguments are not a JSON object';
  for (const form of [text, escaped, escaped.replace(/,(\s*[}\]])/g, (m, end: string, at: number) => (insideText(escaped, at) ? m : end))]) {
    try {
      const value = JSON.parse(form) as unknown;
      if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
      if (typeof value === 'string') return readArguments(value);
    } catch (e) { why = e instanceof Error ? e.message : String(e); }
  }
  return unreadableArguments(why);
}
function insideText(text: string, at: number): boolean {
  let inside = false;
  for (let i = 0; i < at; i += 1) { if (inside && text[i] === '\\') i += 1; else if (text[i] === '"') inside = !inside; }
  return inside;
}

/** The engine's error for a call it could not read: which tool, and why. Null for any other error. */
export function rejectedCall(error: string): { tool: string | null; why: string } | null {
  const text = error.replace(/\\"/g, '"');
  const named = /invalid arguments in call to tool "([^"]+)":?\s*([\s\S]*)/i.exec(text);
  if (named) return { tool: named[1], why: named[2] || text };
  const other = /(?:failed to parse|error parsing|could not parse|invalid|malformed)[^.\n]{0,40}\btool[ _-]?calls?\b[\s\S]*/i.exec(text) ?? /\btool[ _-]?calls?\b[^.\n]{0,40}(?:failed to parse|is not valid|parse error)[\s\S]*/i.exec(text)
    ?? /failed to parse input at pos \d+[\s\S]*/i.exec(text);
  if (!other) return null;
  const tool = /(?:tool|function)(?: call)?(?: to)?(?: named)?:?\s+["'`]([\w.-]+)["'`]/i.exec(text) ?? /"name"\s*:\s*"([\w.-]+)"/.exec(text);
  return { tool: tool?.[1] ?? null, why: other[0] };
}

interface Block { type?: string; id?: string; name?: string; arguments?: unknown }
/**
 * One finished answer of the model: a call the engine rejected, or whose text (`raw`, by its place in the answer) is broken, becomes
 * a marked call, and the turn goes on. Changes the message in place; returns the tools concerned.
 */
export function keepUnreadableCalls(message: unknown, raw: ReadonlyMap<number, string>): string[] {
  const m = message as { role?: string; content?: Block[]; stopReason?: string; errorMessage?: string } | null;
  if (!m || !Array.isArray(m.content)) return [];
  const marked: string[] = [];
  const failed = m.stopReason === 'error';
  const rejected = failed ? rejectedCall(String(m.errorMessage ?? '')) : null;
  if (failed && !rejected) return [];
  // An answer cut off at its length limit is told to the model by the library.
  if (m.stopReason === 'length' || m.stopReason === 'aborted') return [];
  const complete: Block[] = []; let begun: string | null = null;
  m.content.forEach((block, i) => {
    if (block?.type !== 'toolCall' || !raw.has(i)) { complete.push(block); return; }
    const read = readArguments(raw.get(i)!);
    if (rejected && UNREADABLE in read) { begun = String(block.name ?? '') || null; return; } // the one it broke off in
    if (UNREADABLE in read || JSON.stringify(read) !== JSON.stringify(block.arguments ?? {})) { block.arguments = read; if (UNREADABLE in read) marked.push(String(block.name)); }
    complete.push(block);
  });
  if (rejected) {
    const name = rejected.tool ?? begun ?? UNNAMED_CALL;
    m.content = [...complete, { type: 'toolCall', id: `unreadable_${Date.now().toString(36)}_${complete.length}`, name, arguments: unreadableArguments(rejected.why) }];
    m.stopReason = 'toolUse';
    delete m.errorMessage;
    marked.push(name);
  }
  return marked;
}
