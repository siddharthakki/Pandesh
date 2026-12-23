/**
 * Small slips in a tool call are put right before anything judges the call.
 *
 * A local model that writes `Read-File`, `functions.read_file` or `read_file_tool` means `read_file`; one that sends
 * `"[\"a\",\"b\"]"` where a list is wanted means the list. Until now such a call ended as "Tool x not found" or as a
 * validation failure and the model had to try again (or gave up). This module is pure: it reads a call and the tools
 * offered in this turn and returns the call as it should have been written, or leaves it alone.
 *
 * Rules, in the order they matter:
 *  - A repair happens BEFORE every gate (schema validation, approval, scope, egress, duplicate and plan checks) and
 *    produces an ordinary call. Nothing here runs a tool, approves anything or skips a check.
 *  - A name is repaired only to a tool that is OFFERED in this turn, and only when exactly one offered tool matches.
 *  - Name matching is a fixed normalisation (case, `-` `_` space `.`, a leading `functions.` / `tools.` /
 *    `default_api:`, a trailing `_tool`). There is no edit-distance guess: `delete_x` never becomes `create_x`.
 *    (The closest-names list in the "not found" message does use likeness, but it only informs the model.)
 *  - An argument is changed only where the schema leaves no doubt and no information is lost: JSON text where an
 *    object or array is wanted, one value where a list of that kind is wanted, "True"/"FALSE" where a boolean is
 *    wanted. Null and {} for an optional field that takes neither are left out; a field that is missing and stands under a
 *    name the tool does not know is taken as that field (toolShapes.ts). Nothing with content is dropped or invented.
 *    ("5" -> 5 and "true" -> true are already done by the agent library's own validation and are not repeated here.)
 */

import { takeMisnamedFields } from './toolShapes';
import { keepUnreadableCalls } from './unreadableCall';

export type ToolNameRepairKind = 'case_or_separator' | 'prefix_removed' | 'suffix_removed';
export type ToolArgumentRepairKind = 'arguments_text_parsed' | 'json_text_parsed' | 'single_value_wrapped' | 'boolean_text' | 'parameter_renamed'
  | 'choice_spelling' | 'lines_to_list' | 'text_unwrapped' | 'path_moved' | 'number_text' | 'left_out' | 'field_renamed';

const fold = (name: string): string => name.toLowerCase().replace(/[-_.\s]+/g, '');
const stripPrefix = (name: string): string => name.replace(/^(?:functions|tools|default_api)\s*[.:]\s*/i, '');
const stripSuffix = (name: string): string => name.replace(/[-_]tool$/i, '');

/**
 * The offered tool a written name stands for, or null. An exact name is never a repair (the caller handles it), and a
 * written name that fits two offered tools fits none.
 */
export function repairToolName(written: string, offered: Iterable<string>): { name: string; kind: ToolNameRepairKind } | null {
  const raw = String(written ?? '').trim();
  if (!raw || raw.length > 200) return null;
  const offeredNames = [...new Set(offered)];
  if (offeredNames.includes(String(written))) return null;
  const noPrefix = stripPrefix(raw);
  const forms: Array<[string, ToolNameRepairKind]> = [
    [fold(raw), 'case_or_separator'],
    [fold(noPrefix), 'prefix_removed'],
    [fold(stripSuffix(raw)), 'suffix_removed'],
    [fold(stripSuffix(noPrefix)), 'suffix_removed'],
  ];
  const matches = new Map<string, ToolNameRepairKind>();
  for (const [form, kind] of forms) {
    if (!form) continue;
    for (const name of offeredNames) if (fold(name) === form && !matches.has(name)) matches.set(name, kind);
  }
  if (matches.size !== 1) return null;
  const [[name, kind]] = [...matches];
  return { name, kind };
}

function editDistance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length];
}

const words = (name: string): string[] => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** Offered tools that look like the written name, best first. For the message to the model only: never used to run a tool. */
export function closestToolNames(written: string, offered: Iterable<string>, limit = 4): string[] {
  const raw = stripSuffix(stripPrefix(String(written ?? '').trim())).slice(0, 200);
  const want = fold(raw);
  const wantWords = new Set(words(raw));
  if (!want) return [];
  const scored: Array<{ name: string; score: number }> = [];
  for (const name of new Set(offered)) {
    const have = fold(name);
    let score = words(name).filter((w) => wantWords.has(w)).length * 3;
    if (have.includes(want) || want.includes(have)) score += 2;
    if (editDistance(want, have, 2) <= 2) score += 2;
    if (score > 0) scored.push({ name, score });
  }
  return scored.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name)).slice(0, limit).map((s) => s.name);
}

