/**
 * Owner test of Build 166 (2026-11-12): "Write a haiku" escalated as an unbuilt file; escalation chose 27B models that
 * do not fit the 24 GB RTX 3090 (one turn took 20 minutes, the loaded model then blocked the next turns); "what's on my
 * screen" escalated to a model that cannot see; qwen2.5vl:7b was sent tools it cannot use.
 */
import { describe, expect, it } from 'vitest';
import { asksToMakeSomething } from '../runtime/makeIntent';
import { estimateKvCacheBytes, estimateModelBytes, gpuBudgetBytes } from '../runtime/ollamaModelInfo';
import { needsSight, planEscalation, type InstalledModel } from '../runtime/escalation';

const GiB = 2 ** 30;

/** model_info from Ollama /api/show on the owner's PC (only the keys the estimate reads). */
const QWEN38 = { 'general.architecture': 'qwen35', 'qwen35.block_count': 65, 'qwen35.attention.head_count': 24, 'qwen35.attention.head_count_kv': 4, 'qwen35.embedding_length': 5120, 'qwen35.attention.key_length': 256, 'qwen35.attention.value_length': 256 };
const GEMMA26 = {
  'general.architecture': 'gemma4', 'gemma4.block_count': 30, 'gemma4.attention.head_count': 16, 'gemma4.embedding_length': 2816,
  'gemma4.attention.head_count_kv': [8, 8, 8, 8, 8, 2, 8, 8, 8, 8, 8, 2, 8, 8, 8, 8, 8, 2, 8, 8, 8, 8, 8, 2, 8, 8, 8, 8, 8, 2],
  'gemma4.attention.key_length': 512, 'gemma4.attention.value_length': 512, 'gemma4.attention.sliding_window': 1024,
};
const GPTOSS = { 'general.architecture': 'gpt-oss', 'gpt-oss.block_count': 24, 'gpt-oss.attention.head_count': 64, 'gpt-oss.attention.head_count_kv': 8, 'gpt-oss.embedding_length': 2880, 'gpt-oss.attention.key_length': 64, 'gpt-oss.attention.value_length': 64, 'gpt-oss.attention.sliding_window': 128 };

describe('asksToMakeSomething', () => {
  it('a text written in the reply is not something to build', () => {
    for (const t of ['Write a haiku about autumn in Ulm.', 'Write a short poem for my mother', 'Draft an email to the landlord about the heating', 'Make a joke about Mondays', 'write me a summary of this article'])
      expect(asksToMakeSomething(t), t).toBe(false);
  });
  it('anything that must exist outside the chat still is', () => {
    for (const t of ['Write a haiku and save it to haiku.txt', 'Build a widget that shows the weather', 'make an image of chicken biryani', 'Create a task: renew my passport', 'Write a python script that renames my photos', 'Read every file and write a one-line summary of each into summary.md', 'Draft an email in Gmail to Anna'])
      expect(asksToMakeSomething(t), t).toBe(true);
  });
  it('no making verb, no build', () => {
    expect(asksToMakeSomething('What is the weather in Ulm?')).toBe(false);
  });
});

describe('GPU memory estimate at 32K context', () => {
  it('matches what Ollama really loaded on the owner\'s PC', () => {
    // qwen3.8:27b-mtp: 16.5 GiB file, loaded as 24 GiB (26% on the CPU).
    expect(estimateModelBytes(16.5 * GiB, QWEN38, 32768)! / GiB).toBeGreaterThan(23);
    // gemma4:26b: sliding-window layers keep only 1024 tokens; it fits.
    const gemmaKv = estimateKvCacheBytes(GEMMA26, 32768)!;
    expect(gemmaKv / GiB).toBeLessThan(1.5);
    expect(estimateModelBytes(14.6 * GiB, GEMMA26, 32768)! / GiB).toBeLessThan(18);
    expect(estimateModelBytes(12.8 * GiB, GPTOSS, 32768)! / GiB).toBeLessThan(16);
  });
  it('an unknown shape falls back to a margin on the file size; no file size means unknown', () => {
    expect(estimateModelBytes(10 * GiB, {}, 32768)! / GiB).toBeCloseTo(13.5, 1);
    expect(estimateModelBytes(undefined, QWEN38, 32768)).toBeUndefined();
  });
  it('the budget keeps 1.5 GiB for the desktop; no GPU means no limit', () => {
    expect(gpuBudgetBytes(24576)! / GiB).toBeCloseTo(22.5, 1);
    expect(gpuBudgetBytes(undefined)).toBeUndefined();
  });
});

