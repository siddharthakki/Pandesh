/**
 * What a step of operate_act / operate_send may say, and which of several controls with one name it means.
 * Gemma run 2026-12-23: {action: "type", key: "Dentist ..."} typed nothing and said `done: type ""`; {action: "set_value", id: 1001}
 * lost its id, so two words went into one field. A field Pandesh does not use is refused with the right one, never ignored.
 */

type Raw = Record<string, unknown>;
const has = (o: Raw, k: string) => o[k] !== undefined && o[k] !== null && o[k] !== '';
const NAME = ['name', 'element', 'target', 'label', 'control'];
const LOOK = ['look', 'looks_like', 'visual', 'appearance'];
/** Said for the reader, not for Pandesh: carries nothing that would have to be done. */
const REMARKS = new Set(['action', 'comment', 'note', 'reason', 'why', 'thought', 'summary', 'step', 'app']);
const PATH_ALIAS = new Set(['path', 'file', 'filepath', 'file_path', 'folder', 'directory', 'destination', 'dest', 'to', 'location', 'full_path']);
const TEXT_ALIAS = new Set(['value', 'content', 'input', 'string', 'characters', 'new_text', 'newtext', 'data', 'keys', 'key']);
const PLACE = new Set(['id', 'index', 'ref', 'element_id', 'elementid', 'automation_id', 'automationid', 'element_token', 'element_index', 'uid', 'node']);
const POINT = new Set(['x', 'y', 'coordinate', 'coordinates', 'position', 'point', 'pos']);

const FIELDS: Record<string, string[]> = {
  click: [...NAME, ...LOOK, 'role', 'nth', 'expect'], right_click: [...NAME, 'role', 'expect'],
  type: [...NAME, 'role', 'nth', 'text', 'expect'], set_value: [...NAME, 'role', 'nth', 'text', 'expect'],
  key: ['key', 'keys', 'expect'], scroll: [...NAME, 'role', 'direction', 'expect'],
  save_as: [...NAME, 'role', 'text', 'expect'], open_file: ['text', 'expect'], open_folder: ['text', 'expect'],
  select: [...NAME, 'role', 'text', 'expect'], rename: [...NAME, 'role', 'text', 'expect'],
  copy_to: [...NAME, 'role', 'text', 'expect'], move_to: [...NAME, 'role', 'text', 'expect'],
};
const SAME: Record<string, string> = { set_text: 'set_value', settext: 'set_value', hotkey: 'key', press: 'key', keys: 'key' };

