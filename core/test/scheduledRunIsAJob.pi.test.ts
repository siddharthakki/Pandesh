import { afterEach, describe, expect, it } from 'vitest';
import { createPiHarness, type PiHarness } from './support/piHarness';
import { SCHEDULER_CLIENT_ID } from '../domain/processTerminationPolicy';
import { LOOKUP_ONLY_TOOL } from '../runtime/replyReading';

let h: PiHarness | null = null;
afterEach(async () => { await h?.close(); h = null; });

describe('a scheduled run is a job', () => {
  it('is worked on, while the same words from the person ask for the record', async () => {
    h = await createPiHarness({ script: () => ({ text: 'Here is your widget report.' }) });
    const first = await h.run('Build me a small weather widget page');
    const conversationId = h.db.get<{ id: string }>('SELECT id FROM conversations LIMIT 1')!.id; void first;
    const ask = 'Status of the weather widget';
    const byPerson = await h.run(ask, { conversationId });
    expect(byPerson.reply).toMatch(/from the recorded state/);
    h.db.exec(`CREATE TRIGGER from_schedule AFTER INSERT ON requests BEGIN UPDATE requests SET clientId = '${SCHEDULER_CLIENT_ID}' WHERE id = NEW.id; END`);
    const bySchedule = await h.run(ask, { conversationId });
    expect(bySchedule.reply).not.toMatch(/from the recorded state/);
    expect(bySchedule.modelCalls.length).toBeGreaterThan(0);
  });

  it('a sum or a list of payments is an answer: no "steps not ticked off" under it', () => {
    for (const tool of ['money_calculator', 'gmail_recurring_payments']) expect(LOOKUP_ONLY_TOOL.test(tool), tool).toBe(true);
  });
});
