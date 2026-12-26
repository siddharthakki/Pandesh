/**
 * Build 291: written text → what a person would say. Runs before a reply is cut into spoken pieces (speechChunks), so
 * every engine hears the same clean words. Owner's spec 2026-12-06: no Markdown, URLs or code read aloud; numbers,
 * currencies, dates and abbreviations spoken properly; names pronounced right. Pure and deterministic (tested).
 *
 * It only changes how things are said, never what is said: amounts, dates and names keep their value.
 */

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/**
 * Words the engines say wrong, respelled the way they should sound. Each one was checked against Kokoro's phonemizer on
 * 2026-12-06 (Pandesh, Ollama, JSON, Gmail, Bengaluru, Priyanka, Diwali were already right and are not listed). Add a
 * line here when the owner hears a name said wrong.
 */
export const PRONUNCIATION: Array<[RegExp, string]> = [
  [/\bIyer\b/g, 'Eyer'],
  [/\bpuja\b/gi, 'pooja'],
  [/\bgulab\b/gi, 'goolaab'],
  [/\bjamun\b/gi, 'jaamun'],
  [/\bWürzburg\b/g, 'Wurtsburg'],
  [/\bvs\.?(?=\s)/gi, 'versus'],
];

const ABBREVIATIONS: Array<[RegExp, string]> = [
  [/\be\.g\.,?/gi, 'for example,'],
  [/\bi\.e\.,?/gi, 'that is,'],
  [/\betc\.(?=\s+[a-z])/g, 'et cetera'],
  [/\betc\./g, 'et cetera.'],
  [/\bapprox\.(?=\s)/gi, 'approximately'],
  [/\bMr\.(?=\s)/g, 'Mister'],
  [/\bMrs\.(?=\s)/g, 'Missus'],
  [/\bDr\.(?=\s)/g, 'Doctor'],
  [/\bSt\.(?=\s+[A-Z])/g, 'Saint'],
  [/\bNo\.(?=\s*\d)/g, 'number'],
];

const CURRENCY: Record<string, [string, string, string, string]> = {
  // symbol: [one, many, cent one, cent many]
  '€': ['euro', 'euros', 'cent', 'cents'],
  '$': ['dollar', 'dollars', 'cent', 'cents'],
  '£': ['pound', 'pounds', 'penny', 'pence'],
  '₹': ['rupee', 'rupees', 'paisa', 'paise'],
};
const CODE_TO_SYMBOL: Record<string, string> = { EUR: '€', USD: '$', GBP: '£', INR: '₹', Rs: '₹', 'Rs.': '₹' };

function money(symbol: string, whole: string, frac: string | undefined, scale: string | undefined): string {
  const names = CURRENCY[symbol];
  const n = whole.replace(/,/g, '');
  if (scale) return `${n}${frac ? `.${frac}` : ''} ${scale} ${names[1]}`;
  const unit = n === '1' ? names[0] : names[1];
  const cents = frac ? frac.padEnd(2, '0').slice(0, 2) : '';
  if (!cents || cents === '00') return `${n} ${unit}`;
  const c = String(Number(cents));
  return `${n} ${unit} ${c} ${c === '1' ? names[2] : names[3]}`;
}

function ordinal(n: number): string {
  const s = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th';
  return `${n}${s}`;
}

/** A run of ten or more letters and digits mixed, or of nine or more digits after a word and a slash: a code, not a word or a date. */
function longCode(word: string): boolean {
  if (/^\d{4}-\d{2}-\d{2}/.test(word)) return false;
  return word.replace(/\.\w+$/, '').split(/[/_-]/).some((p) => /^\d{9,}$/.test(p) || (p.length >= 10 && (p.match(/\d/g) ?? []).length >= 3 && /[A-Za-z]/.test(p)));
}

