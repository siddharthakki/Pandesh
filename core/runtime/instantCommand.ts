import { findAppToOpen } from './appNames';

/**
 * Commands that are clear without a model: volume, brightness, media keys, opening a named app or a public site. Production
 * until 2026-12-22: "turn the volume down" cost a full model turn (median 18 s, more when the model had to load first).
 *
 * Only the reading of the sentence is skipped. The same tool runs, with the same card in Ask mode, the same Plan Only refusal
 * and the same record. The whole message must be the command; a second wish, a reason, a file or anything unsure is null and goes
 * to the model as before. English and German.
 */
export type InstantCommand =
  | { tool: 'windows_volume' | 'windows_brightness' | 'windows_media_key'; args: Record<string, unknown> }
  /** `site` is the public address the same word stands for when no such app is installed. */
  | { tool: 'open_app'; args: { name: string }; site?: string }
  | { tool: 'open_in_my_browser'; args: { kind: 'web'; url: string } };

const LEAD = /^(?:(?:hey|hi|ok|okay|hallo)\s+)?(?:(?:pandesh|jarvis)\b[\s,:!]*)?(?:(?:please|bitte)\s+|(?:can|could|would|will)\s+you\s+(?:please\s+)?|(?:kannst|könntest|würdest)\s+du\s+(?:bitte\s+)?(?:mal\s+)?)?/i;
const TAIL = /(?:[\s,]+(?:please|bitte|for me|für mich|now|jetzt|thanks|thank you|danke))*\s*[.!?]*$/i;

const PERCENT = '(\\d{1,3})\\s*(?:%|percent|prozent)?';
const VOL = '(?:the\\s+|my\\s+)?(?:system\\s+|master\\s+)?(?:volume|sound|audio)';
const VOL_DE = '(?:die\\s+|den\\s+)?(?:lautstärke|ton|sound)';
const BRI = '(?:the\\s+|my\\s+)?(?:(?:screen|monitor|display)\\s+)?brightness';
const BRI_DE = '(?:die\\s+)?(?:bildschirm)?helligkeit';
const AMOUNT = '(?:\\s+(a\\s+(?:little\\s+)?bit|a\\s+little|slightly|a\\s+lot|much|etwas|ein\\s+bisschen|ein\\s+wenig|viel|deutlich|by\\s+\\d{1,2}\\s*(?:%|percent|points)?|um\\s+\\d{1,2}\\s*(?:%|prozent)?))?';
const PLAYING = '(?:the\\s+|this\\s+|my\\s+|die\\s+|das\\s+|den\\s+|dieses\\s+|diesen\\s+)?(?:music|song|track|video|playback|podcast|musik|lied|titel|wiedergabe)';
const re = (s: string) => new RegExp(`^(?:${s})$`, 'i');

type Rule = [RegExp, (m: RegExpExecArray) => InstantCommand | null];
const stepOf = (amount: string | undefined): Record<string, number> => {
  if (!amount) return {};
  const n = /\d+/.exec(amount);
  return { step: n ? Number(n[0]) : /lot|much|viel|deutlich/i.test(amount) ? 30 : 10 };
};
const to = (tool: 'windows_volume' | 'windows_brightness', n: string): InstantCommand | null => (Number(n) <= 100 ? { tool, args: { action: 'set', level: Number(n) } } : null);
const by = (tool: 'windows_volume' | 'windows_brightness', action: 'up' | 'down', amount?: string): InstantCommand => ({ tool, args: { action, ...stepOf(amount) } });
const vol = (action: string): InstantCommand => ({ tool: 'windows_volume', args: { action } });
const key = (k: string): InstantCommand => ({ tool: 'windows_media_key', args: { key: k } });

