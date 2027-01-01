/**
 * Where things are in Pandesh itself, for the questions people ask about it. 20 December 2026: "How do I attach files from my phone?" got an app that
 * does not exist, then "there is no phone feature" (there is one), then a menu that does not exist. Every line here was read off the real screens; a
 * feature that changes its place or name changes its line. Only the lines a question points at are given, next to that message.
 */

export interface GuideLine { about: RegExp; say: string }

const PHONE = /(?<!\p{L})(?:phones?|mobile|handy|smartphone|iphone|android|companion|qr|tailscale|app to install|app store|play store|install (?:the |an |your )?app)(?!\p{L})/iu;

export const GUIDE: readonly GuideLine[] = [
  { about: PHONE, say: 'Phone: the phone opens a page of this PC: in Pandesh, Settings → Connections → Phone shows a QR code and a pairing code; scan it with the phone\'s camera. On the way it works through Tailscale, installed on both. An Android phone gets Pandesh\'s own app there: ••• (top right on the phone page) → "Get the app"; it is in no store, and updates then come from this PC by themselves. On an iPhone "Install the app" puts the page on the home screen.' },
  { about: /(?<!\p{L})(?:notif\w+|benachrichtig\w*|apps?|screen|bildschirm|power button|widget|read my|hey pandesh)(?!\p{L})/iu, say: 'What Pandesh may do on an Android phone, in its app: ••• → "What Pandesh may do on this phone" switches on reading notifications, using the apps the person picks, the power button and "Hey Pandesh". Each is off until then.' },
  { about: /(?<!\p{L})(?:attach\w*|upload\w*|photos?|pictures?|files?|documents?|anh(?:a|ä)ng\w*|datei\w*|bilder?|fotos?)(?!\p{L})/iu, say: 'Attaching: the paper clip at the message box, on the PC and on the phone page; on the PC files can also be dropped or pasted there. Up to 5 files of 10 MB each. The other way, "send it to my phone" puts a file on the paired phone.' },
  { about: /(?<!\p{L})(?:alerts?|notif\w+|benachrichtig\w*|push)(?!\p{L})/iu, say: 'Alerts on the phone: on the phone page ••• (top right) → Alerts on this phone → Turn on alerts. The phone must be on the secure link (Tailscale).' },
  { about: /(?<!\p{L})(?:models?|modelle?|llm|qwen|gemma|muse|brain)(?!\p{L})/iu, say: 'Model: the menu at the bottom right of the message box, or say "switch to" and its name; on the phone page ••• → Model.' },
  { about: /(?<!\p{L})(?:internet|online|offline|globe|web access)(?!\p{L})/iu, say: 'Internet: the globe at the message box switches it on or off for the next messages.' },
  { about: /(?<!\p{L})(?:permissions?|approv\w*|allow\w*|cards?|auto(?: mode)?|plan only|full access|erlaub\w*|genehmig\w*)(?!\p{L})/iu, say: 'Permissions: the menu under the message box (Ask, Auto, Plan only); all of them in Settings → Permissions.' },
  { about: /(?<!\p{L})(?:folders?|workspace|ordner)(?!\p{L})/iu, say: 'Folder: the folder button under the message box ("No folder") picks the one Pandesh works in. Without a folder it can still read on this PC; changes ask.' },
  { about: /(?<!\p{L})(?:reminders?|schedul\w*|jobs?|automations?|routines?|recurring|erinnerung\w*|geplant\w*)(?!\p{L})/iu, say: 'Reminders and planned jobs: just ask for one in the chat. They stand under Work → Scheduled; the Running window on the start screen shows the next one.' },
  { about: /(?<!\p{L})(?:tasks?|board|stale|old (?:ones|items|entries)|clean ?up|clear|close|cancel|aufgaben?)(?!\p{L})/iu, say: 'Old tasks and reminders: Work → Close or Cancel at each one, and "Clear" for those that ended; on the phone page under Tasks.' },
  { about: /(?<!\p{L})(?:stop\w*|halt|pause\w*|anhalten)(?!\p{L})/iu, say: 'Stopping: Stop at the message box ends the running task. "Stop everything" halts all work and all planned jobs until it is resumed.' },
  { about: /(?<!\p{L})(?:voice|speak\w*|talk\w*|listen\w*|microphone|mic|wake ?word|jarvis|stimme|sprechen)(?!\p{L})/iu, say: 'Voice: Space or the Talk button on the start screen, or say "Hey Jarvis" on the PC ("Hey Pandesh" works in the Android app only). Which voice speaks: Settings → Voice. On the phone page the microphone needs the secure link (Tailscale).' },
  { about: /(?<!\p{L})(?:gmail|google|calendar|e-?mail|accounts?|connect\w*|kalender|verbind\w*)(?!\p{L})/iu, say: 'Google accounts (mail, calendar, drive): Settings → Connections. More than one can be connected.' },
  { about: /(?<!\p{L})(?:skills?|learn\w*|lern\w*)(?!\p{L})/iu, say: 'Skills: Settings → Skills shows what Pandesh learned and how.' },
  { about: /(?<!\p{L})(?:memor\w*|remember\w*|second brain|notes?|gedächtnis|notizen?)(?!\p{L})/iu, say: 'Memory: Second Brain, opened with Ctrl K; "remember that ..." and "forget ..." work in the chat.' },
  { about: /(?<!\p{L})(?:calls?|calling|call me|whats ?app|telegram|sms|anruf\w*|anrufen)(?!\p{L})/iu, say: 'Not there yet: Pandesh cannot make phone calls and is not connected to WhatsApp, Telegram or SMS. What does reach the person on the way: alerts on the phone page (••• → Alerts on this phone), also for reminders and for a question that waits.' },
];

/** Asked about using Pandesh: how, where, whether. */
const ASKS = /\b(?:how (?:do|can|would|to)|where(?:'s| is| are| do| can| did)?|which (?:menu|button)|what (?:is|are|does) (?:the|this|that) (?:button|menu|icon|globe|window)|can (?:i|you|pandesh)|could (?:i|you)|do(?:es)? (?:you|pandesh) (?:have|support)|is there|are there|link|install|set ?up|pair\w*|connect|turn (?:on|off)|enable|disable|feature|settings?|change|switch|find)\b|(?<!\p{L})(?:wie|wo|kann ich|kannst du|gibt es|einstellen|verbinden|einrichten)(?!\p{L})/iu;
/** Words that make it a question about something else: a file, a page or a program named in it. */
const ABOUT_ELSE = /\b[\w-]+\.(?:csv|xlsx?|docx?|pdf|txt|json|py|ts|js|html?)\b|https?:\/\//i;
export const GUIDE_AT_ONCE = 3;

/** The lines for one message, or null. The rule comes with them: what is not in a line is not claimed. */
export function guideFor(message: string): string | null {
  const text = String(message ?? '').trim();
  if (!text || text.length > 400 || ABOUT_ELSE.test(text) || !ASKS.test(text)) return null;
  const lines = GUIDE.filter((g) => g.about.test(text)).slice(0, GUIDE_AT_ONCE);
  if (!lines.length) return null;
  return `ABOUT PANDESH ITSELF (read off its real screens; use it only if the user asks about using Pandesh):\n${lines.map((l) => `- ${l.say}`).join('\n')}\nSay only what stands here or what a tool shows. No app, menu, link or feature from memory: if it is not here, say that you do not know whether Pandesh has it.`;
}