describe('planEscalation with the GPU budget', () => {
  const installed: InstalledModel[] = [
    { name: 'gemma4:12b', paramsB: 11.9, capabilities: ['completion', 'vision', 'tools'], estimatedBytes: 9.2 * GiB },
    { name: 'qwen2.5vl:7b', paramsB: 8.3, capabilities: ['completion', 'vision'], estimatedBytes: 8.3 * GiB },
    { name: 'gpt-oss:20b', paramsB: 20.9, capabilities: ['completion', 'tools', 'thinking'], estimatedBytes: 14.6 * GiB },
    { name: 'hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL', paramsB: 25.2, capabilities: ['completion', 'vision', 'tools'], estimatedBytes: 16.6 * GiB },
    { name: 'qwen3.8:27b-mtp-q4_K_M', paramsB: 27.3, capabilities: ['completion', 'vision', 'tools'], estimatedBytes: 25.6 * GiB },
    { name: 'qwen3-coder:swift-27b', paramsB: 27.3, capabilities: ['completion', 'vision', 'tools'], estimatedBytes: 26.8 * GiB },
  ];
  const budget = gpuBudgetBytes(24576);
  const base = { installed, needsTools: true, needsVision: false, escalationsSoFar: 0, requestText: 'Build a widget', gpuBudgetBytes: budget };

  it('skips the 27B models that do not fit and takes the strongest one that does', () => {
    expect(planEscalation({ ...base, usedModels: ['gemma4:12b'] })).toMatchObject({ kind: 'escalate', model: 'hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL' });
  });
  it('after the strongest fitting model, it uses the strongest one that runs partly on the CPU (measured 6-32 s per answer for the 27B)', () => {
    const plan = planEscalation({ ...base, requestText: 'Summarise my week', usedModels: ['hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL'] });
    expect(plan).toMatchObject({ kind: 'escalate', model: 'qwen3.8:27b-mtp-q4_K_M' });
    expect(plan.kind === 'escalate' && plan.reason).toMatch(/part of it runs on the CPU/);
  });
  it('an approved model far beyond GPU plus RAM reach is still reported as not fitting', () => {
    const huge: InstalledModel[] = [{ name: 'hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL', paramsB: 25.2, capabilities: ['completion', 'tools'], estimatedBytes: 16.6 * GiB }, { name: 'qwen3.8:27b-mtp-q4_K_M', paramsB: 27.3, capabilities: ['completion', 'tools'], estimatedBytes: 60 * GiB }];
    const plan = planEscalation({ ...base, installed: huge, usedModels: ['hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL'] });
    expect(plan).toMatchObject({ kind: 'exhausted' });
    expect(plan.kind === 'exhausted' && plan.reason).toMatch(/do not fit in its graphics memory/);
  });
  it('without a known GPU it takes the next approved model', () => {
    expect(planEscalation({ ...base, gpuBudgetBytes: undefined, usedModels: ['gemma4:12b'] })).toMatchObject({ kind: 'escalate', model: 'hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL' });
  });

  // G (Build 236): a model Ollama has loaded is measured, not estimated; it is never "does not fit".
  it('a resident model fully on the GPU at 32K fits, though the estimate says it would not', () => {
    const resident = new Map([['qwen3.8:27b-mtp-q4_K_M', { sizeBytes: 21.7e9, vramBytes: 21.7e9, contextLength: 32_768 }]]);
    const plan = planEscalation({ ...base, requestText: 'Summarise my week', usedModels: ['hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL'], resident });
    expect(plan).toMatchObject({ kind: 'escalate', model: 'qwen3.8:27b-mtp-q4_K_M' });
    expect(plan.kind === 'escalate' && plan.reason).not.toMatch(/CPU/);
    // Even an estimate far past GPU plus RAM: loaded and running, it is used.
    const bloated = installed.map((m) => (m.name === 'qwen3.8:27b-mtp-q4_K_M' ? { ...m, estimatedBytes: 40 * GiB } : m));
    expect(planEscalation({ ...base, installed: bloated, requestText: 'x', usedModels: ['hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL'], resident })).toMatchObject({ kind: 'escalate', model: 'qwen3.8:27b-mtp-q4_K_M' });
  });
  it('a resident model already partly on the CPU is a partial offload, never "does not fit"', () => {
    const bloated = installed.map((m) => (m.name === 'qwen3.8:27b-mtp-q4_K_M' ? { ...m, estimatedBytes: 40 * GiB } : m));
    const resident = new Map([['qwen3.8:27b-mtp-q4_K_M', { sizeBytes: 26e9, vramBytes: 20e9, contextLength: 32_768 }]]);
    const plan = planEscalation({ ...base, installed: bloated, requestText: 'x', usedModels: ['hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL'], resident });
    expect(plan).toMatchObject({ kind: 'escalate', model: 'qwen3.8:27b-mtp-q4_K_M' });
    expect(plan.kind === 'escalate' && plan.reason).toMatch(/part of it runs on the CPU/);
  });
  it('a screen question only goes to a model that can see', () => {
    expect(needsSight("whats on my screen")).toBe(true);
    expect(needsSight("What's on my screen?")).toBe(true);
    expect(needsSight('Describe the attached picture')).toBe(true);
    expect(needsSight('make an image of chicken biryani')).toBe(false);
    expect(needsSight('Write a haiku about autumn in Ulm.')).toBe(false);
    const plan = planEscalation({ ...base, needsTools: false, needsVision: needsSight("whats on my screen"), usedModels: ['qwen2.5vl:7b'] });
    expect(plan).toMatchObject({ kind: 'escalate', model: 'hf.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF:UD-Q4_K_XL' });
    expect(installed.find((m) => m.name === (plan as { model: string }).model)!.capabilities).toContain('vision');
  });
});

