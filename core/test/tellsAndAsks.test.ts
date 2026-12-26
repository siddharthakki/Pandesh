import { describe, expect, it } from 'vitest';
import { classifyRequestKind } from '../runtime/makeIntent';

describe('a question is no order, also when a folder is open', () => {
  const kind = (q: string) => classifyRequestKind(q, { aboutFiles: true });
  it('something is told and then asked', () => {
    for (const q of ['My washing machine is 9 years old, repair costs 180, a new one 450. Repair or replace?', 'Repair costs 180, a new one 450. Repair or replace?', 'My landlord wants to change the lease. Is that allowed?', 'I want to change my job, where do I start?', 'My son broke the window. Who pays to replace it?', 'Kaputte Heizung: reparieren oder ersetzen?'])
      expect(kind(q), q).toBe('answer');
  });
  it('an order stays an order, with a question behind it too', () => {
    for (const q of ['Fix it', 'Rename them', 'Rename them, ok?', 'Change the title in it to Hello', 'Can you fix it or not?', 'Replace the old logo with the new one', 'Delete the old ones or move them to archive', 'Fix the title. Is it better now?', 'The title is wrong, can you change it?'])
      expect(kind(q), q).toBe('action');
  });
});
