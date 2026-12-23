/** A whole rewrite of a program that leaves most of the program out. */
import { describe, expect, it } from 'vitest';
import { lostInRewrite, lostInRewriteText } from '../runtime/lostInRewrite';

const SHOP = `import { loadConfig, loadProducts, loadOrder } from './src/store.mjs';
const [command, ...rest] = process.argv.slice(2);
try {
  if (command === 'list') {
    console.log(listText(loadProducts()));
  } else if (command === 'receipt') {
    const order = loadOrder(rest[0]);
    const config = loadConfig();
    console.log(receiptText(order, loadProducts(), config));
  } else if (command === 'csv') {
    console.log(csvText(loadOrder(rest[0]), loadProducts()));
  } else {
    console.error('usage: node shop.mjs list | receipt <order> | csv <order>');
    process.exitCode = 2;
  }
} catch (err) {
  console.error(err.message);
}
`;
const ONLY_LIST = `const args = process.argv.slice(2);
if (args[0] === 'list') {
  const config = loadConfig();
  console.log(listText(loadProducts(), args.includes('--chf') ? config.rates.CHF : 1));
} else {
  console.error('usage: node shop.mjs list');
}
`;
const ASKED = 'Can you make the list and the receipt show francs when I put --chf at the end?';

describe('a rewrite that loses the program', () => {
  it('is found, with the lines that would go', () => {
    const lost = lostInRewrite('shop.mjs', SHOP, ONLY_LIST, ASKED)!;
    expect(lost).toContain("} else if (command === 'receipt') {");
    expect(lostInRewriteText('shop.mjs', lost)).toMatch(/^NOT WRITTEN YET: the new text of shop\.mjs leaves out \d+ lines/);
  });
  it('a full rewrite with one more option, or with renamed parts, is none', () => {
    expect(lostInRewrite('shop.mjs', SHOP, SHOP.replace("listText(loadProducts())", "listText(loadProducts(), chf)").replace('try {', 'const chf = rest.includes("--chf");\ntry {'), ASKED)).toBeNull();
    expect(lostInRewrite('shop.mjs', SHOP, SHOP.replace(/config/g, 'settings'), ASKED)).toBeNull();
  });
  it('not when the person wants it so, not for a text or a page, not for a tiny file', () => {
    expect(lostInRewrite('shop.mjs', SHOP, ONLY_LIST, 'Remove the receipt and csv commands.')).toBeNull();
    expect(lostInRewrite('shop.mjs', SHOP, ONLY_LIST, 'Bitte vereinfache das Programm.')).toBeNull();
    expect(lostInRewrite('notes.md', SHOP, ONLY_LIST, ASKED)).toBeNull();
    expect(lostInRewrite('a.mjs', 'const a = 1;\nconst b = 2;\n', 'const c = 3;\n', ASKED)).toBeNull();
  });
});