/** The agent library's plain result for a call to a tool it does not have. */
const BARE_NOT_FOUND = /^Tool (\S+) not found$/;

/**
 * "Tool x not found" with what the model can do next: the closest offered tools (or the offered tools, when none is
 * close), and request_tools when it is offered. Returns null for any other text. Short on purpose.
 *
 * `callableByExactName`: tools that exist in this turn but are not offered, where the engine already runs a call that
 * uses the exact name (through every check). When the written name is a slip of exactly one of them, the hint gives
 * the exact name; the slipped call itself is still not run.
 */
export function unknownToolHint(resultText: string, offered: Iterable<string>, callableByExactName: Iterable<string> = []): string | null {
  const bare = BARE_NOT_FOUND.exec(String(resultText ?? '').trim());
  if (!bare) return null;
  const names = [...new Set(offered)];
  const exact = repairToolName(bare[1], callableByExactName);
  if (exact) return `Tool ${bare[1].slice(0, 80)} not found. The exact name is ${exact.name}.`;
  const close = closestToolNames(bare[1], names.filter((n) => n !== 'request_tools'));
  const shown = close.length ? `Closest tools offered now: ${close.join(', ')}.`
    : names.length ? `Tools offered now: ${names.slice(0, 12).join(', ')}${names.length > 12 ? `, and ${names.length - 12} more` : ''}.`
    : 'No tools are offered in this turn.';
  const more = names.includes('request_tools') ? ' If the tool you need is not offered, call request_tools to add its group.' : '';
  return `Tool ${bare[1].slice(0, 80)} not found. ${shown}${more} Use an exact name.`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------------------------------------------------

interface SchemaNode {
  $ref?: unknown;
  $defs?: unknown;
  definitions?: unknown;
  required?: unknown;
  additionalProperties?: unknown;
  type?: unknown;
  properties?: Record<string, SchemaNode>;
  items?: unknown;
  anyOf?: unknown;
  oneOf?: unknown;
  allOf?: unknown;
  enum?: unknown;
  const?: unknown;
}

/** The one plain type a schema node asks for; null for unions, references and anything else that leaves a choice. */
function plainType(schema: SchemaNode | undefined): string | null {
  if (!schema || typeof schema !== 'object') return null;
  if (schema.anyOf || schema.oneOf || schema.allOf || schema.enum || 'const' in schema) return null;
  return typeof schema.type === 'string' ? schema.type : null;
}

function isType(type: string, value: unknown): boolean {
  switch (type) {
    case 'string': return typeof value === 'string';
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    case 'integer': return typeof value === 'number' && Number.isInteger(value);
    case 'boolean': return typeof value === 'boolean';
    case 'array': return Array.isArray(value);
    case 'object': return !!value && typeof value === 'object' && !Array.isArray(value);
    default: return false;
  }
}

/** Removes a `,` that stands directly before a closing `}` or `]`, outside strings. Nothing else. */
function withoutTrailingCommas(text: string): string {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      out += ch;
      if (ch === '\\' && i + 1 < text.length) { out += text[i + 1]; i += 1; } else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; out += ch; continue; }
    if (ch === ',') {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) j += 1;
      if (text[j] === '}' || text[j] === ']') continue;
    }
    out += ch;
  }
  return out;
}

/**
 * JSON text read as the object or array it spells, or undefined. Tolerates exactly: one markdown code fence around it
 * and a trailing comma before a closing bracket. Text that is not an object or array is never read as one.
 */
export function readJsonContainerText(text: string, want: 'object' | 'array'): unknown {
  if (text.length > 200_000) return undefined;
  const body = text.trim().replace(/^```(?:json|JSON)?[ \t]*\r?\n?/, '').replace(/\r?\n?[ \t]*```$/, '').trim();
  if (!body.startsWith(want === 'object' ? '{' : '[')) return undefined;
  for (const candidate of [body, withoutTrailingCommas(body)]) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (isType(want, parsed)) return parsed;
    } catch { /* next candidate */ }
  }
  return undefined;
}

