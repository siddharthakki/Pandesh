/**
 * What the JUGAAD app on the person's phone shares with Pandesh: the shopping list, the pantry, tasks, events, bills, contracts and budgets.
 *
 * JUGAAD stays the owner of these records; here is a copy to answer from. The phone always sends a group as a whole ("this is the shopping list now"),
 * so the same message twice changes nothing, a lost one is made good by the next, and what is gone on the phone is gone here. A group that is switched
 * off in JUGAAD arrives empty. Only the fields below are taken, and a run of digits that looks like an account or a card never gets in.
 *
 * They lie in companion_records beside Pandesh's own, marked `jugaad`: they are never sent back to a phone.
 */
import type { CoreDatabase } from '../db/connection';
import { CoreError } from './errors';
import { nowIso, newId } from './ids';
import { latestCompanionRevision, listCompanionDevices, upsertCompanionRecord } from './companionSync';

type FieldType = 'text' | 'day' | 'moment' | 'cents' | 'number' | 'flag';
interface KindRule { label: string; fields: Record<string, FieldType>; name: string; /** The day that "in the next 30 days" looks at. */ when?: string }
export const PHONE_RECORD_KINDS = {
  shopping_item: { label: 'Shopping list', name: 'name', fields: { name: 'text', quantity: 'text' } },
  pantry_item: { label: 'Pantry', name: 'name', when: 'bestBefore', fields: { name: 'text', category: 'text', quantity: 'number', bestBefore: 'day' } },
  task: { label: 'Tasks', name: 'title', when: 'due', fields: { title: 'text', due: 'moment', status: 'text', person: 'text' } },
  event: { label: 'Events', name: 'title', when: 'start', fields: { title: 'text', start: 'moment', end: 'moment', place: 'text', person: 'text' } },
  bill: { label: 'Recurring bills', name: 'name', fields: { name: 'text', amountCents: 'cents', category: 'text', lastSeen: 'day', active: 'flag' } },
  contract: { label: 'Contracts', name: 'title', when: 'ends', fields: { title: 'text', ends: 'day', noticeDays: 'number', monthlyCents: 'cents' } },
  budget: { label: 'Budgets', name: 'category', fields: { category: 'text', limitCents: 'cents' } },
} as const satisfies Record<string, KindRule>;
export type PhoneRecordKind = keyof typeof PHONE_RECORD_KINDS;
export const isPhoneRecordKind = (k: unknown): k is PhoneRecordKind => typeof k === 'string' && Object.hasOwn(PHONE_RECORD_KINDS, k);

/** What Pandesh may put into JUGAAD: new things the person can take away again with one tap. */
export const ADDABLE: readonly PhoneRecordKind[] = ['shopping_item', 'task', 'event'];

export const MOST_RECORDS = 500;
const ITEM_ID = /^[A-Za-z0-9_.-]{1,80}$/;
/** IBAN, card and account numbers: letters and two digits with a long tail, or 12 and more digits in a row. */
const NUMBER_TO_HIDE = /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,7}(?:[ ]?[A-Z0-9]{1,4})?\b|\d(?:[ -]?\d){11,}/g;
const DAY = /^\d{4}-\d{2}-\d{2}$/; const MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?$/;

function field(kind: PhoneRecordKind, key: string, type: FieldType, v: unknown): unknown {
  const bad = (): never => { throw new CoreError('invalid_request', `${kind}.${key} is not a ${type}`); };
  if (type === 'flag') return typeof v === 'boolean' ? v : bad();
  if (type === 'number' || type === 'cents') return typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 1e11 && (type === 'number' || Number.isInteger(v)) ? v : bad();
  if (typeof v !== 'string') return bad();
  if (type === 'day') return DAY.test(v) && Number.isFinite(Date.parse(v)) ? v : bad();
  if (type === 'moment') return (DAY.test(v) || MOMENT.test(v)) && Number.isFinite(Date.parse(v)) ? v : bad();
  return v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(NUMBER_TO_HIDE, '(number left out)').trim().slice(0, 200);
}

