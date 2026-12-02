import { describe, it, expect } from 'vitest';
import { isChosenCloudChat } from '../runtime/attemptModelBackend';
import { CloudCredentialStore } from '../runtime/cloudCredentials';

/**
 * Build 247. Live 2026-12-01: the owner picked an OpenRouter free model for a chat and every request failed in 40 ms
 * with "OpenRouter is not permitted for local read-only Core questions": isChosenCloudChat only accepted pool providers,
 * and isPoolProvider excludes 'openrouter' even when OpenRouter runs as a free-pool member.
 */
function context(modelSelection: Record<string, unknown>): any {
  return { selectedProvider: 'openrouter', selectedModel: 'nvidia/nemotron-3-ultra-550b-a55b:free', modelSelection };
}

function storeWithOpenRouterKey(): CloudCredentialStore {
  const store = new CloudCredentialStore();
  store.set('openrouter', { baseUrl: 'https://openrouter.ai/api/v1', apiKey: 'test-key-not-real' });
  return store;
}

describe('an OpenRouter chat the user picked counts as a chosen cloud chat', () => {
  it('accepts OpenRouter as a free-pool member when the user picked the chat', () => {
    expect(isChosenCloudChat(context({ cloudChatApproved: true }), storeWithOpenRouterKey())).toBe(true);
  });

  it('still refuses when the user did not pick the cloud chat', () => {
    expect(isChosenCloudChat(context({}), storeWithOpenRouterKey())).toBe(false);
  });

  it('still refuses the legacy spend-capped OpenRouter path', () => {
    expect(isChosenCloudChat(context({ cloudChatApproved: true, spendCapUsd: 1 }), storeWithOpenRouterKey())).toBe(false);
  });

  it('still refuses when no OpenRouter key was pushed', () => {
    expect(isChosenCloudChat(context({ cloudChatApproved: true }), new CloudCredentialStore())).toBe(false);
  });
});