/** Strips what is written but never said: code, links, Markdown, tables, emoji. */
export function stripForSpeech(text: string): string {
  return String(text ?? '')
    .replace(/<\|?\/?(channel|message|start|end|think|thought)\|?>?/gi, ' ')
    .replace(/```[\s\S]*?```/g, ' (code block) ')
    .replace(/`([^`\n]{1,40})`/g, '$1')
    .replace(/`[^`\n]*`/g, ' (code) ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\((?:[^()]|\([^)]*\))*\)/g, '$1')
    .replace(/<?https?:\/\/[^\s)>\]]+>?/gi, (url) => {
      try { return ` ${new URL(url.replace(/[<>]/g, '')).hostname.replace(/^www\./, '')} `; } catch { return ' the link '; }
    })
    .replace(/\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g, (m) => m.replace('@', ' at ').replace(/\./g, ' dot '))
    // "ticket-8f3a91c2d4e5.pdf", "anzeige/3607205610", "#4f1c9a7be2": nobody says these; the text shows them.
    .replace(/(?<![\w€$£₹.,+-])#?(?=[\w/-]*\d[\w/-]*\d[\w/-]*\d)(?=[\w/-]*[A-Za-z_])[\w-]+(?:[/_-][\w-]+)*(?:\.[A-Za-z]\w{1,4}\b)?/g, (m) => (longCode(m) ? ' ' : m))
    .replace(/(?:[A-Za-z]:\\|\\\\)[^\s,;)]*[^\s,;).]/g, (p) => ` ${p.split(/[\\/]/).filter(Boolean).pop() ?? 'the folder'} `)
    .replace(/^\s{0,3}#{1,6}\s+(.*)$/gm, '$1.')
    .replace(/^\s*[-*+•]\s+/gm, '')
    .replace(/^\s*(\d+)[.)]\s+/gm, '$1. ')
    .replace(/\*\*|__|~~/g, '')
    .replace(/(^|\s)[*_](\S[^*_\n]*\S|\S)[*_](?=\s|[.,!?;:]|$)/g, '$1$2')
    .replace(/[─-╿]+/g, ' ')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F000}-\u{1F2FF}\u{FE0F}\u{200D}]/gu, '')
    .replace(/[|>#]/g, ' ');
}

/** Numbers, money, dates, times and abbreviations as they are spoken. */
export function normalizeForSpeech(text: string): string {
  let s = text;
  for (const [re, to] of ABBREVIATIONS) s = s.replace(re, to);
  // Currency codes before amounts: "EUR 12.50", "Rs. 500", "INR 1,200".
  s = s.replace(/\b(EUR|USD|GBP|INR|Rs\.?)\s?(\d)/g, (_m, code: string, d: string) => `${CODE_TO_SYMBOL[code] ?? code}${d}`);
  // "€12.50", "$1,200", "₹5 lakh", "$3.5 million", "12,50 €" is left to the engine.
  s = s.replace(/([€$£₹])\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?(?:\s?(thousand|million|billion|trillion|lakh|crore|k|m|bn)\b)?/gi,
    (_m, sym: string, whole: string, frac: string | undefined, scale: string | undefined) => {
      const sc = scale ? ({ k: 'thousand', m: 'million', bn: 'billion' } as Record<string, string>)[scale.toLowerCase()] ?? scale.toLowerCase() : undefined;
      return money(sym, whole, frac, sc);
    });
  // "12.50 EUR"
  s = s.replace(/(\d+(?:\.\d+)?)\s?(EUR|USD|GBP|INR)\b/g, (_m, n: string, code: string) => {
    const [w, f] = n.split('.');
    return money(CODE_TO_SYMBOL[code], w, f, undefined);
  });
  // ISO dates and times: 2026-12-06 → 6 December 2026; 2026-12-06T14:30 → 6 December 2026 at 14:30.
  s = s.replace(/\b(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?\b/g,
    (m, y: string, mo: string, d: string, hh?: string, mm?: string) => {
      const month = MONTHS[Number(mo) - 1];
      if (!month || Number(d) < 1 || Number(d) > 31) return m;
      return `${Number(d)} ${month} ${y}${hh ? ` at ${hh}:${mm}` : ''}`;
    });
  // "15 Jan" / "Jan 15" month abbreviations.
  s = s.replace(/\b(Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\.?(?=\s+\d{1,2}\b|\s+\d{4}\b)/g, (m) => MONTHS.find((x) => x.startsWith(m.replace('.', '').slice(0, 3))) ?? m);
  s = s.replace(/(\b\d{1,2}\s+)(Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\.?\b/g, (_m, d: string, mon: string) => `${d}${MONTHS.find((x) => x.startsWith(mon.slice(0, 3)))}`);
  // Ordinal dates written "the 15th" stay; "Dec 6" → "December 6th"? Engines read "December 6" fine.
  // Percent and ranges.
  s = s.replace(/(\d)\s?%/g, '$1 percent');
  s = s.replace(/(\d)\s?(?:–|—|-)\s?(\d)(?!\d*-\d)/g, (m, a: string, b: string, offset: number, all: string) => {
    // Leave phone numbers, ids and dates (several dashes) alone.
    const around = all.slice(Math.max(0, offset - 6), offset + m.length + 6);
    return /\d-\d+-\d/.test(around) ? m : `${a} to ${b}`;
  });
  // Thousands separators: 1,234,567 → 1234567 (engines read the plain number naturally).
  s = s.replace(/\b\d{1,3}(?:,\d{3})+\b/g, (m) => m.replace(/,/g, ''));
  // Units.
  s = s.replace(/(\d)\s?(GB|MB|KB|TB)\b/g, (_m, d: string, u: string) => `${d} ${({ GB: 'gigabytes', MB: 'megabytes', KB: 'kilobytes', TB: 'terabytes' } as Record<string, string>)[u]}`);
  s = s.replace(/(\d)\s?(ms)\b/g, '$1 milliseconds');
  s = s.replace(/(\d)\s?(km|kg)\b/g, (_m, d: string, u: string) => `${d} ${u === 'km' ? 'kilometres' : 'kilograms'}`);
  s = s.replace(/(\d)\s?°C\b/g, '$1 degrees');
  // 1st, 2nd stay; "x" between numbers: "1920x1080" → "1920 by 1080".
  s = s.replace(/(\d)\s?[x×]\s?(\d)/g, '$1 by $2');
  s = s.replace(/\s&\s/g, ' and ');
  s = s.replace(/\s\/\s/g, ' or ');
  for (const [re, to] of PRONUNCIATION) s = s.replace(re, to);
  return s;
}

/** The full step: strip, normalise, tidy spacing. */
export function forSpeech(text: string): string {
  return normalizeForSpeech(stripForSpeech(text))
    .replace(/\s+([.,!?;:])/g, '$1')
    .replace(/([.!?])\1+/g, '$1')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

export { ordinal };
