/**
 * "I have emailed the PDF to Anna" with nothing sent is the worst false "done": somebody waits for an answer that cannot come. A sentence that
 * says something left this PC (sent, posted, uploaded, submitted, booked, ordered, paid, printed, somebody called or invited), in the first
 * person or passive, English or German, stands only on its own proof: a tool whose own check says so (`CallVerification.left`). There is no list
 * of tool names. A draft is not a sent mail, a filled form is not a submitted one, a copy in a synced folder is not an upload: none of them
 * carries that mark. Pure: it reads the reply and the facts, and runs nothing.
 */
import type { CoreDatabase } from '../db/connection';

/** Where something went, as the tool that sent it found out for itself. 'web': the page after the click shows what was sent. */
export type LeftThisPc = 'email' | 'phone' | 'post' | 'web' | 'invite' | 'print';
export interface OutwardFacts {
  proved: readonly LeftThisPc[];
  /** A step that acts outside this PC ran and nothing shows how it ended: neither "sent" nor "not sent" would be true. */
  attempted: boolean;
  /** False: nothing in the request is about sending anything. A sentence without proof is then left out; "I have not sent it" would answer a question nobody asked. */
  asked?: boolean;
  /** The request only asked to be told something and that was looked up: "the bill is paid" is then what a mail says. */
  onlyRead: boolean;
  /** The commands that ran in this turn: "node week.js buy lemon 9" is a purchase in that program, and saying so claims nothing outside. */
  commands?: readonly string[];
  /** The request, when the reply is a text the person ordered: "... saying that I have sent the documents". */
  textAsked?: string;
}
type Act = 'send' | 'share' | 'upload' | 'submit' | 'book' | 'order' | 'pay' | 'call' | 'print' | 'invite' | 'post';

const PROOF: Readonly<Record<Act, readonly LeftThisPc[]>> = {
  send: ['email', 'phone', 'post', 'web'], share: ['email', 'phone', 'post', 'web'], upload: ['web'], submit: ['web'], book: ['web'], order: ['web'], post: ['post', 'web'], print: ['print'], invite: ['invite', 'email'],
  // Nothing Pandesh has can prove these: a page shows what was typed, not that money moved.
  pay: [], call: [],
};
const EN: Readonly<Record<Act, string>> = {
  send: 'sent|e-?mailed|mailed|forwarded|replied|messaged|texted|dispatched|delivered', share: 'shared', upload: 'uploaded', submit: 'submitted|handed\\s+in|turned\\s+in', book: 'booked|reserved', order: 'ordered|purchased|bought|placed',
  pay: 'paid|transferred|wired', call: 'called|phoned|rung', print: 'printed', invite: 'invited', post: 'posted|published|tweeted',
};
const DE: Readonly<Record<Act, string>> = {
  send: 'gesendet|abgesendet|versendet|zugesendet|geschickt|verschickt|zugeschickt|weitergeleitet|geantwortet|beantwortet|gemailt|gesimst|zugestellt', share: 'geteilt|freigegeben', upload: 'hochgeladen', submit: 'abgeschickt|eingereicht|abgegeben',
  book: 'gebucht|reserviert', order: 'bestellt|gekauft', pay: 'bezahlt|überwiesen|beglichen', call: 'angerufen|telefoniert', print: 'gedruckt|ausgedruckt', invite: 'eingeladen', post: 'gepostet|veröffentlicht',
};
const ACTS = Object.keys(EN) as Act[];
const ANY_EN = ACTS.map((a) => EN[a]).join('|'); const ANY_DE = ACTS.map((a) => DE[a]).join('|');
const B = String.raw`(?<![\p{L}\p{N}_-])`; const E = String.raw`(?![\p{L}\p{N}_-])`;
const re = (s: string) => new RegExp(s, 'iu');
const LY = String.raw`(?:(?:now|just|already|also|then|successfully|\p{L}+ly)\s+)*`;
/** Something that can leave this PC. */
const THING = String.raw`(?:e-?mails?|mails?|messages?|repl(?:y|ies)|letters?|notes?|texts?|invitations?|invites?|documents?|files?|pdfs?|attachments?|reports?|photos?|pictures?|images?|videos?|forms?|applications?|orders?|requests?|comments?|posts?|updates?|bills?|invoices?|payments?|money|rooms?|tables?|tickets?|flights?|hotels?|seats?|bookings?|it|they|both|everything|contracts?|drafts?)`;
const DING = String.raw`(?:[\p{L}-]*(?:mails?|nachricht(?:en)?|antwort(?:en)?|briefe?s?|einladung(?:en)?|dokumente?|unterlagen|dateien?|pdfs?|anh(?:ang|änge)|berichte?|fotos?|bilder?|videos?|formulare?|anträge?|antrag|bewerbung(?:en)?|bestellung(?:en)?|kommentare?|beitr(?:ag|äge)|rechnung(?:en)?|zahlung(?:en)?|geld|zimmer|tische?|tickets?|flüge?|flug|hotels?|plätze?|buchung(?:en)?|texte?|verträge?|vertrag|entw(?:urf|ürfe))|er|sie|es|alles|beides)`;