const MAX_DEPTH = 8;

/** One of the schema's fixed choices written in another case or with other separators ("Word", "bar chart"), when exactly one fits. */
function choiceOf(schema: SchemaNode | undefined, value: unknown): string | null {
  const choices = Array.isArray(schema?.enum) ? schema!.enum.filter((c): c is string => typeof c === 'string') : [];
  if (typeof value !== 'string' || !choices.length || choices.includes(value)) return null;
  const fits = choices.filter((c) => fold(c) === fold(value));
  return fits.length === 1 ? fits[0] : null;
}

/** A list of texts written as one text with a line for each entry: the entries without their bullets or numbers. */
function linesAsList(text: string): string[] | null {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length < 2 || text.trim().startsWith('[')) return null;
  const marked = lines.every((l) => /^(?:[-*•]|\d{1,3}[.)])\s+\S/.test(l));
  return marked ? lines.map((l) => l.replace(/^(?:[-*•]|\d{1,3}[.)])\s+/, '')) : null;
}

/** `root` holds the definitions a "$ref" names; `ref`: below one, where the library's own reading of "20" as 20 does not reach. */
interface SchemaPlace { root: SchemaNode | undefined; ref: boolean }
const isNull = (s: unknown): boolean => (s as SchemaNode | undefined)?.type === 'null';
/**
 * The one form a node asks for: a local "$ref" followed, "this or null" read as this. A node that leaves a choice stays as it is.
 * The cases are those of OpenCode's tool-input-repair (MIT); nothing is dropped here that has content.
 */
function oneForm(schema: SchemaNode | undefined, at: SchemaPlace): { schema: SchemaNode | undefined; at: SchemaPlace } {
  let node = schema; let ref = at.ref;
  for (let i = 0; node && i < MAX_DEPTH; i++) {
    const named = typeof node.$ref === 'string' ? /^#\/(\$defs|definitions)\/([^/]+)$/.exec(node.$ref) : null;
    if (named) {
      const defs = at.root?.[named[1] as '$defs' | 'definitions'] as Record<string, SchemaNode> | undefined;
      const name = named[2].replace(/~1/g, '/').replace(/~0/g, '~');
      node = defs && Object.prototype.hasOwnProperty.call(defs, name) ? defs[name] : undefined; ref = true; continue;
    }
    if (Array.isArray(node.type)) {
      const types = node.type.filter((t) => t !== 'null');
      if (types.length !== 1 || types.length === node.type.length) break;
      node = { ...node, type: types[0] }; continue;
    }
    const choice = node.type === undefined && !(node.anyOf && node.oneOf) ? node.anyOf ?? node.oneOf : null;
    const real = Array.isArray(choice) ? choice.filter((s) => !isNull(s)) : [];
    if (real.length !== 1 || real.length === (choice as unknown[]).length) break;
    node = real[0] as SchemaNode;
  }
  return { schema: node, at: ref === at.ref ? at : { ...at, ref } };
}
/** {} for an optional field that takes no object, or null below a "$ref" (elsewhere the library does it): the model's way of leaving it out. */
const leftOut = (field: SchemaNode, value: unknown, ref: boolean): boolean => {
  const type = plainType(field);
  return type !== null && type !== 'null' && !('nullable' in field) && ((value === null && ref) || (type !== 'object' && isType('object', value) && Object.keys(value as object).length === 0));
};

