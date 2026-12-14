/**
 * Spoken or typed skill commands, as a small typed table (not more regex branches in jarvisCommands.ts):
 *
 *   "what skills have you learned (today)"         -> says what was learned
 *   "show me what you learned today"                -> opens the Skills section, filtered to today
 *   "save this as a skill"                          -> a draft from the last VERIFIED task of this chat
 *   "use the skill <name>" / "do it the same way as last time" -> that skill's guidance for the NEXT turn only
 *   "forget this skill <name>" / "forget the skill <name>"     -> asks "yes?" aloud, then moves it to the recycle folder
 *
 * A message only counts when the whole message is the command (jarvisCommands normalises the wake word and "please"
 * first). Nothing here widens a permission: a skill is advice, and every step still asks the way it always did.
 */

export type SkillCommand =
  | { action: 'learned'; today: boolean }
  | { action: 'show_today' }
  | { action: 'save_last' }
  | { action: 'use'; name: string }
  | { action: 'use_last' }
  | { action: 'forget'; name: string }
  /** A reply to a question this host asked ("yes", "no", or a name). Only built while a question is open. */
  | { action: 'answer'; text: string };

interface TableEntry { test: RegExp; build: (m: RegExpExecArray) => SkillCommand | null }

const clean = (s: string): string => s.replace(/^(?:the|a|an|my|your)\s+/, '').replace(/\s+(?:skill|please)$/, '').trim();
const named = (action: 'use' | 'forget') => (m: RegExpExecArray): SkillCommand | null => {
  const name = clean(m[1] ?? '');
  return name && name.split(' ').length <= 8 ? { action, name } : null;
};

