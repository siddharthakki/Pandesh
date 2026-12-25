/**
 * No invisible control characters in the source. A script once wrote "\b" as a backspace into four patterns: they looked right on the screen
 * and never matched, from November to 25 December 2026 (PDF jobs, receipts, "I have noted that", a window that is already open).
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, it } from 'vitest';

const root = path.resolve(__dirname, '..', '..');
const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (/^(?:node_modules|dist|out|build|\..*)$/.test(e.name) ? [] : e.isDirectory() ? files(path.join(dir, e.name)) : /\.(?:ts|tsx|mjs|cjs)$/.test(e.name) ? [path.join(dir, e.name)] : []));

it('the source has no invisible control characters', () => {
  const found: string[] = [];
  for (const f of ['core', 'apps', 'scripts'].flatMap((d) => files(path.join(root, d)))) fs.readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
    // eslint-disable-next-line no-control-regex
    if (/[\x01-\x08\x0b\x0c\x0e-\x1f]/.test(line)) found.push(`${path.relative(root, f)}:${i + 1}`);
  });
  expect(found).toEqual([]);
});
