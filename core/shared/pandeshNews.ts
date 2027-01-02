/**
 * What is new in Pandesh, in the words of the person who uses it. It is part of every build, so Pandesh can say it without the internet.
 *
 * 29 December 2026, from the owner's phone: "what are updates from last week in pandesh code". Pandesh had no record of itself, looked through mail and
 * memory, and sent them to release notes inside the app, which do not exist. A build without its entry here fails ownFacts.test.ts.
 */
export interface News { build: number; day: string; news: readonly string[] }

/** The first day that is written down here. */
export const NEWS_SINCE = '2026-12-24';

/** Newest first. One entry may stand for several builds of a day: `build` is the last of them. */
export const PANDESH_NEWS: readonly News[] = [
  { build: 442, day: '2027-01-02', news: ['Asked for a picture, Pandesh starts ComfyUI itself when it is installed.', 'On the phone it checks that what it typed really stands there, and taps the keys otherwise.'] },
  { build: 441, day: '2027-01-02', news: ['"On my phone" means the phone, not the PC.', 'When something does not work, Pandesh says why in plain words.'] },
  { build: 440, day: '2027-01-02', news: ['The phone gets its updates from your PC over Tailscale, without a cable. Allow it once.'] },
  { build: 439, day: '2027-01-02', news: ['Lists the apps on your phone, and says so when none is picked yet.'] },
  { build: 438, day: '2027-01-01', news: ['JUGAAD is paired in Settings → Connections again, over Tailscale.'] },
  { build: 437, day: '2027-01-01', news: ['On the phone, if you allow it: reads your notifications, answers them and works in the apps you pick. Sending asks first.', 'Hold the power button to ask about the screen, or say "Hey Pandesh".', 'Photograph a bill and JUGAAD has it.', 'Stopping a command never ends another program of yours.'] },
  { build: 436, day: '2027-01-01', news: ['An Android app, from your PC: alerts with Yes, No and Stop, a widget, messages that wait for the PC.', 'JUGAAD shares lists, tasks, bills and contracts, and Pandesh adds to them.'] },
  { build: 435, day: '2027-01-01', news: ['Less waiting: your model stays loaded, and scheduled jobs use it too.', 'Questions about your PC may say "in the last 14 days".'] },
  { build: 434, day: '2027-01-01', news: ['The menu by the clock lists your uncensored models too.', 'A job you just stopped is not called running.'] },
  { build: 433, day: '2027-01-01', news: ['Works on web pages in your own Chrome, in tabs of its own.'] },
  { build: 432, day: '2027-01-01', news: ['Picking another model clears the old one first.'] },
  { build: 431, day: '2026-12-31', news: ['The phone lists your uncensored models too.'] },
  { build: 430, day: '2026-12-31', news: ['Monthly payments are answered at once.', 'Finds German papers asked for in English.', 'Setup takes the model that runs already.'] },
  { build: 429, day: '2026-12-31', news: ['Reads scans and photos of letters much better, crooked and turned ones too, and says which figures are not sure.'] },
  { build: 428, day: '2026-12-31', news: ['Finds your papers, scans, mails and chats with one question.'] },
  { build: 427, day: '2026-12-31', news: ['Asked why, it looks in your files, PDFs too, instead of guessing.', 'Checks percentages.'] },
  { build: 426, day: '2026-12-31', news: ['German letters go into Word again, with names as in your file.', 'A letter made nicer keeps its language.'] },
  { build: 425, day: '2026-12-31', news: ['A right result no longer fails over a file it need not make.', 'An Auto folder covers Office and PDF files too.'] },
  { build: 421, day: '2026-12-30', news: ['Finds what you talked about months ago, in every chat.', 'Knows which programs are on this PC and which are new.'] },
  { build: 420, day: '2026-12-30', news: ['Your yes counts only for what stood on the card.'] },
  { build: 419, day: '2026-12-30', news: ['Say "before you are done here, always run npm test" once: it runs after every job in that folder.', 'Answers programs that ask something; passwords stay yours.', 'Deleted a file? Say "bring it back".', 'Plugins: tools of other programs (MCP servers), each with your yes.'] },
  { build: 418, day: '2026-12-30', news: ['Two jobs in the same folder never run across each other.'] },
  { build: 417, day: '2026-12-30', news: ['A long job gives a part that tripped one more try when the rest is done.', 'Prices of a weekend away are looked up, again when you change the days.', 'Waits for a big model that still loads.'] },
  { build: 416, day: '2026-12-30', news: ['A table made from letters or notes is checked by Pandesh itself: lines, amounts and total.', 'What was finished stays finished when the PC goes off.'] },
  { build: 415, day: '2026-12-30', news: ['Your own skill library is a source on the Skills page.', 'A long job that built a program looks at the whole once more, and does what is still missing.', 'A long job in an Auto folder goes on by itself after a restart of the PC.'] },
  { build: 414, day: '2026-12-30', news: ['A long job waits for a silent model, and an open question holds up only its own step.', 'Before a repair counts as done, Pandesh tries what worked before.', '"Mailed it and posted it" is only said when both really happened.', 'Skills page: share skills with Claude, ChatGPT and Hermes, both ways.', 'Eight new ways of working, such as teach me.'] },
  { build: 413, day: '2026-12-30', news: ['The report of a long job says for every item what came out of it.', 'Amounts like 1,250.00 add up.', 'Long jobs on code no longer search the whole disk.'] },
  { build: 412, day: '2026-12-29', news: ['Knows what is new in itself and since when.', 'New chat at the top of the phone page.'] },
  { build: 411, day: '2026-12-29', news: ['A check about quality stops a job only once; what you forbade stays forbidden.', 'A page made for somebody is read once against the request before it is handed over.', 'A waiting message survives a restart.'] },
  { build: 410, day: '2026-12-29', news: ['The phone has all your chats: switch, start a new one, search.', 'A long job remembers what stands where in the files and no longer reads everything again.', 'What you write in one chat no longer reaches a job in another.'] },
  { build: 409, day: '2026-12-29', news: ['The phone opens the files a job has changed.', 'A long job is not blamed for older faults.'] },
  { build: 408, day: '2026-12-29', news: ['Undo on the phone.'] },
  { build: 407, day: '2026-12-29', news: ['The phone shows how far a long job is.'] },
  { build: 406, day: '2026-12-29', news: ['Reminders and timers reach the phone, with quiet hours at night.'] },
  { build: 405, day: '2026-12-29', news: ['Long jobs stop less often and look at their own work once more at the end.'] },
  { build: 404, day: '2026-12-29', news: ['A job goes on after a restart.', 'Mails are read without their web code.'] },
  { build: 403, day: '2026-12-29', news: ['Research goes on until it is complete, and what it says is checked against the pages.'] },
  { build: 401, day: '2026-12-28', news: ['Live on the phone: talk with Pandesh by voice.', 'A follow-up message is answered at once.'] },
  { build: 400, day: '2026-12-27', news: ['Answers you can tap, messages you can edit, fewer questions for permission.', 'Contract dates to the day, and monthly plans that add up.', 'A practice account for trading with play money.', 'Right figures are no longer called wrong.', 'Photos are read by Pandesh itself.'] },
  { build: 372, day: '2026-12-26', news: ['Several Google accounts together.', 'Tickets and bills from a mail open with one tap, and the day is planned from tickets and calendar.', 'Local times on a trip.', 'What you say about running work reaches it at once.'] },
  { build: 361, day: '2026-12-25', news: ['Alerts on the phone.', 'Scheduled jobs that wait for a mail, a file or a calendar change.', 'Files and photos from the phone.', 'Finds payments that come back every month.', 'The model is no longer cut off while it thinks.'] },
  { build: 352, day: '2026-12-24', news: ['Pandesh looks at what it has drawn or built, 3D scenes and films too, before it says that it is done.'] },
];

