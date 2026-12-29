import { expect, it } from 'vitest';
import { checkWrittenOutput } from '../runtime/outputChecks';

it('a code example in a note claims no value; a value in its text does', () => {
  const NOTE = '# Prices\nAdd a dish like this:\n```js\n{ name: "Dal", price: 12.90 }\n```\nThe rent is 740.55 euro.\n';
  expect(checkWrittenOutput('C:/x/NOTES.md', NOTE, 'rent 740.55').ungrounded).toEqual([]);
  expect(checkWrittenOutput('C:/x/NOTES.md', NOTE, 'rent 740.50').ungrounded).toEqual(['740.55']);
});
