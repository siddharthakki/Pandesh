import { describe, expect, it, vi } from 'vitest';
import { createStageController, initialStageState, layoutGraph, MAX_CARDS, MAX_DONE_TASKS, reduceStage, type StageEngineApi } from '../renderer-v2/src/stage/stageModel';
import { demoGraph } from '../renderer-v2/src/stage/demo/demoGraph';
import type { StageCard } from '../renderer-v2/src/stage/stageTypes';

const card = (id: string, kind: StageCard['kind'] = 'mail'): StageCard => ({ id, kind, title: id });

describe('Stage reducer', () => {
  it('wakes into listening, sleeps back but keeps mode, model and running tasks', () => {
    let s = reduceStage(initialStageState(), { type: 'wake' });
    expect(s).toMatchObject({ awake: true, mood: 'listening' });
    s = reduceStage(s, { type: 'mode', mode: 'focus' });
    s = reduceStage(s, { type: 'model', label: 'Gemma' });
    s = reduceStage(s, { type: 'task', task: { id: 'a', title: 'A', state: 'running' } });
    s = reduceStage(s, { type: 'task', task: { id: 'b', title: 'B', state: 'done' } });
    s = reduceStage(s, { type: 'card', card: card('c1') });
    s = reduceStage(s, { type: 'sleep' });
    expect(s).toMatchObject({ awake: false, mood: 'idle', mode: 'focus', model: 'Gemma', cards: [] });
    expect(s.tasks.map((t) => t.id)).toEqual(['a']);
  });

  it('keeps at most MAX_CARDS cards, never dropping a decision', () => {
    let s = reduceStage(initialStageState(), { type: 'card', card: card('ask', 'decision') });
    for (let i = 0; i < 6; i++) s = reduceStage(s, { type: 'card', card: card(`m${i}`) });
    expect(s.cards).toHaveLength(MAX_CARDS);
    expect(s.cards[0].id).toBe('ask');
    expect(s.cards.at(-1)?.id).toBe('m5');
  });

  it('replaces a card with the same id instead of adding it twice, and removes on uncard', () => {
    let s = reduceStage(initialStageState(), { type: 'card', card: card('x') });
    s = reduceStage(s, { type: 'card', card: { ...card('x'), title: 'new' } });
    expect(s.cards).toEqual([{ id: 'x', kind: 'mail', title: 'new' }]);
    expect(reduceStage(s, { type: 'uncard', id: 'x' }).cards).toEqual([]);
  });

  it('updates tasks in place, keeps running first and only the last MAX_DONE_TASKS finished', () => {
    let s = initialStageState();
    for (let i = 0; i < 4; i++) s = reduceStage(s, { type: 'task', task: { id: `d${i}`, title: '', state: 'done' } });
    s = reduceStage(s, { type: 'task', task: { id: 'r', title: '', state: 'running', progress: '1 of 3' } });
    s = reduceStage(s, { type: 'task', task: { id: 'r', title: '', state: 'running', progress: '2 of 3' } });
    expect(s.tasks.map((t) => t.id)).toEqual(['r', ...['d2', 'd3'].slice(-MAX_DONE_TASKS)]);
    expect(s.tasks[0].progress).toBe('2 of 3');
    expect(s.mood).toBe('working');
  });

  it('does not keep the voice level in state', () => {
    const s = initialStageState();
    expect(reduceStage(s, { type: 'level', value: 0.7 })).toBe(s);
  });
});

describe('Stage layout', () => {
  it('is deterministic and keeps every node inside the galaxy', () => {
    const g = demoGraph();
    const a = layoutGraph(g); const b = layoutGraph(g);
    expect(a).toEqual(b);
    expect(a).toHaveLength(g.nodes.length);
    for (const n of a) {
      const r = Math.hypot(n.x, n.z);
      expect(r).toBeGreaterThan(2); expect(r).toBeLessThan(6);
      expect(Math.abs(n.y)).toBeLessThanOrEqual(0.8);
    }
  });

  it('the demo graph only links nodes that exist', () => {
    const g = demoGraph();
    const ids = new Set(g.nodes.map((n) => n.id));
    expect(ids.size).toBe(g.nodes.length);
    for (const e of g.edges) { expect(ids.has(e.from)).toBe(true); expect(ids.has(e.to)).toBe(true); }
  });
});

describe('Stage controller', () => {
  const fakeEngine = (): StageEngineApi => ({
    setGraph: vi.fn(), setMood: vi.fn(), setLevel: vi.fn(), read: vi.fn(), setTaskCount: vi.fn(), setHands: vi.fn(),
    ignite: vi.fn(), sleep: vi.fn(), nodeScreen: vi.fn(() => null), orbScreen: vi.fn(() => ({ x: 0, y: 0, r: 10, wide: true })), resize: vi.fn(), dispose: vi.fn(),
    zoomBy: vi.fn(), getZoom: vi.fn(() => 1), orbit: vi.fn(), hold: vi.fn(), resetView: vi.fn(), select: vi.fn(), hover: vi.fn(), pick: vi.fn(() => null), labelled: vi.fn(() => []),
  });

  it('forwards events to the engine and notifies subscribers only on change', () => {
    const c = createStageController();
    const e = fakeEngine();
    c.attach(e);
    const seen = vi.fn();
    c.subscribe(seen);
    c.dispatch({ type: 'wake' });
    c.dispatch({ type: 'level', value: 0.5 });
    c.dispatch({ type: 'read', nodeIds: ['a', 'a', 'b'] });
    c.dispatch({ type: 'task', task: { id: 't', title: 'T', state: 'running' } });
    c.dispatch({ type: 'hands', target: 'Chrome' });
    expect(e.ignite).toHaveBeenCalledOnce();
    expect(e.setLevel).toHaveBeenCalledWith(0.5);
    expect(e.read).toHaveBeenCalledWith(['a', 'a', 'b']);
    expect(e.setTaskCount).toHaveBeenLastCalledWith(1);
    expect(e.setHands).toHaveBeenLastCalledWith(true);
    expect(c.getState().lastRead).toEqual(['a', 'b']);
    expect(seen).toHaveBeenCalledTimes(4); // level changes nothing in state
  });

  it('brings a late engine up to the current state', () => {
    const c = createStageController();
    c.dispatch({ type: 'wake' });
    c.dispatch({ type: 'hands', target: 'Notepad' });
    const e = fakeEngine();
    c.attach(e);
    expect(e.ignite).toHaveBeenCalled();
    expect(e.setMood).toHaveBeenCalledWith('listening');
    expect(e.setHands).toHaveBeenCalledWith(true);
  });
});
