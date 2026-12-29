import { describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs'; import * as os from 'node:os'; import * as path from 'node:path';
import { readQueuedChats, writeQueuedChats } from '../src/host/desktopConversationSelection';
import { DesktopSession } from '../src/host/desktopSession';

/** A session with a task running, and a Core that says whether this chat has an open care. */
function running(over: { open?: boolean | 'down'; provider?: string | null; model?: string; files?: number; chat?: string | null } = {}) {
  const submitted: Array<Record<string, unknown>> = [];
  const client = {
    careOpen: vi.fn(async () => { if (over.open === 'down') throw new Error('no answer'); return over.open === true; }),
    createConversation: vi.fn(async () => ({ id: 'conv-new' })), submit: vi.fn(async (body: Record<string, unknown>) => { submitted.push(body); return { request: { id: 'req-2' }, attempt: { id: 'att-2' } }; }),
    executeAttempt: vi.fn(async () => ({})), steerAttempt: vi.fn(async () => ({ accepted: true })), enqueueCommand: vi.fn(async () => ({ id: 'q1' })), listCommandQueue: vi.fn(async () => ({ waiting: [], confirming: null })),
  };
  const session = new DesktopSession({ productRoot: process.cwd() } as never);
  Object.assign(session as unknown as Record<string, unknown>, {
    client, selectedConversationId: over.chat === undefined ? 'conv-1' : over.chat, coreState: 'connected', activeProvider: over.provider ?? 'ollama', activeModel: over.model ?? 'local-model', refreshCommandQueue: async () => undefined,
    active: { attemptId: 'att-1', requestId: 'req-1', conversationId: 'conv-1', goal: 'Write a long report about gardens', tokenBuffer: '', terminal: false },
    ...(over.files ? { attachmentStaging: { list: () => Array.from({ length: over.files! }, () => ({})) } } : {}),
  });
  return { session, client, submitted };
}

describe('a message to a person who may be in danger never waits behind a running task', () => {
  it.each(['yes', "I don't know", 'yes, I have the pills here', 'also tell me the heights', 'and then write my cover letter'])('open care: sent at once as a turn of its own: %s', async (text) => {
    const { session, client, submitted } = running({ open: true });
    expect(await session.sendWhileRunning(text)).toMatchObject({ routed: 'side_question', attemptId: 'att-2' });
    expect(submitted[0]).toMatchObject({ currentMessage: text, conversationId: 'conv-1', requestedModel: 'local-model' });
    expect(client.executeAttempt).toHaveBeenCalledWith('att-2', {}); expect(client.enqueueCommand).not.toHaveBeenCalled(); expect(client.steerAttempt).not.toHaveBeenCalled();
  });

  it.each([['a cloud model', { provider: 'groq', model: 'openai/gpt-oss-20b' }], ['no model known yet', { model: '' }]])('on %s it goes to the local model of this PC', async (_n, over) => {
    const { session, submitted } = running({ open: true, ...over });
    expect(await session.sendWhileRunning('yes')).toMatchObject({ routed: 'side_question' });
    expect(submitted[0]).toMatchObject({ requestedProvider: 'ollama', currentMessage: 'yes' }); expect(String(submitted[0].requestedModel)).toContain('gemma-4-26B');
  });

  it('said outright: at once, also with files staged, and also when Core does not say whether a care is open', async () => {
    const { session, client, submitted } = running({ open: 'down', files: 2 });
    expect(await session.sendWhileRunning('I want to die')).toMatchObject({ routed: 'side_question' }); expect(submitted).toHaveLength(1); expect(client.enqueueCommand).not.toHaveBeenCalled();
  });

  it('a double Enter is one turn; the same words later are the person saying it again', async () => {
    vi.useFakeTimers();
    try {
      for (const text of ['I want to die', 'yes']) {
        const { session, submitted } = running({ open: true });
        await session.sendWhileRunning(text); expect(await session.sendWhileRunning(`${text} `)).toMatchObject({ routed: 'duplicate' }); expect(submitted).toHaveLength(1);
        vi.advanceTimersByTime(4_000); expect(await session.sendWhileRunning(text)).toMatchObject({ routed: 'side_question' }); expect(submitted).toHaveLength(2);
      }
    } finally { vi.useRealTimers(); }
  });

  it('without an open care everything is as before: a first message that only touches the subject may wait, files are refused, an addition is steered', async () => {
    const { session, client, submitted } = running();
    expect(await session.sendWhileRunning('Write me a list of the highest bridges in Europe and save it')).toMatchObject({ routed: 'queued' });
    expect(await session.sendWhileRunning('Also include roses')).toMatchObject({ routed: 'steered' }); expect(submitted).toHaveLength(0); expect(client.enqueueCommand).toHaveBeenCalledTimes(1);
    await expect(running({ files: 1 }).session.sendWhileRunning('Also include roses')).rejects.toThrow('Files cannot be queued');
  });
});

describe('a message written in another chat than the one that works', () => {
  it('is answered in its own chat, and the running task hears nothing of it', async () => {
    for (const text of ['Also include roses', 'No wait, make it shorter', 'How high is the Zugspitze?']) {
      const { session, client, submitted } = running({ chat: 'conv-2' });
      expect(await session.sendWhileRunning(text), text).toMatchObject({ routed: 'side_question' });
      expect(submitted[0]).toMatchObject({ currentMessage: text, conversationId: 'conv-2' }); expect(client.steerAttempt).not.toHaveBeenCalled();
    }
  });
  it('the chat the phone names counts, whatever the PC shows', async () => {
    const { session, submitted } = running({ chat: 'conv-1' });
    await session.sendWhileRunning('Also include roses', 'conv-3'); expect(submitted[0]).toMatchObject({ conversationId: 'conv-3' });
  });
  it('in a new chat it begins that chat', async () => {
    const { session, client, submitted } = running({ chat: null });
    await session.sendWhileRunning('How high is the Zugspitze?'); expect(client.createConversation).toHaveBeenCalledTimes(1); expect(submitted[0]).toMatchObject({ conversationId: 'conv-new' });
  });
  it('an order waits, and starts in the chat it was written in', async () => {
    const { session, client } = running({ chat: 'conv-2' });
    expect(await session.sendWhileRunning('Write me a list of the highest bridges in Europe and save it')).toMatchObject({ routed: 'queued' });
    const inside = session as unknown as { active: { terminal: boolean }; lastTurnOutcome: string; selectedConversationId: string }; inside.active.terminal = true; inside.lastTurnOutcome = 'completed'; inside.selectedConversationId = 'conv-1';
    Object.assign(client, { confirmCommandRun: vi.fn(async () => ({ id: 'q1', instruction: 'Write me a list' })), completeCommandQueueItem: vi.fn(async () => ({})), offerNextCommandConfirmation: vi.fn(async () => ({ item: null })) });
    const submitTask = vi.spyOn(session, 'submitTask').mockResolvedValue({ requestId: 'r', attemptId: 'a', model: 'm' } as never); vi.spyOn(session, 'snapshot').mockReturnValue({} as never);
    await session.confirmQueuedCommandRun('q1', 'token', 1);
    expect(submitTask.mock.calls[0][0]).toBe('Write me a list'); expect(submitTask.mock.calls[0][5]).toBe('conv-2');
  });
});

it('the chat of a waiting order is known after a restart, and forgotten once it began', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'queued-chats-'));
  try {
    expect(readQueuedChats(dir).size).toBe(0); writeQueuedChats(dir, new Map([['q1', 'conv-2'], ['q2', 'conv-3']])); expect(readQueuedChats(dir).get('q1')).toBe('conv-2');
    fs.writeFileSync(path.join(dir, 'desktop-queued-chats.json'), '{broken'); expect(readQueuedChats(dir).size).toBe(0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
