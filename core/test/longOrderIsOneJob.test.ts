import { expect, it } from 'vitest';
import { wantsBackgroundWork } from '../runtime/missionTools';

const SPEC = `This folder is a copy of my program. Please build one new feature in it, to the end, without asking me.\n${'The page shows below each answer which files were changed, with the name of each file and what happened to it. '.repeat(8)}\nUndo asks once on the page itself, then does it and shows what the PC said. A second tap while it runs does nothing. It stays right in the background and when the window is closed meanwhile.\nRun the tests that belong to every file you changed. At the end write CHANGES.md.`;
it('words about the thing to be built say nothing about how to work', () => { expect(wantsBackgroundWork(SPEC)).toBe(false); });
it('said at the beginning or the end of a long order they do; in a short one anywhere', () => {
  expect(wantsBackgroundWork(`Do this in the background, I want to keep talking to you. ${SPEC}`)).toBe(true); expect(wantsBackgroundWork(`${SPEC} Do all of it in the background please.`)).toBe(true);
  expect(wantsBackgroundWork('Write a summary of the ten reports in this folder, in the background please.')).toBe(true);
});
