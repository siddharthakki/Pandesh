import { describe, expect, it } from 'vitest';
import { needsCards, NEEDS_ON_STAGE } from '../renderer-v2/src/stage/live/liveModel';
import { isStaleWorker } from '../renderer-v2/src/boardModel';
import { approvalLine, whereItRuns, type BridgeApproval } from '../renderer-v2/src/agentApprovalModel';

const now = Date.parse('2026-12-05T15:00:00Z');
const approval = (id: string, extra: Partial<BridgeApproval> = {}): BridgeApproval => ({
  requestId: `apr_${id}`, taskId: `ptask_${id}`, executor: 'opencode', agentLabel: 'OpenCode', provider: 'this PC (OpenCode runs on your local model "gemma4:26b")', model: null,
  project: { name: 'Pandesh', branch: 'main', commit: 'abc', access: 'read-write', uncommittedFiles: 0 },
  accessLevel: 'Read-only inspection of a private copy: it may read files and run existing tests, it cannot change anything',
  exposure: [], instruction: 'Room task: Inspect the Room loop guard\nIn the Pandesh project, read core/domain/room.ts.', sensitivity: 'normal', sensitivityReasons: [],
  includeContext: false, requestedBy: 'room:owner', requestedAt: '2026-12-05T14:50:00Z', expiresAt: '2026-12-05T15:20:00Z', ...extra,
});
const asInput = (a: BridgeApproval) => ({ requestId: a.requestId, agentLabel: a.agentLabel, line: approvalLine(a), task: 'Inspect the Room loop guard', expiresAt: a.expiresAt, confidential: a.sensitivity === 'confidential' });
const worker = (id: string, state: 'failed' | 'awaiting_review', since: string) => ({ storyId: id, title: `Worker ${id}`, agent: 'opencode', state, reason: 'Stopped.', since, conversationId: null, canRetry: true });

describe('Build 276: agent approval cards are visible where the owner looks', () => {
  it('puts a waiting agent approval first on the Stage with Allow / Don\'t allow, before older items', () => {
    const cards = needsCards({ tasks: [], workers: [worker('w1', 'awaiting_review', '2026-12-05T14:59:00Z')], now, approvals: [asInput(approval('1'))] });
    expect(cards[0]).toMatchObject({ id: 'needs:approval:apr_1', kind: 'decision', title: 'Allow OpenCode: Inspect the Room loop guard' });
    expect(cards[0].actions?.map((a) => a.id)).toEqual(['allow', 'refuse', 'work']);
    expect(cards[0].body).toBe('OpenCode: read-only look at Pandesh · runs on this PC');
  });

  it('a confidential card is never one click on the Stage: it opens the full card in Work', () => {
    const [card] = needsCards({ tasks: [], workers: [], now, approvals: [asInput(approval('2', { sensitivity: 'confidential', sensitivityReasons: ['secret'] }))] });
    expect(card.actions).toEqual([{ id: 'work', label: 'Review in Work', primary: true }]);
  });

  it('several approvals still fit the Stage limit with a "+N more" card', () => {
    const cards = needsCards({ tasks: [], workers: [], now, approvals: ['a', 'b', 'c', 'd', 'e'].map((x) => asInput(approval(x))) });
    expect(cards).toHaveLength(NEEDS_ON_STAGE + 1);
    expect(cards[NEEDS_ON_STAGE].title).toBe('+2 more waiting');
  });

  it('says plainly whether the data leaves the PC', () => {
    expect(whereItRuns(approval('3'))).toBe('runs on this PC');
    expect(whereItRuns(approval('4', { provider: 'Anthropic (Claude, your Claude account; may cost money)' }))).toBe('sends data to Anthropic');
  });
});

