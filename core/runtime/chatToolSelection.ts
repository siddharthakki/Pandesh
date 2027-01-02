/**
 * Task-aware tool selection for the chat engine.
 *
 * Every request used to carry all ~79 tool definitions (~52K characters, ~12K tokens) before any history. With the
 * system prompt that was ~17.4K prompt tokens for "what is 17 times 23", 6-7 s of prompt processing on the first call
 * of a turn, and a long conversation ran out of the 32K window (D15). The model also had to choose among tools that
 * had nothing to do with the request.
 *
 * Selection is deterministic and conservative:
 *  - BASE tools (time, arithmetic, the selected folder, the task record and request_tools) are always offered;
 *  - a group is offered when the request, the previous user message, or a tool used in the last few turns of this
 *    conversation points at it (recall over precision: an extra group costs size, a missing one costs the task);
 *  - a tool this module does not know is always offered, so a new tool never silently disappears;
 *  - everything else stays executable and can be added during the turn with request_tools.
 * Governance is unchanged: the hidden tools are the same objects, with the same approvals, Plan Only wrapping and
 * receipts, offered later.
 */

export interface ToolGroup {
  /** Build 310: at most eight words, what the request_tools description lists per group (the full purpose comes back from request_tools with an empty list). */
  short: string;
  /** The full line, returned by request_tools when it is called with no groups. */
  purpose: string;
  /** Request wording that points at the group. */
  pattern: RegExp;
}

import { THE_WAY } from './dayQuestion';
import { longOrderBench, onWorkbench, workbenchFor } from './drawnWork';
import { asksAboutThings, changesSomething, thingToMake, toolsForMaking, type Making } from './makingThing';
import { BUILD_WEB_REQUEST, asksToMakeSomething, remindsAtATime, suppliesItsOwnData } from './makeIntent';
import { asksWhatIsInFront } from './screenClaims';
import { appNamedForWork } from './appNames';
import { asksAboutOfficeFile } from './officeLook';

/** Drawing in a Windows drawing app ("open paint and draw a house", "draw it in Paint"). */
export const DRAW_IN_APP = /\b(?:(?:open|in|using|with|into)\s+(?:ms\s*|microsoft\s+)?paint\b|paint\s*(?:app|\.exe)\b|mspaint)\b/i;

/** Volume, mute, brightness, media keys and "play music / a video" (core/runtime/windowsControls.ts). */
export const CONTROLS_PATTERN = /\b(?:volume|un-?mute|mute|louder|quieter|softer|sound (?:up|down|off|on)|turn (?:it|the sound|the music) (?:up|down)|brightness|brighter|dimmer|dim (?:the|my) (?:screen|monitor|display)|(?:play|put on|start)\s+(?:(?:me|us)\s+)?(?:some|a|an|the|my|that|this)?\s*(?:music|songs?|tracks?|playlists?|albums?|videos?|podcasts?|radio|lo-?fi|mix)|play\b[^.?!]{0,60}\bon youtube|youtube\b[^.?!]{0,60}\bplay|(?:pause|resume|stop)\s+(?:the\s+)?(?:music|song|track|video|playback|podcast)|(?:next|previous|skip(?: this)?)\s+(?:song|track))\b/i;

/**
 * Every everyday name of the day's briefing, English and German. "My brief for the designer" and the German "Brief" (a letter) are
 * texts, not the briefing.
 */
const BRIEFING_WORDS = new RegExp([
  String.raw`\b(?:briefing|brief\s+me|(?:morning|evening)\s+(?:summary|update|brief|overview)|(?:daily|today'?s)\s+(?:brief|summary|overview|update)|what'?s\s+on\s+(?:today|my\s+day)|(?:how\s+does\s+my\s+day\s+look|what\s+does\s+my\s+day\s+look\s+like))\b`,
  String.raw`\bmy\s+brief\b(?!\s+(?:about|on|from|to|by|with|and)\b|\s+for\s+(?!today\b|the\s+day\b|this\s+morning\b))`,
  String.raw`\b(?:tages|morgen)(?:ü|ue)berblick\b|\btages(?:zusammenfassung|briefing|(?:ü|ue)bersicht)\b|(?:ü|ue)berblick\s+(?:ü|ue)ber\s+(?:den|meinen)\s+(?:heutigen\s+)?tag\b|\bwas\s+(?:steht|liegt)\s+(?:bei\s+mir\s+)?heute\s+(?:bei\s+mir\s+)?(?:alles\s+)?an\b|\bwie\s+sieht\s+mein\s+tag\s+(?:heute\s+)?aus\b`,
].join('|'), 'i');
const DAILY_BRIEF_NAME = /\bdaily\s+(?=(?:brief(?:ing)?|summary|overview|update)\b)/gi;