const levelRules = (tool: 'windows_volume' | 'windows_brightness', en: string, de: string): Rule[] => [
  // "volume up 20" could mean to 20 or by 20: it is not read here.
  [re(`(?:(?:set|turn|change|put|bring|lower|raise|reduce|increase)\\s+)?${en}\\s+(?:up\\s+|down\\s+)?(?:to|at)\\s+${PERCENT}`), (m) => to(tool, m[1])],
  [re(`(?:set\\s+)?${en}\\s+${PERCENT}`), (m) => to(tool, m[1])],
  [re(`(?:turn|bring)\\s+(?:up|down)\\s+${en}\\s+to\\s+${PERCENT}`), (m) => to(tool, m[1])],
  [re(`(?:(?:stell|stelle|setz|setze|mach|mache|dreh|drehe|regle|regel)\\s+)?${de}\\s+auf\\s+${PERCENT}(?:\\s+(?:stellen|setzen|ein|hoch|runter))?`), (m) => to(tool, m[1])],
  [re(`${de}\\s+${PERCENT}`), (m) => to(tool, m[1])],
  [re(`(?:turn\\s+)?${en}\\s+(up|down)${AMOUNT}`), (m) => by(tool, m[1].toLowerCase() as 'up' | 'down', m[2])],
  [re(`turn\\s+(up|down)\\s+${en}${AMOUNT}`), (m) => by(tool, m[1].toLowerCase() as 'up' | 'down', m[2])],
  [re(`(increase|raise|decrease|lower|reduce)\\s+${en}${AMOUNT}`), (m) => by(tool, /^(?:increase|raise)$/i.test(m[1]) ? 'up' : 'down', m[2])],
  [re(`(?:(?:mach|mache|dreh|drehe|stell|stelle)\\s+)?${de}${AMOUNT}\\s+(hoch|höher|rauf|runter|herunter|niedriger)`), (m) => by(tool, /^(?:hoch|höher|rauf)$/i.test(m[2]) ? 'up' : 'down', m[1])],
];

const RULES: Rule[] = [
  ...levelRules('windows_volume', VOL, VOL_DE), ...levelRules('windows_brightness', BRI, BRI_DE),
  [re(`(?:make\\s+(?:it|${VOL})\\s+)?(louder|quieter)`), (m) => by('windows_volume', /^louder$/i.test(m[1]) ? 'up' : 'down')],
  [re(`(?:(?:mach|mache)\\s+(?:es\\s+|${VOL_DE}\\s+)?)?(?:(etwas|ein\\s+bisschen|viel)\\s+)?(lauter|leiser)`), (m) => by('windows_volume', /^lauter$/i.test(m[2]) ? 'up' : 'down', m[1])],
  [re(`mute(?:\\s+(?:${VOL}|(?:the\\s+|my\\s+)?(?:pc|computer|speakers?)))?|(?:turn|switch)\\s+(?:off\\s+${VOL}|${VOL}\\s+off)|${VOL}\\s+off`), () => vol('mute')],
  [re(`un-?mute(?:\\s+(?:${VOL}|(?:the\\s+|my\\s+)?(?:pc|computer|speakers?)))?|(?:turn|switch)\\s+(?:on\\s+${VOL}|${VOL}\\s+on)|${VOL}\\s+on`), () => vol('unmute')],
  [re(`stumm(?:schalten)?|(?:schalte?|mache?)\\s+(?:den\\s+(?:ton|pc|computer|rechner)\\s+)?(?:stumm|(?:den\\s+)?ton\\s+aus)|(?:schalte?\\s+)?(?:den\\s+)?ton\\s+aus(?:schalten)?`), () => vol('mute')],
  [re(`(?:schalte?\\s+|mache?\\s+)?(?:den\\s+)?ton\\s+(?:wieder\\s+)?(?:an|ein)(?:schalten)?|stummschaltung\\s+(?:aufheben|aus)`), () => vol('unmute')],
  [re(`(?:what(?:'s|’s|\\s+is)|how\\s+(?:high|loud)\\s+is|(?:show|tell)\\s+me|check|get)\\s+${VOL}(?:\\s+(?:level|at|set\\s+to))?(?:\\s+right)?|wie\\s+(?:hoch|laut)\\s+ist\\s+${VOL_DE}|wie\\s+ist\\s+die\\s+lautstärke`), () => vol('get')],
  [re(`what(?:'s|’s|\\s+is)\\s+${BRI}(?:\\s+(?:level|at|set\\s+to))?|how\\s+bright\\s+is\\s+(?:the|my)\\s+(?:screen|monitor|display)|wie\\s+(?:hoch|hell)\\s+ist\\s+(?:${BRI_DE}|der\\s+bildschirm)`), () => ({ tool: 'windows_brightness', args: { action: 'get' } })],
  [re(`pause\\s+${PLAYING}|${PLAYING}\\s+(?:pausieren|anhalten)|(?:pausiere?|halte?)\\s+${PLAYING}(?:\\s+an)?`), () => key('pause')],
  [re(`(?:resume|unpause)\\s+${PLAYING}|${PLAYING}\\s+(?:fortsetzen|weiterspielen)|spiele?\\s+${PLAYING}\\s+weiter`), () => key('play')],
  [re(`stop\\s+${PLAYING}|stoppe?\\s+${PLAYING}|${PLAYING}\\s+stoppen`), () => key('stop')],
  [re('(?:play\\s+|go\\s+to\\s+)?(?:the\\s+)?next\\s+(?:song|track)|skip\\s+(?:this\\s+|the\\s+)?(?:song|track)|(?:spiele?\\s+)?(?:das\\s+|den\\s+)?nächste[rsn]?\\s+(?:lied|titel|song)|(?:lied|titel|song)\\s+überspringen'), () => key('next')],
  [re('(?:play\\s+|go\\s+to\\s+)?(?:the\\s+)?(?:previous|last)\\s+(?:song|track)|(?:spiele?\\s+)?(?:das\\s+|den\\s+)?(?:vorherige|letzte)[rsn]?\\s+(?:lied|titel|song)'), () => key('previous')],
];

