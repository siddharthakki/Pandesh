/**
 * open_in_my_browser: pure URL building for "show this email / file / event to the owner" in the owner's OWN default browser
 * (where he is signed in), never Pandesh's isolated automation browser. No I/O here, so it is testable without spawning anything.
 */
export type OpenInMyBrowserKind = 'gmail' | 'drive' | 'calendar' | 'url';

export const OWNER_BROWSER_HOSTS: ReadonlySet<string> = new Set(['mail.google.com', 'drive.google.com', 'docs.google.com', 'calendar.google.com']);

export type OpenInMyBrowserResult = { ok: true; url: string; label: string } | { ok: false; error: string };

const ASK_ACCOUNT = 'Ask the owner which Google account this item belongs to; do not guess an account.';

function pickAccount(account: unknown, connected: readonly string[]): { ok: true; email: string } | { ok: false; error: string } {
  const wanted = typeof account === 'string' ? account.trim().toLowerCase() : '';
  if (!wanted) return { ok: false, error: `NOT OPENED: no account was given. ${ASK_ACCOUNT}` };
  const matches = connected.filter((e) => e.trim().toLowerCase() === wanted);
  if (matches.length !== 1) {
    const list = connected.length ? ` Connected accounts: ${connected.join(', ')}.` : '';
    return { ok: false, error: `NOT OPENED: "${wanted}" is ${matches.length ? 'ambiguous' : 'not one of the connected Google accounts'}.${list} ${ASK_ACCOUNT}` };
  }
  return { ok: true, email: matches[0].trim() };
}

/** Parse an https link on an allowed Google host with no credentials; otherwise null. */
function parseGoogleLink(raw: unknown): URL | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
  if (!OWNER_BROWSER_HOSTS.has(u.hostname.toLowerCase())) return null;
  return u;
}

export function buildOpenInMyBrowserUrl(
  args: { kind?: unknown; account?: unknown; messageId?: unknown; url?: unknown },
  connectedAccounts: readonly string[],
): OpenInMyBrowserResult {
  const kind = String(args.kind ?? '');
  if (!['gmail', 'drive', 'calendar', 'url'].includes(kind)) return { ok: false, error: 'NOT OPENED: kind must be gmail, drive, calendar or url.' };
  const acct = pickAccount(args.account, connectedAccounts);
  if (!acct.ok) return acct;
  const email = acct.email;
  if (kind === 'gmail') {
    const id = typeof args.messageId === 'string' ? args.messageId.trim() : '';
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(id)) return { ok: false, error: 'NOT OPENED: gmail needs the messageId from gmail_search.' };
    return { ok: true, url: `https://mail.google.com/mail/u/${encodeURIComponent(email)}/#all/${id}`, label: `the email in ${email}` };
  }
  const link = parseGoogleLink(args.url);
  if (!link) return { ok: false, error: 'NOT OPENED: url must be an https link on mail.google.com, drive.google.com, docs.google.com or calendar.google.com, without credentials.' };
  if (kind === 'drive' && link.hostname !== 'drive.google.com' && link.hostname !== 'docs.google.com') return { ok: false, error: 'NOT OPENED: a drive link must be on drive.google.com or docs.google.com.' };
  if (kind === 'calendar' && link.hostname !== 'calendar.google.com') return { ok: false, error: 'NOT OPENED: a calendar link must be on calendar.google.com.' };
  link.searchParams.set('authuser', email);
  return { ok: true, url: link.toString(), label: `the ${kind === 'url' ? 'Google page' : kind === 'drive' ? 'file' : 'event'} for ${email}` };
}