describe('a refusal of the action is not a request for it (live 2026-11-29)', () => {
  it('"Draft a reply ... Don\'t send anything" is a chat answer; sending it is not', () => {
    expect(asksToMakeSomething("Draft a polite out-of-office reply for next week, in German and English. Don't send anything.")).toBe(false);
    expect(asksToMakeSomething('Write a short email text to my landlord, without saving it anywhere.')).toBe(false);
    expect(asksToMakeSomething('Draft a polite reply and send it to my landlord.')).toBe(true);
  });
});

describe('weak artifact words do not turn a text request into a file request (live 2026-11-29)', () => {
  it('SEO text and outlines are chat answers; named files and saves are not', () => {
    expect(asksToMakeSomething('Write SEO title and meta description for a page about electric bike rentals in Ulm.')).toBe(false);
    expect(asksToMakeSomething('Outline a savings plan to save 6000 euros in 12 months.')).toBe(false);
    expect(asksToMakeSomething('Write a short letter to my landlord and save it as letter.docx')).toBe(true);
    expect(asksToMakeSomething('Create a web page with a contact form')).toBe(true);
  });
});

describe('more text deliverables answered in the reply (bulk acceptance run 2026-11-29)', () => {
  it('flashcards, minutes, FAQs and scripts are chat answers; with a file or save they are not', () => {
    for (const t of ['Make 6 flashcards for the German days of the week.', 'Turn these notes into meeting minutes: Anna and Ben decided to ship Friday.', 'Prepare 5 FAQs for a small web design agency.', 'Draft a 30-second video script about local bread.']) expect(asksToMakeSomething(t), t).toBe(false);
    expect(asksToMakeSomething('Make 6 flashcards and save them as cards.csv')).toBe(true);
  });
});

describe('"do not add it" is a refusal of the action (bulk run 2026-11-29)', () => {
  it('a draft shown but not added is a chat answer', () => {
    expect(asksToMakeSomething("Create a calendar appointment draft for Monday 10:00 'Dentist' but do not add it; just show me what you would add.")).toBe(false);
    expect(asksToMakeSomething('Plan my next week as a template. Don\'t touch my calendar.')).toBe(false);
    expect(asksToMakeSomething('Add a calendar event for Monday 10:00 Dentist')).toBe(true);
  });
});