const NEW = String.raw`(?:u\w{0,2}dat(?:e|es|ed)|upgrades?|chang(?:e|es|ed|elog)|news?|novelt\w+|improv\w+|fix(?:es|ed)?|features?|releases?|release notes|versions?|builds?|neu\w*|neuigkeiten|änderung\w*|geändert|verbesser\w*|dazugekommen)`;
const ITSELF = new RegExp(String.raw`(?<!\p{L})pandesh(?:['’]?s)?(?!\p{L}|[\\/.]\w)`, 'iu');
const ABOUT_NEWS = new RegExp(String.raw`(?<!\p{L})${NEW}(?!\p{L})`, 'iu');
const TO_YOU = /\bwhat(?:['’]?s|\s+is|\s+are|\s+has|\s+have)?\s+(?:(?:is|has|have)\s+)?(?:new|changed|improved|different)\s+(?:in|with|about|on)\s+(?:you|yourself|this\s+app|the\s+app)\b|\bwhat\s+(?:can|do)\s+you\s+(?:now\s+|newly\s+)?(?:do|know)\s+(?:now\s+)?(?:that\s+)?(?:you\s+)?(?:couldn['’]?t|could\s+not|didn['’]?t)\b|\bwas\s+(?:ist|gibt\s+es)\s+(?:neu(?:es)?)\s+(?:bei|an|in)\s+(?:dir|dieser\s+app|der\s+app)\b|\bwas\s+kannst\s+du\s+(?:jetzt\s+)?neu(?:es)?\b/iu;
/** A question, or a wish to hear it; not an order to write or change something. */
const ASKS = /\?|(?<!\p{L})(?:what|which|when|how|any|anything|tell|show|list|summari[sz]e|give|was|welche\w*|wann|wie|zeig\w*|erzähl\w*|gibt|nenn\w*)(?!\p{L})/iu;

/** "what are updates from last week in pandesh code", "what's new in you?". Too often is harmless: it only adds what is true. */
export const asksForOwnNews = (text: string): boolean => text.length < 600 && (TO_YOU.test(text) || (/\bbuild\s+\d{3}\b/i.test(text) && ASKS.test(text)) || (ITSELF.test(text) && ABOUT_NEWS.test(text) && ASKS.test(text)));

const DAYS_BACK = 35;
/** The list itself: more of it costs every such question time. The oldest days are left out first. */
const MOST_CHARS = 4_800;
/** The news for the turn that asks. `installed` leaves out what only a later build has. */
export function newsSection(now: Date, installed: number | null): string {
  const from = new Date(now.getTime() - DAYS_BACK * 86_400_000).toISOString().slice(0, 10);
  const have = PANDESH_NEWS.filter((n) => installed === null || n.build <= installed);
  const recent = have.filter((n) => n.day >= from); const all = (recent.length ? recent : have.slice(0, 8)).map((n) => ({ day: n.day, line: `- ${n.day}, up to Build ${n.build}: ${n.news.join(' ')}` }));
  let used = 0; const list = all.filter((n) => (used += n.line.length + 1) <= MOST_CHARS);
  const since = list.length < all.length ? list.at(-1)!.day : NEWS_SINCE;
  return `WHAT IS NEW IN PANDESH (its own record, part of this build; newest first; it begins on ${since}):\n${list.map((n) => n.line).join('\n')}\nAsked what is new, changed or repaired in Pandesh, or for its code, updates or version: answer from this record alone, without a search. Take all the days the user means, not only the last. Do not go through it build by build: group it under a few plain headings (phone, long jobs, everyday work), what they will notice most first, at most eight short points in all. No build numbers unless they ask for one. For a time before ${since}, say that this record begins then. The app shows no release notes anywhere else.`;
}
