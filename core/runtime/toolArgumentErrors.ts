/**
 * What pi-ai makes of a tool call's arguments, held to one rule: a call runs with what the model wrote, or not at all.
 * Pure; the engine calls it, and nothing here runs a tool.
 *
 * pi-ai refuses a call in two forms: `Validation failed for tool "x":` (the arguments do not fit the schema) and, since
 * 1.3.0, `Invalid arguments for tool "x":` (they are not valid JSON). Since 1.5.0 it also converts more before it
 * checks: "a@x.com, b@y.com" becomes a list of one address, 3.5 becomes 3, "" becomes 0, and null becomes the text
 * "null". Those are guesses, so such a call is refused as it was before.
 */

const ARGUMENT_ERROR = /^(?:Validation failed|Invalid arguments) for tool "[^"\r\n]*":/;
const NOT_JSON = /^Invalid arguments for tool /;
const RECEIVED = '\n\nReceived arguments:\n';

/** pi-ai's result for a call whose arguments do not fit the schema or are not valid JSON. */
export const isArgumentError = (text: string): boolean => ARGUMENT_ERROR.test(String(text ?? '').trim());
/** The second form only: the call reached the transcript without its arguments. */
export const isNotJsonError = (text: string): boolean => NOT_JSON.test(String(text ?? '').trim());

/** The argument text a refused call was written with (`argumentsError` of pi-ai's tool call). */
export function refusedArgumentText(argumentsError: string): string {
  const at = argumentsError.indexOf(RECEIVED);
  return at < 0 ? '' : argumentsError.slice(at + RECEIVED.length);
}

const kind = (value: unknown): string => (value === null ? 'null' : Array.isArray(value) ? 'a list' : typeof value === 'object' ? 'an object' : typeof value === 'string' ? 'text' : `a ${typeof value}`);

function guesses(sent: unknown, used: unknown, at: string, found: string[]): void {
  const where = at || 'root';
  if (Array.isArray(used)) {
    if (!Array.isArray(sent)) found.push(`${where}: expected a list, got ${kind(sent)}`);
    else sent.forEach((item, i) => guesses(item, used[i], at ? `${at}.${i}` : String(i), found));
  } else if (sent === null) {
    if (typeof used === 'string') found.push(`${where}: expected text, got null`);
  } else if (typeof used === 'number' && (typeof sent === 'string' || typeof sent === 'number')) {
    if (typeof sent === 'string' && !sent.trim()) found.push(`${where}: expected a number, got empty text`);
    else if (Number(sent) !== used) found.push(`${where}: expected a whole number, got ${String(sent).slice(0, 40)}`);
  } else if (used && typeof used === 'object' && sent && typeof sent === 'object') {
    for (const [key, value] of Object.entries(sent)) {
      // A key that is gone was an optional parameter given as null: left out, as meant.
      if (Object.prototype.hasOwnProperty.call(used, key)) guesses(value, (used as Record<string, unknown>)[key], at ? `${at}.${key}` : key, found);
    }
  }
}

/** The refusal for a call whose converted arguments (`used`) say something the model did not write (`sent`), or null. */
export function guessedArguments(toolName: string, sent: unknown, used: unknown): string | null {
  const found: string[] = [];
  guesses(sent, used, '', found);
  return found.length ? `Validation failed for tool "${toolName}":\n${found.slice(0, 10).map((line) => `  - ${line}`).join('\n')}` : null;
}

const HEAD = 700;
const EDGE = 200;

/**
 * An argument error for the model's window. pi-ai repeats all arguments, so a failed write of a long file came back in
 * full. After a schema error the model still has its own call in front of it, so nothing is repeated. A call that was
 * not JSON stands in its history without arguments, so it is shown both ends of what it wrote.
 */
export function shortArgumentError(text: string): string {
  if (!isArgumentError(text)) return text;
  const at = text.indexOf(RECEIVED);
  const head = (at < 0 ? text : text.slice(0, at)).slice(0, HEAD);
  if (!isNotJsonError(text)) return head;
  const raw = refusedArgumentText(text);
  const shown = raw.length <= EDGE * 2 ? raw : `${raw.slice(0, EDGE)}\n[… ${raw.length - EDGE * 2} characters left out …]\n${raw.slice(-EDGE)}`;
  return `${head}\nNothing was run. Send the whole call again as valid JSON: inside a text write \\" for a quote and \\n for a new line.${shown ? `\nYou wrote:\n${shown}` : ''}`;
}
