#!/usr/bin/env node
/**
 * Directive 2026-12-14, P3: shipped code must not assume the owner's PC or replay acceptance scenarios.
 * Fails (exit 1) when production sources contain an owner directory, an owner name, or a known acceptance-scenario
 * literal. Tests, scripts and docs are not scanned. Layout conventions for optional integrations live in one file
 * (core/shared/localIntegrations.ts), which is the only allowed place for them.
 *
 * Usage: node scripts/check-owner-assumptions.mjs [--list]
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const SCAN_DIRS = ['core/api', 'core/db', 'core/domain', 'core/runtime', 'core/shared', 'apps/desktop/src', 'apps/desktop/renderer-v2/src'];
const SCAN_FILES = ['core/index.ts'];
const EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs']);

/** Each rule: a pattern and why it is not allowed. */
const RULES = [
  { re: /[A-Z]:\\\\+(?:Projects|AI|PandeshP0Dev)\\\\+/i, why: 'an owner directory (use runtime discovery or core/shared/localIntegrations.ts)' },
  { re: /[A-Z]:\\\\+Pandesh(?:P0Dev)?\b/, why: 'an owner install/scratch directory' },
  { re: /\bsiddh(?:u|arth)?\b/i, why: 'an owner name' },
  { re: /\bdevradar\b/i, why: 'an owner project name' },
  { re: /\bsnowy park\b/i, why: 'an acceptance-scenario literal' },
  { re: /\bContract Inventory Table\b/, why: 'an acceptance-scenario output format' },
];

/** Files allowed to hold a rule's literal, with the reason (keep this list short and justified). */
const ALLOW = new Map([
  ['core/shared/localIntegrations.ts', 'the one documented home of optional-integration layout conventions'],
  // The Gmail contract-extraction background job (a user feature with its own table); scheduled to become a mission
  // template (competitive analysis U-34). It is not a chat-reply rewrite.
  ['core/domain/contractInventory.ts', 'background contract-extraction job output (U-34 follow-up)'],
]);

function walk(dir, out) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'test' && e.name !== '__tests__') walk(full, out); continue; }
    if (EXTENSIONS.has(path.extname(e.name)) && !/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(e.name)) out.push(full);
  }
}

const files = [];
for (const d of SCAN_DIRS) walk(path.join(ROOT, d), files);
for (const f of SCAN_FILES) if (fs.existsSync(path.join(ROOT, f))) files.push(path.join(ROOT, f));

const findings = [];
for (const file of files) {
  const rel = path.relative(ROOT, file).split(path.sep).join('/');
  if (ALLOW.has(rel)) continue;
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  lines.forEach((line, i) => {
    for (const rule of RULES) if (rule.re.test(line)) findings.push(`${rel}:${i + 1}: ${rule.why}\n    ${line.trim().slice(0, 160)}`);
  });
}

if (process.argv.includes('--list')) console.log(`scanned ${files.length} files`);
if (findings.length) {
  console.error(`check-owner-assumptions: ${findings.length} finding(s)\n${findings.join('\n')}`);
  process.exit(1);
}
console.log(`check-owner-assumptions: clean (${files.length} files)`);
