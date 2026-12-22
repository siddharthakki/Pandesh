/** The turn receipt card: each control exists only with a handler; retry only for eligible states; ANSWERED renders nothing. */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { TurnReceiptCard } from '../renderer-v2/src/OutcomeReceipt';
import type { ReceiptLike, ReceiptStateName } from '../renderer-v2/src/receiptModel';

const receipt = (state: ReceiptStateName): ReceiptLike => ({
  attemptId: 'a', state,
  dimensions: { completion: { result: 'met', reason: '' }, correctness: { result: 'confirmed', checks: [{ tool: 't', name: 'file on disk', ok: true }] }, scope: { result: 'within', extras: [] }, honesty: { result: 'consistent', withheldClaims: 0, leadLine: false } },
  evidence: { filesCreated: ['C:\\x\\a.docx'] },
});
const html = (state: ReceiptStateName, handlers = {}) => renderToStaticMarkup(createElement(TurnReceiptCard, { receipt: receipt(state), handlers }));

describe('turn receipt card', () => {
  it('renders the state in plain words and the dimensions on one line; ANSWERED renders nothing', () => {
    expect(html('VERIFIED')).toContain('Done and checked');
    expect(html('PARTIAL')).toContain('Partly done');
    expect(html('OUT_OF_SCOPE')).toContain('outside what you asked');
    expect(html('ANSWERED')).toBe('');
  });
  it('figures nobody compared: the stamp does not say "checked", in the chat and in the details', () => {
    const r = receipt('VERIFIED'); r.dimensions.correctness = { result: 'confirmed', checks: [{ tool: 't', name: 'file_exists', ok: true }], notCompared: 'whether the figures are right' };
    for (const onDetails of [undefined, () => {}]) {
      const out = renderToStaticMarkup(createElement(TurnReceiptCard, { receipt: r, handlers: {}, ...(onDetails ? { onDetails } : {}) }));
      expect(out).toContain('Done, but not checked'); expect(out).not.toContain('Done and checked'); expect(out).toContain('stamp attention');
      expect(out).toContain('Not checked: whether the figures are right (checked: the file is there)');
    }
  });
  it('shows no control without a handler', () => {
    const bare = html('PARTIAL');
    for (const label of ['Open folder', 'Re-run checks', 'Retry', 'Copy report', 'Export']) expect(bare).not.toContain(label);
  });
  it('shows each control when its handler exists; Retry only for unfinished work', () => {
    const all = { onOpen: () => {}, onRecheck: () => {}, onExport: () => {}, onCopy: () => {}, onRetry: () => {} };
    const partial = html('PARTIAL', all);
    for (const label of ['Open folder', 'Re-run checks', 'Retry the unfinished work', 'Copy report', 'Export']) expect(partial).toContain(label);
    expect(html('FAILED', all)).toContain('Retry the unfinished work');
    // Not checked is not unfinished: this receipt's work is done and nothing is missing.
    expect(html('UNVERIFIED', all)).not.toContain('Retry the unfinished work');
    for (const s of ['VERIFIED', 'BLOCKED', 'CANCELLED', 'OUT_OF_SCOPE'] as const) expect(html(s, all)).not.toContain('Retry the unfinished work');
  });
  it('has no Undo and no Save as workflow (no real action behind either on this branch)', () => {
    const all = html('VERIFIED', { onOpen: () => {}, onRecheck: () => {}, onExport: () => {}, onCopy: () => {}, onRetry: () => {} });
    expect(all).not.toMatch(/Undo|Save as workflow/);
  });
});
