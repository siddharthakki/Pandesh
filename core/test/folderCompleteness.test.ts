import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { FolderReadLedger, partsUnread, MAX_DOCUMENTS_PER_FOLDER, requestedOutputFiles, requestedOutputStems, requiresSourceEvidence, requiresWholeFolder } from '../runtime/folderCompleteness';

// Verbatim C1 prompt from the Build 159 independent audit.
const C1 = "I've put my suppliers' price lists in this folder. Which one is cheapest for basmati rice if I need 20 kg? Write me a short note called rice_order.txt saying who to order from and what it will cost in total.";
const DIR = path.resolve('/ws/c1_suppliers');
// The C1 folder as the audit's re-run listed it (rice_order.txt from an earlier run, the renamed baseline copy).
const C1_LISTING = [
  { name: 'grosshandel_mueller.md', size: 205 },
  { name: 'non_rice_items.txt', size: 68 },
  { name: 'rice_order.audit-baseline.txt', size: 48 },
  { name: 'rice_order.txt', size: 83 },
  { name: 'spice_route.csv', size: 126 },
  { name: 'ulm_asia_markt.txt', size: 200 },
];

describe('requiresWholeFolder', () => {
  it('applies to questions about a folder\'s documents as a set', () => {
    expect(requiresWholeFolder(C1)).toBe(true);
    expect(requiresWholeFolder('Compare all the invoices and tell me the total')).toBe(true);
  });

  it('does not apply to single-file or non-comparative requests', () => {
    expect(requiresWholeFolder('Write a note called todo.txt in this folder')).toBe(false);
    expect(requiresWholeFolder('Read ulm_asia_markt.txt and tell me the rice price')).toBe(false);
    expect(requiresWholeFolder('Which is the capital of France?')).toBe(false);
  });
});

describe('the files of a program are no documents of the person', () => {
  const dir = path.resolve('/ws/shop'); const list = ['CLAUDE.md', 'package.json', 'package-lock.json', 'tsconfig.core.json', 'vite.config.json', 'real-menu.json', 'notes.md', 'prices.csv'].map((name) => ({ name, size: 200 }));
  const names = (l: FolderReadLedger) => l.unread().map((f) => path.basename(f));
  it('they are never asked for, unless the request names them', () => {
    const l = new FolderReadLedger('Put the menu into the site from my price list'); l.noteListed(dir, list); expect(names(l)).toEqual(['real-menu.json', 'notes.md', 'prices.csv']);
    const named = new FolderReadLedger('Summarise package.json for me'); named.noteListed(dir, list); expect(names(named)).toContain('package.json');
  });
  it('and a part of one is enough; so is a part of program text where something was written', () => {
    const l = new FolderReadLedger('Repair the page'); for (const f of ['package-lock.json', 'theme.css', 'notes.md']) l.noteRead(path.join(dir, f), { start: 1, end: 20, total: 900 });
    const partly = () => l.partlyRead().map((p) => path.basename(p.file)); expect(partly()).toEqual(['theme.css', 'notes.md']); l.noteWritten(path.join(dir, 'theme.css')); expect(partly()).toEqual(['notes.md']);
  });
});

describe('requiresSourceEvidence (M4 fresh re-run: invented figures in a "verified" PDF)', () => {
  it('applies when the output is built from a local document the request refers to', () => {
    expect(requiresSourceEvidence('Now turn that catering estimate into a professional one-page PDF report with the revenue, costs and profit. Save it in the same workspace and show me where I can open it.')).toBe(true);
    expect(requiresSourceEvidence('Summarise my price lists into a table')).toBe(true);
  });

  it('does not apply to requests that do not depend on a local document', () => {
    expect(requiresSourceEvidence('Write a short poem about rain')).toBe(false);
    expect(requiresSourceEvidence('Create a reminder for Tuesday at 14:00')).toBe(false);
    expect(requiresSourceEvidence('What is the capital of Australia?')).toBe(false);
    // The document named is the output, not a source.
    expect(requiresSourceEvidence('Write the data file')).toBe(false);
  });
});

