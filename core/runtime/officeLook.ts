/**
 * A question about an Office file is reading, not work. Live 2026-12-22: asked "which region sold best in sales.xlsx?", Auto's
 * model called office_app_edit, sometimes with made-up operations and once with an edit of the file itself.
 */
import type { TurnToolCall } from './turnOutcome';

const ASKS_CHANGE = /(?<![a-zäöüß])(?:chang|correct|fix|add|append|updat|set|insert|remov|delet|renam|replac|edit|modif|writ|sav|creat|mak|fill|format|sort|mov|put|enter|cop|convert|clear|highlight|änder|korrigier|füg|ersetz|lösch|speicher|erstell|schreib|trag|setz)/i;
const ASKS = /^\s*(?:(?:please|bitte|hey|hi|ok(?:ay)?)[,\s]+)?(?:which|what|who|whose|when|where|why|how|is|are|was|were|does|do|did|has|have|summari[sz]e|sum\s+up|explain|describe|tell\s+me|welche|was|wer|wann|wo|warum|wie|ist|sind|fass|erklär|beschreib)/i;
const nameOf = (p: unknown) => String(p ?? '').trim().replace(/^"|"$/g, '').replace(/^.*[\\/]/, '').toLowerCase();
const isError = (result: unknown) => Boolean((result as { isError?: boolean } | undefined)?.isError);
const textOf = (result: unknown): string => {
  if (typeof result === 'string') return result;
  const content = (result as { content?: Array<{ text?: unknown }> } | undefined)?.content;
  return Array.isArray(content) ? content.map((c) => String(c?.text ?? '')).join('\n') : '';
};
/** The words without file names and paths: "add5.xlsx" asks for nothing. */
const words = (request: string) => String(request ?? '').replace(/["'“][^"'“”]*\.\w{3,4}["'”]/g, ' ').replace(/[a-z]:[\\/][^\s"']*|\S+\.\w{3,4}\b/gi, ' ');

/** A question about a file Core reads itself, with no word about changing it, opening it or the app. */
export function asksAboutOfficeFile(request: string): boolean {
  return ASKS.test(request) && /\.(?:xlsx|xlsm|docx)\b/i.test(request) && !ASKS_CHANGE.test(words(request)) && !/\b(?:open|show|excel|word|powerpoint|zeig|öffne)|\b(?:in(?:to)?|as|to|als)\s+(?:an?\s+|eine?\s+)?(?:new\s+)?(?:[a-z]+\s+)?(?:document|presentation|slides?|deck|spreadsheet|workbook|report|pdf|dokument|präsentation|tabelle)\b/i.test(words(request));
}

const REDIRECT = 'this is a question about the file, so nothing is changed';
/** Operations sent for a plain question about that file: the model is pointed to read_file instead of a card being shown. */
export function officeQuestionRedirect(args: Record<string, unknown>, request: string): string | null {
  const file = nameOf(args.source);
  if (!file || !Array.isArray(args.operations) || !args.operations.length) return null;
  if (!ASKS.test(request) || ASKS_CHANGE.test(words(request)) || !request.toLowerCase().includes(file)) return null;
  return `NOT DONE (redirected by Pandesh Core): ${REDIRECT}. Call read_file with filePath "${String(args.source).trim()}" and answer from what it holds.`;
}

/** office_app_edit calls that only looked, or were turned into a look; never one that a request for a change depended on. */
export function officeLook(call: TurnToolCall, calls: readonly TurnToolCall[], request: string): boolean {
  if (call.tool !== 'office_app_edit') return false;
  const text = textOf(call.result);
  // How documentToolsCapability answers a look at a file, and the redirect above.
  if (/^Read [^\n]+ from disk; nothing was changed, and no Office app was started\./.test(text) || text.includes(REDIRECT)) return true;
  const args = (call.args ?? {}) as { source?: unknown; output?: unknown; replace_source?: unknown };
  if (ASKS_CHANGE.test(words(request)) || args.output || args.replace_source || !nameOf(args.source)) return false;
  return calls.slice(calls.indexOf(call) + 1).some((c) => c.tool === 'read_file' && c.status === 'completed' && !isError(c.result)
    && nameOf((c.args as { filePath?: unknown; path?: unknown } | undefined)?.filePath ?? (c.args as { path?: unknown } | undefined)?.path) === nameOf(args.source));
}

/**
 * The reply only says that the file asked about has a password, as Core found: a true answer with nothing left to observe. It was
 * marked "must not be trusted" and handed to a second, slow model. A reply that also gives figures is still checked.
 */
export function onlySaysProtected(reply: string, calls: readonly TurnToolCall[], request: string): boolean {
  if (!/password|passwort|kennwort/i.test(reply) || /\d/.test(words(reply).replace(/`[^`]*`/g, ' '))) return false;
  return calls.some((c) => /is protected with a password/i.test(textOf(c.result)) && Object.values((c.args ?? {}) as Record<string, unknown>).some((v) => typeof v === 'string' && nameOf(v) && request.toLowerCase().includes(nameOf(v))));
}
