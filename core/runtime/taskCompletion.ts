/**
 * Gaps 1, 4 and 5 of the production pass (2026-11-09), all judged by Core rather than by the model:
 *
 *  - unfinishedRequestedSteps: the request asked to open / verify the result, or the reply hands a fix back to the
 *    user although the model can write files — the turn is not finished (F13g).
 *  - suggestedCommandProblems: a command the reply tells the user to run that cannot work as written
 *    (T14: "python -m board.cli" where board.py is a module, not a package).
 *  - thirdPartyImportProblems: a written Python file imports a package that is not installed on this PC (looked up, never imported)
 *    (T14: Flask was broken against the installed jinja2 and nobody noticed).
 *
 * Pure except for the injected runner, which only imports already-installed packages (never the generated code).
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { SyncRunner } from './outputChecks';
import { findBlenderExecutable } from './setup/toolDetect';

// "A mistake counts only when you can show it" asks for proof, not for a window: 17 of 22 items of a list were sent back to open a file (30 December 2026).
export const WANTS_OPEN = /(?<!\b(?:can|could|cannot|can't|able\s+to)\s+(?:not\s+)?)(?:\bopen\s+(?:it|them|this|that|the\s+(?:file|report|page|dashboard|result|html)|[^.?!]{0,40}\bin\s+(?:my|the)\s+browser)\b|\bshow\s+(?:it|me\s+the\s+(?:page|dashboard|report))\b)/i;
const WANTS_VERIFY = /\b(?:verify|validate|check\s+(?:that\s+)?it\s+works|make\s+sure\s+it\s+works|test\s+it)\b/i;
const HANDS_BACK_FIX = /\b(?:you\s+(?:should|need\s+to|can|could|may\s+want\s+to|will\s+need\s+to)\s+(?:correct|fix|change|update|edit|replace|adjust)|please\s+(?:correct|fix|change|update|edit|adjust))\b/i;
/** What the hand-back is about must be something a file write can fix: a named file, code, a line or a value in one. */
const FILE_FIX_CONTEXT = /[\w-]+\.(?:py|js|ts|tsx|jsx|mjs|cjs|html?|css|json|md|txt|csv|ya?ml|toml|ini|cfg|xml|sql|sh|ps1|bat)\b|\b(?:code|script|function|line\s+\d+|files?|source|stylesheet|template|formula|cells?)\b/i;
/**
 * Micro-test D-PER-1 (six tests): "You can change the permission mode with the menu next to the message box" was taken
 * for a fix handed back, and Core told the model to "make that correction now with write_file". A control in the app,
 * an account or Windows is changed there by the person; no file write can do it.
 */
const UI_CONTROL = /\b(?:menus?|buttons?|toggles?|switch(?:es)?|settings?|permissions?|modes?|tabs?|panels?|dialogs?|cards?|tray|connections?|accounts?|sign[\s-]?in|passwords?|preferences?|windows\s+settings|control\s+panel|in\s+the\s+app)\b/i;
const PRODUCED = /^(?:write_file|propose_file_change|propose_text_edit|delegate_to_opencode|delegate_to_agent|delegate_to_coding_agent)$/;

/** A sentence that hands back to the user a fix Pandesh could make in a file itself. */
function handsBackFileFix(reply: string): boolean {
  return reply.split(/(?<=[.!?])\s+|\n+/).some((s) => HANDS_BACK_FIX.test(s) && FILE_FIX_CONTEXT.test(s) && !UI_CONTROL.test(s));
}

export function unfinishedRequestedSteps(request: string, reply: string, succeededTools: readonly string[], canWrite: boolean, coreOpensIt = false): string[] {
  const produced = succeededTools.some((t) => PRODUCED.test(t));
  const steps: string[] = [];
  if (!coreOpensIt && produced && WANTS_OPEN.test(request) && !succeededTools.includes('open_local_file')) {
    steps.push("the user asked you to open the result, and nothing was opened: call open_local_file with the file you wrote");
  }
  if (produced && WANTS_VERIFY.test(request) && !succeededTools.some((t) => /^(?:read_file|run_checks|inspect_page)$/.test(t))) {
    steps.push('the user asked you to verify the result, and nothing checked it: read the file back with read_file (or run a real check) and compare it with the source data');
  }
  if (canWrite && handsBackFileFix(reply)) {
    steps.push('your reply tells the user to fix something you can fix yourself: make that correction now with write_file');
  }
  return steps;
}