function repairValue(given: SchemaNode | undefined, value: unknown, kinds: ToolArgumentRepairKind[], depth: number, from: SchemaPlace): unknown {
  const { schema, at } = oneForm(given, from);
  const choice = choiceOf(schema, value);
  if (choice) { kinds.push('choice_spelling'); return choice; }
  const type = plainType(schema);
  if (!type || depth > MAX_DEPTH || value === null || value === undefined) return value;
  let next: unknown = value;
  if ((type === 'object' || type === 'array') && typeof next === 'string') {
    const parsed = readJsonContainerText(next, type);
    if (parsed !== undefined) { next = parsed; kinds.push('json_text_parsed'); }
  }
  // {"text": "Passport"} where a text is wanted: an object that holds one text and nothing else.
  if (type === 'string' && isType('object', next)) {
    const held = Object.values(next as object);
    if (held.length === 1 && typeof held[0] === 'string') { kinds.push('text_unwrapped'); return held[0]; }
  }
  if (type === 'array' && !Array.isArray(next)) {
    const itemType = plainType(schema!.items as SchemaNode | undefined);
    const lines = itemType === 'string' && typeof next === 'string' ? linesAsList(next) : null;
    if (lines) { kinds.push('lines_to_list'); return lines; }
    // One value of the kind the list holds. Text counts as one value only when it is one token: text with a space, a
    // comma or a semicolon may be several values run together ("npm test -- --run", "a@x.com, b@y.com"), and text that
    // begins like a list is a broken list. Those are left alone, and validation says what is wrong, as before.
    const oneToken = typeof next !== 'string' || (next !== '' && !/[\s,;]/.test(next) && !next.startsWith('['));
    if (itemType && itemType !== 'array' && isType(itemType, next) && oneToken) {
      next = [next];
      kinds.push('single_value_wrapped');
    }
  }
  if (type === 'boolean' && typeof next === 'string' && next !== 'true' && next !== 'false') {
    const word = next.trim().toLowerCase();
    if (word === 'true' || word === 'false') { next = word === 'true'; kinds.push('boolean_text'); }
  }
  if (at.ref && (type === 'number' || type === 'integer') && typeof next === 'string' && next.trim() && isType(type, Number(next))) { next = Number(next); kinds.push('number_text'); }
  if (at.ref && type === 'boolean' && (next === 'true' || next === 'false')) { next = next === 'true'; kinds.push('boolean_text'); }
  const own = schema!.properties && typeof schema!.properties === 'object' ? schema!.properties : {};
  const others = schema!.additionalProperties && typeof schema!.additionalProperties === 'object' ? schema!.additionalProperties as SchemaNode : undefined;
  if (type === 'object' && isType('object', next)) {
    const obj = next as Record<string, unknown>;
    const required = Array.isArray(schema!.required) ? schema!.required : [];
    let copy: Record<string, unknown> | null = null;
    for (const key of Object.keys(obj)) {
      const child = Object.prototype.hasOwnProperty.call(own, key) ? own[key] : others;
      if (!child) continue;
      if (child !== others && !required.includes(key) && leftOut(child, obj[key], at.ref)) { copy ??= { ...obj }; delete copy[key]; kinds.push('left_out'); continue; }
      const repaired = repairValue(child, obj[key], kinds, depth + 1, at);
      if (repaired !== obj[key]) { copy ??= { ...obj }; copy[key] = repaired; }
    }
    if (copy) next = copy;
  }
  if (type === 'array' && Array.isArray(next) && schema!.items && typeof schema!.items === 'object' && !Array.isArray(schema!.items)) {
    let copy: unknown[] | null = null;
    for (let i = 0; i < next.length; i++) {
      const repaired = repairValue(schema!.items as SchemaNode, next[i], kinds, depth + 1, at);
      if (repaired !== next[i]) { copy ??= [...next]; copy[i] = repaired; }
    }
    if (copy) next = copy;
  }
  return next;
}

/**
 * The arguments as the schema plainly wants them. Returns the SAME object when nothing was repaired; never mutates.
 * `kinds` lists what was done (one entry per repair), for the audit event.
 */
export function repairToolArguments(parameters: unknown, args: unknown): { args: unknown; kinds: ToolArgumentRepairKind[] } {
  const kinds: ToolArgumentRepairKind[] = [];
  let value = args;
  // The whole arguments value arrived as JSON text (encoded twice).
  if (typeof value === 'string') {
    const parsed = readJsonContainerText(value, 'object');
    if (parsed === undefined) return { args, kinds };
    value = parsed;
    kinds.push('arguments_text_parsed');
  }
  const schema = parameters && typeof parameters === 'object' ? parameters as SchemaNode : undefined;
  const rooted: SchemaNode | undefined = schema && (schema.type === 'object' || (schema.type === undefined && schema.properties)) && !schema.anyOf && !schema.oneOf && !schema.allOf
    ? { type: 'object', properties: schema.properties, required: schema.required, additionalProperties: schema.additionalProperties }
    : undefined;
  return { args: repairValue(rooted, value, kinds, 0, { root: schema, ref: false }), kinds };
}