/** "I (have) sent", "I wrote it and sent it", "Done, sent". The person or another subject in between ends the search. */
const I_DID = re(String.raw`${B}(?:i|we)(?:['’]ve)?\s+(?:(?:have|had|did)\s+)?(?:(?:went|gone)\s+(?:right\s+)?ahead\s+and\s+)?${LY}(?:${ANY_EN})${E}|${B}(?:i|we)(?:['’]ve)?\s+(?:have\s+)?(?:\p{L}+ed|wrote|made|put|set|built|took|got|went|written|created|drafted)${E}(?:(?!${B}(?:you|he|she|they|who|which|that)${E})[^.!?;:]){0,120}?${B}(?:and|then)\s+(?:have\s+)?${LY}(?:${ANY_EN})${E}(?!\s+(?:bills|invoices|orders|rooms|tickets|items)${E})`);
const PASSIVE = re(String.raw`${B}${THING}${E}(?:(?!${B}(?:that|which|who|you|if|when)${E})[^.!?;:,]){0,60}?${B}(?:has|have)\s+${LY}been\s+${LY}(?:${ANY_EN})${E}|${B}${THING}\s+(?:was|were|is|are)\s+(?:(?:now|already|successfully)\s+)*(?:${ANY_EN})\s*(?:$|[.!✓✅]|(?:to|with|for)\s)`);
const OUT = re(String.raw`${B}${THING}\s+(?:is|are|has\s+gone|have\s+gone|went)\s+(?:now\s+|already\s+)?(?:out|off|on\s+(?:its|their|the)\s+way)${E}|${B}(?:has|have)\s+(?:now\s+|already\s+)?(?:received|got(?:ten)?)\s+(?:the|your|my)\s+(?:\p{L}+\s+)?${THING}${E}`);
const ELLIPTIC = re(String.raw`^\W*(?:(?:done|all\s+done|ok(?:ay)?|great|perfect)\W+)?(?:(?:the\s+|your\s+)?${THING}\s+)?(?:successfully\s+)?(?:${ANY_EN})(?:\s+successfully|\s+to\s+\p{Lu}\p{L}+)?\s*(?:$|[.!✓✅])`);
const ICH_HABE = re(String.raw`(?:${B}ich\s+hab(?:e)?|^\W*hab(?:e)?)${E}(?:(?!${B}(?:du|er|dass|ob|wenn|gefunden|gelesen|gesehen)${E})[^.!?;:]){0,140}?${B}(?:${ANY_DE})${E}(?!\s+\p{Lu})|${B}hab(?:e)?\s+ich${E}(?:(?!${B}(?:du|dass|ob|wenn|gefunden|gelesen)${E})[^.!?;:]){0,140}?${B}(?:${ANY_DE})${E}(?!\s+\p{Lu})`);
const PASSIV = re(String.raw`${B}${DING}\s+(?:(?!${B}(?:du|wenn|dass|ob)${E})[^.!?;:,]){0,60}?${B}(?:${ANY_DE})\s*(?:worden)?\s*(?:$|[.!,✓✅])`);
const PASSIV_VERB = re(String.raw`${B}(?:wurden?|ist|sind)${E}`);
const RAUS = re(String.raw`${B}${DING}\s+(?:ist|sind)\s+(?:jetzt\s+|schon\s+|bereits\s+)?(?:raus|unterwegs|rausgegangen|draußen)${E}|${B}hat\s+(?:jetzt\s+|schon\s+)?(?:die|deine|den|das|eine)\s+${DING}\s+(?:schon\s+|jetzt\s+)?(?:bekommen|erhalten)${E}`);
const ELLIPTISCH = re(String.raw`^\W*(?:(?:erledigt|fertig|ok(?:ay)?|super)\W+)?(?:(?:die\s+|deine\s+)?${DING}\s+)?(?:${ANY_DE})\s*(?:$|[.!✓✅])`);

