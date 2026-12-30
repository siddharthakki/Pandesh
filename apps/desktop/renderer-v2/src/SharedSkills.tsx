import React, { useEffect, useRef, useState } from 'react';
import { api, errorText } from './bridge';
import { countText, findShared, giveLabel, giveQuestion, libraryText, nameOf, stateText, type Agent, type OwnSkill, type Shelf, type Source } from './sharedSkillsModel';

/** One shelf of skills for Claude, ChatGPT, Hermes and Pandesh (core/platform/skills/sharedSkills.ts). Opened on a click: reading the folders of four programs is not for every visit. */
export function SharedSkills({ onChanged }: { onChanged: () => Promise<void> | void }) {
  const [shelf, setShelf] = useState<Shelf | null>(null);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [agent, setAgent] = useState<Source | 'all'>('all');
  const [words, setWords] = useState('');
  const [chosen, setChosen] = useState('');
  const [asking, setAsking] = useState<{ skill: OwnSkill; agent: Agent; text: string } | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const load = async () => { try { const s = await api.skills('shared') as Shelf; if (alive.current) setShelf(s); } catch (err) { if (alive.current) setNotice({ text: errorText(err), error: true }); } };
  const share = async (to: Source, name: string, what: 'import' | 'give' | 'take-back', done: string) => {
    setBusy(true); setNotice(null); setAsking(null);
    try { await api.skills('share', { agent: to, name, what }); setNotice({ text: done }); } catch (err) { setNotice({ text: errorText(err), error: true }); }
    finally { setBusy(false); await load(); await onChanged(); }
  };
  const agentName = (id: Source) => shelf?.agents.find((a) => a.id === id)?.name ?? id;
  const here = shelf?.agents.filter((a) => a.here) ?? [];
  const givable = here.filter((a): a is typeof a & { id: Agent } => a.id !== 'library');
  const found = shelf ? findShared(shelf.skills, agent, words) : null;
  const own = shelf?.own.find((s) => s.id === chosen) ?? null;
  const give = (skill: OwnSkill, to: Agent) => {
    const back = skill.given[to] === 'yes'; const question = back ? null : giveQuestion(skill, to, agentName(to));
    if (question) { setAsking({ skill, agent: to, text: question }); return; }
    void share(to, skill.id, back ? 'take-back' : 'give', back ? `${agentName(to)} no longer has "${skill.name}".` : `${agentName(to)} has "${skill.name}" now. It sees it in its next new chat.`);
  };

  return (
    <details className="card" data-testid="skills-shared" onToggle={(e) => { if (e.currentTarget.open && !shelf) void load(); }}>
      <summary className="title" style={{ cursor: 'pointer' }}>Share skills with Claude, ChatGPT and Hermes</summary>
      {notice && <div className={`notice${notice.error ? ' error' : ''}`} role={notice.error ? 'alert' : 'status'}>{notice.text}</div>}
      {!shelf && !notice && <span className="meta">Looking at what they have…</span>}
      {shelf && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 8 }}>
          <span className="meta">{shelf.agents.map((a) => `${a.name}: ${a.here ? countText(shelf.skills.filter((s) => s.agent === a.id).length) : 'not on this PC'}`).join(' · ')}</span>

          <div role="group" aria-label="Give a skill of Pandesh to another agent" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <label className="meta" htmlFor="share-own">Give one of Pandesh's skills to the others</label>
            <select id="share-own" value={chosen} disabled={busy} onChange={(e) => { setChosen(e.target.value); setAsking(null); }}>
              <option value="">Choose a skill…</option>
              {shelf.own.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
            {own && <span className="meta">{own.description}</span>}
            {own && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                {givable.map((a) => { const label = giveLabel(a.name, own.given[a.id]); return label
                  ? <button key={a.id} type="button" className="btn small" data-testid={`share-give-${a.id}`} disabled={busy} onClick={() => give(own, a.id)}>{label}</button>
                  : <span key={a.id} className="meta">{a.name} has its own changed copy; it stays as it is.</span>; })}
              </div>
            )}
            {asking && (
              <div className="notice" role="group" aria-label="Confirm">
                {asking.text}
                <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                  <button type="button" className="btn small primary" disabled={busy} onClick={() => void share(asking.agent, asking.skill.id, 'give', `${agentName(asking.agent)} has "${asking.skill.name}" now. It sees it in its next new chat.`)}>Give it</button>
                  <button type="button" className="btn small" onClick={() => setAsking(null)}>Cancel</button>
                </div>
              </div>
            )}
          </div>

          <div role="group" aria-label="Bring a skill of another agent into Pandesh" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <label className="meta" htmlFor="share-find">Bring one of theirs, or one from your skill library, into Pandesh. It comes as a suggestion and is not used before you turn it on.</label>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <input id="share-find" type="search" placeholder="Search, for example: video" value={words} onChange={(e) => setWords(e.target.value)} style={{ flex: '1 1 180px', minWidth: 0 }} />
              <select aria-label="Whose skills" value={agent} onChange={(e) => setAgent(e.target.value as Source | 'all')}>
                <option value="all">All</option>{here.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </div>
            {found?.shown.map((s) => (
              <div key={`${s.agent}:${s.name}`} data-testid={`shared-${s.agent}-${s.name}`} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', justifyContent: 'space-between', borderTop: '1px solid var(--line, rgba(128,128,128,.25))', paddingTop: 6 }}>
                <div style={{ minWidth: 0 }}>
                  <div><strong>{nameOf(s.name)}</strong> <span className="meta" style={{ display: 'inline' }}>· {agentName(s.agent)}</span></div>
                  <div className="meta" style={{ overflowWrap: 'anywhere' }}>{s.description}</div>
                  {libraryText(s) && <div className="meta">{libraryText(s)}</div>}
                  {stateText(s) && <div className="meta">{stateText(s)}</div>}
                </div>
                {!s.problem && (s.state === 'new' || s.state === 'changed') && <button type="button" className="btn small" style={{ flex: 'none' }} disabled={busy} onClick={() => void share(s.agent, s.name, 'import', `"${nameOf(s.name)}" is here as a suggestion. Read it and turn it on below.`)}>Bring in</button>}
              </div>
            ))}
            {found && found.total === 0 && <span className="meta">Nothing found.</span>}
            {found && found.total > found.shown.length && <span className="meta">{found.total - found.shown.length} more. Search to see them.</span>}
          </div>
        </div>
      )}
    </details>
  );
}
