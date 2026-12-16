import { describe, expect, it } from 'vitest';
import { shutdownIntentOf } from '../api/routes';
import { shutdownRequestBody } from '../../src/core-client/coreOwnership';

const info = { instanceId: 'core-1', dataDir: 'C:\\Data\\Pandesh' };
const address = { expectedInstanceId: 'core-1', expectedDataDir: 'C:\\Data\\Pandesh' };

describe('shutdownIntentOf', () => {
  it('reads "upgrade" as stated', () => {
    expect(shutdownIntentOf({ intent: 'upgrade' }, info)).toBe('upgrade');
    expect(shutdownIntentOf({ ...address, intent: 'upgrade' }, info)).toBe('upgrade');
  });

  it('reads "quit" only from a request that names this instance and this data directory', () => {
    expect(shutdownIntentOf({ ...address, intent: 'quit' }, info)).toBe('quit');
    expect(shutdownIntentOf({ intent: 'quit' }, info)).toBe('unknown');
    expect(shutdownIntentOf({ expectedInstanceId: 'core-1', intent: 'quit' }, info)).toBe('unknown');
    expect(shutdownIntentOf({ expectedDataDir: 'C:\\Data\\Pandesh', intent: 'quit' }, info)).toBe('unknown');
  });

  it.each([undefined, null, 'quit', {}, address, { ...address, intent: 'Quit' }, { ...address, intent: true }, { ...address, intent: 'stop' }, { ...address, reason: 'quit' }])(
    'is "unknown" for a missing or unrecognised intent: %j', (body) => {
      expect(shutdownIntentOf(body, info)).toBe('unknown');
    });
});

describe('shutdownRequestBody', () => {
  it('always carries the address and states the intent only when the caller knows it', () => {
    expect(shutdownRequestBody(info, info.dataDir, 'quit')).toEqual({ ...address, intent: 'quit' });
    expect(shutdownRequestBody(info, info.dataDir, 'upgrade')).toEqual({ ...address, intent: 'upgrade' });
    expect(shutdownRequestBody(info, info.dataDir, 'unknown')).toEqual(address);
  });

  it('what a host sends as a quit is what the Core reads as a quit', () => {
    expect(shutdownIntentOf(shutdownRequestBody(info, info.dataDir, 'quit'), info)).toBe('quit');
    expect(shutdownIntentOf(shutdownRequestBody(info, info.dataDir, 'unknown'), info)).toBe('unknown');
  });
});