/** The fields of one record, checked: an unknown one is refused by name, not dropped in silence, so a mistake in the app shows at once. */
export function phoneRecordFields(kind: PhoneRecordKind, raw: Record<string, unknown>): Record<string, unknown> {
  const rule: KindRule = PHONE_RECORD_KINDS[kind]; const out: Record<string, unknown> = {};
  for (const [key, type] of Object.entries(rule.fields)) if (raw[key] !== undefined && raw[key] !== null && raw[key] !== '') out[key] = field(kind, key, type, raw[key]);
  const unknown = Object.keys(raw).filter((k) => k !== 'id' && !Object.hasOwn(rule.fields, k));
  if (unknown.length) throw new CoreError('invalid_request', `${kind} has no field "${unknown[0]!.slice(0, 40)}"`);
  if (!out[rule.name]) throw new CoreError('invalid_request', `${kind} needs ${rule.name}`);
  return out;
}

const prefix = (householdId: string, deviceId: string, kind: PhoneRecordKind) => `${householdId}:phone:${deviceId}:${kind}:`;

/** One group of one phone, as it is now. All or nothing: a wrong record changes nothing. */
export function replacePhoneRecords(db: CoreDatabase, householdId: string, deviceId: string, kind: unknown, items: unknown): { kept: number; changed: number; removed: number } {
  if (!isPhoneRecordKind(kind)) throw new CoreError('invalid_request', `unknown kind ${String(kind).slice(0, 40)}`);
  if (!Array.isArray(items) || items.length > MOST_RECORDS) throw new CoreError('invalid_request', `items must be a list of at most ${MOST_RECORDS}`);
  const start = prefix(householdId, deviceId, kind); const now = new Map<string, Record<string, unknown>>();
  for (const it of items as Record<string, unknown>[]) {
    if (!it || typeof it !== 'object' || !ITEM_ID.test(String(it.id ?? ''))) throw new CoreError('invalid_request', `${kind}: every item needs an id`);
    now.set(start + String(it.id), phoneRecordFields(kind, it));
  }
  return db.transaction(() => {
    const had = new Map(db.all<{ recordId: string; payloadJson: string }>("SELECT recordId, payloadJson FROM companion_records WHERE sourceOfTruth = 'jugaad' AND kind = ? AND substr(recordId, 1, ?) = ?", [kind, start.length, start]).map((r) => [r.recordId, r.payloadJson]));
    let changed = 0; let removed = 0;
    for (const [id, payload] of now) if (had.get(id) !== JSON.stringify(payload)) { upsertCompanionRecord(db, { recordId: id, kind, payload, sourceOfTruth: 'jugaad' }); changed += 1; }
    // Nobody fetches these, so nothing needs to be told that they are gone: the copy goes altogether.
    for (const id of had.keys()) if (!now.has(id)) { db.run('DELETE FROM companion_records WHERE recordId = ?', [id]); removed += 1; }
    return { kept: now.size, changed, removed };
  });
}

export interface PhoneRecord { kind: PhoneRecordKind; deviceId: string; fields: Record<string, unknown> }

/** The records of every phone that is still paired. */
export function listPhoneRecords(db: CoreDatabase, kinds: readonly PhoneRecordKind[] = Object.keys(PHONE_RECORD_KINDS) as PhoneRecordKind[]): PhoneRecord[] {
  const paired = new Set(listCompanionDevices(db).filter((d) => !d.revokedAt).map((d) => d.id));
  return db.all<{ recordId: string; kind: string; payloadJson: string }>(`SELECT recordId, kind, payloadJson FROM companion_records WHERE sourceOfTruth = 'jugaad' AND deleted = 0 AND kind IN (${kinds.map(() => '?').join(',') || "''"}) ORDER BY rowid`, [...kinds])
    .map((r) => ({ kind: r.kind as PhoneRecordKind, deviceId: r.recordId.split(':')[2] ?? '', fields: JSON.parse(r.payloadJson) as Record<string, unknown> }))
    .filter((r) => paired.has(r.deviceId));
}

