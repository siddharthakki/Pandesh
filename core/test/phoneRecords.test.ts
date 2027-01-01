import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { finalPath } from '../attachments/storage';
import { createPendingAttachment, finalizeAttachment, linkAttachmentsToMessage } from '../domain/attachments';
import { appendMessage, createConversation } from '../domain/conversations';
import { openCoreDatabase } from '../db/openCore';
import type { CoreDatabase } from '../db/connection';
import { CompanionServerController, writeCompanionSettings } from '../api/companionServer';
import { listCompanionRecords, revokeCompanionDevice } from '../domain/companionSync';
import { forgetPhoneRecords, listPhoneRecords, phoneRecordFields, renderPhoneRecords } from '../domain/phoneRecords';
import { checkToolCallAgainstMutationPolicy } from '../domain/mutationPolicy';
import { attachDevice, createHousehold, detachDevice, householdOfDevice } from '../runtime/jugaad/households';
import { createHouseholdCapabilityAdapter } from '../runtime/householdCapability';
import { closeHouseholdIndexes } from '../runtime/jugaad/documentIndex';
import { Phone, freePort, protector } from './helpers/jugaadPhone';

const LIST = [{ id: '1', name: 'Oat milk', quantity: '2 packs' }, { id: '2', name: 'Bread' }];