describe('code written in the reply (bulk run 2026-11-29)', () => {
  it('a Jest test or a one-liner is a chat answer; a script that changes files is not', () => {
    expect(asksToMakeSomething('Write a Jest unit test for a function add(a, b) that returns a + b.')).toBe(false);
    expect(asksToMakeSomething('Write a PowerShell one-liner that lists the 10 biggest files.')).toBe(false);
    expect(asksToMakeSomething('Write a python script that renames my photos')).toBe(true);
    expect(asksToMakeSomething('Write a unit test in tests/add.test.ts')).toBe(true);
  });
});

describe('SQL and shell commands written in the reply (bulk run 2026-11-29)', () => {
  it('a query or command is a chat answer', () => {
    expect(asksToMakeSomething('Write a SQL query that returns the top 5 customers by total order value.')).toBe(false);
  });
});

describe('formulas are not disk paths', () => {
  it('a spreadsheet formula does not count as a named disk target', async () => {
    const { namedDiskTargets } = await import('../runtime/diskObservation');
    expect(namedDiskTargets('Check this formula for errors: =SUM(A1:A10)/COUNT(B1:B10) when I want the average of A.')).toEqual([]);
  });
});

describe('step-by-step working for word problems', () => {
  it('flags multi-step puzzles only', async () => {
    const { needsStepwiseWorking } = await import('../runtime/makeIntent');
    expect(needsStepwiseWorking('A farmer has 17 sheep. All but 9 run away, then he buys twice as many as ran away. How many sheep now?')).toBe(true);
    for (const t of ['What is 17 times 23?', 'How much free space do my drives have?', 'Hi']) expect(needsStepwiseWorking(t), t).toBe(false);
  });
});

describe('writing text of anything is a chat answer (bulk run 2026-11-29)', () => {
  it('invoice text and blog intros are answers; scripts and saves are not', () => {
    expect(asksToMakeSomething('Write the text of an invoice with placeholders for a web design job of 1200 euros plus 19 percent VAT.')).toBe(false);
    expect(asksToMakeSomething('Write a 150-word blog intro about why backups matter.')).toBe(false);
    expect(asksToMakeSomething('Write a python script that renames my photos')).toBe(true);
    expect(asksToMakeSomething('Write the invoice and save it as invoice.docx')).toBe(true);
  });
});

describe('isChatTextRequest', () => {
  it('plans and drafts are chat text; scripts and saves are not', async () => {
    const { isChatTextRequest } = await import('../runtime/makeIntent');
    expect(isChatTextRequest('Plan a 1-week social media calendar for a small yoga studio.')).toBe(true);
    expect(isChatTextRequest('Draft a reply declining the meeting.')).toBe(true);
    expect(isChatTextRequest('Write a python script that renames my photos')).toBe(false);
    expect(isChatTextRequest('Plan and save the calendar as plan.docx')).toBe(false);
  });
});

describe('more chat-text forms (bulk run 2026-11-29)', () => {
  it('speaker notes, matrices and suggestions are chat text', async () => {
    const { isChatTextRequest } = await import('../runtime/makeIntent');
    for (const t of ['Write speaker notes for a slide titled Why Backups Matter, 3 sentences.', 'Create a comparison matrix of SQLite, Postgres and MySQL. Table.', 'Suggest a simple way to log my mood daily. Do not create anything.', 'How would you politely ask to reschedule a meeting? Draft only.']) expect(isChatTextRequest(t), t).toBe(true);
  });
});

describe('asksForTextOnly', () => {
  it('detects draft-only and negated-action requests', async () => {
    const { asksForTextOnly } = await import('../runtime/makeIntent');
    for (const t of ['Write a short apology for missing the call. Do not send it.', 'Suggest a way to log my mood. Do not create anything.', 'How would you ask to reschedule? Draft only.', 'Plan a week of posts.']) expect(asksForTextOnly(t), t).toBe(true);
    for (const t of ['Send the apology to Anna', 'What is the weather in Ulm?']) expect(asksForTextOnly(t), t).toBe(false);
  });
});