// ---------------------------------------------------------------------------------------------------------------------
// Parameter names
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Names that mean the same thing, by a fixed list (folded: lower case, no - _ . or space). A key is only ever renamed
 * inside one group, or when the two names are the same after folding (file_path / filePath).
 */
const SAME_MEANING: ReadonlyArray<ReadonlySet<string>> = [
  new Set(['file', 'path', 'filename', 'filepath']),
  new Set(['dir', 'directory', 'folder', 'dirpath', 'directorypath', 'folderpath', 'path']),
  new Set(['cmd', 'command']),
  // `pattern` is deliberately not here: a glob or regular expression is not a search phrase (find_files, search_files).
  new Set(['query', 'q', 'search']),
  new Set(['text', 'contents', 'body', 'content']),
];
/** A parameter with one of these words says WHICH of two things it is: a mix-up changes what is done. Never renamed by meaning. */
const DIRECTION_WORDS = new Set(['source', 'src', 'destination', 'dest', 'dst', 'from', 'to', 'old', 'new', 'find', 'replace', 'replacement', 'target', 'original', 'before', 'after', 'input', 'output']);
const directional = (name: string): boolean => words(name).some((w) => DIRECTION_WORDS.has(w));

const FOLDER_WORDS = new Set(['dir', 'directory', 'folder', 'dirpath', 'directorypath', 'folderpath']);
const FILE_WORDS = new Set(['file', 'filename', 'filepath']);
const SAYS_FOLDER = /\b(?:folder|director(?:y|ies)|dir)\b/i;
const SAYS_FILE = /\b(?:file|document|image|picture|page|video|audio)s?\b/i;

/**
 * `context`: the tool's name and the declared parameter's own description. A bare `path` says nothing about what it
 * points at, so a folder word becomes `path` only where that context says folder or directory (and a file word only
 * where it does not say folder without saying file): a folder is never taken for a file.
 */
function sameParameter(written: string, declared: string, context = ''): boolean {
  const a = fold(written);
  const b = fold(declared);
  if (!a || !b) return false;
  if (a === b) return true;
  if (directional(written) || directional(declared)) return false;
  if (b === 'path') {
    const about = context.replace(/[_-]+/g, ' ');
    if (FOLDER_WORDS.has(a) && !SAYS_FOLDER.test(about)) return false;
    if (FILE_WORDS.has(a) && SAYS_FOLDER.test(about) && !SAYS_FILE.test(about)) return false;
  }
  return SAME_MEANING.some((group) => group.has(a) && group.has(b));
}

