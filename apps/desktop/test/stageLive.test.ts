import { describe, expect, it } from 'vitest';
import { buildLiveGraph, familyOf, handsFor, isFiller, needsCards, NEEDS_ON_STAGE, SKILL_FAMILIES, skillNodeId, speakable, stepsToTasks, toolCard, newSentences, voiceCommand, historyItems, satellitesOf, mayUseLastReply, finishLine } from '../renderer-v2/src/stage/live/liveModel';

describe('Stage live: tool families', () => {
  it('maps real tool names to the right skill star', () => {
    const cases: Array<[string, string]> = [
      ['gmail_search', 'gmail'], ['calendar_list_events', 'calendar'], ['drive_read_file', 'drive'], ['google_tasks_create', 'gtasks'],
      ['browser_goto', 'browser'], ['operate_browser_read', 'browser'], ['desktop_act', 'desktop'], ['desktop_screenshot', 'screen'],
      ['find_files', 'files'], ['move_file', 'files'], ['delegate_to_opencode', 'coders'], ['comfyui_generate_image', 'image'],
      ['build_scene', 'workshop'], ['memory_recall', 'memory'], ['create_reminder', 'reminders'], ['get_weather', 'weather'],
      ['mission_start', 'missions'], ['navigate_to', 'navigate'], ['get_system_info', 'pc'],
    ];
    for (const [tool, fam] of cases) expect(familyOf(tool)?.id, tool).toBe(fam);
    expect(familyOf('calculate')).toBeNull();
    expect(familyOf(undefined)).toBeNull();
  });

  it('only screen-driving tools are "hands"', () => {
    expect(handsFor('browser_click', 'Send button')).toBe('Browser · Send button');
    expect(handsFor('desktop_act', '')).toBe('Windows apps');
    expect(handsFor('gmail_search', 'inbox')).toBeNull();
    expect(handsFor('desktop_screenshot', 'look')).toBeNull();
  });
});

describe('Stage live: the brain', () => {
  const now = Date.parse('2026-12-04T12:00:00Z');
  it('has one star per skill even with no data, and nothing made up', () => {
    const g = buildLiveGraph({ now });
    expect(g.nodes).toHaveLength(SKILL_FAMILIES.length);
    expect(g.nodes.every((n) => n.kind === 'skill')).toBe(true);
    expect(g.edges).toEqual([]);
  });

  it('turns mail into mails and senders, linked, with stable ids', () => {
    const mail = [
      { id: 'm1', subject: 'Re: Heating', fromName: 'R. Verma', fromAddress: 'RV@example.com', received: '2026-12-04T08:14:00Z', folder: 'Inbox' },
      { id: 'm2', subject: 'Rent receipt', fromName: 'R. Verma', fromAddress: 'rv@example.com', received: '2026-12-01T08:00:00Z' },
    ];
    const g = buildLiveGraph({ mail, now });
    const person = g.nodes.find((n) => n.id === 'person:rv@example.com');
    expect(person?.summary).toContain('2 recent mails');
    expect(g.nodes.find((n) => n.id === 'mail:m1')).toMatchObject({ kind: 'mail', label: 'Re: Heating', when: 'today' });
    expect(g.edges).toContainEqual({ from: 'person:rv@example.com', to: 'mail:m2' });
    expect(g.edges).toContainEqual({ from: skillNodeId('gmail'), to: 'mail:m1' });
    expect(g.nodes.filter((n) => n.id === 'person:rv@example.com')).toHaveLength(1);
  });

  it('maps the knowledge graph, skipping clusters and dangling edges', () => {
    const brain = {
      nodes: [{ id: 'entity:1', type: 'entity', label: 'Pandesh' }, { id: 'doc:2', type: 'document', label: 'lease.pdf' }, { id: 'cluster:fact', type: 'cluster', label: 'Facts' }],
      edges: [{ from: 'entity:1', to: 'doc:2' }, { from: 'entity:1', to: 'cluster:fact' }],
    };
    const g = buildLiveGraph({ brain, now });
    expect(g.nodes.find((n) => n.id === 'brain:doc:2')?.kind).toBe('file');
    expect(g.nodes.some((n) => n.id === 'brain:cluster:fact')).toBe(false);
    expect(g.edges).toContainEqual({ from: 'brain:entity:1', to: 'brain:doc:2' });
    expect(g.edges.some((e) => e.to === 'brain:cluster:fact')).toBe(false);
  });

  it('every edge joins two existing stars', () => {
    const g = buildLiveGraph({
      brain: { nodes: [{ id: 'fact:1', type: 'fact', label: 'Likes tea' }], edges: [{ from: 'fact:1', to: 'fact:9' }] },
      mail: [{ id: 'x', subject: 'Hi', fromName: '', fromAddress: 'a@b.c', received: '' }],
      tasks: [{ attemptId: 't1', title: 'Book dentist', status: 'running' }],
      now,
    });
    const ids = new Set(g.nodes.map((n) => n.id));
    for (const e of g.edges) { expect(ids.has(e.from)).toBe(true); expect(ids.has(e.to)).toBe(true); }
  });
});

