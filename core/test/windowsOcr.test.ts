import { describe, expect, it } from 'vitest';
import { unsureFigures, windowsOcr } from '../runtime/windowsOcr';
describe('a scan is read twice', () => {
  it('names the figures the two readings do not share, and nothing else', () => {
    expect(unsureFigures('vom 3. September 2026, Druck auf 116 bar, 189,00 €', 'vom 3. September 2026, Druck auf 1 bar, 189,00 €')).toEqual(['116']);
    expect(unsureFigures('84,60 € am 15.01.2027 um 14:30', '84,60 € am 15.01.2027 um 14:30')).toEqual([]); expect(unsureFigures('5 und 5', '5 und S')).toEqual(['5']); expect(unsureFigures('kein Wert', '')).toEqual([]);
  });
  it('is quiet without pictures', async () => { expect(await windowsOcr([])).toBeNull(); });
});