export const TOOL_GROUPS: Record<string, ToolGroup> = {
  files_more: {
    short: 'other drives, duplicates, hashes, PDF merge',
    purpose: 'projects and repositories, other folders and drives, duplicate files, learned file-organizing spells (forge_spell rehearses a typed spell on example folders; preview_spell and cast_spell run the owner-activated version on a folder, no model needed), file checksums (SHA-256 of a file), merging PDFs and taking pages out of a PDF, permission to search outside the selected folder',
    pattern: /\b(?:(?:merge|combine|join|split|extract|take|pull|copy)\b[^?!]{0,60}pdfs?\b|pdfs?\b[^.?!]{0,60}\b(?:merge|combine|join|split)\b|(?:annotate|highlight|comment on|add (?:a )?(?:note|comment))\b[^?!]{0,60}pdfs?\b|pdfs?\b[^?!]{0,60}\b(?:annotat\w*|highlight\w*)\b|pdf pages?|pages? \d+(?:\s*(?:-|to|and)\s*\d+)? (?:of|from|out of) [^.?!]{0,40}\bpdf)|\b(?:checksums?|file hash(?:es)?|hash of (?:a |the |this )?(?:file|download|installer)|sha-?(?:1|256)|md5|verify (?:a |the |this )?(?:download|installer|file)|spells?|forge_spell|preview_spell|cast_spell|alternatives?|(?:ways|options) to (?:organi[sz]e|sort|arrange)|multiverse|preview_alternatives|projects?|repos?|repositor(?:y|ies)|drives?|duplicates?|across (?:my|the)|outside|other folders?|whole (?:pc|computer|disk)|search (?:my|the) (?:pc|computer|disk|drive))\b|\b[a-z]:\\/i,
  },
  pc: {
    short: 'disks, hardware, processes, screen, apps, updates',
    purpose: 'this PC: disks and free space, hardware and GPU, processes, services and listening ports, screen and windows (screenshot, list, click and type in apps), installed software and where an app is, available software updates and what Pandesh can do',
    // Locating an app: "find/where … app|program" (not "write a program"), and a short "where is X?" question.
    pattern: /\b(?:pc|computer|machine|laptop|hardware|specs?|disks?|drives?|free space|(?<!cloud |online )storage|ram|cpu|gpu|vram|nvidia|processes?|services?|ports?|graphics cards?|processor|cpu tempw*|usb|wi-?fi|uptime|fans?|displays?|monitors?|ssds?|nvme|network adapters?|adapters?|ip addresses?|how hot|screen(?:shot)?|desktop|windows? (?:list|open)|(?:open|running) (?:apps?|programs?|windows?)|(?:apps?|programs?) (?:are |is |do i have |have an )?(?:open|running)|connected accounts?|accounts? (?:are )?connected|click(?:s|ing)?|double-click|keyboard|keystrokes?|mouse|notepad|file explorer|windows explorer|explorer window|type (?:in|into)|press (?:the )?(?:key|button)|window titled|ui automation|installed|install|software|utilit(?:y|ies)|setup|diagnos\w*|capabilit(?:y|ies)|what can you do|can you (?:see|read|hear)|vision|which tools|updates?|outdated|upgrades?|versions? (?:of|number)|(?:app|software|windows|driver|program|browser|bios|firmware) versions?|[\w-]+\.exe)\b|\b(?:where|find|locate)\b[^.?!]{0,40}\b(?:apps?|applications?|programs?)\b|^\s*(?:(?:hey|ok|so)[\s,]+)?(?:pandesh[\s,]+)?where(?:'s|\s+is|\s+are)\s+(?:the\s+|my\s+)?[\w.+-]+(?:\s+[\w.+-]+)?\s*[?.!]*\s*$/i,
  },
  controls: {
    short: 'volume, brightness, music, videos',
    purpose: 'Windows controls, each read back: master volume and mute (windows_volume), screen brightness (windows_brightness), media keys play/pause/next/previous/stop (windows_media_key), and playing music or a video from a file or the first YouTube result, checked by the audio meter (play_media)',
    pattern: CONTROLS_PATTERN,
  },
  bots: {
    short: 'the owner\'s Bots',
    purpose: "the owner's Bots (Inbox Assistant, PC Manager, AI Scout, Pandesh Engineer): ask one, create one, give one a recurring routine, pause or resume",
    pattern: /\b(?:bots?|inbox assistant|pc manager|ai scout|pandesh engineer|engineer|automations?|every (?:morning|evening|night|day|week|weekday|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|each (?:morning|evening|day|week)|daily|weekly|monitor(?:ing)?\s+(?:my|the|our|all|any|this|these|installed|new|for|local|software|updates?|email|e-mail|inbox)|keep an eye on|keep track of|follow new|watch for|recurring|routines?)\b|\b(?:why is|why does|what(?:'s| is) wrong with|what(?:'s| is) missing (?:for|in)|which features)\b[^.?!]{0,60}\bpandesh\b|\bpandesh\b[^.?!]{0,40}\b(?:slow|broken|fail(?:s|ed|ing)?|crash\w*|source code|codebase|commits?|architecture)\b/i,
  },
  projects: {
    short: 'projects, tasks and Google Tasks',
    purpose: "Pandesh's Projects workspace and Google Tasks: create a project with tasks, list saved projects, list, add and complete Google Tasks; make a small tracker app (create_personal_app: tables, forms, totals, opened in its own window); connect one app's table to feed another's (connect_apps: typed, updates downstream when the source changes)",
    // F13e: "current project tasks" did not offer list_projects, and the model went through the folder running tests.
    // Personal Context mission: task wording (TSK-001..025) — create/add/mark/move/rename/reopen a task, deadlines, overdue.
    pattern: new RegExp(/\b(?:google tasks?|tasks?|to-?dos?|checklist|overdue|deadlines?|due (?:today|tomorrow|this week|next week|on|by))\b|\b(?:create|new|add|start|set up|make)\b[^.]{0,40}\bprojects?\b|\bprojects?\s+(?:workspace|named|called|with|tasks?|status|list)\b|\b(?:my|saved|list|show|current|open|active|all)\s+projects\b|\bprojects workspace\b|\b(?:current|open|pending)\s+(?:project\s+)?tasks\b/i.source + '|' +
      // P2 scratch run: "Make two small apps ... then connect_apps" selected nothing, so Qwen4 wrote HTML files instead.
      /\b(?:make|build|create|set up)\b[^.]{0,30}\bapps\b|\bconnect\b[^.]{0,40}\bapps?\b|\bconnect_apps\b|\bcreate_personal_app\b|\bpersonal apps?\b/i.source + '|' + /\b(?:(?:make|build|create|set up|start)\s+(?:me\s+)?(?:an?\s+|my\s+)?(?:small\s+|simple\s+|little\s+)?(?:app|tracker)|(?:app|tracker)\s+(?:to|for)\s+(?:track|keep|manage|record|log)|(?:tournament|league|fixtures?|standings|scoreboard|expense (?:tracker|log)|budget tracker))\b/i.source, 'i'),
  },
  models: {
    short: 'local Ollama models: list, pull, delete',
    purpose: 'local AI models in Ollama: list, pull, unload, delete',
    // Build 320 (E8): "model" alone (a business model, a role model, a car model) no longer points here; an AI model does.
    pattern: /\b(?:ollama|llms?|gemma\w*|qwen\w*|llama\w*|mistral|deepseek|gguf|quantiz\w*)\b|\b(?:ai|local|language|installed|loaded|downloaded|open[- ]?(?:source|weights?)|vision|embedding|reasoning|coding|chat|your|my)\s+models?\b|\bmodels?\s+(?:(?:are|is)\s+)?(?:installed|loaded|running|in use|on (?:this|my) (?:pc|computer|machine|gpu))\b|\b(?:which|what)\s+models?\s+(?:are|is|do|does|can|should)\s+(?:you|i|we|pandesh)\b|\b(?:pull|unload|delete|remove|download|switch|change)\s+(?:the\s+|a\s+|that\s+|this\s+)?models?\b/i,
  },
  documents: {
    short: 'PDF, Word, Excel, OCR, Google Drive, pictures',
    purpose: 'documents: prove the figures of a report or answer against their source lines and spreadsheet cells (prove_figures: Core reads each source and recomputes; the person can click a figure to its source), read PDFs, Word and spreadsheets, OCR scans, search and read files in Google Drive, export a PDF report, create verified Word/Excel/PowerPoint files; edit an existing Office file in the real Word/Excel/PowerPoint app and save a verified copy (office_app_edit); download a file from a web address into a folder and measure its SHA-256 (download_file); look at a picture, audio or video file on this PC (media_inspect with a question: a local vision model reads it)',
    pattern: /\b(?:in|into|with|using|open)\s+(?:microsoft\s+)?word\b|\bmicrosoft\s+word\b|\b(?:pdfs?|docx?|word documents?|google[- ]?drive|gdrive|drive|excel|xlsx|spreadsheets?|budgets?|powerpoint|pptx|presentations?|slide ?decks?|decks?|invoices?|receipts?|statements?|contracts?|scan(?:s|ned)?|ocr|cv|report|documents?|download(?:s|ed|ing)?|checksums?|sha-?(?:1|256))\b|\b[\w-]+\.(?:png|jpe?g|gif|bmp|webp|tiff?|mp4|mov|mkv|wav|mp3|m4a|flac)\b|\b(?:pictures?|images?|photos?|screenshots?)\b[^.?!]{0,40}\b(?:show|shows|say|says|written|text|read|see|contains?)\b|\b(?:what|which)\b[^.?!]{0,30}\b(?:in|on)\s+(?:the|this|that)\s+(?:picture|image|photo|screenshot)\b/i,
  },
  images: {
    short: 'create or edit images',
    purpose: 'create or edit images with the local image tools',
    pattern: /\b(?:images?|photos?|pictures?|pics?|artwork|illustrations?|drawings?|draw|render|wallpaper|logo|comfyui)\b/i,
  },
  '3d': {
    short: 'Blender 3D: model, animate, render',
    purpose: '3D work in Blender: create and change objects, materials and textures, lights, camera, keyframe animation, renders and preview videos, and GLB/glTF/OBJ/FBX/STL exports, each checked by reopening the saved files (blender_run, blender_inspect, blender_resume_jobs)',
    pattern: /\b(?:blender|3d|3-d|three[- ]d|\.?blend|glb|gltf|fbx|stl|meshes|mesh|low[- ]?poly|keyframes?|turntable|flythrough|rigs?|rigging|game assets?|animat\w*|render\w*|3d scenes?|scenes? in blender)\b/i,
  },
  web: {
    short: 'web search with sources and links',
    purpose: 'search the public web and official sources, with links',
    pattern: /\b(?:search|web|online|internet|google|look (?:it )?up|look for|tutorials?|guides?|latest|current|news|official|sources?|websites?|links?|urls?|jobs?|vacanc\w*|research|reddit|youtube|subtitles?|transcripts?|recommend\w*|compar(?:e|ison|ing)|alternatives?|which (?:one )?(?:should|do) (?:i|we)|what (?:would|do) (?:you|u) (?:go for|pick|choose|buy|use)|worth (?:it|buying|getting))\b|https?:\/\//i,
  },
  browser: {
    short: 'open and check web pages, run built ones',
    purpose: 'open a web page in the browser and inspect what it says; run a page or game you built and check that it works (verify_web_artifact)',
    pattern: /\b(?:browser|browse|web ?pages?|websites?|open (?:the |that |this )?(?:site|page|link|url)s?)\b|\bhttps?:\/\/\S+|\b(?:fill(?:\s+in)?|submit)\b[^.?!]{0,40}\b(?:web\s*)?forms?\b|\b(?:sign|log)\s*in\b[^.?!]{0,40}\b(?:page|site|portal|account)\b/i,
  },
  email: {
    short: 'Gmail: search and read mail and attachments',
    purpose: 'Gmail: search and read email, attachments, invoices and documents in it',
    pattern: /\b(?:e-?mails?|mail|gmail|posteingang|(?<![\\/_-])inbox(?![-_.]\w)(?!['"`’”]?\s+(?:folder|directory|dir)\b)(?<!\b(?:folder|directory|dir)\s+(?:called\s+|named\s+)?['"`‘“]?inbox)|mails|senders?|(?:wrote|write|written) to me|unread (?:messages?|mails?)|messages? (?:from|about|had|with)|drafts?|replies|reply to|newsletters?|attachments?)\b|\b(?:invoices?|receipts?|bills?|rechnung\w*)\b[^.?!]{0,60}\b(?:from|von)\s+\w+|\b(?:last|latest|newest|(?:most )?recent|letzten?|neuesten?|jüngsten?)\s+(?:[\w-]+\s+){0,3}?(?:invoices?|receipts?|bills?|[\w-]*rechnung(?:en)?)\b|[\w.+-]+@[\w-]+\.\w+|\b(?:recurring|repeating|regular|monthly|fixed|wiederkehrende\w*|monatliche\w*|laufende\w*)\s+(?:p\w{2,4}ments?|bills?|costs?|charges?|expenses?|debits?|zahlungen|kosten|ausgaben|abbuchungen)\b|\b(?:my|our|all|which|what|any|active|paid|meine?|unsere?|welche)\s+(?:\w+\s+)?(?:subscriptions?|abos?|abonnements?|standing orders?|direct debits?|dauerauftr[äa]ge?|lastschriften)\b|\bfixkosten\b/i, // "inbox" is mail only when it is not a folder on disk (live runs sent "the inbox folder" to Gmail tools)
  },
  // Offered only through request_tools or a direct call (no wording selects them), so a plain question carries none of their definitions.
  revenue: {
    short: 'revenue leads, offers, outreach',
    purpose: 'revenue pipeline: list, record and draft leads, offers and outreach',
    pattern: /(?!)/,
  },
  missions: {
    short: 'long background missions',
    purpose: 'missions: start long multi-step background work or work through a list of jobs, and check, pause, stop or continue it',
    // Only a list of jobs to be worked through selects it; other long work is started through request_tools as before.
    pattern: /\bwork (?:your way )?through (?:this|the|my|these|that|all)\b[^.?!\n]{0,40}\b(?:list|jobs|tasks|items|to-?dos?)\b|\b(?:do|finish|complete|work on) (?:these|the following|all (?:of )?(?:these|the))\b[^.?!\n]{0,30}\b(?:jobs|tasks|items|to-?dos?)\b[^.?!\n]{0,40}\b(?:one (?:after another|by one|at a time)|overnight|tonight|for hours)\b|\b(?:list of (?:jobs|tasks)|task list)\b[^\n]{0,80}\b(?:overnight|for hours|one (?:after another|by one)|do (?:them all|all of them))\b|\b(?:continue|stop|pause|add (?:this |it )?to) the list\b|\barbeite?\b[^.?!\n]{0,40}\bliste\b[^.?!\n]{0,20}\bab\b/i,
  },
  // Build 316: writing a mail and organizing the inbox are separate groups. "Draft a polite email" offered all 13 Gmail tools
  // (about 13K characters); writing needs the draft tools plus search and read-thread to find what it answers.
  email_write: {
    short: 'Gmail: write and send drafts',
    purpose: 'Gmail: write a draft, reply to or forward a mail, send a draft',
    pattern: /\b(?:draft|compose|reply|respond|send|sent|forward|e-?mail(?:ed)?\s+(?:the|this|that|it|him|her|them|my|an?))\b/i,
  },
  email_manage: {
    short: 'Gmail bulk organizing, long mail tasks',
    purpose: 'Gmail: organize the inbox in bulk (labels, archive, cleanup), long multi-batch mail tasks',
    pattern: /\b(?:organi[sz]e|clean ?up|declutter|sort|label|archive|unsubscribe|bulk|sweep|tidy)\b/i,
  },
  calendar: {
    short: 'Google Calendar events and availability',
    purpose: 'Google Calendar: events, availability, create or change an event',
    pattern: /\b(?:calendar|kalender|meetings?|events?|appointments?|termine?|besprechung\w*|availability|free (?:slot|time|on|for)|(?:am|are|is) i free|booked|double-booked|conflicts?|conflicting|clash(?:es|ing)?|overlap(?:s|ping)?|blocked|gap between|timetable|diary|agenda|schedule|invites?)\b/i,
  },
  memory: {
    short: 'remember and forget facts about the user',
    purpose: 'durable memory: remember, recall or forget facts about the user; decisions with their evidence (record_decision, recall_decisions: why something was chosen, whether its sources changed)',
    pattern: /\b(?:why did (?:we|i) (?:choose|pick|decide|buy)|decisions?|decided|record_decision|recall_decisions|remember|memor(?:y|ies|i[sz]e)|forget|recall|about me|preferences?|(?:store|save|note) (?:that|this|it)|keep (?:that|this) (?:for|about)|keep (?:that |this |it )?in mind|from now on|going forward|next time|in (?:the )?future|don'?t over-?engineer|stop (?:asking|explaining)|keep (?:it|answers|replies) (?:short|simple|brief)|future (?:chats?|conversations?|sessions?))\b/i,
  },
  reminders: {
    short: 'reminders and quick notes',
    purpose: 'reminders and quick notes',
    pattern: /\berinner(?:e|t?)?\s+mich\b(?=.*\b(?:um|an|am|morgen|heute|in|daran|nächste\w*)\b)(?<!\bich\s+erinnere\s+mich)|\berinnerungen\b|\b(?:remind\w*|reminders?|notes?|jot|log (?:my|the|a) |journal|diary|mood|write (?:this|that|it) down|alarm|nudge)\b/i,
  },
  scheduling: {
    short: 'scheduled tasks, commitments, follow-ups',
    purpose: 'scheduled and recurring tasks, commitments and follow-ups',
    pattern: /\b(?:schedul\w*|every (?:day|week|month|morning|evening|night|hour|monday|tuesday|wednesday|thursday|friday|saturday|sunday|weekday|(?:\d+|few|two|three|four|six|ten|fifteen|thirty) (?:minutes?|hours?|days?))|(?:on )?weekdays|hourly|as soon as|whenever|(?:tell|let|notify|warn|alert|message|ping) me (?:know )?(?:when|if|once|before)|when(?:ever)? (?:an?|the|my|someone|somebody|there(?:'s| is))\b[^.?!]{0,60}\b(?:comes?|arrives?|changes?|appears?|lands?|cancel\w*)|keep (?:track|an eye|watch\w*)|(?:minutes|hours?) before (?:each|every|my)|sobald|jede[nrs]?|alle (?:\d+|paar|zwei|drei) (?:minuten|stunden|tage)|werktags|daily|weekly|monthly|recurring|commitments?|promis\w*|follow[- ]?ups?|chase|deadlines?|due)\b/i,
  },
  household: {
    short: 'bills, warranties, renewals, PC organizing',
    purpose: 'household routines, bills, warranties, renewals, organizing the PC',
    pattern: /\b(?:routines?|bills?|obligations?|warrant(?:y|ies)|renewals?|household|organi[sz]e|jugaad|shopping|receipts?|invoices?|rechnung\w*|quittung\w*|kassenbon\w*|grocer(?:y|ies)|pantry|contracts?|budgets?|einkaufs?\w*|vorrat\w*|vertr(?:ag|äge)\w*|haushalt\w*)\b/i,
  },
  wish: {
    short: 'wishes: earn money for a goal',
    purpose: 'wishes: earn the money for something the user wants (goal, deliverable, orders, money records)',
    pattern: /\b(?:wish(?:es)?|wish list|earn (?:the )?money|side (?:income|business)|start (?:a|my) business|sell (?:my|online)|deliverables?)\b/i,
  },
  plan: {
    short: 'step-by-step execution plans',
    purpose: 'a step-by-step execution plan checked against what Pandesh can do',
    pattern: /\b(?:plan|step[- ]by[- ]step|phases?|roadmap)\b/i,
  },
  coding: {
    short: 'commands, scripts, tests, installs, code',
    // run_checks is chat's terminal. Scratch check of PR #242 (2026-12-08): "run this command and show me its output" and
    // "install the npm package is-number" did not offer it, so the model refused or went to the browser and the app launcher.
    purpose: 'the terminal in the selected folder: run a command there and read its output (PowerShell, CMD, npm, pip, python, git, scripts, tests, builds, project-local installs); delegate a code change to OpenCode',
    pattern: /\b(?:code|coding|bugs?|tests?|failing|defects?|refactor|compile|build|function|opencode|lint|typecheck|scripts?|commands?|command[- ]line|cmd|powershell|pwsh|bash|shell|terminal|console|npm|npx|pnpm|yarn|pip3?|python3?|pytest|node(?:\.?js)?|git|venv|packages?|dependenc(?:y|ies)|(?:un|re)?install\w*|execute)\b|\brun\b[^.?!]{0,40}\b(?:it|this|that|program|file)\b|\.(?:js|ts|tsx|py|java|cs|go|rs|ps1|bat|cmd|sh)\b/i,
  },
  dev_stories: {
    short: 'development stories',
    purpose: 'development stories for the dev team: plan, dispatch, review, retry, status',
    pattern: /\b(?:dev(?:eloper)? stor(?:y|ies)|stor(?:y|ies)|backlog|sprint|epics?)\b/i,
  },
  briefing: {
    short: 'daily briefing',
    purpose: 'the daily briefing: what is on today',
    pattern: BRIEFING_WORDS,
  },
  printing: {
    short: 'print a picture or document',
    purpose: 'print a picture, a PDF or a text file on paper; list the printers, print a test page',
    pattern: /\b(?:re)?print\w*\b|\b(?:aus|ge)?druck\w*\b/i,
  },
  phone: {
    short: 'the phone: notifications, apps, files',
    purpose: "the person's phone: read its notifications, look at and use the apps they allowed, put a file on it",
    pattern: /\b(?:phone|mobile|smartphone|android|iphone|notifications?|benachrichtigung\w*|(?:mein|dem|am|vom|aufs)\w*\s+handy|handys?\s+app)\b/i,
  },
  skills: {
    short: 'find, read or write procedures',
    purpose: 'skills: find a written procedure for a kind of work, read it, or save a draft of a better one for the owner to review',
    pattern: /\b(?:skills?|playbooks?|procedures?|checklists?|work ?flows?|best practices?|step[- ]by[- ]step (?:method|guide)|how (?:do|should) (?:we|i|you) usually|template for)\b/i,
  },
  providers: {
    short: 'model providers and API keys status',
    purpose: 'which model providers and API keys are configured and usable (never shows a key): local Ollama, cloud providers, the free cloud model',
    pattern: /\b(?:api[- ]?keys?|providers?|cloud (?:model|provider|fallback|key)s?|openrouter|orcarouter|credentials?|endpoint|connections?|which (?:models?|keys?) (?:are|is) (?:set up|configured|connected))\b/i,
  },
  agents: {
    short: 'hand work to specialist agents',
    purpose: "hand work to Pandesh's specialist agents (Coding, Research, Operations, Personal, Reviewer, Skill Engineering) and get their result",
    pattern: /\b(?:delegate|hand (?:it|this|that) (?:off|over)|agents?|specialists?|(?:research|coding|operations|personal) (?:agent|team)|my team|ask (?:the )?(?:research|coding|operations)|have (?:the )?(?:research|coding|operations))\b/i,
  },
  workshop: {
    short: '3D models, simulations, web pages, slideshows',
    purpose: 'the Workshop: build an interactive 3D model, run a simulation, design a simple web page or make a video slideshow from pictures; change it (make it vertical), pull it apart, rotate it, play or pause it, preview it on a phone, export a GLB, show earlier versions',
    pattern: /\b(?:3-?d|three[- ]d|workshop|scenes?|assembl(?:y|ies)|gears?|gearbox|mechanism|mechanical|exploded?|explode|pull (?:it|them|this) apart|take (?:it|them) apart|put (?:it|them) back|reassembl\w*|rotate|turntable|label (?:the )?(?:components|parts)|components?|glb|gltf|export (?:the |this |it )?model|full[- ]?screen|previous version|undo that|simulat\w*|queues?|serving counters?|(?:another|second|extra) counter|arrival rate|waiting times?|pause (?:the |it)|speed (?:it |the simulation )?up|landing pages?|web ?pages?|home ?pages?|page design|mock-?ups?|headings?|contact button|hero section|call[- ]to[- ]action|(?:on|for) (?:a )?(?:phone|mobile|tablet)|show (?:me )?the code|slide ?shows?|promo(?:tional)? (?:video|clip|reel)s?|reels?|make it (?:vertical|square|landscape|portrait)|vertical|portrait|9:16)\b/i,
  },
  // Live acceptance "switch the voice engine to piper" (2026-12-07, 2026-12-08): there was no tool, the model said it has no voice.
  voice: {
    short: 'the speaking voice',
    purpose: 'the voice Pandesh speaks with: see or change the speaking voice engine (piper, pocket, kokoro, voice studio)',
    pattern: /\b(?:voice (?:engine|model|settings?)|speaking voice|tts|text[- ]to[- ]speech|piper|kokoro|pocket ?tts|voice ?studio|omnivoice)\b|\b(?:switch|change|set|use)\b[^.?!]{0,30}\bvoice\b/i,
  },
  // Owner 2026-12-25: "my financial advisor, tax advisor, investment advisor, germany expert". Bare "share", "return", "stop" and "fund" stay out: they
  // mean something else in most requests.
  finance: {
    short: 'German tax, loans, investing',
    purpose: 'German tax and money sums with the official yearly figures: income tax, deductions, tax on gains and ETFs, loans, savings plans, size of a trade, a trading rule tested against holding, a practice account with play money',
    pattern: /\b(?:tax(?:es|able|ed)?|vat|deductibles?|allowances?|etfs?|stocks?|shares of|dividends?|capital gains?|invest(?:ing|ments?|ors?|ed)?|portfolio|brokers?|mortgages?|loans?|savings? (?:plans?|rate)|pensions?|retire(?:ment)?|trad(?:e|es|ing) (?:idea|size|strateg\w*|plan|account)|(?:day|swing|paper)[- ]?trading|(?:practice|paper|demo) (?:account|trades?|money|portfolio)|play[- ]money|gold (?:bars?|coins?|price)|position siz\w*|stop[- ]loss|backtest\w*|\d+[- ]day (?:moving )?averages?|moving averages?|golden cross|buy[- ]and[- ]hold|(?:beats?|better than|versus|vs\.?) (?:just |simply |only )?holding|trading rules?|gross (?:pay|salary)|net (?:pay|salary)|commut(?:e|ing) (?:allowance|costs?)|bank (?:statement|export|csv)s?)\b|(?<!\p{L})(?:\p{L}*steuer(?!(?:e|t|st)(?!\p{L})|ung|gerät)\p{L}*|(?:be|ver)steuert|finanzamt|werbungskosten|pendlerpauschale|freibetr\p{L}*|freistellungsauftr\p{L}*|vorabpauschale|aktien?|depot|sparpl\p{L}*|geldanlage|dividenden?|kredite?|darlehen\p{L}*|baufinanzierung|tilgung|rente|altersvorsorge|kindergeld|elterngeld|brutto|netto|krypto\p{L}*|kontoausz\p{L}*|kontobeweg\p{L}*|handelsstrateg\p{L}*|(?:übungs|muster|demo)(?:depot|konto)\p{L}*|spielgeld|gold(?:barren|münzen?|preis)|gleitende[rn]? durchschnitt\p{L}*|\d+[- ]tage[- ](?:linie|durchschnitt))(?!\p{L})/iu,
  },
  route: {
    short: 'routes',
    purpose: 'how far it is between two places and how long it takes on foot, by bike or by car',
    pattern: THE_WAY,
  },
  weather: {
    short: 'weather and forecast',
    purpose: 'weather and forecast',
    pattern: /\b(?:weather|forecast|temperature|rain\w*|snow\w*|sunny|umbrella|degrees|celsius)\b/i,
  },
  n8n: {
    short: 'local n8n automations',
    purpose: "the owner's local n8n automations: find a workflow, see how it is triggered, run it and read the result",
    pattern: /\bn8n\b|\b(?:run|trigger|execute|start|launch|find|list)\b[^.?!]{0,40}\bworkflows?\b|\bworkflows?\b[^.?!]{0,30}\b(?:in|on|from)\s+n8n\b/i,
  },
  plugins: {
    short: 'plugins (MCP)',
    purpose: 'tools of other programs the person has added as plugins (MCP servers): show them, use one, add or remove a plugin',
    pattern: /\bplug-?ins?\b|\bmcp\b|\bextensions? (?:server|for pandesh)\b/i,
  },
  // Personal Context mission. Recall over precision on WORDS about the user's records (priorities, deadlines, goals, what Pandesh did or
  // stored). Build 310: the bare pronouns i/my/me/we/our/us no longer select it: they matched ~every sentence, so arithmetic and
  // rewriting turns carried three tools (~550 tokens) and lost the plain-chat trim. A learning-on statement about oneself still gets memory (below).
  personal: {
    short: 'priorities, deadlines, Second Brain',
    purpose: "the user's own life and work as Core records it (priorities, deadlines, goals, what Pandesh finished or failed, remembered facts and their source) and their Second Brain (saved notes, documents, promises)",
    pattern: /\b(?:you did|you know|you (?:made|created|finished|did|said|promised|told)|priorit\w*|focus|deadlines?|due|overdue|neglect\w*|goals?|plans?|planned|promis\w*|commitments?|unfinished|finish\w*|complete\w*|decid\w*|decisions?|recommend\w*|saved|notes?|wrote|written|posting|documents?|second brain|remember\w*|earlier|yesterday|last (?:week|time|month)|this week|today|tomorrow)\b/i,
  },
};

/** Offered on every request. */
export const BASE_TOOLS = new Set([
  'request_tools', 'get_system_info', 'resolve_time', 'calculate', 'update_task_outcome',
  // Harness slice (Build 257): the visible step list for multi-step requests.
  'update_plan',
  'list_directory', 'read_file', 'write_file', 'search_files', 'search_content', 'find_files', 'open_local_file', 'open_in_my_browser',
  // Everyday tasks 2026-11-24: renaming a file and opening an app had no tool at all. Two small definitions.
  'move_file', 'copy_file', 'delete_file', 'open_app',
  // Challenge (Project Birch): "When and where is the Project Birch review?" in a new chat searched files and said
  // nothing was known, because recall was only offered when the request said "remember"/"memory". Read-only.
  'memory_recall',
  // Only defined when the message came from a Pandesh window; one small definition, needed for "take me there".
  'navigate_to',
]);

/**
 * A general-knowledge question ("What is the capital of Australia?", "Who wrote Faust?") that points at no tool group
 * needs no file, system or task tools: those definitions cost ~2K prompt tokens on every call of a local model. It
 * keeps the four that answer without a group (time, arithmetic, recall of what the user stored, and request_tools,
 * which adds any group the question turns out to need). Anything that mentions the user's own things, this machine, a
 * file or "now" is not one.
 */
const KNOWLEDGE_QUESTION_START = /^\s*(?:what|who|whom|whose|when|where|why|how|which|explain|define|tell me about)\b/i;
/** A question about what the person has, pays or wrote. Not "my daughter is 9", and not a wish for advice ("what do I cook"). */
const ASKS_OWN = /\b(?:do|did|have|am|was) (?:i|we) (?:still |already |ever |also )?(?:pay|spend|spent|paid|owe|own|have|own|buy|bought|earn|get|got|need to pay|still)\b|\b(?:which|what|how much|how many|where|when)\b[^.?!]{0,40}\b(?:my|our)\b|(?<!\p{L})(?:zahle|bezahle|habe|hatte|kaufe|gebe) ich(?!\p{L})|(?<!\p{L})(?:welche|was|wie viel|wieviel|wo|wann)(?!\p{L})[^.?!]{0,40}(?<!\p{L})(?:mein|unser)\p{L}*/iu;
const NOT_PLAIN_KNOWLEDGE = /\b(?:this|these|those|here|there|my|our|your|me|i|we|file|files|folder|directory|disk|drive|pc|computer|machine|screen|window|app|project|email|mail|calendar|today|tomorrow|yesterday|now|current(?:ly)?|latest|running|installed|remember|remind|note|task|saved|stored)\b/i;
/** A short follow-up to a plain knowledge question ("And in one sentence, what is a hash collision?"): same tools, so the prompt prefix stays cacheable. */
export function continuesKnowledgeQuestion(text: string, previousUserText: string | undefined): boolean {
  const t = text.trim();
  return Boolean(previousUserText) && t.length > 0 && t.split(/\s+/).length <= 14 && !NOT_PLAIN_KNOWLEDGE.test(t) && !FILE_TOKEN.test(t) && isPlainKnowledgeQuestion(previousUserText!);
}
/** Verbs that act on the PC, a file or an app (the old COMMAND_START list without the content verbs). Content verbs (make, add, change, write, show, list, edit, update, fix ...) are left to asksToMakeSomething. */
const ACT_ON_PC_START = /^\s*(?:please\s+|pls\s+|can you\s+|could you\s+)?(?:open|run|start|launch|close|kill|stop|read|find|search|delete|remove|rename|move|copy|send|save|print|install|download|upload|go|navigate|call|check|turn|play|take)\b/i;
/** Words that name a thing the plain-chat trim must not hide tools from: files, this PC, apps, the user's mail, calendar, tasks and stored facts. */
const NOT_PLAIN_THING = /\b(?:this|these|those|here|there|files?|folders?|directory|disk|drives?|pc|computer|machine|screen|window|windows|app|apps|project|projects|e-?mails?|mail|calendar|remember|remind\w*|notes?|tasks?|saved|stored|installed|running|desktop|document|documents)\b/i;
/** The same in German. A list, not a language check: one that is missing costs the tools of that message, so the common words are here. */
const GERMAN_THING = /(?<!\p{L})(?:datei(?:en)?|ordner\p{L}*|verzeichnis\p{L}*|unterordner|laufwerk\p{L}*|festplatte\p{L}*|speicherplatz|rechner|computer|bildschirm\p{L}*|fenster|programme?|projekte?|dokumente?|tabelle|rechnungen|fotos?|bilder|downloads?|desktop|kalender|termine?|notiz(?:en)?|aufgaben?|gespeichert\p{L}*|erinnerungen|hier|diese[rnms]?)(?!\p{L})/iu;
const GERMAN_ACT_START = /^\s*(?:bitte\s+|kannst\s+du\s+|könntest\s+du\s+)?(?:öffne|starte|schließe?|beende|lies|finde|suche?|lösche?|entferne?|benenne?|verschiebe?|kopiere?|sende|schicke?|speicher\p{L}*|drucke?|installiere?|lade|räume?|sortiere?|ordne|erinnere?\s+mich)(?!\p{L})/iu;
/** "Zip the folder trip", "Entpacke fotos.zip": one command does it, so the terminal is there from the first call. Not "what should I pack for my trip". */
const PACKS_FILES = /^\s*(?:please\s+|(?:can|could|would) you\s+(?:please\s+)?)?(?:un)?zip\b|\.(?:zip|7z)\b|\bzip[- ]?(?:files?|archives?|folders?)\b|\b(?:(?:un)?zip|compress|pack|extract|unpack|decompress)\b[^.?!\n]{0,80}\b(?:folders?|files?|director(?:y|ies)|archives?)\b|(?<!\p{L})(?:zippe\p{L}*|(?:ent)?pack\p{L}*|komprimier\p{L}*|entzipp\p{L}*)(?!\p{L})[^.?!\n]{0,80}(?:(?<!\p{L})(?:ordner|datei\p{L}*|verzeichnis|archiv)(?!\p{L})|\.(?:zip|7z|tar)\b)/iu;
const PLAIN_CHAT_MAX_WORDS = 80;
const POSSESSIVE = /\b(?:my|our|mine)\b/i;
/** A first-person statement (no question mark anywhere): with automatic learning on it may state a lasting fact, so the memory tools are offered. */
function statesAboutSelf(text: string): boolean {
  return /\b(?:i|i'm|i've|i'd|my|mine|we|our)\b/i.test(text) && !/\?/.test(text);
}
const FILE_TOKEN = /[\\/]|\b[\w-]+\.[a-z0-9]{2,5}\b/i;
const KNOWLEDGE_TOOLS = new Set(['request_tools', 'resolve_time', 'calculate', 'memory_recall']);
export function isPlainKnowledgeQuestion(text: string): boolean {
  const t = text.trim();
  // "How many rows does customers.csv have?" names a file: it lost every file tool, because only the plain-chat branch looked for one (22 Dec 2026).
  return t.length > 0 && t.split(/\s+/).length <= 25 && KNOWLEDGE_QUESTION_START.test(t) && !NOT_PLAIN_KNOWLEDGE.test(t) && !FILE_TOKEN.test(t);
}

export const NATIVE_GROUP: Record<string, string> = {
  request_search_permission: 'files_more', find_project_roots: 'files_more', find_duplicate_files: 'files_more', file_hash: 'files_more', pdf_merge: 'files_more', pdf_extract_pages: 'files_more', pdf_annotate: 'files_more',
  get_project_context: 'files_more', search_recent_projects: 'files_more',
  list_system_drives: 'pc',
  set_voice_engine: 'voice',
  money_calculator: 'finance', practice_account: 'finance', get_route: 'route',
  // Rarely used (production: revenue 2 calls, missions 16, media_inspect 0) and offered on every turn before. They stay executable: a call to
  // a hidden tool adds its group (piAgentEngine beforeToolCall), and request_tools lists them.
  revenue_list: 'revenue', revenue_record_draft: 'revenue', revenue_record_lead: 'revenue', revenue_record_offer: 'revenue',
  mission_start: 'missions', mission_manage: 'missions',
  media_inspect: 'documents',
  // Build 310: the Google Drive and Google Tasks tools were in no group, so every chat carried their five definitions (~1,480 tokens).
  drive_search: 'documents', drive_read_file: 'documents',
  google_tasks_list: 'projects', google_tasks_create: 'projects', google_tasks_complete: 'projects',
  dev_stories_plan: 'dev_stories', dev_stories_dispatch: 'dev_stories', dev_story_reassign: 'dev_stories',
  dev_story_approve_review: 'dev_stories', dev_stories_stop_all: 'dev_stories', dev_story_retry: 'dev_stories', dev_stories_status: 'dev_stories',
  create_reminder: 'reminders', list_reminders: 'reminders', dismiss_reminder: 'reminders', create_note: 'reminders',
  create_personal_app: 'projects', connect_apps: 'projects',
  forge_spell: 'files_more', preview_spell: 'files_more', cast_spell: 'files_more',
  preview_alternatives: 'files_more', commit_alternative: 'files_more', rollback_alternative: 'files_more',
  record_decision: 'memory', recall_decisions: 'memory',
  prove_figures: 'documents',
  create_commitment: 'scheduling', list_commitments: 'scheduling', update_commitment: 'scheduling',
  schedule_task: 'scheduling', list_scheduled_tasks: 'scheduling', cancel_scheduled_task: 'scheduling',
  create_wish_goal: 'wish', advance_wish: 'wish', wish_status: 'wish', update_wish_goal: 'wish', record_wish_money: 'wish',
  build_wish_deliverable: 'wish', wish_order: 'wish', wish_owner_decision: 'wish',
  get_briefing_data: 'briefing',
  web_research: 'web', agent_reach: 'web',
  run_checks: 'coding', finish_check: 'coding', command_status: 'coding', command_stop: 'coding', command_input: 'coding', delegate_to_opencode: 'coding', delegate_to_coding_agent: 'coding',
  list_printers: 'printing', print_test_page: 'printing', print_file: 'printing',
  send_to_phone: 'phone', phone_notifications: 'phone', phone_apps: 'phone', phone_look: 'phone', phone_act: 'phone', phone_send: 'phone', phone_reply: 'phone',
  delegate_to_agent: 'agents',
  find_skill: 'skills', read_skill: 'skills', propose_skill: 'skills', assess_skill_candidate: 'skills',
  provider_readiness: 'providers',
  software_updates: 'pc', listening_ports: 'pc', find_installed_app: 'pc', installed_programs: 'pc',
  create_project: 'projects', list_projects: 'projects',
  add_task: 'projects', update_task: 'projects', list_tasks: 'projects',
  personal_overview: 'personal', search_second_brain: 'personal', search_chats: 'personal', find_anywhere: 'personal', activity_report: 'personal',
};

/** Governed capability id → group. */
export const CAPABILITY_GROUP: Record<string, string> = {
  'image-studio': 'images',
  'picture-edit': 'images',
  blender: '3d',
  'windows-controls': 'controls',
  filesystem: 'documents',
  'document-tools': 'documents',
  household: 'household',
  'pc-organizer': 'household',
  plan: 'plan',
  wish: 'wish',
  browser: 'browser',
  research: 'web',
  'capability-inventory': 'pc',
  'system-management': 'pc',
  'port-management': 'pc',
  'computer-use': 'pc',
  operator: 'pc',
  'ollama-management': 'models',
  weather: 'weather',
  n8n: 'n8n',
  plugins: 'plugins',
  workshop: 'workshop',
  bots: 'bots',
};

/**
 * Capabilities the bridge selects on almost every request although few requests need them; they are offered only
 * when their group is pointed at (or requested).
 */
const GATED_CAPABILITIES = new Set(['ollama-management', 'capability-inventory']);

export interface CapabilityMark { capabilityId?: string; deferred?: boolean }

/** Gmail tools that write or send one mail. A search for an email does not need their definitions. */
const EMAIL_WRITE_TOOLS = new Set(['gmail_create_draft', 'gmail_send_draft']);
/** Gmail tools that organize the inbox in bulk. Neither a search nor a draft needs them. */
const EMAIL_MANAGE_TOOLS = new Set([
  'gmail_plan_changes', 'gmail_apply_plan', 'gmail_undo_plan',
  'gmail_create_task', 'gmail_task_next_batch', 'gmail_task_status',
]);
/** What writing a mail needs from the reading tools: find the mail it answers and read its thread. */
const EMAIL_WRITE_LOOKUP = ['gmail_search', 'gmail_read_thread'];
/** The email group's own nouns: on their own, in a request to write, they name what is written, not mail to read. */
const MAIL_NOUN = /\b(?:e-?mails?|mails?|gmail|drafts?|replies|reply to|messages?)\b/gi;
/** Calendar words that are only the subject of a message ("declining a meeting"); the rest (calendar, free, invite) ask for it. */
const CALENDAR_SUBJECT_ONLY = /\b(?:meetings?|events?|appointments?|termine?|besprechung\w*)\b/gi;

/**
 * One way to work on web pages. With both sets on offer the model opened a page in the person's Chrome and then once more in the second browser, an Edge
 * window with nothing signed in (chat of 1 January 2027). The second set stays where the first is not: specialists, missions, a PC without the driver.
 */
export function oneBrowser(names: readonly string[]): string[] {
  const has = new Set(names);
  return has.has('operate_browser_open') && has.has('operate_browser_read') && has.has('operate_browser_act') ? names.filter((n) => !/^browser_(?:open_site|goto|read|click|scroll|back|fill|submit|decline_cookies|stop)$/.test(n)) : [...names];
}

export function groupOfTool(name: string, capability?: CapabilityMark): string | null {
  if (BASE_TOOLS.has(name)) return null;
  if (NATIVE_GROUP[name]) return NATIVE_GROUP[name];
  if (EMAIL_WRITE_TOOLS.has(name)) return 'email_write';
  if (EMAIL_MANAGE_TOOLS.has(name)) return 'email_manage';
  if (name.startsWith('gmail_')) return 'email';
  if (name.startsWith('calendar_')) return 'calendar';
  if (name.startsWith('memory_')) return 'memory';
  // The operator's Chrome tools open tabs in the user's own browser: offered with the browser, not with every desktop-app task
  // (Notepad pass 2026-12-13: "type How are you? in Notepad" also ran a Google search for it in the user's Chrome).
  if (name.startsWith('operate_browser_')) return 'browser';
  if (capability?.capabilityId && CAPABILITY_GROUP[capability.capabilityId]) return CAPABILITY_GROUP[capability.capabilityId];
  return null;
}

const FOLDER_WORD = String.raw`(?:folders?|directory|directories|dir|ordner|verzeichnis\w*)`;
const MAIL_OR_CAL = String.raw`(?:e-?mails?|mail|gmail|inbox|posteingang|calendar|kalender|events?|termine?)`;
const DEV_CONTEXT = /\b(?:javascript|typescript|react|vue|angular|node(?:\.?js)?|dom|css|html|callback|listeners?|handlers?|component|stack ?trace|compile[rd]?|my code|the code|function|method|class)\b/i;

/**
 * What the request is ABOUT, for group matching: text that only mentions a mail or calendar word is not asking for the
 * tool. A quoted sentence, a path or file name, "the events folder", a negated "don't check my email" and the word
 * "event" in a JavaScript question are mentions. Only ever removes words before matching, so it can hide a group from
 * the first offer (the model can still ask for it with request_tools); it grants nothing and is not a permission check.
 */
export function scrubMentions(text: string): string {
  let t = text;
  t = t.replace(/`[^`]*`|"[^"]*"|“[^”]*”/g, ' '); // quoted and code spans
  t = t.replace(/[\w.~-]*[\\/][\w.\\/~-]*|\b[\w-]+\.(?:txt|csv|json|md|pdf|docx?|xlsx?|log|ts|js|html?|zip)\b/gi, ' '); // paths, file names
  t = t.replace(new RegExp(String.raw`\b(?:[\w-]+\s+)?(?:ordner|verzeichnis\w*)\s+[\w-]+|\b[\w-]+\s+${FOLDER_WORD}\b|\b(?:folder|directory|dir)\s+(?:called|named)\s+[\w-]+`, 'gi'), ' '); // "the events folder", "im Ordner calendar"
  // "don't check my email or calendar", "please don't summarize my inbox"
  t = t.replace(new RegExp(String.raw`\b(?:don'?t|do not|without|never|no need to|not)\s+(?:\w+\s+){0,2}?(?:my\s+|the\s+)?${MAIL_OR_CAL}(?:\s+(?:or|and)\s+(?:my\s+|the\s+)?${MAIL_OR_CAL})*`, 'gi'), ' ');
  if (DEV_CONTEXT.test(t)) t = t.replace(/\b(?:events?|inbox|mail)\b/gi, ' '); // JavaScript events, an inbox button
  return t;
}

/** Groups whose words ("inbox", "events", "mail") are also everyday words for files and code; the rest match the raw text. */
const MENTION_SENSITIVE = new Set(['email', 'calendar']);

export function groupsForText(text: string): Set<string> {
  const groups = new Set<string>();
  if (!text) return groups;
  const asked = scrubMentions(text);
  for (const [group, spec] of Object.entries(TOOL_GROUPS)) if (spec.pattern.test(MENTION_SENSITIVE.has(group) ? asked : text)) groups.add(group);
  // "daily" in "my daily brief" is the brief's name, not a Bot's routine: with the Bots offered the model asked for a Bot that was not there.
  if (groups.has('briefing')) for (const g of ['bots', 'scheduling']) if (groups.has(g) && !TOOL_GROUPS[g].pattern.test(text.replace(DAILY_BRIEF_NAME, ' '))) groups.delete(g);
  if (asksWhatIsInFront(text)) groups.add('pc');
  // Any app installed here counts as "this PC", not only the ones the wording above names.
  if (appNamedForWork(text)) groups.add('pc');
  // Build 255: a page, site or game to build is checked by running it, which lives in the browser group.
  if (BUILD_WEB_REQUEST.test(asked)) groups.add('browser');
  // Owner run 2026-12-03: "open paint and draw a nice mountain scene" got an Image Studio picture instead of a drawing in
  // Paint. Drawing IN an app is operator work; the image tools stay only when a generated image is asked for by name.
  if (DRAW_IN_APP.test(asked) && !/\b(?:generate|ai|image studio|comfyui|photo-?realistic)\b/i.test(asked)) { groups.delete('images'); groups.add('pc'); }
  return groups;
}

/** A request that plainly asks Pandesh to make something in the Workshop: a 3D model, a simulation or a page. */
export const BUILD_3D_REQUEST = /\b(?:build|make|create|model|design|construct|generate)\b[^.?!]{0,80}\b(?:3-?d|three[- ]d|assembl(?:y|ies)|gears?|gearbox|mechanism|mechanical|model of)\b|\b(?:3-?d|three[- ]d) model\b|^\s*(?:please\s+)?(?:run\s+(?:a\s+)?)?simulat\w*\b|\b(?:build|make|create|design|generate|draft)\b[^.?!]{0,60}\b(?:landing pages?|web ?pages?|home ?pages?|page with)\b|\b(?:build|make|create|render|generate|put together)\b[^.?!]{0,60}\b(?:slide ?shows?|promo(?:tional)? (?:video|clip|reel)s?|video from)\b/i;

export interface ToolSelectionInput {
  requestText: string;
  /** The user's previous message in this conversation, for short follow-ups ("now make it a PDF"). */
  previousUserText?: string;
  /** Tools that ran in the last few turns of this conversation. */
  recentToolNames?: Iterable<string>;
  /** Governed capability tools: which capability owns each, and whether the bridge deferred it. */
  capabilities?: ReadonlyMap<string, CapabilityMark>;
  /** A folder is open for this chat. */
  folderOpen?: boolean;
  /** A word of the message is in the name of a file or folder that lies in the open folder (folderGlance.ts, spokenOf). */
  inFolder?: boolean;
  /** Groups Core knows the request needs although its words do not name them (an attachment that is not in the chat: the mail). */
  alsoNeeded?: readonly string[];
  /** The user switched automatic learning on: a message about themselves also gets the memory tools, so a stated fact can be saved. */
  learningOn?: boolean;
}

export interface ToolSelection {
  /** Names offered on the first model call. */
  offered: Set<string>;
  /** Groups pointed at, with what pointed at them. */
  groups: Array<{ group: string; source: 'request' | 'previous_message' | 'recent_tool' }>;
  /** What is to be made or changed, when the message asks for that. */
  making: Making;
}

/**
 * Build 316: the groups one message points at. In a request to write a mail, the mail nouns ("email", "message") and a
 * meeting or event that is only the message's subject do not select the reading or calendar groups; other wording does
 * ("from Anna", "attachment", "my calendar", "am I free").
 */
export function messageGroups(text: string): Set<string> {
  const groups = groupsForText(text);
  // "Make sure I don't forget to call mum on Sunday at 6pm": its "forget" and "remember" mean the reminder, not the memory.
  if (remindsAtATime(text)) { groups.add('reminders'); if (groups.has('memory') && !groupsForText(text.replace(/\bforget\b/gi, ' ')).has('memory')) groups.delete('memory'); }
  if (!groups.has('email_write')) return groups;
  const asked = scrubMentions(text);
  if (groups.has('email') && !TOOL_GROUPS.email.pattern.test(asked.replace(MAIL_NOUN, ' '))) groups.delete('email');
  if (groups.has('calendar') && !TOOL_GROUPS.calendar.pattern.test(asked.replace(CALENDAR_SUBJECT_ONLY, ' '))) groups.delete('calendar');
  return groups;
}

/** "on my phone", "auf dem Handy": there, and not on this PC. */
const ON_PHONE = /\b(?:on|in|at|from|using)\s+(?:my|the|this|his|her|our)\s+(?:\w+\s+)?(?:phone|mobile|smartphone|android|iphone)\b|\b(?:phone|handy|smartphone)(?:['’]s)\b|\b(?:am|im|vom|(?:auf|in|an|von|mit)\s+(?:dem|meinem|diesem|mein))\s+(?:handy|telefon|smartphone)\b/i;
const THIS_PC = /\b(?:pc|computer|laptop|notebook|desktop|windows|rechner)\b/i;
export const meansThePhone = (text: string): boolean => ON_PHONE.test(text) && !THIS_PC.test(text);
/** What works the apps and windows of this PC. */
const PC_HANDS = new Set(['operator', 'computer-use']);

export function selectChatTools(allNames: readonly string[], input: ToolSelectionInput): ToolSelection {
  const caps = input.capabilities ?? new Map<string, CapabilityMark>();
  const matched = new Map<string, 'request' | 'previous_message' | 'recent_tool'>();
  for (const g of messageGroups(input.requestText)) matched.set(g, 'request');
  for (const g of input.alsoNeeded ?? []) matched.set(g, 'request');
  // A request that names its own subject gets that subject's tools only. Earlier turns' groups carry over for a
  // follow-up: one that points at nothing itself ("and the second one?"), or a short one that refers back ("it's blocked: the
  // insurer has to send the policy number" mentions sending but continues the task). An extra group costs ~2K tokens on
  // every call, and request_tools adds a missed one.
  const words = input.requestText.trim().split(/\s+/).length;
  const refersBack = words <= 14 && /\b(?:it|its|it's|that|this|those|them|they|he|she|also|too|again|same|one)\b/i.test(input.requestText);
  // "Remember that my word is banana" states a fact to keep: its "that" is not a back-reference, and carrying the previous
  // turn's tools over made the model run that turn's export instead of saving the fact (Build 236). "Remember to…" stays a
  // follow-up.
  const savesFact = matched.has('memory') && /^\s*(?:please\s+)?(?:remember|note|keep\s+in\s+mind|don'?t\s+forget)\b(?!\s+to\b)/i.test(input.requestText);
  // "What is this window?" is about now: an earlier browser task's tools would answer it with an old page.
  if (!savesFact && !asksWhatIsInFront(input.requestText) && (matched.size === 0 || refersBack)) {
    for (const g of messageGroups(input.previousUserText ?? '')) if (!matched.has(g)) matched.set(g, 'previous_message');
    for (const name of input.recentToolNames ?? []) {
      const g = groupOfTool(name, caps.get(name));
      if (g && !matched.has(g)) matched.set(g, 'recent_tool');
    }
  }
  // "Open the Calculator on my phone" opened the one of this PC (2 January 2027): the same names stand for apps on both.
  const onPhone = matched.has('phone') && meansThePhone(matched.get('phone') === 'request' ? input.requestText : `${input.previousUserText ?? ''} ${input.requestText}`);
  if (onPhone) matched.delete('pc');
  // Build 310: "When does my rice supplier deliver?" asks about the user's own things (notes, Second Brain), so a possessive still points
  // at the personal tools, unless the message carries its own figures ("my shift was 9:45 to 13:00": a number, or suppliesItsOwnData).
  if (!matched.has('personal') && POSSESSIVE.test(input.requestText) && !/\d/.test(input.requestText) && !suppliesItsOwnData(input.requestText)) matched.set('personal', 'request');
  if (input.learningOn && !matched.has('memory') && (matched.has('personal') || statesAboutSelf(input.requestText))) matched.set('memory', 'request');
  // Organizing mail in bulk needs the reading tools too (find the messages, then sort them).
  if (matched.has('email_manage') && !matched.has('email')) matched.set('email', matched.get('email_manage')!);
  // Build 316: a request to write a mail ("Draft a polite email declining a meeting") names the mail and its subject. Only
  // search and read-thread come with the draft tools, unless the request also asks to read mail ("from Anna", "attachment",
  // "my inbox"); a meeting that is only the subject of the message does not bring the calendar. request_tools adds either.
  // (messageGroups applies it to this message and to the previous one.)
  const writeLookup = matched.has('email_write') && !matched.has('email');
  // Something is to be made, changed or repaired: the tools for that thing, one by one (makingThing.ts). "Make it bigger" means the thing of the message before.
  const own = thingToMake(input.requestText, input);
  const inGeneral = own.kinds.size || (input.alsoNeeded ?? []).length || asksWhatIsInFront(input.requestText) ? null : asksAboutThings(input.requestText);
  if (inGeneral !== null) for (const [g, source] of [...matched]) if (source === 'request' && TOOL_GROUPS[g] && !TOOL_GROUPS[g].pattern.test(inGeneral)) matched.delete(g);
  const making = own.kinds.size || !(matched.size === 0 || refersBack) || !changesSomething(input.requestText) ? own : { ...thingToMake(input.previousUserText ?? '', input), change: true };
  const offered = new Set<string>();
  // Nothing in this message or the recent turns points at a tool group, and it names no file, PC or personal thing: it is
  // conversation or a general question, whatever its wording (typos, greetings, no question word). request_tools still adds a group.
  // A command ("open notepad", "change the line in x.txt") or a message naming a file is never plain chat: it keeps the base tools.
  // Build 310: the trim no longer needs a short message or a question mark ("Add 10% extra.", "Put them in order of importance, most urgent first."):
  // what decides is that nothing points at a tool group, nothing names a file, the PC or the user's records, and the message is not one that
  // asksToMakeSomething (the existing make/act classifier) or starts with a PC or file action.
  // With a folder open a question about the person's own things can be answered from it: "which things do I pay for again and again?" had no
  // tool to read the bank file that lay there (29 December 2026).
  const plainChat = matched.size === 0 && !making.kinds.size && words <= PLAIN_CHAT_MAX_WORDS && !(input.folderOpen && ASKS_OWN.test(input.requestText))
    && !NOT_PLAIN_THING.test(input.requestText) && !ACT_ON_PC_START.test(input.requestText) && !FILE_TOKEN.test(input.requestText) && !GERMAN_THING.test(input.requestText) && !GERMAN_ACT_START.test(input.requestText) && !asksToMakeSomething(input.requestText);
  // "What about the party?" with party/guests.txt in the open folder: whatever else it sounds like, the file can hold the answer.
  const knowledgeOnly = !(input.folderOpen && input.inFolder) && (plainChat || (inGeneral !== null && matched.size === 0) || (!making.kinds.size && [...matched.keys()].every((g) => g === 'personal') && (isPlainKnowledgeQuestion(input.requestText) || continuesKnowledgeQuestion(input.requestText, input.previousUserText))));
  for (const name of allNames) {
    if (BASE_TOOLS.has(name)) { if (!knowledgeOnly || KNOWLEDGE_TOOLS.has(name)) offered.add(name); continue; }
    const cap = caps.get(name);
    const group = groupOfTool(name, cap);
    if (group === null) { offered.add(name); continue; } // unknown tool: never hidden
    if (matched.has(group)) { offered.add(name); continue; }
    // The operator's Chrome tools act in the user's own browser: only a request that points at the browser gets them, even when the
    // bridge selected the operator for a desktop app (Notepad pass G, 2026-12-13: operate_browser_send against Notepad's Save dialog).
    if (name.startsWith('operate_browser_')) continue;
    // A capability the bridge selected for this request stays, unless it is one of the near-always ones.
    if (cap && !cap.deferred && !(cap.capabilityId && GATED_CAPABILITIES.has(cap.capabilityId))) offered.add(name);
  }
  // "Build a gear assembly": a local model offered navigate_to opened Wish to Reality instead of building (Workshop
  // acceptance, 2026-11-11). For a request that plainly asks for a 3D model, the window navigation tool is not offered.
  if (matched.get('workshop') === 'request' && BUILD_3D_REQUEST.test(input.requestText)) offered.delete('navigate_to');
  if (onPhone) for (const name of [...offered]) if (name === 'open_app' || PC_HANDS.has(caps.get(name)?.capabilityId ?? '')) offered.delete(name);
  if (making.kinds.size) for (const name of toolsForMaking(making)) if (allNames.includes(name)) offered.add(name);
  // In File Explorer when the person says so (the pc group); otherwise the direct way, not clicking.
  if (!knowledgeOnly && !matched.has('pc') && PACKS_FILES.test(input.requestText) && allNames.includes('run_checks')) offered.add('run_checks');
  if (writeLookup) for (const name of EMAIL_WRITE_LOOKUP) if (allNames.includes(name)) offered.add(name);
  // Something to be drawn into a file: its words describe the picture and choose no tools (drawnWork.ts).
  const bench = input.folderOpen && !(input.alsoNeeded ?? []).length ? workbenchFor(input.requestText) ?? longOrderBench(input.requestText, making.kinds) : null;
  if (bench) return { offered: new Set(allNames.filter((name) => onWorkbench(name, bench) || (bench.files && BASE_TOOLS.has(name))
    // "konto.csv is my bank export. Which payments count for my tax return?": without its rules the model called a chimney sweep not deductible (25 Dec 2026).
    || (bench.files && groupOfTool(name, caps.get(name)) === 'finance' && matched.has('finance')))), groups: [...(bench.solid ? ['3d'] : []), 'coding'].map((group) => ({ group, source: 'request' as const })), making };
  return { offered, groups: [...matched].map(([group, source]) => ({ group, source })), making };
}

const READS = /^(?:get|list|read|search|find|recall|resolve|calculate|installed)(?:_|$)|_(?:list|read|search|recall|overview|report|telemetry|health|availability|sizes|query|diagnostics)(?:_|$)|^(?:request_tools|update_plan|update_task_outcome|pc_right_now|software_updates|listening_ports|web_research)$/;
/**
 * A scheduled briefing names the calendar, the tasks and the services, and got all their tools: 98 of them, 75,000 characters, for a run that reads
 * one or two things. It keeps those that look something up; request_tools still brings the others. null: not such a run.
 */
export function briefingTools(names: Iterable<string>, groups: readonly { group: string }[], scheduled: boolean): Set<string> | null {
  if (!scheduled || !groups.some((g) => g.group === 'briefing')) return null;
  return new Set([...names].filter((n) => READS.test(n)));
}

/** Groups that still have tools to add, for the request_tools description. */
export function hiddenGroups(allNames: readonly string[], offered: ReadonlySet<string>, capabilities?: ReadonlyMap<string, CapabilityMark>): string[] {
  const groups = new Set<string>();
  for (const name of allNames) {
    if (offered.has(name)) continue;
    const g = groupOfTool(name, capabilities?.get(name));
    if (g) groups.add(g);
  }
  return Object.keys(TOOL_GROUPS).filter((g) => groups.has(g));
}

/** Base tools for files. They are in no group, so once a message was taken for plain talk, request_tools could not bring them back. */
const BASE_FILE_TOOLS = new Set(['list_directory', 'read_file', 'write_file', 'search_files', 'search_content', 'find_files', 'open_local_file', 'move_file', 'copy_file', 'delete_file']);

export function toolsInGroups(allNames: readonly string[], groups: readonly string[], capabilities?: ReadonlyMap<string, CapabilityMark>): string[] {
  const wanted = new Set(groups);
  return allNames.filter((name) => {
    if (BASE_FILE_TOOLS.has(name)) return wanted.has('files_more');
    const g = groupOfTool(name, capabilities?.get(name));
    return g !== null && wanted.has(g);
  });
}

/** Characters of tool definitions a call may carry in full: a quarter to a third of the prompt (73 tools once took 52,000 of a 32k window). */
export const toolDefinitionBudget = (windowTokens: number): number => Math.max(16_000, windowTokens);

const firstSentence = (text: unknown, max: number): string => {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  const end = t.search(/(?<!\b(?:e\.g|i\.e))[.!?;](?:\s|$)/);
  const s = end > 8 ? t.slice(0, end + 1) : t;
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};
/** The same tool in few words: what it does, and every parameter with its type, choices and a few words. Nothing about how it runs changes. */
export function shortDefinition<T extends { description?: unknown; parameters?: unknown }>(tool: T): T {
  const short = (schema: any): any => {
    if (!schema || typeof schema !== 'object') return schema;
    if (Array.isArray(schema)) return schema.map(short);
    const out: any = {};
    for (const [k, v] of Object.entries(schema)) {
      if (k === 'description' && typeof v === 'string') out[k] = firstSentence(v, 60);
      else if (k === 'properties' && v && typeof v === 'object') out[k] = Object.fromEntries(Object.entries(v).map(([name, p]) => [name, short(p)]));
      else out[k] = k === 'enum' || k === 'required' ? v : short(v);
    }
    return out;
  };
  return { ...tool, description: firstSentence(tool.description, 160), parameters: short(tool.parameters) };
}

/**
 * The offered tools in the order they joined, within the budget: the base tools in full, the others in full while there is room and in
 * few words after that. What one tool looks like depends only on the tools before it, so adding one never changes the prompt's front.
 */
export function offeredDefinitions<T extends { name?: string; description?: unknown; parameters?: unknown }>(list: readonly T[], offered: ReadonlySet<string>, budgetChars = Infinity): T[] {
  const byName = new Map<string, T>();
  for (const t of list) if (t && typeof t.name === 'string' && !byName.has(t.name)) byName.set(t.name, t);
  const out: T[] = [];
  let used = 0;
  for (const name of offered) {
    const tool = byName.get(name);
    if (!tool) continue;
    const chars = JSON.stringify([tool.name, tool.description, tool.parameters]).length;
    const full = BASE_TOOLS.has(name) || used + chars <= budgetChars;
    out.push(full ? tool : shortDefinition(tool));
    if (full) used += chars;
  }
  return out;
}

/**
 * The model-facing copy of a Pi request context: tool declarations (on system messages, and `tools` when present)
 * limited to the offered names. The loop's own context, which decides what can execute, is left untouched.
 */
export function offerActiveTools<C extends { messages?: any[]; tools?: any[] }>(context: C, offered: ReadonlySet<string>, budgetChars = Infinity): C {
  // Build 310: the order is the order the names joined the offered set, not the catalogue order. Ollama's prompt cache keeps the
  // prefix only while the tools array changes at its end (measured: appending keeps 83-89% cached, inserting anywhere else 0%), so a
  // group added during the turn or in a later turn of the conversation lands last instead of in the middle.
  const keep = (list: any[] | undefined) => (Array.isArray(list) ? offeredDefinitions(list, offered, budgetChars) : list);
  return {
    ...context,
    ...(Array.isArray(context.tools) ? { tools: keep(context.tools) } : {}),
    ...(Array.isArray(context.messages)
      ? { messages: context.messages.map((m) => (m && m.role === 'system' && Array.isArray(m.toolsAdded) ? { ...m, toolsAdded: keep(m.toolsAdded) } : m)) }
      : {}),
  };
}

/** How many characters of earlier-offered tools a later turn may keep beyond what it selects (about 4,000 tokens). */
export const STICKY_EXTRA_CHARS = 16000;

/**
 * Build 310: the tool set of a conversation only grows, in a stable order. The prompt cache is lost whenever the tools array
 * changes anywhere but at its end, and 39 of 60 follow-up turns in the 15-journey run changed it (7% cached, 4 s of prefill, against
 * 81% and 1 s). A turn keeps the tools that earlier turns of the conversation offered, in their old order, and appends what it newly
 * selects. When the carried tools would add more than STICKY_EXTRA_CHARS beyond the new selection (a mail turn followed by a chat
 * question) the old ones are dropped instead, so a small turn stays small. Only the offer changes: execution, approvals and the
 * request_tools / hidden-call paths are untouched.
 */
export function mergeStickyTools(selected: ReadonlySet<string>, previous: readonly string[] | undefined, sizeOf: (name: string) => number, exists: (name: string) => boolean, extraAllowance: number = STICKY_EXTRA_CHARS): Set<string> {
  const out = new Set<string>();
  const prev = (previous ?? []).filter((n) => exists(n));
  const extra = prev.filter((n) => !selected.has(n));
  const selectedChars = [...selected].reduce((sum, n) => sum + sizeOf(n), 0);
  const extraChars = extra.reduce((sum, n) => sum + sizeOf(n), 0);
  const keepExtra = extraChars <= Math.max(extraAllowance, selectedChars * 0.5);
  for (const n of prev) if (selected.has(n) || keepExtra) out.add(n);
  for (const n of selected) out.add(n);
  return out;
}

export function describeRequestTools(groups: readonly string[]): string {
  const lines = groups.map((g) => `${g} (${TOOL_GROUPS[g].short})`).join('; ');
  return 'Your tools are the ones this request appears to need. If the task needs something you have no tool for, call '
    + `request_tools with the group names, then use the new tools (with an empty list it describes every group). Groups you can add: ${lines}. `
    + 'Do not tell the user you cannot do something before checking whether a group covers it.';
}

/** What request_tools answers when it is called with no groups: every addable group with its full purpose. */
export function listRequestToolGroups(groups: readonly string[]): string {
  return `Groups you can add (call request_tools with the names): ${groups.map((g) => `${g}: ${TOOL_GROUPS[g].purpose}`).join('; ')}.`;
}

/** Tools that read or write the user's own records: tasks, projects, files, reminders, commitments, mail, calendar. */
const RECORD_TOOLS = /^(?:list_tasks|list_projects|search_files|list_files|list_reminders|list_commitments|list_scheduled_tasks|cancel_scheduled_task|dismiss_reminder|create_commitment|update_commitment|create_reminder|create_note|add_task|update_task|schedule_task|create_project|memory_remember|memory_recall|memory_correct|gmail_.*|calendar_.*|outlook_.*|mail_.*)$/;
const WEB_TOOLS = /^(?:web_research|governed_research|agent_reach)$/;
const EXPLICIT_WEB = /\b(?:search(?:\s+the)?\s+(?:web|internet|online)|look (?:it )?up|online|on the web|google|latest|current news|sources?|official)\b/i;
/** The user says the records are theirs ("my tasks", "my inbox"): then reading them is what was asked. */
const ASKS_FOR_OWN_RECORDS = /\b(?:my|our)\s+(?:open\s+|stored\s+|saved\s+)?(?:tasks?|projects?|calendar|mail|emails?|files?|inbox|reminders?|commitments?|contacts?|notes?)\b/i;

/** Naming what Pandesh has stored is a request about the stored records ("correct my stored PC specs", "forget what you saved about X"). */
const ASKS_ABOUT_STORED = /\b(?:stored|saved|remembered)\b|\bmemor(?:y|ies)\b/i;

/**
 * Tools to take away when the message carries the items to work on itself ("Which of these messages still need a follow-up?
 * Anna asked ...; Ben ..."): the record readers (mail, calendar, tasks, files) and the record writers (commitments, reminders,
 * tasks, notes, memory) must not be reached by a question that already holds its data. Measured 2026-11-30 on installed Pandesh:
 * two real commitments written and five mailbox searches made for such a question.
 */
export function toolsWithheldForOwnData(requestText: string, activeToolNames: Iterable<string>): string[] {
  // A plain question about a workbook or Word file is answered with read_file. Offered the Office tools, Auto's model wrote broken
  // edits in every such turn and once asked to create a scratch workbook (live 2026-12-22).
  const own = withheldForOwnData(requestText, activeToolNames);
  return asksAboutOfficeFile(requestText) ? [...own, 'office_app_edit', 'create_office_document'] : own;
}
function withheldForOwnData(requestText: string, activeToolNames: Iterable<string>): string[] {
  if (!suppliesItsOwnData(requestText) || ASKS_FOR_OWN_RECORDS.test(requestText) || ASKS_ABOUT_STORED.test(requestText)) return [];
  // A question that holds its own figures is not a reason to go to the web either, unless the user says so.
  const web = !EXPLICIT_WEB.test(requestText);
  return [...activeToolNames].filter((name) => RECORD_TOOLS.test(name) || (web && WEB_TOOLS.test(name)));
}