describe('Stage live: run steps and speech', () => {
  it('shows the last three tool steps as tasks', () => {
    const steps = [
      { id: '1', kind: 'model', label: 'Thinking', state: 'ok' },
      { id: '2', kind: 'tool', label: 'Search mail', state: 'ok', toolName: 'gmail_search' },
      { id: '3', kind: 'tool', label: 'Read thread', state: 'failed', toolName: 'gmail_read_thread' },
      { id: '4', kind: 'tool', label: 'Check calendar', state: 'ok', toolName: 'calendar_list_events' },
      { id: '5', kind: 'tool', label: 'Open site', state: 'running', toolName: 'browser_goto' },
    ];
    expect(stepsToTasks(steps)).toEqual([
      { id: 'step:3', title: 'Read thread', state: 'failed', progress: 'Gmail' },
      { id: 'step:4', title: 'Check calendar', state: 'done', progress: 'Calendar' },
      { id: 'step:5', title: 'Open site', state: 'running', progress: 'Browser' },
    ]);
  });

  it('speaks text without code or markdown', () => {
    expect(speakable('**Done.** See [the PR](http://x).\n```ts\nconst a = 1;\n```\n# Next')).toBe('Done. See the PR. (code block) Next');
  });
});

describe('Stage live: follow-up listening', () => {
  it('drops lone acknowledgements, keeps real requests', () => {
    for (const t of ['Yeah.', 'ok', 'Thank you!', 'hmm', 'No.', 'Yes.', 'Thanks!', 'yes  ']) expect(isFiller(t), t).toBe(true);
    for (const t of ['Yeah, send it', 'Open Excel', 'thanks, now file the invoices']) expect(isFiller(t), t).toBe(false);
  });
});

