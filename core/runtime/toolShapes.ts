/**
 * No argument of a tool call is ignored without a word. A tool's schema names its fields; where it leaves a part open ("a list of
 * objects", with the form in the description), the fields the tool really reads stand here. A field nobody reads makes the call come
 * back with its name and the fields that are known there, instead of being dropped: a deck was saved with four empty slides and
 * reported as verified because its points stood in "blocks" (23 December 2026).
 */

/** The keys are the person's own data (column titles, workflow fields, parameters by name). */
export const FREE = 'free';
/** The tool itself refuses a field it does not know, in its own words. */
export const CHECKED_BY_TOOL = 'checked by the tool';
type Fields = readonly string[] | typeof FREE | typeof CHECKED_BY_TOOL;

const LOCATOR = ['css', 'role', 'name', 'label', 'text'];
const PAGE_STEP = ['action', 'locator', 'selector', 'value', 'key', 'ms'];
const EXPECT = ['locator', 'selector', 'textIncludes', 'textExcludes', 'valueIs', 'visible', 'changes'];
const BLOCK = ['type', 'text', 'content', 'value', 'level', 'items', 'bullets', 'points', 'rows', 'paragraph', 'heading'];
const BROWSER_STEP = ['action', 'ref', 'name', 'role', 'text', 'value', 'append', 'url', 'tab', 'file'];
const ORGANIZE = ['name', 'spec', 'extraSteps'];

/** By tool, then by the place in the arguments ('' is the top, 'steps[]' an entry of steps). Added to what the schema declares. */
export const TOOL_SHAPES: Readonly<Record<string, Readonly<Record<string, Fields>>>> = {
  create_office_document: {
    'blocks[]': BLOCK, 'sheets[]': ['name', 'rows', 'columnWidths'],
    'slides[]': ['title', 'heading', 'name', 'bullets', 'points', 'items', 'content', 'text', 'body', 'blocks', 'notes'], 'slides[].blocks[]': BLOCK,
  },
  office_app_edit: { 'operations[]': ['op', 'operation', 'action', 'text', 'match', 'index', 'heading', 'level', 'type', 'style', 'sheet', 'cell', 'value', 'values', 'formula', 'label', 'columns', 'rows', 'data', 'to_row', 'range', 'format', 'to', 'title', 'image', 'path', 'file', 'source'], 'operations[].rows[]': FREE, 'operations[].data[]': FREE },
  read_file: { 'files[]': ['filePath', 'startLine', 'endLine'] },
  inspect_page: { 'steps[]': ['key'], 'steps[].locator': LOCATOR },
  verify_web_artifact: { 'checks[]': ['name', 'description', 'title', 'steps', 'expect', ...PAGE_STEP], 'checks[].locator': LOCATOR, 'checks[].steps[]': PAGE_STEP, 'checks[].steps': PAGE_STEP, 'checks[].steps[].locator': LOCATOR, 'checks[].expect[]': EXPECT, 'checks[].expect': EXPECT, 'checks[].expect[].locator': [...LOCATOR, ...EXPECT], 'checks[].expect.locator': [...LOCATOR, ...EXPECT] },
  browser_click: { locator: LOCATOR }, browser_fill: { locator: LOCATOR }, browser_submit: { locator: LOCATOR, fields: FREE },
  operate_act: { 'steps[]': CHECKED_BY_TOOL }, operate_send: { 'steps[]': CHECKED_BY_TOOL },
  operate_browser_act: { 'steps[]': BROWSER_STEP }, operate_browser_send: { 'steps[]': BROWSER_STEP },
  n8n_run_workflow: { data: FREE }, n8n_run_readonly_workflow: { data: FREE }, comfyui_run_workflow: { set: FREE },
  blender_run: { 'ops[]': ['op', 'kind', 'name', 'size', 'location', 'rotation', 'scale', 'text', 'object', 'objects', 'parent', 'type', 'width', 'segments', 'levels', 'count', 'offset', 'ratio', 'thickness', 'apply', 'action', 'amount', 'cuts', 'color', 'roughness', 'metallic', 'emission', 'image', 'energy', 'look_at', 'lens', 'strength', 'fps', 'seconds', 'frame_start', 'frame_end', 'frame', 'radius', 'height', 'turns', 'engine', 'samples', 'output', 'output_dir', 'video', 'format', 'path', 'each'] },
  build_3d_model: { 'components[].params': CHECKED_BY_TOOL },
  workshop_edit: { 'edits[]': ['op', 'target', 'part', 'material', 'color', 'position', 'by', 'rotation', 'params', 'parameters', 'name', 'label', 'component', 'title'], 'edits[].params': FREE, 'edits[].parameters': FREE, 'edits[].component': CHECKED_BY_TOOL, set: FREE, adjust: ['arrivalRateTimes', 'serviceTimeTimes', 'addCounters', 'durationTimes'], 'replacements[]': ['find', 'replace'] },
  dev_stories_plan: { 'stories[].acceptanceChecks[]': CHECKED_BY_TOOL },
  create_personal_app: { spec: CHECKED_BY_TOOL, data: FREE }, forge_spell: { spec: CHECKED_BY_TOOL },
  preview_alternatives: { 'alternatives[]': ORGANIZE, 'alternatives[].spec': CHECKED_BY_TOOL, 'alternatives[].extraSteps[]': ['kind', 'label'] },
  record_decision: { 'evidence[]': ['kind', 'ref'] },
  connect_apps: { from: ['appId', 'table', 'where'], 'from.where': ['column', 'equals'], to: ['appId', 'table'], map: FREE },
  prove_figures: { 'claims[]': ['text', 'value', 'unit', 'op', 'sources'], 'claims[].sources[]': ['kind', 'file', 'line', 'row', 'column'] },
  wish_order: { brief: ['businessName', 'tagline', 'area', 'highlights', 'about', 'services', 'hours', 'address', 'phone', 'email', 'accent', 'language', 'impressum', 'privacyPolicy'], 'brief.impressum': ['name', 'address', 'phone', 'email', 'extra'] },
};

