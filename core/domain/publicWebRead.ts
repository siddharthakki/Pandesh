/**
 * Reading the public web never asks (owner 2026-12-20: "reads never ask"; ledger W2). A search or a public page is opened
 * without a card when the turn runs on a model on this PC. Everything else keeps its card or refusal: local and private
 * addresses, downloads, signing in, forms, booking, sending and paying.
 *
 * One thing still asks. Once a chat has seen something private (a file, mail, the calendar, the screen), a search or an address
 * that is not made only of the person's own words could carry some of it out, for instance because a page told the model to put
 * it in a link. Then the person sees the card with the exact text, as before.
 *
 * A word that stands in a public page or search result of this chat is public: it may go into a further search (30 December 2026: the comparison of three
 * tools from GitHub stopped at a card, because one of them is by "0x464e"). Into an address it may not: that goes to whoever wrote the page.
 *
 * Facts Pandesh remembers are in every prompt and do not count as "seen". So a word about health, money, law, faith or family that
 * the person did not write in this chat asks too, and the public-query check still refuses addresses, numbers and copied text.
 *
 * Limit: a site the person signed in to inside Pandesh's own
 * browser cannot be told from a public one.
 *
 * Pure: the facts come from Core (runtime/turnWebFacts.ts), never from the model or an HTTP caller.
 */
import { resolvePublicWebUrl } from '../runtime/browserHostPolicy';
import { classifyPrivacy } from './operatorPlan';

export const PUBLIC_WEB_CATEGORY = 'public_web_read';
/** Not a stored grant: the owner's decision, built in. PANDESH_ASK_WEB_READS=1 brings the cards back. */
export const PUBLIC_WEB_AUTHORIZATION_ID = 'policy:public-web-read';

export interface PublicWebFacts {
  /** Everything the person wrote in this chat. */
  personText: string;
  /** This chat has seen something private (default deny: only known public tools do not count). */
  privateSeen: boolean;
  /**
   * What this PC's programs said about themselves in this chat (a version, a place): private, but known word for word. So a search may go out unless
   * it holds one of those words, or one that could stand for them (a number, a long string). For an address it counts like anything private.
   */
  heldText?: string;
  /** What public pages and searches of this chat said. */
  publicText?: string;
  /** Names of this PC and its account: they go out without a card only where the person wrote them, in this message or an earlier one of this chat. */
  ownNames?: readonly string[];
}

export type PublicWebVerdict = { covered: true; detail: string } | { covered: false; reason: string };
const no = (reason: string): PublicWebVerdict => ({ covered: false, reason });

const SEARCH_TOOLS: ReadonlySet<string> = new Set(['web_research', 'governed_research']);
const PAGE_TOOLS: ReadonlySet<string> = new Set(['browser_open_site', 'operate_browser_open']);

/** Addresses a browser saves instead of showing. A PDF is a page to read. */
const DOWNLOAD = /\.(?:exe|msi|msix|appx|bat|cmd|ps1|vbs|js|jar|scr|reg|iso|img|dmg|pkg|apk|zip|7z|rar|tar|gz|tgz|xz|bin|docm|xlsm|pptm|torrent)$/i;
/** Words that say nothing about anybody: they may be added to the person's own. */
const FILLER: ReadonlySet<string> = new Set([
  'a', 'an', 'the', 'and', 'or', 'of', 'in', 'on', 'at', 'to', 'for', 'from', 'with', 'by', 'is', 'are', 'what', 'how', 'when', 'where', 'best', 'latest', 'news', 'price', 'prices', 'official', 'website', 'today',
  'der', 'die', 'das', 'und', 'oder', 'in', 'im', 'am', 'zu', 'für', 'von', 'mit', 'ist', 'heute', 'aktuell', 'preis', 'preise',
  'https', 'http', 'www', 'com', 'org', 'net', 'html', 'search', 'q',
  // Shopping, travel and going out: the words every such search needs.
  'de', 'eu', 'uk', 'site', 'online', 'shop', 'buy', 'new', 'used', 'cheap', 'cheapest', 'offer', 'offers', 'deal', 'deals', 'sale', 'under', 'below', 'between', 'compare', 'comparison', 'review', 'reviews', 'euro', 'euros', 'eur', 'usd',
  'angebot', 'angebote', 'günstig', 'billig', 'gebraucht', 'neu', 'kaufen', 'vergleich', 'unter', 'bis', 'über', 'ab', 'oder', 'anzeige', 'anzeigen',
  'status', 'live', 'delay', 'delays', 'delayed', 'departure', 'arrival', 'terminal', 'gate', 'flight', 'flights', 'train', 'trains', 'timetable', 'weather', 'forecast', 'opening', 'hours', 'open', 'near', 'map', 'guide', 'tips', 'restaurant', 'restaurants', 'hotel', 'hotels', 'museum', 'museums', 'tickets',
  'verspätung', 'abflug', 'ankunft', 'flug', 'flüge', 'zug', 'züge', 'fahrplan', 'wetter', 'vorhersage', 'öffnungszeiten', 'karte', 'tipps',
]);

