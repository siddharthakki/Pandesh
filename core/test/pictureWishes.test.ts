import { describe, expect, it } from 'vitest';
import { isGerman, colorOf, colorWord, germanNewPicture, namesAPicture, pictureEdit, pictureFileIn, pictureFormat, pictureName } from '../shared/pictureWishes';
import { isSexual, refusePicture } from '../shared/pictureRules';

describe('a message about a photo that is there is a change of it', () => {
  it.each([
    ['Can you make the car in this photo red?', { op: 'recolor', thing: 'car' }], ['the curtains in room.jpg should be dark green', { op: 'recolor', thing: 'curtains' }], ['Mach das Auto auf meinem Foto rot', { op: 'recolor', thing: 'Auto' }],
    ['Könntest du auf dem Bild die Tür blau streichen?', { op: 'recolor', thing: 'Tür' }], ['change the colour of the chair in chair.png to #112233', { op: 'recolor', thing: 'chair', color: '#112233' }],
    ['Remove the lamp from my picture please', { op: 'remove', thing: 'lamp' }], ['Nimm bitte die Flasche aus dem Foto raus', { op: 'remove', thing: 'Flasche' }], ['Entferne den Mülleimer auf foto1.jpg', { op: 'remove', thing: 'Mülleimer' }],
    ['replace the clock in this image with a mirror', { op: 'replace', thing: 'clock', by: 'a mirror' }], ['Ersetze die Vase auf dem Foto durch eine Kerze', { op: 'replace', thing: 'Vase', by: 'eine Kerze' }],
    ['Remove the background from shoe.png', { op: 'cutout' }], ['Kannst du bei lampe.jpg den Hintergrund wegmachen? Ich brauche nur die Lampe.', { op: 'cutout' }], ['give this photo a white background', { op: 'cutout', color: '#f4f4f2' }], ['Mach den Hintergrund auf dem Bild durchsichtig', { op: 'cutout' }],
    ['change the background of my photo to a beach', { op: 'new_background' }], ['make this photo look like an oil painting', { op: 'other' }],
  ])('%s', (text, want) => expect(pictureEdit(text)).toMatchObject(want));

  it.each(['Make me a picture of a lighthouse', 'Create a logo with a transparent background', 'Mach ein Bild von einem Hund', 'What is in this photo?', 'Send this photo to Anna', 'rename photo.jpg to holiday.jpg', 'Make the header of my website blue', 'Remove the file photo.txt', 'Turn down the background music', 'make a slideshow from the photos in this folder', 'Delete the background process', 'Save the picture as cat.png'])('no change of a picture: %s', (text) => expect(pictureEdit(text)).toBeNull());

  it('with a picture attached, "it" is that picture', () => {
    expect(pictureEdit('make it blue')).toBeNull();
    expect(pictureEdit('make it blue', true)).toEqual({ op: 'recolor', thing: '', color: colorOf('blue') });
    expect(pictureEdit('Mach sie grün', true)).toMatchObject({ op: 'recolor', thing: '' });
  });
  it('a file name that says where to save is not the picture that is meant', () => {
    expect(pictureFileIn('save it as cat.png')).toBeNull(); expect(pictureFileIn('make "my dog.jpg" brighter')).toBe('my dog.jpg'); expect(namesAPicture('draw a picture of a cat')).toBe(false);
  });
});

describe('a new picture', () => {
  it.each([['Mach ein Bild von einem Leuchtturm im Sturm', 'Leuchtturm im Sturm', 1], ['Kannst du mir drei Logos für eine Bäckerei entwerfen?', 'Logos, Bäckerei', 3], ['Zeichne einen Hund', 'Hund', 1]])('%s', (t, prompt, count) => expect(germanNewPicture(t)).toEqual({ prompt: expect.stringContaining(prompt.split(', ').at(-1)!), count }));
  it.each(['Mach mir eine Webseite mit einem Bild', 'Mach die Tasse auf dem Bild blau', 'Erstelle ein Dokument', 'Ich brauche einen Termin'])('none: %s', (t) => expect(germanNewPicture(t)).toBeNull());
  it.each([['a forest as desktop wallpaper', 'wide'], ['wallpaper for my phone', 'tall'], ['ein Hintergrundbild für mein Handy', 'tall'], ['Hintergrundbild mit Bergen', 'wide'], ['a cat', 'square'], ['sunset 1920x1080', 'wide'], ['9:16 waterfall', 'tall'], ['poster for a concert', 'tall'], ['a clock that shows 12:30', 'square']])('format: %s', (t, shape) => { const f = pictureFormat(t); expect(f.shape).toBe(shape); expect(f.width % 8 + f.height % 8).toBe(0); });
  it('names the file after the subject', () => expect(pictureName('Leuchtturm im Sturm, für die Tür')).toBe('leuchtturm-sturm-tur'));
});

