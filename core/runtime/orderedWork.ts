/**
 * An order that was only answered. "Draw me a unicorn" got "the Image Studio is still offline, start ComfyUI first", and nothing had been looked at:
 * it was the answer of the day before (2 January 2027). "Print it" can go the same way. Asked again once or twice, and then said openly.
 */
import type { PhoneGap } from './phone/phoneHonest';

const DRAW = /(?<!\p{L})(?:draw|paint|sketch|zeichne|mal)\s+(?:me|us|a|an|the|mir|uns|ein\p{L}*)(?!\p{L})|(?<!\p{L})(?:make|create|generate|erstelle?|mache?|generiere?)(?!\p{L})[^.?!\n]{0,60}(?<!\p{L})(?:pictures?|images?|drawings?|colou?ring\s+(?:page|picture)s?|bild\p{L}*|ausmalbild\p{L}*|zeichnung\p{L}*)(?!\p{L})/iu;
/** A look at what is installed draws nothing. */
const DRAWS = /^(?:image_generate|comfyui_(?:generate|run)|picture_(?!status)|media_(?:create|produce)|create_|build_|write_file|workshop_)/;
export const ordersPicture = (request: string): boolean => request.length < 600 && DRAW.test(request);
const SAYS_DOWN = /(?<!\p{L})(?:offline|(?:is\s+not|isn['’]t|not)\s+(?:currently\s+)?(?:running|available|reachable|started|ready)|(?:start|launch|open)\s+(?:comfyui|the\s+image\s+studio)|nicht\s+(?:gestartet|erreichbar|verfügbar|bereit)|läuft\s+nicht)(?!\p{L})/iu;
/** "Shall I go ahead?" after an order that left nothing open. */
const ASKS_FIRST = /(?<!\p{L})(?:shall\s+(?:i|we)|should\s+i|would\s+you\s+like\s+me\s+to|do\s+you\s+want\s+me\s+to|ready\s+to\s+(?:go|proceed|start)|soll\s+ich|möchtest\s+du,?\s+dass\s+ich)(?!\p{L})[^?\n]{0,120}\?\s*$/iu;

const PRINT = /^\s*(?:(?:ok(?:ay)?|yes|ja|and|now|then|please|bitte|und|jetzt|can\s+you|could\s+you|kannst\s+du)[\s,]+)*(?:(?:re)?print|druck\p{L}*)(?!\p{L})(?!\s+(?:statement|function|all\s+(?:values|lines|numbers)|to\s+(?:the\s+)?(?:console|screen)))/iu;
const ABOUT_PRINTERS = /(?<!\p{L})(?:printers?|drucker\p{L}*|queue|toner|test\s*page|testseite)(?!\p{L})/iu;
export const ordersPrinting = (request: string): boolean => request.length < 300 && PRINT.test(request) && !ABOUT_PRINTERS.test(request.replace(/\b(?:on|with|to|auf|mit)\s+(?:the|my|dem|meinem)?\s*[\p{L}\d-]*\s*(?:printer|drucker)\b/iu, ''));

export function orderGap(request: string, reply: string, calls: readonly { tool: string }[], has: (tool: string) => boolean): PhoneGap | null {
  if (has('print_file') && ordersPrinting(request) && !calls.some((c) => /^print_/.test(c.tool))) return {
    ask: 'Pandesh: nothing was printed in this turn. Call print_file now; without a file it takes the picture or document that was made or sent last in this chat. Do not make the picture again. If it cannot be printed, say why.',
    say: 'I did not print anything this time.',
  };
  if (has('image_generate') && ordersPicture(request) && (SAYS_DOWN.test(reply) || ASKS_FIRST.test(reply)) && !calls.some((c) => DRAWS.test(c.tool))) return {
    ask: 'Pandesh: the user ordered a picture and none was made. Do not ask whether to go on, and an answer from an earlier turn says nothing about now. Call image_generate now; leave checkpoint out. Pandesh starts ComfyUI by itself when it is not running and shows the card. Tell only what that call returns.',
    say: 'I did not try to make the picture this time.',
  };
  return null;
}
