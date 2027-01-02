/**
 * An order that was only answered. "Draw me a unicorn" got "the Image Studio is still offline, start ComfyUI first", and nothing had been looked at:
 * it was the answer of the day before (2 January 2027). "Print it" can go the same way. Asked again once or twice, and then said openly.
 */
import type { PhoneGap } from './phone/phoneHonest';

const DRAW = /(?<!\p{L})(?:draw|paint|sketch|zeichne|mal)\s+(?:me|us|a|an|the|mir|uns|ein\p{L}*)(?!\p{L})|(?<!\p{L})(?:make|create|generate|erstelle?|mache?|generiere?)(?!\p{L})[^.?!\n]{0,60}(?<!\p{L})(?:pictures?|images?|drawings?|colou?ring\s+(?:page|picture)s?|bild\p{L}*|ausmalbild\p{L}*|zeichnung\p{L}*)(?!\p{L})/iu;
const PICTURE_TOOLS = /^(?:image_|comfyui_|picture_|media_)/;
const SAYS_DOWN = /(?<!\p{L})(?:offline|(?:is\s+not|isn['’]t|not)\s+(?:currently\s+)?(?:running|available|reachable|started|ready)|(?:start|launch|open)\s+(?:comfyui|the\s+image\s+studio)|nicht\s+(?:gestartet|erreichbar|verfügbar|bereit)|läuft\s+nicht)(?!\p{L})/iu;

const PRINT = /^\s*(?:(?:ok(?:ay)?|yes|ja|and|now|then|please|bitte|und|jetzt|can\s+you|could\s+you|kannst\s+du)[\s,]+)*(?:(?:re)?print|druck\p{L}*)(?!\p{L})(?!\s+(?:statement|function|all\s+(?:values|lines|numbers)|to\s+(?:the\s+)?(?:console|screen)))/iu;
const ABOUT_PRINTERS = /(?<!\p{L})(?:printers?|drucker\p{L}*|queue|toner|test\s*page|testseite)(?!\p{L})/iu;
export const ordersPrinting = (request: string): boolean => request.length < 300 && PRINT.test(request) && !ABOUT_PRINTERS.test(request.replace(/\b(?:on|with|to|auf|mit)\s+(?:the|my|dem|meinem)?\s*[\p{L}\d-]*\s*(?:printer|drucker)\b/iu, ''));

export function orderGap(request: string, reply: string, calls: readonly { tool: string }[], has: (tool: string) => boolean): PhoneGap | null {
  if (has('print_file') && ordersPrinting(request) && !calls.some((c) => /^print_/.test(c.tool))) return {
    ask: 'Pandesh: nothing was printed in this turn. Call print_file now; without a file it takes the picture or document that was made or sent last in this chat. Do not make the picture again. If it cannot be printed, say why.',
    say: 'I did not print anything this time.',
  };
  if (has('image_generate') && DRAW.test(request) && SAYS_DOWN.test(reply) && !calls.some((c) => PICTURE_TOOLS.test(c.tool))) return {
    ask: 'Pandesh: you did not look; an answer from an earlier turn says nothing about now. Call image_generate now: Pandesh starts ComfyUI by itself when it is not running. Tell only what that call returns.',
    say: 'I did not try to make the picture this time.',
  };
  return null;
}
