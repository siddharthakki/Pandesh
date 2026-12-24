/**
 * Work that is drawn or built to be looked at, and the workbench for it.
 *
 * Match of 24 December 2026, the same local model in both programs. "A panda on the moon with a flag, stars and the earth" brought 110 tools
 * and 35,000 tokens into every call of Pandesh, because the words of the picture were read as wishes for tools: snow and storm the weather,
 * a page the browser, a picture the image generator. The other program had ten tools and 7,000 tokens, and made the better picture. With so
 * much on the table the model did not even see write_file and wrote a page line by line through PowerShell.
 */

/**
 * A scene, a drawing, an animation, a comic, a game, a show. Not a report or a form that happens to be a page. "A night city at a river and above
 * it a fireworks show" has none of the first words (match of 24 December 2026): it was looked at once, in its second second, and never again.
 */
const DRAWN = /\.(?:svg|blend)\b|(?<!\p{L})(?:blender|draw\w*|scenes?|3-?d|animat\w*|illustrat\w*|comics?|cartoons?|storybooks?|picture books?|posters?|games?|zeichn\w*|szenen?|animier\w*|bilderb\w*|plakate?|spiele?|(?:silent|short|little|mini|animated) (?:films?|movies?)|stummfilm|kurzfilm|fireworks?|feuerwerk\w*|skylines?|landscapes?|landschaft\w*|aquariums?|snow ?globes?|kaleidoscopes?|solar system|hourglass(?:es)?|sanduhr|screen ?savers?|particles?|breathtaking|mesmeri[sz]ing|atemberaubend\w*)(?!\p{L})/iu;
export const isDrawn = (request: string): boolean => DRAWN.test(request);

const PAGE = /\.(?:html?|svg)\b/i;
const SOLID = /\.(?:blend|stl|3mf|glb|gltf|obj)\b|(?<!\p{L})blender(?!\p{L})/iu;
/** A picture from a generator, a photo, or drawing by hand in a program: other tools do that. */
const OTHER_WAY = /\b(?:comfy\s?ui|image studio|ai[- ](?:generated|image|picture)|photo-?realistic|photos?|stable diffusion)\b|\b(?:open|in|with|using)\s+(?:ms\s+|microsoft\s+)?paint\b/i;
/** The person's own things or something to look up belong to it: then the words choose the tools as always. */
const FROM_ELSEWHERE = /https?:\/\/|\b(?:look(?:ing)? up|search(?:ing)? (?:for|the)|google|download|from the (?:web|internet)|my (?:e-?mails?|inbox|calendar|contacts|tasks|notes|reminders|weather)|today'?s weather|weather (?:in|for|forecast)|send (?:it|this|them)|e-?mail (?:it|this|them) to|remind me|every (?:day|morning|week))\b/i;

export interface Workbench { page: boolean; solid: boolean }
/** What is needed on the table for this request; null when it is not such a work, or needs more than that. */
export function workbenchFor(request: string): Workbench | null {
  const page = PAGE.test(request) && isDrawn(request); const solid = SOLID.test(request);
  return (page || solid) && !OTHER_WAY.test(request) && !FROM_ELSEWHERE.test(request) ? { page, solid } : null;
}

const ALWAYS = new Set(['request_tools', 'calculate', 'update_task_outcome', 'update_plan', 'list_directory', 'read_file', 'write_file', 'search_files', 'search_content', 'open_local_file', 'move_file', 'copy_file', 'delete_file', 'run_checks', 'command_status', 'command_stop']);
const FOR_PAGES = new Set(['verify_web_artifact', 'inspect_page']);
/** Everything else can still be asked for with request_tools. */
export const onWorkbench = (tool: string, bench: Workbench): boolean => ALWAYS.has(tool) || (bench.page && FOR_PAGES.has(tool)) || (bench.solid && tool.startsWith('blender_'));
