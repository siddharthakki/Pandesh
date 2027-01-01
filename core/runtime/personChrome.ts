/**
 * The person's own Chrome, used the way they use it: their profile, signed in where they are (owner, 1 January 2027: "Pandesh should be able to use
 * my default Chrome always, not Edge or headless, and complain"). Until then a page was worked on in a second Chrome with an empty profile: Google asked
 * it to prove it was no robot, and the answer called it "your actual Chrome".
 *
 * Chrome lets a program in only when the person ticked "Allow remote debugging" (chrome://inspect/#remote-debugging) and said Allow in its own question,
 * once for each time Pandesh or Chrome starts. Pandesh never answers that question and never changes the setting. It opens tabs of its own, behind the one
 * in front, and uses only those. Cookies and passwords are never read.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { OwnChrome } from './ownChrome';

export const ALLOW_IN_CHROME = 'chrome://inspect/#remote-debugging';
export type PersonChromeReady = { ok: true } | { ok: false; why: string };
/** What the operator needs of it; a pretend one in tests. */
export interface PersonBrowser { call: OwnChrome['call']; openTab: OwnChrome['openTab']; closeTab: OwnChrome['closeTab']; ready(signal?: AbortSignal): Promise<PersonChromeReady> }

/** The folder of the person's Chrome profile. None for a test instance (it names a profile of its own) and where the person switched it off. */
export function personChromeDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | null {
  const named = env.PANDESH_PERSON_CHROME_DIR?.trim();
  if (named) return named === 'off' || !path.isAbsolute(named) ? null : named;
  if (platform !== 'win32' || env.PANDESH_OPERATOR_CHROME_PROFILE?.trim() || !env.LOCALAPPDATA) return null;
  const dir = path.join(env.LOCALAPPDATA, 'Google', 'Chrome', 'User Data');
  return fs.existsSync(dir) ? dir : null;
}

/** Whether the person ticked Chrome's own switch. */
export function letsProgramsIn(dir: string): boolean {
  try { return (JSON.parse(fs.readFileSync(path.join(dir, 'Local State'), 'utf8')) as { devtools?: { remote_debugging?: { 'user-enabled'?: unknown } } }).devtools?.remote_debugging?.['user-enabled'] === true; } catch { return false; }
}

export class PersonChrome implements PersonBrowser {
  readonly chrome: OwnChrome;
  constructor(private readonly dir: string, private readonly start: () => void, noAnswer: (what: string, ms: number) => Error, private readonly waitMs = 20_000) { this.chrome = new OwnChrome(() => dir, noAnswer, true); }
  call: OwnChrome['call'] = (...a) => this.chrome.call(...a);
  openTab: OwnChrome['openTab'] = (url) => this.chrome.openTab(url);
  closeTab: OwnChrome['closeTab'] = (tab) => this.chrome.closeTab(tab);

  async ready(signal?: AbortSignal): Promise<PersonChromeReady> {
    if (!letsProgramsIn(this.dir)) return { ok: false, why: `the user's Chrome does not let programs in yet. Once: open ${ALLOW_IN_CHROME} in Chrome, tick "Allow remote debugging for this browser instance", and say Allow when Chrome asks` };
    let now = await this.chrome.connect(this.waitMs, signal);
    if (now === 'closed') {
      this.start();
      for (let i = 0; i < 30 && now === 'closed' && !signal?.aborted; i++) { await new Promise((r) => setTimeout(r, 400)); now = await this.chrome.connect(this.waitMs, signal); }
    }
    if (now === 'ready') return { ok: true };
    return { ok: false, why: now === 'asking' ? 'Chrome on this PC is asking "Allow remote debugging?" and nobody has answered yet. After a click on Allow, Pandesh works in the user\'s own Chrome until Chrome or Pandesh is started again'
      : now === 'refused' ? 'Chrome asked "Allow remote debugging?" and the answer was no. Pandesh asks again in an hour, or after Chrome was started again' : 'the user\'s Chrome could not be started' };
  }
}

/** Sites and pages that show something about the person once they are signed in. What is read there is private: a later web search does not carry it out unasked. */
const THEIR_SITES = /^(?:mail|drive|docs|sheets|slides|calendar|contacts|photos|keep|tasks|myaccount|accounts|chat|meet|messages|one)\.google\.|^(?:outlook|mail|onedrive|teams)\.|(?:^|\.)(?:web\.whatsapp\.com|web\.telegram\.org|messenger\.com|icloud\.com|notion\.so|slack\.com|chatgpt\.com|claude\.ai|gemini\.google\.com|paypal\.com|n26\.com|wise\.com|revolut\.com)$|(?:bank|banking|sparkasse|elster)/i;
const THEIR_PAGES = /\/(?:account|accounts|konto|mein-?\w*|my-?\w*|me|profile|profil|settings|einstellungen|orders?|bestellungen|inbox|messages|nachrichten|notifications|billing|invoices?|rechnungen|dashboard|wishlist|merkliste)(?:[/?#.]|$)/i;
const SIGNED_IN = /^(?:sign ?out|log ?out|log ?off|abmelden|ausloggen)$/i;
export function showsThePerson(url: string, names: readonly string[] = []): boolean {
  let u: URL; try { u = new URL(url); } catch { return true; }
  return THEIR_SITES.test(u.hostname.replace(/^www\./, '')) || THEIR_PAGES.test(u.pathname) || names.some((n) => SIGNED_IN.test(n.trim()));
}
/** Stands in every reading of such a page. */
export const THEIR_PAGE = "[a page of the user's own account: private]";

/** In a browser where the person is signed in, a button like these changes their account or speaks for them, so it asks first. */
export const SPEAKS_FOR_THEM = /(?<!\p{L})(?:like|dislike|follow|unfollow|connect|join|leave|comment|repost|retweet|vote|rate|write a review|apply (?:now|for)|book|reserve|enrol?l|save changes|add to (?:cart|basket|bag)|block|report|archive|mute|enable|disable|turn o(?:n|ff)|reset|revoke|invite|donate|subscribe|unsubscribe|gefällt mir|folgen|entfolgen|beitreten|abonnieren|deabonnieren|kommentieren|bewerten|bewerben|buchen|reservieren|speichern|in den (?:warenkorb|einkaufswagen)|blockieren|melden|archivieren|aktivieren|deaktivieren|zurücksetzen|widerrufen|einladen|spenden|kündigen)(?!\p{L})/iu;

/** A search engine that answered with a question for a human instead of results. Pandesh does not answer it: it searches elsewhere. */
export function asksForAHuman(url: string, text: string): boolean {
  let u: URL; try { u = new URL(url); } catch { return false; }
  if (/(?:^|\.)google\.[a-z.]+$/i.test(u.hostname) && u.pathname.startsWith('/sorry')) return true;
  return text.length < 6000 && /unusual traffic from your|ungewöhnlichen datenverkehr|verify (?:that )?you(?:'| a)re (?:a )?human|i'?m not a robot|ich bin kein roboter|complete the (?:following )?challenge|select all squares/i.test(text);
}