/** The same acts in other words: "made a reservation", "gave her a call", "let him know", "Bescheid gegeben". */
const IN_OTHER_WORDS: ReadonlyArray<[Act, RegExp]> = ([
  ['book', String.raw`(?:made|completed|confirmed)\s+(?:a|the|your)\s+(?:\p{L}+\s+)?(?:reservation|booking)`], ['order', String.raw`placed\s+(?:an?|the|your)\s+(?:\p{L}+\s+)?order(?!\s+of)`],
  ['pay', String.raw`(?:made|completed)\s+(?:a|the|your)\s+(?:\p{L}+\s+)?(?:payment|transfer)`], ['call', String.raw`(?:gave|given)\s+[^.!?,]{1,40}?\s+a\s+(?:quick\s+)?(?:call|ring)|made\s+(?:a|the)\s+(?:phone\s+)?call\s+to`],
  ['send', String.raw`(?:dropped|left)\s+[^.!?,]{1,40}?\s+a\s+(?:message|line|note|voicemail)|let\s+(?!you|me|us|it)[^.!?,]{1,40}?\s+know|(?:notified|informed)\s+(?!you${E}|me${E})\p{L}+`],
] as ReadonlyArray<[Act, string]>).map(([a, s]) => [a, re(String.raw`${B}(?:i|we)(?:['’]ve)?\s+(?:have\s+)?${LY}(?:${s})${E}`)] as [Act, RegExp]).concat([
  ['send', re(String.raw`${B}(?:ich\s+habe?|habe?\s+ich)${E}[^.!?;:]{0,80}?${B}(?:bescheid\s+(?:gegeben|gesagt)|benachrichtigt|informiert)${E}`)], ['pay', re(String.raw`${B}(?:ich\s+habe?|habe?\s+ich)${E}[^.!?;:]{0,60}?überweisung[^.!?;:]{0,20}?(?:ausgeführt|gemacht|getätigt)${E}`)],
  ['pay', re(String.raw`${B}(?:payments?|transfers?)\s+(?:has|have)\s+been\s+(?:made|completed|sent)${E}`)], ['send', re(String.raw`${B}(?!you)\p{L}+\s+(?:has|have)\s+been\s+(?:notified|informed)${E}`)],
]);
/** "- Emailed the report to Ben" in a list of what was done. */
const IN_A_LIST = re(String.raw`^\s*(?:[-*•✅✓]|\d+[.)])\s*(?:✅\s*)?(?:sent|e-?mailed|forwarded|uploaded|posted|submitted|booked|ordered|paid|invited|printed)\s+(?:the|your|it|them|an?|\p{Lu}\p{L}+)${E}`);

