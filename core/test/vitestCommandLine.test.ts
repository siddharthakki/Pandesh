import * as path from 'node:path';
import { expect, it } from 'vitest';
// @ts-expect-error a plain script without types
import { shardOf, splitForCommandLine } from '../../scripts/lib/vitest-runner.mjs';

it('a long list of test files is run in parts that fit one Windows command line, and none is lost', () => {
  const root = path.resolve('repo');
  const files = Array.from({ length: 1400 }, (_, i) => path.join(root, 'core', 'test', `aRatherLongNameOfATestFile${i}.test.ts`));
  const parts = splitForCommandLine(root, files) as string[][];
  expect(parts.length).toBeGreaterThan(1);
  for (const part of parts) expect(part.join('" "').length).toBeLessThan(25_000);
  expect(parts.flat()).toEqual(files.map((f) => path.relative(root, f).replace(/\\/g, '/')));
  expect(splitForCommandLine(root, files.slice(0, 600))).toHaveLength(2);
  expect(splitForCommandLine(root, ['core/test/a.test.ts'])).toEqual([['core/test/a.test.ts']]);
});

it('machines that share the tests run every file once, in whatever order they found them', () => {
  const files = Array.from({ length: 616 }, (_, i) => `core/test/t${i}.test.ts`);
  const parts = [1, 2, 3, 4].map((i) => shardOf(i % 2 ? files : [...files].reverse(), `${i}/4`) as string[]);
  expect(parts.flat().sort()).toEqual([...files].sort());
  expect(parts.map((p) => p.length)).toEqual([154, 154, 154, 154]);
  expect(shardOf(files, '')).toEqual(files);
  for (const bad of ['0/4', '5/4', '2', 'a/b']) expect(() => shardOf(files, bad), bad).toThrow(/--shard needs/);
});