const FULL_PATH = /^(?:[A-Za-z]:[\\/]|\\\\)[^\r\n"<>|?*]+$/;
const pathParameter = (name: string, node: SchemaNode | undefined): boolean => plainType(node) === 'string' && words(name).some((w) => ['path', 'file', 'filename', 'filepath', 'folder', 'dir', 'directory'].includes(w));
/**
 * A full path in the wrong field: the one path the tool needs is missing, and exactly one other field, which is not required and is
 * not for a path, holds a full path. It is moved. Never between two fields that are for paths (which is the source, which the target?).
 */
export function repairMisplacedPath(parameters: unknown, args: unknown): { args: unknown; moved: boolean } {
  const same = { args, moved: false };
  const schema = parameters && typeof parameters === 'object' ? parameters as SchemaNode & { required?: unknown } : undefined;
  if (!schema?.properties || schema.anyOf || schema.oneOf || schema.allOf || !isType('object', args)) return same;
  const given = args as Record<string, unknown>; const properties = schema.properties as Record<string, SchemaNode>;
  const required = Array.isArray(schema.required) ? schema.required.map(String) : [];
  const missing = required.filter((k) => (given[k] === undefined || given[k] === null || given[k] === '') && !directional(k) && pathParameter(k, properties[k]));
  const holders = Object.keys(given).filter((k) => typeof given[k] === 'string' && FULL_PATH.test(String(given[k]).trim()));
  if (missing.length !== 1 || holders.length !== 1) return same;
  const from = holders[0];
  if (required.includes(from) || directional(from) || (properties[from] && pathParameter(from, properties[from]))) return same;
  const { [from]: value, ...rest } = given;
  return { args: { ...rest, [missing[0]]: String(value).trim() }, moved: true };
}

/**
 * A slipped parameter NAME put right, only where the schema leaves no doubt:
 *  - exactly one key the call carries is unknown to the schema;
 *  - exactly one parameter the tool needs is missing, and the two names are the same by the fixed rule above;
 *  - the value has the type that parameter wants.
 * "Needs" is the schema's `required` list. A tool that declares no required parameter at all (read_file takes filePath
 * OR files) cannot say what it needs; for such a tool the first declared parameter counts, and only when the call carries
 * no list or object parameter that could stand in for it. Never when the right key is present too, never between
 * source/destination, from/to, old/new, find/replace, and never onto any other optional parameter.
 * Returns the same object when nothing was renamed; never mutates.
 */
export function repairParameterName(parameters: unknown, args: unknown, toolName = ''): { args: unknown; renamed: boolean } {
  const same = { args, renamed: false };
  const schema = parameters && typeof parameters === 'object' ? parameters as SchemaNode & { required?: unknown } : undefined;
  if (!schema || schema.anyOf || schema.oneOf || schema.allOf || !schema.properties || typeof schema.properties !== 'object') return same;
  if (!isType('object', args)) return same;
  const given = args as Record<string, unknown>;
  const declared = Object.keys(schema.properties);
  const unknown = Object.keys(given).filter((k) => !declared.includes(k));
  if (unknown.length !== 1 || declared.length === 0) return same;
  const written = unknown[0];
  const properties = schema.properties as Record<string, SchemaNode & { description?: unknown }>;
  const same_ = (k: string): boolean => sameParameter(written, k, `${toolName} ${typeof properties[k]?.description === 'string' ? properties[k].description : ''}`);
  const absent = declared.filter((k) => !Object.prototype.hasOwnProperty.call(given, k));
  const required = Array.isArray(schema.required) ? schema.required.filter((k): k is string => typeof k === 'string') : [];
  let target: string | undefined;
  if (required.length > 0) {
    const candidates = required.filter((k) => absent.includes(k) && same_(k));
    if (candidates.length === 1) target = candidates[0];
  } else {
    const first = declared[0];
    const carriesContainer = Object.keys(given).some((k) => k !== written && ['array', 'object'].includes(plainType(schema.properties![k]) ?? 'array'));
    if (absent.includes(first) && same_(first) && !carriesContainer && absent.filter((k) => same_(k)).length === 1) target = first;
  }
  if (!target) return same;
  const type = plainType(schema.properties[target]);
  if (!type || !isType(type, given[written])) return same;
  // The key keeps its place; every other key and every value is untouched.
  return { args: Object.fromEntries(Object.entries(given).map(([k, v]) => [k === written ? target! : k, v])), renamed: true };
}

/**
 * One short line for a failed call: the tool's parameters (required ones marked) and the keys the call carried. Names
 * only, never values. The caller decides WHEN it is given (see argumentsWereTheProblem): never after a refusal.
 */
export function expectedParametersHint(parameters: unknown, args: unknown, validationFailed: boolean): string | null {
  const schema = parameters && typeof parameters === 'object' ? parameters as SchemaNode & { required?: unknown } : undefined;
  if (!schema?.properties || typeof schema.properties !== 'object') return null;
  const declared = Object.keys(schema.properties);
  if (declared.length === 0) return null;
  const sent = isType('object', args) ? Object.keys(args as Record<string, unknown>) : [];
  const unknown = sent.filter((k) => !declared.includes(k));
  if (!validationFailed && unknown.length === 0) return null;
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  const ordered = [...declared.filter((k) => required.has(k)), ...declared.filter((k) => !required.has(k))];
  const names = ordered.slice(0, 10).map((k) => (required.has(k) ? `${k} (required)` : k)).join(', ');
  const more = ordered.length > 10 ? `, and ${ordered.length - 10} more` : '';
  const short = (keys: string[]) => keys.slice(0, 8).map((k) => k.slice(0, 40)).join(', ');
  const yours = unknown.length > 0 ? ` Not a parameter of this tool: ${short(unknown)}.` : sent.length > 0 ? ` You sent: ${short(sent)}.` : ' You sent no parameters.';
  return `Expected parameters: ${names}${more}.${yours}`;
}

/**
 * True when a failed call failed BECAUSE of its arguments: the agent library's validation error, or the tool's own
 * "x is required" / "missing argument". A refusal is never that: Plan Only, a card the person rejected, a scope or
 * internet rule, any fixed rule of Core. After a refusal the parameters line would invite a retry of what was refused.
 */
export function argumentsWereTheProblem(resultText: string): boolean {
  const text = String(resultText ?? '').trim();
  if (/^Validation failed for tool "[^"\r\n]*":/.test(text)) return true;
  if (/NOT DONE|\bnot run\b|\brefus|\bdeclin|\breject|\bden(?:y|ied)\b|Plan Only|\bapprov|\bnot allowed\b|\bpermission\b|\bscope\b|\bauthoriz|\bblocked\b|\bstopped\b/i.test(text)) return false;
  return text.length <= 300 && /\b(?:is|are) required\b|\bmissing (?:required )?(?:argument|parameter)s?\b|\b(?:argument|parameter)s? (?:is|are) missing\b|\bmust be provided\b/i.test(text);
}

// ---------------------------------------------------------------------------------------------------------------------
// One assistant message
// ---------------------------------------------------------------------------------------------------------------------

export interface RepairableTool { name: string; parameters?: unknown }

/** What was repaired in one assistant message: counts and kinds only, never what the model wrote. */
export interface ToolCallRepairRecord {
  calls: number;
  repairedCalls: number;
  /** The final tool names of the repaired calls (names of our own tools, not model text). */
  tools: string[];
  nameRepairs: Partial<Record<ToolNameRepairKind, number>>;
  argumentRepairs: Partial<Record<ToolArgumentRepairKind, number>>;
}

const remarks = new WeakMap<object, string[]>();
/** What was put right about these arguments that the model is told with the result. */
export const remark = (args: object, lines: readonly string[]): void => { if (lines.length) remarks.set(args, [...remarksOf(args), ...lines]); };
export const remarksOf = (args: unknown): readonly string[] => (args && typeof args === 'object' ? remarks.get(args) : undefined) ?? [];

/** Step 1 of the tool pipeline: a call's arguments in the form its schema wants, as far as they have one meaning. */
export function normalizeArguments(tool: RepairableTool, args: unknown): { args: unknown; kinds: ToolArgumentRepairKind[] } {
  const named = repairParameterName(tool.parameters, args, tool.name);
  const placed = named.renamed ? { args: named.args, moved: false } : repairMisplacedPath(tool.parameters, named.args);
  const formed = repairToolArguments(tool.parameters, placed.args);
  // A known field under a wrong name is put right before anything is said about fields the tool does not know.
  const taken = takeMisnamedFields(tool.name, tool.parameters, formed.args);
  const earlier = remarksOf(args);
  const fixed = taken.said.length ? repairToolArguments(tool.parameters, taken.args) : formed;
  if (taken.said.length) { fixed.kinds.unshift(...formed.kinds, 'field_renamed'); if (fixed.args && typeof fixed.args === 'object') remarks.set(fixed.args, taken.said); }
  if (earlier.length && fixed.args !== args && fixed.args && typeof fixed.args === 'object') remark(fixed.args, earlier);
  if (named.renamed) fixed.kinds.unshift('parameter_renamed');
  if (placed.moved) fixed.kinds.unshift('path_moved');
  return fixed;
}

const repairedMessages = new WeakSet<object>();

/**
 * Repairs the tool calls of one finished assistant message in place (name and arguments of each `toolCall` block), so
 * that everything after it — the agent loop's lookup and validation, Core's gates, the stored history, the journal —
 * sees one and the same final call. `allTools` are the tools that exist in this turn; `offered` the names the model was
 * shown. A name is only ever repaired to an offered tool. Returns null when nothing changed.
 */
export function repairAssistantToolCalls(message: unknown, allTools: readonly RepairableTool[], offered: Iterable<string>): ToolCallRepairRecord | null {
  if (!message || typeof message !== 'object' || repairedMessages.has(message)) return null;
  repairedMessages.add(message);
  const content = (message as { content?: unknown }).content;
  if (!Array.isArray(content)) return null;
  const byName = new Map(allTools.map((t) => [t.name, t]));
  const offeredNames = [...new Set(offered)].filter((n) => byName.has(n));
  const record: ToolCallRepairRecord = { calls: 0, repairedCalls: 0, tools: [], nameRepairs: {}, argumentRepairs: {} };
  for (const block of content) {
    if (!block || typeof block !== 'object' || (block as { type?: unknown }).type !== 'toolCall') continue;
    const call = block as { name?: unknown; arguments?: unknown };
    record.calls += 1;
    let changed = false;
    if (typeof call.name === 'string' && !byName.has(call.name)) {
      const fixed = repairToolName(call.name, offeredNames);
      if (fixed) {
        call.name = fixed.name;
        record.nameRepairs[fixed.kind] = (record.nameRepairs[fixed.kind] ?? 0) + 1;
        changed = true;
      }
    }
    // Arguments are repaired for a tool that is offered in this turn only; any other call is left exactly as written.
    const tool = typeof call.name === 'string' && offeredNames.includes(call.name) ? byName.get(call.name) : undefined;
    if (tool) {
      const fixed = normalizeArguments(tool, call.arguments);
      if (fixed.kinds.length > 0) {
        call.arguments = fixed.args;
        for (const kind of fixed.kinds) record.argumentRepairs[kind] = (record.argumentRepairs[kind] ?? 0) + 1;
        changed = true;
      }
    }
    if (changed) { record.repairedCalls += 1; record.tools.push(String(call.name)); }
  }
  return record.repairedCalls > 0 ? record : null;
}

interface ToolCallDelta { type?: string; contentIndex?: number; delta?: unknown }
interface AssistantStreamLike { [Symbol.asyncIterator](): AsyncIterator<unknown>; result(): Promise<unknown> }

/**
 * Wraps a model stream so its final message is repaired before the agent loop reads the tool calls from it. The events
 * pass through untouched; only `result()` (the message the loop acts on and keeps) is changed. A call the engine rejected, or
 * whose text is broken, comes back as that one call, marked (unreadableCall.ts), instead of ending the answer.
 */
export function withRepairedToolCalls<T extends AssistantStreamLike>(
  stream: T,
  options: { tools: () => readonly RepairableTool[]; offered: () => Iterable<string>; onRepair?: (record: ToolCallRepairRecord) => void; onUnreadable?: (tools: string[]) => void;
    /** Every finished answer, with the tools whose calls could not be read: it may give such a call its arguments (plainTextContent.ts). */
    mend?: (message: unknown, unreadable: string[]) => Promise<unknown> },
): T {
  // The argument text as it came, by its place in the answer: the library only keeps what it could make of it.
  const raw = new Map<number, string>();
  const repair = async (message: unknown): Promise<unknown> => {
    try {
      const unreadable = keepUnreadableCalls(message, raw);
      if (unreadable.length) options.onUnreadable?.(unreadable);
      await options.mend?.(message, unreadable);
    } catch { /* the call stays unreadable, and the model is told */ }
    try {
      const record = repairAssistantToolCalls(message, options.tools(), options.offered());
      if (record) options.onRepair?.(record);
    } catch { /* a repair that fails leaves the call as the model wrote it */ }
    return message;
  };
  // Whoever asks gets the one finished answer: it is not repaired, or asked about, twice.
  let final: Promise<unknown> | undefined;
  return new Proxy(stream, {
    get(target, prop) {
      if (prop === 'result') return () => (final ??= (async () => repair(await target.result()))());
      if (prop === Symbol.asyncIterator) {
        return async function* () {
          for await (const event of target) {
            const e = event as ToolCallDelta;
            // A call that begins at a place begins anew: a try that broke off (modelRetry.ts) leaves nothing of its text in the next one.
            if (e?.type === 'toolcall_start' && typeof e.contentIndex === 'number') raw.delete(e.contentIndex);
            if (e?.type === 'toolcall_delta' && typeof e.contentIndex === 'number' && typeof e.delta === 'string') raw.set(e.contentIndex, (raw.get(e.contentIndex) ?? '') + e.delta);
            yield event;
          }
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