interface Schema { additionalProperties?: unknown; type?: unknown; properties?: Record<string, Schema>; items?: Schema; anyOf?: Schema[]; oneOf?: Schema[]; allOf?: Schema[]; enum?: unknown[] }
export interface UnknownField { path: string; field: string; known: string[] }

const isObject = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const says = (v: unknown): boolean => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length) && !(isObject(v) && !Object.keys(v).length);
const variants = (s: Schema | undefined): Schema[] => (s ? [s, ...(s.anyOf ?? []), ...(s.oneOf ?? []), ...(s.allOf ?? [])] : []);
const fold = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** The fields a tool knows at one place; null when nobody says (an open part no shape stands for). */
function knownAt(tool: string, schema: Schema | undefined, at: string): Fields | null {
  const shape = TOOL_SHAPES[tool]?.[at];
  if (typeof shape === 'string') return shape;
  // A schema that says "and anything else" says nothing about the rest.
  if (!shape && variants(schema).some((s) => s.additionalProperties === true)) return null;
  const declared = variants(schema).flatMap((s) => Object.keys(s.properties ?? {}));
  return shape || declared.length || at === '' ? [...new Set([...declared, ...(shape ?? [])])] : null;
}

/** Every field of a call that its tool would not read, at any depth. A field without content is no loss and is left out. */
export function unknownFields(tool: string, parameters: unknown, args: unknown): UnknownField[] {
  const found: UnknownField[] = [];
  const walk = (schema: Schema | undefined, value: unknown, at: string, shown: string): void => {
    if (Array.isArray(value)) {
      const item = variants(schema).find((s) => s.items)?.items;
      value.forEach((v, i) => walk(item, v, `${at}[]`, `${shown}[${i}]`));
      return;
    }
    if (!isObject(value)) return;
    const known = knownAt(tool, schema, at);
    if (typeof known === 'string') return;
    for (const [key, v] of Object.entries(value)) {
      const child = variants(schema).map((s) => s.properties?.[key]).find(Boolean);
      if (known && !known.includes(key) && says(v)) { found.push({ path: shown ? `${shown}.${key}` : key, field: key, known: [...known] }); continue; }
      walk(child, v, at ? `${at}.${key}` : key, shown ? `${shown}.${key}` : key);
    }
  };
  walk(parameters as Schema, args, '', '');
  return found;
}

/** The parts of a tool's arguments whose fields nobody has named: the tool test wants none. */
export function openParts(tool: string, parameters: unknown): string[] {
  const open: string[] = [];
  const walk = (schema: Schema | undefined, at: string): void => {
    if (!schema) return;
    for (const v of [...(schema.anyOf ?? []), ...(schema.oneOf ?? []), ...(schema.allOf ?? [])]) walk(v, at);
    if (schema.items) walk(schema.items, `${at}[]`);
    if ((schema.type === 'object' || schema.properties) && knownAt(tool, schema, at) === null) open.push(at || 'top');
    for (const [k, v] of Object.entries(schema.properties ?? {})) walk(v, at ? `${at}.${k}` : k);
  };
  walk(parameters as Schema, '');
  return open;
}

/** Words about the call and not part of it: the call runs, and the result says that they were not used. */
const REMARKS = new Set(['reason', 'reasoning', 'explanation', 'why', 'thought', 'thoughts', 'comment', 'note', 'notes', 'intent', 'purpose', 'summary', 'justification', 'description']);
export const onlyRemarks = (fields: readonly UnknownField[]): boolean => fields.every((f) => !/[.[]/.test(f.path) && REMARKS.has(fold(f.field)));

/** "slides[1].blocks" is not a field ... : what is told to the model. */
export function unknownFieldText(fields: readonly UnknownField[]): { field: string; wrong: string; right: string } {
  const shown = fields.slice(0, 5); const first = shown[0];
  const near = first.known.find((k) => fold(k) === fold(first.field) || fold(k).startsWith(fold(first.field)) || fold(first.field).startsWith(fold(k)));
  return {
    field: shown.map((f) => f.path).join('", "') + (fields.length > shown.length ? `" and ${fields.length - shown.length} more, "` : ''),
    wrong: `this tool has no such field here, so its content would be lost`,
    right: first.known.length ? `${near ? `use "${near}"; ` : ''}the fields here are ${first.known.join(', ')}` : 'this tool takes no fields here',
  };
}