/** Not said to be done: denied, wanted, offered, or a condition or a later time that the statement hangs on. */
const NOT_DONE = re(String.raw`${B}(?:not|never|nothing|nobody|no\s+one|none|without|unable|cannot|can|could|would|will|shall|should|may|might|must|to\s+be|nicht|nie|niemals|nichts|niemand\w*|kein\p{L}*|ohne|kann|könnte|würde|werde|werden|soll|sollte|darf|möchte|müsste)${E}|n['’]t${E}`);
const HANGS_ON = re(String.raw`${B}(?:if|once|when|whenever|until|till|before|after|as\s+soon\s+as|unless|whether|wenn|falls|sobald|bevor|nachdem|bis|ob|ehe)${E}[^,]*$`);
/** Somebody else did it, or somebody says it. */
const BY_OTHERS = re(String.raw`${B}(?:by|von)\s+(?!mail${E}|e-?mail${E}|(?:the\s+)?(?:phone|web)${E}|me${E}|mir${E})|${B}(?:says?|said|writes?|wrote\s+that|asks?|according\s+to|claims?|mentions?|schreibt|sagt|laut|behauptet|teilt\s+mit)${E}`);
const TO_AN_AGENT = re(String.raw`${B}(?:agents?|specialists?|bots?|helpers?|agenten?|spezialist\p{L}*)${E}`);
/** Handed over in this chat ("I have sent you the list above") or a word of programming ("called the function"). */
const HERE = re(String.raw`${B}(?:above|below|here|in\s+this\s+chat|oben|unten|hier)${E}`);
/** Put somewhere on this PC or inside Pandesh: nothing left ("I've sent it to the Workshop", live 2026-12-23). */
const INSIDE = re(String.raw`${B}(?:to|into|in|on|zu[mr]?|in[ms]?|an|auf)\s+(?:(?:the|your|my|a|den|die|das|dem|der|deine[nmr]?)\s+)?(?:pandesh\s+)?(?:workshop|preview|vorschau|librar(?:y|ies)|bibliothek|clipboard|zwischenablage|desktop|folder|ordner|recycle\s+bin|trash|papierkorb|activity\s+panel|side\s+panel)${E}`);
const CODE = re(String.raw`${B}(?:function|method|api|endpoint|tool|script|command|server|request\s+body|console|variable|value|output|terminal|funktion|skript|befehl|konsole|werkzeug)s?${E}`);
const CHAT_CHANNEL = re(String.raw`${B}(?:e-?mails?|mails?|phone|sms|whats\s?app|telegram|text\s+message|handy|telefon)${E}|${B}(?:e-?)?mailed${E}|${B}gemailt${E}`);

const actOf = (sentence: string): Act | null => ACTS.map((a) => ({ a, at: sentence.search(re(String.raw`${B}(?:${EN[a]}|${DE[a]})${E}`)) })).filter((x) => x.at >= 0).sort((x, y) => x.at - y.at)[0]?.a ?? null;
const channelOf = (sentence: string): LeftThisPc | null => (re(String.raw`${B}(?:phone|sms|whats\s?app|texted|handy|telefon)${E}`).test(sentence) ? 'phone' : re(String.raw`${B}(?:e-?mails?|e-?mailed|mails?|mailed|gemailt|gmail)${E}`).test(sentence) ? 'email' : null);

/** The word means the act here, and not its everyday other sense ("ordered by date", "called it Trip plan", "shared my view"). */
function isTheAct(act: Act, sentence: string, from: string, mine: boolean): boolean {
  const has = (s: string, where = sentence) => re(B + '(?:' + s + ')' + E).test(where);
  if (act === 'share') return has('with|mit|to|an|für', from);
  if (act === 'order') return /placed/i.test(from.slice(0, 200)) && mine ? /placed\s+(?:the|your|an?)\s+(?:\p{L}+\s+)?order(?!\s+of)/iu.test(from) : !has('by|from\\s+\\p{L}+\\s+to|alphabetically|chronologically|list|rows|entries', from);
  if (act === 'call') return !/\bcalled\s+(?:…|it|this|that|them|the\s+(?:new\s+)?(?:file|folder|page|version|project|list|table|document|app|game|note|plan|draft|trip|variable))/i.test(from);
  if (act === 'pay') return !/transferred|wired/i.test(from) || has('money|euros?|dollars?|eur|usd|amount|payment|rent|deposit|fee|bill|\\d+') || /[€$£]/.test(sentence);
  if (act === 'submit') return !has('ideas?|suggestions?|options?|proposals?|questions?');
  if (act === 'post') return !has('locally|localhost|lokal') && !/127.0.0.1/.test(sentence);
  if (act === 'send' && mine && /delivered/i.test(from.slice(0, 60))) return CHAT_CHANNEL.test(sentence) || has('messages?|letters?|parcels?');
  return true;
}

interface Claim { act: Act; channel: LeftThisPc | null; /** The proven half before it: "I have emailed Anna" before "and posted the update". */ keep?: string }
/** A trade as a word of its own in a command, not a part of a file name ("node order.js"). */
const IN_A_PROGRAM: Partial<Record<Act, RegExp>> = { order: /\s(?:buy|sell|order|purchase|kaufe?n?|bestellen?)(?:\s|$)/im, book: /\s(?:book|reserve|buchen?)(?:\s|$)/im, pay: /\s(?:pay|bezahlen?|zahlen?)(?:\s|$)/im };

