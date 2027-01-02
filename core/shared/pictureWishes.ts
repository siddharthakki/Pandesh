/**
 * What a message about a picture wants, English and German: a change of a picture that is there, or a new one, and in which
 * format. Pure and shared, so that the window and the chat read the same words the same way.
 *
 * The rule that matters most: a photo that is named or attached is the thing to change. It is never the subject of a new
 * drawing ("make the mug in this photo blue" used to be taken for "make a photo" and drew another mug).
 */
import { hasSoftwareBuildIntent } from '../domain/softwareIntent';

export type PictureEdit =
  /** Take the background away; with `color`, put that plain colour behind instead of nothing. */
  | { op: 'cutout'; color?: string }
  | { op: 'recolor'; thing: string; color: string }
  | { op: 'remove'; thing: string }
  | { op: 'replace'; thing: string; by: string }
  /** Another place behind the subject. Pandesh does not do that; it is told apart so that it can say so. */
  | { op: 'new_background'; by: string }
  /** A change of the picture, but none of the above. */
  | { op: 'other' };

/** The colour words of both languages with the colour they stand for. German forms may carry an ending (blaue, roten). */
const COLORS: Array<[RegExp, string]> = [
  [/^(?:navy|navy blue|dark blue|dunkelblau\w*|marineblau\w*)$/, '#1b2f6b'], [/^(?:light blue|sky blue|baby blue|hellblau\w*|himmelblau\w*)$/, '#7db4e6'], [/^(?:turquoise|teal|cyan|türkis\w*)$/, '#1fa7a0'],
  [/^(?:dark green|dunkelgrün\w*)$/, '#1d5a2c'], [/^(?:light green|lime|lime green|hellgrün\w*)$/, '#8bcf5a'], [/^(?:dark red|burgundy|maroon|dunkelrot\w*|weinrot\w*)$/, '#7a1420'],
  [/^(?:blue|blau\w*)$/, '#1f56c4'], [/^(?:red|rot\w*)$/, '#c8201f'], [/^(?:green|grün\w*)$/, '#2a8f3c'], [/^(?:yellow|gelb\w*)$/, '#f2c918'], [/^(?:orange\w*)$/, '#ee7a1a'],
  [/^(?:purple|violet|lila\w*|violett\w*)$/, '#7a35a8'], [/^(?:pink|rosa\w*|pinke\w*)$/, '#ec6fa6'], [/^(?:brown|braun\w*)$/, '#7a4a26'], [/^(?:beige\w*|cream|creme\w*)$/, '#dcc9a3'],
  [/^(?:black|schwarz\w*)$/, '#1c1c1e'], [/^(?:white|weiß\w*|weiss\w*)$/, '#f4f4f2'], [/^(?:gray|grey|grau\w*)$/, '#8a8d90'], [/^(?:dark gr[ae]y|dunkelgrau\w*)$/, '#4a4d50'], [/^(?:light gr[ae]y|hellgrau\w*)$/, '#c6c8ca'],
  [/^(?:gold|golden\w*)$/, '#c99a2e'], [/^(?:silver|silbern\w*|silber\w*)$/, '#b4b8bd'],
];
const COLOR_WORD = String.raw`(?:(?:dark|light|bright|navy|sky|baby|lime|deep|pale)\s+)?(?:blue|red|green|yellow|orange|purple|violet|pink|brown|beige|cream|black|white|gr[ae]y|gold(?:en)?|silver|turquoise|teal|cyan|navy|lime|burgundy|maroon)|(?:hell|dunkel|himmel|marine|wein)?(?:blau|rot|grün|gelb|grau|braun)(?:e[nrms]?)?|orange(?:n[er]?)?|lila|violett\w{0,2}|rosa|pink\w{0,2}|beige\w?|creme\w{0,6}|schwarz\w{0,2}|wei(?:ß|ss)\w{0,2}|gold(?:en\w{0,2})|silbern?\w{0,2}|türkis\w{0,2}|#[0-9a-f]{6}`;
/** The colour a word stands for as #rrggbb, or null when the word is no colour. */
export function colorOf(word: string): string | null {
  const w = String(word ?? '').trim().toLowerCase().replace(/^(?:a|an|ein\w*)\s+/, '');
  if (/^#[0-9a-f]{6}$/.test(w)) return w;
  return COLORS.find(([re]) => re.test(w))?.[1] ?? COLORS.find(([re]) => re.test(w.replace(/^(?:bright|deep|pale)\s+/, '')))?.[1] ?? null;
}

/** The word for a colour that is only known by its number, so that nobody reads "now #2a8f3c". */
export function colorWord(color: string, german: boolean): string {
  const words = COLORS.find(([, hex]) => hex === color.toLowerCase())?.[0].source.replace(/^\^\(\?:|\)\$$/g, '').split('|') ?? [];
  return (words.find((w) => w.includes('\\w*') === german) ?? words[0] ?? color).replace('\\w*', '');
}

const PICTURE_NOUN = String.raw`(?:photos?|fotos?|pictures?|pics?|images?|snapshots?|selfies?|bild(?:e?s|er|ern)?|aufnahmen?|fotografien?)(?!\.\w)`;
const PICTURE_FILE = /(?:"[^"<>|?*\n]+\.(?:png|jpe?g|webp|bmp|gif|tiff?|heic|avif)"|[^\s"'<>|?*,;]+\.(?:png|jpe?g|webp|bmp|gif|tiff?|heic|avif))(?!\w|\.\w)/i;
/** A file name that says where a result should go ("save it as lighthouse.png"), not which picture is meant. */
const OUTPUT_NAME = /\b(?:as|named|called|to|als|namens|nach|unter)\s+(?:the\s+file\s+)?$/i;
/** "a picture of", "ein Bild von": something new is wanted. */
const NEW_PICTURE = new RegExp(String.raw`\b(?:an?|one|two|three|four|some|another|new|ein(?:e[nms]?)?|zwei|drei|vier|neue[nms]?)\s+(?:(?!with|of|from|for|in|on|mit|von|aus|für|im|auf)[\p{L}-]+\s+){0,3}(?:${PICTURE_NOUN}|drawing|painting|illustration|logo|icon|poster|wallpaper|sketch|portrait|artwork|zeichnung|gemälde|plakat|skizze|hintergrundbild|porträt|grafik)(?![\p{L}])`, 'iu');

/** The picture file a message names as the thing to work on, or null. */
export function pictureFileIn(text: string): string | null {
  const m = PICTURE_FILE.exec(text);
  if (!m || OUTPUT_NAME.test(text.slice(0, m.index))) return null;
  return m[0].replace(/^"|"$/g, '');
}

/** "this photo", "my picture", "the attached image", "dieses Foto", "auf dem Bild", or a picture file by name. */
export function namesAPicture(text: string): boolean {
  if (pictureFileIn(text)) return true;
  const EN = new RegExp(String.raw`\b(?:this|that|these|the|my|our|his|her|their|attached)\s+(?:(?!of\b)[\w-]+\s+){0,2}${PICTURE_NOUN}\b(?!\s+(?:of|showing)\b(?!\s+(?:me|us|my|our|him|her|the|this)\b))`, 'i');
  const DE = new RegExp(String.raw`\b(?:dies\w*|das|dem|des|den|die|der|im|vom|am|mein\w*|unser\w*|sein\w*|ihr\w*|angehängt\w*)\s+(?:[\p{L}-]+\s+){0,2}${PICTURE_NOUN}(?![\p{L}])`, 'iu');
  return EN.test(text) || DE.test(text);
}

/** Everything around the wish itself: "can you please", "kannst du mir bitte", thanks, and where the thing is ("in this photo"). */
function core(text: string): string {
  const where = new RegExp(String.raw`\s*\b(?:in|on|from|of|out of|inside|im|in|auf|aus|vom|von|bei|am)\s+(?:(?:this|that|the|my|our|his|her|their|attached|dies\w*|das|dem|den|der|mein\w*|unser\w*|angehängt\w*)\s+)?(?:(?!(?:and|und|in|on|from|of|to|im|auf|aus|von|vom|bei|am)\b)[\p{L}-]+\s+){0,2}?(?:(?:${PICTURE_NOUN}\s+)?(?:"[^"]+"|[^\s"']+)\.(?:png|jpe?g|webp|bmp|gif|tiff?|heic|avif)|${PICTURE_NOUN}(?![\p{L}]))`, 'giu');
  return text.replace(/\s+/g, ' ').trim()
    .replace(/^(?:(?:hey|hi|hello|hallo|ok|okay|so)\b[,!]?\s*)?(?:pandesh[,!]?\s*)?/i, '')
    .replace(/^(?:please|bitte)[,]?\s+/i, '')
    .replace(/^(?:can|could|would|will) you\s+(?:please\s+)?/i, '').replace(/^(?:kannst|könntest|würdest|magst) du\s+(?:mir\s+|uns\s+)?(?:bitte\s+)?(?:mal\s+)?/i, '')
    .replace(/^(?:i(?:'d| would)? (?:want|like|need)(?: you)? to|ich (?:will|möchte|würde gern\w*)(?:,? dass du)?)\s+/i, '')
    .replace(where, ' ')
    .replace(/\s+/g, ' ').trim();
}

const first = (t: string): string => t.split(/(?:[.!?]\s|[.!?]$|;|\s+(?:and|und)\s+(?:leave|keep|save|send|the rest|everything|lass|den rest|alles|speicher\w*|schick\w*)\b|,\s*(?:the rest|leave|keep|but|i |for |den rest|lass|aber|ich |für ))/i)[0].trim();
const DET = /^(?:the|a|an|my|our|his|her|their|this|that|these|those|all|der|die|das|den|dem|des|ein\w*|mein\w*|unser\w*|sein\w*|ihr\w*|dies\w*|jene\w*|alle\w*)\s+/i;
/** The thing as a short noun phrase. "it"/"es" and the like mean the main object: ''. */
function thing(raw: string): string {
  const t = raw.trim().replace(/^(?:the\s+|die\s+)?(?:colou?r of|farbe (?:von|vom|der|des))\s+/i, '').replace(/['’]s colou?r$/i, '').replace(/(?:^|\s)(?:bitte|please|mal|just|nur|completely|ganz)(?=\s|$)/gi, ' ').trim().replace(DET, '').replace(/\s+/g, ' ').trim().replace(/[.,!?]+$/, '');
  return /^(?:it|its|this|that|them|one|es|ihn|sie|das|dies\w*)$/i.test(t) || new RegExp(`^${PICTURE_NOUN}$`, 'i').test(t) ? '' : t.slice(0, 80);
}
const BACKGROUND = /\b(?:background|backdrop|hintergrund\w{0,2})\b(?!\s*(?:music|noise|sound|process(?:es)?|apps?|tasks?|jobs?|services?|work|check|images? of|musik|geräusch))/i;
const AWAY = String.raw`remove|delete|erase|cut|take|get rid of|strip|clear|drop|entfern\w*|lösch\w*|weg\w*|raus\w*|heraus\w*`;

/**
 * The change a message asks for, or null when it asks for none. `hasPicture`: a picture is attached or open, so "make it blue"
 * can only mean that one. Without one, the message itself has to name a photo or a picture file.
 */
export function pictureEdit(text: string, hasPicture = false): PictureEdit | null {
  const full = String(text ?? '').trim();
  if (!full || full.length > 1200) return null;
  const about = namesAPicture(full);
  if (!about && !hasPicture) {
    // "Remove the background" can be about nothing else than a picture; everything shorter on words needs one.
    if (!/\b(?:cut\s?out|freistell\w*)\b/i.test(full) || hasSoftwareBuildIntent(full)) return null;
  }
  if (NEW_PICTURE.test(full) && !pictureFileIn(full) && !/\b(?:this|attached|my|dies\w*|angehängt\w*|mein\w*)\s+(?:[\p{L}-]+\s+){0,2}(?:photo|foto|picture|image|bild)/iu.test(full)) return null;
  if (/\b(?:slide ?shows?|videos?|animat\w*|diashow)\b/i.test(full)) return null;
  // The wish may stand in any sentence ("I want to sell this. Can you put it on white?"); one about another kind of file is none.
  const read = full.split(/(?<=[.!?])\s+/).filter((s) => !/[\w-]\.(?!(?:png|jpe?g|webp|bmp|gif|tiff?|heic|avif)\b)[a-z][a-z0-9]{1,4}(?![\w.])/i.test(s)).map((s) => readEdit(first(core(s)), about || hasPicture));
  return read.find((e) => e && e.op !== 'other') ?? read.find(Boolean) ?? null;
}

function readEdit(t: string, aPicture: boolean): PictureEdit | null {
  const color = String.raw`(?:(?:to|into|in|zu|auf)\s+)?(?:a\s+|ein\w*\s+)?(${COLOR_WORD})`;
  let m: RegExpExecArray | null;
  // --- the background as a whole
  if (BACKGROUND.test(t)) {
    if (/\b(?:transparent\w*|see-?through|durchsichtig\w*)\b/i.test(t)) return { op: 'cutout' };
    m = new RegExp(String.raw`\b(?:background|backdrop|hintergrund)\b[^.]*?\b(${COLOR_WORD})(?![\p{L}])`, 'iu').exec(t) ?? new RegExp(String.raw`(?<![\p{L}])(${COLOR_WORD})\s+(?:background|backdrop|hintergrund)\b`, 'iu').exec(t);
    if (m && !/\b(?:with|durch|gegen|mit)\s+(?:a|an|the|ein\w*|de[nmr])\s+(?!plain|solid)/i.test(t.replace(new RegExp(COLOR_WORD, 'gi'), ''))) { const c = colorOf(m[1]); if (c) return { op: 'cutout', color: c }; }
    m = /\b(?:background|hintergrund)\b.*?\b(?:with|to|into|by|for|durch|gegen|mit|zu)\s+(.+)$/i.exec(t);
    if (m && /\b(?:replace|change|swap|make|turn|put|ersetz\w*|tausch\w*|änder\w*|mach\w*|austausch\w*)\b/i.test(t)) return { op: 'new_background', by: thing(m[1]) };
    if (new RegExp(String.raw`\b(?:${AWAY}|ohne|without|no)\b`, 'i').test(t)) return { op: 'cutout' };
    return { op: 'other' };
  }
  if (/\b(?:cut\s?out|freistell\w*|ausschneid\w*)\b|\bcut\b.{1,60}\bout\b|\b(?:stell|schneid)\w*\b.{1,60}\b(?:frei|aus)$/i.test(t)) return { op: 'cutout' };
  // --- the colour of one thing
  for (const re of [
    new RegExp(String.raw`^(?:make|turn|paint|colou?r|recolou?r|dye|change|set|give)\s+(.+?)\s+${color}$`, 'iu'),
    new RegExp(String.raw`^(?:i(?:'d| would)? (?:want|like)|ich (?:will|möchte|hätte gern\w*))\s+(.+?)\s+(?:to be\s+|in\s+)?${color}(?:\s+haben)?$`, 'iu'),
    new RegExp(String.raw`^(.+?)\s+(?:should|must|has to|needs to)\s+be(?:come)?\s+${color}$`, 'iu'),
    new RegExp(String.raw`^(?:mach\w*|färb\w*|mal\w*|streich\w*|änder\w*|stell\w*)\s+(.+?)\s+${color}(?:\s+(?:an|um|ein|machen|färben|ändern))?$`, 'iu'),
    new RegExp(String.raw`^(.+?)\s+(?:soll|sollte|muss)\s+${color}\s+(?:sein|werden)$`, 'iu'),
    new RegExp(String.raw`^(.+?)\s+${color}\s*(?:machen|färben|anmalen|umfärben|einfärben|ändern|streichen|lackieren)$`, 'iu'),
  ]) { m = re.exec(t); if (m) { const c = colorOf(m[2]); if (c) return { op: 'recolor', thing: thing(m[1]), color: c }; } }
  // --- one thing for another
  m = /^(?:replace|swap|exchange)\s+(.+?)\s+(?:with|for|by)\s+(.+)$/i.exec(t) ?? /^(?:turn|change|transform)\s+(.+?)\s+into\s+(.+)$/i.exec(t) ?? /^(?:ersetz\w*|tausch\w*)\s+(.+?)\s+(?:durch|gegen|mit)\s+(.+?)(?:\s+aus)?$/i.exec(t) ?? /^(.+?)\s+(?:durch|gegen)\s+(.+?)\s+(?:ersetzen|austauschen|tauschen)$/i.exec(t) ?? /^(?:mach\w*|verwandel\w*)\s+aus\s+(.+?)\s+((?:ein|zwei|drei)\w*\s+.+)$/i.exec(t);
  if (m) return { op: 'replace', thing: thing(m[1]), by: m[2].trim().replace(/[.!?]+$/, '').slice(0, 120) };
  // --- one thing gone
  m = /^(?:remove|delete|erase|get rid of|edit out|photoshop out|take out|take away|crop out)\s+(.+?)(?:\s+(?:away|out))?$/i.exec(t) ?? /^(?:take|edit)\s+(.+?)\s+(?:out|away)$/i.exec(t) ?? /^(?:entfern\w*|lösch\w*|retuschier\w*)\s+(.+?)(?:\s+(?:raus|heraus|weg))?$/i.exec(t) ?? /^(?:mach\w*|nimm|nehm\w*|schaff\w*)\s+(.+?)\s+(?:weg|raus|heraus|fort)$/i.exec(t) ?? /^(.+?)\s+(?:entfernen|löschen|wegmachen|rausnehmen|herausnehmen|wegretuschieren|retuschieren)$/i.exec(t) ?? /^(.+?)\s+(?:soll|muss)\s+(?:weg|raus|verschwinden)$/i.exec(t);
  if (m) {
    const what = thing(m[1]);
    // "Delete receipt.png" and "delete this photo" mean the file, not something in the picture (31 December 2026: it offered to erase the receipt).
    if (/\.(?:png|jpe?g|webp|bmp|gif|tiff?|heic|avif)["'”]?$/i.test(what) || (!what && new RegExp(PICTURE_NOUN, 'i').test(m[1]))) return null;
    return what ? { op: 'remove', thing: what } : { op: 'other' };
  }
  return /\b(?:make|change|edit|adjust|add|put|turn|paint|colou?r|dye|färb\w*|retouch|fix|improve|brighten|darken|crop|rotate|mach\w*|änder\w*|bearbeit\w*|füg\w*|setz\w*|verbesser\w*|aufhell\w*|hell\w* .* auf|dreh\w*)\b/i.test(t) && aPicture ? { op: 'other' } : null;
}

/** A new picture asked for in German. English is recognised by the window's own rule. */
const DE_VERB = String.raw`(?:mach\w*|mal\w*|zeichn\w*|erstell\w*|generier\w*|erzeug\w*|entwirf|entwerf\w*|gestalt\w*|brauch\w*|möchte|hätte gern\w*|will|wünsch\w*|bastel\w*)`;
const DE_NOUN = String.raw`(?:bild(?:er)?|foto|zeichnung(?:en)?|illustration(?:en)?|gemälde|logos?|icons?|poster|plakate?|skizzen?|porträts?|portraits?|hintergrundbild(?:er)?|bildschirmhintergrund|wallpaper|grafik(?:en)?|postkarte)`;
const DE_NEW = new RegExp(String.raw`(?<![\p{L}])(ein(?:e[nms]?)?|zwei|drei|vier|ein paar|[1-4])\s+((?:(?!mit|von|aus|für|im|auf|und|oder)[\p{L}-]+\s+){0,3})(${DE_NOUN})(?![\p{L}])`, 'iu');

/** The subject of a new picture asked for in German, or null when the message asks for no new picture. */
export function germanNewPicture(text: string): { prompt: string; count: number } | null {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!t || hasSoftwareBuildIntent(t) || /\b(?:webseite|website|homepage|app|programm|skript|präsentation|folien?|video|diashow|spiel)\b/i.test(t)) return null;
  // "Mach dir ein Bild von der Lage" is a figure of speech, and a question about pictures asks for an answer.
  if (/\b(?:dir|sich|euch)\s+(?:selbst\s+|selber\s+|erst\s+|mal\s+)*ein\s+(?:[\p{L}]+\s+)?bild\b/iu.test(t) || /\bich\b.*\bmir\s+(?:selbst\s+|erst\s+|mal\s+|gerade\s+|noch\s+)*ein\s+(?:[\p{L}]+\s+)?bild\b.*\bmachen\b/iu.test(t) || /^(?:wie|was|warum|wieso|weshalb|wo|wer|wann|welche\w*)\s/i.test(t)) return null;
  const drawn = /^(?:bitte\s+)?(?:zeichne|male?|skizziere)\s+(?:mir\s+|uns\s+)?(?:bitte\s+)?ein\w*\s+(.+)$/i.exec(t);
  const m = DE_NEW.exec(t);
  if (!m && drawn && !pictureEdit(t)) return { prompt: drawn[1].split(/[.!?](?:\s|$)/)[0].trim().slice(0, 1500), count: 1 };
  if (!m || !new RegExp(String.raw`(?<![\p{L}])${DE_VERB}(?![\p{L}])`, 'iu').test(t) || pictureEdit(t)) return null;
  const rest = t.slice(m.index + m[0].length).split(/[.!?](?:\s|$)|,\s*(?:ich|das|für|und)\b/i)[0].replace(/^\s*(?:von|vom|mit|über|:|,|,? auf dem|,? das|,? auf der|,? die|für)\s+/i, '').replace(/\s*\b(?:machen|malen|zeichnen|erstellen|generieren|erzeugen|entwerfen|gestalten)$/i, '').replace(/^ein(?:e[nmrs]?)?\s+/i, '').trim();
  const style = (m[2] ?? '').trim(); const kind = /^(?:bild|foto|hintergrund|bildschirm|wallpaper)/i.test(m[3]) ? '' : m[3];
  const subject = /\b(?:handy|smartphone|computer|pc|laptop|bildschirm|desktop|wohnzimmer)\b/i.test(rest) && rest.split(' ').length <= 3 ? '' : rest.replace(/^(?:mein|unser|sein|ihr)\w*\s+/i, ''); const count = ({ zwei: 2, drei: 3, vier: 4, '2': 2, '3': 3, '4': 4 } as Record<string, number>)[m[1].toLowerCase()] ?? 1;
  return { prompt: [style, kind, subject || (style || kind ? '' : t)].filter(Boolean).join(', ').slice(0, 1500), count };
}

/** The size a new picture should have, from what it is for: about one megapixel, the sizes the picture models are made for. */
export function pictureFormat(text: string): { width: number; height: number; shape: 'wide' | 'tall' | 'square' } {
  const t = String(text ?? '');
  const sizes: Array<[number, number]> = [[1344, 768], [1216, 832], [1024, 1024], [832, 1216], [768, 1344]];
  const m = /\b(\d{3,4})\s*(?:x|×|\*|by|mal)\s*(\d{3,4})\b/i.exec(t) ?? /\b(\d{1,2})\s*:\s*(\d{1,2})\b(?!\s*(?:uhr|am|pm|o'clock))/i.exec(t);
  const make = ([width, height]: [number, number]) => ({ width, height, shape: width > height ? 'wide' as const : width < height ? 'tall' as const : 'square' as const });
  if (m) { const r = Number(m[1]) / Number(m[2]); if (r > 0.3 && r < 3.4 && (m[0].includes(':') ? /^(?:16|9|4|3|2|1|21)$/.test(m[1]) : true)) return make([...sizes].sort((a, b) => Math.abs(Math.log(a[0] / a[1] / r)) - Math.abs(Math.log(b[0] / b[1] / r)))[0]); }
  if (/\b(?:square|quadratisch\w*|profile (?:picture|photo)|avatar|profilbild|app icon)\b/i.test(t)) return make([1024, 1024]);
  if (/\b(?:phones?|iphone|android|mobile|smartphones?|handys?|handy\w*|lock ?screen|sperrbildschirm|instagram stor(?:y|ies)|story|reels?|tiktok|vertical|portrait (?:format|mode|orientation)|hochformat|hochkant)\b/i.test(t)) return make([768, 1344]);
  if (/\b(?:wallpapers?|desktop(?: ?background)?|screen ?background|background (?:for|image for) (?:my|the|a) (?:pc|computer|laptop|desktop|screen|monitor)|screensaver|banner|header|cover (?:image|photo|picture)|widescreen|landscape (?:format|mode|orientation)|panorama\w*|hintergrundbild\w*|bildschirmhintergrund|querformat|titelbild|breitbild)\b/i.test(t)) return make([1344, 768]);
  if (/\b(?:poster|flyer|plakat\w*|book cover|buchcover|a4)\b/i.test(t)) return make([832, 1216]);
  if (/\b(?:postcards?|postkarten?|greeting cards?|grußkarten?)\b/i.test(t)) return make([1216, 832]);
  return make([1024, 1024]);
}

/** A short file name for a new picture, from its subject. */
export function pictureName(prompt: string): string {
  const words = String(prompt ?? '').toLowerCase().normalize('NFKD').replace(/ß/g, 'ss').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').split(' ').filter((w) => w.length > 2 && !/^(?:the|and|with|for|der|die|das|und|mit|ein|eine|einem|einer|von|fur|photo|picture|bild)$/.test(w));
  // What is on it, not how it is drawn: "simple black and white line art of a princess" is the princess.
  const things = words.filter((w) => !/^(?:simple|clean|cute|beautiful|friendly|black|white|line|lines|lineart|art|artwork|outlines?|thick|thin|colou?ring|colou?r|page|book|kids?|children|featuring|showing|standing|sitting|next|style|high|detail(?:ed|s)?|shading|contrast|background|illustration|ausmalbild|einfach\w*|schwarz\w*|weiss\w*)$/.test(w));
  return (things.length ? things : words).slice(0, 4).join('-').slice(0, 50) || 'picture';
}

/** Whether a message is written in German (for a reply made by code). */
export function isGerman(text: string): boolean {
  // Some words are German by themselves; the short ones need a second.
  return /[äöüß]|\b(?:entfern\w*|ersetz\w*|tausch\w*|nimm|mache?|kannst|bitte|meine?[mnrs]?|nicht|hintergrund\w*)\b/i.test(text) || (String(text).match(/\b(?:der|die|das|den|dem|ein|eine|und|nicht|ich|du|mir|bitte|mach|kannst|auf|aus|mit|von|im|foto|bild|weg)\b/gi)?.length ?? 0) >= 2;
}
