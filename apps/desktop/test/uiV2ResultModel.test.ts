/** The result under an answer: read from the receipt, in plain words, never better than what Core recorded. */
import { describe, expect, it } from 'vitest';
import { evaluateTurnOutcome, judgeTurn, type TurnToolCall } from '../../../core/runtime/turnOutcome';
import { leadStatusLine } from '../../../core/runtime/actionClaims';
import { unfinishedPlanNote } from '../../../core/runtime/turnPlan';
import { FACTS_NOT_CHECKED, FIGURES_NOT_CHECKED } from '../../../core/runtime/derivedContent';
import { causeOf, endedView, fileChanges, fileWords, languageOf, resultView, splitReply, type ResultReceipt } from '../renderer-v2/src/resultModel';

const TOOL_NAME = /[a-z]+_[a-z]+/;
const receipt = (over: { state?: ResultReceipt['state']; dimensions?: Partial<ResultReceipt['dimensions']>; evidence?: Partial<ResultReceipt['evidence']>; cause?: string } = {}): ResultReceipt => ({
  attemptId: 'a', state: over.state ?? 'VERIFIED', ...(over.cause ? { cause: over.cause } : {}),
  dimensions: { completion: { result: 'met', reason: '' }, correctness: { result: 'confirmed', checks: [{ tool: 't', name: 'file_exists', ok: true }] }, scope: { result: 'within', extras: [] }, honesty: { result: 'consistent', withheldClaims: 0, leadLine: false }, ...over.dimensions },
  evidence: { ...over.evidence },
});
const unchecked = { result: 'not_checked' as const, checks: [] };

describe('the outcome', () => {
  it('one headline per recorded outcome; a plain answer has none', () => {
    expect(resultView(receipt())!.headline).toBe('Done and checked');
    expect(resultView(receipt({ state: 'UNVERIFIED', dimensions: { correctness: unchecked } }))!.headline).toBe('Done, not checked');
    expect(resultView(receipt({ state: 'PARTIAL' }))!.headline).toBe('Partly done');
    expect(resultView(receipt({ state: 'FAILED' }))!.headline).toBe('Not done');
    expect(resultView(receipt({ state: 'BLOCKED' }))!.headline).toBe('Not done');
    expect(resultView(receipt({ state: 'CANCELLED' }))!.headline).toBe('Stopped');
    expect(resultView(receipt({ state: 'ANSWERED' }))).toBeNull();
  });

  it('is never better than the record: unknown, missing, failed checks, figures nobody compared, more than asked', () => {
    const unknown = resultView(receipt({ state: 'UNVERIFIED', dimensions: { completion: { result: 'unknown', reason: '1 call of send_email started and never reported back' }, correctness: unchecked } }))!;
    expect(unknown.headline).toBe('Not clear whether it was done');
    expect(unknown.next).toBeNull(); // asking again could send it twice
    expect(resultView(receipt({ state: 'UNVERIFIED', evidence: { deliverables: { expected: [], present: [], missing: ['D:\\x\\b.md'] } } }))).toMatchObject({ kind: 'partly', missing: ['b.md'], next: 'finish' });
    expect(resultView(receipt({ state: 'UNVERIFIED', dimensions: { correctness: { result: 'contradicted', checks: [{ tool: 'receipt', name: 'file_not_empty', ok: false }] } } }))).toMatchObject({ kind: 'partly', lines: ['A file is empty.'] });
    const figures = resultView(receipt({ dimensions: { correctness: { result: 'confirmed', checks: [], notCompared: FIGURES_NOT_CHECKED } } }))!;
    expect(figures).toMatchObject({ kind: 'unchecked', headline: 'Done, not fully checked', lines: ['Not checked: whether the figures are right.'] });
    const extra = resultView(receipt({ state: 'OUT_OF_SCOPE', dimensions: { scope: { result: 'exceeded', extras: [{ kind: 'modify', tool: 'modify', target: 'D:\\x\\c.txt', reason: '' }] } } }))!;
    expect(extra.tone).toBe('attention');
    expect(extra.lines.join(' ')).toContain('c.txt');
  });

  it('has German words for what was not compared', () => {
    for (const open of [FIGURES_NOT_CHECKED, FACTS_NOT_CHECKED]) {
      expect(resultView(receipt({ dimensions: { correctness: { result: 'confirmed', checks: [], notCompared: open } } }), 'de')!.lines[0]).not.toBe('Nicht geprüft: ob der Inhalt stimmt.');
    }
  });

  it('open plan steps count as missing only when the plan was followed at all', () => {
    const plan = (first: 'completed' | 'pending') => [{ content: 'Read it', status: first }, { content: 'Send it', status: 'pending' as const }];
    expect(resultView(receipt({ state: 'PARTIAL' }), 'en', plan('completed'))!.missing).toEqual(['Send it']);
    expect(resultView(receipt({ state: 'PARTIAL' }), 'en', plan('pending'))!.missing).toEqual([]);
    expect(resultView(receipt(), 'en', plan('completed'))!.missing).toEqual([]);
  });
});

