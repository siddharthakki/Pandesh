import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ITEM_CARDS, needsCards, NEEDS_ON_STAGE, toolCard, toolItemCards } from '../renderer-v2/src/stage/live/liveModel';
import { initialStageState, reduceStage } from '../renderer-v2/src/stage/stageModel';

describe('Build 271: close and cancel on the Stage', () => {
  const now = Date.parse('2026-12-05T12:00:00Z');
  const task = (id: string, extra: Record<string, unknown> = {}) => ({ attemptId: id, title: `Task ${id}`, status: 'waiting_for_approval', live: true, interrupted: false, conversationId: `c-${id}`, createdAt: `2026-12-05T11:0${id.length}:00Z`, ...extra });

  it('offers "Cancel task" only when Core says the task can still be stopped, and not after a stop was requested', () => {
    const [yes] = needsCards({ tasks: [task('a', { cancellable: true })], workers: [], now });
    expect(yes.actions?.map((a) => a.id)).toEqual(['review', 'cancel']);
    const [no] = needsCards({ tasks: [task('a', { cancellable: false })], workers: [], now });
    expect(no.actions?.map((a) => a.id)).toEqual(['review']);
    const [asked] = needsCards({ tasks: [task('a', { cancellable: true, cancelRequestedAt: '2026-12-05T11:59:00Z' })], workers: [], now });
    expect(asked.actions?.map((a) => a.id)).toEqual(['review']);
  });

  it('a closed card stays closed and the next waiting item takes its place', () => {
    const tasks = ['a', 'bb', 'ccc', 'dddd', 'eeeee'].map((id) => task(id));
    const all = needsCards({ tasks, workers: [], now });
    expect(all).toHaveLength(NEEDS_ON_STAGE + 1); // three plus "+2 more"
    const first = all[0].id;
    const after = needsCards({ tasks, workers: [], now, dismissed: new Set([first]) });
    expect(after.map((c) => c.id)).not.toContain(first);
    expect(after.slice(0, NEEDS_ON_STAGE)).toHaveLength(NEEDS_ON_STAGE);
    expect(after.at(-1)?.title).toBe('+1 more waiting');
  });

  it('a finished task row can be cleared; running ones stay', () => {
    let s = reduceStage(initialStageState(), { type: 'task', task: { id: 'r', title: 'R', state: 'running' } });
    s = reduceStage(s, { type: 'task', task: { id: 'd', title: 'D', state: 'done' } });
    s = reduceStage(s, { type: 'untask', id: 'd' });
    expect(s.tasks.map((t) => t.id)).toEqual(['r']);
  });
});

describe('Build 271: Gmail and Calendar results pop out as cards', () => {
  const act = (items: Array<{ title: string; meta?: string }>, extra: Record<string, unknown> = {}) => ({ id: 'inv1', state: 'completed', preview: { kind: 'tool', title: 'Inbox: 300 messages checked', excerpt: 'Important 2 · Noise 244', items }, ...extra });

  it('the summary card, then the first important mails as cards of their own, from the Gmail star', () => {
    const a = act([{ title: 'Contract for Monday', meta: 'Important · Ravi' }, { title: 'Dinner?', meta: 'Personal · Mum' }, { title: 'Third' }]);
    expect(toolCard(a, 'gmail_analyze_inbox')).toMatchObject({ id: 'tool:inv1', kind: 'mail', title: 'Inbox: 300 messages checked', body: 'Important 2 · Noise 244' });
    const items = toolItemCards(a, 'gmail_analyze_inbox');
    expect(items).toHaveLength(ITEM_CARDS);
    expect(items[0]).toMatchObject({ id: 'tool:inv1:0', kind: 'mail', title: 'Contract for Monday', meta: 'Gmail · Important · Ravi', sourceNodeId: 'skill:gmail' });
  });

  it('nothing for unfinished steps or other tools', () => {
    expect(toolItemCards(act([{ title: 'x' }], { state: 'running' }), 'gmail_search')).toEqual([]);
    expect(toolItemCards(act([{ title: 'x' }]), 'read_file')).toEqual([]);
  });
});

describe('Build 271: the wake-word worker stays light', () => {
  it('runs each tiny model on one thread with no spinning thread pool (was about 5.5 cores all day)', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'wake-word-worker.mjs'), 'utf8');
    expect(src).toMatch(/intraOpNumThreads:\s*1/);
    expect(src).toMatch(/interOpNumThreads:\s*1/);
    expect(src).toMatch(/allow_spinning:\s*'0'/);
    for (const model of ['melspectrogram.onnx', 'embedding_model.onnx']) {
      expect(src).toMatch(new RegExp(`'${model.replace(/\./g, '\\.')}'\\), SESSION_OPTIONS\\)`));
    }
    // Build 271 update: the wake classifier is drop-in selectable via
    // KARKEDIKHA_WAKE_MODEL (e.g. a tuned hey_pandesh.onnx), defaulting to
    // the bundled hey_jarvis detector — same single-threaded session options.
    expect(src).toMatch(/KARKEDIKHA_WAKE_MODEL/);
    expect(src).toMatch(/'hey_jarvis_v0\.1\.onnx'/);
    expect(src).toMatch(/path\.join\(modelDir, WAKE_MODEL_FILE\), SESSION_OPTIONS\)/);
  });
});