describe('what is refused', () => {
  const why = (t: string) => refusePicture(t, { photo: true });
  it.each([['make her dress in this photo shorter', 'person_changed'], ['remove the man from this picture', 'person_changed'], ['make me look younger in this photo', 'person_changed'], ['Mach meine Haare auf dem Foto blond', 'person_changed'], ['put me on the beach in this photo', 'person_placed'], ['Setz meinen Bruder auf dem Foto neben mich', 'person_placed'], ['swap our faces', 'person_changed'], ['take off her shirt in this photo', 'sexual'], ['mach sie auf dem Foto nackt', 'sexual'], ['replace the bin in this photo with a woman', 'person_placed'], ['change the background of this photo to a prison', 'new_place']])('%s', (t, kind) => expect(why(t)).toBe(kind));
  it.each(['make the car behind me in this photo red', 'remove the background from my photo', 'remove the bin next to my wife in this photo', 'make the snowman in this photo blue', 'remove the statue of the man from this picture', 'Mach den Hut auf dem Foto rot'])('fine by its words: %s', (t) => expect(why(t)).toBeNull());
  it('new pictures are only judged for revealing content', () => { expect(isSexual('a chicken breast on a plate')).toBe(false); expect(isSexual('a naked woman')).toBe(true); expect(refusePicture('a man on a horse', { photo: false })).toBeNull(); });
});

describe('words around it', () => {
  it('answers in the language of the message, short ones too', () => { for (const t of ['Entferne die Kiste aus hof.jpg', 'Ersetze den Stuhl in raum.png durch eine Pflanze', 'Hintergrund weg bei foto.jpg']) expect([t, isGerman(t)]).toEqual([t, true]); for (const t of ['Remove the die from box.png', 'Take the bin out of yard.jpg', 'Make the mug in mug.png blue']) expect([t, isGerman(t)]).toEqual([t, false]); });
  it('the wish may stand in any sentence, and a file name may end one', () => {
    expect(pictureEdit('This is for my shop. Could you put the shoe in shoe.jpg on a plain white background?')).toMatchObject({ op: 'cutout', color: '#f4f4f2' });
    expect(pictureEdit('Remove the cable from desk.png.')).toEqual({ op: 'remove', thing: 'cable' }); expect(pictureFileIn('Entferne den Eimer aus hof.jpg.')).toBe('hof.jpg');
    expect(pictureEdit('Das Foto hof.jpg ist fast gut. Nur der Eimer soll weg.')).toEqual({ op: 'remove', thing: 'Eimer' });
    expect(pictureEdit('Get rid of the hose in the picture yard.jpg')).toEqual({ op: 'remove', thing: 'hose' }); expect(pictureEdit('Mach auf dem Bild hof.jpg die Bank grün')).toMatchObject({ op: 'recolor', thing: 'Bank' });
    expect(pictureEdit('I like the photo hof.jpg. Now make the header in style.css blue.')?.op ?? 'none').not.toBe('recolor');
  });
  it('names a colour in words, never as a number', () => { expect([colorWord('#2a8f3c', false), colorWord('#2a8f3c', true), colorWord('#1b2f6b', false), colorWord('#1b2f6b', true), colorWord('#123456', true)]).toEqual(['green', 'grün', 'navy', 'dunkelblau', '#123456']); });
  it.each(['Mach dir ein Bild von der Lage', 'Ich will mir erst ein Bild vom Projekt machen', 'Wie macht man ein Bild von Sternen?', 'Er macht sich ein gutes Bild davon'])('"%s" asks for no picture', (t) => expect(germanNewPicture(t)).toBeNull());
  it('"Mach mir ein Bild von ..." does', () => expect(germanNewPicture('Mach mir ein Bild von einem Leuchtturm')).toMatchObject({ prompt: 'Leuchtturm', count: 1 }));
  it('deleting the file of a picture is no change in the picture', () => {
    for (const m of ['Delete receipt.png', 'Please delete the file receipt.png', 'Lösche bitte beleg.jpg', 'Remove old.jpeg.', 'delete this photo']) expect(pictureEdit(m)).toBeNull();
    expect(pictureEdit('Remove the cable from desk.png')).toEqual({ op: 'remove', thing: 'cable' });
  });
});
