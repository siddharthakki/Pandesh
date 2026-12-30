/**
 * Work that is drawn or built to be looked at, and the workbench for it.
 *
 * Match of 24 December 2026, the same local model in both programs. "A panda on the moon with a flag, stars and the earth" brought 110 tools
 * and 35,000 tokens into every call of Pandesh, because the words of the picture were read as wishes for tools: snow and storm the weather,
 * a page the browser, a picture the image generator. The other program had ten tools and 7,000 tokens, and made the better picture. With so
 * much on the table the model did not even see write_file and wrote a page line by line through PowerShell.
 */

import { asksToMakeSomething } from './makeIntent';

/**
 * A scene, a drawing, an animation, a comic, a game, a show. Not a report or a form that happens to be a page. "A night city at a river and above
 * it a fireworks show" has none of the first words (match of 24 December 2026): it was looked at once, in its second second, and never again.
 */
const DRAWN = /\.(?:svg|blend)\b|(?<!\p{L})(?:blender|draw\w*|scenes?|3-?d|animat\w*|illustrat\w*|comics?|cartoons?|storybooks?|picture books?|posters?|games?|zeichn\w*|szenen?|animier\w*|bilderb\w*|plakate?|spiele?|(?:silent|short|little|mini|animated) (?:films?|movies?)|stummfilm|kurzfilm|fireworks?|feuerwerk\w*|skylines?|landscapes?|landschaft\w*|aquariums?|snow ?globes?|kaleidoscopes?|solar system|hourglass(?:es)?|sanduhr|screen ?savers?|particles?|breathtaking|mesmeri[sz]ing|atemberaubend\w*)(?!\p{L})/iu;
export const isDrawn = (request: string): boolean => DRAWN.test(request);

const PAGE = /\.(?:html?|svg)\b/i;
const SOLID = /\.(?:blend|stl|3mf|glb|gltf|obj)\b|(?<!\p{L})blender(?!\p{L})/iu;
/**
 * A picture from a generator, a real photo, or drawing by hand in a program: other tools do that. A photo that belongs to the drawn thing is
 * no such wish: "an old photo booth for monsters, a sign PHOTOS, a button photo" brought 36 tools instead of nine (match of 25 December 2026).
 */
const OTHER_WAY = /\b(?:comfy\s?ui|image studio|ai[- ](?:generated|image|picture)|photo-?realistic|stable diffusion|(?:my|our|his|her|their|these|those|this|real|actual|stock|attached|family|holiday|wedding|own) photos?|photos? (?:of|from)|(?:use|using|with|from|insert|include|edit|retouch|take|find|generate) (?:the |a |an |some |\d+ )?photos?)\b|\b(?:open|in|with|using)\s+(?:ms\s+|microsoft\s+)?paint\b/i;
/**
 * The person's own things or something to look up belong to it: then the words choose the tools as always. What somebody does in the finished
 * work is no such wish: "a tiny ladybird hidden that one can search for" brought 86 tools and 94,000 characters (match of 25 December 2026).
 */