const OPEN = /^(?:(?:open|launch|start|run|öffne|öffnen|starte)\s+(?:up\s+)?(?:the\s+|my\s+|die\s+|den\s+|das\s+)?(.+)|(?:go|navigate)\s+to\s+(.+)|(?:geh|gehe)\s+(?:auf|zu)\s+(.+)|(?:den\s+|die\s+|das\s+)?(.+?)\s+(?:öffnen|starten))$/i;
/** Words that are also a place in Pandesh, a kind of file, or a thing to work on: the model decides what is meant. */
const NOT_ONLY_AN_APP = /^(?:(?:windows|pc|system|pandesh)[ -])?(?:settings|einstellungen|calendar|kalender|e?-?mails?|gmail|inbox|posteingang|tasks?|aufgaben|notes?|notizen|home|work|missions?|bots?|agents?|memory|files?|dateien|documents?|dokumente|downloads?|pictures|bilder|desktop|folder|ordner|chats?|room|workshop|projects?|projekte|academy|browser|it|this|that|es|das|pandesh|app|apps|editor|radar|household|activity|privacy|models?|skills?|history|reminders?|timer|alarm|wecker)$/i;
const SECOND_WISH = /[,;:"“”()\n]|\b(?:and|then|with|to|for|in|on|at|from|about|und|dann|mit|für|auf|von|neue?s?n?|new|private|incognito|as|als|or|oder|not|nicht|when|if|wenn|latest|last|file|datei|folder|ordner|website|page|seite|project|projekt|again|every|jeden)\b/i;
const FILE_NAME = /\.(?:pdf|docx?|xlsx?|pptx?|csv|txt|md|json|ya?ml|xml|html?|js|tsx?|jsx|py|sh|java|cs|cpp|c|h|go|rs|rb|pl|png|jpe?g|gif|webp|svg|mp[34]|mov|wav|zip|rar|7z|log|ini|cfg|toml|sql|ipynb|lnk|exe|msi|bat|cmd|ps1|psd|ai|app)$/i;
const DOMAIN = /^(?:https?:\/\/)?((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24})(\/[\w./~%+-]*)?$/i;
/** Sites whose everyday name has exactly one address. */
const SITES: Record<string, string> = {
  youtube: 'https://www.youtube.com/', google: 'https://www.google.com/', wikipedia: 'https://www.wikipedia.org/', github: 'https://github.com/', reddit: 'https://www.reddit.com/',
  kleinanzeigen: 'https://www.kleinanzeigen.de/', netflix: 'https://www.netflix.com/', twitch: 'https://www.twitch.tv/', linkedin: 'https://www.linkedin.com/', instagram: 'https://www.instagram.com/', facebook: 'https://www.facebook.com/',
};

/** The tools an instant command may run; the engine accepts no other here. */
export type InstantTool = InstantCommand['tool'];

/** An app name is settled before anything runs: exactly that app, else the site of that name, else null (the model decides). */
export async function settleInstantCommand(command: InstantCommand, find: (name: string) => Promise<{ ok: boolean; name?: string; strong?: boolean; reason?: string }> = findAppToOpen as never): Promise<InstantCommand | null> {
  if (command.tool !== 'open_app') return command;
  const app = await find(command.args.name);
  if (app.ok && app.strong) return { tool: 'open_app', args: { name: app.name ?? command.args.name } };
  // A written address ("example.com") is an answer in itself: anything short of exactly that app opens it.
  const address = DOMAIN.test(command.args.name) || (!app.ok && app.reason === 'no program file found');
  return address && command.site ? { tool: 'open_in_my_browser', args: { kind: 'web', url: command.site } } : null;
}

export function parseInstantCommand(message: string): InstantCommand | null {
  const raw = String(message ?? '').normalize('NFC').trim();
  if (!raw || raw.length > 80 || /[\r\n]/.test(raw)) return null;
  const question = /\?\s*$/.test(raw);
  const text = raw.replace(LEAD, '').replace(TAIL, '').replace(/\s+(?:please|bitte|mal)(?=\s)/gi, '').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  for (const [rule, make] of RULES) {
    const m = rule.exec(text);
    if (!m) continue;
    const command = make(m);
    // "Volume up?" asks something; "Can you turn the volume up?" does not, and reading a level is a question anyway.
    if (command && question && command.args && (command.args as { action?: string }).action !== 'get' && !/^(?:(?:hey|hi|ok|okay|hallo)\s+)?(?:(?:pandesh|jarvis)[\s,:!]*)?(?:can|could|would|will|kannst|könntest|würdest)\b/i.test(raw)) return null;
    return command;
  }
  if (question && !/\b(?:can|could|would|will)\s+you\b|\b(?:kannst|könntest|würdest)\s+du\b/i.test(raw)) return null;
  const open = OPEN.exec(text);
  if (!open) return null;
  const what = (open[1] ?? open[2] ?? open[3] ?? open[4] ?? '').trim();
  const domain = DOMAIN.exec(what);
  if (domain && !FILE_NAME.test(what)) {
    const url = /^https?:/i.test(what) ? what : `https://${what}`;
    // "open Paint.NET", "open draw.io": apps are named like addresses too, so the installed ones are asked first.
    if ((open[1] || open[4]) && domain[0] === domain[1]) return { tool: 'open_app', args: { name: what }, site: url };
    return { tool: 'open_in_my_browser', args: { kind: 'web', url } };
  }
  const site = SITES[what.toLowerCase()];
  if (open[2] || open[3]) return site ? { tool: 'open_in_my_browser', args: { kind: 'web', url: site } } : null;
  const name = what.replace(/\s+(?:app|application|programm)$/i, '');
  if (!/^[\p{L}\p{N}][\p{L}\p{N} .+&-]{1,39}$/u.test(name) || name.split(' ').length > 4) return null;
  if (/^(?:file|windows|datei)[ -]?explorer$/i.test(name)) return { tool: 'open_app', args: { name } };
  if (NOT_ONLY_AN_APP.test(name) || SECOND_WISH.test(name) || FILE_NAME.test(name)) return null;
  return { tool: 'open_app', args: { name }, ...(site ? { site } : {}) };
}

/** What the person reads. Tool texts carry advice for the model ("Say ...", "tell the user so"); that part is left out. */
export function instantReply(text: string): string {
  return text.replace(/^NOT DONE(?: \([^)]*\))?: /, 'Not done: ').replace(/^NOT OPENED: /, 'Not opened: ').replace(/\bon the user's screen\b/g, 'on your screen')
    .replace(/\s*(?:Say both:|Say it was|Do not (?:claim|say)|Nothing was opened; tell the user so|I cannot see the page|Pandesh could not check)[^]*$/, '')
    .replace(/^(Asked Windows to open [^]*)$/, '$1 I could not check that its window appeared.').trim();
}
