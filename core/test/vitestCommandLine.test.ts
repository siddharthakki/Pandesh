import * as path from 'node:path';
import { expect, it } from 'vitest';
// @ts-expect-error a plain script without types
import { splitForCommandLine } from '../../scripts/lib/vitest-runner.mjs';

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
