/** @vitest-environment jsdom */
/**
 * Build 249 (owner, basic usability): every code block has its own Copy button, and every reply has one under it. The
 * live checks (real clicks and keys on the scratch app: Copy -> "Copied" with text + HTML on the clipboard, Ctrl+A/C/X/V/Z/Y,
 * the right-click menu, pasted images, selecting and copying reply text) are recorded in the PR; this pins the markup.
 */
import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Markdown } from '../renderer-v2/src/markdown';

describe('copy buttons', () => {
  it('a fenced code block renders with its own Copy code button, the code exactly as shown', () => {
    const html = renderToStaticMarkup(React.createElement(Markdown, { text: 'Run this:\n\n```powershell\nnpm test\nnpm run compile\n```\n\nDone.' }));
    expect(html).toMatch(/class="code-block"/);
    expect(html).toMatch(/class="copy-btn code-copy"[^>]*aria-label="Copy code"/);
    expect(html).toMatch(/<pre[^>]*>npm test\nnpm run compile<\/pre>/);
    expect((html.match(/copy-btn/g) ?? []).length).toBe(1);
  });

  it('every reply in the transcript, old ones too, gets a Copy button with its formatted text', () => {
    const chat = fs.readFileSync(path.join(__dirname, '..', 'renderer-v2', 'src', 'Chat.tsx'), 'utf8');
    expect(chat).toMatch(/className="msg-assistant" data-msg=\{m\.id\}/);
    expect(chat).toMatch(/<CopyButton label="Copy" getText=\{\(\) => `\$\{shownReply\(m\)\.text\}/);
  });

  it('the right-click menu uses only Electron\'s built-in edit roles', () => {
    const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.ts'), 'utf8');
    expect(main).toMatch(/function attachStandardContextMenu/);
    for (const role of ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll']) expect(main).toContain(`role: '${role}'`);
    expect(main).toMatch(/attachStandardContextMenu\(window\);/);
    expect(main).toMatch(/clipboard\.write\(\[new ClipboardItem\(\{ 'text\/plain'/);
  });
});