describe('what JUGAAD shares with Pandesh, over the real line to the phone', () => {
  let dir: string; let db: CoreDatabase; let controller: CompanionServerController; let port: number; let home: string;
  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'phonerec-')); ({ db } = openCoreDatabase(path.join(dir, 'core.db')));
    port = await freePort(); writeCompanionSettings(dir, { enabled: true, bind: 'loopback', port });
    controller = new CompanionServerController(db, dir, () => undefined, protector()); await controller.apply();
    home = createHousehold(dir, 'Test home').id;
  });
  afterEach(async () => { await controller.close(); closeHouseholdIndexes(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const phone = async (id: string, household: string | null = home) => { const p = new Phone(port, dir, id); await p.pair(); if (household) attachDevice(dir, id, household); else detachDevice(dir, id); return p; };
  const tool = async (name: string, args: Record<string, unknown> = {}, chat = 'c1') => {
    const r = await createHouseholdCapabilityAdapter({ db, dataDir: dir }).run({ id: 't1', name, arguments: args } as never, { correlationId: chat } as never);
    return JSON.stringify(r);
  };

  it('a group arrives, is answered from, and the same again changes nothing', async () => {
    const p = await phone('phone-share-1');
    expect((await p.call('records.put', { kind: 'shopping_item', items: LIST })).result).toEqual({ kept: 2, changed: 2, removed: 0 });
    for (let i = 0; i < 20; i += 1) expect((await p.call('records.put', { kind: 'shopping_item', items: LIST })).result).toEqual({ kept: 2, changed: 0, removed: 0 });
    const said = await tool('jugaad_records', { kinds: ['shopping_item'] });
    expect(said).toContain('Oat milk (2 packs)'); expect(said).toContain('Bread'); expect(said).toContain('last contact');
  });

  it('what is gone on the phone is gone here, and a group switched off leaves nothing behind', async () => {
    const p = await phone('phone-share-2');
    await p.call('records.put', { kind: 'shopping_item', items: LIST });
    await p.call('records.put', { kind: 'task', items: [{ id: 'a', title: 'Water the plants' }] });
    expect((await p.call('records.put', { kind: 'shopping_item', items: [LIST[1]] })).result).toMatchObject({ removed: 1 });
    expect((await p.call('records.put', { kind: 'shopping_item', items: [] })).result).toMatchObject({ kept: 0, removed: 1 });
    expect(db.all("SELECT recordId FROM companion_records WHERE kind = 'shopping_item'")).toEqual([]);
    expect(listPhoneRecords(db).map((r) => r.fields.title)).toEqual(['Water the plants']);
  });

  it('a wrong record changes nothing, and an unknown field or kind is refused by name', async () => {
    const p = await phone('phone-share-3');
    await p.call('records.put', { kind: 'shopping_item', items: LIST });
    for (const [kind, items] of [['shopping_item', [{ id: '9', name: 'Tea' }, { id: '10', name: 'Salt', note: 'secret' }]], ['shopping_item', [{ id: '9' }]], ['shopping_item', [{ name: 'Tea' }]], ['shopping_item', 'Tea'],
      ['transaction', [{ id: '1', name: 'x' }]], ['bill', [{ id: '1', name: 'Power', amountCents: '12' }]], ['contract', [{ id: '1', title: 'Gym', ends: '2027-02-31x' }]], ['toString', []]] as const) {
      expect((await p.call('records.put', { kind, items: items as never })).ok).toBe(false);
    }
    expect((await p.call('records.put', { kind: 'shopping_item', items: [{ id: '10', name: 'Salt', note: 'secret' }] })).error).toContain('"note"');
    expect(listPhoneRecords(db).map((r) => r.fields.name)).toEqual(['Oat milk', 'Bread']);
  });

  it('account and card numbers never get in; amounts, dates and ordinary numbers do', () => {
    expect(phoneRecordFields('bill', { name: 'Power DE02 1203 0000 0000 2020 51' }).name).toBe('Power (number left out)');
    expect(phoneRecordFields('bill', { name: 'Power DE02120300000000202051' }).name).toBe('Power (number left out)');
    expect(phoneRecordFields('bill', { name: 'Card 4111 1111 1111 1111' }).name).toBe('Card (number left out)');
    expect(phoneRecordFields('event', { title: 'Call 030 1234567 on 12.03.2027 at 14:30', start: '2027-03-12T14:30' })).toEqual({ title: 'Call 030 1234567 on 12.03.2027 at 14:30', start: '2027-03-12T14:30' });
  });

  it('a phone outside the household gets and gives nothing, and none of it goes back to a phone', async () => {
    const p = await phone('phone-share-4'); const stranger = await phone('phone-stranger', null); const other = await phone('phone-other-home', createHousehold(dir, 'Other home').id);
    await p.call('records.put', { kind: 'shopping_item', items: LIST });
    expect((await stranger.call('records.put', { kind: 'shopping_item', items: LIST })).ok).toBe(false);
    for (const one of [p, stranger, other]) expect((await one.call('pull', { since: 0 })).result.records).toEqual([]);
    expect(listCompanionRecords(db)).toEqual([]);
    const recordId = String(db.get<{ recordId: string }>("SELECT recordId FROM companion_records WHERE kind = 'shopping_item'")!.recordId);
    expect((await p.call('push', { ops: [{ opId: 'op-resolve-1', op: 'resolve', recordId }] })).result.results[0].result).toBe('rejected');
  });

  it('an unpaired phone takes its records with it', async () => {
    const p = await phone('phone-share-5'); await p.call('records.put', { kind: 'shopping_item', items: LIST });
    revokeCompanionDevice(db, 'phone-share-5');
    expect(listPhoneRecords(db)).toEqual([]);
    expect(forgetPhoneRecords(db, 'phone-share-5')).toBe(2);
    expect(await tool('jugaad_records')).toContain('No JUGAAD phone is paired');
  });

  it('Pandesh adds something: the phone fetches it once, takes it, and it comes back as its own', async () => {
    const p = await phone('phone-add-1'); await p.call('records.put', { kind: 'shopping_item', items: LIST });
    const said = await tool('jugaad_add', { kind: 'shopping_item', items: [{ name: 'Eggs', quantity: '10' }, { name: 'bread' }] });
    expect(said).toContain('On its way to JUGAAD (Shopping list): Eggs'); expect(said).toContain('Already there: bread');
    expect(await tool('jugaad_add', { kind: 'shopping_item', items: [{ name: 'eggs' }] })).toContain('Nothing new was added');
    const [rec] = (await p.call('pull', { since: 0 })).result.records.filter((r: { deleted: boolean }) => !r.deleted);
    expect(rec).toMatchObject({ kind: 'new_item', payload: { kind: 'shopping_item', fields: { name: 'Eggs', quantity: '10' } } });
    const ack = { opId: 'op-took-eggs-1', op: 'ack', recordId: rec.recordId };
    expect((await p.call('push', { ops: [ack] })).result.results[0].result).toBe('applied');
    expect((await p.call('push', { ops: [ack] })).result.results[0].result).toBe('duplicate');
    expect((await p.call('pull', { since: 0 })).result.records.filter((r: { deleted: boolean }) => !r.deleted)).toEqual([]);
    await p.call('records.put', { kind: 'shopping_item', items: [...LIST, { id: '3', name: 'Eggs', quantity: '10' }] });
    expect(await tool('jugaad_add', { kind: 'shopping_item', items: [{ name: 'Eggs' }] })).toContain('Nothing new was added');
  });

  it('another household neither sees nor takes it, and without a household or for a bill nothing is added', async () => {
    await phone('phone-add-2'); await tool('jugaad_add', { kind: 'task', items: [{ title: 'Call the plumber', due: '2027-03-01' }] });
    const recordId = String(db.get<{ recordId: string }>("SELECT recordId FROM companion_records WHERE kind = 'new_item'")!.recordId);
    const other = await phone('phone-add-3', createHousehold(dir, 'Other home').id);
    expect((await other.call('pull', { since: 0 })).result.records).toEqual([]);
    expect((await other.call('push', { ops: [{ opId: 'op-steal-0001', op: 'ack', recordId }] })).result.results[0].result).toBe('rejected');
    expect(await tool('jugaad_add', { kind: 'task', items: [{ title: 'Another' }] })).toContain('more than one household');
    expect(await tool('jugaad_add', { kind: 'bill', items: [{ name: 'Power' }] })).toContain('kind must be');
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM companion_records WHERE kind = 'new_item'")!.n).toBe(1);
  });

  it('a phone belongs to the only household by itself; with two, the owner decides', async () => {
    const first = new Phone(port, dir, 'phone-auto-1'); await first.pair();
    expect(householdOfDevice(dir, 'phone-auto-1')).toBe(home);
    createHousehold(dir, 'Other home');
    const second = new Phone(port, dir, 'phone-auto-2'); await second.pair();
    expect(householdOfDevice(dir, 'phone-auto-2')).toBeNull();
  });

  it('an event needs a start, and the same task with its time filled in by the phone is the same', async () => {
    const p = await phone('phone-add-4');
    expect(await tool('jugaad_add', { kind: 'event', items: [{ title: 'School play' }] })).toContain('needs a start');
    await p.call('records.put', { kind: 'task', items: [{ id: 't', title: 'Call the plumber', due: '2027-03-01T09:00' }] });
    expect(await tool('jugaad_add', { kind: 'task', items: [{ title: 'call the plumber', due: '2027-03-01' }] })).toContain('Already there');
    expect(await tool('jugaad_add', { kind: 'task', items: [{ title: 'Call the plumber', due: '2027-03-02' }] })).toContain('On its way');
  });

  it('says what ends soon, with the last day to cancel, and admits what is not shared', async () => {
    const p = await phone('phone-ask-1');
    await p.call('records.put', { kind: 'contract', items: [{ id: '1', title: 'Gym', ends: '2027-04-30', noticeDays: 30, monthlyCents: 2999 }, { id: '2', title: 'Phone plan', ends: '2028-01-31' }] });
    const now = Date.parse('2027-03-10T12:00:00Z'); const soon = renderPhoneRecords(db, { kinds: ['contract', 'budget'], withinDays: 30, now });
    expect(soon).toContain('Contracts (1 of 2)'); expect(soon).toContain('Gym: 29.99 EUR a month, ends 2027-04-30, cancel by 2027-03-31'); expect(soon).not.toContain('Phone plan');
    expect(soon).toContain('Budgets: nothing here');
    expect(renderPhoneRecords(db, { kinds: ['contract'], query: 'phone', now })).toContain('Phone plan');
    expect(renderPhoneRecords(db, { kinds: ['contract'], now: Date.parse('2027-04-10T12:00:00Z') })).toContain('that day is over');
  });

  it('adding needs no card, but a turn that may change nothing cannot do it', () => {
    const a = createHouseholdCapabilityAdapter({ db, dataDir: dir }); const risk = (t: string) => a.classify(t);
    expect([risk('jugaad_records'), risk('jugaad_add'), risk('jugaad_send')]).toEqual(['read_only', 'read_only', 'consequential']);
    const may = (name: string) => checkToolCallAgainstMutationPolicy('denied', { name, arguments: {} }, risk as never).allowed;
    expect([may('jugaad_records'), may('jugaad_add')]).toEqual([true, false]);
  });

  const attach = (chat: string, name: string, text: string) => {
    const a = createPendingAttachment(db, { conversationId: chat, originalName: name, declaredMimeType: 'text/plain', kind: 'document', byteSize: text.length, actor: 'test' });
    const file = finalPath(dir, chat, a.id); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text);
    finalizeAttachment(db, a.id, { detectedMimeType: 'text/plain', sha256: 'x', byteSize: text.length, storageRelativePath: path.basename(file), actor: 'test' });
    linkAttachmentsToMessage(db, appendMessage(db, chat, { role: 'user', content: 'Keep this bill', actor: 'test' }).id, chat, [a.id]);
  };
  const papers = () => (db.get("SELECT COUNT(*) AS n FROM companion_records WHERE kind = 'document'") as { n: number }).n;
  const inbox = () => fs.readdirSync(path.join(dir), { recursive: true }).filter((f) => /[\\/]inbox[\\/]./.test(String(f)));

  it('a bill from the chat is kept once, and the day to pay by becomes one task', async () => {
    await phone('phone-bill-1');
    const chat = createConversation(db, { mode: 'baat_kar', actor: 'test' }).id;
    attach(chat, 'power bill.txt', 'Example Power\nInvoice\nDate 2027-02-01\nTotal 41,50 EUR\n');
    const first = await tool('jugaad_keep_paper', { name: 'Example Power, January', shop: 'Example Power', total: 41.5, payBy: '2027-03-01' }, chat);
    expect(first).toContain('Example Power January.txt'); expect(first).toContain('Pay Example Power, 41.50 EUR'); expect(first).toContain('jugaad_paper_kept');
    const kept = papers(); const left = inbox().length;
    for (let i = 0; i < 5; i += 1) expect(await tool('jugaad_keep_paper', { shop: 'Example Power', total: 41.5, payBy: '2027-03-01' }, chat)).toContain('already among');
    expect([papers(), inbox().length]).toEqual([kept, left]);
    expect(db.all("SELECT recordId FROM companion_records WHERE kind = 'new_item'")).toHaveLength(1);
  });

  it('keeps nothing without an attachment, with a wrong name, a wrong day, or from another chat', async () => {
    await phone('phone-bill-2');
    const chat = createConversation(db, { mode: 'baat_kar', actor: 'test' }).id; const other = createConversation(db, { mode: 'baat_kar', actor: 'test' }).id;
    expect(await tool('jugaad_keep_paper', {}, chat)).toContain('nothing was kept');
    attach(chat, 'water.txt', 'Example Water, total 12,00 EUR');
    expect(await tool('jugaad_keep_paper', { file: 'gas' }, chat)).toContain('water.txt');
    expect(await tool('jugaad_keep_paper', { payBy: 'soon' }, chat)).toContain('payBy must be a day');
    expect(await tool('jugaad_keep_paper', {}, other)).toContain('nothing was kept');
    expect([papers(), inbox().length]).toEqual([0, 0]);
  });
});
