/** The task capsule page's own styles; the chat inside uses the app's stylesheet (app.css), here in its dark theme. */
export const CAPSULE_CSS = `
html,body{margin:0;height:100%;overflow:hidden;background:#0b0f14}
#root{position:fixed;inset:0}
.pcap{display:flex;flex-direction:column;height:100%;background:var(--canvas,#0b0f14);color:var(--ink,#e8eef5)}
.pcap-head{display:flex;align-items:center;gap:8px;padding:8px 10px;border-bottom:1px solid var(--line,#1f2933);-webkit-app-region:drag;user-select:none;font:600 13px var(--font-ui,'Segoe UI',system-ui,sans-serif)}
.pcap-head button,.pcap-pill button{-webkit-app-region:no-drag}
.pcap-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pcap-chip{display:inline-flex;align-items:center;gap:6px;font:600 11px/1 'Segoe UI',system-ui,sans-serif;letter-spacing:.08em;text-transform:uppercase;border:1px solid rgba(140,200,255,.25);border-radius:999px;padding:4px 9px;color:#bfe6ff;background:rgba(8,14,22,.72);white-space:nowrap}
.pcap-dot{width:9px;height:9px;border-radius:50%;background:#6b7785;flex:none}
.pcap-dot.working{background:#4cc2ff;animation:pcap-pulse 1.2s ease-in-out infinite}
.pcap-dot.needs{background:#ffb454}
.pcap-dot.done{background:#5bd68a}
.pcap-dot.failed{background:#ff6b5e}
.pcap-dot.stopped{background:#9aa5b1}
@keyframes pcap-pulse{0%,100%{opacity:1}50%{opacity:.35}}
@media (prefers-reduced-motion:reduce){.pcap-dot.working{animation:none}}
.pcap-body{flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden}
.pcap-body > *{flex:1;min-height:0}
.pcap-pill{display:flex;align-items:center;gap:8px;height:52px;box-sizing:border-box;padding:0 8px 0 14px;background:#0b0f14;color:#e8eef5;border:1px solid rgba(140,200,255,.28);border-radius:26px;-webkit-app-region:drag;user-select:none;cursor:grab;font:600 13px 'Segoe UI',system-ui,sans-serif;outline-offset:-3px}
.pcap-pill .pcap-title{font-weight:600}
.pcap-pill .pcap-word{font:600 10px/1 'Segoe UI',system-ui,sans-serif;letter-spacing:.1em;text-transform:uppercase;color:#9fb3c8;white-space:nowrap}
.pcap-pill button,.pcap-head button{background:transparent;color:inherit;border:0;border-radius:8px;width:30px;height:30px;font-size:15px;cursor:pointer}
.pcap-pill button:hover,.pcap-head button:hover{background:rgba(255,255,255,.1)}
.pcap-head button.pcap-open{width:auto;padding:0 10px;height:26px;font:600 11px 'Segoe UI',system-ui,sans-serif;background:#ffb454;color:#1a1204;border-radius:999px;white-space:nowrap}
.pcap-head button.pcap-open:hover{background:#ffc47a}
.pcap-chips{display:flex;flex-wrap:wrap;gap:6px;padding:6px 10px 2px}
.pcap-selchip{display:inline-flex;align-items:center;gap:6px;max-width:100%;box-sizing:border-box;border:1px solid rgba(140,200,255,.28);background:rgba(8,14,22,.8);color:#d8e6f3;border-radius:999px;padding:3px 4px 3px 10px;font:12px 'Segoe UI',system-ui,sans-serif}
.pcap-selkind{color:#7fc4ff;flex:none}
.pcap-sellabel{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:300px}
.pcap-selnote{color:#9fb3c8;font-size:11px;white-space:nowrap}
.pcap-selchip button{background:transparent;color:inherit;border:0;border-radius:50%;width:20px;height:20px;font-size:11px;cursor:pointer;flex:none}
.pcap-selchip button:hover{background:rgba(255,255,255,.14)}
.pcap-crash{position:fixed;left:0;bottom:0;max-width:300px;font:12px 'Segoe UI',system-ui,sans-serif;color:#fff;background:#3a1212;padding:8px;border-radius:8px}
`;