const FROM_ELSEWHERE = /https?:\/\/|\b(?:look(?:ing)? up|(?<!\b(?:can|could|may|must|has to|have to|one|you can|they|he|she|we|kids?|child(?:ren)?|player|reader)\s)search(?:ing)? (?:for|the)|google|download|from the (?:web|internet)|my (?:e-?mails?|inbox|calendar|contacts|tasks|notes|reminders|weather)|today'?s weather|weather (?:in|for|forecast)|send (?:it|this|them)|e-?mail (?:it|this|them) to|remind me|every (?:day|morning|week))\b/i;

/**
 * Work on files the person names, in the folder that is open. What such a request tells about its files is no wish for a tool: "bank.csv is my
 * bank statement and notes.txt are my slips and mails, find what was booked twice" brought the mailbox, the calendar and the web, 59 tools and
 * 78,000 characters in every call, where another program has ten (match of 24 December 2026).
 */
const NAMED_FILE = /(?<![\w@/\\.-])[\p{L}\w][\p{L}\w-]*\.(?:csv|tsv|txt|md|json|jsonl|ya?ml|xml|log|ini|toml|sql|js|mjs|cjs|ts|tsx|jsx|py|rb|go|rs|java|cs|php|css|html?|sh|ps1|bat)(?![\w.])/iu;
/** Said of the work itself, not of what stands in the files: another place, another program, a time to come. Then the words choose the tools as always. */
const NEEDS_MORE = /\b(?:(?:in(?:to)?|on|from) (?:my|the|our) (?:calendar|inbox|mailbox|browser|printer|phone|second brain)|to my (?:phone|printer|browser|calendar)|(?:add|put) (?:it|this|that|them) (?:in|on|to) my\b|remember (?:that|this|it) for|remind (?:me|us)|notepad|ms paint|in paint|vs ?code|excel|powerpoint|(?:in|with|as an?) word|word (?:document|file)|outlook|pdfs?|docx?|xlsx?|pptx?|screenshots?|ports?|install\w*|schedul(?:e|ed task)s? (?:it|this|a|to)|(?:send|mail) (?:an? |the )?(?:e-?mail|mail|message) to|(?:draft|write|answer|reply to) (?:an? |the |my )?(?:e-?mail|mail)|ask (?:the )?(?:coding|research) agent|delegate|(?:find|check|look|search|read|compare)\b[^.?!]{0,40}\b(?:online|web|internet)|website|(?:current|latest) (?:price|rate|version|news)s?|news|skills?|bots?|n8n|ollama|(?:generate|make|draw|edit|crop|resize)\b[^.?!]{0,30}\b(?:picture|image|photo|video|logo|icon)s?)\b/i;

export interface Workbench { page: boolean; solid: boolean; files?: boolean; long?: boolean }
/** What is needed on the table for this request; null when it is not such a work, or needs more than that. */
export function workbenchFor(request: string): Workbench | null {
  if (OTHER_WAY.test(request) || FROM_ELSEWHERE.test(request)) return null;
  const page = PAGE.test(request) && isDrawn(request); const solid = SOLID.test(request);
  if (page || solid) return { page, solid };
  return NAMED_FILE.test(request) && !NEEDS_MORE.test(request) ? { page: PAGE.test(request), solid: false, files: true } : null;
}

/**
 * Words of a long order that ask for something beyond the folder: a message, an appointment, a source on the web, another program at work.
 * Not "I used it on my phone" / "auf meinem Handy": there the thing was looked at, and nothing is to go there.
 */
const BEYOND_THE_FOLDER = /https?:\/\/(?!localhost|127\.)|\b(?:remind (?:me|us)|(?:e-?mail|text|call|message) (?:me|us)\b(?! (?:button|link|field))|send (?:me|us)|(?:from|in|into|to|on) my (?:e-?mails?|inbox|mailbox|calendar|contacts)|to my (?:phone|printer)|research|look (?:it |this |them )?up|(?:on|from) the (?:web|internet)|online sources?|download|deploy|publish|push (?:it|this)|(?:open ?code|codex|coding agent)|delegate|every (?:day|morning|evening|week))\b|(?<!\p{L})(?:erinner\p{L}* mich|schick\p{L}* mir|mail\p{L}* mir|(?:in|aus) mein\p{L}* (?:kalender|postfach)|(?:auf|an) mein (?:handy|telefon)|recherchier\p{L}*|im (?:internet|netz)|lade\p{L}* .{0,30}herunter|veröffentlich\p{L}*|jeden (?:tag|morgen|abend))(?!\p{L})/iu;
const LONG_ORDER_WORDS = 120;
/**
 * A long order to build something in the open folder. It tells how the thing is to be, and with so many words every group of tools finds one of
 * its own: "allergens: please ask", "opening hours", "phone", "a note" brought 137 tools and 104,000 characters into every call of a website
 * job, the calendar and the mailbox among them (29 December 2026). Null when it is short or asks for something beyond the folder.
 */
export function longOrderBench(request: string, kinds: ReadonlySet<string>): Workbench | null {
  if (request.trim().split(/\s+/).length < LONG_ORDER_WORDS || OTHER_WAY.test(request) || BEYOND_THE_FOLDER.test(request)) return null;
  const page = ['page', 'app', 'game'].some((k) => kinds.has(k));
  return page || kinds.has('script') ? { page, solid: SOLID.test(request), files: true, long: true } : null;
}

/**
 * Something is to be drawn or built for the eye, here and now: the rules for the looks and the long plan are for that. "Make a 3d scene
 * sushi.html" names its file and is an order, but the word rule for orders does not know "scene": with it alone 14 of 28 drawn works of the
 * matches were made without those rules (found on 25 December 2026).
 */
const MAKES = /(?<!\p{L})(?:make|build|draw|create|design|write|paint|animate|render|code|program|generate|want|need|mach\p{L}*|bau\p{L}*|zeichne\p{L}*|erstell\p{L}*|mal(?:e|en)?|schreib\p{L}*|gestalt\p{L}*|möchte|brauche)(?!\p{L})/iu;
export function makesDrawing(request: string): boolean {
  if (!isDrawn(request)) return false;
  if (asksToMakeSomething(request)) return true;
  const bench = workbenchFor(request);
  return Boolean(bench?.page || bench?.solid) && MAKES.test(request) && !/^\s*(?:what|why|how|which|who|when|where|is|are|does|did|was|wie|warum|wieso|welche\p{L}*|wer|wann|wo)(?!\p{L})/iu.test(request);
}

const ALWAYS = new Set(['request_tools', 'calculate', 'update_task_outcome', 'update_plan', 'list_directory', 'read_file', 'write_file', 'search_files', 'search_content', 'open_local_file', 'move_file', 'copy_file', 'delete_file', 'run_checks', 'command_status', 'command_stop', 'command_input']);
/** For a page or a scene this is the whole table: ten tools at most, as at the program that drew best (match of 25 December 2026). */
const MAKING = new Set(['request_tools', 'list_directory', 'read_file', 'write_file', 'open_local_file', 'run_checks', 'command_status', 'command_stop', 'command_input']);
const FOR_PAGES = new Set(['verify_web_artifact', 'inspect_page']);
/** Everything else can still be asked for with request_tools. */
export const onWorkbench = (tool: string, bench: Workbench): boolean => (bench.files ? ALWAYS : MAKING).has(tool) || (bench.page && FOR_PAGES.has(tool)) || (bench.files === true && tool === 'request_search_permission') || (bench.long === true && tool === 'media_inspect') || (bench.solid && tool.startsWith('blender_'));
