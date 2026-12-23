/**
 * Build 247: plain, unambiguous file requests answered straight from the read-only file tools, with no model loaded.
 *
 * Deliberately tiny (owner + reviewer 2026-12-01: "bypass inference when the intent is unambiguous; do not build another
 * extensive rule engine"). Four shapes, each needing an explicit object (a quoted term, a glob, a file name with an
 * extension, or a line range), the whole message being just that request. Anything else, including a second clause
 * ("... and summarize it"), returns null and goes to the model as before.
 */
export type DirectFileRequest =
  | { tool: 'find_files'; pattern: string; folder?: string }
  | { tool: 'search_content'; pattern: string; folder?: string }
  | { tool: 'read_file'; path: string; startLine: number; endLine: number }
  | { tool: 'list_directory'; folder: string };

const END = String.raw`\s*[.?!]?\s*$`;
const FOLDER = String.raw`(?:\s+(?:in|inside|under)\s+(?<folder>[^"?!]+?))?`;
const POLITE = String.raw`^\s*(?:(?:hey\s+)?pandesh[,:]?\s+)?(?:please\s+|can\s+you\s+|could\s+you\s+)?`;
const EXT = '(?:pdf|docx?|xlsx?|pptx?|csv|txt|md|json|ya?ml|xml|html?|js|ts|tsx|jsx|py|java|cs|cpp|c|h|go|rs|png|jpe?g|gif|webp|svg|mp4|mp3|wav|zip|7z|log|ini|cfg|toml|sql|ipynb)';

const FIND = new RegExp(`${POLITE}(?:find|locate|search\\s+for|look\\s+for)\\s+(?:all\\s+|every\\s+|my\\s+|the\\s+)?(?:(?<extword>${EXT})\\s+files|files?\\s+(?:named|called)\\s+(?<named>"[^"]+"|\\S+)|(?<glob>"[^"]+"|\\*[\\w.*?-]*|[\\w-]+\\*[\\w.*-]*|[\\w.-]+\\.${EXT}))${FOLDER}${END}`, 'i');
const SEARCH = new RegExp(`${POLITE}(?:(?:search|grep|look)\\s+(?:for\\s+)?(?:the\\s+)?(?:text\\s+|word\\s+)?"(?<pat>[^"]+)"\\s+(?:in|inside)\\s+(?<folder>[^"?!]+?)|(?:which|what)\\s+files?\\s+(?:contains?|mentions?|includes?|ha(?:s|ve))\\s+"(?<pat2>[^"]+)"${FOLDER})${END}`, 'i');
const LINES = new RegExp(`${POLITE}(?:show|read|print|open|display)\\s+(?:me\\s+)?lines?\\s+(?<a>\\d{1,6})\\s*(?:-|–|to|through|until)\\s*(?<b>\\d{1,6})\\s+(?:of|from|in)\\s+(?<path>"[^"]+"|\\S+\\.${EXT})${END}`, 'i');
const LIST = new RegExp(`${POLITE}(?:(?:list|show)\\s+(?:me\\s+)?(?:the\\s+|all\\s+)?(?:files|contents|everything)\\s+(?:in|of|inside)\\s+(?<folder>[^"?!]+?)|what(?:'s|\\s+is)\\s+in\\s+(?<folder2>(?:my\\s+)?(?:downloads|documents|desktop)(?:\\s+folder)?|[a-z]:\\\\[^"?!]*?))${END}`, 'i');

const unquote = (s: string) => s.trim().replace(/^"(.*)"$/, '$1').trim();
/** "my Downloads folder" -> "Downloads"; paths are kept as written. */
function cleanFolder(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const s = unquote(raw).replace(/^(?:my|the)\s+/i, '').replace(/\s+folder$/i, '').trim();
  return s || undefined;
}

/** Two requests in one message ("... and summarize them") are not a plain file request. */
const SECOND_CLAUSE = /\b(?:and|then|also|after\s+that|und|dann)\s+(?:summari[sz]e|explain|tell|send|email|delete|move|copy|rename|fix|change|edit|write|create|compare|analy[sz]e|open\s+it|read\s+it)\b/i;

export function parseDirectFileRequest(text: string): DirectFileRequest | null {
  const t = String(text ?? '').trim();
  if (!t || t.length > 300 || t.includes('\n') || SECOND_CLAUSE.test(t)) return null;
  let m = LINES.exec(t);
  if (m?.groups) {
    const a = Number(m.groups.a), b = Number(m.groups.b);
    if (a >= 1 && b >= a && b - a <= 2000) return { tool: 'read_file', path: unquote(m.groups.path), startLine: a, endLine: b };
    return null;
  }
  m = SEARCH.exec(t);
  if (m?.groups) {
    const pattern = (m.groups.pat ?? m.groups.pat2 ?? '').trim();
    if (pattern) return { tool: 'search_content', pattern, folder: cleanFolder(m.groups.folder) };
  }
  m = FIND.exec(t);
  if (m?.groups) {
    const g = m.groups;
    const pattern = g.extword ? `*.${g.extword.toLowerCase()}` : unquote(g.named ?? g.glob ?? '');
    if (pattern) return { tool: 'find_files', pattern, folder: cleanFolder(g.folder) };
  }
  m = LIST.exec(t);
  if (m?.groups) {
    const folder = cleanFolder(m.groups.folder ?? m.groups.folder2);
    if (folder) return { tool: 'list_directory', folder };
  }
  return null;
}

/** A readable reply from the tool's text: list_directory returns JSON for the model; people get a list. */
export function formatDirectAnswer(tool: DirectFileRequest['tool'], text: string): string {
  if (tool === 'read_file') return text.replace(/^PARTIAL: [^\n]*\n/, ''); // for the model: the person asked for just these lines
  if (tool !== 'list_directory') return text;
  try {
    const j = JSON.parse(text) as { directory?: string; fileCount?: number; folderCount?: number; totalCount?: number; returnedCount?: number; items?: Array<{ name: string; isDirectory?: boolean; size?: number; lastModified?: string }> };
    if (!Array.isArray(j.items)) return text;
    const size = (b?: number) => (typeof b !== 'number' ? '' : b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1048576).toFixed(1)} MB`);
    const lines = j.items.map((i) => i.isDirectory ? `- ${i.name}\\ (folder)` : `- ${i.name} (${size(i.size)}${i.lastModified ? `, ${i.lastModified.slice(0, 10)}` : ''})`);
    const more = typeof j.totalCount === 'number' && typeof j.returnedCount === 'number' && j.totalCount > j.returnedCount ? `\n(${j.totalCount - j.returnedCount} more not shown)` : '';
    return `${j.directory ?? 'The folder'}: ${j.fileCount ?? 0} file(s), ${j.folderCount ?? 0} folder(s)\n${lines.join('\n')}${more}`;
  } catch {
    return text;
  }
}

/** The tool arguments for a parsed request (the tools resolve "Downloads" and invented user folders themselves). */
export function directFileToolArgs(r: DirectFileRequest): Record<string, unknown> {
  switch (r.tool) {
    case 'find_files': return { pattern: r.pattern, ...(r.folder ? { searchRoots: [r.folder] } : {}) };
    case 'search_content': return { pattern: r.pattern, ...(r.folder ? { searchRoots: [r.folder] } : {}) };
    case 'read_file': return { filePath: r.path, startLine: r.startLine, endLine: r.endLine };
    case 'list_directory': return { dirPath: r.folder };
  }
}
