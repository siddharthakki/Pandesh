import { afterEach, describe, expect, it } from 'vitest';
import { ordersPhoneWork, phoneGap } from '../runtime/phone/phoneHonest';
import { phoneAsks } from '../runtime/phone/phoneAsks';
import { createPhoneCapabilityAdapter } from '../runtime/phone/phoneCapability';
import { createPiHarness, type PiHarness } from './support/piHarness';

const ASK = 'Open the Calculator on my phone and work out 12 times 34 in it';
const did = (text: string, status = 'completed', tool = 'phone_act') => [{ tool, status, text }];
let h: PiHarness | undefined;
afterEach(async () => { phoneAsks.report([]); await h?.close(); h = undefined; });

describe('an order for the phone is done there, in this turn', () => {
  it('knows an order from a question about it', () => {
    for (const t of [ASK, 'can you open the clock on my phone', 'Öffne den Kalender auf meinem Handy', 'search for shoes in the browser on my phone']) expect(ordersPhoneWork(t), t).toBe(true);
    for (const t of ['What can you do on my phone', 'which apps can you open on my phone?', 'Can you open apps on my phone?', 'Open the Calculator', 'open it on my PC, not on my phone', 'what came in on my phone']) expect(ordersPhoneWork(t), t).toBe(false);
  });
  it('a copied answer is none, and neither is a number the phone never showed', () => {
    expect(phoneGap(ASK, 'The result on your phone is 408.', [])?.say).toMatch(/did nothing on your phone/);
    expect(phoneGap(ASK, 'The result on your phone is 408.', did('field "" = "Input 0"'))?.say).toMatch(/^408 is not from your phone/);
    expect(phoneGap(ASK, '12 times 34 is 408.', did('field "" = "Input 408"'))).toBeNull(); expect(phoneGap(ASK, 'It shows 1.408.', did('"1,408"'))).toBeNull();
    expect(phoneGap(ASK, 'I typed 12 and 34, at 10:45.', did('x'))).toBeNull(); expect(phoneGap(ASK, 'It did not work.', did('NOT DONE', 'failed'))).toBeNull();
    expect(phoneGap('What is 12 times 34?', '408', [])).toBeNull();
  });
  const live = async (script: Parameters<typeof createPiHarness>[0]) => {
    let sum = '0'; phoneAsks.report([{ id: 'p', name: 'Phone', can: ['screen'] }]); let on = true;
    void (async () => { while (on) for (const a of await phoneAsks.take(50)) { if (a.what === 'act') sum = '408'; phoneAsks.answer(a.id, a.phone, { ok: true, result: { app: 'Calculator', lines: [`[1] field "" = "${sum}"`], done: ['tapped "="'] } }); } })();
    h = await createPiHarness({ ...script, capabilities: [createPhoneCapabilityAdapter()] }); try { return await h.run(ASK, { noFolder: true }); } finally { on = false; }
  };
  it('the model is asked once more and does it', async () => {
    let n = 0; const t = await live({ script: () => (++n === 1 ? { text: 'The result of 12 times 34 on your phone is 408.' } : n === 2 ? { tool: { name: 'phone_act', args: { steps: [{ do: 'open_app', app: 'Calculator' }] } } } : { text: 'Your phone shows 408.' }) });
    expect(t.toolRows.some((r) => r.toolName === 'phone_act' && r.status === 'succeeded')).toBe(true); expect(t.reply).toMatch(/Your phone shows 408/); expect(t.reply).not.toMatch(/did nothing/);
  });
  it('one that keeps telling the old answer is not believed', async () => {
    const t = await live({ script: () => ({ text: 'The result of 12 times 34 on your phone is 408.' }) });
    expect(t.toolRows.filter((r) => r.toolName.startsWith('phone_'))).toHaveLength(0); expect(t.reply).toMatch(/I did nothing on your phone this time/); expect(t.events.filter((e) => e.eventType === 'phone_work_asked_again')).toHaveLength(2);
  });
});
