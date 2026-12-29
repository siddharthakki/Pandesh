/** Text that inspect_page fills in reaches a page that watches its fields as React does (browserInspection.ts). */
import { expect, it } from 'vitest';
import * as fs from 'node:fs'; import * as os from 'node:os'; import * as path from 'node:path';
import { createBrowserCapabilityAdapter } from '../runtime/browserCapability';

/** React's way (inputValueTracking.js): it lays its own "value" over the field, and an input event counts only when the field then holds something it did not see set. */
const PAGE = `<!doctype html><title>Order</title><input id="name" aria-label="Name"><textarea id="note" aria-label="Note"></textarea><select id="time" aria-label="Time"><option>12:00</option><option>18:30</option></select><p id="out">nothing yet</p>
<script>const state = {}; for (const el of document.querySelectorAll('input,textarea,select')) {
  const own = Object.getOwnPropertyDescriptor(el.constructor.prototype, 'value'); let seen = el.value;
  Object.defineProperty(el, 'value', { configurable: true, get() { return own.get.call(this); }, set(v) { seen = String(v); own.set.call(this, v); } });
  for (const type of ['input', 'change']) el.addEventListener(type, () => { const now = own.get.call(el); if (now === seen) return; seen = now; state[el.id] = now; document.getElementById('out').textContent = 'Heard: ' + JSON.stringify(state); });
}</script>`;

it('a name, a note and a choice are heard by the page', async (ctx) => {
  const adapter = createBrowserCapabilityAdapter(); if (adapter.health().state !== 'available') return ctx.skip();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'typed-')); fs.writeFileSync(path.join(dir, 'index.html'), PAGE);
  try {
    const r = await adapter.run({ name: 'inspect_page', arguments: { path: 'index.html', steps: [
      { action: 'fill', selector: '#name', value: 'Test "Guest"' }, { action: 'fill', selector: '#note', value: 'two\nlines' }, { action: 'fill', selector: '#time', value: '18:30' }] } }, { cwd: dir });
    expect(r.status).toBe('succeeded'); const said = String(r.output).replace(/\\+/g, '');
    expect(said).toContain('Heard:'); expect(said).toMatch(/name":"Test "Guest""/); expect(said).toMatch(/note":"two/); expect(said).toMatch(/time":"18:30"/);
  } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
}, 60_000);
