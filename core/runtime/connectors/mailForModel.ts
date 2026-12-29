/**
 * What the model reads of a mail search or a mail thread: the text a person would read, once.
 *
 * Until Build 403 every message of a thread was handed over twice, as plain text and as up to 20,000 characters of web code. In real use more than
 * four fifths of a thread was code, reading it took seconds in every later step, and a mail without a plain part lost its end behind its style sheet.
 * Core's own readers (payments, obligations, drafts) keep the full result; only the model's copy is made here.
 */
const UNSEEN = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2064\u206a-\u206f\ufeff\uffa0]/g;
const NAMED: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", euro: '\u20ac', pound: '\u00a3', copy: '\u00a9', reg: '\u00ae', trade: '\u2122', hellip: '\u2026', ndash: '\u2013', mdash: '\u2014', lsquo: '\u2018', rsquo: '\u2019', ldquo: '\u201c', rdquo: '\u201d', bdquo: '\u201e', laquo: '\u00ab', raquo: '\u00bb', bull: '\u2022', middot: '\u00b7', deg: '\u00b0', rarr: '\u2192', auml: '\u00e4', ouml: '\u00f6', uuml: '\u00fc', Auml: '\u00c4', Ouml: '\u00d6', Uuml: '\u00dc', szlig: '\u00df', eacute: '\u00e9', egrave: '\u00e8', agrave: '\u00e0', ccedil: '\u00e7', atilde: '\u00e3', ntilde: '\u00f1', zwnj: '', zwj: '', shy: '', ensp: ' ', emsp: ' ', thinsp: ' ' };
const decoded = (text: string): string => text.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]{2,8}));/gi, (all, dec: string | undefined, hex: string | undefined, name: string | undefined) => {
  if (name) return NAMED[name] ?? NAMED[name.toLowerCase()] ?? all;
  const code = dec ? Number(dec) : parseInt(hex!, 16);
  return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '';
});
const tidy = (text: string): string => text.replace(/\r\n?/g, '\n').replace(UNSEEN, '').replace(/[ \t\u00a0\u2000-\u200a\u202f\u3000]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

const tidyLines = (text: string): string => tidy(text).replace(/\n+/g, '\n');

const MAX_WEB_CODE = 600_000;
/** The words of a mail written as a web page, without style sheets, scripts, comments and tags. */
export function webMailText(html: string): string {
  const seen = withoutBlocks(html.slice(0, MAX_WEB_CODE));
  return tidyLines(decoded(seen.replace(/\s+/g, ' ').replace(/<(?:br|\/p|\/tr|\/div|\/li|\/h[1-6]|\/table|hr)\b[^<>]*>/gi, '\n').replace(/<li\b[^<>]*>/gi, '\n- ').replace(/<\/?[a-z!][^<>]*>/gi, ' ')));
}
/** One pass from block to block: a mail with thousands of open comments must not cost a search to its end for each. */
function withoutBlocks(html: string): string {
  const open = /<!--|<(style|script|head|title)\b/gi; let out = ''; let at = 0;
  for (let m = open.exec(html); m; m = open.exec(html)) {
    const end = m[1] ? new RegExp(`</${m[1]}\\s*>`, 'gi') : /-->/g; end.lastIndex = open.lastIndex;
    const close = end.exec(html); if (!close) { if (m[1]?.toLowerCase() !== 'head') { out += html.slice(at, m.index); at = html.length; } break; }
    out += html.slice(at, m.index) + ' '; at = end.lastIndex; open.lastIndex = at;
  }
  return out + html.slice(at);
}

const MAX_LINK = 400;
/** The links of a web mail by the words they carry: the plain words alone lose "Check in online". */
export function webMailLinks(html: string): Array<{ text: string; url: string }> {
  const out: Array<{ text: string; url: string }> = []; const have = new Set<string>();
  for (const m of html.slice(0, MAX_WEB_CODE).matchAll(/<a\b[^<>]{0,3000}?\bhref\s*=\s*["']?(https?:[^"'\s<>]{4,2000})[^<>]{0,2000}>([\s\S]{0,600}?)<\/a>/gi)) {
    const url = decoded(m[1]); const text = webMailText(m[2]).replace(/\s+/g, ' ').slice(0, 80);
    if (!text || url.length > MAX_LINK || have.has(url)) continue;
    have.add(url); out.push({ text, url }); if (out.length >= 12) break;
  }
  return out;
}
const shortLinks = (text: string): string => text.replace(/https?:\/\/[^\s<>"')\]]+/g, (url) => (url.length > MAX_LINK ? `${/^https?:\/\/[^/]+/.exec(url)![0]}/... (a link of ${url.length} characters, only in the mail itself)` : url));

type Json = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
/** Lines that repeat an earlier message of the same thread, which stands in the result already. */
function withoutQuotes(text: string): string {
  const lines = text.split('\n'); let end = lines.length;
  while (end > 0 && (/^\s*>/.test(lines[end - 1]) || !lines[end - 1].trim())) end -= 1;
  if (lines.length - end < 4) return text;
  while (end > 0 && /(?:\bwrote|\bschrieb\b.*)\s*:\s*$|^\s*(?:On|Am)\b.{0,200}$/.test(lines[end - 1])) end -= 1;
  return `${lines.slice(0, end).join('\n').trimEnd()}\n[the quoted earlier messages are left out here]`;
}

function threadMessage(m: Json, first: boolean): Json {
  const { bodyText, bodyHtml, bodyTextTruncated, bodyHtmlTruncated, htmlText, htmlTextTruncated, htmlLinks, snippet, date, receivedAt, threadId, hasAttachments, attachments, cc, ...rest } = m;
  void threadId; void hasAttachments; void bodyHtmlTruncated;
  const plain = tidy(str(bodyText)); const web = str(htmlText) || webMailText(str(bodyHtml));
  // Some plain parts only say "open this mail in a browser".
  const useWeb = web.length > 0 && (plain.length < 40 || (plain.length < 600 && plain.length < web.length * 0.4));
  const text = shortLinks(useWeb ? web : plain); const links = useWeb ? (Array.isArray(htmlLinks) ? htmlLinks : webMailLinks(str(bodyHtml))) : [];
  return {
    ...rest, ...(str(cc) ? { cc } : {}), ...(m.receivedLocal ? {} : { date, receivedAt }),
    text: (first ? text : withoutQuotes(text)) || decoded(tidy(str(snippet))),
    ...((useWeb ? htmlTextTruncated : bodyTextTruncated) ? { textTruncated: true } : {}),
    ...(links.length ? { links } : {}), ...(Array.isArray(attachments) && attachments.length ? { attachments } : {}),
  };
}

function searchResult(m: Json): Json {
  const { threadId, date, receivedAt, snippet, labels, ...rest } = m;
  return {
    ...rest, ...(threadId && threadId !== m.id ? { threadId } : {}), ...(m.receivedLocal ? {} : { date, receivedAt }), snippet: tidy(decoded(str(snippet))),
    ...(Array.isArray(labels) ? { labels: labels.filter((l) => !/^Label_/.test(String(l))) } : {}),
  };
}

/** The result of gmail_search or gmail_read_thread as the model gets it. Anything else comes back as it was. */
export function mailForModel(output: string): string {
  let data: Json; try { data = JSON.parse(output) as Json; } catch { return output; }
  if (!data || typeof data !== 'object') return output;
  const list = (v: unknown): v is Json[] => Array.isArray(v) && v.every((m) => m && typeof m === 'object');
  if (list(data.messages)) data = { ...data, messages: data.messages.map((m, i) => threadMessage(m, i === 0)) };
  else if (list(data.results)) data = { ...data, results: data.results.map(searchResult) };
  else return output;
  return JSON.stringify(data);
}
