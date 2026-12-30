/** @vitest-environment jsdom */
/** The shared shelf of skills as a person meets it. Simulated Core: nobody's folder is touched. */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { findShared, type Shelf } from '../renderer-v2/src/sharedSkillsModel';

const no = { claude: 'no', chatgpt: 'no', hermes: 'no' } as const;
let shelf: Shelf; let calls: unknown[];
const bridge = { skills: vi.fn(async (action: string, args?: Record<string, unknown>) => { if (action === 'shared') return shelf; calls.push(args); if (args?.name === 'broken') throw new Error('refused: it did not pass the check'); return { ok: true }; }), onEvent: () => () => undefined };
let SharedSkills: typeof import('../renderer-v2/src/SharedSkills').SharedSkills;
beforeAll(async () => { (window as unknown as { desktop: unknown }).desktop = bridge; ({ SharedSkills } = await import('../renderer-v2/src/SharedSkills')); });
beforeEach(() => {
  calls = []; const s = (agent: 'claude' | 'hermes', name: string, state: 'new' | 'draft' = 'new', problem: string | null = null) => ({ agent, name, description: `About ${name}`, chars: 900, files: 0, problem, state });
  shelf = { agents: [{ id: 'claude', name: 'Claude', here: true }, { id: 'chatgpt', name: 'ChatGPT', here: false }, { id: 'hermes', name: 'Hermes', here: true }],
    skills: [s('claude', 'bread'), s('claude', 'broken'), s('claude', 'video-cut', 'draft'), s('hermes', 'too-big', 'new', 'it is too long'), ...Array.from({ length: 30 }, (_, i) => s('claude', `video-${i}`))],
    own: [{ id: 'teach-me', name: 'Teach me something', description: 'Lessons.', private: false, given: { ...no, hermes: 'yes' } }, { id: 'learned-x', name: 'Weekly letter', description: 'Mine.', private: true, given: { ...no } }] };
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });
const open = async () => { const changed = vi.fn(); render(React.createElement(SharedSkills, { onChanged: changed })); expect(bridge.skills).not.toHaveBeenCalled(); const d = screen.getByTestId('skills-shared') as HTMLDetailsElement; await act(async () => { d.open = true; fireEvent(d, new Event('toggle')); }); return changed; };
const press = (el: HTMLElement) => act(async () => { fireEvent.click(el); });

describe('the shared shelf', () => {
  it('looks at the folders only when it is opened, shows a dozen and finds the rest', async () => {
    await open(); expect(screen.getByText(/Claude: 33 skills · ChatGPT: not on this PC · Hermes: 1 skill$/)).toBeTruthy(); expect(screen.getAllByText('Bring in')).toHaveLength(10);
    await act(async () => { fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'about bread' } }); }); expect(screen.getAllByText('Bring in')).toHaveLength(1); expect(findShared(shelf.skills, 'hermes', '').total).toBe(1);
  });
  it('shows the library with its subject, its best ones and what its check noted, and gives nothing to it', async () => {
    shelf.agents.push({ id: 'library', name: 'Your skill library', here: true }); shelf.skills.unshift({ agent: 'library', name: 'mattpocock-tdd', description: 'Test first.', chars: 900, files: 0, problem: null, state: 'new', category: 'Coding', pick: true, caution: 'holds commands that delete' });
    await open(); expect(screen.getByTestId('shared-library-mattpocock-tdd').textContent).toMatch(/Coding · one of its best · Note: holds commands that delete/); expect(findShared(shelf.skills, 'all', 'coding').total).toBe(1);
    await act(async () => { fireEvent.change(screen.getByLabelText(/Give one of Pandesh/), { target: { value: 'teach-me' } }); }); expect(screen.queryByTestId('share-give-library')).toBeNull(); expect(screen.getByTestId('share-give-claude')).toBeTruthy();
    await press(screen.getByTestId('shared-library-mattpocock-tdd').querySelector('button')!); expect(calls).toEqual([{ agent: 'library', name: 'mattpocock-tdd', what: 'import' }]);
  });
  it('brings one in, and says why when Core refuses', async () => {
    const changed = await open(); const at = (n: string) => screen.getByTestId(`shared-claude-${n}`).querySelector('button')!; await press(at('bread')); expect(calls).toEqual([{ agent: 'claude', name: 'bread', what: 'import' }]); expect(changed).toHaveBeenCalled(); expect(screen.getByRole('status').textContent).toMatch(/here as a suggestion/);
    await press(at('broken')); expect(screen.getByRole('alert').textContent).toMatch(/did not pass the check/); expect(screen.getByTestId('shared-claude-video-cut').querySelector('button')).toBeNull(); expect(screen.getByTestId('shared-hermes-too-big').textContent).toMatch(/Cannot be brought in/);
  });
  it('gives and takes back, and asks before the person\'s own words go to the cloud', async () => {
    await open(); const choose = (v: string) => act(async () => { fireEvent.change(screen.getByLabelText(/Give one of Pandesh/), { target: { value: v } }); });
    await choose('teach-me'); expect(screen.queryByTestId('share-give-chatgpt')).toBeNull(); await press(screen.getByText('Give to Claude')); await press(screen.getByText('Take back from Hermes')); expect(calls).toEqual([{ agent: 'claude', name: 'teach-me', what: 'give' }, { agent: 'hermes', name: 'teach-me', what: 'take-back' }]);
    calls = []; await choose('learned-x'); await press(screen.getByText('Give to Claude')); expect(calls).toEqual([]); expect(screen.getByLabelText('Confirm').textContent).toMatch(/leaves this PC/); await press(screen.getByText('Give it')); expect(calls).toHaveLength(1);
    calls = []; await press(screen.getByText('Give to Hermes')); expect(calls).toHaveLength(1); expect(screen.queryByLabelText('Confirm')).toBeNull(); // Hermes runs on this PC
  });
});