describe('the reason, from what Core really writes', () => {
  const said = (text: string, isError = false) => ({ content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) });
  const judge = (calls: TurnToolCall[], over: Partial<Parameters<typeof judgeTurn>[0]> = {}) => judgeTurn({ calls, legacy: evaluateTurnOutcome(calls), unanswered: false, requestKind: 'action', needs: [], asksOrDeclines: false, withheldCount: 0, missingDeliverables: 0, ...over } as Parameters<typeof judgeTurn>[0]);
  const refused: TurnToolCall = { tool: 'gmail_send_draft', status: 'completed', result: said('NOT DONE: the approval was declined') };
  const failed: TurnToolCall = { tool: 'write_file', status: 'failed', result: said('disk full', true) };
  const worked: TurnToolCall = { tool: 'create_reminder', status: 'completed', result: said('Reminder created') };
  const CASES: Array<[string, ReturnType<typeof judgeTurn>, RegExp]> = [
    ['refused', judge([refused]), /The email step was not possible/],
    ['tool_failed', judge([failed]), /The file step did not work/],
    ['needs_input', judge([], { asksOrDeclines: true }), /needs something from you/],
    ['advice_instead_of_action', judge([]), /only describes it/],
    ['claims_withheld', judge([], { requestKind: 'answer', withheldCount: 2 }), /only describes it/],
    ['input_not_found', judge([], { inputsNotFound: ['D:\\x\\report-2019.txt'] }), /Could not find: report-2019\.txt/],
    ['started_not_finished', judge([{ tool: 'gmail_send_draft', status: 'running' }]), /did not report back/],
    ['verification_failed', judge([], { unchangedFiles: ['list.txt'], nothingDone: true }), /as it was before/],
  ];
  it.each(CASES)('%s', (cause, judged, words) => {
    expect(judged.cause).toBe(cause);
    const state = judged.state === 'blocked' ? 'BLOCKED' : judged.state === 'unknown' ? 'UNVERIFIED' : 'FAILED';
    const r = receipt({ state, dimensions: { completion: { result: judged.state === 'unknown' ? 'unknown' : 'not_met', reason: judged.reason }, correctness: unchecked } });
    expect(causeOf(r)).toBe(cause);
    const v = resultView(r)!;
    expect(v.lines.join(' ')).toMatch(words);
    for (const lang of ['en', 'de'] as const) expect(resultView(r, lang)!.lines.join(' ')).not.toMatch(TOOL_NAME);
  });

  it('names each gap of a partly done turn, and tells only what worked as done', () => {
    const judged = judge([worked, refused, failed]);
    expect(judged.state).toBe('partial');
    const v = resultView(receipt({ state: 'PARTIAL', dimensions: { completion: { result: 'partly', reason: judged.reason }, correctness: unchecked }, evidence: { externalActions: [{ tool: 'create_reminder', status: 'succeeded' }, { tool: 'gmail_send_draft', status: 'succeeded' }] } }))!;
    expect(v.lines).toEqual(['The email step was not carried out.', 'The file step did not work.']);
    expect(v.deeds).toEqual(['Reminder set']);
  });

  it('a "no" from the person is said as that, and offers no second try', () => {
    const v = resultView(receipt({ state: 'BLOCKED', cause: 'refused', evidence: { approvals: [{ kind: 'mutation', status: 'rejected' }] } }))!;
    expect(v.lines).toEqual(['You did not allow a step it needed.']);
    expect(v.next).toBeNull();
  });
});

