/**
 * Build 260 "Jarvis voice": the butler persona is chosen by the owner in the app, frozen by Core with the request, and
 * only changes tone (the prompt section says facts and outcomes stay exact).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openCoreDatabase } from '../db/openCore';
import type { CoreDatabase } from '../db/connection';
import { createConversation } from '../domain/conversations';
import { submitRequest } from '../domain/submission';
import { getAttemptContext } from '../domain/attemptContext';
import { BUTLER_PERSONA_PROMPT_SECTION, parseReplyPersona, replyPersonaOf, replyPersonaPromptSection } from '../domain/replyPersona';

let dir: string;
let db: CoreDatabase;
let conversationId: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-persona-'));
  db = openCoreDatabase(path.join(dir, 'core.db')).db;
  conversationId = createConversation(db, { mode: 'baat_kar', actor: 'test' }).id;
});
afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function submit(text: string, extra: { replyPersona?: 'standard' | 'butler'; toolPermissionPolicy?: Record<string, unknown> } = {}) {
  return submitRequest(db, {
    clientId: 'desktop', currentMessage: text, requestedMode: 'baat_kar', conversationId,
    requestedProvider: 'ollama', selectedModel: 'm', toolPermissionPolicy: extra.toolPermissionPolicy ?? {},
    capability: { hasWorkspace: false, gitCapable: false }, correlationId: `c-${Math.random()}`,
    ...(extra.replyPersona ? { replyPersona: extra.replyPersona } : {}),
  });
}

function frozenPersona(attemptId: string) {
  return replyPersonaOf(getAttemptContext(db, attemptId).approvalPolicy as Record<string, unknown>);
}

describe('reply persona', () => {
  it('Core freezes the butler persona from the explicit field only', () => {
    // Different texts: the same text again in the same conversation is the same request.
    expect(frozenPersona(submit('good morning', { replyPersona: 'butler' }).attempt.id)).toBe('butler');
    expect(frozenPersona(submit('good afternoon').attempt.id)).toBe('standard');
    expect(frozenPersona(submit('good evening', { replyPersona: 'standard' }).attempt.id)).toBe('standard');
    // A copy smuggled inside the tool policy is dropped.
    const smuggled = submit('hi', { toolPermissionPolicy: { profile: 'p', replyPersona: 'butler' } });
    const policy = getAttemptContext(db, smuggled.attempt.id).approvalPolicy as Record<string, unknown>;
    expect(policy.replyPersona).toBeUndefined();
    expect(policy.profile).toBe('p');
  });

  it('parses only "butler" as the butler persona', () => {
    expect(parseReplyPersona('butler')).toBe('butler');
    for (const v of ['Butler', 'jarvis', '', null, undefined, 1, { a: 1 }]) expect(parseReplyPersona(v)).toBe('standard');
  });

  it('the prompt section is present only for the butler and keeps facts and outcomes exact', () => {
    expect(replyPersonaPromptSection('standard')).toBe('');
    const s = replyPersonaPromptSection('butler');
    expect(s).toBe(BUTLER_PERSONA_PROMPT_SECTION);
    expect(s).toMatch(/"sir"/);
    expect(s).toMatch(/Every fact, number, name, date, file path, command and tool result stays exactly as it is/);
    expect(s).toMatch(/if something was not done, failed or is unknown, say so plainly first/);
  });
});
