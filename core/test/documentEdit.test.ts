import { describe, expect, it } from 'vitest';
import { editHolds, planEdit, type EditStep } from '../runtime/documentEdit';

const MENU = 'Monday: rice with beans\nTuesday: rice soup\nWednesday: pasta\nThursday: fried rice, no price given\n';
const after = (step: EditStep, held: string) => { const p = planEdit(step, held); if ('refusal' in p) return p.refusal; let t = held; for (const s of [...p.splices].reverse()) t = t.slice(0, s.start) + s.text.replace(/\n/g, /\r\n|^[^\n]*$/.test(held) ? '\r\n' : '\n') + t.slice(s.end); expect(t).toBe(p.expected); return p; };
const text = (step: EditStep, held: string) => { const p = after(step, held); return typeof p === 'string' ? `NO: ${p}` : p.expected; };

describe('append_text', () => {
  const add = (t: string): EditStep => ({ action: 'append_text', text: t });
  it('is a line of its own at the end, whatever the last line looks like', () => {
    expect(text(add('Invoice 2217: 1,284.50 EUR'), 'Rent: 900.00 EUR\n')).toBe('Rent: 900.00 EUR\nInvoice 2217: 1,284.50 EUR\n');
    expect(text(add('\nInvoice\n'), 'Rent')).toBe('Rent\r\nInvoice'); // no line ending in use yet: Windows' own
    expect(text(add('b\nc'), 'a\r\n')).toBe('a\r\nb\r\nc\r\n');
    expect(text(add('first'), '')).toBe('first');
  });
  it('says which line it is', () => { expect(after(add('b'), 'a\n')).toMatchObject({ said: 'added at the end, line 2: "b"' }); });
});

describe('replace_text', () => {
  const rep = (find: string, t: string, more: Partial<EditStep> = {}): EditStep => ({ action: 'replace_text', find, text: t, ...more });
  it('changes one place and nothing else, also with Windows line endings', () => {
    expect(text(rep('0170 2222', '0151 9876'), 'Mia 0170 1111\r\nJonas 0170 2222\r\nLena 1\r\n')).toBe('Mia 0170 1111\r\nJonas 0151 9876\r\nLena 1\r\n');
    expect(text(rep('b\nc', 'x'), 'a\r\nb\r\nc\r\nd')).toBe('a\r\nx\r\nd');
    expect(after(rep('0170 2222', '0151 9876'), 'Jonas 0170 2222')).toMatchObject({ said: 'replaced: line 1 is now "Jonas 0151 9876"' });
  });
  it('is refused when the text is there more than once, with the lines, and does every one when asked', () => {
    expect(text(rep('rice', 'potato'), MENU)).toMatch(/^NO: "rice" is there 4 times\. To change every one, send \{"action":"replace_text","find":"rice","text":"potato","all":true\}.*line 1 "Monday: rice with beans"; line 2 /);
    expect(text(rep('rice', 'potato', { all: true }), MENU)).toBe(MENU.replace(/\brice/g, 'potato'));
    expect(text(rep('rice', 'potato', { all: true, wholeWord: false }), MENU)).toBe(MENU.replace(/rice/g, 'potato'));
  });
  it('leaves longer words alone when asked, in German too', () => {
    expect(text(rep('rice', 'potato', { all: true, wholeWord: true }), 'rice, price, rice')).toBe('potato, price, potato');
    // Everywhere, and nobody said "whole words": the longer words stay, and that is said.
    expect(text(rep('rice', 'potato', { all: true }), 'rice, price, rice')).toBe('potato, price, potato');
    expect(text(rep('rice', 'potato', { all: true, wholeWord: false }), 'rice, price')).toBe('potato, ppotato');
    expect(text(rep('rice', 'potato', { all: true }), 'price')).toBe('ppotato');
    expect((planEdit(rep('rice', 'potato', { all: true }), 'rice, price') as { said: string }).said).toMatch(/Left alone.*"price"/);
    expect(text(rep('Tür', 'Tor', { all: true, wholeWord: true }), 'Tür, Türe, Haustür Tür')).toBe('Tor, Türe, Haustür Tor');
  });
  it('refuses when there are more matches than a step can list, instead of planning a change the document does not get', () => {
    // 10001 matches: the plan used to list 10000 and say "replaced 10000 times" while one was left, and the read-back then failed.
    expect(text(rep('e', 'x', { all: true }), 'e'.repeat(10_001))).toMatch(/^NO: "e" is there more than 10000 times/);
    expect(text(rep('e', 'x', { all: true }), 'e'.repeat(10_000))).toBe('x'.repeat(10_000));
  });
  it('says what is there instead when it does not find it, and takes text out when "text" is empty', () => {
    expect(text(rep('jonas 0170', 'x'), 'Mia\nJonas 0170 2222')).toMatch(/but line 2 is "Jonas 0170 2222"/);
    expect(text(rep('nothing', 'x'), 'Mia')).toMatch(/is not in the document; it begins "Mia"/);
    expect(text(rep(' soup', ''), 'rice soup')).toBe('rice');
    expect(text(rep('$1.(a)', 'x'), 'cost $1.(a)')).toBe('cost x');
  });
});

describe('insert_text', () => {
  // Gemma run 2026-12-23: a new, empty note; "insert" with no anchor, then with words from the status bar as the anchor, was refused four times.
  it('goes into an empty document, whatever it was to stand next to', () => {
    expect(text({ action: 'insert_text', text: 'Dentist\nCard' }, '')).toBe('Dentist\r\nCard');
    expect(text({ action: 'insert_text', before: 'Ln: 1    Col: 1', text: 'Dentist' }, '')).toBe('Dentist');
    expect(text({ action: 'insert_text', text: 'x' }, 'one')).toMatch(/"after" or "before" is missing/);
  });
  it('goes on a line of its own next to a whole line, and right there next to a part of one', () => {
    expect(text({ action: 'insert_text', after: 'one', text: 'new' }, 'one\ntwo\n')).toBe('one\nnew\ntwo\n');
    expect(text({ action: 'insert_text', before: 'two', text: 'new' }, 'one\r\ntwo')).toBe('one\r\nnew\r\ntwo');
    expect(text({ action: 'insert_text', after: 'Jonas', text: ' Meier' }, 'Jonas 0170')).toBe('Jonas Meier 0170');
    expect(text({ action: 'insert_text', after: 'a', text: 'x' }, 'a b a')).toMatch(/is there 2 times/);
  });
});

it('a line ending of another kind is not the same document', () => {
  expect(editHolds('a\r\nb', 'a\r\n', 'a\nb')).toBe(false); expect(editHolds('a\r\nb', 'a', 'a\nb')).toBe(true); expect(editHolds('a\nb', 'a\n', 'a\nb')).toBe(true);
});
