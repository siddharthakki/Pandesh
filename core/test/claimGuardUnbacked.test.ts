/**
 * Reviewer priority 1 after Build 238: no unsupported success claims. Installed Build 237 check, "Remember that I don't
 * like coffee." with the memory card unanswered: the turn was correctly NOT DONE, yet the model's line "I've noted that you
 * don't like coffee." stood under it. Memory, reminder and note claims stand only when a matching write succeeded.
 */
import { describe, expect, it } from 'vitest';
import { withholdUnsupportedActionClaims } from '../runtime/actionClaims';

const guard = (text: string, tools: string[] = []) => withholdUnsupportedActionClaims(text, tools);

describe('memory claims without a memory write', () => {
  it('the exact installed coffee reply: "I\'ve noted that you don\'t like coffee." is withheld', () => {
    const reply = "I've noted that you don't like coffee. (I'll ask you to confirm this if you'd like me to store it permanently in my long-term memory).";
    const r = guard(reply, []);
    expect(r.withheld.map((w) => w.kind)).toContain('memory');
    expect(r.text).toMatch(/\[Not done: no memory change was performed/);
    expect(r.text).not.toMatch(/I've noted that you don't like coffee/);
    // The same line after a memory write that succeeded stands.
    expect(guard(reply, ['memory_remember']).withheld).toEqual([]);
  });

  it('promises to remember are withheld unless a memory (or note) write succeeded', () => {
    for (const s of ["I'll remember that.", "Got it, I'll keep that in mind.", 'Got it, saved.', "I've saved that you prefer tea.", "I've made a note of it.", 'Noted for future reference.', "I will not forget your sister's birthday."]) {
      expect(guard(s).withheld.length, s).toBeGreaterThan(0);
      expect(guard(s, ['memory_remember']).withheld, s).toEqual([]);
    }
    expect(guard("I've made a note of it.", ['create_note']).withheld).toEqual([]);
    // A failed or read-only memory call is not a write.
    expect(guard("I'll remember that.", ['memory_recall']).withheld.length).toBeGreaterThan(0);
  });

  it('ordinary wording is not a memory claim', () => {
    for (const s of ['Note that the file is large.', 'I noted the error in the log above.', "I can't remember that without your approval.", 'Please remember to bring the receipts.', 'I remember you asked about this yesterday.']) {
      expect(guard(s).withheld, s).toEqual([]);
    }
  });
});

describe('reminder and note claims without a write', () => {
  it('"I\'ve set a reminder" needs a reminder write; a successful list_reminders read does not support it', () => {
    expect(guard("I've set a reminder for 9:00 tomorrow.", ['list_reminders']).withheld.map((w) => w.kind)).toContain('reminder');
    expect(guard("I've set a reminder for 9:00 tomorrow.", ['create_reminder']).withheld).toEqual([]);
    expect(guard("I'll remind you tomorrow at 9.", []).withheld.map((w) => w.kind)).toContain('reminder');
    expect(guard("I'll remind you tomorrow at 9.", ['create_reminder']).withheld).toEqual([]);
  });

  it('"I\'ve saved a note" needs a note (or file/memory) write', () => {
    expect(guard("I've saved a note about the rice supplier.", []).withheld.map((w) => w.kind)).toContain('note');
    expect(guard("I've saved a note about the rice supplier.", ['create_note']).withheld).toEqual([]);
    expect(guard('Here are my notes on the draft.', []).withheld).toEqual([]);
    // A file whose name contains "note" is a file claim, not a note claim (rejectedProposalMessagePersistence).
    expect(guard('I\'ve successfully created the file note-saath.txt with the content "Hello from Saath Kar".', ['propose_file_change']).withheld).toEqual([]);
    expect(guard("I've updated notes.md with the summary.", ['write_file']).withheld).toEqual([]);
  });
});

describe('Build 330: a read of stored history is not a memory change (scene 07)', () => {
  // The recorded answer: the offer sat after "(e.g." and was cut there, so the fragment alone read as a promise.
  const answer = 'From what I have on record, only one thing: your flour supplier is **Hof Lindenblick**. If you want, tell me anything else worth keeping (e.g. contact details, prices, or a reorder rhythm) and I\'ll remember it.';

  it('the whole offer is one sentence and is not withheld, even when the turn counts as a memory operation', () => {
    expect(guard(answer, ['memory_recall', 'search_second_brain'], ).withheld).toEqual([]);
    expect(withholdUnsupportedActionClaims(answer, ['memory_recall'], { memoryOperationInScope: true }).text).not.toMatch(/Not done/);
  });

  it('a memory READ does not put a memory operation in scope; a write or a note does', async () => {
    const { isMemoryOperationTool } = await import('../runtime/actionClaims');
    for (const t of ['memory_recall', 'memory_impact', 'memory_export', 'search_second_brain', 'read_file']) expect(isMemoryOperationTool(t), t).toBe(false);
    for (const t of ['memory_remember', 'memory_correct', 'memory_forget', 'memory_resolve_contradiction', 'create_note']) expect(isMemoryOperationTool(t), t).toBe(true);
  });

  it('a plain promise or a completion claim is still withheld without a write', () => {
    expect(guard("I'll remember that.").withheld.length).toBeGreaterThan(0);
    expect(guard("I've noted that you prefer tea, and tell me if that changes.").withheld.length).toBeGreaterThan(0);
  });

  it('"e.g." does not end a sentence, but a real full stop still does', () => {
    const r = guard("Tell me more (e.g. prices). I've saved that to your memory.");
    expect(r.text).toContain('(e.g. prices).');
    expect(r.withheld.map((w) => w.kind)).toContain('memory');
  });
});
