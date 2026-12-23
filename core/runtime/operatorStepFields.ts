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
  append_text: ['text', 'expect'], replace_text: ['find', 'text', 'all', 'whole_word', 'expect'], insert_text: ['after', 'before', 'text', 'expect'],
  new_folder: [...NAME, 'text', 'expect'], zip: [...NAME, 'text', 'expect'], unzip: [...NAME, 'text', 'expect'],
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
  if (/^(?:right_?click|context_?menu|open_context_menu|rechtsklick)$/.test(a)) return 'right_click';
  if (/^(?:(?:new|create|make|add)_?(?:folder|directory|dir)|mkdir|neuer_ordner|ordner_anlegen)$/.test(a)) return 'new_folder';
  if (/^(?:zip|zip_(?:file|files|folder|up)|compress(?:_to_zip)?|pack|create_zip|make_zip|packen|zippen)$/.test(a)) return 'zip';
  if (/^(?:unzip|extract|extract_(?:all|to|zip|here)|unpack|decompress|entpacken)$/.test(a)) return 'unzip';
  if (/^(?:copy|move)_(?:file|files|folder|item)(?:_to)?$/.test(a)) return a.startsWith('copy') ? 'copy_to' : 'move_to';
  if (/^rename_(?:file|folder|item|to)$/.test(a)) return 'rename';
  if (/^(?:append|append_(?:text|lines?)|add_lines?|add_to_end|anhängen)$/.test(a)) return 'append_text';
  if (/^(?:replace|replace_(?:text|all|lines?)|find_(?:and_)?replace|ersetzen)$/.test(a)) return 'replace_text';
  if (/^(?:insert|insert_(?:text|lines?)|einfügen)$/.test(a)) return 'insert_text';
  if (/^(?:type_(?:text|input|string)|input_text|enter_text|write_text)$/.test(a)) return 'type';
  if (/^(?:press_keys?|key_?press|type_keys?|send_keys?)$/.test(a)) return 'key';
  if (/^(?:left_?click|click_(?:on|element|button|menu|menu_?item)|menu_?(?:item|click)|select_menu(?:_?item)?|press_button)$/.test(a)) return 'click';
  return String(raw ?? '').trim().toLowerCase();
};

const show = (v: unknown) => JSON.stringify(typeof v === 'string' ? v.slice(0, 60) : v);

