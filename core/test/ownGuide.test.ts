import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { GUIDE, guideFor } from '../runtime/ownGuide';

const ROOT = path.resolve(__dirname, '..', '..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');

describe('questions about Pandesh itself get the real places', () => {
  it.each([
    ['How do i attach files from my phone', /Get the app[\s\S]*paper clip/], ['where is thr app to install?', /it is in no store/], ['Give me pandesh phine companion install link', /Get the app/], ['Can you read my notifications?', /What Pandesh may do on this phone/],
    ['Switch thr model to muse glimmer', /Model: the menu/], ['Can pandesh call me?', /cannot make phone calls/], ['how do I turn off the internet', /the globe/], ['Wo sehe ich meine Erinnerungen?', /Work → Scheduled/],
    ['how can I close old tasks', /Close or Cancel/], ['how do I turn on alerts', /Turn on alerts/], ['Wie verbinde ich mein Handy?', /QR code/],
  ])('%s', (q, want) => { const g = guideFor(q); expect(g).toMatch(want as RegExp); expect(g).toMatch(/do not know whether Pandesh has it/); expect(g!.length).toBeLessThan(1_700); });
  it.each(['Write a poem about the sea', 'What is 17 times 23?', 'hi', 'Sort names.csv by the second column, how many files are there', 'My phone bill is 40 euros, add it to the budget', 'Play some music'])('nothing for: %s', (q) => expect(guideFor(q)).toBeNull());
  it('the names in it are really on the screens', () => {
    const page = read('apps/desktop/renderer/mobile/index.html'); const v2 = ['Phone.tsx', 'Connections.tsx', 'Board.tsx', 'Chat.tsx', 'placesModel.ts'].map((f) => read(`apps/desktop/renderer-v2/src/${f}`)).join('\n');
    for (const label of ['Install the app', 'Get the app', 'What Pandesh may do on this phone', 'Alerts on this phone', 'Turn on alerts', 'Pairing code', 'Attach a photo or file']) expect(page, label).toContain(label);
    for (const label of ["'Connections'", "'Permissions'", "'Skills'", "'Voice'", "'Scheduled'", 'Pairing code', 'QR code']) expect(v2, label).toContain(label);
    expect(new Set(GUIDE.map((g) => g.say.split(':')[0])).size).toBe(GUIDE.length);
  });
});