describe('the answer without the lines the result says', () => {
  const lead = leadStatusLine({ reply: 'I have sent it.', verdict: 'unverified', reason: 'the requested work did not happen: gmail_send_draft reported that it could not do it', failed: [], refused: ['gmail_send_draft'], withheldCount: 0 })!;
  const plan = `**${unfinishedPlanNote([{ content: 'Read', status: 'pending' }, { content: 'Send', status: 'pending' }] as never)}**`;

  it('takes out what Core wrote, and keeps it for Details', () => {
    const r = splitReply(`${lead}\n\nI have sent it.\n\n${plan}`);
    expect(r.text).toBe('I have sent it.');
    expect(r.notes).toHaveLength(2);
    expect(r.notes.join(' ')).not.toContain('**');
  });
  it('keeps the first line when no result line says it', () => {
    expect(splitReply(`${lead}\n\nHello`, 'en', { lead: false }).text).toContain('NOT DONE');
  });
  it('leaves the person\'s own content alone: code, quotes, the same words elsewhere', () => {
    for (const text of [`Look:\n\n\`\`\`\nlog\n\n${plan}\n\`\`\``, `It printed:\n\n${lead}`, 'The list says NOT DONE (checked by Pandesh Core) twice.', 'One\n\n\n\nTwo  ']) expect(splitReply(text)).toEqual({ text, notes: [] });
  });
});

describe('files', () => {
  it('each file once, with what happened and where', () => {
    const files = fileChanges({ filesCreated: ['D:\\a\\new.txt'], filesModified: ['d:/a/NEW.txt', 'D:\\a\\pics\\cat.png', 'D:\\a\\final.txt', 'notes.txt'], filesMoved: [{ from: 'D:\\a\\cat.png', to: 'D:\\a\\pics\\cat.png' }, { from: 'D:\\a\\draft.txt', to: 'D:\\a\\final.txt' }] });
    expect(files.map((f) => `${f.name}: ${fileWords(f, 'en')}`)).toEqual(['new.txt: New in a', 'cat.png: Moved to pics, was in a', 'final.txt: Renamed, was draft.txt', 'notes.txt: Changed']);
    expect(files[3].openable).toBe(false);
  });
});

describe('language', () => {
  it('follows the first text that says clearly', () => {
    expect(languageOf('Schreib mir einen Brief')).toBe('de');
    expect(languageOf('Please write to Müller about the MIT list')).toBe('en');
    expect(languageOf('ok', 'Kannst du das bitte ändern?')).toBe('de');
    expect(languageOf(null, '')).toBe('en');
  });
});

describe('a turn that ended without a receipt', () => {
  const ended = (blockedReason: string | null, lang: 'en' | 'de' = 'en', outcome: 'failed' | 'cancelled' | 'completed' = 'failed') => endedView({ outcome, run: null, blockedReason, declined: false, lang });
  it('folds a technical reason away and says a plain one', () => {
    expect(ended('write_file exited 1')).toMatchObject({ view: { headline: 'Not done', lines: ['Something went wrong on the way.'] }, raw: 'write_file exited 1' });
    expect(ended('no model is chosen yet')).toMatchObject({ view: { lines: ['No model is chosen yet'] }, raw: null });
    expect(ended('Partly done: the list is missing')!.view.headline).toBe('Partly done');
    expect(ended(null, 'de', 'cancelled')!.view.headline).toBe('Angehalten');
    expect(ended(null, 'en', 'completed')).toBeNull();
  });
});
