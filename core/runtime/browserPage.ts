/**
 * What a web page shows, read once and used for three questions: what the model is told about it, what may be pressed, and
 * whether a click sent the form. The elements come from the driver's semantic snapshot.
 */
export interface PageElement { ref: string; role: string; name: string; value: string; href: string; /** What the driver can do with it. */ actions: string[]; states: string }

const FIELD = /^(?:textbox|searchbox|spinbutton|combobox)$/i;
const BUTTON = /^(?:button|pushbutton|submit)$/i;
const CONTROL = /^(?:textbox|searchbox|spinbutton|combobox|listbox|option|checkbox|radio|switch|slider|button|pushbutton|submit)$/i;
/** Words on the page, not something to press. */
const ONLY_TEXT = /^(?:statictext|text|inlinetextbox|heading|paragraph|label|labeltext|legend|caption|strong|emphasis|listmarker)$/i;
const flat = (s: unknown) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : '');
const low = (s: string) => flat(s).toLowerCase();

/** Every element with a ref, once, in the order of the page. */
export function elementsOf(snapshot: unknown): PageElement[] {
  const out = new Map<string, PageElement>();
  const walk = (v: unknown, depth: number): void => {
    if (depth > 13 || v === null || typeof v !== 'object') return;
    if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return; }
    const o = v as Record<string, unknown>;
    if (typeof o.ref === 'string' && o.ref && !out.has(o.ref)) {
      out.set(o.ref, { ref: o.ref, role: flat(o.role), name: flat(o.name) || flat(o.label), value: flat(o.value), href: flat(o.href) || flat(o.url), actions: Array.isArray(o.actions) ? o.actions.map(String) : [], states: o.states === undefined ? '' : JSON.stringify(o.states) });
    }
    for (const [k, x] of Object.entries(o)) if (k !== 'states' && k !== 'actions') walk(x, depth + 1);
  };
  walk(snapshot, 0);
  return [...out.values()];
}
export const isField = (e: PageElement): boolean => FIELD.test(e.role);
export const isButton = (e: PageElement): boolean => BUTTON.test(e.role) && !e.actions.includes('upload');

export const elementLine = (e: PageElement): string => `[${e.ref}] ${e.role} ${e.name ? JSON.stringify(e.name.slice(0, 200)) : ''}${e.value && e.value !== e.name ? ` = ${JSON.stringify(e.value.slice(0, 200))}` : ''}${e.href ? ` -> ${e.href.slice(0, 160)}` : ''}`.replace(/\s+/g, ' ').trim();
const named = (e: PageElement) => Boolean(e.name || e.value) || CONTROL.test(e.role);

/**
 * The page as the model gets it. A query narrows the text, never the controls: a form without its button cannot be sent
 * (2026-12-23: "name, people, date, note" left the button out, and the model pressed the word "Name"). A query that fits
 * nothing gives the page, the controls first.
 */
export function pageLines(elements: readonly PageElement[], query = ''): string[] {
  const all = elements.filter(named);
  const words = low(query).split(/[\s,;]+/).filter((w) => w.length > 1);
  if (!words.length) return all.map(elementLine);
  const fits = (e: PageElement) => { const t = low(`${e.role} ${e.name} ${e.value}`); return words.some((w) => t.includes(w)); };
  const controls = (e: PageElement) => CONTROL.test(e.role) || e.actions.includes('upload');
  if (!all.some(fits)) return all.length ? [`(nothing on the page fits "${query.slice(0, 80)}"; this is the page, its controls first)`, ...[...all.filter(controls), ...all.filter((e) => !controls(e))].map(elementLine)] : [];
  const form = all.some(isField);
  return all.filter((e) => fits(e) || (form && controls(e))).map(elementLine);
}

