import { describe, it, expect } from 'vitest';
import { briefingAccountParts } from '../runtime/piAgentEngine';

// The accounts briefingConnectorJson fans out over; one call stands in for runConnectorTool's per-account answer.
const accounts = [
  { accountEmail: 'first@example.com' },
  { accountEmail: 'second@example.com' },
  { accountEmail: 'third@example.com' },
];

const okPart = (json: unknown) => ({ content: [{ text: JSON.stringify(json) }], isError: false });

describe('briefingAccountParts: the Google accounts the briefing asks at the same time', () => {
  it('asks every account at the same time, not one after another', async () => {
    // Fails on the old sequential code: a loop awaiting each call has exactly one call in flight at any moment.
    let inFlight = 0;
    let maxInFlight = 0;
    const started: string[] = [];
    const parts = await briefingAccountParts(accounts, async (accountEmail) => {
      started.push(accountEmail);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 30));
      inFlight -= 1;
      return okPart({ account: accountEmail });
    });
    expect(maxInFlight).toBe(3);
    expect(started).toEqual(accounts.map((a) => a.accountEmail));
    expect(parts.map((p) => p.ok)).toEqual([true, true, true]);
  });

  it('keeps the order of the accounts when one account throws, and the failure stays on that account', async () => {
    const parts = await briefingAccountParts(accounts, async (accountEmail) => {
      if (accountEmail === 'second@example.com') throw new Error('account offline');
      return okPart({ account: accountEmail });
    });
    expect(parts.map((p) => p.accountEmail)).toEqual(['first@example.com', 'second@example.com', 'third@example.com']);
    expect(parts[0]).toMatchObject({ ok: true, data: { account: 'first@example.com' } });
    expect(parts[1]).toMatchObject({ ok: false, reason: 'the call failed' });
    expect(parts[2]).toMatchObject({ ok: true, data: { account: 'third@example.com' } });
  });

  it('records a failed call (isError) on its own account with its reason, the others still return', async () => {
    const parts = await briefingAccountParts(accounts, async (accountEmail) => {
      if (accountEmail === 'second@example.com') {
        return { content: [{ text: 'NOT DONE (gmail_search_failed): Google account: second@example.com\naccount needs sign-in' }], isError: true };
      }
      return okPart({ account: accountEmail });
    });
    expect(parts[0]).toMatchObject({ ok: true, data: { account: 'first@example.com' } });
    expect(parts[1]).toMatchObject({ ok: false, reason: 'account needs sign-in' });
    expect(parts[2]).toMatchObject({ ok: true, data: { account: 'third@example.com' } });
  });
});