/** A phone that is unpaired takes its records with it. */
export function forgetPhoneRecords(db: CoreDatabase, deviceId: string): number {
  return db.transaction(() => {
    const ids = db.all<{ recordId: string }>("SELECT recordId FROM companion_records WHERE sourceOfTruth = 'jugaad'").map((r) => r.recordId).filter((id) => id.split(':')[2] === deviceId);
    for (const id of ids) db.run('DELETE FROM companion_records WHERE recordId = ?', [id]);
    return ids.length;
  });
}

/** The same day, and the same time when both name one: the phone gives a day without a time nine in the morning. */
function sameTime(a: unknown, b: unknown): boolean {
  const x = String(a ?? ''); const y = String(b ?? '');
  return x.slice(0, 10) === y.slice(0, 10) && (x.length < 16 || y.length < 16 || x.slice(0, 16) === y.slice(0, 16));
}

/** Something new for JUGAAD. It waits for the phone's next look; the phone puts it into its own list and says so. */
export function addToPhone(db: CoreDatabase, householdId: string, kind: PhoneRecordKind, raw: Record<string, unknown>): { added: boolean; name: string } {
  if (!ADDABLE.includes(kind)) throw new CoreError('invalid_request', `Pandesh can add ${ADDABLE.join(', ')} to JUGAAD, not ${kind}`);
  const fields = phoneRecordFields(kind, raw); const rule: KindRule = PHONE_RECORD_KINDS[kind]; const name = String(fields[rule.name]);
  if (kind === 'event' && !fields.start) throw new CoreError('invalid_request', `"${name}": an event needs a start, such as 2027-03-01T18:30`);
  const same = (f: Record<string, unknown>) => String(f[rule.name] ?? '').toLowerCase() === name.toLowerCase() && (!rule.when || sameTime(f[rule.when], fields[rule.when]));
  const waiting = db.all<{ payloadJson: string }>("SELECT payloadJson FROM companion_records WHERE kind = 'new_item' AND deleted = 0 AND substr(recordId, 1, ?) = ?", [householdId.length, householdId])
    .map((r) => JSON.parse(r.payloadJson) as { kind: string; fields: Record<string, unknown> }).filter((p) => p.kind === kind).map((p) => p.fields);
  if ([...waiting, ...listPhoneRecords(db, [kind]).map((r) => r.fields)].some(same)) return { added: false, name };
  upsertCompanionRecord(db, { recordId: `${householdId}:new:${newId('item')}`, kind: 'new_item', payload: { kind, fields, addedAt: nowIso() } });
  return { added: true, name };
}

/** The phone has put the item into its own list; from now on it comes back with the list itself. */
export function phoneTookItem(db: CoreDatabase, recordId: string): void {
  db.run("UPDATE companion_records SET deleted = 1, revision = ?, updatedAt = ? WHERE recordId = ? AND kind = 'new_item' AND deleted = 0", [latestCompanionRevision(db) + 1, nowIso(), recordId]);
}

