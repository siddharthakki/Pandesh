/** Which requests are drawn work: the rules for the looks, the long plan and the look afterwards hang on it (drawnWork.ts). */
import { describe, expect, it } from 'vitest';
import { makesDrawing } from '../runtime/drawnWork';

describe('something is to be drawn', () => {
  it.each(['make a 3d scene harbour.html: fishing boats at night with lit windows', 'build me a 3d castle in the browser, file castle.html, that i can turn', 'draw me a flamingo on a scooter! as a picture file flamingo.svg',
    'use blender to make a scene for me: an old tram in the rain, save it as tram.blend', 'draw me a comic, cat.html, one page with 6 panels', 'write a bedtime story with drawn scenes and make a lovely page out of it, story.html',
    'make me snowglobe.html: an animated snow globe', 'zeichne mir eine Schnecke als schnecke.svg', 'baue mir eine Szene mal.html mit einem Leuchtturm, animiert'])('%s', (t) => { expect(makesDrawing(t)).toBe(true); });
  it.each(['write report.html with the sales per month', 'what does the script in scene.html do?', 'why is the 3d scene in harbour.html so slow?', 'warum ist die Szene in hafen.html so dunkel?', 'which games do you know?',
    'put these prices into prices.csv', 'fix the phone number on contact.html'])('not: %s', (t) => { expect(makesDrawing(t)).toBe(false); });
});
