/** The model-facing description of `forge_spell` (core/shared/spellSpec.ts validates the spec). */
export const FORGE_SPELL_DESCRIPTION = [
  'Turn a file-organizing procedure that just worked (or that the user describes) into a reusable, VERIFIED spell: a typed recipe, not code.',
  'Core stores it as a new INACTIVE version and rehearses it on copies of example folders: it plans every move, runs them in the copy and reads',
  'every file back; bad examples must make the plan halt. Only the user activates a passing version (in the Spells window); then preview_spell',
  'and cast_spell run it on new folders with no model call. Never write JS, shell or paths outside the workspace.',
  'spec = { schema: 1, id: "lowercase_key", title, match: { extensions: [".txt"|".md"|".csv"|".pdf"|".docx"] }, fields: [Field], destination: "{field}/{field}",',
  'rename?: "{field}_{stem}{ext}", action: "move"|"copy", summary?: { file: "name.csv", columns: [field keys, name, stem, ext, destination] } }.',
  'Field = { key, from: "content"|"name"|"modified" (the file date as YYYY-MM-DD), pattern: a regular expression with EXACTLY ONE capture group (multiline, at most 200 characters), required: true|false,',
  'format?: "text"|"year"|"slug" }. Built-in placeholders: {name} (file name), {stem} (without extension), {ext} (with the dot).',
  'Example (invoices): fields vendor ^Vendor:\\s*(.+)$ slug required, year ^Date:\\s*(\\d{4}) year required; destination "{vendor}/{year}"; action move.',
  'A required field that is not found halts the whole run before anything moves. Repairing a spell = forge the corrected spec again (a new version).',
].join(' ');
