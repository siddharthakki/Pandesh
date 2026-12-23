import type { CoreDatabase } from '../db/connection';
import { getMemoryFact, recallMemories } from '../domain/memory';
import type { CallVerification } from './turnOutcome';

/**
 * "Forget my seat preference." The model had the tool, said "I have forgotten your seat preference" and called nothing (five of
 * five tries, 2026-12-23): the tool wanted an id the person never says. Core now finds the fact from a few words, for the
 * model's call and for its own when the model made none. Exactly one fact must fit, and the card shows it before anything goes.
 */

/** Words that say "something you have stored", not which one. */
const GENERIC = new Set(('a an the my our your i me we you it its that this these those is are was am be to of for from on in at with about and or as what which who when where how do did have has had not '
  + 'fact facts memory memories thing things info information detail details preference preferences preferred prefer prefers favourite favorite said told tell say saved stored remembered remember know knew noted forget please anything something '
  + 'mein meine meinen meinem meiner der die das den dem ein eine einen ich mich mir du dir dein deine deinen deinem ist sind war dass was über ueber von aus auf im in am an zu für fuer und oder nicht vorliebe vorlieben lieblings gesagt gespeichert gemerkt weißt weisst').split(' '));

const words = (text: string): string[] => String(text ?? '').normalize('NFC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const telling = (text: string): string[] => [...new Set(words(text).filter((w) => !GENERIC.has(w) && (w.length > 1 || /\d/.test(w))))];
/** Same word, or one with another ending ("seat" / "seats", "allergy" / "allergies"). */
const same = (a: string, b: string): boolean => a === b || (Math.min(a.length, b.length) >= 4 && Math.abs(a.length - b.length) <= 3 && a.slice(0, Math.min(a.length, b.length) - 1) === b.slice(0, Math.min(a.length, b.length) - 1));

const LEAD = /^\s*(?:(?:hey\s+)?(?:pandesh|jarvis)\s*[,:]?\s+)?(?:please\s+|bitte\s+|(?:can|could|would)\s+you\s+(?:please\s+)?|(?:kannst|könntest)\s+du\s+(?:bitte\s+)?)?/i;
const FORGET = [
  /^forget\s+(?:about\s+)?((?:my|our|that\s+(?:i|i['’]m|my|we|our)|what\s+(?:i|you)\s+(?:said|told|know|knew|saved|stored|remember)\b[^.!?]*?\babout)\b[^.!?\n]*)$/i,
  /^(?:delete|remove|erase|drop)\s+([^.!?\n]+?)\s+from\s+(?:your\s+|the\s+)?memory$/i,
  /^vergiss\s*,?\s+(?:bitte\s+)?((?:mein\w*|unser\w*|dass\s+(?:ich|mein\w*|wir)|was\s+(?:ich|du)\b[^.!?]*?\büber)\b[^.!?\n]*)$/i,
  /^(?:lösch\w*|entfern\w*)\s+([^.!?\n]+?)\s+aus\s+(?:deinem\s+|dem\s+)?gedächtnis$/i,
];
/** A second wish, a part that stays, or everything at once: the model and the person sort that out, never this shortcut. */
const NOT_ONE_FACT = /\b(?:but|except|only\s+the|instead|and\s+(?:then|also|remember|save|tell|add|set|send|delete|make)|everything|all|aber|außer|nur|stattdessen|und\s+(?:dann|merk\w*|sag\w*|lösch\w*)|alles)\b|;/i;

/** What a plain request to forget one thing names, in the person's words; null when the message is anything else. */
export function forgetRequest(text: string): string | null {
  const t = String(text ?? '').trim();
  if (!t || t.length > 200 || t.includes('\n')) return null;
  const rest = t.replace(LEAD, '').replace(/[\s,]*(?:please|bitte)?\s*[.!?]*$/i, '');
  if (NOT_ONE_FACT.test(rest)) return null;
  for (const form of FORGET) { const m = form.exec(rest); if (m && telling(m[1]).length) return m[1].trim(); }
  return null;
}

export type ForgetTarget = { memoryId: string; text: string } | { candidates: Array<{ id: string; text: string }> };

/** The one active fact the words mean. Every telling word must be in the fact: deleting takes more than recalling, where any word will do. */
export function resolveForgetTarget(db: CoreDatabase, args: { memoryId?: unknown; about?: unknown }): ForgetTarget {
  const given = String(args.memoryId ?? '').trim();
  if (given) { try { const f = getMemoryFact(db, given); if (f.state === 'active') return { memoryId: f.id, text: String(f.displayValue ?? '') }; } catch { /* unknown id: found by words */ } }
  const wanted = telling(String(args.about ?? ''));
  if (!wanted.length) return { candidates: [] };
  const fits = recallMemories(db, { query: wanted.join(' ') }).entries.map((e) => e.memory)
    .filter((f) => { const has = words(`${f.subject} ${f.predicate} ${f.displayValue}`); return wanted.every((w) => has.some((h) => same(w, h))); })
    .map((f) => ({ id: f.id, text: String(f.displayValue ?? '') }));
  return fits.length === 1 ? { memoryId: fits[0].id, text: fits[0].text } : { candidates: fits.slice(0, 5) };
}

/** Reads the row back: it must be marked forgotten and hold nothing of the fact any more. */
export function verifyMemoryForget(db: CoreDatabase, memoryId: string, was: string): CallVerification {
  let row: ReturnType<typeof getMemoryFact> | null = null;
  try { row = getMemoryFact(db, memoryId); } catch { row = null; }
  const gone = row?.state === 'forgotten'; const scrubbed = !row || !was || String(row.displayValue ?? '') !== was;
  const checks = [{ name: 'fact_forgotten', ok: Boolean(gone), detail: row?.state ?? 'no such memory' }, { name: 'text_removed', ok: scrubbed }];
  return gone && scrubbed ? { ok: true, checks } : { ok: false, checks, detail: `memory ${memoryId} is still there` };
}

/** What is said when the words fit no fact, or more than one. */
export function forgetNotSettled(candidates: ReadonlyArray<{ text: string }>): string {
  return candidates.length ? `${candidates.length} saved facts fit those words, so nothing was forgotten yet.` : 'no saved fact fits those words, so nothing was forgotten.';
}