/** Why this element cannot be pressed: it is only a word on the page, and the page has buttons. Null: it can, or nobody knows better. */
export function onlyText(target: { role: string; name: string; actions?: readonly string[] }, elements: Iterable<{ ref: string; role: string; name: string }>): string | null {
  if (!ONLY_TEXT.test(target.role) || target.actions?.includes('click')) return null;
  const buttons = new Map([...elements].filter((e) => BUTTON.test(e.role)).map((e) => [low(e.name), e]));
  if (!buttons.size) return null;
  return `"${target.name}" is only text on the page (${target.role}); a click on it presses nothing. The buttons there are: ${[...buttons.values()].slice(0, 12).map((e) => `${e.ref} "${e.name}"`).join(', ')}`;
}

export interface PageLook { url: string; elements: PageElement[] }
export interface Reaction {
  /** What shows that the page took it. Null: nothing does. */
  proof: string | null;
  /** The page says that something is wrong, and the form is still there with its values. */
  complaint?: string;
  /** Still on its way ("Sending..."): look again. */
  pending: boolean;
  /** The page's own words, without what stands in the fields: only these can be a receipt. */
  text: string;
}
const WRONG = /(?<!\p{L})(?:required|invalid|not valid|error|failed|missing|must|please (?:fill|enter|choose|select|check|correct)|pflichtfeld|ungültig|fehler|fehlt|bitte (?:geben|füllen|wählen|prüfen|ausfüllen))(?!\p{L})/iu;
const ON_ITS_WAY = /^(?:sending|submitting|loading|processing|please wait|wird gesendet|bitte warten|lädt)\b/i;
const address = (u: string) => u.replace(/#.*$/, '').replace(/\/$/, '');

/**
 * Whether a click sent the form, from the page right before it and after it. The values standing in the fields prove nothing: they
 * stood there before (2026-12-23: a click on the word "Name" was reported as a sent booking, because the form still showed it).
 * Proof is only what changed because of the click: another address, the form gone or empty, or new words on the page. The browser
 * lists what a field holds as text too; that copy is no new word.
 */
export function reactionTo(before: PageLook, after: PageLook): Reaction {
  const filled = before.elements.filter((e) => isField(e) && e.value);
  const still = filled.flatMap((f) => after.elements.filter((e) => isField(e) && low(e.name) === low(f.name)).slice(0, 1));
  const holds = still.some((e) => e.value);
  const copies = new Set([...before.elements, ...after.elements].filter(isField).map((e) => low(e.value)).filter(Boolean));
  const words = (look: PageLook) => look.elements.filter((e) => !isField(e)).map((e) => e.name || e.value).filter((w) => w && !(holds && copies.has(low(w))));
  const old = new Map<string, number>(); for (const w of words(before)) old.set(low(w), (old.get(low(w)) ?? 0) + 1);
  const fresh = words(after).filter((w) => { const n = old.get(low(w)) ?? 0; if (n) old.set(low(w), n - 1); return !n; });
  const news = [...new Set(fresh)].filter((w) => !ON_ITS_WAY.test(w));
  const pending = !news.length && fresh.length > 0;
  const said = news.slice(0, 4).map((w) => `"${w.slice(0, 120)}"`).join(', ');
  const moved = address(after.url) !== address(before.url) && Boolean(after.url);
  const complaint = holds && news.some((w) => WRONG.test(w)) ? news.filter((w) => WRONG.test(w)).slice(0, 4).map((w) => `"${w.slice(0, 160)}"`).join(', ') : undefined;
  const proof = complaint ? null : moved ? `the page is now ${after.url}` : filled.length && !still.length ? 'the form is gone' : filled.length && !holds ? 'the form is empty again' : said ? `new on the page: ${said}` : null;
  return { proof, ...(complaint ? { complaint } : {}), pending: pending && !proof, text: (holds && !moved ? news : words(after)).join('\n') };
}
/** Whether anything at all is different, a button's state included: for a click that sends no form. */
export function pageChanged(before: PageLook, after: PageLook): boolean {
  const print = (look: PageLook) => look.elements.map((e) => `${e.role}|${e.name}|${e.value}|${e.states.replace(/"?focus\w*"?(?::(?:true|false))?,?/g, '')}`).join('\n');
  return address(before.url) !== address(after.url) || print(before) !== print(after);
}
