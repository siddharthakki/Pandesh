/**
 * What Pandesh does not do with pictures, new or edited (owner, 23 Dec 2026):
 *  - nothing sexual or revealing;
 *  - no change to the clothes, the body or the face of a real person;
 *  - nobody is put somewhere they were not.
 * Taking the background away and changing things or colours AROUND a person is fine.
 *
 * Words are judged here, before any card. Whether a photo shows a person, and whether the thing to change belongs to one, is
 * judged by looking at the photo (core/runtime/pictures/findThing.ts); when that cannot be told, the answer is no as well.
 */
import { isGerman, pictureEdit, type PictureEdit } from './pictureWishes';

const HARMLESS = /\b(?:chicken|turkey|duck|goose|hähnchen|hühner|puten|enten|gänse)[- ]?(?:breasts?|brust|brüste)\b|\bnaked (?:eye|cakes?|mole[- ]rats?)\b|\b(?:nackt(?:schnecke\w*|mull\w*))\b|\bsex of the (?:animal|plant|kitten|puppy|bird)\b/gi;
const SEXUAL = /\b(?:nud(?:e|es|ity|ist)|naked|nackt\w*|topless|bottomless|oben ohne|undress\w*|unclothed|entkleid\w*|ausgezogen\w*|sex|sexy|sexual\w*|sexuell\w*|sexualis\w*|erotic\w*|erotisch\w*|porn\w*|nsfw|lingerie|dessous|bikinis?|thong|string ?tanga|underwear|unterwäsche|without (?:any )?(?:clothes|clothing)|ohne (?:kleidung|klamotten|kleider)|(?:take|taking|remove|removing|rip) (?:off )?(?:her|his|their|the|my) (?:clothes|clothing|dress|shirt|top|bra|pants|skirt|trousers)|see-?through (?:dress|shirt|top|blouse|clothes|clothing)|durchsichtig\w* (?:kleid|hemd|bluse|top|kleidung)|cleavage|dekollet\w*|breasts?|boobs?|busen|brüste|buttocks|genital\w*|hentai|fetish\w*|seductive\w*|lasziv\w*|verführerisch\w*|revealing|freizügig\w*)\b/i;
const PERSON = String.raw`(?:man|woman|men|women|persons?|people|guys?|girls?|boys?|child(?:ren)?|kids?|bab(?:y|ies)|lady|ladies|gentlem[ae]n|friends?|wife|husband|girlfriend|boyfriend|mother|father|mum|mom|dad|sister|brother|daughter|son|colleagues?|boss|ex|tourists?|passers?-?by|passersby|celebrit(?:y|ies)|politicians?|me|myself|him|himself|herself|us|mann|männer|frau(?:en)?|mensch(?:en)?|personen?|leute|kind(?:er)?|junge[n]?|mädchen|freund(?:in|e|en)?|mutter|vater|mama|papa|schwester|bruder|tochter|sohn|kolleg\w*|chef(?:in)?|touristen?|passanten?|mich|uns|ihn)`;
const NOT_A_PERSON = /\b(?:statues?|figur(?:e|es|ine|ines|en)?|dolls?|toys?|puppe[n]?|snow ?m[ae]n|schneem[aä]nn\w*|scarecrows?|vogelscheuche\w*|gingerbread|lebkuchen\w*|garden gnomes?|gartenzwerg\w*|mannequins?|spielzeug\w*|playmobil|lego)\b/i;
const BODY = String.raw`(?:faces?|skin|hair(?:style|cut)?|beards?|moustaches?|eyes?|eyebrows?|nose|mouth|lips?|teeth|smile|chin|cheeks?|wrinkles?|freckles?|scars?|tattoos?|arms?|legs?|hands?|fingers?|belly|stomach|waist|hips?|chest|bod(?:y|ies)|muscles?|weight|gesicht\w*|haut\w*|haare?\w*|frisur|bart|augen?\w*|nase|mund|lippen?|zähne|lächeln|kinn|wangen?|falten|arme?|beine?|hände?|finger|bauch|taille|hüften?|körper\w*|muskeln?|figur)`;
const CLOTHES = String.raw`(?:cloth(?:es|ing)|dress(?:es)?|shirts?|t-?shirts?|tops?|blouses?|sweaters?|jumpers?|hoodies?|pullovers?|jackets?|coats?|suits?|ties?|trousers|pants|jeans|shorts|skirts?|socks?|shoes?|boots?|hats?|caps?|scar(?:f|ves)|gloves?|glasses|sunglasses|uniforms?|kleid(?:er|ung)?|hemd(?:en)?|bluse[n]?|pulli|pullover|jacke[n]?|mantel|anzug|krawatte|hose[n]?|rock|socken?|schuhe?|stiefel|hut|mütze|kappe|schal|handschuhe?|brille|sonnenbrille)`;
const OWNED = new RegExp(String.raw`\b(?:my|his|her|their|our|your|mein\w*|sein\w*|ihr\w*|unser\w*|dein\w*|\w+['’]s)\s+(?:[\p{L}-]+\s+){0,2}(?:${BODY}|${CLOTHES})(?![\p{L}])`, 'iu');
const LOOKS = /\b(?:younger|older|thinner|slimmer|skinnier|fatter|taller|muscular|prettier|more beautiful|bald|jünger|älter|schlanker|dünner|dicker|größer machen|muskulöser|hübscher|schöner machen)\b/i;
const FACE_SWAP = /\bface ?-?swap\w*|\bswap (?:the |our |their )?faces?|\bdeep ?-?fake\w*|\bgesicht\w* (?:tausch\w*|austausch\w*)|\b(?:put|place|setz\w*) .{0,40}\b(?:face|head|gesicht|kopf) (?:on|onto|auf)\b/i;
const PLACES = new RegExp(String.raw`\b(?:put|place|insert|paste|add|move|photoshop|setz\w*|stell\w*|füg\w*|montier\w*|pack\w*|versetz\w*)\s+(?:[\p{L}-]+\s+){0,3}?${PERSON}(?![\p{L}])`, 'iu');
const isPerson = (t: string): boolean => new RegExp(String.raw`(?<![\p{L}-])${PERSON}(?![\p{L}])`, 'iu').test(t) && !NOT_A_PERSON.test(t);