const READ_VERB = /\b(?:summari[sz]e|summary of|read|open|analy[sz]e|review|describe|extract|translate|proofread|check|explain|look at|go through|parse|convert)\b/i;
const MISSING_WORDING = /not found|doesn'?t exist|does not exist|no such|could not find|couldn'?t find|can'?t find|cannot find|isn['’]?t (?:in|present|there)|not (?:present|in this|there)|no file|there(?:['’]s| is| are) no\b|missing|nicht (?:gefunden|finden|da|vorhanden)|nirgends|(?<!\p{L})keine?\s+(?:solche\s+)?(?:datei|`)|gibt es (?:hier |dort )?nicht|finde \S+ nicht/iu;

/**
 * Live evaluation 2026-11-28 (E02): "Summarize quarterly-report.pdf in this folder" in an empty folder was answered with
 * "the project is an empty folder, so there is nothing to describe yet" — the named file was never reported missing.
 * A file the request names to be read, that is not in the workspace and was not read by any tool, must be named as
 * missing in the reply. Returns those file names when the reply does not already say so.
 */
export function unreportedMissingInputs(request: string, reply: string, existsInWorkspace: (ref: string) => boolean, readSucceeded: boolean): string[] {
  if (readSucceeded) return [];
  const missing = new Set<string>();
  for (const sentence of String(request ?? '').split(/(?<=[.!?])\s+|\n+/)) {
    if (!READ_VERB.test(sentence) || PRODUCE_VERB.test(sentence)) continue;
    for (const m of sentence.matchAll(/(?<![\p{L}\p{M}\w./\\:-])((?:[A-Za-z]:[\\/])?(?:[\p{L}\p{M}\w.-]+[\\/])*[\p{L}\p{M}\w-]+\.(?:pdf|docx?|xlsx?|pptx?|csv|txt|md|json|html?|png|jpe?g|py|js|ts))\b/giu)) {
      const ref = m[1].trim();
      if (!ref || TECH_NAMES.test(ref) || /^https?:/i.test(ref) || existsInWorkspace(ref)) continue;
      missing.add(ref);
    }
  }
  const replyLower = String(reply ?? '').toLowerCase();
  return [...missing].slice(0, 3).filter((ref) => !(replyLower.includes(path.basename(ref).toLowerCase()) && MISSING_WORDING.test(reply)));
}

/** Commands the reply presents for the user to run (inline code or code-block lines). */
export function suggestedCommands(reply: string): string[] {
  const out = new Set<string>();
  for (const m of reply.matchAll(/`([^`\n]{3,200})`/g)) out.add(m[1].trim());
  for (const block of reply.matchAll(/```[^\n]*\n([\s\S]*?)```/g)) for (const line of block[1].split('\n')) out.add(line.trim());
  return [...out].filter((c) => /^(?:python3?|py|node|npm\s+run|npm\s+start)\b/i.test(c));
}

/** Workspace folders the reply names by absolute path ("run it from D:\ws\tip-calc"). */
export function namedWorkspaceDirs(reply: string, workspaceRoot: string): string[] {
  const root = path.resolve(workspaceRoot).toLowerCase();
  const out = new Set<string>();
  for (const m of reply.matchAll(/[A-Za-z]:[\\/][^\s`'"*<>|?]+/g)) {
    let p = m[0].replace(/[.,:;)\]]+$/, '');
    try {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) p = path.dirname(p);
      const full = path.resolve(p);
      if (full.toLowerCase().startsWith(root) && fs.existsSync(full) && fs.statSync(full).isDirectory()) out.add(full);
    } catch { /* not a usable folder */ }
  }
  return [...out];
}

/**
 * Problems with commands that can be decided statically against the workspace (nothing is run). A command counts as
 * broken only when it fails from every candidate folder: the workspace root, folders a command really ran in this turn
 * (`runDirs`) and workspace folders the reply names. Live demo 2026-11-09: `python tip.py 84.50 15 3` had just exited 0
 * in tip-calc/, yet Core appended "tip.py does not exist in the folder" because it only looked in the workspace root.
 */
export function suggestedCommandProblems(reply: string, workspaceRoot: string, runDirs: readonly string[] = []): string[] {
  const candidates = [...new Set([path.resolve(workspaceRoot), ...runDirs.map((d) => path.resolve(d)), ...namedWorkspaceDirs(reply, workspaceRoot)])];
  const problems: string[] = [];
  for (const cmd of suggestedCommands(reply).slice(0, 8)) {
    const perDir = candidates.map((dir) => commandProblemsIn(cmd, dir));
    if (perDir.some((p) => p.length === 0)) continue;
    problems.push(...perDir[0]);
  }
  return problems;
}