describe('FolderReadLedger (C1: task-aware evidence completeness)', () => {
  it('in the C1 re-run, the skipped price list is the relevant evidence still missing', () => {
    const ledger = new FolderReadLedger(C1);
    ledger.noteListed(DIR, C1_LISTING);
    ledger.noteRead(path.join(DIR, 'grosshandel_mueller.md'));
    ledger.noteRead(path.join(DIR, 'ulm_asia_markt.txt'));
    // The requested output (rice_order.txt) and an earlier copy of it are not evidence; the decoy-looking
    // non_rice_items.txt cannot be judged irrelevant without reading it, so it counts.
    expect(ledger.unread().map((f) => path.basename(f))).toEqual(['non_rice_items.txt', 'spice_route.csv']);
    ledger.noteRead(path.join(DIR, 'spice_route.csv'));
    ledger.noteRead(path.join(DIR, 'non_rice_items.txt'));
    expect(ledger.unread()).toEqual([]);
  });

  it('a page is not the file: it stays unread until every line was seen, or Core has given what fits', () => {
    const file = path.join(DIR, 'spice_route.csv');
    const ledger = new FolderReadLedger(C1);
    ledger.noteListed(DIR, [{ name: 'spice_route.csv', size: 900 }]);
    ledger.noteRead(file, { start: 1, end: 40, total: 100, sha256: 'a' });
    expect(ledger.unread()).toEqual([file]);
    expect(ledger.unfinished()).toEqual([file]);
    expect(ledger.unseenFrom(file)).toBe(41);
    expect(ledger.wholeContentSeen(file)).toBeNull();
    ledger.noteRead(file, { start: 60, end: 100, total: 100, sha256: 'a' });
    expect(ledger.unseenFrom(file)).toBe(41);
    ledger.noteRead(file, { start: 41, end: 59, total: 100, sha256: 'a' });
    expect(ledger.unread()).toEqual([]);
    expect(ledger.wholeContentSeen(file)).toBe('a');
    // The file changed: what was seen of the old one does not count.
    ledger.noteRead(file, { start: 1, end: 10, total: 100, sha256: 'b' });
    expect(ledger.wholeContentSeen(file)).toBeNull();
    expect(ledger.unread()).toEqual([file]);
    ledger.settle(file);
    expect(ledger.unread()).toEqual([]);
    expect(ledger.partlyRead()).toEqual([{ file, seen: 10, total: 100 }]);
  });

  it('extracts the requested output, never an input file the request names', () => {
    expect(requestedOutputStems(C1)).toEqual(['rice_order']);
    expect(requestedOutputFiles(C1)).toEqual(['rice_order.txt']);
    expect(requestedOutputFiles('Compare offer_a.pdf and offer_b.pdf in this folder and save it as summary.md')).toEqual(['summary.md']);
    expect(requestedOutputFiles('Read ulm_asia_markt.txt and tell me the rice price')).toEqual([]);
  });

  it('never requires images, folders, oversized files, or the file being written', () => {
    const ledger = new FolderReadLedger('Compare the offers in this folder');
    ledger.noteListed(DIR, [
      { name: 'photo.jpg', size: 10 },
      { name: 'archive', isDirectory: true },
      { name: 'huge.csv', size: 50 * 1024 * 1024 },
      { name: 'offer_a.pdf', size: 1000 },
      { name: 'summary.md', size: 10 },
    ]);
    expect(ledger.unread(path.join(DIR, 'summary.md')).map((f) => path.basename(f))).toEqual(['offer_a.pdf']);
    ledger.noteWritten(path.join(DIR, 'summary.md'));
    expect(ledger.unread().map((f) => path.basename(f))).toEqual(['offer_a.pdf']);
  });

  it('a large folder is not read automatically; it is reported as a coverage limit instead', () => {
    const ledger = new FolderReadLedger('Summarise all the reports in this folder');
    ledger.noteListed(DIR, Array.from({ length: MAX_DOCUMENTS_PER_FOLDER + 1 }, (_, i) => ({ name: `r${i}.txt`, size: 10 })));
    expect(ledger.unread()).toEqual([]);
    expect(ledger.oversizedFolders()).toEqual([{ directory: DIR, documents: MAX_DOCUMENTS_PER_FOLDER + 1, unopened: MAX_DOCUMENTS_PER_FOLDER + 1 }]);
    ledger.noteRead(path.join(DIR, 'r0.txt'));
    expect(ledger.oversizedFolders()).toMatchObject([{ unopened: MAX_DOCUMENTS_PER_FOLDER }]);
    for (let i = 1; i <= MAX_DOCUMENTS_PER_FOLDER; i += 1) ledger.noteRead(path.join(DIR, `r${i}.txt`));
    expect(ledger.oversizedFolders()).toEqual([]);
  });

  it('only folders the turn listed are in scope', () => {
    const ledger = new FolderReadLedger(C1);
    expect(ledger.unread()).toEqual([]);
  });
});