const money = (cents: unknown) => `${(Number(cents) / 100).toFixed(2)} EUR`;
const dayOf = (v: unknown) => String(v ?? '').slice(0, 10);
function lastDayToCancel(f: Record<string, unknown>): string | null {
  if (!f.ends || typeof f.noticeDays !== 'number') return null;
  const d = new Date(`${String(f.ends)}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - f.noticeDays); return d.toISOString().slice(0, 10);
}

function line(r: PhoneRecord, today: string): string {
  const f = r.fields; const parts: string[] = [];
  switch (r.kind) {
    case 'shopping_item': return `- ${f.name}${f.quantity ? ` (${f.quantity})` : ''}`;
    case 'pantry_item': return `- ${f.name}${typeof f.quantity === 'number' ? `, ${f.quantity}` : ''}${f.bestBefore ? `, best before ${f.bestBefore}${String(f.bestBefore) < today ? ' (past)' : ''}` : ''}`;
    case 'task': return `- ${f.title}${f.due ? `, due ${f.due}` : ''}${f.status ? `, ${f.status}` : ''}${f.person ? `, for ${f.person}` : ''}`;
    case 'event': return `- ${f.title}${f.start ? `, ${f.start}${f.end ? ` to ${f.end}` : ''}` : ''}${f.place ? `, ${f.place}` : ''}${f.person ? `, with ${f.person}` : ''}`;
    case 'bill': if (f.amountCents !== undefined) parts.push(money(f.amountCents)); if (f.category) parts.push(String(f.category)); if (f.lastSeen) parts.push(`last seen ${f.lastSeen}`); if (f.active === false) parts.push('no longer active'); break;
    case 'contract': { if (f.monthlyCents !== undefined) parts.push(`${money(f.monthlyCents)} a month`); if (f.ends) parts.push(`ends ${f.ends}`); const last = lastDayToCancel(f); if (last) parts.push(`cancel by ${last}${last < today ? ' (that day is over)' : ''}, ${f.noticeDays} days' notice`); break; }
    case 'budget': return `- ${f.category}: limit ${money(f.limitCents ?? 0)}`;
  }
  return `- ${f.name ?? f.title}${parts.length ? `: ${parts.join(', ')}` : ''}`;
}

/** The answer of the chat tool: what is there, from which moment, and plainly when a group is empty or was never shared. */
export function renderPhoneRecords(db: CoreDatabase, input: { kinds?: readonly PhoneRecordKind[]; query?: string; withinDays?: number; now?: number } = {}): string {
  const phones = listCompanionDevices(db).filter((d) => !d.revokedAt);
  if (!phones.length) return 'No JUGAAD phone is paired with this PC, so there is nothing of it here.';
  const today = new Date(input.now ?? Date.now()).toISOString().slice(0, 10);
  const until = input.withinDays ? new Date((input.now ?? Date.now()) + input.withinDays * 86_400_000).toISOString().slice(0, 10) : null;
  const words = (input.query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const kinds = input.kinds?.length ? input.kinds : (Object.keys(PHONE_RECORD_KINDS) as PhoneRecordKind[]); const all = listPhoneRecords(db, kinds);
  const out: string[] = [];
  for (const kind of kinds) {
    const rule: KindRule = PHONE_RECORD_KINDS[kind]; const own = all.filter((r) => r.kind === kind);
    if (!own.length) { if (input.kinds?.length) out.push(`${rule.label}: nothing here. Either it is empty in JUGAAD, or it is not shared with Pandesh.`); continue; }
    const day = (r: PhoneRecord) => (kind === 'contract' ? lastDayToCancel(r.fields) ?? dayOf(r.fields.ends) : rule.when ? dayOf(r.fields[rule.when]) : '');
    const hits = own.filter((r) => words.every((w) => Object.values(r.fields).join(' ').toLowerCase().includes(w)) && (!until || !rule.when || (day(r) >= today && day(r) <= until)))
      .sort((a, b) => (day(a) || '9999').localeCompare(day(b) || '9999'));
    out.push(`${rule.label} (${hits.length === own.length ? own.length : `${hits.length} of ${own.length}`}):${hits.length ? `\n${hits.slice(0, 80).map((r) => line(r, today)).join('\n')}${hits.length > 80 ? `\n(${hits.length - 80} more; ask with a query)` : ''}` : ' none of them matches.'}`);
  }
  const seen = phones.map((d) => d.lastSeenAt).filter(Boolean).sort().at(-1);
  return `${out.join('\n\n') || 'JUGAAD has shared nothing with Pandesh yet. It is switched on in JUGAAD, under Pandesh.'}\n\nFrom JUGAAD on the phone, as of its last contact ${seen ?? '(never)'}. Later changes on the phone are not in here.`;
}