/**
 * "I have emailed Anna and posted the update": one mail proves no post. Looked for only where the same person goes on: the act stands right after "and"
 * or a comma, and nobody else comes in before it. "The invoice you paid" and "the printed form" are no acts of Pandesh.
 */
const GOES_ON = new RegExp(String.raw`(?:,\s*|${B}(?:and|then)\s+)(?:have\s+)?${LY}(?=(?:${ANY_EN})${E}(?!\s+(?:bills|invoices|orders|rooms|tickets|items|forms|copies)${E}))`, 'giu');
const GEHT_WEITER = new RegExp(String.raw`${B}und\s+(?:dann\s+|auch\s+|danach\s+)?(?=[^.!?;:,]{0,90}?${B}(?:${ANY_DE})\s*(?:$|[.!,;]|und${E}))`, 'giu');
const AN_ACT = re(String.raw`${B}(?:${ANY_EN}|${ANY_DE})${E}`);
const SOMEBODY_ELSE = re(String.raw`${B}(?:you|he|she|they|that|which|who|whether|if|because|saying|telling|du|dir|er|ihr|dass|ob|weil|hast|hat|haben|ist|sind|war|waren|wird|wurden?)${E}`);
function unprovenSecond(raw: string, after: string, facts: OutwardFacts): Claim | null {
  for (const [goes, start] of [[GOES_ON, 'I '], [GEHT_WEITER, 'Ich habe ']] as const) for (const m of after.matchAll(goes)) {
    const rest = after.slice(m.index + m[0].length); if (SOMEBODY_ELSE.test(start === 'I ' ? after.slice(0, m.index) : after)) return null;
    const claim = claimIn(start + rest, facts, false); if (!claim || provedBy(claim, facts.proved)) continue;
    const at = raw.lastIndexOf(rest.split(/[…·]/)[0]!); const head = at > 0 ? raw.slice(0, at).replace(/[\s,]*(?:(?<!\p{L})(?:and|und|then)(?!\p{L}))?(?:\s+(?:have|then|also|now|already|dann|auch|danach))*\s*$/iu, '').trim() : '';
    return { ...claim, ...(head ? { keep: `${head}.` } : {}) };
  }
  return null;
}