function commandProblemsIn(cmd: string, workspaceRoot: string): string[] {
  const problems: string[] = [];
  if (/&&|\bcd\b|[|;]/.test(cmd)) return problems; // a working directory change makes the check unreliable
  const moduleRun = /^(?:python3?|py)\s+-m\s+([A-Za-z_][\w.]*)/i.exec(cmd);
  if (moduleRun) {
    // rwRun2 G4: `python -m unittest test_tracker.py` on pytest-style functions runs 0 tests ("NO TESTS RAN").
    if (moduleRun[1] === 'unittest') {
      for (const target of cmd.slice(moduleRun[0].length).trim().split(/\s+/).filter((a) => a && !a.startsWith('-') && a !== 'discover')) {
        const file = path.join(workspaceRoot, /\.py$/i.test(target) ? target : `${target.replace(/\./g, path.sep)}.py`);
        let text = '';
        try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
        if (!/\bTestCase\b/.test(text)) problems.push(`\`${cmd}\` runs 0 tests: ${path.basename(file)} has no unittest.TestCase class${/^def test_/m.test(text) && /__main__/.test(text) ? ` (its test functions are pytest-style and its own main block runs them: \`python ${path.basename(file)}\`)` : ''}`);
      }
      return problems;
    }
    const parts = moduleRun[1].split('.');
    if (parts.length > 1) {
      const pkgDir = path.join(workspaceRoot, parts[0]);
      const asModule = path.join(workspaceRoot, `${parts[0]}.py`);
      if (!fs.existsSync(pkgDir) && fs.existsSync(asModule)) problems.push(`\`${cmd}\` will not work: ${parts[0]}.py is a module, not a package, so ${moduleRun[1]} cannot be found`);
      else if (fs.existsSync(pkgDir) && !fs.existsSync(path.join(pkgDir, ...parts.slice(1)) + '.py') && !fs.existsSync(path.join(pkgDir, ...parts.slice(1)))) problems.push(`\`${cmd}\` will not work: ${parts.slice(1).join('/')} does not exist in ${parts[0]}/`);
    }
    return problems;
  }
  const scriptRun = /^(?:python3?|py|node)\s+(?!-)([^\s]+\.(?:py|js|mjs|cjs))\b/i.exec(cmd);
  if (scriptRun) {
    const file = scriptRun[1].replace(/^["']|["']$/g, '');
    const full = path.isAbsolute(file) ? file : path.join(workspaceRoot, file);
    if (!fs.existsSync(full)) problems.push(`\`${cmd}\` will not work: ${file} does not exist in the folder`);
    return problems;
  }
  const npmRun = /^npm\s+run\s+([\w:-]+)/i.exec(cmd);
  if (npmRun) {
    const pkgPath = path.join(workspaceRoot, 'package.json');
    try {
      const scripts = (JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { scripts?: Record<string, string> }).scripts ?? {};
      if (!scripts[npmRun[1]]) problems.push(`\`${cmd}\` will not work: package.json has no "${npmRun[1]}" script`);
    } catch { problems.push(`\`${cmd}\` will not work: there is no readable package.json in the folder`); }
  }
  return problems;
}

const IMPORT_LINE = /^\s*(?:from\s+([A-Za-z_]\w*)[\w.]*\s+import\b|import\s+([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*))/gm;

/** Top-level modules a Python file imports that are neither local files nor relative imports. */
export function importedTopModules(content: string, dir: string): string[] {
  const names = new Set<string>();
  for (const m of content.matchAll(IMPORT_LINE)) {
    const list = m[1] ? [m[1]] : m[2].split(',').map((s) => s.trim().split(/\s+/)[0]);
    for (const n of list) if (n && n !== '__future__') names.add(n);
  }
  return [...names].filter((n) => !fs.existsSync(path.join(dir, `${n}.py`)) && !fs.existsSync(path.join(dir, n)));
}

/**
 * Says which names are not installed, without importing or running anything of theirs. Python starts with -I -S (no
 * site-packages start-up files, no project folder, no environment), and each name is only looked up: on the standard and
 * site-packages paths (plain path lines of .pth files included, their code lines not) and in the installed packages' own lists.
 */
const IMPORT_PROBE = `import sys, os, site, importlib.machinery
paths = [p for p in sys.path if p]
extra = []
try: extra += site.getsitepackages()
except Exception: pass
try: extra.append(site.getusersitepackages())
except Exception: pass
home = os.path.dirname(os.path.dirname(sys.executable))
if os.path.isfile(os.path.join(home, "pyvenv.cfg")): extra.append(os.path.join(home, "Lib", "site-packages"))
listed = set()
for d in extra:
    if not os.path.isdir(d) or d in paths: continue
    paths.append(d)
    for name in os.listdir(d):
        full = os.path.join(d, name)
        try:
            if name.endswith(".pth"):
                for line in open(full, encoding="utf-8", errors="ignore"):
                    line = line.strip()
                    if line and not line.startswith(("#", "import ", "import\\t")):
                        target = os.path.join(d, line)
                        if os.path.isdir(target): paths.append(target)
            elif name.endswith(".dist-info"):
                top = os.path.join(full, "top_level.txt")
                if os.path.isfile(top):
                    listed.update(open(top, encoding="utf-8", errors="ignore").read().split())
        except OSError: pass
stdlib = set(getattr(sys, "stdlib_module_names", ())) | set(sys.builtin_module_names)
for m in sys.argv[1:]:
    if m in stdlib or m in listed: continue
    try: found = importlib.machinery.PathFinder.find_spec(m, paths) or importlib.machinery.FrozenImporter.find_spec(m)
    except Exception: continue
    if found is None: print(f"{m}: ModuleNotFoundError: No module named '{m}' (not installed)")
`;

/** What only exists inside Blender's own Python. */
const IN_BLENDER = new Set(['bpy', 'bmesh', 'mathutils', 'bpy_extras', 'bpy_types', 'bl_ui', 'bl_math', 'gpu', 'gpu_extras', 'blf', 'aud', 'numpy', 'idprop', 'freestyle']);

/**
 * Packages the file imports that are not installed on this PC (stdlib and local modules are skipped). A static check: it runs
 * after every write without a card, so it never imports a package. One that is installed but broken shows when the program is
 * run, which goes through the usual governed command path.
 */
export function thirdPartyImportProblems(file: string, content: string, run: SyncRunner, blender: () => string | null = findBlenderExecutable): string[] {
  if (!/\.py$/i.test(file)) return [];
  const all = importedTopModules(content, path.dirname(file)).slice(0, 20);
  // A script for Blender runs inside Blender, whose own Python brings these (match 2: a good scene script was called broken).
  const modules = all.some((m) => /^(?:bpy|bmesh|mathutils)$/.test(m)) && blender() ? all.filter((m) => !IN_BLENDER.has(m)) : all;
  if (!modules.length) return [];
  const r = run('python', ['-I', '-S', '-c', IMPORT_PROBE, ...modules]);
  if (r.error) return [];
  return String(r.stdout ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => `${l} — this program cannot run on this PC until that is fixed, or until there is a ${l.split(':')[0]}.py beside it, if that is a part of the program still to be written`);
}
/** The problems of a file that still stand at the end: a module of the program that was written after it is there now. */
export function stillMissingImports(file: string, problems: readonly string[]): string[] {
  const dir = path.dirname(file);
  return problems.filter((p) => { const name = p.split(':')[0].trim(); return !fs.existsSync(path.join(dir, `${name}.py`)) && !fs.existsSync(path.join(dir, name)); });
}

/** Technology names that look like file names ("Node.js") and are never an output. */
const TECH_NAMES = /^(?:node|vue|react|next|nuxt|three|d3|chart|express|socket\.io|angular|ember|backbone|deno|bun)\.js$/i;
const PRODUCE_VERB = /\b(?:create|write|save|build|generate|make|produce|export|output)\b/i;

/**
 * Files a hand-off brief asks the agent to PRODUCE (rwRun2 T07: "Node.js" in a research brief was taken for an output
 * file and a correct research hand-off was reported NOT DONE). A name counts only in a sentence that asks to create,
 * write or save something, and never a technology name.
 */
export function expectedOutputFiles(brief: string): string[] {
  const out = new Set<string>();
  for (const sentence of String(brief ?? '').split(/(?<=[.!?])\s+|\n+/)) {
    if (!PRODUCE_VERB.test(sentence)) continue;
    for (const m of sentence.matchAll(/(?<![\p{L}\p{M}\w.])[\p{L}\p{M}\w-]+\.(?:html?|py|js|ts|md|csv|json|txt)\b/giu)) {
      // "The waffles from recipe.txt": what something is made from is not what is made.
      if (/(?<!\p{L})(?:from|using|based\s+on|according\s+to|aus|laut|gemäß)\s+(?:(?:the|my|our|der|dem|den|meiner|meinem)\s+)?(?:file\s+|datei\s+)?["'`(]?$/iu.test(sentence.slice(0, m.index))) continue;
      if (!TECH_NAMES.test(m[0])) out.add(m[0]);
    }
  }
  return [...out];
}

const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const CALENDAR_DATE = new RegExp(`\\b(?:${MONTH}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?|\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}|\\d{4}-\\d{2}-\\d{2}|\\d{1,2}[./]\\d{1,2}[./]\\d{2,4})\\b`, 'gi');
const dateKey = (d: string) => d.toLowerCase().replace(/(?:st|nd|rd|th)\b/g, '').replace(/\bof\s+/, '').replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * rwRun2 T09: told "Monday", the model stored "Monday, Nov 9" (and later "Thursday, Nov 12"). A calendar date in a
 * memory value must come from what the user said; returns the dates that did not.
 */
export function inventedDates(value: string, userText: string): string[] {
  const given = new Set([...String(userText ?? '').matchAll(CALENDAR_DATE)].map((m) => dateKey(m[0])));
  return [...String(value ?? '').matchAll(CALENDAR_DATE)].map((m) => m[0]).filter((d) => !given.has(dateKey(d)));
}
