import { describe, expect, it } from 'vitest';
import { claimedOutputFiles } from '../runtime/actionClaims';
import { namedDiskTargets } from '../runtime/diskObservation';
import { expectedOutputFiles } from '../runtime/taskCompletion';
import { requestedOutputFiles } from '../runtime/folderCompleteness';
import { requestedInputsNotFound } from '../runtime/blockedNextStep';

/** "Kündigung.docx" was read as "ndigung.docx", and a finished letter got "ndigung.docx does not exist" (packaged app, 27 Dec 2026). */
describe('file names with letters beyond English', () => {
  it.each(['Kündigung.docx', 'Übersicht.md', 'Straße_2.txt', 'café-menü.pdf', 'Rechnung März.txt'])('%s is one name', (name) => {
    const last = name.split(' ').pop()!; const whole = (xs: string[]) => xs.map((x) => x.toLowerCase());
    for (const got of [claimedOutputFiles(`I saved it as ${name}.`), namedDiskTargets(`What is in ${name}?`), expectedOutputFiles(`Schreib mir eine Notiz und speichere sie als ${name}.`), requestedOutputFiles(`Lies alle Dateien und schreibe das Ergebnis in ${name}.`)]) for (const g of whole(got)) expect([name.toLowerCase(), last.toLowerCase()]).toContain(g);
    expect(claimedOutputFiles(`I saved it as ${name}.`)).toHaveLength(1);
  });
  it('a missing one is named as it is written', () => {
    expect(requestedInputsNotFound('Fass Kündigung.docx zusammen', [{ tool: 'read_file', status: 'failed', args: { filePath: 'Kündigung.docx' }, result: 'Error: File not found: D:\\x\\Kündigung.docx' }], String)).toEqual(['kündigung.docx']);
  });
});
