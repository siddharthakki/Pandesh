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
.pcap.glow{border:1px solid rgba(45,212,191,.55);box-shadow:inset 0 0 0 1px rgba(45,212,191,.12),inset 0 0 28px rgba(45,212,191,.10);background:radial-gradient(120% 60% at 0% 0%,rgba(20,90,90,.22),transparent 60%),var(--canvas,#0b0f14)}
.pcap.glow.working{border-color:rgba(56,189,248,.7)}
.pcap.glow.needs{border-color:rgba(251,191,36,.75)}
.pcap.glow.failed{border-color:rgba(248,113,113,.7)}
.pcap-face{width:40px;height:40px;border-radius:50%;object-fit:cover;border:1px solid rgba(45,212,191,.6);box-shadow:0 0 12px rgba(45,212,191,.35);flex:none;-webkit-app-region:no-drag}
.pcap-face3d{width:1px;height:1px;opacity:0;flex:none;pointer-events:none}
.pcap-face3d.ready{width:56px;height:56px;opacity:1;border-radius:50%;border:1px solid rgba(45,212,191,.6);box-shadow:0 0 12px rgba(45,212,191,.35);-webkit-app-region:no-drag}
.pcap-face.small{width:30px;height:30px}
.pcap-titles{display:flex;flex-direction:column;flex:1;min-width:0;line-height:1.25}
.pcap-brand{font:700 10px/1.2 "Segoe UI",system-ui,sans-serif;letter-spacing:.14em;color:#5eead4;text-transform:uppercase}
.pcap-chip.done{color:#86efac;border-color:rgba(134,239,172,.45)}
.pcap-chip.working{color:#7dd3fc;border-color:rgba(125,211,252,.5)}
.pcap-chip.needs{color:#fcd34d;border-color:rgba(252,211,77,.55)}
.pcap-chip.failed{color:#fca5a5;border-color:rgba(252,165,165,.5)}
.pcap-plan{padding:6px 12px 8px;border-bottom:1px solid rgba(45,212,191,.18);font:13px "Segoe UI",system-ui,sans-serif}
.pcap-plan-toggle{background:none;border:0;color:#99f6e4;font:600 12px "Segoe UI",system-ui,sans-serif;cursor:pointer;padding:2px 0}
.pcap-plan ol{list-style:none;margin:4px 0 0;padding:0;max-height:140px;overflow:auto}
.pcap-plan li{padding:2px 0;color:#c9d6e3}
.pcap-plan li.completed{color:#86efac}
.pcap-plan li.in_progress{color:#7dd3fc;font-weight:600}
.pcap-bar{display:inline-block;width:46px;height:5px;border-radius:3px;background:rgba(255,255,255,.12);overflow:hidden;flex:none}
.pcap-bar>span{display:block;height:100%;background:linear-gradient(90deg,#2dd4bf,#38bdf8)}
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
.papp{height:100%;overflow:auto;padding:12px 14px 20px;box-sizing:border-box;background:#0b0f14;color:#e8eef5;font:14px/1.4 'Segoe UI',system-ui,sans-serif}
.papp-top{display:flex;align-items:baseline;gap:10px;margin-bottom:8px}
.papp-name{flex:1;margin:0;font:600 18px 'Segoe UI',system-ui,sans-serif}
.papp-state{font-size:12px;color:#9fb3c8}
.papp-h{margin:0 0 8px;font:600 12px 'Segoe UI',system-ui,sans-serif;letter-spacing:.08em;text-transform:uppercase;color:#9fb3c8}
.papp-views{display:flex;flex-direction:column;gap:18px}
.papp-view{border:1px solid #1f2933;border-radius:10px;padding:10px 12px;background:#0e141b}
.papp-muted{color:#9fb3c8;margin:4px 0}
.spell-list{list-style:none;padding:0;margin:4px 0 12px}
.spell-list>li{margin:8px 0;line-height:1.5}
.spell-list ul{margin:4px 0 0 16px;padding:0;font-size:12px;color:#c9d6e3}
.proof-verified{border-color:#2f855a}
.proof-mismatch,.proof-unreadable{border-color:#c05621}
.proof-stale{border-color:#b7791f}
.mv-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px}
.mv-branch{border:1px solid rgba(45,212,191,.3);border-radius:10px;padding:8px 10px;background:#0e141b}
.mv-branch.chosen{border-color:#2dd4bf;box-shadow:0 0 14px rgba(45,212,191,.3)}
.mv-tree{list-style:none;margin:4px 0;padding:0;font:12px Consolas,monospace;color:#c9d6e3;max-height:220px;overflow:auto}
.papp-error{color:#ff8f85}
.papp-notice{display:flex;align-items:flex-start;gap:8px;padding:8px 10px;margin-bottom:10px;border-radius:8px;font-size:13px}
.papp-notice.info{background:#10222f;border:1px solid #1f4a66;color:#bfe6ff}
.papp-notice.error{background:#2a1313;border:1px solid #6b2a2a;color:#ffb4ab}
.papp-notice button{margin-left:auto;background:transparent;border:0;color:inherit;cursor:pointer;border-radius:6px;width:24px;height:24px}
.papp-scroll{overflow-x:auto}
.papp-grid{border-collapse:collapse;width:100%;min-width:max-content}
.papp-grid th,.papp-grid td{padding:4px 6px;text-align:left;border-bottom:1px solid #1a2330;vertical-align:middle}
.papp-grid th{font:600 12px 'Segoe UI',system-ui,sans-serif;color:#9fb3c8;white-space:nowrap}
.papp-grid .number{text-align:right;font-variant-numeric:tabular-nums}
.papp-grid td.act{width:1%}
.papp-grid tfoot td{border-bottom:0;padding-top:10px}
.papp-calc{color:#7fc4ff}
.papp-computed{display:inline-block;min-width:3ch;color:#d8e6f3}
.papp-input{width:100%;min-width:90px;box-sizing:border-box;background:#0b0f14;color:#e8eef5;border:1px solid #243140;border-radius:6px;padding:5px 7px;font:inherit;color-scheme:dark}
.papp-input:focus,.papp-btn:focus-visible,.papp-check:focus-visible{outline:2px solid #4cc2ff;outline-offset:1px}
.papp-input.number{text-align:right}
.papp-check{width:18px;height:18px;accent-color:#4cc2ff}
.papp-btn{background:#17212c;color:#e8eef5;border:1px solid #2a3a4c;border-radius:6px;padding:5px 12px;font:600 13px 'Segoe UI',system-ui,sans-serif;cursor:pointer}
.papp-btn:hover{background:#1f2d3b}
.papp-btn.primary{background:#2a79b0;border-color:#3a8fc9}
.papp-btn.primary:hover{background:#3489c4}
.papp-btn.quiet{background:transparent;border-color:transparent;color:#9fb3c8;padding:3px 8px}
.papp-form .papp-fields{display:flex;flex-wrap:wrap;gap:8px 10px;align-items:flex-end}
.papp-form.stacked .papp-fields{flex-direction:column;align-items:stretch;max-width:420px}
.papp-field{display:flex;flex-direction:column;gap:3px;min-width:110px}
.papp-field label{font-size:12px;color:#9fb3c8}
.papp-issues{margin:8px 0 0;padding-left:18px;color:#ffb4ab;font-size:13px}
.papp-stats{display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:10px;margin:0}
.papp-stat{background:#0b0f14;border:1px solid #1f2933;border-radius:8px;padding:8px 10px}
.papp-stat dt{font-size:12px;color:#9fb3c8}
.papp-stat dd{margin:2px 0 0;font:600 22px 'Segoe UI',system-ui,sans-serif;font-variant-numeric:tabular-nums}
.papp-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.pcap-crash{position:fixed;left:0;bottom:0;max-width:300px;font:12px 'Segoe UI',system-ui,sans-serif;color:#fff;background:#3a1212;padding:8px;border-radius:8px}
`;