/** Comparing programs, in a search and only there (31 December 2026: "last commit", "maintenance" and "weekly downloads" made the fifth search of such a comparison ask). An address goes to whoever wrote the page, so there these count like any other word. */
const ABOUT_SOFTWARE: ReadonlySet<string> = new Set([
  'github', 'gitlab', 'npm', 'pypi', 'package', 'library', 'tool', 'tools', 'software', 'app', 'program', 'programs', 'project', 'repository', 'repo', 'source', 'free', 'license', 'licence', 'mit', 'apache', 'gpl', 'bsd', 'stars', 'forks', 'issues',
  'commit', 'commits', 'last', 'release', 'releases', 'version', 'versions', 'changelog', 'maintained', 'maintenance', 'active', 'activity', 'abandoned', 'alternative', 'alternatives', 'vs', 'features', 'requirements', 'support', 'supported', 'install', 'installation', 'usage', 'example', 'examples', 'documentation', 'docs', 'readme', 'tutorial',
  'download', 'downloads', 'weekly', 'monthly', 'windows', 'linux', 'macos', 'mac', 'python', 'node', 'nodejs', 'javascript', 'typescript', 'rust', 'java', 'cli', 'gui', 'command', 'line',
  'open', 'audio', 'video', 'videos', 'image', 'images', 'picture', 'pictures', 'photo', 'photos', 'music', 'sound', 'recording', 'recordings', 'file', 'files', 'folder', 'pdf', 'text', 'table', 'spreadsheet', 'format', 'convert', 'converter', 'edit', 'editor', 'cut', 'merge', 'split', 'filter', 'create', 'make', 'date',
  'kostenlos', 'programm', 'programme', 'lizenz', 'anleitung', 'herunterladen', 'installieren', 'wartung',
]);

/** A flight by its number, asked as one: "LH1234 status". It names a public flight. One in a search, and only in a search. */
const FLIGHT = /^(?:[a-z]{2}|[a-z]\d|\d[a-z])\d{1,4}$/;
const ABOUT_A_FLIGHT = /^(?:flight|flights|flug|flüge|departure|arrival|abflug|ankunft|gate|terminal|delay|delayed|verspätung)$/;

/** Subjects where a word the person did not write here may come from what Pandesh remembers about them. */
const SENSITIVE = /^(?:diabet|cancer|krebs|tumou?r|hiv|aids|pregnan|schwanger|depress|anxiety|autis|adhd|diagnos|therap|medicat|medikament|disease|illness|krank|disab|behinder|insulin|salar|gehalt|lohn|debt|schuld|bankrupt|insolven|loan|kredit|lawsuit|klage|court|gericht|divorc|scheidung|custody|sorgerecht|visa|asyl|relig|church|kirche|muslim|christian|jewish|hindu|gay|lesbian|transgender|sexual|union|gewerkschaft)/;

const words = (text: string): string[] => text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** Whether a text holds a name, however it is joined: "Kitchen-PC", "kitchen pc" and "kitchenpc" are one. */
export function holdsName(text: string, name: string): boolean {
  const parts = words(name); const joined = parts.join(''); if (!joined) return false;
  const all = words(text); if (all.includes(joined)) return true;
  return parts.length > 1 && all.some((_w, i) => parts.every((p, k) => all[i + k] === p));
}

/** The words of `text` the person did not write (fillers and this year aside). */
export function wordsNotThePersons(text: string, personText: string, year = new Date().getFullYear()): string[] {
  const own = new Set(words(personText));
  return [...new Set(words(text))].filter((w) => !own.has(w) && !FILLER.has(w) && w !== String(year));
}

/** Whether every word of `text` was written by the person (fillers and this year aside). */
export function onlyPersonsWords(text: string, personText: string, year?: number): boolean {
  return wordsNotThePersons(text, personText, year).length === 0;
}