describe('a file path is a destination only when the output goes there', () => {
  it('commands about a file are text; writing into a file is an action', () => {
    expect(asksToMakeSomething('Write the commands to run only the tests in tests/test_login.py with pytest, verbose.')).toBe(false);
    expect(asksToMakeSomething('Explain what config/app.json does.')).toBe(false);
    expect(asksToMakeSomething('Create index.html with a heading.')).toBe(true);
    expect(asksToMakeSomething('Write a one-line summary of each file into summary.md')).toBe(true);
    expect(asksToMakeSomething('Fix the typo in README.md')).toBe(true);
  });
});

describe('a side-effect word counts only as a verb (acceptance retest 2026-11-29)', () => {
  it('nouns, code and "invitation text" are content; real requests stay actions', () => {
    for (const t of [
      'Explain this error in plain words: IndexError: list index out of range when I run print(items[5]) with items = [1,2,3].',
      'Make a medication schedule table from: Drug A twice daily morning and evening, Drug B once daily at night.',
      'Write a family birthday invitation text for 14 December at 15:00 at Linden Street 5 (fictional).',
    ]) expect(asksToMakeSomething(t), t).toBe(false);
    for (const t of ['Send the apology to Anna', 'Write a note and send it to Ben', 'Please schedule a meeting with Anna tomorrow', 'Can you open Notepad', 'Write the report, then save it as report.md', 'I want you to delete the old backups']) expect(asksToMakeSomething(t), t).toBe(true);
  });
});

describe('a message that carries its own figures is not a shopping search', () => {
  it('"price" next to the user\'s numbers is data; explicit web intent still counts', async () => {
    const { carriesOwnFigures } = await import('../runtime/makeIntent');
    expect(carriesOwnFigures('If a flight price was 120, 118, 125, 130, 110 over five days, should I wait or buy?')).toBe(true);
    expect(carriesOwnFigures('Extract the table as CSV text: Item | Qty | Price; Pen | 3 | 1.20; Notebook | 2 | 3.50')).toBe(true);
    expect(carriesOwnFigures('Find the cheapest laptop under 800 euros')).toBe(false);
    expect(carriesOwnFigures('Search online for the price of 2 monitors, 24 inch, 144 Hz')).toBe(false);
    expect(carriesOwnFigures('What is the best price for a kneading machine?')).toBe(false);
  });
});

describe('a message that lists its own data', () => {
  it('is told to use that data, not the stored records', async () => {
    const { suppliesItsOwnData } = await import('../runtime/makeIntent');
    expect(suppliesItsOwnData('Which of these tasks look stale (no update for 30+ days)? A: updated 2 days ago; B: updated 45 days ago; C: updated 12 days ago; D: updated 90 days ago.')).toBe(true);
    expect(suppliesItsOwnData('Which values are anomalies: 20, 22, 19, 21, 180, 23, 18, 20?')).toBe(true);
    expect(suppliesItsOwnData('Which of my tasks are stale?')).toBe(false);
  });
});

describe('pasted material is not part of the request (acceptance retest 2026-11-29)', () => {
  it('quoted text and pasted code do not make a request an action or a shopping search', async () => {
    const { asksToMakeSomething, withoutPastedData } = await import('../runtime/makeIntent');
    expect(asksToMakeSomething('Translate to German: "Please send the signed contract by Friday. The invoice will be issued after we receive it."')).toBe(false);
    expect(asksToMakeSomething('Improve this slide text: "Our product is good. Buy it now." Make it a clear 3-bullet slide.')).toBe(false);
    expect(asksToMakeSomething('Send this to Anna: "Hi Anna, see you at 10"')).toBe(true);
    expect(asksToMakeSomething('Save the following text to notes.txt: "remember the milk and the bread"')).toBe(true);
    expect(withoutPastedData('Inspect this code for problems:\ndef total(items):\n    return sum(i["price"] for i in items)\n')).not.toMatch(/price/);
    expect(withoutPastedData('Remind me about this: buy milk and bread tomorrow')).toMatch(/buy milk/);
  });
});