describe('Build 276: a stopped worker is not "Needs you" forever', () => {
  it('a stopped worker leaves Needs you after a day; one waiting for review stays a week', () => {
    expect(isStaleWorker({ state: 'failed', since: '2026-12-05T03:00:00Z' }, now)).toBe(false);
    expect(isStaleWorker({ state: 'failed', since: '2026-12-04T12:00:00Z' }, now)).toBe(true); // the owner's day-old card
    expect(isStaleWorker({ state: 'awaiting_review', since: '2026-12-01T12:00:00Z' }, now)).toBe(false);
    expect(isStaleWorker({ state: 'awaiting_review', since: '2026-11-20T12:00:00Z' }, now)).toBe(true);
    expect(needsCards({ tasks: [], workers: [worker('old', 'failed', '2026-12-04T10:00:00Z')], now })).toEqual([]);
  });
});

describe('Build 276: answer cards and voice never show a raw markdown table', () => {
  it('turns table rows into plain lines and drops the header rule', async () => {
    const { speakable, tablesAsLines } = await import('../renderer-v2/src/stage/live/liveModel');
    const answer = 'Your biggest folders:\n\n| Folder Name | Size |\n| :--- | ---: |\n| Downloads | 12 GB |\n| Videos | 8 GB |\n\nWant me to clean one?';
    expect(tablesAsLines(answer)).toBe('Your biggest folders:\n\nDownloads: 12 GB.\nVideos: 8 GB.\n\nWant me to clean one?');
    const said = speakable(answer);
    expect(said).toBe('Your biggest folders: Downloads: 12 GB. Videos: 8 GB. Want me to clean one?');
    expect(said).not.toMatch(/:---|Folder Name/);
  });
});

describe('Build 276: Drive and Tasks need Pandesh\'s own permission, not only Google\'s', () => {
  it('offers "Allow" when Google granted Drive but Pandesh\'s Drive permission is closed (the owner\'s "no read permission" answer)', async () => {
    const { googleActions, missingServiceGrant } = await import('../renderer-v2/src/googleModel');
    const base = { connected: true, calendarAccess: 'granted', services: { drive: true, tasks: true }, extraAccounts: [] } as never;
    const g = (coreAccess: Record<string, boolean>) => ({ ...(base as object), coreAccess }) as never;
    expect(missingServiceGrant(g({ gmail: true, calendar: true, drive: false, tasks: false }))).toBe(true);
    expect(googleActions(g({ gmail: true, calendar: true, drive: false, tasks: true }), 'connected' as never).allowAccess).toBe(true);
    expect(googleActions(g({ gmail: true, calendar: true, drive: true, tasks: true }), 'connected' as never).allowAccess).toBe(false);
    // An older host that does not report Drive/Tasks yet: nothing is offered on a guess.
    expect(missingServiceGrant(g({ gmail: true, calendar: true }))).toBe(false);
  });
});

describe('Build 276: the bottom of the Stage says the gist, not the tail of a long answer', () => {
  it('captions show the first sentences of a long answer; tree lines never reach the caption or the voice', async () => {
    const { captionOf } = await import('../renderer-v2/src/stage/stageModel');
    const { speakable } = await import('../renderer-v2/src/stage/live/liveModel');
    const answer = speakable('Here is your D: drive as a tree. The biggest folder is AI.\n├── 📂 AISignalCheck (72.05 GB)\n└── 📂 SteamLibrary (15.62 GB)\nWould you like me to expand any of these branches? For example, I can list all the subfolders inside D:\Games.');
    expect(answer).not.toMatch(/[├└─]/);
    expect(answer).toContain('72.05 GB'); // digits survive
    const cap = captionOf(answer);
    expect(cap.startsWith('Here is your D: drive as a tree. The biggest folder is AI.')).toBe(true);
    expect(cap.endsWith(' …')).toBe(true);
    expect(cap.length).toBeLessThanOrEqual(182);
    expect(captionOf('Done.')).toBe('Done.');
  });

  it('a stopped worker card offers "Close task" so the owner can be done with it', async () => {
    const [card] = needsCards({ tasks: [], workers: [worker('w9', 'failed', '2026-12-05T14:00:00Z')], now });
    expect(card.actions?.map((a) => a.label)).toEqual(['Retry', 'Close task']);
  });
});
