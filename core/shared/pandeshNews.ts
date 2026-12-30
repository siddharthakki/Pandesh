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
  { build: 417, day: '2026-12-30', news: ['A long job gives a part that tripped one more try when the rest is done.', 'An overview with sums is checked against its tables, each figure with its name.', 'Prices of a weekend away are looked up however you ask, and again when you change the days.', 'Parts of a page that nobody gave a look are named while it is made.', 'Web searches take turns, so fewer of them are refused.', 'A program left over from a crash ends at the next start.', 'Remembers which check of a project worked.', 'Waits for a big model that is still loading, and says so when one crawls because the graphics card is full.'] },
  { build: 416, day: '2026-12-30', news: ['A table made from letters or notes is checked by Pandesh itself: every file has its line, each amount is the one its file asks for, and the total adds up.', 'What was finished when the PC went off counts as finished.', 'A job no longer makes a file for each letter when you asked for one line each.'] },
  { build: 415, day: '2026-12-30', news: ['Your own skill library is a source on the Skills page: search it, see what its check found, bring one in. When Pandesh has no skill for a job, it names one from there.', 'A long job that built a program looks at the whole once more before it calls itself done: what its own report says is missing, it does.', 'A long job in an Auto folder goes on by itself after a restart of the PC.', 'A ninth way of working: pages that look good.', 'The report of a job no longer doubts work that was put right on the way.'] },
  { build: 414, day: '2026-12-30', news: ['A long job waits when the model is silent for a moment, and a question nobody answers holds up only its own step.', 'Before a repair counts as done, Pandesh tries what worked before.', 'A job tidies up its own trial files without asking.', '"Mailed it and posted it" is only said when both really happened.', 'Twenty-six more faults that Pandesh found in its own code are repaired.', 'Notices when a letter or table was changed after a job had read it, and corrects just what came from it.', 'Skills page: share skills with Claude, ChatGPT and Hermes, both ways.', 'Eight new ways of working: find a hard bug, test first, look over a change, question your plan, try it out first, cut up a big job, the smallest change, teach me.'] },
  { build: 413, day: '2026-12-30', news: ['The report of a long job says for every item what came out of it, instead of a wall of checks.', 'Nine faults that Pandesh found in its own code in one night are repaired: what you write while it works stays word for word, deadlines count right after midnight, more than ten calendar changes at once are all told, and amounts like 1,250.00 add up.', 'Long jobs on program code no longer lose time to a search through the whole disk, and in an Auto folder they no longer ask before they count error lines or delete a file they made themselves.'] },
  { build: 412, day: '2026-12-29', news: ['Knows what is new in itself and since when.', 'New chat is one tap away at the top of the phone page, which also shows the plain name of the model.'] },
  { build: 411, day: '2026-12-29', news: ['A check about quality stops a job once and no longer again and again; what you forbade stays forbidden every time.', 'A page made for somebody is read once against the request before it is handed over: nothing invented, and its last step says what really happens.', 'A message that waits in another chat survives a restart.'] },
  { build: 410, day: '2026-12-29', news: ['The phone has all your chats: switch, start a new one, search.', 'A long job remembers what stands where in the files and no longer reads everything again.', 'What you write in one chat no longer reaches a job in another.'] },
  { build: 409, day: '2026-12-29', news: ['The phone opens the files a job has changed.', 'The report of a long job no longer blames it for faults that were there before.'] },
  { build: 408, day: '2026-12-29', news: ['Changed files and Undo on the phone.'] },
  { build: 407, day: '2026-12-29', news: ['The phone shows how far a long job is.', 'Commands start without a pause, and Pandesh looks around before it says that something is not there.'] },
  { build: 406, day: '2026-12-29', news: ['Reminders and timers reach the phone, with quiet hours at night.'] },
  { build: 405, day: '2026-12-29', news: ['Long jobs stop less often and look at their own work once more at the end.'] },
  { build: 404, day: '2026-12-29', news: ['A job goes on after a restart.', 'Mails are read without their web code.'] },
  { build: 403, day: '2026-12-29', news: ['Research goes on until it is complete, and what it says is checked against the pages.'] },
  { build: 401, day: '2026-12-28', news: ['Live on the phone: talk with Pandesh by voice.', 'A follow-up message is answered at once.'] },
  { build: 400, day: '2026-12-27', news: ['Answers you can tap, messages you can edit, fewer questions for permission.', 'Contract dates to the day, and monthly plans that add up.', 'A practice account for trading with play money.', 'A long job waits when the model is away and then goes on.', 'Right figures are no longer called wrong or corrected to wrong ones.', 'Photos are read by Pandesh itself.'] },
  { build: 372, day: '2026-12-26', news: ['Several Google accounts together.', 'Tickets and bills from a mail open with one tap, and the day is planned from tickets and calendar.', 'Local times on a trip.', 'What you say about running work reaches it at once.'] },
  { build: 361, day: '2026-12-25', news: ['Alerts on the phone.', 'Scheduled jobs that wait for a mail, a file or a calendar change, and do not wait for a click.', 'Files and photos from the phone.', 'Finds payments that come back every month.', 'The model is no longer cut off while it thinks.'] },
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
/** The news for the turn that asks. `installed` leaves out what only a later build has. */
export function newsSection(now: Date, installed: number | null): string {
  const from = new Date(now.getTime() - DAYS_BACK * 86_400_000).toISOString().slice(0, 10);
  const have = PANDESH_NEWS.filter((n) => installed === null || n.build <= installed);
  const recent = have.filter((n) => n.day >= from); const list = recent.length ? recent : have.slice(0, 8);
  return `WHAT IS NEW IN PANDESH (its own record, part of this build; newest first; it begins on ${NEWS_SINCE}):\n${list.map((n) => `- ${n.day}, up to Build ${n.build}: ${n.news.join(' ')}`).join('\n')}\nAsked what is new, changed or repaired in Pandesh, or for its code, updates or version: answer from this record alone, without a search. Take all the days the user means, not only the last. Do not go through it build by build: group it under a few plain headings (phone, long jobs, everyday work), what they will notice most first, at most eight short points in all. No build numbers unless they ask for one. For a time before ${NEWS_SINCE}, say that the record begins then. The app shows no release notes anywhere else.`;
}