const FULL_PATH = /^"?[A-Za-z]:[\\/]/;
const OFFICE_FILE = /\.(?:docx?|xls[xmb]?|pptx?|od[tsp]|rtf|pdf)"?$/i;
/** The keys of a key step, as one word: "end", "ctrl+end", "enter". */
const keysOf = (s: unknown): string => {
  const o = (s && typeof s === 'object' ? s : {}) as Raw; const act = actionName(o.action);
  if ((SAME[act] ?? act) !== 'key') return '';
  const raw = o.keys ?? o.key ?? o.text; const list = Array.isArray(raw) ? raw.map(String) : String(raw ?? '').replace(/^\s*\[|\]\s*$|"/g, '').replace(/^\^/, 'ctrl+').split(/[+,]/);
  return list.map((k) => k.trim().toLowerCase().replace(/^\{|\}$/g, '').replace(/^(?:control|strg)$/, 'ctrl').replace(/^return$/, 'enter').replace(/^ende$/, 'end')).filter(Boolean).join('+');
};
/**
 * A text file is opened, "End" is pressed and a line typed: the line is meant for the end of the document, but the cursor stands at the end
 * of its FIRST line, and the two were glued together (2026-12-23). Only right after open_file, where nothing else can be meant.
 */
function lineAtTheEnd(steps: unknown[], notes: string[]): unknown[] {
  const out: unknown[] = [];
  for (let i = 0; i < steps.length; i++) {
    out.push(steps[i]);
    const opened = steps[i] as Raw;
    if (!opened || typeof opened !== 'object' || actionName(opened.action) !== 'open_file' || OFFICE_FILE.test(String(opened.text ?? '').trim()) || !/^(?:ctrl\+)?end$/.test(keysOf(steps[i + 1]))) continue;
    let k = i + 2; while (keysOf(steps[k]) === 'enter') k++;
    const typed = steps[k] as Raw | undefined;
    if (!typed || typeof typed !== 'object' || actionName(typed.action) !== 'type' || typeof typed.text !== 'string' || !typed.text.trim() || Object.keys(typed).some((f) => has(typed, f) && !['action', 'text', 'expect'].includes(f) && !REMARKS.has(f))) continue;
    out.push({ ...typed, action: 'append_text' }); notes.push(`step ${k + 1} (type): right after opening the file this was read as a new line at the end of the document (append_text)`);
    i = k; while (keysOf(steps[i + 1]) === 'enter') i++;
  }
  return out;
}
const clickOn = (s: unknown, label: RegExp): boolean => { const o = (s && typeof s === 'object' ? s : {}) as Raw; return actionName(o.action) === 'click' && label.test(plainLabel(String([...NAME, ...LOOK].map((k) => o[k]).find((v) => typeof v === 'string' && v.trim()) ?? ''))); };
/**
 * Packing by the right-click menu is the one step "zip", which Pandesh does on disk and checks. The menu differs from Windows to Windows
 * ("Send to", "Compress to ZIP file", "Compress to..."), and its items are there only while it is open (2026-12-23: 3 of 5 runs failed on it).
 */
function zipByMenu(steps: unknown[], notes: string[]): unknown[] {
  const out: unknown[] = [];
  for (let i = 0; i < steps.length; i++) {
    const o = steps[i] as Raw; const name = o && typeof o === 'object' && actionName(o.action) === 'right_click' ? NAME.map((k) => o[k]).find((v) => typeof v === 'string' && v.trim()) : undefined;
    let k = i + 1; if (name && clickOn(steps[k], /^(?:send to|senden an)$/i)) k++;
    if (!name || !clickOn(steps[k], /^(?:(?:send to|senden an)\s*(?:>|→|->)\s*)?(?:compress(?:ed)?\b.*|(?:in |zu )?zip\b.*|(?:zip-)?komprimier.*)$/i)) { out.push(steps[i]); continue; }
    if (clickOn(steps[k + 1], /^zip\b/i)) k++;
    const typed = steps[k + 1] as Raw | undefined; const called = typed && typeof typed === 'object' && actionName(typed.action) === 'type' && /^[^\\/:]+(?:\.zip)?$/i.test(String(typed.text ?? '').trim()) ? String(typed.text).trim() : '';
    if (called) { k++; if (keysOf(steps[k + 1]) === 'enter') k++; }
    out.push({ action: 'zip', name, ...(called ? { text: called } : {}) }); notes.push(`step ${i + 1} to ${k + 1}: packing by the menu was read as the one step {action: "zip"}`);
    i = k;
  }
  return out;
}
/** A step of Pandesh written as a click on a menu item of that name, with the text beside it or typed after it (2026-12-23). */
function stepAsMenuItem(steps: unknown[], notes: string[]): unknown[] {
  const out: unknown[] = [];
  for (let i = 0; i < steps.length; i++) {
    const o = steps[i] as Raw; const next = steps[i + 1] as Raw | undefined;
    const typed = clickOn(o, /^(?:append|add)[ _](?:text|lines?|to end)$/i) ? (typeof o.text === 'string' && o.text.trim() ? { text: o.text, used: 0 } : next && typeof next === 'object' && actionName(next.action) === 'type' && typeof next.text === 'string' && !NAME.some((k) => has(next, k)) ? { text: next.text, used: 1 } : null) : null;
    if (!typed) { out.push(steps[i]); continue; }
    while (clickOn(out.at(-1), /^(?:edit|bearbeiten)$/i)) out.pop();
    out.push({ action: 'append_text', text: typed.text }); notes.push(`step ${i + 1} (click): "Append text" is a step of its own (append_text), not a menu item`); i += typed.used;
  }
  return out;
}
/** Words for the document itself: what is typed goes there anyway, and the vision model is not needed to find it. */
const THE_DOCUMENT = /^(?:the )?(?:main |large |empty |blank |white )*(?:text[ -]?area|text editor|editor|edit(?:ing|or)? area|typing area|document(?: area)?|textbereich|textfläche)(?: of .*)?$/i;
const KEY_WORD = /^\{?(?:enter|return|tab|esc(?:ape)?|backspace|delete|del|home|end|up|down|left|right|pageup|pagedown|space|f\d{1,2})\}?$|^\^|\+/i;
/**
 * A field in the wrong place whose meaning is beyond doubt is put in the right one, and said so; anything that could mean two
 * things stays for stepFieldRefusal. (2026-12-23: open_file with its full path under "name" was refused, the model left the step
 * out, and what it typed then went over the file it had meant to open.)
 */
export function repairSteps(raw: unknown): { steps: unknown; notes: string[] } {
  if (!Array.isArray(raw)) return { steps: raw, notes: [] };
  const notes: string[] = []; const steps: unknown[] = [];
  raw.forEach((s, i) => {
    if (!s || typeof s !== 'object' || Array.isArray(s)) { steps.push(s); return; }
    const o: Raw = { ...(s as Raw) }; const act = actionName(o.action); const kind = SAME[act] ?? act;
    const say = (what: string) => notes.push(`step ${i + 1} (${act}): ${what}`);
    const filled = (keys: Iterable<string>) => [...keys].filter((k) => has(o, k));
    const move = (from: string, to: string) => { o[to] = o[from]; delete o[from]; say(`"${from}" was read as "${to}"`); };
    const spelled = (test: (f: string) => boolean) => Object.keys(o).filter((k) => has(o, k) && test(k.toLowerCase()));
    if (['open_file', 'open_folder', 'save_as', 'copy_to', 'move_to'].includes(kind) && !has(o, 'text')) {
      // The one full path in the step is the path, whatever it is called. For copy_to and move_to "name" is the file that goes.
      const paths = spelled((f) => (PATH_ALIAS.has(f) || TEXT_ALIAS.has(f) || (!/_to$/.test(kind) && NAME.includes(f)))).filter((k) => typeof o[k] === 'string' && FULL_PATH.test(String(o[k]).trim()));
      if (paths.length === 1) move(paths[0], 'text');
    }
    // Where a file goes, whatever it is called; a file that goes, under "file" or "source".
    if (['copy_to', 'move_to', 'zip', 'unzip'].includes(kind)) {
      if (!has(o, 'text')) { const to = spelled((f) => /^(?:to|dest|destination|destination_?folder|target_?folder|folder|into|output|zip_?name|archive|new_?name)$/.test(f)); if (to.length === 1) move(to[0], 'text'); }
      if (!filled(NAME).length) { const from = spelled((f) => /^(?:file|source|src|from|path|file_?name|folder|item)$/.test(f)); if (from.length === 1) move(from[0], 'name'); }
    }
    if ((kind === 'open_file' || kind === 'open_folder') && has(o, 'text')) {
      const same = filled(NAME).filter((k) => String(o[k]).trim().toLowerCase() === String(o.text).trim().toLowerCase() || String(o.text).toLowerCase().replace(/\\/g, '/').endsWith(`/${String(o[k]).trim().toLowerCase()}`));
      for (const k of same) delete o[k]; // the same file named twice
      if (has(o, 'role')) delete o.role;
    }
    if (kind === 'type' || kind === 'set_value') {
      const values = spelled((f) => TEXT_ALIAS.has(f) && f !== 'key' && f !== 'keys');
      if (o.text === undefined && values.length === 1 && !has(o, 'key') && !has(o, 'keys')) move(values[0], 'text');
      else if (o.text === undefined && !values.length && !has(o, 'keys') && typeof o.key === 'string' && has(o, 'key')) {
        if (!KEY_WORD.test(o.key.trim()) && [...o.key.trim()].length > 1) move('key', 'text');
        else if (kind === 'type' && !filled(NAME).length) { o.action = 'key'; say(`"key" was read as pressing ${show(o.key)}`); }
      }
      // "type into what looks like ...": a click there, then the typing.
      const look = filled(LOOK);
      const before = steps.at(-1) as Raw | undefined; const spot = before && typeof before === 'object' && actionName(before.action) === 'click' && !NAME.some((k) => has(before, k)) ? LOOK.filter((k) => has(before, k)) : [];
      if (kind === 'type' && !filled(NAME).length && look.length < 2 && look.every((k) => THE_DOCUMENT.test(String(o[k]).trim())) && (look.length || spot.length)) {
        if (look.length) { delete o[look[0]]; say('typing goes to the document itself'); }
        if (spot.length === 1 && THE_DOCUMENT.test(String(before![spot[0]]).trim())) { steps.pop(); say('the click on the text area was left out: typing goes there anyway'); }
      } else if (kind === 'type' && look.length === 1 && typeof o.text === 'string' && !filled(NAME).length) {
        steps.push({ action: 'click', look: o[look[0]] }); delete o[look[0]];
        say('read as a click on what "look" describes, then typing');
      }
    }
    if (kind === 'rename' && !has(o, 'text')) {
      const to = spelled((f) => /^(?:new_?name|new|to|rename_to|new_?text|value)$/.test(f));
      if (to.length === 1) move(to[0], 'text');
    }
    if (kind === 'new_folder') {
      const named = filled(['text', ...NAME, 'folder', 'path', 'folder_name', 'foldername']);
      if (named.length === 1 && named[0] !== 'text') move(named[0], 'text');
    }
    if (kind === 'click' && !filled(NAME).length) { const item = spelled((f) => /^menu_?(?:item|path|name)?$/.test(f)); if (item.length === 1 && typeof o[item[0]] === 'string') move(item[0], 'name'); }
    // "File > Save As...": one click for each part.
    if (kind === 'click' && /menu/i.test(String(o.action)) && typeof o.name === 'string' && /\S\s*(?:>|→)\s*\S/.test(o.name)) {
      const parts = o.name.split(/\s*(?:>|→)\s*/).filter(Boolean); o.name = parts.pop(); o.action = 'click';
      for (const p of parts) steps.push({ action: 'click', name: p }); say(`read as one click for each part of the menu path`);
    }
    if (kind === 'click' && typeof o.text === 'string' && has(o, 'text')) {
      const named = filled(NAME);
      if (!named.length && !filled(LOOK).length) move('text', 'name');
      else if (named.length === 1 && plainLabel(String(o[named[0]])).toLowerCase() === plainLabel(o.text).toLowerCase()) delete o.text;
    }
    if (kind === 'replace_text') {
      if (/all/i.test(String(o.action)) && o.all === undefined) o.all = true;
      const one = (to: string, test: RegExp) => { if (has(o, to)) return; const f = spelled((k) => k !== to && test.test(k)); if (f.length === 1) move(f[0], to); };
      one('find', /^(?:old|old_?text|search|find_?what|from|target|name|original|match)$/); if (o.text === undefined) one('text', /^(?:new|new_?text|replace|replacement|replace_?with|with|to|value|content)$/);
      one('whole_word', /^(?:whole_?words?|words?_?only|match_?whole_?word(?:_?only)?)$/);
      for (const k of ['all', 'whole_word']) if (typeof o[k] === 'string') o[k] = /^(?:true|yes|1)$/i.test(String(o[k]));
      // "Whole words" is a way to look through a document, as in the app's own Replace all; one place is named by the text around it.
      if (o.whole_word === true && o.all === undefined) { o.all = true; say('"whole_word" was read as every place'); }
    }
    if ((kind === 'append_text' || kind === 'insert_text') && o.text === undefined) { const v = spelled((k) => /^(?:value|content|line|new_?text|input|string)$/.test(k)); if (v.length === 1) move(v[0], 'text'); }
    if (typeof o.nth === 'string' && /^first$/i.test(o.nth)) o.nth = 0;
    steps.push(o);
  });
  return { steps: lineAtTheEnd(zipByMenu(stepAsMenuItem(steps, notes), notes), notes), notes };
}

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
    if (kind === 'replace_text' && !has(o, 'find')) return `${at}: "find" is missing: the text that is there now, exactly`;
    if (kind === 'insert_text' && has(o, 'after') && has(o, 'before')) return `${at}: give "after" or "before", one of them: the text next to which it goes, exactly as it stands there`;
    if (/_text$/.test(kind) && typeof o.text !== 'string' && typeof o.text !== 'number') return `${at}: "text" is missing${kind === 'replace_text' ? ' (an empty "text" takes the found text out)' : ''}`;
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
