/**
 * Entry of renderer/v2/capsule.js: a task capsule's page (renderer/v2/capsule.html), a window of its own with the same
 * preload, bridge and CSP as the main window. Dark by default.
 */
import React from 'react';
import { createRoot } from 'react-dom/client';
import { api } from '../bridge';
import { CapsuleApp } from './CapsuleApp';
import { CAPSULE_CSS } from './capsuleStyles';

class Boundary extends React.Component<{ children: React.ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error) { console.error('Pandesh task capsule error:', error); }
  render() {
    if (!this.state.error) return this.props.children;
    return <div className="pcap-crash" role="alert">This window hit an error: {this.state.error.message} <button type="button" onClick={() => location.reload()}>Reload</button></div>;
  }
}

const root = document.getElementById('root');
if (!root) throw new Error('missing #root');
document.documentElement.dataset.theme = 'dark';
const style = document.createElement('style');
style.textContent = CAPSULE_CSS;
document.head.appendChild(style);
if (api) createRoot(root).render(<Boundary><CapsuleApp /></Boundary>);