export const SKILL_COMMAND_TABLE: ReadonlyArray<TableEntry> = [
  { test: /^(?:what|which) skills (?:have|did) you (?:learned?|learnt|picked up|saved)(?: so far)?$/, build: () => ({ action: 'learned', today: false }) },
  { test: /^(?:what|which) skills (?:have|did) you (?:learned?|learnt|picked up|saved) today$/, build: () => ({ action: 'learned', today: true }) },
  { test: /^what (?:have|did) you (?:learned?|learnt) today$/, build: () => ({ action: 'learned', today: true }) },
  { test: /^(?:show|open|let me see|bring up) (?:me )?(?:what you (?:have )?(?:learned?|learnt) today|(?:the )?skills you (?:have )?(?:learned?|learnt) today|today'?s skills)$/, build: () => ({ action: 'show_today' }) },
  { test: /^(?:save|keep|remember|store) (?:this|that|it) (?:as )?(?:a |an |my )?(?:new )?skill$/, build: () => ({ action: 'save_last' }) },
  { test: /^(?:do it|do that|do this|go) (?:the )?same (?:way|as) (?:as )?(?:last time|before|the last time)$/, build: () => ({ action: 'use_last' }) },
  { test: /^(?:do it|do that|do this) (?:the )?(?:same|that) way again$/, build: () => ({ action: 'use_last' }) },
  { test: /^(?:use|apply|follow|run) (?:the )?skill (.+)$/, build: named('use') },
  { test: /^(?:use|apply|follow) (?:the |my )?(.+?) skill(?: for this| for the next one| next)?$/, build: named('use') },
  { test: /^(?:forget|delete|remove|drop) (?:this |that |the )?skill (.+)$/, build: named('forget') },
  { test: /^(?:forget|delete|remove|drop) (?:the |my )?(.+?) skill$/, build: named('forget') },
];

export function parseSkillCommand(normalized: string): SkillCommand | null {
  for (const entry of SKILL_COMMAND_TABLE) {
    const m = entry.test.exec(normalized);
    if (m) { const built = entry.build(m); if (built) return built; }
  }
  return null;
}

export interface SkillListItem { id: string; name: string; status: string; learnedAt?: string | null }

const words = (s: string): string[] => s.toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').split(/[\s-]+/).filter((w) => w.length > 0);

/**
 * The skill a spoken name means: exact id or name first, then the one whose id/name contains every spoken word. Several matches
 * are returned so the host can ask which one; none means none.
 */
export function resolveSkillName(spoken: string, skills: readonly SkillListItem[]): { kind: 'one'; skill: SkillListItem } | { kind: 'many'; skills: SkillListItem[] } | { kind: 'none' } {
  const want = words(spoken);
  if (!want.length) return { kind: 'none' };
  const flat = (s: string) => words(s).join(' ');
  const exact = skills.filter((s) => flat(s.id) === want.join(' ') || flat(s.name) === want.join(' '));
  if (exact.length === 1) return { kind: 'one', skill: exact[0] };
  const pool = exact.length ? exact : skills.filter((s) => { const hay = new Set([...words(s.id), ...words(s.name)]); return want.every((w) => hay.has(w) || [...hay].some((h) => h.startsWith(w) && w.length >= 3)); });
  if (pool.length === 1) return { kind: 'one', skill: pool[0] };
  return pool.length ? { kind: 'many', skills: pool.slice(0, 5) } : { kind: 'none' };
}

export function parseYesNo(text: string): 'yes' | 'no' | null {
  const s = text.trim().toLowerCase().replace(/[.!?,]+$/g, '');
  if (/^(?:yes|yeah|yep|yup|sure|ok|okay|do it|go ahead|please do|confirm|correct|affirmative)$/.test(s)) return 'yes';
  if (/^(?:no|nope|nah|don'?t|do not|cancel|stop|never ?mind|negative)$/.test(s)) return 'no';
  return null;
}

/** "the first one" / "second" / "1" / a name from the list the host just read out. */
export function pickFromChoices(text: string, choices: readonly SkillListItem[]): SkillListItem | null {
  const s = text.trim().toLowerCase().replace(/[.!?,]+$/g, '');
  const ordinals: Record<string, number> = { first: 0, '1': 0, one: 0, second: 1, '2': 1, two: 1, third: 2, '3': 2, three: 2, fourth: 3, '4': 3, fifth: 4, '5': 4 };
  const m = /^(?:the )?(first|second|third|fourth|fifth|one|two|three|\d)(?: one)?$/.exec(s);
  if (m && ordinals[m[1]] !== undefined) return choices[ordinals[m[1]]] ?? null;
  const r = resolveSkillName(s, choices);
  return r.kind === 'one' ? r.skill : null;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** True when an ISO time falls on the same local calendar day as `now`. */
export function isToday(iso: string | null | undefined, now = new Date()): boolean {
  if (!iso) return false;
  const t = new Date(iso);
  return t.getFullYear() === now.getFullYear() && t.getMonth() === now.getMonth() && t.getDate() === now.getDate();
}

/** What the host says for "what skills have you learned". Only learned skills and suggestions count. */
export function learnedSummary(items: readonly SkillListItem[], today: boolean, now = new Date()): string {
  const mine = items.filter((s) => s.status === 'learned' || s.status === 'suggested' || s.status === 'needs_repair');
  const list = today ? mine.filter((s) => isToday(s.learnedAt, now)) : mine;
  if (!list.length) return today ? 'I have not learned any skill today.' : 'I have not learned any skill yet.';
  const active = list.filter((s) => s.status === 'learned');
  const drafts = list.filter((s) => s.status !== 'learned');
  const names = (l: readonly SkillListItem[]) => l.slice(0, 4).map((s) => s.name.replace(/^Learned:\s*/i, '') || s.id).join('; ');
  const parts: string[] = [];
  if (active.length) parts.push(`${plural(active.length, 'skill is', 'skills are')} on: ${names(active)}`);
  if (drafts.length) parts.push(`${plural(drafts.length, 'suggestion is', 'suggestions are')} waiting for your yes: ${names(drafts)}`);
  return `${today ? 'Today' : 'So far'}, ${parts.join('. ')}.`;
}
