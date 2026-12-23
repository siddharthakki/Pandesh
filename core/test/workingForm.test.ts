/**
 * A page with fields to fill in does something with them (party page of 2026-12-23: "Send RSVP" did nothing, and the guest list
 * held made-up names). No model runs here: the answers of the writer are written down.
 */
import { describe, expect, it } from 'vitest';
import { writeDesign } from '../runtime/workshopDesignWriter';
import { checkDesignHtml, deadForm } from '../shared/workshop/design';

const page = (body: string) => `<!DOCTYPE html>\n<html lang="en"><head><title>Forty</title></head><body><h1>Forty!</h1>${body}</body></html>`;
const FIELD = '<form onsubmit="return false;"><label>Name <input type="text" id="who"></label><button type="submit">I am coming</button></form><ul id="list"><li>Sarah Example</li></ul>';
const DEAD = page(FIELD);
const ALIVE = page(`${FIELD.replace(' onsubmit="return false;"', '').replace('<li>Sarah Example</li>', '')}<script>document.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); });</script>`);

function writer(...answers: string[]) {
  const asked: string[] = [];
  const fetchImpl = (async (_u: unknown, init: { body: string }) => {
    asked.push((JSON.parse(init.body) as { messages: Array<{ content: string }> }).messages.at(-1)!.content);
    return new Response(JSON.stringify({ message: { content: answers[Math.min(asked.length, answers.length) - 1] } }), { status: 200 });
  }) as unknown as typeof fetch;
  return { asked, options: { model: 'm', ollamaUrl: 'http://127.0.0.1:9', fetchImpl } };
}

describe('fields on a page', () => {
  it('are dead without a script or a handler, and only then', () => {
    expect(deadForm(DEAD)).toBe(true);
    expect(checkDesignHtml(DEAD).warnings.join(' ')).toMatch(/what people enter goes nowhere/);
    expect(deadForm(ALIVE)).toBe(false);
    expect(checkDesignHtml(ALIVE).warnings).toEqual([]);
    expect(deadForm(page('<textarea></textarea><script type="application/ld+json">{"a":1}</script>'))).toBe(true);
    expect(deadForm(page('<select onchange="show(this.value)"><option>1</option></select>'))).toBe(false);
    for (const none of ['<a href="#more">More</a><button>Call us</button>', '<form action="https://forms.example/x"><input name="n"></form>', '<form action="send.php"><input name="n"></form>', '<input type="hidden" value="1">']) expect(deadForm(page(none)), none).toBe(false);
  });

  it('that do nothing go back to the writer once, with what is wanted', async () => {
    const w = writer(DEAD, ALIVE);
    expect(await writeDesign('a party page with a list of who comes', w.options)).toMatchObject({ ok: true, html: ALIVE, warnings: [] });
    expect(w.asked).toHaveLength(2);
    expect(w.asked[1]).toMatch(/no script that takes what people enter[\s\S]*made-up entries/);
    const never = writer(DEAD);
    const kept = await writeDesign('a party page', never.options);
    expect(never.asked).toHaveLength(2);
    expect(kept).toMatchObject({ ok: true, warnings: [expect.stringMatching(/goes nowhere/)] });
  });

  it('a page that gets a new look is not asked for a script it never had', async () => {
    const w = writer(DEAD);
    expect(await writeDesign('nicer', { ...w.options, source: DEAD })).toMatchObject({ ok: true });
    expect(w.asked).toHaveLength(1);
  });
});
