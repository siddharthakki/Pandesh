/** Answers to tap under a question (replyChoices.ts): taken from the last line, kept beside the message, shown on the last message only. */
import { describe, expect, it } from 'vitest';
import { openCoreDatabase } from '../db/openCore';
import { appendMessage, createConversation, listMessages } from '../domain/conversations';
import { submitRequest } from '../domain/submission';
import { recordRuntimeEvent } from '../domain/runtimeEvents';
import { REPLY_CHOICES_EVENT, takeChoices, withoutChoicesLine } from '../shared/replyChoices';

describe('the line of answers', () => {
  it.each([
    ['I found two budgets. Which one do you mean?\n\n>> The one from May | The one from June', 'I found two budgets. Which one do you mean?', ['The one from May', 'The one from June']],
    ['Soll ich die alte Datei löschen?\n>> Ja, löschen | **Nein, behalten** | Erst zeigen', 'Soll ich die alte Datei löschen?', ['Ja, löschen', 'Nein, behalten', 'Erst zeigen']],
    ['Tell me which Anna, and I write it.\n\n>> The one from work | My cousin', 'Tell me which Anna, and I write it.', ['The one from work', 'My cousin']],
    ['**Shall I send it?**\n  >> Yes | No  \n', '**Shall I send it?**', ['Yes', 'No']],
  ])('%j', (reply, text, choices) => expect(takeChoices(reply)).toEqual({ text, choices }));

  it.each([
    'Which one?\n>> Only one', '>> Yes | No',
    'Use it like this: cat a.txt >> b.txt | sort', 'Is this right?\n>> Yes | No\nBy the way, it rains.', '> quoted | text?', '',
    'Run a << 2 | b >> 1', 'It is (a) >> 3',
  ])('stays as it is: %j', (reply) => expect(takeChoices(reply)).toEqual({ text: reply, choices: [] }));

  it('answers that make no buttons stand in the reply as a list', () => {
    expect(takeChoices('Which one?\n>> a | b | c | d | e')).toEqual({ text: 'Which one?\n\n- a\n- b\n- c\n- d\n- e', choices: [] });
    expect(takeChoices(`Which?\n>> ${'x'.repeat(91)} | b`)).toEqual({ text: `Which?\n\n- ${'x'.repeat(91)}\n- b`, choices: [] });
  });

  it('is not shown while it is being written', () => {
    for (const part of ['Which one?\n>', 'Which one?\n>>', 'Which one?\n>> May | Ju']) expect(withoutChoicesLine(part)).toBe('Which one?');
    // Written right behind the question, the line stood in the reply as it was (27 Dec 2026).
    expect(takeChoices('Soll ich? >> Ja, beides | Nur Text')).toEqual({ text: 'Soll ich?', choices: ['Ja, beides', 'Nur Text'] }); for (const part of ['Soll ich? >', 'Soll ich? >>', 'Soll ich? >> Ja | N']) expect(withoutChoicesLine(part)).toBe('Soll ich?');
    expect(withoutChoicesLine('a > b\nand more')).toBe('a > b\nand more');
  });
});

describe('the answers beside the message', () => {
  it('come with the last message only, and go when something follows', () => {
    const { db } = openCoreDatabase(':memory:');
    const conv = createConversation(db, { mode: 'saath_kar', actor: 'user', title: 'T' });
    const { attempt } = submitRequest(db, { clientId: 'desktop', currentMessage: 'Tidy my budgets', requestedMode: 'saath_kar', conversationId: conv.id, workspaceRoot: null, requestedProvider: 'ollama', selectedProvider: 'ollama', selectedModel: 'fake', toolPermissionPolicy: { profile: 'p' }, capability: { hasWorkspace: false, gitCapable: false }, correlationId: 'c1' } as unknown as Parameters<typeof submitRequest>[1]);
    const reply = appendMessage(db, conv.id, { role: 'assistant', content: 'Which one?', actor: 'core' });
    recordRuntimeEvent(db, { domain: 'attempt', entityId: attempt.id, eventType: REPLY_CHOICES_EVENT, actor: 'core', metadata: { messageId: reply.id, choices: ['May', 'June'] } });
    const now = listMessages(db, conv.id);
    expect(now.map((m) => m.choices)).toEqual([undefined, ['May', 'June']]);
    appendMessage(db, conv.id, { role: 'user', content: 'May', actor: 'user' });
    expect(listMessages(db, conv.id).some((m) => m.choices)).toBe(false);
    db.close();
  });
});
