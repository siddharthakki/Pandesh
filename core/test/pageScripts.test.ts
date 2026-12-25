/** A page whose script cannot start is told right after it was written (outputChecks.ts). */
import { describe, expect, it } from 'vitest';
import { scriptProblem } from '../runtime/outputChecks';

const page = (...scripts: string[]) => `<!doctype html>\n<html><body><canvas id="c"></canvas>\n${scripts.join('\n')}\n</body></html>`;
const js = (code: string) => `<script>\n${code}\n</script>`;

describe('scripts inside a page', () => {
  it.each([
    ['a name the browser has already', js('let top, tctx; // the sky\nfunction go() {}'), /already has "top"/],
    ['the same name twice', js('const a = 1;\nlet a = 2;'), /'a' has already been declared \(line 5\)/],
    ['the same name in two scripts', js('const sky = 1;') + js('let sky = 2;'), /"sky" is declared in two scripts/],
    ['a bracket too few', js('function draw() {\n  if (true) {\n}'), /cannot start.*\(line \d+\)/],
  ])('%s', (_n, script, said) => { expect(scriptProblem(page(script))).toMatch(said); });
  it.each([
    ['ordinary', js('let x = 1; for (const top of [1]) x += top; function f(top) { return top; }\nconst o = { top: 1 }; document.title = "a"; requestAnimationFrame(() => f(o.top));')],
    ['top inside a function', js('function f() { let top = 1; const location = 2; return top + location; }')],
    ['var may repeat', js('var a = 1; function g() {}') + js('var a = 2; function g() {}')],
    ['files, modules, data and comments', '<script src="three.js"></script><script type="module">import * as T from "./t.js"; let top = 1;</script><script type="application/json">{"a": </script><!-- <script>broken(</script> -->'],
    ['no script', ''],
  ])('says nothing: %s', (_n, script) => { expect(scriptProblem(page(script))).toBeNull(); });
});