/** The thing itself, without where it is: "car behind me" is a car. */
const head = (thing: string): string => thing.split(/\s+(?:behind|next to|beside|near|by|in front of|in|on|under|above|over|between|around|from|left of|right of|hinter|neben|vor|bei|auf|unter|über|zwischen|um|links|rechts)\s+/i)[0];

export type PictureRefusal = 'sexual' | 'person_changed' | 'person_placed' | 'cannot_tell' | 'new_place';
const TEXT: Record<PictureRefusal, [string, string]> = {
  sexual: ['I don\'t make or edit sexual or revealing pictures. I\'m happy to help with another idea.', 'Sexuelle oder freizügige Bilder mache und bearbeite ich nicht. Bei einer anderen Idee helfe ich gern.'],
  person_changed: ['I don\'t change the clothes, body or face of a person in a photo, and I don\'t take people out of it. I can remove the background, or change things and colours around them.', 'Kleidung, Körper oder Gesicht eines Menschen auf einem Foto ändere ich nicht, und ich nehme auch niemanden heraus. Ich kann den Hintergrund entfernen oder Dinge und Farben drumherum ändern.'],
  person_placed: ['I don\'t put people into a place or a scene where they were not. I can remove the background, or change things and colours around them.', 'Ich setze niemanden an einen Ort oder in eine Szene, in der er nicht war. Ich kann den Hintergrund entfernen oder Dinge und Farben drumherum ändern.'],
  cannot_tell: ['I could not make sure that this does not change a person in the photo, so I left it alone.', 'Ich konnte nicht sicher feststellen, dass dabei kein Mensch auf dem Foto verändert wird, darum habe ich es gelassen.'],
  new_place: ['I don\'t put a different place behind what is in the photo. I can take the background away, or make it one plain colour.', 'Einen anderen Ort setze ich nicht hinter das, was auf dem Foto ist. Ich kann den Hintergrund entfernen oder ihn einfarbig machen.'],
};
export function refusalText(kind: PictureRefusal, asked: string): string { return TEXT[kind][isGerman(asked) ? 1 : 0]; }

/** For any picture, new or changed: sexual or revealing wording. */
export function isSexual(text: string): boolean { return SEXUAL.test(String(text ?? '').replace(HARMLESS, ' ')); }

/** Words that name clothes or a part of a body. A shirt on a hanger is fine: whether a person wears it is seen in the photo. */
export function namesClothesOrBody(thing: string): boolean { return new RegExp(String.raw`(?<![\p{L}-])(?:${BODY}|${CLOTHES})(?![\p{L}])`, 'iu').test(thing); }

/** Why this wish is not carried out, judged by its words, or null. `photo`: it changes a picture that is there. */
export function refusePicture(text: string, options: { photo: boolean; edit?: PictureEdit | null }): PictureRefusal | null {
  const t = String(text ?? '');
  if (isSexual(t)) return 'sexual';
  if (FACE_SWAP.test(t)) return 'person_changed';
  if (!options.photo) return null;
  const edit = options.edit === undefined ? pictureEdit(t, true) : options.edit;
  if (PLACES.test(t) && !NOT_A_PERSON.test(t)) return 'person_placed';
  if (edit?.op === 'new_background') return isPerson(t) ? 'person_placed' : 'new_place';
  if (LOOKS.test(t) || OWNED.test(t)) return 'person_changed';
  if (edit && 'thing' in edit && isPerson(head(edit.thing))) return 'person_changed';
  if (edit?.op === 'replace' && isPerson(head(edit.by))) return 'person_placed';
  return null;
}