/** An action as the operator calls it: "right-click", "context_menu" and "rightclick" are one step. */
export const actionName = (raw: unknown): string => {
  const a = String(raw ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  return /^(?:right_?click|context_?menu|open_context_menu|rechtsklick)$/.test(a) ? 'right_click' : String(raw ?? '').trim().toLowerCase();
};

const show = (v: unknown) => JSON.stringify(typeof v === 'string' ? v.slice(0, 60) : v);

/** Why the steps cannot be used as they are written, with the field to use instead; null when every field has its place. */
export function stepFieldRefusal(raw: unknown): string | null {
  if (!Array.isArray(raw)) return null;
  for (const [i, s] of raw.entries()) {
    if (!s || typeof s !== 'object' || Array.isArray(s)) return `step ${i + 1} is not an object: write it as {"action": "click", "name": "…"}`;
    const o = s as Raw; const act = actionName(o.action); const kind = SAME[act] ?? act;
    const allowed = FIELDS[kind];
    if (!allowed) continue; // an unknown action is refused with the list of actions
    const at = `step ${i + 1} (${act})`;
    // {action: "key", text: "a"}: the one key to press, written under "text", is understood.
    const keyInText = kind === 'key' && !has(o, 'key') && !has(o, 'keys');
    for (const field of Object.keys(o)) {
      const f = field.toLowerCase();
      if (REMARKS.has(f) || !has(o, field) || allowed.includes(f) || (keyInText && f === 'text')) continue;
      if (PLACE.has(f)) return `${at}: "${field}" is not used. Name the control by "name" (as operate_read shows it) and "role"; when several have the same name, add "nth" (0 for the first)`;
      if (POINT.has(f)) return `${at}: "${field}" is not used: Pandesh never clicks a point the model names. Give "name", or describe the spot with "look"`;
      if (kind === 'type' || kind === 'set_value') {
        if (TEXT_ALIAS.has(f)) return `${at}: the text goes in "text", not in "${field}": {"action": "${act}", "text": ${show(o[field])}}. A key press is its own step: {"action": "key", "key": "enter"}`;
        if (LOOK.includes(f)) return `${at}: typing has no "${field}". Click the field first ({"action": "click", "look": ${show(o[field])}}), then type`;
      }
      if (kind === 'key' && f === 'text') return `${at}: a key step presses "key" or "keys" only. Text is its own step: {"action": "type", "text": ${show(o[field])}}`;
      if (kind === 'key' && (NAME.includes(f) || LOOK.includes(f))) return `${at}: a key goes to where the focus is, "${field}" is not used. Click the control in a step of its own first`;
      if (['save_as', 'open_file', 'open_folder', 'copy_to', 'move_to'].includes(kind) && (PATH_ALIAS.has(f) || TEXT_ALIAS.has(f))) return `${at}: the full path goes in "text", not in "${field}": {"action": "${act}", "text": ${show(o[field])}}`;
      if (kind === 'rename' && (/new|^to$|name/.test(f) || TEXT_ALIAS.has(f))) return `${at}: the new name goes in "text", not in "${field}": {"action": "rename", "name": "<old name>", "text": ${show(o[field])}}`;
      if (kind === 'click' && f === 'text') return `${at}: a click takes no "text"${/^(?:move|copy)_to$|^rename$|^save_as$|^open_f/.test(String(o.name ?? '')) ? `: ${o.name} is an action of its own: {"action": "${o.name}", "text": ${show(o[field])}}` : '. To write, use {"action": "type", "text": "…"}; to name the control, use "name"'}`;
      return `${at}: "${field}" is not a field of this step (it takes ${allowed.filter((a) => !NAME.slice(1).includes(a) && !LOOK.slice(1).includes(a)).join(', ')})`;
    }
    if ((kind === 'type' || kind === 'set_value') && typeof o.text !== 'string' && typeof o.text !== 'number') return `${at}: "text" is missing, so there is nothing to type`;
    if (kind === 'type' && String(o.text) === '') return `${at}: "text" is empty, so there is nothing to type (to clear a field use {"action": "set_value", "name": "…", "text": ""})`;
    if (has(o, 'nth') && !/^\d{1,3}$/.test(String(o.nth))) return `${at}: "nth" is a whole number, 0 for the first control of that name`;
  }
  return null;
}

/** "&Save\tCtrl+S", "Save As..." and "Save" + "Ctrl+S": the name of a menu item without its key and its dots. */
export const plainLabel = (label: string): string => label.replace(/\t.*$/s, '').replace(/&(?=\S)/g, '').replace(/\s+(?:(?:ctrl|strg|shift|umschalt|alt)\s*\+\s*)+\S+$/i, '').replace(/\s*(?:\.\.\.|…)$/, '').trim();

export interface SameName { nth: number; role: string; label: string }
/** The controls the driver lists when a name fits several ("nth 0: [4] MenuItem "Save\tCtrl+S"; nth 1: ..."). */
export function sameNamed(message: string): SameName[] {
  if (!/\d+ elements match/.test(message)) return [];
  return [...message.matchAll(/nth (\d+): \[\d+\] (\w+) "((?:[^"\\]|\\.)*)"/g)].map((m) => ({ nth: Number(m[1]), role: m[2].toLowerCase(), label: m[3] }));
}

export interface OnScreen { role?: string; label?: string; frame?: { x: number; y: number; w: number; h: number } }
/**
 * Which of them a click means: the one whose whole name it is; of several such, the item of the menu that is open (a closed
 * menu's items have no place on the screen), else the menu command. Null: it cannot be told, and the choices go to the model.
 */
export function chooseSameNamed(list: readonly SameName[], wanted: string, elements: readonly OnScreen[]): SameName | null {
  const want = plainLabel(wanted).toLowerCase();
  const exact = list.filter((c) => plainLabel(c.label).toLowerCase() === want && !/^(?:text|image|pane|group)$/.test(c.role));
  if (exact.length === 1) return exact[0];
  if (!exact.length) return null;
  const visible = (c: SameName, k: number) => {
    const same = elements.filter((e) => String(e.role ?? '').toLowerCase() === c.role && String(e.label ?? '') === c.label);
    const e = same[exact.filter((x, j) => j < k && x.role === c.role && x.label === c.label).length];
    return Boolean(e?.frame && e.frame.w > 0 && e.frame.h > 0);
  };
  const menu = exact.filter((c) => c.role === 'menuitem');
  const place = (c: SameName, k: number) => JSON.stringify(elements.filter((e) => String(e.role ?? '').toLowerCase() === c.role && String(e.label ?? '') === c.label)[exact.filter((x, j) => j < k && x.role === c.role && x.label === c.label).length]?.frame);
  const open = exact.filter((c, k) => c.role === 'menuitem' && visible(c, k));
  // File Explorer lists its open menu twice, once for each of the menu's two windows: one place on the screen is one item.
  return open.length && new Set(open.map((c) => place(c, exact.indexOf(c)))).size === 1 ? open[0] : !open.length && menu.length === 1 ? menu[0] : null;
}

export function choicesText(name: string, list: readonly SameName[]): string {
  return `${list.length} controls fit the name "${name}", so nothing was clicked: ${list.slice(0, 10).map((c) => `nth ${c.nth}: ${c.role} "${c.label.replace(/\t/g, ' ')}"`).join('; ')}. Repeat the step with the whole name and role of the one you mean, or with "nth"`;
}