/** The words of a search that need the person once something private was seen: theirs, fillers, words about software, the two years before this one and one flight number do not. */
export function searchWordsThatAsk(query: string, personText: string, publicText = '', year = new Date().getFullYear()): string[] {
  const known = publicText ? new Set(words(publicText)) : null;
  const added = wordsNotThePersons(query, personText, year).filter((w) => !known?.has(w) && !ABOUT_SOFTWARE.has(w) && w !== String(year - 1) && w !== String(year - 2));
  return added.length === 1 && FLIGHT.test(added[0]) && words(query).some((w) => ABOUT_A_FLIGHT.test(w)) ? [] : added;
}

function decoded(text: string): string {
  try { return decodeURIComponent(text.replace(/\+/g, ' ')); } catch { return text; }
}

/** A public web page by its address alone (the browser checks the real IP again); null when it is, else why not. */
export function notAPublicPage(raw: string): string | null {
  const target = resolvePublicWebUrl(raw);
  if (!target.ok) return target.reason;
  if (/^[\d.]+$|:|\.(?:lan|home|test|box|arpa)$/i.test(target.host)) return 'it is not a public website';
  if (DOWNLOAD.test(decoded(new URL(target.url).pathname))) return 'the address is a file to download';
  return null;
}

/** Whether this exact call only reads the public web and needs no card. */
export function publicWebVerdict(toolName: string, args: Record<string, unknown>, facts: PublicWebFacts): PublicWebVerdict {
  if (args.alwaysAsk === true) return no('this action always asks');
  if (args.privacySecondOpinion) return no('the search may contain private information');
  let text: string;
  let detail: string;
  const query = String(args.query ?? '').trim();
  const reachPage = toolName === 'agent_reach' && /^https?:\/\//i.test(query);
  if (SEARCH_TOOLS.has(toolName) || (toolName === 'agent_reach' && !reachPage)) {
    if (!query) return no('there is no query');
    text = query;
    detail = 'a public web search';
  } else if (PAGE_TOOLS.has(toolName) || reachPage) {
    const raw = (reachPage ? query : String(args.url ?? '')).trim();
    const refused = notAPublicPage(raw);
    if (refused) return no(refused);
    const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`);
    text = decoded(`${url.hostname} ${url.pathname} ${url.search} ${url.hash}`);
    detail = `reading ${url.hostname}`;
  } else return no(`${toolName} is not a public web read`);
  const privacy = classifyPrivacy(text, 'public_research');
  if (privacy.privacy !== 'public') return no(`it may contain private information (${privacy.reasons.join(', ')})`);
  const own = new Set(words(facts.personText));
  const added = words(text).find((w) => SENSITIVE.test(w) && !own.has(w));
  if (added) return no(`"${added}" is a private subject you did not mention in this chat`);
  if (facts.ownNames?.some((n) => holdsName(text, n) && !holdsName(facts.personText, n))) return no('it holds the name of this PC or its account');
  if (facts.privateSeen && (detail === 'a public web search' ? searchWordsThatAsk(text, facts.personText, facts.publicText) : wordsNotThePersons(text, facts.personText)).length) return no('this chat has seen private information, and the text that would go out is not only your own words');
  if (facts.heldText) {
    const held = new Set(words(facts.heldText));
    const out = detail === 'a public web search' ? searchWordsThatAsk(text, facts.personText, facts.publicText).filter((w) => held.has(w) || /\p{N}/u.test(w) || w.length > 24) : wordsNotThePersons(text, facts.personText);
    if (out.length) return no('the text that would go out holds something this PC said, or an address that is not only your own words');
  }
  return { covered: true, detail };
}

/**
 * Steps in Pandesh's browser tab that ask although routine steps do not. The site was opened without a card, so nobody has
 * agreed to saving a file from it, or to typing or addressing something private there.
 */
export function webStepsNeedPerson(toolName: string, args: Record<string, unknown>, facts: PublicWebFacts): boolean {
  if (toolName !== 'operate_browser_act' || !Array.isArray(args.steps)) return false;
  return (args.steps as Array<Record<string, unknown> | null>).some((s) => {
    const action = String(s?.action ?? '').toLowerCase();
    if (action === 'download') return true;
    const out = action === 'type' ? String(s?.text ?? '') : action === 'navigate' ? decoded(String(s?.url ?? '')) : '';
    return Boolean(out) && (facts.privateSeen || Boolean(facts.heldText)) && !onlyPersonsWords(out, facts.personText);
  });
}
