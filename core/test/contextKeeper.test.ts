/**
 * The invariant of the context engine: no call of a turn leaves Core larger than the window allows, the system prompt and the
 * request are never cut, the user's limits stay in view, and the front of the prompt stays the same between two compactions.
 * Replaces the tests of fitMessagesToBudget, which sent prompts that did not fit and cut the system prompt to 800 characters.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { estimatePromptTokens, promptCeilingTokens, recordPromptCalibration, resetPromptCalibration, textSize, windowNeeded } from '../runtime/contextBudget';
import { createContextKeeper, doesNotFit, measureRequest, RECORD_OPEN, type KeeperMessage } from '../runtime/contextKeeper';
import { standingRules } from '../runtime/standingRules';
import { attachTurnState, formatTurnState, turnFirstUserIndex } from '../runtime/turnState';

const WINDOW = 32_768;
const SYSTEM = `You are Pandesh. ${'Follow the rules of the house and say what you did. '.repeat(270)}END-OF-RULES`;
const REQUEST = 'Go through all 60 tickets in tickets/ and write one rule file for each. Do not touch src/legacy.ts. Use only the names from the tickets.';
const TOOLS = Array.from({ length: 20 }, (_, i) => ({ name: `tool_${i}`, description: 'Does one thing on this PC and says what it did. '.repeat(12), parameters: { type: 'object', properties: { path: { type: 'string' } } } }));

const assistant = (id: string, name: string, args: unknown, text = ''): KeeperMessage => ({ role: 'assistant', content: [...(text ? [{ type: 'text', text }] : []), { type: 'toolCall', id, name, arguments: args }], timestamp: 1 });
const result = (id: string, text: string, isError = false): KeeperMessage => ({ role: 'toolResult', toolCallId: id, content: [{ type: 'text', text }], isError, timestamp: 1 });
const wire = (messages: KeeperMessage[]): string => messages.map((m) => JSON.stringify([m.role, m.content])).join('\n');
const sharedFront = (a: string, b: string): number => { let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i += 1; return i; };

function longTurn(steps: number, options: Partial<Parameters<typeof createContextKeeper>[0]> = {}, bodyChars = 2_400) {
  const earlier: KeeperMessage[] = [{ role: 'user', content: 'hello' }, { role: 'assistant', content: 'hi' }];
  const messages: KeeperMessage[] = [{ role: 'system', content: SYSTEM }, ...earlier, { role: 'user', content: [{ type: 'text', text: REQUEST }] }];
  const isEarlier = (m: KeeperMessage) => earlier.includes(m);
  const keeper = createContextKeeper({ windowTokens: WINDOW, model: 'm', requestText: REQUEST, recordOf: (id) => `tinv_${id.padStart(8, '0')}-0000`, openSteps: () => ['write the last rule files'], ...options });
  const sent: Array<{ text: string; tokens: number; limit: number; fits: boolean; compacted: boolean; messages: KeeperMessage[] }> = [];
  const call = () => {
    const p = keeper.prepare(attachTurnState(messages, isEarlier, formatTurnState(['Current local time: Monday'])), { requestIndex: turnFirstUserIndex(messages, isEarlier), tools: TOOLS });
    sent.push({ text: wire(p.messages), tokens: p.tokens, limit: p.limitTokens, fits: p.fits, compacted: Boolean(p.compacted), messages: p.messages });
  };
  for (let i = 1; i <= steps; i += 1) {
    call();
    messages.push(assistant(`r${i}`, 'read_file', { path: `tickets/${i}.md` }), result(`r${i}`, `ticket ${i}\n${'The rule needs a name and a reason. '.repeat(Math.ceil(bodyChars / 36))}`));
    call();
    messages.push(assistant(`w${i}`, 'write_file', { path: `src/rule-${i}.mjs`, content: `export const rule${i} = 1;\n${'// a line of the file\n'.repeat(Math.ceil(bodyChars / 22))}` }), result(`w${i}`, `Successfully wrote file: src/rule-${i}.mjs`));
  }
  call();
  return { sent, keeper, messages };
}

beforeEach(() => resetPromptCalibration());

describe('the size of a prompt', () => {
  it('counts figures as a token each: 24,000 characters of them were 12,300 tokens in a recorded turn', () => {
    const figures = '46342.05 + 47089.73 + '.repeat(1_000);
    recordPromptCalibration('m', 45_000, 11_600);
    const s = textSize(figures);
    expect(estimatePromptTokens(s.chars, 'm', s.dense)).toBeGreaterThan(14_000);
    expect(estimatePromptTokens(figures.length, 'm')).toBeLessThan(6_000); // characters alone say less than half
  });

  it('counts the texts inside the model\'s own calls, in Pi\'s shape and on the wire', () => {
    const content = 'x'.repeat(20_000);
    const onWire = measureRequest({ model: 'm', messages: [{ role: 'assistant', content: null, tool_calls: [{ id: '1', function: { name: 'write_file', arguments: JSON.stringify({ content }) } }] }] });
    expect(onWire.history.chars).toBeGreaterThan(20_000);
  });

  it('a prompt at the ceiling never asks the engine for a larger window', () => {
    for (const w of [8_192, 16_384, 32_768, 65_536, 131_072]) {
      expect(windowNeeded(promptCeilingTokens(w)), String(w)).toBeLessThanOrEqual(w);
      expect(doesNotFit(promptCeilingTokens(w), w)).toBeNull();
    }
    expect(doesNotFit(32_700, WINDOW)).toMatch(/too long for this model and was not sent/);
  });
});

describe('a long turn', () => {
  it('60 steps: every call fits, the rules and the request stay whole, and "do not touch" stands behind the record at the end', () => {
    const { sent } = longTurn(60);
    for (const s of sent) {
      expect(s.fits).toBe(true);
      expect(s.tokens).toBeLessThanOrEqual(s.limit);
      expect(s.text).toContain('END-OF-RULES');
      expect(s.messages[0].content).toBe(SYSTEM);
      expect(s.text).toContain(REQUEST);
    }
    const last = sent.at(-1)!.text;
    expect(last).toContain(RECORD_OPEN);
    const record = last.slice(last.indexOf(RECORD_OPEN));
    expect(record).toContain('Do not touch src/legacy.ts.');
    expect(record).toContain('Use only the names from the tickets.');
    expect(record).toContain('OPEN STEPS of your plan: write the last rule files');
    expect(record).toMatch(/src\/rule-1\.mjs/); // the first step is still known
    expect(last).toContain('src/rule-60.mjs');
  });

  it('compacts in blocks: few times, and in between the front does not change by one byte', () => {
    const { sent } = longTurn(60);
    const compactions = sent.filter((s) => s.compacted).length;
    expect(compactions).toBeGreaterThan(1);
    expect(compactions).toBeLessThan(sent.length / 6);
    for (let i = 1; i < sent.length; i += 1) {
      if (!sent[i].compacted) expect(sent[i].text.startsWith(sent[i - 1].text), `call ${i}`).toBe(true);
      // Even a compaction keeps the system prompt, the history and the request.
      else expect(sharedFront(sent[i - 1].text, sent[i].text)).toBeGreaterThan(SYSTEM.length + REQUEST.length);
    }
  });

  it('keeps every call with its result, and starts the open steps with a call', () => {
    const { sent } = longTurn(40);
    for (const s of sent) {
      const calls = s.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((p: any) => p.type === 'toolCall').map((p: any) => p.id);
      expect(s.messages.filter((m) => m.role === 'toolResult').map((m) => m.toolCallId)).toEqual(calls);
      const request = s.messages.findIndex((m) => JSON.stringify(m.content).includes(REQUEST));
      expect(s.messages[request + 1]?.role ?? 'assistant').toBe('assistant');
    }
  });

  it('a compaction is newer than the usage numbers before it, so Pi does not count the old prompt', () => {
    const { sent } = longTurn(30);
    const after = sent.find((s) => s.compacted)!;
    const request = after.messages.find((m) => JSON.stringify(m.content).includes(RECORD_OPEN))!;
    for (const m of after.messages) if (m.role === 'assistant' && m.timestamp) expect(request.timestamp!).toBeGreaterThan(m.timestamp);
  });

  it('what the user added while the work went on stays in their words', () => {
    const { keeper, messages } = longTurn(4);
    messages.push({ role: 'user', content: [{ type: 'text', text: '[Added by the user while you were working. Follow it for the rest of this task and keep going. Do not restart.]\nWrite the names in capitals, like BANANA-42.' }] });
    for (let i = 5; i < 40; i += 1) messages.push(assistant(`x${i}`, 'read_file', { path: `t/${i}.md` }), result(`x${i}`, 'word '.repeat(600)));
    const p = keeper.prepare(messages, { requestIndex: 3, tools: TOOLS });
    expect(p.fits).toBe(true);
    expect(wire(p.messages)).toContain('Write the names in capitals, like BANANA-42.');
  });

  it('a message the user sends while the turn works keeps their own words, not a 200-character gist of the wrapper', () => {
    // The engine injects mid-turn messages with the prefixes of steerText (piAgentEngine.ts:1657) and
    // correctionSteerText (piAgentEngine.ts:1662): "[Written by the user while you were working." and
    // "[CORRECTION from the user...". Their own words follow the bracket and must stay whole.
    const { keeper, messages } = longTurn(4);
    messages.push({ role: 'user', content: [{ type: 'text', text: `[Written by the user while you were working. Do not restart. If it changes what they asked for, it replaces the earlier wording there and the rest of the request stays; what you already did on the old wording you put right, and you say so. If it adds something, include it. If it is something else, finish this first and then do it. Do not repeat an action that is done.]\nSchreibe die Namen in GROSSBUCHSTABEN, wie BANANA-42. Größe und Umlaute bleiben, wie sie sind.` }] });
    for (let i = 5; i < 40; i += 1) messages.push(assistant(`x${i}`, 'read_file', { path: `t/${i}.md` }), result(`x${i}`, 'word '.repeat(600)));
    const p = keeper.prepare(messages, { requestIndex: 3, tools: TOOLS });
    expect(p.fits).toBe(true);
    expect(wire(p.messages)).toContain('Schreibe die Namen in GROSSBUCHSTABEN, wie BANANA-42. Größe und Umlaute bleiben, wie sie sind.');
  });
});

describe('the skill the model opened', () => {
  const skill = (name: string, lines = 30) => `# ${name}\n${Array.from({ length: lines }, (_, i) => `${i + 1}. Step ${i + 1} of ${name}: check the total against the receipt.`).join('\n')}`;
  const readSkill = (id: string, name: string, text: string, isError = false): KeeperMessage[] => [assistant(id, 'read_skill', { id: name }), result(id, text, isError)];
  function after(opened: KeeperMessage[], window = WINDOW, more: KeeperMessage[] = []) {
    const messages: KeeperMessage[] = [{ role: 'system', content: window < WINDOW ? 'Short rules.' : SYSTEM }, { role: 'user', content: REQUEST }, ...opened];
    const keeper = createContextKeeper({ windowTokens: window, model: 'm', requestText: REQUEST });
    const tools = window < WINDOW ? [] : TOOLS;
    let p = keeper.prepare(messages, { requestIndex: 1, tools });
    for (let i = 0; i < 60; i += 1) {
      messages.push(assistant(`f${i}`, 'read_file', { path: `t/${i}.md` }), result(`f${i}`, 'word '.repeat(window / 60)));
      if (i === 40) messages.push(...more);
      p = keeper.prepare(messages, { requestIndex: 1, tools });
      expect(p.fits).toBe(true);
    }
    const text = p.messages.map((m) => (Array.isArray(m.content) ? m.content.map((c: any) => c.text ?? JSON.stringify(c)).join('\n') : String(m.content))).join('\n');
    expect(text).toContain(RECORD_OPEN);
    return text;
  }

  it('stays readable when its step has become one line of the record', () => {
    const text = after(readSkill('s1', 'check-receipts', skill('check-receipts')));
    expect(text).toContain('30. Step 30 of check-receipts: check the total against the receipt.');
    expect(text.split('Step 30 of check-receipts')).toHaveLength(2); // once
  });

  it('only the newest one is kept, and a failed or searched one does not count', () => {
    const text = after([...readSkill('s1', 'old-one', skill('old-one')), ...readSkill('s2', 'new-one', skill('new-one')), ...readSkill('s3', 'nothing', 'No skill named "nothing" is installed.', true), ...readSkill('s4', 'how to check', 'Best matches: other-one')]);
    expect(text).toContain('Step 30 of new-one');
    expect(text).not.toContain('Step 30 of old-one');
  });

  it('a newer one that is opened later takes its place', () => {
    const text = after(readSkill('s1', 'old-one', skill('old-one')), WINDOW, readSkill('s2', 'new-one', skill('new-one')));
    expect(text).toContain('Step 30 of new-one');
    expect(text).not.toContain('Step 30 of old-one');
  });

  it('a long one keeps about 1,000 tokens, ends at a line and names the way to the rest; a small window keeps less', () => {
    const long = after(readSkill('s1', 'long-one', skill('long-one', 400)));
    const kept = long.slice(long.indexOf('# long-one'), long.indexOf('read_skill {"id":"long-one","offset":'));
    expect(kept.length).toBeGreaterThan(2_000);
    expect(kept.length).toBeLessThan(3_200);
    expect(kept).toMatch(/receipt\.\n/);
    const small = after(readSkill('s1', 'long-one', skill('long-one', 400)), 8_192);
    expect(small).toContain('Step 1 of long-one');
    expect(small).not.toContain('Step 40 of long-one');
  });
});

describe('when one step is too much', () => {
  const start = (): KeeperMessage[] => [{ role: 'system', content: SYSTEM }, { role: 'user', content: REQUEST }];
  const keeper = (extra = {}) => createContextKeeper({ windowTokens: WINDOW, model: 'm', requestText: REQUEST, recordOf: (id) => `tinv_${id}-abcdefgh`, ...extra });

  it('twelve unread results of one answer share the room, the small ones stay whole and the way to the rest is named', () => {
    const calls = Array.from({ length: 12 }, (_, i) => ({ type: 'toolCall', id: `c${i}`, name: 'read_file', arguments: { path: `${i}.md` } }));
    const messages = [...start(), { role: 'assistant', content: calls }, ...calls.map((c, i) => result(c.id, i === 0 ? 'SMALL-ONE' : `HEAD-${i} ${'word '.repeat(2_300)} TAIL-${i}`))];
    const p = keeper().prepare(messages, { requestIndex: 1, tools: TOOLS });
    const text = wire(p.messages);
    expect(p.fits).toBe(true);
    expect(text).toContain('SMALL-ONE');
    for (let i = 1; i < 12; i += 1) { expect(text).toContain(`HEAD-${i} `); expect(text).toContain(`TAIL-${i}`); }
    expect(text).toMatch(/recall_execution \{\\"ref\\":\\"tinv_c1-abcde\\",\\"from\\":\d+\}/);
  });

  it('a whole file in the last call is shortened, its result is not', () => {
    const messages = [...start(), assistant('w', 'write_file', { path: 'big.html', content: 'x '.repeat(40_000) }), result('w', 'Successfully wrote file: big.html')];
    const p = keeper().prepare(messages, { requestIndex: 1, tools: TOOLS });
    expect(p.fits).toBe(true);
    expect(wire(p.messages)).toContain('Successfully wrote file: big.html');
    expect((messages[2].content as any[])[0].arguments.content.length).toBe(80_000); // the transcript itself is untouched
  });

  it('a request that fills the window gets a larger one where the engine has one, and is reported as too long where it has none', () => {
    const long = `${REQUEST} ${'The report says more about it here. '.repeat(3_000)}`;
    const messages: KeeperMessage[] = [{ role: 'system', content: SYSTEM }, { role: 'user', content: long }];
    const grown = keeper({ largerWindows: [8_192, 32_768, 65_536, 131_072] }).prepare(messages, { requestIndex: 1, tools: TOOLS });
    expect(grown.fits).toBe(true);
    expect(wire(grown.messages)).toContain(long);
    const p = keeper().prepare(messages, { requestIndex: 1, tools: TOOLS });
    expect(p.fits).toBe(false);
    expect(doesNotFit(p.tokens, WINDOW)).not.toBeNull(); // the transport refuses it
    expect(p.messages[0].content).toBe(SYSTEM);
  });

  it('long earlier messages give way before the request does, and their limits are kept', () => {
    const old = Array.from({ length: 12 }, (_, i): KeeperMessage => (i % 2 ? { role: 'assistant', content: 'An older answer in full. '.repeat(300) } : { role: 'user', content: `${'Some background. '.repeat(120)} ${i === 0 ? 'Never send anything to Max.' : ''}` }));
    const messages: KeeperMessage[] = [{ role: 'system', content: SYSTEM }, ...old, { role: 'user', content: REQUEST }];
    const p = keeper().prepare(messages, { requestIndex: 13, tools: TOOLS });
    expect(p.fits).toBe(true);
    expect(wire(p.messages)).toContain(REQUEST);
    expect(wire(p.messages)).toContain('Never send anything to Max.');
  });

  it('a call that fits is passed on untouched', () => {
    const messages = start();
    expect(keeper().prepare(messages, { requestIndex: 1, tools: TOOLS }).messages).toBe(messages);
  });
});

describe('standingRules', () => {
  it('takes the limits out of a request, in the user\'s words', () => {
    expect(standingRules(['Clean up the folder. Do not touch X. Leave the photos as they are! It is Monday.\nNo emails please.'])).toEqual(['Do not touch X.', 'Leave the photos as they are!', 'No emails please.']);
    expect(standingRules(['Bitte aufräumen, aber lösche keine Bilder. Danke.'])).toEqual(['Bitte aufräumen, aber lösche keine Bilder.']);
    expect(standingRules(['What is the weather in Munich?'])).toEqual([]);
  });

  it('is bounded, without doubles', () => {
    expect(standingRules(['Do not do it. Do not do it.'])).toHaveLength(1);
    expect(standingRules([Array.from({ length: 200 }, (_, i) => `Never open file number ${i}.`).join(' ')]).join('').length).toBeLessThanOrEqual(1_800);
  });
});