describe('a request about another source is not a folder request (production failure 2026-11-25)', () => {
  it('"Search Gmail for all the invoices" does not make Core list and count the selected folder', () => {
    for (const q of [
      'Search Gmail for all Acmes invoices (Rechnungen) from January 2026 onwards.',
      'please check my Gmail for Acmes and then find the invoices. List at least all the invoices from January.',
      'Summarize all the invoices in my inbox',
      'Which of the emails from last week is the most important?',
      'Compare all the reports on the web about this',
    ]) expect(requiresWholeFolder(q), q).toBe(false);
  });
  it('a request that says folder or directory still is one', () => {
    for (const q of [
      'Which of the price lists in this folder is cheapest?',
      'Compare all the invoices in the folder with the ones in my Gmail',
      'Summarize all the reports in this directory',
    ]) expect(requiresWholeFolder(q), q).toBe(true);
  });
});

describe('a mail request is not a disk observation (production failure 2026-11-25)', () => {
  it('"read the PDF of the newest invoice email" is not answered with "nothing was read from the disk"', async () => {
    const { asksForDiskObservation } = await import('../runtime/assistantStatus');
    const mail = 'Use gmail_search for the newest invoice email, then call gmail_read_attachment for its invoice PDF and tell me the invoice number, the date and the total amount exactly as printed in the PDF.';
    expect(asksForDiskObservation(mail)).toBe(false);
    expect(asksForDiskObservation('How many files are in rw/inbox?')).toBe(true); // a real disk question still is one
  });
});

describe('what was read only in part', () => {
  it('is never a file this turn wrote itself, and the person gets three names and a number', () => {
    const l = new FolderReadLedger(); const f = (n: string) => `C:\\x\\${n}`;
    for (const n of ['notes/a.md', 'notes/b.md']) { l.noteCreated(f(n)); l.noteRead(f(n), { start: 1, end: 3, total: 10 }); }
    expect(l.partlyRead()).toEqual([]); expect(partsUnread(l.partlyRead())).toBeNull();
    for (const [n, end] of [['1.md', 5], ['2.md', 20], ['3.md', 40], ['4.md', 60], ['5.md', 99]] as const) l.noteRead(f(n), { start: 1, end, total: 100 });
    expect(partsUnread(l.partlyRead())).toBe('read only in part: 1.md (5 of 100 lines), 2.md (20 of 100 lines), 3.md (40 of 100 lines) and 1 more');
  });
});

describe('a folder the request names (27 December 2026)', () => {
  it('only the documents of that folder are asked for', async () => {
    const { mkdtempSync, mkdirSync, rmSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
    const { namedSubfolder, FolderReadLedger: Ledger } = await import('../runtime/folderCompleteness');
    const ws = mkdtempSync(join(tmpdir(), 'pandesh-named-')); try {
      mkdirSync(join(ws, 'power')); mkdirSync(join(ws, 'Holiday 2026'.split(' ')[0]));
      expect(namedSubfolder('In the folder power are two offers. Which one is cheaper?', ws)).toBe(join(ws, 'power'));
      expect(namedSubfolder('Compare the offers in the power folder.', ws)).toBe(join(ws, 'power'));
      expect(namedSubfolder('Welches Angebot im Ordner power ist billiger?', ws)).toBe(join(ws, 'power'));
      for (const none of ['Which file in this folder is the cheapest offer?', 'Compare all offers in my folder and tell me', 'In the folder power and the folder Holiday are offers.']) expect(namedSubfolder(none, ws)).toBeNull();
      const l = new Ledger('In the folder power are two offers', join(ws, 'power'));
      l.noteListed(ws, [{ name: 'letter.docx', isDirectory: false }, { name: 'notes.txt', isDirectory: false }]); l.noteListed(join(ws, 'power'), [{ name: 'a.txt', isDirectory: false }]);
      expect(l.unread()).toEqual([join(ws, 'power', 'a.txt')]);
    } finally { rmSync(ws, { recursive: true, force: true }); }
  });
});