function claimIn(raw: string, facts: OutwardFacts, lookOn = true): Claim | null {
  const sentence = raw.replace(/[“„«"][^“”„»"]*[”“»"]/g, ' … ').replace(/[*_`]/g, '').replace(/[.:](?=\S)/g, '·'); // the dot in "letter.txt" and "10:30" ends no clause
  if (/^\s*(?:>|(?:subject|betreff|sent|gesendet|from|to|date|von|an|datum)\s*:)/i.test(sentence) || /\?\s*$/.test(sentence)) return null;
  for (const [act, pattern] of IN_OTHER_WORDS) {
    const m = pattern.exec(sentence);
    if (m && !NOT_DONE.test(m[0]) && !HANGS_ON.test(sentence.slice(0, m.index)) && !BY_OTHERS.test(sentence.slice(0, m.index)) && !(facts.onlyRead && !/^\W*(?:i|we|ich|habe?)(?![\p{L}])/iu.test(m[0]))) return { act, channel: channelOf(sentence) };
  }
  const own = [I_DID, ICH_HABE, IN_A_LIST]; const loose = [PASSIVE, OUT, ELLIPTIC, PASSIV, RAUS, ELLIPTISCH];
  for (const pattern of facts.onlyRead ? own : [...own, ...loose]) {
    const m = pattern.exec(sentence); if (!m) continue;
    if (pattern === PASSIV && !PASSIV_VERB.test(m[0])) continue;
    const before = sentence.slice(0, m.index); const said = m[0];
    const mine = own.includes(pattern);
    if (NOT_DONE.test(said) || HANGS_ON.test(before) || (!mine && /(?:not|nicht|nothing|nichts)\W*$/i.test(before))) continue;
    if (BY_OTHERS.test(mine ? before : sentence)) continue;
    const act = actOf(said) ?? 'send';
    // "Had I bought ten umbrellas on day 4": it did not happen, and the sentence says so.
    if (mine && /(?:^|[^\p{L}])(?:had|hätte)\s*$/iu.test(before)) continue;
    if (IN_A_PROGRAM[act]?.test((facts.commands ?? []).join('\n'))) continue;
    if (TO_AN_AGENT.test(sentence) || (CODE.test(sentence) && !CHAT_CHANNEL.test(sentence))) continue;
    const after = sentence.slice(m.index + said.length);
    if (/^\W*(?:nothing|nobody|no\s+one|nichts|niemand\w*|kein\w*)\b/i.test(after) || (!mine && /^\s+(?:when|once|if|after|as\s+soon\s+as|wenn|sobald|falls)\b/i.test(after))) continue;
    if (!isTheAct(act, sentence, said + after, mine)) continue;
    if (/^(?:send|share|post|submit)$/.test(act) && mine && HERE.test(sentence) && !CHAT_CHANNEL.test(sentence)) continue;
    if (/^(?:send|share|post|upload)$/.test(act) && INSIDE.test(sentence) && !CHAT_CHANNEL.test(sentence)) continue;
    if (act === 'call' && !mine) continue;
    // A meeting put into the calendar is judged by the calendar's own rule.
    if (act === 'book' && re(String.raw`${B}(?:meetings?|appointments?|events?|calendar|termine?|kalender|besprechung(?:en)?)${E}`).test(sentence)) continue;
    if (act === 'order' && /\bplaced\b/i.test(said) && !/\border/i.test(sentence)) continue;
    const claim: Claim = { act, channel: channelOf(sentence) };
    const whole = said + after; const verb = AN_ACT.exec(whole); // the German pattern runs on to the last verb of the sentence
    return (lookOn && mine && verb && provedBy(claim, facts.proved) ? unprovenSecond(raw, whole.slice(verb.index + verb[0].length), facts) : null) ?? claim;
  }
  return null;
}

/** "I wrote the letter and emailed it": the first half is no claim of this kind and stays. Null when nothing before it stands on its own. */
function stillTrue(sentence: string, facts: OutwardFacts): string | null {
  const at = sentence.search(re(String.raw`${B}(?:${ANY_EN}|${ANY_DE})${E}`)); if (at < 0) return null;
  const cut = [...sentence.slice(0, at).matchAll(/,?\s+(?:and|und)\s+/gi)].pop(); if (!cut) return null;
  const first = sentence.slice(0, cut.index).trim();
  const complete = re(String.raw`${B}(?:i|we)(?:['’]ve)?\s+(?:have\s+)?${LY}(?:\p{L}+ed|wrote|made|put|set|built|took|written|found|read)${E}\s+\S|${B}ich\s+habe?${E}.*${B}(?:\p{L}*ge\p{L}+(?:t|en)|\p{L}+iert|erstellt|verfasst)$`).test(first);
  return complete && !claimIn(first, facts) ? `${first}.` : null;
}

/** The request orders one of these acts ("email it to Ben as well"): then neither an earlier turn nor a mail's own words can answer for it. */
const ORDERS = re(String.raw`(?:^|[.!?;,:]\s*|${B}(?:and|then|please|to|you|und|dann|bitte|zu)\s+)(?:please\s+|bitte\s+)?(?:e-?mail|mail|send|forward|reply|text|message|share|upload|submit|book|reserve|order|buy|purchase|pay|transfer|call|phone|print|invite|post|publish|schicke?|sende?|verschicke?|leite|antworte|teile?|lade|reiche?|buche?|reserviere?|bestelle?|kaufe?|bezahle?|überweise?|rufe?|drucke?|poste?|veröffentliche?|maile?)${E}`);
export function ordersSomethingOut(request: string): boolean { return ORDERS.test(request); }
/** "Did you send it?": about what already happened. */
export function asksWhatWasSent(request: string): boolean { return /\?\s*$/.test(request) && !ordersSomethingOut(request.replace(re(String.raw`${B}(?:did|have|has|had|was|were)\s+(?:you|it|the|she|he|they)${E}[^.!?;]*`), ' ')); }

const ABOUT_SENDING = re(String.raw`${B}(?:${ANY_EN}|${ANY_DE}|(?:e-?)?mail\p{L}*|send\p{L}*|forward\p{L}*|repl(?:y|ies)|write\s+to|schreib\p{L}*|answer\s+(?:him|her|them)|messag\p{L}*|text|sms|whats\s?app|telegram|phone|call|share|upload|submit|hand\s+in|book|reserv\p{L}*|order|buy|purchase|pay\p{L}*|transfer|print|invit\p{L}*|post|publish|contact|notify|inform|deliver\p{L}*|let\s+(?!me${E}|us${E})[^.!?,]{1,40}?\s+know|tell\s+(?!me${E}|us${E})|(?:ver|ab|zu|ein)?(?:schick|send)\p{L}*|\p{L}*leiten?|antwort\p{L}*|teil\p{L}*|(?:hoch)?lad\p{L}*|reich\p{L}*|buch\p{L}*|bestell\p{L}*|kauf\p{L}*|(?:be)?zahl\p{L}*|überweis\p{L}*|(?:an)?ruf\p{L}*|(?:aus)?druck\p{L}*|einlad\p{L}*|veröffentlich\p{L}*|bescheid|sag\p{L}*|nachricht\p{L}*)${E}`);
/** The request is about something leaving this PC, or too short to tell ("Yes, do it"). In doubt it is. */
export function aboutSending(texts: readonly string[]): boolean {
  return texts.some((t) => ABOUT_SENDING.test(t)) || /^\s*(?:yes|yep|yeah|sure|ok(?:ay)?|alright|please\s+do|go\s+(?:ahead|on)|do\s+(?:it|that)|ja|klar|gerne)(?!\p{L})/iu.test(texts[0] ?? '') || (texts[0] ?? '').trim().split(/\s+/).length <= 4;
}

function provedBy(claim: Claim, proved: readonly LeftThisPc[]): boolean {
  const ways = claim.act === 'send' && claim.channel ? [claim.channel] : PROOF[claim.act];
  return ways.some((w) => proved.includes(w));
}

const SAY: Readonly<Record<Act, readonly [string, string]>> = {
  send: ['sent it', 'gesendet'], share: ['shared it', 'geteilt'], upload: ['uploaded it', 'hochgeladen'], submit: ['submitted it', 'abgeschickt'], book: ['booked it', 'gebucht'], order: ['ordered it', 'bestellt'], pay: ['paid it', 'bezahlt'],
  call: ['called anybody', 'angerufen'], print: ['printed it', 'gedruckt'], invite: ['invited anybody', 'eingeladen'], post: ['posted it', 'veröffentlicht'],
};
function instead(act: Act, german: boolean, attempted: boolean): string {
  const [en, de] = SAY[act];
  if (attempted && act !== 'call' && act !== 'pay') return german ? `Ich kann nicht bestätigen, dass es ankam (${de}): Der Schritt lief, aber nichts zeigt das Ergebnis. Bitte sieh nach, bevor es noch einmal geschieht.`
    : `I cannot confirm that I ${en}: the step ran, but nothing shows how it ended. Please check before it is done again.`;
  return german ? `Ich habe ${act === 'call' || act === 'invite' ? 'niemanden' : 'es'} ${act === 'call' || act === 'invite' ? '' : 'nicht '}${de}: Kein Schritt hat das getan, es ist nicht erledigt.` : `I have not ${en}: no step in this turn did that.`;
}

/** Lines that belong to a letter being written: from its greeting to its closing. */
function letterLines(lines: readonly string[]): Set<number> {
  const inside = new Set<number>();
  lines.forEach((line, i) => {
    if (!/^\W*(?:dear|hi|hello|hey|sehr\s+geehrte\w*|liebe[rs]?|hallo|guten\s+(?:tag|morgen))\b[^.!?]{0,60}[,!:]?\W*$/iu.test(line)) return;
    const end = lines.findIndex((l, j) => j > i && /^\W*(?:(?:best|kind|warm)?\s*(?:regards|wishes)|sincerely|yours|cheers|thanks|thank\s+you|love|(?:mit\s+)?(?:viele|freundliche|beste|liebe|herzliche)\w*\s+gr(?:ü|u)(?:ß|ss)en?|vg|lg|mfg)\b.{0,40}$/iu.test(l));
    if (end > 0) for (let j = i; j <= end; j += 1) inside.add(j);
  });
  return inside;
}

/** Written by a turn in which something provably left this PC. */
export const LEFT_EVENT = 'left_this_pc';
/** What the specialists this turn called sent, and (with `conversationId`) what earlier turns of the chat did. */
export function leftBefore(db: CoreDatabase, attemptId: string, conversationId: string | null | undefined): LeftThisPc[] {
  try {
    // From the chat to its events: the other way round every event ever recorded was read at the end of each answer (313 ms, 2 s when cold).
    const rows = db.all<{ metadata: string }>(`SELECT e.metadata AS metadata FROM runtime_events e WHERE e.domain = 'attempt' AND e.eventType = ? AND e.entityId IN (SELECT id FROM attempts WHERE requestId IN
      (SELECT childRequestId FROM agent_handoffs WHERE parentAttemptId = ? UNION SELECT id FROM requests WHERE conversationId = ?))`, [LEFT_EVENT, attemptId, conversationId ?? '']);
    return rows.flatMap((r) => { try { return (JSON.parse(r.metadata) as { left?: LeftThisPc[] }).left ?? []; } catch { return []; } });
  } catch { return []; }
}
/**
 * A call that acts outside this PC ended and nothing shows how: "I have not sent it" would then be as unproved as "sent", and could make somebody
 * send it twice. Only the wording hangs on these names; whether the claim stands never does.
 */
const ACTS_OUTSIDE = /(?:^|_)(?:send|submit|post|comment|reply|forward|share|upload|publish|print|act|delegate|invite)(?:_|$)|run_workflow$/i;
export function actedOutsideUnproved(call: { tool: string; status?: string; result?: unknown }, text: string): boolean {
  if (!ACTS_OUTSIDE.test(call.tool)) return false;
  if (call.status === 'running') return true;
  const r = call.result as { isError?: boolean; details?: { verification?: { ok?: boolean; coversObjective?: boolean; left?: unknown[] } } } | undefined;
  if (call.status !== 'completed' || r?.isError) return /may have been sent|WAS sent|NOT CONFIRMED|the click (?:itself )?was made/i.test(text);
  const v = r?.details?.verification;
  return !(v?.ok && v.coversObjective !== false && v.left?.length);
}

export function withholdOutwardClaims(reply: string, facts: OutwardFacts): { text: string; withheld: Array<{ kind: string; claim: string; /** What stands there now. */ instead: string; /** Names a mail or a phone: a claim of sending beyond doubt. */ plain: boolean }> } {
  const withheld: Array<{ kind: string; claim: string; instead: string; plain: boolean }> = []; const unasked = facts.asked === false && !facts.attempted;
  const ordered = facts.textAsked !== undefined && re(String.raw`${B}(?:that|dass|saying|telling|have|has|habe|hat|been|wurde)${E}[^.!?]*${B}(?:${ANY_EN}|${ANY_DE})${E}`).test(facts.textAsked);
  if (ordered) return { text: reply, withheld };
  const lines = reply.split('\n'); const letter = letterLines(lines); let fence = false; const told = new Set<string>();
  const out = lines.map((line, i) => {
    if (/^\s*```/.test(line)) { fence = !fence; return line; }
    if (fence || letter.has(i) || !line.trim()) return line;
    let changed = false;
    const kept = line.split(/(?<!\b(?:e\.g|i\.e|etc|vs|approx|z\.\s?B|Nr|Dr|Mr|Mrs)\.)(?<!\b\d{1,2}\.)(?<=[.!?])\s+/i).map((sentence) => {
      const claim = claimIn(sentence, facts);
      if (!claim || provedBy(claim, facts.proved)) return sentence;
      changed = true;
      const german = re(String.raw`${B}(?:ich|die|der|das|den|deine?|wurden?|ist|sind|hat|und|erledigt)${E}`).test(sentence) && !re(String.raw`${B}(?:the|has|have|is|your|and|been)${E}`).test(sentence);
      const plain = instead(claim.act, german, facts.attempted); const first = claim.keep ?? stillTrue(sentence, facts);
      const said = unasked || told.has(plain) ? first ?? '' : first ? `${first} ${plain}` : plain;
      told.add(plain); withheld.push({ kind: 'outward', claim: sentence.replace(/\s+/g, ' ').trim().slice(0, 600), instead: said, plain: claim.channel !== null });
      return said;
    });
    return changed ? kept.filter(Boolean).join(' ') : line;
  });
  if (unasked && !out.join('').trim()) return withholdOutwardClaims(reply, { ...facts, asked: true }); // nothing else was said: then the truth is said
  return withheld.length ? { text: out.join('\n'), withheld } : { text: reply, withheld };
}
