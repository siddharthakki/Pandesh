/**
 * Ways of working that hold for any project: find a hard bug, write the test first, look over a change, question a plan, try something out, cut a
 * big job into parts, change as little as possible, teach somebody. Method only, short enough that two fit in one turn of a local model.
 *
 * Models for the methods, told here in our own words: "Skills for Real Engineers" by Matt Pocock (MIT, commit 558baad3) for all but two,
 * "Ponytail" by Dietrich Gebert (MIT, commit c0184881) for the smallest change. The one about good pages is our own. What needs a second agent, an issue tracker or a file those collections
 * bring along was left out.
 */
import type { SkillText } from './financeSkills';

const GOOD_LOOKING = ['nice', 'beautiful', 'pretty', 'modern', 'stylish', 'elegant', 'good looking', 'look good', 'phone friendly', 'ugly', 'design', 'redesign', 'schön', 'schöne', 'schöner', 'hübsche', 'moderne', 'gut aussehen'];
const SHOWN = ['page', 'website', 'homepage', 'webpage', 'landing page', 'dashboard', 'interface', 'ui', 'app', 'seite', 'webseite', 'oberfläche'];

export const WORK_SKILLS: ReadonlyArray<Omit<SkillText, 'requires'> & { intents?: string[] }> = [
  {
    id: 'find-hard-bug', name: 'Find a hard bug',
    description: 'Something crashes, hangs, is slow or only sometimes wrong and nobody knows why: make it repeatable first, then find the cause.',
    tags: ['bug', 'bugs', 'debug', 'crash', 'crashes', 'crashing', 'freezes', 'hangs', 'broken', 'sometimes', 'randomly', 'slow', 'slower', 'regression', 'diagnose', 'cause', 'why', 'fehler', 'absturz', 'kaputt', 'langsam', 'manchmal'],
    minTags: 2, taskClasses: ['debug'],
    body: '1. Before any theory: ONE command that shows exactly this fault (a test, a script with a fixed input, a request). Run it and see it fail. No such command, no guess at the cause.\n'
      + '2. Make it quick and the same each time: fixed clock, fixed random start, only this case. Only sometimes wrong? Repeat it a hundred times until it fails often enough.\n'
      + '3. Is it the fault the person described, or another one next to it? Then take away input and settings one by one while it still fails.\n'
      + '4. Write down three to five possible causes, the likeliest first, each with what would have to happen if it were true. Test one at a time, change one thing at a time.\n'
      + '5. Marks you put into the code all start with the same word, so they can be found and removed.\n'
      + '6. Slow: measure first, then halve the search. Do not speed up what you have not measured.\n'
      + '7. Keep the small case as a test. See it fail, repair the cause and not the symptom, see it pass; then run the command of step 1 again with the full case, and inputs that were right before.\n'
      + '8. Remove marks and trial files. Say what the cause was and how you know.\n'
      + 'If it cannot be made to fail: say so, list what you tried, and ask for a log, a file or the exact steps. Never show passwords or keys from a log.',
  },
  {
    id: 'test-first', name: 'Write the test first',
    description: 'Build a feature test first: one check, just enough code, then the next; and what makes a test worth keeping.',
    tags: ['tdd', 'test', 'tests', 'first', 'testfirst', 'unit', 'integration', 'coverage', 'red', 'green'],
    intents: ['test driven', 'tests first', 'test first', 'red green'],
    minTags: 2, taskClasses: ['test'],
    body: '1. Name the places a user of this code touches (a function, a page, a command). Test there, never inside.\n'
      + '2. One thing at a time: one test, see it fail for the right reason, just enough code, see it pass, next. Not all tests first: they would test what you imagine.\n'
      + '3. The expected value comes from somewhere else than the code: worked out by hand, from the order, from a known example. A test that computes it the way the code does can never fail.\n'
      + '4. A stand-in for another system answers only what the real one answers; take it from a recorded reply or its documentation.\n'
      + '5. Good names say what a person can do: "a customer pays with an empty basket and is told why". The test stays right when the inside is rebuilt.\n'
      + '6. For each rule: a usual case, the edge, a wrong input, and one that was right before.\n'
      + '7. Tidying up comes after green, with all tests running.\n'
      + 'Never change an old test only to make it pass: say what it demanded and why that is no longer right. At the end name what is not tested.',
  },
  {
    id: 'review-a-change', name: 'Look over a change',
    description: 'Review a diff, a branch or a pull request twice: does it do what was ordered, and is it well made.',
    tags: ['review', 'diff', 'branch', 'pull', 'changes', 'merge', 'reviewer', 'prüfen', 'änderungen'],
    minTags: 2, taskClasses: ['review'],
    body: '1. Fix the starting point (branch, commit, date) and get the whole change, new files included. Empty or unknown: say so and stop.\n'
      + '2. Find the order: issue, request, spec. None there: say that this half cannot be judged.\n'
      + '3. First look, ONLY the order: what is missing or half done, what nobody asked for, what looks done but is wrong. Quote the sentence of the order for each.\n'
      + '4. Second look, ONLY the making, by the rules of this project (its CONTRIBUTING or AGENTS file wins). Then: names that hide what they do, the same thing twice, one change scattered over many files, switches for needs nobody has, errors swallowed.\n'
      + '5. For each suspected fault: which input gives which wrong result? Try it. Without that it is "possible", not "wrong".\n'
      + '6. Look at who calls what was changed, and at what was right before.\n'
      + '7. Report both looks apart, so that neat code does not hide a wrong result. File, line, what happens, how bad. Name the worst of each. Nothing found is a result too.\n'
      + 'Change nothing unless asked.',
  },
  {
    id: 'question-my-plan', name: 'Question me about my plan',
    description: 'Test a plan, an idea or a decision by asking: rounds of questions with a suggested answer each, until nothing is assumed in silence.',
    tags: ['grill', 'challenge', 'assumptions', 'holes', 'decision', 'idea', 'plan', 'stress', 'devil', 'advocate', 'hinterfragen', 'schwächen'],
    intents: ['grill me', 'poke holes', 'challenge my plan', 'question my plan', 'stress test', 'devils advocate', 'ask me questions'],
    minTags: 2, taskClasses: ['general'],
    body: '1. Read what is there. What you can look up, look up; ask the person only for decisions.\n'
      + '2. Write for yourself which decisions the plan holds and which hang on others.\n'
      + '3. Ask in rounds. A round holds only questions whose ground is settled, at most five, numbered. With each: why it matters in half a sentence, and "My suggestion: ...", so that "yes" is a full answer.\n'
      + '4. Ask about what is uncomfortable: what if it costs twice as much, takes twice as long, one person drops out, nobody wants it? What is given up for it? How would we notice early that it goes wrong? What cannot be undone?\n'
      + '5. Wait. Their answers open the next questions; drop those that fell away. Two answers that do not fit together: say so.\n'
      + '6. "I do not know" is an answer: note it as open, with the cheapest way to find out.\n'
      + '7. When nothing is assumed in silence any more: the plan in a few lines, the decisions with their reasons, what is open, the first step. Do nothing of it before the person says that this is right.',
  },
  {
    id: 'try-it-out-first', name: 'Try it out first',
    description: 'Answer a question of design with something quick that is thrown away: does the logic feel right, what could it look like.',
    tags: ['prototype', 'mockup', 'variants', 'versions', 'sketch', 'throwaway', 'draft', 'designs', 'compare', 'entwurf', 'varianten'],
    intents: ['quick prototype', 'throwaway prototype', 'try out idea', 'what could look like'],
    minTags: 2, taskClasses: ['general'],
    body: '1. Write the ONE question it shall answer. That decides what is built.\n'
      + '2. How should it look? Three versions that differ in idea and not in colour, on one page, with a switch between them, filled with real texts. How should it work? One page with a button for each action, and the full state in plain sight after every one.\n'
      + '3. One file that opens with a double click or starts with one command. It says "Trial" at the top.\n'
      + '4. Keep nothing: state lives in memory, no real data, no real sending. No tests, no settings, no polish beyond what the question needs.\n'
      + '5. Use it once yourself, all the way through, and look at it.\n'
      + '6. Show it with the question again, say which you would take and why, and what it did not answer.\n'
      + '7. After the decision, build it properly in the real place; do not grow the trial into the product. Write down question and answer in one line where the project keeps such notes.',
  },
  {
    id: 'cut-up-a-big-job', name: 'Cut up a big job',
    description: 'Turn a large piece of work into parts that can each be finished, checked and used on their own, in the right order.',
    tags: ['split', 'break', 'cut', 'big', 'huge', 'large', 'milestones', 'tickets', 'slices', 'chunks', 'stages', 'aufteilen', 'zerlegen', 'etappen'],
    intents: ['break down', 'split into tasks', 'split into steps', 'where start'],
    minTags: 2, taskClasses: ['general'],
    body: '1. Say the goal in one sentence and what is NOT part of it. Look at what is there already.\n'
      + '2. Cut lengthwise: each part goes thinly through everything and gives something a person can use or see. Not "first all of the storage, then all of the screens".\n'
      + '3. The first part is the riskiest one that is still small: what nobody knows yet.\n'
      + '4. Each part says: what is possible afterwards, how that is checked ("done when ..."), which parts it needs. If it does not fit into one sitting, cut again.\n'
      + '5. A part needs another only when it uses its result. The fewer such ties, the less stands still when one gets stuck.\n'
      + '6. A change that touches everything at once: first add the new beside the old, then move over piece by piece, then take the old away. It works after every piece.\n'
      + '7. Show the list: number, part, done when, needs. Name what you had to guess. At most three questions, each with your suggestion.\n'
      + '8. In a list that runs on its own, every item says enough to be done without the talk before it.',
  },
  {
    id: 'smallest-change', name: 'The smallest change that is enough',
    description: 'Write as little new code as fully solves it: use what is there, add nothing for later, and still do the whole job.',
    tags: ['smallest', 'simplest', 'minimal', 'minimum', 'simplify', 'overengineered', 'overengineering', 'overkill', 'bloated', 'lean', 'boilerplate', 'dependency', 'code'],
    intents: ['keep simple', 'less code', 'smallest change', 'simplest solution', 'without dependency'],
    minTags: 2, taskClasses: ['general'],
    body: '1. Read the request and the code it touches. List every place the change must reach: callers, tests, settings. That is the job; extras are not.\n'
      + '2. Take the first that fully works: leave it out, because nobody asked for it (say so in a line) · something this project has already · the language or the browser can do it · a package that is installed · a few lines of your own. No new package for a few lines.\n'
      + '3. No layer, option or wrapper "for later". Taking away beats adding. Follow the style around it.\n'
      + '4. Fault: look at every caller first, then repair the cause once, where they all pass.\n'
      + '5. Short means quickly understood. A line that has to be puzzled out is not short.\n'
      + '6. Of two equally small ways take the one that is right at the edges: empty, very large, twice at once, umlauts.\n'
      + '7. New logic leaves one small test behind.\n'
      + '8. Never saved on: checks of what comes from outside, care against losing data, safety, use by keyboard and screen reader, anything the person asked for.\n'
      + '9. End with one or two lines: what you left out, what you did not check, which limit the short way has.',
  },
  {
    id: 'page-that-looks-good', name: 'Good-looking pages',
    description: 'Design a page, a website or the screen of an app so that people like to use it, on a phone too, and not only so that it works.',
    tags: ['page', 'website', 'landing', 'screen', 'interface', 'design', 'nice', 'beautiful', 'responsive', 'webseite', 'oberfläche', 'schön'],
    // A thing to look at together with how it should look: "open the website on my phone" is not about making one.
    intents: GOOD_LOOKING.flatMap((how) => SHOWN.map((what) => `${how} ${what}`)), taskClasses: [],
    body: '1. Who opens it, on what device, to do what? The first screen shows what it is and has the most used thing in reach.\n'
      + '2. Decide before the code, as CSS variables, and use nothing else: background, surface, line, text, quiet text, ONE accent, light and dark; three text sizes with clear steps; distances from 4 8 12 16 24 40.\n'
      + '3. No bare browser parts: buttons, links, fields, tables, choices each get a look, also under the mouse, with the keyboard, switched off. A choice between things is tabs, cards or a side bar with the chosen one marked, not a row of blue links.\n'
      + '4. Every state: empty (says what to do), loading, mistake (what and how to go on), one entry and ten thousand, a very long word.\n'
      + '5. Numbers right, texts left, the head of a table stays, a wide table scrolls in its own box.\n'
      + '6. Phone first: 360 wide, one column, things to tap 44 high, nothing scrolls sideways. A wide screen uses its width.\n'
      + '7. Text strong enough against its ground (4.5 to 1), focus to be seen, labels on fields, little motion, none for who switched it off.\n'
      + '8. One idea that belongs to THIS subject. Not the usual: violet gradient, emoji for icons, three equal cards, invented numbers or praise.\n'
      + '9. Open it with real data, narrow and wide, and look: what would a stranger call unfinished? Repair, look again.',
  },
  {
    id: 'teach-me', name: 'Teach me something',
    description: 'Teach a subject over several sittings: find out the goal and what is known, one small lesson at a time, practice, and repeat later.',
    tags: ['teach', 'learn', 'learning', 'lesson', 'lessons', 'course', 'tutor', 'quiz', 'beginner', 'exercises', 'practice', 'beibringen', 'lernen', 'üben', 'lektion', 'kurs'],
    intents: ['teach me', 'learn about', 'want to learn', 'bring mir bei'],
    minTags: 2, taskClasses: ['explain'],
    body: '1. What does the person want to be able to DO with it, by when, and what do they know already? Ask once, or take it from what is known. Two quick questions show the level better than "beginner?".\n'
      + '2. A path of a few steps towards that goal. Leave out what does not serve it.\n'
      + '3. One lesson = one idea, ten minutes: why it matters, the idea in plain words, one real example from their life, then THEY do something. New words at most five, each explained at once.\n'
      + '4. Facts from a source you opened, named in the lesson. What you are not sure of, say so.\n'
      + '5. Let them answer before you explain. Wrong: do not give the solution, give the next hint; find out which picture in the head led there.\n'
      + '6. Just hard enough: right nearly every time means go on faster, wrong twice means a smaller step.\n'
      + '7. Begin each sitting with two questions from earlier ones, older ones too. What was forgotten comes back sooner.\n'
      + '8. With an open folder keep a short file: goal, what sits, what is shaky, what is next. Offer a reminder for the next sitting.\n'
      + 'End with what they can do now that they could not do before.',
  },
];
