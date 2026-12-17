/**
 * Entry of renderer/v2/companion.js: the desktop panda's page (renderer/v2/companion.html), a window of its own with the
 * same preload, bridge and CSP as the main window.
 */
import React from 'react';
import { createRoot } from 'react-dom/client';
import { api } from '../bridge';
import { CompanionApp } from './CompanionApp';
import { COMPANION_CSS } from './companionStyles';

class Boundary extends React.Component<{ children: React.ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error) { console.error('Pandesh desktop panda error:', error); }
  render() {
    if (!this.state.error) return this.props.children;
    return <div className="pcomp-crash" role="alert">The desktop panda hit an error: {this.state.error.message} <button type="button" onClick={() => location.reload()}>Reload</button></div>;
  }
}

const root = document.getElementById('root');
if (!root) throw new Error('missing #root');
const style = document.createElement('style');
style.textContent = COMPANION_CSS;
document.head.appendChild(style);
if (api) createRoot(root).render(<Boundary><CompanionApp /></Boundary>);