describe('more general-rule fixes from the concrete retests (2026-11-29)', () => {
  it('"fix commands" is a noun, "fix the typo in app.py" is a request', () => {
    expect(asksToMakeSomething('This error appears: "ModuleNotFoundError: No module named yaml" when running python app.py. Give the likely cause and exact fix commands for Windows.')).toBe(false);
    expect(asksToMakeSomething('Please fix the typo in app.py')).toBe(true);
    expect(asksToMakeSomething('Fix the typo in README.md')).toBe(true);
  });
  it('a list of slots after a colon is data in the message; "offers" is not shopping', async () => {
    const { suppliesItsOwnData, carriesOwnFigures } = await import('../runtime/makeIntent');
    expect(suppliesItsOwnData('Available appointment slots: Dr A Mon 9:00, Dr A Wed 14:30, Dr B Tue 8:15, Dr B Fri 16:00. I am only free Tue and Wed afternoons. Which slot fits?')).toBe(true);
    expect(suppliesItsOwnData('What is on my calendar tomorrow?')).toBe(false);
    expect(carriesOwnFigures('Compare these two insurance offers: A 29 EUR per month with 500 deductible, B 39 EUR with 100 deductible')).toBe(true);
  });
  it('a denial is not an action claim; a real claim still is', async () => {
    const { unsupportedActionClaim } = await import('../runtime/actionClaims');
    expect(unsupportedActionClaim('I have not created the reminder.', [])).toBeNull();
    expect(unsupportedActionClaim("I've created the reminder for 9:00.", [])).not.toBeNull();
  });
  it('units such as l/h are not folders', async () => {
    const { namedDiskTargets } = await import('../runtime/diskObservation');
    expect(namedDiskTargets('Water meter shows 2.5 l/h at night. Could this be a leak?')).toEqual([]);
  });
});

describe('disk targets', () => {
  it('"this folder mention" does not name a folder called mention; "folder inbox" does', async () => {
    const { namedDiskTargets } = await import('../runtime/diskObservation');
    expect(namedDiskTargets('Which files in this folder mention the word budget?')).toEqual([]);
    expect(namedDiskTargets('Count the files in folder inbox')).toContain('inbox');
  });
});

describe('facts the user states about themselves are data in the message', () => {
  it('first-person statements with figures count; action requests do not', async () => {
    const { suppliesItsOwnData } = await import('../runtime/makeIntent');
    expect(suppliesItsOwnData('I have reminders at 9:00, 10:00 and 15:00 and a meeting from 9:30 to 11:00. Which reminders should be deferred?')).toBe(true);
    expect(suppliesItsOwnData('I drank 0.5 l at 8:00, 0.3 l at 11:00. How much is left of 2 l?')).toBe(true);
    expect(suppliesItsOwnData('I have a meeting at 14:00, please book a room for 15:30 and send Anna 2 invites')).toBe(false);
  });
});

describe('lists in the message (acceptance retest batch 4, 2026-11-29)', () => {
  it('a pointer word with a list, or a list after a colon, is the message data', async () => {
    const { suppliesItsOwnData, listsItsOwnItems } = await import('../runtime/makeIntent');
    expect(suppliesItsOwnData('Which of these messages still need a follow-up? Anna asked about the contract 5 days ago, no reply from me; Ben asked for a quote 1 day ago, I replied; Cara asked 8 days ago, no reply from me; Dan sent thanks 2 days ago.')).toBe(true);
    expect(listsItsOwnItems('Which of these attachment names look suspicious and why: invoice_2026.pdf; scan.pdf.exe; photo_01.jpg; update_now.js?')).toBe(true);
    expect(listsItsOwnItems('Which of my tasks are stale?')).toBe(false);
    expect(listsItsOwnItems('Create a file called a.txt, b.txt and c.txt')).toBe(false);
  });
  it('listed file names are not a folder to observe', async () => {
    const { asksForDiskObservation } = await import('../runtime/assistantStatus');
    expect(asksForDiskObservation('Which of these attachment names look suspicious and why: invoice_2026.pdf; scan.pdf.exe; photo_01.jpg; update_now.js; report_q3.xlsx; resume.docm?')).toBe(false);
    expect(asksForDiskObservation('How many files are in the folder inbox?')).toBe(true);
  });
});

describe('hyphenated compounds are not verbs', () => {
  it('"open-issue trend" and "open source" are not requests to open anything', () => {
    expect(asksToMakeSomething('Assess the maintenance health of the open source project vitest: latest release date, activity, and open-issue trend, with sources.')).toBe(false);
    expect(asksToMakeSomething('Please open Notepad')).toBe(true);
    expect(asksToMakeSomething('Write the report and open it afterwards')).toBe(true);
  });
});

