/** Pandesh Live on the phone: the order of the talk (live.js), without a page, a microphone or a voice. */
import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vm from 'node:vm';

const box: any = {}; vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'renderer', 'mobile', 'live.js'), 'utf8'), { window: box, globalThis: box });
const Live = box.PandeshLive as { SILENT_ROUNDS: number; createTalk(io: object): any; partToSpeak(t: string, max?: number): { text: string; more: boolean }; pieces(t: string, max?: number): string[]; isGerman(t: string): boolean };

function talk() {
  const did: string[] = []; const waiting: Array<() => void> = []; let done: () => void = () => undefined;
  const t = Live.createTalk({ listen: () => did.push('listen'), stopListening: () => did.push('stop listening'), stopSpeaking: () => did.push('stop speaking'), show: (s: string) => did.push('= ' + s),
    speak: (text: string, end: () => void) => { did.push('say ' + text); done = end; }, later: (fn: () => void) => { waiting.push(fn); } });
  return { t, did, spoken: () => done(), pass: () => waiting.splice(0).forEach((f) => f()), take: () => did.splice(0) };
}

describe('a talk without touching the phone', () => {
  it('listens, sends, reads the answer and listens again', () => {
    const x = talk(); x.t.begin(); expect(x.take()).toEqual(['= listening', 'listen']);
    x.t.understanding(); x.t.sent(); x.t.answer('At ten.'); expect(x.take()).toEqual(['= understanding', '= thinking', '= speaking', 'say At ten.']);
    x.spoken(); x.pass(); expect(x.take()).toEqual(['= listening', 'listen']);
  });
  it('closes the microphone after some silent rounds, and a tap opens it', () => {
    const x = talk(); x.t.begin();
    for (let i = 0; i < Live.SILENT_ROUNDS; i += 1) { x.t.heardNothing(); x.pass(); }
    expect(x.t.state()).toBe('paused'); expect(x.did.filter((d) => d === 'listen')).toHaveLength(Live.SILENT_ROUNDS);
    x.take(); x.pass(); expect(x.did).toEqual([]);
    x.t.tap(); expect(x.take()).toEqual(['= listening', 'listen']);
  });
  it('a tap while it speaks stops the voice and listens; the old voice cannot start a second round', () => {
    const x = talk(); x.t.begin(); x.t.sent(); x.t.answer('A long story.'); x.take();
    x.t.tap(); expect(x.take()).toEqual(['stop speaking', '= listening', 'listen']);
    x.spoken(); x.pass(); expect(x.take()).toEqual([]);
  });
  it('ended means ended, whatever still comes', () => {
    const x = talk(); x.t.begin(); x.t.sent(); x.t.end(); expect(x.take()).toContain('stop listening');
    x.t.answer('Too late.'); x.t.sent(); x.t.heardNothing(); x.t.turnOver(); x.t.card(true); x.t.failed(); x.pass();
    expect(x.did).toEqual([]); expect(x.t.state()).toBe('off');
  });
  it('a card is shown and not talked over; the answer after it is read', () => {
    const x = talk(); x.t.begin(); x.t.sent(); x.t.card(true); expect(x.t.state()).toBe('asking');
    x.t.card(false); expect(x.t.state()).toBe('thinking'); x.t.card(true); x.t.answer('Done.'); expect(x.t.state()).toBe('speaking');
  });
  it('nobody is left waiting when a turn ends without an answer or fails', () => {
    const x = talk(); x.t.begin(); x.t.sent(); x.t.turnOver(); x.pass(); expect(x.t.state()).toBe('paused');
    const y = talk(); y.t.begin(); y.t.sent(); y.t.turnOver(); y.t.answer('Here.'); y.pass(); expect(y.t.state()).toBe('speaking');
    const z = talk(); z.t.begin(); z.t.failed(); expect(z.t.state()).toBe('paused');
  });
});

describe('what is read aloud', () => {
  it('of a long answer the first sentences', () => {
    const long = 'This is a sentence. '.repeat(60); const part = Live.partToSpeak(long);
    expect(part.more).toBe(true); expect(part.text.length).toBeLessThanOrEqual(600); expect(part.text.endsWith('.')).toBe(true);
    expect(Live.partToSpeak('Short.')).toMatchObject({ text: 'Short.', more: false });
    expect(Live.partToSpeak('word '.repeat(300)).text.endsWith('word')).toBe(true);
  });
  it('in pieces that together are the whole text, the first one short', () => {
    const text = 'Two things today. The dentist is at ten. Lunch with Anna is at half past twelve, and she brings the book. Then nothing until four. ' + 'You are free after that. '.repeat(12);
    const p = Live.pieces(text); expect(p.join(' ')).toBe(text.trim()); expect(p.length).toBeGreaterThan(2); expect(p[0].length).toBeLessThanOrEqual(90);
    expect(Live.pieces('… !')).toHaveLength(0); expect(Live.pieces('No stop at the end')).toHaveLength(1);
  });
  it('German by the voice of the phone', () => {
    expect(Live.isGerman('Du hast heute zwei Termine, der erste ist um zehn Uhr.')).toBe(true);
    expect(Live.isGerman('You have two things today, the first is at ten. I am ready.')).toBe(false); expect(Live.isGerman('')).toBe(false);
  });
});
