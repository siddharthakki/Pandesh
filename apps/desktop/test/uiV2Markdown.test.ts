/** @vitest-environment jsdom */
import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { artifactIdOf, Markdown, plainArrows } from '../renderer-v2/src/markdown';

describe('v2 Markdown', () => {
  // Seen in the live v2 test (2026-11-10): gemma4:12b wrote "System $\rightarrow$ Connections", shown raw.
  it('shows LaTeX arrows from local models as arrows', () => {
    expect(plainArrows('go to **System** $\\rightarrow$ **Connections**')).toBe('go to **System** → **Connections**');
    expect(plainArrows('A $\\to$ B $ \\Rightarrow $ C')).toBe('A → B ⇒ C');
    expect(plainArrows('costs $5 and $10')).toBe('costs $5 and $10');
  });

  // Scene 13 (2026-12-16): after a local picture was made the chat showed the raw `![...](artifact:...)` text.
  it('reads the id of an artifact address and nothing else', () => {
    expect(artifactIdOf('artifact:artifact_271a72b5-3be8-4b64-9c12-fe4e2464f1a0')).toBe('artifact_271a72b5-3be8-4b64-9c12-fe4e2464f1a0');
    for (const bad of ['https://x.test/a.png', 'artifact:', 'artifact:a b', 'artifact:../../x', 'file:///C:/x.png']) expect(artifactIdOf(bad), bad).toBeNull();
  });

  it('an artifact picture is not shown as raw markdown, and is not turned into a web link', () => {
    const alt = 'A cinematic close-up of a rustic bakery window at sunrise, golden hour lighting.';
    const html = renderToStaticMarkup(React.createElement(Markdown, { text: `Here is your image (model.safetensors):\n\n![${alt}](artifact:artifact_271a72b5-3be8-4b64-9c12-fe4e2464f1a0)\n\nGenerated 1 verified image` }));
    expect(html).not.toContain('](artifact:');
    expect(html).not.toContain('![');
    expect(html).toContain('Open the picture');
    expect(html).toContain('Generated 1 verified image');
  });

  it('a link to a stored file shows its name as a button, not the raw address', () => {
    const html = renderToStaticMarkup(React.createElement(Markdown, { text: 'Saved [report.pdf](artifact:artifact_abc-123) for you.' }));
    expect(html).not.toContain('artifact:');
    expect(html).toContain('report.pdf');
    expect(html).toContain('<button');
  });

  it('a point below a numbered item stays below it, and the numbers go on', () => {
    const html = (text: string) => renderToStaticMarkup(React.createElement(Markdown, { text })).replace(/ style="[^"]*"/g, '');
    expect(html('1. Anna\n   - checked\n   - file\n2. Boris\n   - checked')).toContain('<ol><li>Anna<ul><li>checked</li><li>file</li></ul></li><li>Boris<ul><li>checked</li></ul></li></ol>');
    expect(html('- a\n  - b\n    - c\n- d')).toContain('<ul><li>a<ul><li>b<ul><li>c</li></ul></li></ul></li><li>d</li></ul>');
    expect(html('1. a\n2. b\n3. c')).toContain('<ol><li>a</li><li>b</li><li>c</li></ol>'); expect(html('3. c\n4. d')).toContain('<ol start="3">');
    expect(html('- a\n- b\n1. c')).toContain('<ul><li>a</li><li>b</li></ul><ol><li>c</li></ol>');
    // One space more or less is no level of its own.
    expect(html('- a\n - b\n- c')).toContain('<ul><li>a</li><li>b</li><li>c</li></ul>');
  });

  it('a malformed artifact address stays plain text (never a button that opens something else)', () => {
    const html = renderToStaticMarkup(React.createElement(Markdown, { text: '![x](artifact:../../secret)' }));
    expect(html).not.toContain('<button');
  });
});