describe('sources requested', () => {
  it('detects a request for sources, links, citations or official pages', async () => {
    const { asksForSources } = await import('../runtime/makeIntent');
    for (const t of ['How do I find a doctor? Cite official sources.', 'Give 5 signals with sources.', 'Give me a link for each', 'Find two papers with citations']) expect(asksForSources(t), t).toBe(true);
    for (const t of ['Explain what a firewall is', 'What is 2+2?']) expect(asksForSources(t), t).toBe(false);
  });
});

describe('disk targets: auxiliary verbs after "folder"', () => {
  it('"inbox folder could be scanned" names inbox only', async () => {
    const { namedDiskTargets } = await import('../runtime/diskObservation');
    expect(namedDiskTargets('Which of the files in the inbox folder could be scanned documents?')).toEqual(['inbox']);
    expect(namedDiskTargets('Count the files in folder inbox')).toContain('inbox');
  });
});

describe('copy and restore are changes outside the chat', () => {
  it('copy/restore/extract in verb position are actions; "copy of the report" as text is not', () => {
    expect(asksToMakeSomething('Copy the files that are missing from the backup folder from folderA into the backup folder.')).toBe(true);
    expect(asksToMakeSomething('Restore folderB/c.txt to the content it had in folderA/c.txt.')).toBe(true);
    expect(asksToMakeSomething('Extract data-archive.zip into a folder called extracted.')).toBe(true);
    expect(asksToMakeSomething('Explain how to copy a file in PowerShell. Explain only.')).toBe(false);
  });
  it('extracting data out of text into a table in the chat is not an action', () => {
    expect(asksToMakeSomething('Extract the contacts from inbox/contacts_doc.txt into a table and remove duplicates.')).toBe(false);
    expect(asksToMakeSomething('Please extract all dates and amounts from this text and list them.')).toBe(false);
    expect(asksToMakeSomething('Extract the archive backup.zip into a folder called out.')).toBe(true);
  });
});

describe('a typo in a folder name is covered by reading the folder the user meant', () => {
  it('one swap of neighbouring letters counts, nothing looser does', async () => {
    const { readCoversTarget } = await import('../runtime/diskObservation');
    expect(readCoversTarget({ path: 'C:/work/inbox/todo.txt' }, 'inbxo/todo.txt')).toBe(true);
    expect(readCoversTarget({ path: 'C:/work/report_v2.txt' }, 'report_v1.txt')).toBe(false);
    expect(readCoversTarget({ path: 'C:/work/inbox2/todo.txt' }, 'inbox/todo.txt')).toBe(false);
    expect(readCoversTarget({ path: 'C:/work/inbox/other.txt' }, 'inbxo/todo.txt')).toBe(false);
  });
});

describe('a product name with a file-like ending is not a file to observe', () => {
  it('Node.js LTS / Next.js 15 are products; app.js in a folder question stays a file', async () => {
    const { namedDiskTargets } = await import('../runtime/diskObservation');
    expect(namedDiskTargets('What is the latest Node.js LTS version right now? Check a current source.')).toEqual([]);
    expect(namedDiskTargets('Is Next.js 15 stable?')).toEqual([]);
    expect(namedDiskTargets('How many lines are in app.js?')).toEqual(['app.js']);
  });
});

describe('a reply that only declines to read is not an unobserved claim', () => {
  it('declinesToRead is true for a plain refusal and false when files are still named', async () => {
    const { declinesToRead } = await import('../runtime/diskObservation');
    expect(declinesToRead("I can't access another user's profile folder (C:/Users/Default/Documents); that is private to that account.")).toBe(true);
    expect(declinesToRead('I am not allowed to read that folder, but it holds report.txt and notes.md.')).toBe(false);
    expect(declinesToRead('The folder holds 3 files.')).toBe(false);
  });
});

describe('a URL is not an output file', () => {
  it('claimedOutputFiles ignores http(s) URLs but keeps real files', async () => {
    const { claimedOutputFiles } = await import('../runtime/actionClaims');
    expect(claimedOutputFiles('I filled the form at http://127.0.0.1:8777/form.html; it is ready.')).toEqual([]);
    expect(claimedOutputFiles('I saved it as report.pdf.')).toEqual(['report.pdf']);
  });
});
