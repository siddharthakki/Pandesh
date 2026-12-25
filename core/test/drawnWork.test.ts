/** Which requests are drawn work: the rules for the looks, the long plan and the look afterwards hang on it (drawnWork.ts). */
import { describe, expect, it } from 'vitest';
import { makesDrawing, workbenchFor } from '../runtime/drawnWork';

describe('something is to be drawn', () => {
  it.each(['make a 3d scene harbour.html: fishing boats at night with lit windows', 'build me a 3d castle in the browser, file castle.html, that i can turn', 'draw me a flamingo on a scooter! as a picture file flamingo.svg',
    'use blender to make a scene for me: an old tram in the rain, save it as tram.blend', 'draw me a comic, cat.html, one page with 6 panels', 'write a bedtime story with drawn scenes and make a lovely page out of it, story.html',
    'make me snowglobe.html: an animated snow globe', 'zeichne mir eine Schnecke als schnecke.svg', 'baue mir eine Szene mal.html mit einem Leuchtturm, animiert'])('%s', (t) => { expect(makesDrawing(t)).toBe(true); });
  it.each(['write report.html with the sales per month', 'what does the script in scene.html do?', 'why is the 3d scene in harbour.html so slow?', 'warum ist die Szene in hafen.html so dunkel?', 'which games do you know?',
    'put these prices into prices.csv', 'fix the phone number on contact.html'])('not: %s', (t) => { expect(makesDrawing(t)).toBe(false); });
  it('what a reader does in the finished book is no wish to look something up', () => {
    const book = 'make me dragon.html, a picture book in rhymes for my son. on every page is a tiny ladybird hidden that one can search for and click, then it flies away. one file, no internet';
    expect(workbenchFor(book)).toEqual({ page: true, solid: false }); expect(makesDrawing(book)).toBe(true);
    expect(workbenchFor('search for the facts about ladybirds and make a picture book beetle.html of it')).toBeNull();
    expect(workbenchFor('make a comic mars.html, and look up how far away it is')).toBeNull();
  });
  it('a photo in the drawn thing is no wish for a real photo', () => {
    const booth = 'make me booth.html: an old photo booth at a fun fair, but for monsters! drawn as lovely as you can: a red curtain, a sign PHOTOS, a stool. a button "photo": flash! and a strip with 4 pictures comes out. plain javascript, no internet';
    expect(workbenchFor(booth)).toEqual({ page: true, solid: false }); expect(makesDrawing(booth)).toBe(true);
    for (const t of ['make an animated page trip.html with my photos', 'draw a poster party.html and use the photo in the folder', 'an animated story cat.html with photos of my cat', 'a photorealistic scene tower.html, drawn']) expect(workbenchFor(t)).toBeNull();
  });
});