describe('Stage live: "needs you" cards (Build 267)', () => {
  const now = Date.parse('2026-12-05T12:00:00Z');
  const task = (id: string, status: string, extra: Record<string, unknown> = {}) => ({ attemptId: id, title: `Task ${id}`, status, live: true, interrupted: false, conversationId: `c-${id}`, createdAt: '2026-12-05T11:00:00Z', ...extra });
  const worker = (id: string, state: 'failed' | 'awaiting_review', extra: Record<string, unknown> = {}) => ({ storyId: id, title: `Worker ${id}`, agent: 'Claude Code', state, reason: 'Tests failed. More detail here.', since: '2026-12-05T10:00:00Z', conversationId: `w-${id}`, canRetry: true, ...extra });

  it('shows only what Work counts as needs you, newest first, with honest buttons', () => {
    const cards = needsCards({ tasks: [task('a', 'waiting_for_approval'), task('b', 'running'), task('c', 'completed')], workers: [worker('w1', 'failed'), worker('w2', 'awaiting_review')], now });
    expect(cards.map((c) => c.id)).toEqual(['needs:task:a', 'needs:worker:w1', 'needs:worker:w2']);
    expect(cards[0].actions).toEqual([{ id: 'review', label: 'Review', primary: true }]);
    expect(cards[1].actions?.map((a) => a.id)).toEqual(['retry', 'chat', 'close']); // Build 276: Close task
    expect(cards[1].body).toBe('Tests failed.');
    expect(cards[2].actions).toEqual([{ id: 'chat', label: 'Review in chat', primary: true }]);
    expect(cards.every((c) => c.kind === 'decision')).toBe(true);
  });

  it('never repeats the approval already on the Stage, skips week-old workers, and offers no retry Core refuses', () => {
    const cards = needsCards({ tasks: [task('a', 'waiting_for_approval')], workers: [worker('old', 'failed', { since: '2026-11-20T10:00:00Z' }), worker('nr', 'failed', { canRetry: false, conversationId: null })], now, decisionShown: true });
    // Two waiting tasks and one approval up: only the one Core is asking about (the snapshot's attempt) is hidden.
    expect(needsCards({ tasks: [task('a', 'waiting_for_approval'), task('b', 'waiting_for_approval')], workers: [], now, decisionShown: true, shownAttemptId: 'b' }).map((c) => c.id)).toEqual(['needs:task:a']);
    expect(cards.map((c) => c.id)).toEqual(['needs:worker:nr']);
    expect(cards[0].actions).toEqual([{ id: 'close', label: 'Close task' }]); // Build 276: no retry, no chat, but the owner can still be done with it
  });

  it(`shows at most ${NEEDS_ON_STAGE}, then one "+N more" card that opens Work`, () => {
    const tasks = Array.from({ length: 6 }, (_, i) => task(`t${i}`, 'waiting_for_approval', { createdAt: `2026-12-05T0${i}:00:00Z` }));
    const cards = needsCards({ tasks, workers: [], now });
    expect(cards).toHaveLength(NEEDS_ON_STAGE + 1);
    expect(cards[0].id).toBe('needs:task:t5');
    expect(cards.at(-1)).toMatchObject({ id: 'needs:more', title: '+3 more waiting', actions: [{ id: 'work', label: 'Open Work' }] });
    expect(needsCards({ tasks: [], workers: [], now })).toEqual([]);
  });
});
describe('Stage live: real tool results as cards (Build 268)', () => {
  const act = (preview: Record<string, unknown> | null, extra: Record<string, unknown> = {}) => ({ id: 'inv1', state: 'completed', title: 'Step', preview, ...extra });

  it('a picture becomes an image card from its own star, with Open', () => {
    const c = toolCard(act({ title: 'Poster', artifactIds: ['art_1'] }), 'comfyui_generate_image', undefined, '09:41');
    expect(c).toMatchObject({ id: 'tool:inv1', kind: 'image', title: 'Poster', meta: 'Image Studio · 09:41', sourceNodeId: skillNodeId('image'), artifactId: 'art_1', actions: [{ id: 'open', label: 'Open' }] });
  });

  it('a code change shows the diff and what the tests said', () => {
    const c = toolCard(act({ title: 'Edit add.js', diff: '-  return a - b\n+  return a + b', tests: { passed: 3, failed: 0, line: '3 passed' } }), 'delegate_to_opencode');
    expect(c?.kind).toBe('code');
    expect(c?.body).toBe('-  return a - b\n+  return a + b\n✓ 3 passed');
  });

  it('a command shows itself, the end of its output and how it ended', () => {
    const c = toolCard(act({ command: 'npm test', excerpt: 'a\nb\nc\nd\ne\nf\ng\nTests 2 failed', exitCode: 1 }), 'run_command');
    expect(c).toMatchObject({ kind: 'code', title: '$ npm test' });
    expect(c?.body?.split('\n')).toEqual(['c', 'd', 'e', 'f', 'g', 'Tests 2 failed', '✗ exit 1']);
  });

  it('a web page shows where it is, with Open page; mail and apps get their own kinds', () => {
    expect(toolCard(act({ title: 'Ollama releases', url: 'https://www.github.com/ollama/releases', excerpt: 'v0.40   released' }), 'governed_research')).toMatchObject({ kind: 'web', meta: 'Web research · github.com', body: 'v0.40 released', actions: [{ id: 'open', label: 'Open page' }] });
    expect(toolCard(act({ title: '3 unread', excerpt: 'Rent receipt from R. Verma' }), 'gmail_search')?.kind).toBe('mail');
    expect(toolCard(act(null, { detail: 'Excel is open' }), 'desktop_act')).toMatchObject({ kind: 'app', body: 'Excel is open' });
  });

  it('never invents: no content, a failed step or a bookkeeping tool gets no card; secrets are masked', () => {
    expect(toolCard(act(null), 'gmail_search')).toBeNull();
    expect(toolCard(act({ excerpt: 'x' }, { state: 'failed' }), 'gmail_search')).toBeNull();
    expect(toolCard(act({ excerpt: 'remembered' }), 'memory_recall')).toBeNull();
    expect(toolCard(act({ excerpt: 'x' }), 'calculate')).toBeNull();
    const c = toolCard(act({ command: 'curl -H "key: sk-123"', exitCode: 0 }), 'run_command', (s) => s.replace(/sk-\d+/g, '••••'));
    expect(c?.title).toBe('$ curl -H "key: ••••"');
  });
});
describe('Stage live: Build 268 polish', () => {
  it('drops the diff header lines (the title names the file)', () => {
    const c = toolCard({ id: 'i', state: 'completed', preview: { title: 'thursday.txt', path: 'notes/thursday.txt', diff: '--- a/notes/thursday.txt\n+++ b/notes/thursday.txt\n@@ -1,0 +1,1 @@\n+A productive day of work.' } }, 'write_file');
    expect(c).toMatchObject({ kind: 'code', title: 'thursday.txt', body: '+A productive day of work.', sourceNodeId: skillNodeId('files') });
  });
  it('captions never show leaked thinking-channel markers', () => {
    expect(speakable('I shall check, sir. thought <channelI am afraid I cannot.')).toBe('I shall check, sir. I am afraid I cannot.');
    expect(speakable('<|channel|>Done.<|end|>')).toBe('Done.');
  });
});
describe('Stage live: Build 269 voice', () => {
  it('speaks finished sentences as they are written, never a half sentence or half-written code', () => {
    expect(newSentences('Hello there', 0)).toEqual({ chunk: '', upTo: 0 });
    const a = newSentences('Hello there. I am check', 0);
    expect(a).toEqual({ chunk: 'Hello there.', upTo: 12 });
    expect(newSentences('Hello there. I am checking now. Pi is 3', a.upTo)).toEqual({ chunk: 'I am checking now.', upTo: 31 });
    expect(newSentences('Pi is 3.14 today. More', 0).chunk).toBe('Pi is 3.14 today.');
    expect(newSentences('Here it is. ```js\nconst a = 1; const b = 2;', 0).chunk).toBe('Here it is.');
  });

  it('knows a spoken command from a request', () => {
    expect(voiceCommand('Stop.', false)).toBe('stop');
    expect(voiceCommand('Hey Pandesh, stop talking', false)).toBe('stop');
    expect(voiceCommand('Yes, allow it.', true)).toBe('approve');
    expect(voiceCommand('No.', true)).toBe('deny');
    expect(voiceCommand('Go ahead', true)).toBe('approve');
    // Without a decision on the Stage, yes/no are not commands; and real requests never are.
    expect(voiceCommand('Yes', false)).toBeNull();
    expect(voiceCommand('Stop the music in Spotify and open my mail please', false)).toBeNull();
    expect(voiceCommand('yes send the invoice to Ravi now', true)).toBeNull();
    expect(voiceCommand('cancel', true)).toBe('deny');
    expect(voiceCommand('cancel', false)).toBe('stop');
  });

  it('B-06: "stop everything" is its own command; plain "stop" keeps its meaning', () => {
    expect(voiceCommand('Stop everything.', false)).toBe('stop_all');
    expect(voiceCommand('Hey Pandesh, stop everything now', false)).toBe('stop_all');
    expect(voiceCommand('emergency stop', true)).toBe('stop_all');
    expect(voiceCommand('stop', false)).toBe('stop');
    expect(voiceCommand('stop talking', false)).toBe('stop');
    expect(voiceCommand('stop everything in the kitchen and play music', false)).toBeNull();
  });
});
describe('Stage live: Build 270 history and orbit', () => {
  const msgs = [
    { id: '1', role: 'user', content: 'Hi' }, { id: '2', role: 'assistant', content: '**Hello**, sir.' },
    { id: '3', role: 'system', content: 'internal' }, { id: '4', role: 'user', content: 'What is 2+2?' }, { id: '5', role: 'assistant', content: 'Four.' },
  ];
  it('shows earlier messages, not the exchange already in the captions, as plain text', () => {
    expect(historyItems(msgs, true)).toEqual([{ id: '1', who: 'you', text: 'Hi' }, { id: '2', who: 'pandesh', text: 'Hello, sir.' }]);
    expect(historyItems(msgs, false).map((m) => m.id)).toEqual(['1', '2', '4', '5']);
    expect(historyItems(msgs, false, 2).map((m) => m.id)).toEqual(['4', '5']);
  });
  it('only live running tasks orbit, with how long they have run', () => {
    const sats = satellitesOf([
      { attemptId: 'a', title: 'Build site', status: 'running', live: true, interrupted: false, elapsedMs: 125_000 },
      { attemptId: 'b', title: 'Dead worker', status: 'running', live: false, interrupted: false, elapsedMs: 1 },
      { attemptId: 'c', title: 'Done', status: 'completed', live: false, interrupted: false },
      { attemptId: 'd', title: '', status: 'validating', live: true, interrupted: false, elapsedMs: 3_900_000 },
    ]);
    expect(sats).toEqual([{ id: 'a', label: 'Build site', sub: '2 min' }, { id: 'd', label: 'Task', sub: '1 h 5 min' }]);
  });
});
describe('Stage live: how a turn ends (Build 326)', () => {
  it('falls back to the last reply only when the turn completed and nothing streamed', () => {
    expect(mayUseLastReply('', 'completed')).toBe(true);
    expect(mayUseLastReply('   ', 'completed')).toBe(true);
    expect(mayUseLastReply('', 'failed')).toBe(false);
    expect(mayUseLastReply('', 'cancelled')).toBe(false);
    expect(mayUseLastReply('', 'interrupted')).toBe(false);
    expect(mayUseLastReply('hello', 'completed')).toBe(false);
  });
  it('a failed or stopped turn with no text uses the failure or stopped wording', () => {
    expect(finishLine('', 'failed')).toBe('That did not work.');
    expect(finishLine('', 'cancelled')).toBe('Stopped.');
    expect(finishLine('', 'completed')).toBe('Done.');
    expect(finishLine('The answer.', 'completed')).toBe('The answer.');
  });
});
