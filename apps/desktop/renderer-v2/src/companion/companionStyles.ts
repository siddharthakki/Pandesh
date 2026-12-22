/** The desktop panda page's own styles; the chat inside the panel uses the app's stylesheet (app.css). */
export const COMPANION_CSS = `
html,body{margin:0;height:100%;background:transparent!important;overflow:hidden}

#root{position:fixed;inset:0}
.pcomp{position:fixed;inset:0;background:transparent}
.pcomp-panda{position:absolute}
.pcomp-canvas{width:100%;height:100%;display:block;cursor:grab;touch-action:none;filter:drop-shadow(0 8px 14px rgba(0,0,0,.45))}
.pcomp-canvas:active{cursor:grabbing}
.pcomp-chips{position:absolute;display:flex;justify-content:center;gap:4px;z-index:3;filter:drop-shadow(0 2px 4px rgba(0,0,0,.5))}
.pcomp-chip{width:26px;height:26px;border-radius:13px;border:1px solid rgba(255,255,255,.28);background:rgba(18,18,22,.78);color:#fff;font:13px/1 'Segoe UI',system-ui,sans-serif;cursor:pointer;display:flex;align-items:center;justify-content:center;padding:0}
.pcomp-chip:hover{background:rgba(64,64,74,.92)}
.pcomp-state{position:absolute;left:50%;bottom:2px;transform:translateX(-50%);font:600 10px/1 'Segoe UI',system-ui,sans-serif;letter-spacing:.16em;text-transform:uppercase;color:#bfe6ff;background:rgba(8,14,22,.72);border:1px solid rgba(140,200,255,.25);border-radius:999px;padding:4px 9px;white-space:nowrap;pointer-events:none}
.pcomp-note{position:absolute;left:4px;right:4px;bottom:40%;text-align:center;font:12px 'Segoe UI',system-ui,sans-serif;color:#ffb4a8;background:rgba(8,14,22,.8);border-radius:8px;padding:6px}
.pcomp-badge{position:absolute;top:6px;right:14px;width:18px;height:18px;border-radius:50%;background:#f5a623;color:#1a1206;font:700 12px/18px 'Segoe UI',system-ui,sans-serif;text-align:center;pointer-events:none;box-shadow:0 1px 4px rgba(0,0,0,.4);animation:pcomp-badge 1.8s ease-in-out infinite}
@keyframes pcomp-badge{0%,100%{transform:scale(1)}50%{transform:scale(1.15)}}
.pcomp-say{position:absolute;left:0;right:0;display:flex;justify-content:center;align-items:safe flex-end;pointer-events:none;z-index:4}
.pcomp-bubble{position:relative;box-sizing:border-box;max-width:calc(100% - 10px);padding:6px 13px 7px;font:12.5px/1.25 'Comic Sans MS','Segoe UI',system-ui,sans-serif;color:#17203a;text-align:center;overflow-wrap:anywhere;background:#fffdf5;border:2.5px solid #17203a;border-radius:20px;margin-bottom:13px;filter:drop-shadow(2px 3px 0 rgba(23,32,58,.38));transform-origin:46% 120%;animation:pcomp-pop .38s cubic-bezier(.2,1.5,.45,1) both}
.pcomp-bubble b{font-weight:700}
.pcomp-tail{position:absolute;left:44%;bottom:-15.5px}
.pcomp-tail .fill{fill:#fffdf5}
.pcomp-tail .ink{fill:none;stroke:#17203a;stroke-width:2.5;stroke-linejoin:round}
.pcomp-bubble-x{position:absolute;top:-9px;right:-7px;width:20px;height:20px;padding:0;border:2px solid #17203a;border-radius:50%;background:#ffd35c;color:#17203a;font:700 10px/1 'Segoe UI',system-ui,sans-serif;cursor:pointer;pointer-events:auto}
.pcomp-bubble-x:hover{background:#ffb928}
@keyframes pcomp-pop{from{opacity:0;transform:scale(.4) rotate(-5deg)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){.pcomp-bubble{animation:none}}
.pcomp-panel{position:absolute;display:flex;flex-direction:column;background:var(--canvas);color:var(--ink);border:1px solid var(--line);border-radius:14px;box-shadow:var(--shadow);overflow:hidden}
.pcomp-head{display:flex;align-items:center;gap:6px;padding:8px 10px;border-bottom:1px solid var(--line);font:600 13px var(--font-ui);color:var(--ink)}
.pcomp-head .grow{flex:1}
.pcomp-chat{flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden}
.pcomp-chat > *{flex:1;min-height:0}
.pcomp-crash{position:fixed;left:0;bottom:0;max-width:240px;font:12px 'Segoe UI',system-ui,sans-serif;color:#fff;background:#3a1212;padding:8px;border-radius:8px}
`;
