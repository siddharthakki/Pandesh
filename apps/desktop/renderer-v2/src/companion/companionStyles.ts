/** The desktop panda page's own styles; the chat inside the panel uses the app's stylesheet (app.css). */
export const COMPANION_CSS = `
html,body{margin:0;height:100%;background:transparent!important;overflow:hidden}
body{color-scheme:dark}
#root{position:fixed;inset:0}
.pcomp{position:fixed;inset:0;background:transparent}
.pcomp-panda{position:absolute}
.pcomp-canvas{width:100%;height:100%;display:block;cursor:grab;touch-action:none;filter:drop-shadow(0 8px 14px rgba(0,0,0,.45))}
.pcomp-canvas:active{cursor:grabbing}
.pcomp-state{position:absolute;left:50%;bottom:2px;transform:translateX(-50%);font:600 10px/1 'Segoe UI',system-ui,sans-serif;letter-spacing:.16em;text-transform:uppercase;color:#bfe6ff;background:rgba(8,14,22,.72);border:1px solid rgba(140,200,255,.25);border-radius:999px;padding:4px 9px;white-space:nowrap;pointer-events:none}
.pcomp-note{position:absolute;left:4px;right:4px;bottom:40%;text-align:center;font:12px 'Segoe UI',system-ui,sans-serif;color:#ffb4a8;background:rgba(8,14,22,.8);border-radius:8px;padding:6px}
.pcomp-panel{position:absolute;display:flex;flex-direction:column;background:var(--bg,#0b111b);border:1px solid rgba(140,200,255,.22);border-radius:14px;box-shadow:0 18px 48px rgba(0,0,0,.55);overflow:hidden}
.pcomp-head{display:flex;align-items:center;gap:6px;padding:8px 10px;border-bottom:1px solid rgba(255,255,255,.08);font:600 13px 'Segoe UI',system-ui,sans-serif}
.pcomp-head .grow{flex:1}
.pcomp-chat{flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden}
.pcomp-chat > *{flex:1;min-height:0}
.pcomp-crash{position:fixed;left:0;bottom:0;max-width:240px;font:12px 'Segoe UI',system-ui,sans-serif;color:#fff;background:#3a1212;padding:8px;border-radius:8px}
`;
