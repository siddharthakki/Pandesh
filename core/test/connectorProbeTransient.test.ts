import { describe, expect, it } from 'vitest';
import { createConnectorCapabilityAdapter, type ConnectorProbe } from '../runtime/connectors/connectorCapability';

function adapterWith(results: Array<{ ok: boolean; reason?: string }>) {
  let i = 0;
  const probe: ConnectorProbe = async () => results[Math.min(i++, results.length - 1)]!;
  return createConnectorCapabilityAdapter({
    connectorId: 'google_drive', label: 'Google Drive', credentialEnvVar: 'PANDESH_TEST_NEVER_SET', isConnected: () => true,
    tools: [{ name: 'drive_read_file', tier: 'read', description: 'x', parameters: { type: 'object', properties: {} } }],
    probe,
  } as any);
}

describe('Build 281: a probe that did not finish never makes a working connector unavailable', () => {
  it('keeps the last good state when a later probe is cancelled or times out (production 21:23Z)', async () => {
    const a = adapterWith([{ ok: true }, { ok: false, reason: 'probe cancelled' }, { ok: false, reason: 'probe timed out' }]);
    expect((await a.probeHealth()).state).toBe('available');
    const cut = await a.probeHealth();
    expect(cut.state).toBe('available');
    expect(cut.reason).toMatch(/did not finish \(probe cancelled\); still using the last good result/);
    expect((await a.probeHealth()).state).toBe('available');
  });

  it('Build 282: probes asked for at the same time (several accounts\' tokens pushed) share one run', async () => {
    let runs = 0;
    const a = createConnectorCapabilityAdapter({
      connectorId: 'gmail', label: 'Gmail', credentialEnvVar: 'PANDESH_TEST_NEVER_SET', isConnected: () => true,
      tools: [{ name: 'gmail_search', tier: 'read', description: 'x', parameters: { type: 'object', properties: {} } }],
      probe: async () => { runs++; await new Promise((r) => setTimeout(r, 30)); return { ok: true }; },
    } as any);
    const all = await Promise.all([a.probeHealth(), a.probeHealth(), a.probeHealth(), a.probeHealth()]);
    expect(runs).toBe(1);
    expect(all.every((h) => h.state === 'available')).toBe(true);
    await a.probeHealth();
    expect(runs).toBe(2); // a later request probes again
  });

  it('with no good result yet, an interrupted probe is "degraded" (calls are tried), and a real error is still "unavailable"', async () => {
    expect((await adapterWith([{ ok: false, reason: 'probe cancelled' }]).probeHealth())).toMatchObject({ state: 'degraded', reason: expect.stringMatching(/calls are still tried/) });
    expect((await adapterWith([{ ok: false, reason: 'invalid_grant: token revoked' }]).probeHealth())).toMatchObject({ state: 'unavailable', reason: 'invalid_grant: token revoked' });
  });
});
