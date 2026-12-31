/** The Stage's own styles, injected with the component so it works in the main window and on its own page. */
export const STAGE_CSS = `
.pstage{position:fixed;inset:0;z-index:1000;overflow:hidden;background:#03050a;color:#e8f4f2;font-family:'Segoe UI Variable Display','Segoe UI',system-ui,sans-serif;
  --teal:#5cc8ff;--gold:#ffb347;--glass:rgba(10,18,26,.55);--edge:rgba(140,200,255,.18);--orb-x:75vw;--orb-y:40vh}
.pstage::before{content:"";position:absolute;inset:0;z-index:1;pointer-events:none;background:radial-gradient(ellipse at 55% 45%,transparent 35%,rgba(1,2,5,.55) 75%,rgba(0,0,0,.85) 100%)}
.pstage-canvas{position:absolute;inset:0;width:100%;height:100%;display:block;transition:opacity 1.2s ease,filter 1.2s ease}
.pstage:not(.awake) .pstage-canvas{filter:saturate(.6) brightness(.7)}
.pstage.mode-away .pstage-canvas{opacity:.45;filter:saturate(.5)}
.pstage.mode-focus .pstage-canvas{filter:brightness(.55) blur(2px)}
.pstage-trails{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;overflow:visible}
.pstage-trail{fill:none;stroke-width:2;stroke:var(--teal);filter:drop-shadow(0 0 6px var(--teal));stroke-linecap:round}
.pstage-trail.k-mail{stroke:#4ea8ff;filter:drop-shadow(0 0 6px #4ea8ff)}
.pstage-trail.k-file{stroke:#ffb347;filter:drop-shadow(0 0 6px #ffb347)}
.pstage-trail.k-calendar{stroke:#ffd86b;filter:drop-shadow(0 0 6px #ffd86b)}
.pstage-trail.k-decision{stroke:#ff6fa8;filter:drop-shadow(0 0 6px #ff6fa8)}
.pstage-beam{fill:none;stroke:#ff5a4e;stroke-width:1.5;stroke-dasharray:4 7;opacity:0;filter:drop-shadow(0 0 5px #ff5a4e);animation:pstage-dash 0.8s linear infinite}
.pstage.hands-on .pstage-beam{opacity:.85}
@keyframes pstage-dash{to{stroke-dashoffset:-22}}

.pstage-top{position:absolute;top:0;left:0;right:0;display:flex;justify-content:space-between;align-items:center;padding:18px 26px;z-index:3}
.pstage-brand{display:flex;align-items:baseline;gap:14px}
.pstage-word{font-weight:300;letter-spacing:.55em;font-size:13px;color:rgba(232,244,242,.85)}
.pstage-mood{font-size:12px;letter-spacing:.18em;text-transform:uppercase;color:var(--teal);text-shadow:0 0 12px rgba(92,200,255,.6)}
.pstage.mood-thinking .pstage-mood{color:var(--gold);text-shadow:0 0 12px rgba(255,179,71,.6)}
.pstage-model{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;max-width:26ch;font-size:11px;color:rgba(232,244,242,.45);border:1px solid rgba(232,244,242,.15);border-radius:999px;padding:2px 9px}
.pstage-controls{display:flex;gap:10px;align-items:center}
.pstage-controls button{font:inherit;font-size:12px;color:rgba(232,244,242,.75);background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.12);border-radius:999px;padding:5px 12px;cursor:pointer;transition:all .2s}
.pstage-controls button:hover{color:#fff;border-color:rgba(92,200,255,.5)}
.pstage-controls button:focus-visible,.pstage-card button:focus-visible{outline:2px solid var(--teal);outline-offset:2px}
.pstage-controls select{font:inherit;font-size:12px;color:#e6f4ff;background:rgba(10,18,30,.8);border:1px solid rgba(255,255,255,.14);border-radius:999px;padding:5px 10px;cursor:pointer}
.pstage-controls button.on{background:rgba(92,200,255,.18);border-color:rgba(92,200,255,.6);color:#fff}
.pstage-notice{font-size:12px;color:rgba(255,220,180,.85);max-width:320px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pstage-menu{display:flex;gap:4px;margin:0 auto 0 22px;align-items:center}
.pstage-menu button{position:relative;font:inherit;font-size:12.5px;letter-spacing:.04em;color:rgba(232,244,242,.62);background:none;border:1px solid transparent;border-radius:999px;padding:5px 12px;cursor:pointer;transition:color .2s,border-color .2s,background .2s}
.pstage-menu button[aria-current="page"]{color:#fff;border-color:rgba(92,200,255,.55);background:rgba(92,200,255,.14)}
.pstage-menu button:hover{color:#fff;border-color:rgba(92,200,255,.35);background:rgba(92,200,255,.06)}
.pstage-menu button:focus-visible{outline:2px solid var(--teal);outline-offset:2px}
.pstage-badge{display:inline-grid;place-items:center;min-width:17px;height:17px;margin-left:6px;padding:0 4px;border-radius:999px;background:#ffb347;color:#1a1206;font-size:10.5px;font-weight:700;vertical-align:1px}
.pstage-modes{display:flex;gap:2px;background:rgba(255,255,255,.03);border:1px solid rgba(255,255,255,.08);border-radius:999px;padding:2px}
.pstage-modes button{border:none;background:none}
.pstage-modes button.on{background:rgba(92,200,255,.16);color:#e6f4ff}

.pstage-hands{position:absolute;top:64px;left:50%;transform:translateX(-50%);z-index:3;font-size:13px;padding:8px 16px;border-radius:999px;
  background:rgba(40,8,8,.6);border:1px solid rgba(255,90,78,.55);box-shadow:0 0 24px rgba(255,90,78,.25);backdrop-filter:blur(10px);display:flex;gap:8px;align-items:center}
.pstage-hands .dot{width:8px;height:8px;border-radius:50%;background:#ff5a4e;box-shadow:0 0 10px #ff5a4e;animation:pstage-pulse 1.2s ease-in-out infinite}
.pstage-hands .hint{color:rgba(255,220,215,.55);font-size:11px;margin-left:6px}
.pstage.hands-on::after{content:'';position:absolute;inset:0;pointer-events:none;z-index:4;border:2px solid rgba(255,90,78,.55);box-shadow:inset 0 0 40px rgba(255,90,78,.18);animation:pstage-frame 2.4s ease-in-out infinite}
@keyframes pstage-pulse{50%{opacity:.35}}
@keyframes pstage-frame{50%{border-color:rgba(255,90,78,.25)}}

.pstage-cards{position:absolute;left:28px;top:96px;width:min(380px,36vw);display:flex;flex-direction:column;justify-content:flex-end;gap:12px;z-index:2;max-height:calc(100vh - 290px);overflow:hidden}
.pstage.mode-focus .pstage-cards{left:50%;transform:translateX(-50%);width:min(560px,80vw)}
.pstage.mode-away .pstage-cards{opacity:0;pointer-events:none}
.pstage-card{position:relative;background:var(--glass);border:1px solid var(--edge);border-radius:16px;padding:14px 16px;backdrop-filter:blur(14px) saturate(1.2);
  box-shadow:0 10px 40px rgba(0,0,0,.45),inset 0 1px 0 rgba(255,255,255,.06);transform-origin:center}
.pstage-card::before{content:'';position:absolute;left:0;top:14px;bottom:14px;width:3px;border-radius:3px;background:var(--teal);box-shadow:0 0 10px var(--teal)}
.pstage-card.k-mail::before{background:#4ea8ff;box-shadow:0 0 10px #4ea8ff}
.pstage-card.k-file::before{background:#ffb347;box-shadow:0 0 10px #ffb347}
.pstage-card.k-calendar::before{background:#ffd86b;box-shadow:0 0 10px #ffd86b}
.pstage-card.k-decision{border-color:rgba(255,111,168,.45);box-shadow:0 0 0 1px rgba(255,111,168,.15),0 10px 40px rgba(0,0,0,.45),0 0 32px rgba(255,111,168,.18)}
.pstage-card.k-decision::before{background:#ff6fa8;box-shadow:0 0 10px #ff6fa8}
.pstage-card-meta{font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:rgba(232,244,242,.5);display:flex;gap:8px;align-items:center}
.pstage-card-meta .ic{font-size:13px;color:rgba(232,244,242,.8)}
.pstage-card h3{margin:6px 0 4px;font-size:16px;font-weight:600;line-height:1.3}
.pstage-card.can-open{cursor:pointer}
.pstage-card.can-open:hover{border-color:rgba(95,240,255,.45)}
.pstage-card-open{all:unset;cursor:pointer;color:inherit;font:inherit}
.pstage-card-open:hover{text-decoration:underline;text-underline-offset:3px}
.pstage-card-open:focus-visible,.pstage-matrix .m-row:focus-visible{outline:2px solid var(--teal);outline-offset:2px;border-radius:4px}
.pstage-card p{margin:0;font-size:13.5px;line-height:1.5;color:rgba(232,244,242,.78);display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden}
.pstage-card img{width:100%;border-radius:10px;margin:6px 0;display:block;max-height:130px;object-fit:cover}
.pstage-code{margin:6px 0 0;padding:8px 10px;border-radius:8px;background:rgba(0,0,0,.45);font:12px/1.5 "Cascadia Code",Consolas,monospace;color:rgba(232,244,242,.8);white-space:pre-wrap;overflow:hidden;max-height:210px}
.pstage-code .add{color:#7ee2a8;background:rgba(60,200,120,.08)}.pstage-code .del{color:#ff8f8f;background:rgba(255,90,90,.08)}
.pstage-code .fail{color:#ff8f8f}.pstage-code .pass{color:#7ee2a8}
.pstage-card.k-code::before{background:#b58cff;box-shadow:0 0 10px #b58cff}.pstage-card.k-app::before{background:#e8f0ff;box-shadow:0 0 10px #e8f0ff}
.pstage-card.k-image::before{background:#ff9ad5;box-shadow:0 0 10px #ff9ad5}
.pstage-card-actions{display:flex;gap:8px;margin-top:12px;flex-wrap:wrap}
/* Build 271: every card can be closed; finished task rows can be cleared; the running task can be stopped. */
.pstage-card-x{position:absolute;top:8px;right:8px;width:26px;height:26px;border-radius:50%;border:1px solid transparent;background:transparent;color:rgba(232,244,242,.45);font:inherit;font-size:12px;line-height:1;cursor:pointer;display:grid;place-items:center}
.pstage-card-x:hover{color:#fff;background:rgba(255,255,255,.08);border-color:rgba(255,255,255,.16)}
.pstage-card-x:focus-visible,.pstage-tasks button:focus-visible{outline:2px solid var(--teal);outline-offset:2px}
.pstage-card-meta{padding-right:26px}
.pstage-tasks li .x{margin-left:auto;background:none;border:0;color:rgba(232,244,242,.4);cursor:pointer;font:inherit;font-size:11px;padding:0 2px}
.pstage-tasks li .x:hover{color:#fff}
.pstage-tasks li.t-stop{background:none;border:0;padding:0;backdrop-filter:none;justify-content:center}
.pstage-tasks li.t-stop button{font:inherit;font-size:12.5px;padding:6px 16px;border-radius:999px;border:1px solid rgba(255,90,78,.55);background:rgba(40,10,10,.55);color:#ffd2cc;cursor:pointer}
.pstage-tasks li.t-stop button:hover{border-color:rgba(255,90,78,.9)}
.pstage-card-actions button{font:inherit;font-size:13px;padding:7px 16px;border-radius:999px;border:1px solid rgba(255,255,255,.16);background:rgba(255,255,255,.05);color:#e8f4f2;cursor:pointer}
.pstage-card-actions button.primary{background:linear-gradient(135deg,#7fd8ff,#6a8cff);color:#020a18;border-color:transparent;font-weight:600;box-shadow:0 0 18px rgba(92,200,255,.35)}

.pstage-tasks{position:absolute;left:var(--orb-x);top:calc(var(--orb-y) + min(22vh,190px));transform:translateX(-50%);list-style:none;margin:0;padding:0;z-index:2;display:flex;flex-direction:column;gap:6px;min-width:260px}
.pstage-tasks li{display:flex;gap:10px;align-items:center;font-size:13px;padding:7px 12px;border-radius:10px;background:rgba(10,18,26,.5);border:1px solid rgba(255,179,71,.2);backdrop-filter:blur(10px)}
.pstage-tasks .pip{width:7px;height:7px;border-radius:50%;background:var(--gold);box-shadow:0 0 8px var(--gold);animation:pstage-pulse 1s ease-in-out infinite}
.pstage-tasks .t-done .pip{background:var(--teal);box-shadow:0 0 8px var(--teal);animation:none}
.pstage-tasks .t-failed .pip{background:#ff5a4e;animation:none}
.pstage-tasks .t-done{opacity:.6}
.pstage-tasks .prog{margin-left:auto;color:rgba(232,244,242,.5);font-variant-numeric:tabular-nums}

.pstage-captions{position:absolute;left:28px;right:28px;bottom:28px;z-index:2;max-width:min(900px,62vw)}
.pstage.mode-focus .pstage-captions{max-width:none;text-align:center}
.pstage-captions p{margin:0}
/* Build 270: the conversation so far, fading upward above the captions; hover to read and scroll. */
.pstage-history{list-style:none;margin:0 0 14px;padding:0;max-height:min(20vh,150px);overflow-y:auto;display:flex;flex-direction:column;gap:6px;
  -webkit-mask-image:linear-gradient(to bottom,transparent 0,#000 30%);mask-image:linear-gradient(to bottom,transparent 0,#000 30%);opacity:.85;transition:opacity .25s;scrollbar-width:thin}
.pstage-history:hover{opacity:.95;-webkit-mask-image:none;mask-image:none}
.pstage-history li{font-size:13.5px;line-height:1.45;color:rgba(232,244,242,.8);font-weight:300}
.pstage-history li span{display:inline-block;min-width:62px;font-size:9.5px;letter-spacing:.2em;text-transform:uppercase;color:rgba(92,200,255,.6);vertical-align:1px}
.pstage-history li.you{color:rgba(232,244,242,.6)}
/* Build 270: running tasks circle the orb. The ring turns; each chip turns back so its text stays upright. */
/* Build 281: one shared angle (--pstage-turn, animated once on the ring) moves every chip and turns it back by the same amount, so
   text is always upright. Before, the ring and each chip ran their own animations; a chip added later started its counter-turn
   late and showed upside down (owner screenshot 2026-12-05). */
@property --pstage-turn{syntax:'<angle>';inherits:true;initial-value:0deg}
.pstage-orbit{position:absolute;left:var(--orb-x);top:var(--orb-y);width:0;height:0;z-index:3;animation:pstage-turn 120s linear infinite}
.pstage-sat{position:absolute;left:0;top:0;transform:rotate(calc(var(--a) + var(--pstage-turn))) translateX(calc(var(--orb-r) * 0.8)) rotate(calc(-1 * (var(--a) + var(--pstage-turn))))}
.pstage-sat .spin{width:0;height:0;position:relative}
@keyframes pstage-turn{from{--pstage-turn:0deg}to{--pstage-turn:360deg}}
.pstage-sat .chip{position:absolute;left:0;top:0;transform:translate(-50%,-50%);display:flex;align-items:center;gap:7px;max-width:190px;white-space:nowrap;
  font:inherit;font-size:11.5px;color:#eaf6ff;background:rgba(8,14,24,.72);border:1px solid rgba(255,179,71,.35);border-radius:999px;padding:4px 10px 4px 8px;cursor:pointer;
  box-shadow:0 0 18px rgba(255,179,71,.12);backdrop-filter:blur(6px)}
.pstage-sat .chip:hover,.pstage-sat .chip.picked{border-color:rgba(255,179,71,.8);box-shadow:0 0 24px rgba(255,179,71,.3)}
.pstage-sat .chip .pip{width:7px;height:7px;border-radius:50%;background:var(--gold);box-shadow:0 0 8px var(--gold);animation:pstage-pulse 1s ease-in-out infinite;flex:0 0 auto}
.pstage-sat .chip .l{overflow:hidden;text-overflow:ellipsis}
.pstage-sat .chip .s{color:rgba(232,244,242,.5);font-variant-numeric:tabular-nums}
.pstage-sat .sat-menu{position:absolute;left:0;top:18px;transform:translateX(-50%);display:flex;gap:6px;z-index:4}
.pstage-sat .sat-menu button{font:inherit;font-size:11.5px;color:#eaf6ff;background:rgba(8,14,24,.9);border:1px solid rgba(92,200,255,.4);border-radius:999px;padding:4px 12px;cursor:pointer}
.pstage-sat .sat-menu button.stop{border-color:rgba(255,90,78,.6);color:#ffd2cc}
.pstage-sat .chip:focus-visible,.pstage-sat .sat-menu button:focus-visible{outline:2px solid var(--teal);outline-offset:2px}
@keyframes pstage-spin{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}
body.stage-panel .pstage-orbit{opacity:0;pointer-events:none}
.pstage-type{display:flex;gap:8px;align-items:center;margin-top:14px;max-width:560px}
.pstage.mode-focus .pstage-type{margin-left:auto;margin-right:auto}
.pstage-type input{flex:1;min-width:0;font:inherit;font-size:14px;color:#eaf6ff;background:rgba(8,14,24,.72);border:1px solid rgba(255,255,255,.12);border-radius:999px;padding:9px 16px;outline:none;transition:border-color .2s,background .2s}
.pstage-type input::placeholder{color:rgba(232,244,242,.38)}
.pstage-type input:focus{border-color:rgba(92,200,255,.55);background:rgba(8,14,24,.9)}
.pstage-type button{font:inherit;font-size:12.5px;color:#eaf6ff;background:rgba(92,200,255,.14);border:1px solid rgba(92,200,255,.45);border-radius:999px;padding:8px 14px;cursor:pointer}
.pstage-type button:disabled{opacity:.35;cursor:default}
.pstage-type input:focus-visible,.pstage-type button:focus-visible{outline:2px solid var(--teal);outline-offset:2px}
.pstage-captions .heard{font-size:15px;color:rgba(232,244,242,.55);margin-bottom:10px}
.pstage-captions .heard span{font-size:10px;letter-spacing:.2em;text-transform:uppercase;color:rgba(92,200,255,.7);margin-right:10px;vertical-align:2px}
.pstage-captions .said{font-size:clamp(17px,1.6vw,22px);line-height:1.4;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;font-weight:300;color:#f2fffb;text-shadow:0 2px 24px rgba(0,0,0,.6)}
.pstage-captions .said.live::after{content:'';display:inline-block;width:.5em;height:.5em;margin-left:.25em;border-radius:50%;background:var(--teal);box-shadow:0 0 12px var(--teal);animation:pstage-pulse .7s infinite}
.pstage-captions .sleep-hint,.pstage-captions .away-line{font-size:15px;color:rgba(232,244,242,.45);letter-spacing:.06em}
.pstage-captions .sleep-hint b{color:rgba(232,244,242,.8);font-weight:500}
.pstage.mode-away .pstage-captions .said,.pstage.mode-away .pstage-captions .heard{opacity:.35}
/* Build 279: the one full answer, readable in place: normal contrast, real Markdown (paragraphs, lists, tables), scroll, select. */
.pstage-answer{position:absolute;right:28px;top:84px;width:min(680px,46vw);max-height:calc(100% - 84px - 190px);z-index:3;display:flex;flex-direction:column;
  background:rgba(8,14,24,.9);border:1px solid rgba(140,200,255,.22);border-radius:16px;box-shadow:0 18px 60px rgba(0,0,0,.55);backdrop-filter:blur(16px);
  --line:rgba(255,255,255,.14);--raised:rgba(255,255,255,.08);--canvas:rgba(0,0,0,.35);animation:pstage-answer-in .28s cubic-bezier(.2,.8,.2,1) both}
@keyframes pstage-answer-in{from{opacity:0;transform:translateY(8px) scale(.985)}to{opacity:1;transform:none}}
.pstage-answer header{display:flex;align-items:center;gap:8px;padding:10px 12px 8px 18px;border-bottom:1px solid rgba(255,255,255,.08)}
.pstage-answer header .meta{font-size:11px;letter-spacing:.12em;text-transform:uppercase;color:rgba(232,244,242,.6)}
.pstage-answer header .grow{flex:1}
.pstage-answer header button{font:inherit;font-size:12px;color:#e6f4ff;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.14);border-radius:999px;padding:4px 12px;cursor:pointer}
.pstage-answer header button.x{width:28px;height:28px;padding:0;display:grid;place-items:center}
.pstage-answer header button:hover{border-color:rgba(140,200,255,.55)}
.pstage-answer header button:focus-visible,.pstage-answer-show:focus-visible,.pstage-history .open:focus-visible{outline:2px solid var(--teal);outline-offset:2px}
.pstage-answer-body{overflow-y:auto;padding:14px 20px 18px;color:#eef6f8;user-select:text;-webkit-user-select:text;overscroll-behavior:contain}
.pstage-answer-body .md-body{font-size:15px !important;line-height:1.6 !important}
.pstage-answer-body .md-body strong{color:#fff}
.pstage-answer-body .md-body table{font-size:14px !important;width:100%}
.pstage-answer-body .md-body ul,.pstage-answer-body .md-body ol{display:flex;flex-direction:column;gap:4px}
.pstage-answer-body .md-body .btn.link{color:#8fd3ff;text-decoration:underline;background:none;border:0;cursor:pointer}
.pstage-answer-show{margin-top:8px;font:inherit;font-size:12.5px;color:#e6f4ff;background:rgba(92,200,255,.14);border:1px solid rgba(92,200,255,.45);border-radius:999px;padding:6px 14px;cursor:pointer}
.pstage.answer-open .pstage-cards .pstage-card:not(.k-decision){display:none}
.pstage-history .open{all:unset;cursor:pointer;color:inherit}
.pstage-history .open:hover{color:#fff;text-decoration:underline;text-decoration-color:rgba(140,200,255,.5)}
.pstage.mode-away .pstage-answer{opacity:.25}
.pstage-error{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);padding:14px 18px;border-radius:12px;background:rgba(40,8,8,.8);border:1px solid #ff5a4e}

.pstage-labels{position:absolute;inset:0;pointer-events:none;z-index:1;overflow:hidden}
.pstage-label{position:absolute;left:0;top:0;font-size:11.5px;letter-spacing:.02em;color:#e8f2ff;white-space:nowrap;opacity:0;transition:opacity .25s;
  text-shadow:0 0 6px #000,0 0 12px #000;will-change:transform}
.pstage-label[data-kind=person]{color:#ffc2da}.pstage-label[data-kind=mail]{color:#bfe0ff}.pstage-label[data-kind=file]{color:#ffd9a8}
.pstage-label[data-kind=event]{color:#ffeaa8}.pstage-label[data-kind=folder]{color:#c4ffdc}.pstage-label[data-kind=app]{color:#e3d4ff}.pstage-label[data-kind=note]{color:#d4ccff}.pstage-label[data-kind=skill]{color:#bff8ff}
.pstage-tip{position:absolute;left:0;top:0;z-index:5;pointer-events:none;white-space:nowrap;max-width:360px;overflow:hidden;text-overflow:ellipsis;padding:6px 12px;border-radius:10px;font-size:13px;
  background:rgba(8,14,24,.82);border:1px solid rgba(140,200,255,.25);backdrop-filter:blur(10px);box-shadow:0 8px 28px rgba(0,0,0,.5)}
.pstage-overview{position:absolute;z-index:3;left:50%;transform:translateX(-50%);top:62px;font:inherit;font-size:12px;color:#e6f4ff;cursor:pointer;
  padding:6px 14px;border-radius:999px;background:rgba(10,18,30,.7);border:1px solid rgba(140,200,255,.3);backdrop-filter:blur(10px)}
.pstage-overview:hover{border-color:rgba(140,200,255,.6)}
.pstage.hands-on:not(.narrow) .pstage-overview{top:62px}
.pstage.narrow .pstage-overview{top:auto;bottom:160px}
/* Wide: tasks sit bottom-right, the captions keep clear of them. */
.pstage:not(.narrow) .pstage-tasks{left:auto;right:28px;top:auto;bottom:28px;transform:none;width:280px;min-width:0}
.pstage:not(.narrow) .pstage-captions{max-width:min(900px,calc(100vw - 380px),44vw)}
.pstage:not(.narrow) .pstage-hands{top:12px}
/* Narrow: the orb is a band at the top (stageLayout); cards go under it, tasks and captions at the bottom. */
.pstage.narrow .pstage-hands{top:58px;max-width:calc(100vw - 32px);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pstage.narrow .pstage-hands .hint{display:none}
.pstage.narrow .pstage-cards{left:50%;transform:translateX(-50%);top:calc(var(--orb-y) + var(--orb-r) + 12px);width:min(440px,calc(100vw - 32px));
  max-height:calc(100% - var(--orb-y) - var(--orb-r) - 12px - 240px)}
.pstage.narrow .pstage-card:not(:nth-last-child(-n+2)):not(.k-decision){display:none}
.pstage.narrow .pstage-tasks{top:auto;bottom:170px;left:50%;width:min(440px,calc(100vw - 32px));min-width:0}
.pstage.narrow .pstage-captions{left:16px;right:16px;bottom:18px;max-width:none}
.pstage.narrow .pstage-captions .said{font-size:clamp(17px,4.6vw,24px)}
.pstage.narrow .pstage-top{padding:14px 16px}
/* Build 279, narrow: the answer takes the space under the orb band, above the captions and the composer. */
.pstage.narrow .pstage-answer{left:16px;right:16px;width:auto;top:calc(var(--orb-y) + var(--orb-r) * .55);max-height:calc(100% - var(--orb-y) - var(--orb-r) * .55 - 150px)}
.pstage.narrow.answer-open .pstage-tasks,.pstage.narrow.answer-open .pstage-history{display:none}
.pstage.narrow.mode-focus .pstage-cards{width:calc(100vw - 32px)}
.pstage-legend{position:absolute;left:50%;top:70px;transform:translateX(-50%);z-index:2;display:flex;flex-wrap:wrap;justify-content:center;gap:6px 12px;max-width:min(760px,60vw);font-size:11.5px;color:rgba(220,232,255,.78);pointer-events:auto}
.pstage-legend .lg-total{font-weight:600;color:#eaf2ff}
.pstage-legend .lg-k{display:inline-flex;align-items:center;gap:5px;white-space:nowrap;cursor:help}
.pstage-legend .lg-dot{width:7px;height:7px;border-radius:50%;box-shadow:0 0 6px currentColor;transition:transform .12s ease}
.pstage-legend .lg-k:hover .lg-dot{transform:scale(1.4)}
.pstage-legend .lg-found{color:#9ff6ff}
.pstage-legend details{position:relative}
.pstage-legend summary{cursor:pointer;list-style:none;color:rgba(220,232,255,.6)}
.pstage-legend summary::-webkit-details-marker{display:none}
.pstage-legend .lg-src{position:absolute;top:20px;left:50%;transform:translateX(-50%);min-width:300px;background:rgba(8,14,28,.92);border:1px solid rgba(120,170,255,.25);border-radius:10px;padding:8px 10px;margin:0;list-style:none;display:flex;flex-direction:column;gap:3px}
.pstage-legend .lg-src .bad{color:#ffb4b4}
/* Roadmap R7: failed sources are actionable chips outside the collapsed list; clicking re-reads the galaxy. */
.pstage-legend .lg-chip{font:inherit;font-size:11px;color:#ffb4b4;background:rgba(255,120,120,.12);border:1px solid rgba(255,140,140,.4);border-radius:999px;padding:1px 8px;cursor:pointer;white-space:nowrap}
.pstage-legend .lg-chip:hover:not(:disabled){background:rgba(255,120,120,.22)}
.pstage-legend .lg-chip:disabled{opacity:.6;cursor:default}
.pstage.narrow .pstage-legend{left:16px;right:16px;transform:none;max-width:none;justify-content:flex-start;font-size:11px;top:68px}
.pstage.mode-focus .pstage-legend,.pstage.mode-away .pstage-legend{display:none}
.pstage-matrix{position:absolute;left:28px;top:100px;width:250px;max-height:calc(100% - 300px);overflow:hidden auto;z-index:2;font:11.5px/1.35 ui-monospace,SFMono-Regular,Consolas,monospace;color:rgba(200,255,225,.85);background:linear-gradient(180deg,rgba(4,18,12,.55),rgba(4,12,18,.35));border:1px solid rgba(95,240,170,.18);border-radius:12px;padding:8px 10px;backdrop-filter:blur(6px)}
.pstage-matrix h3{margin:0 0 6px;font-size:10.5px;letter-spacing:.18em;text-transform:uppercase;color:#7dffb0;display:flex;justify-content:space-between;gap:12px}
.pstage-matrix ol{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}
.pstage-matrix li{display:block}
.pstage-matrix .m-row,.pstage-matrix li.m-empty{all:unset;box-sizing:border-box;width:100%;display:grid;grid-template-columns:10px 1fr;gap:6px;align-items:start;cursor:pointer;min-width:0}
.pstage-matrix li.m-empty{display:block;cursor:default}
.pstage-matrix .m-row:hover .m-label{text-decoration:underline;text-underline-offset:2px}
.pstage-matrix .m-dot{width:7px;height:7px;border-radius:50%;margin-top:4px;background:#5a6b7a}
.pstage-matrix [data-state=running] .m-dot{background:#7dffb0;box-shadow:0 0 8px #7dffb0;animation:pstage-mpulse 1.4s ease-in-out infinite}
.pstage-matrix [data-state=waiting] .m-dot{background:#ffd86b;box-shadow:0 0 6px #ffd86b}
.pstage-matrix [data-state=failed] .m-dot{background:#ff7a7a}
.pstage-matrix [data-state=scheduled] .m-dot{background:#5ff0ff}
.pstage-matrix [data-state=done] .m-dot{background:#9fb4c8}
.pstage-matrix .m-label{color:#eafff4;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:block}
.pstage-matrix .m-detail{color:rgba(190,230,210,.7);display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pstage-matrix .m-empty{color:rgba(190,230,210,.6)}
@keyframes pstage-mpulse{50%{opacity:.35}}
.pstage.has-matrix .pstage-cards{left:300px}
.pstage-matrix h3 button{all:unset;cursor:pointer;color:inherit}
.pstage-matrix h3 .m-clear{color:rgba(190,230,210,.75)}
.pstage-matrix h3 .m-clear:hover,.pstage-matrix .m-close:hover,.pstage-matrix .m-planned:hover{color:#eafff4;text-decoration:underline;text-underline-offset:2px}
.pstage-matrix li.can-close{display:grid;grid-template-columns:minmax(0,1fr) 24px;gap:4px}
.pstage-matrix .m-close{all:unset;box-sizing:border-box;width:24px;height:24px;text-align:center;font-size:16px;line-height:24px;color:rgba(190,230,210,.75);cursor:pointer;border-radius:4px}
.pstage-matrix .m-planned{all:unset;box-sizing:border-box;display:block;width:100%;margin-top:8px;padding-top:6px;border-top:1px solid rgba(125,255,176,.16);color:rgba(190,230,210,.75);cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pstage-matrix button:focus-visible{outline:2px solid var(--teal);outline-offset:2px}
.pstage.narrow .pstage-matrix .mx:not(.open) .m-planned{display:none}
.pstage.narrow .pstage-matrix{left:16px;top:96px;width:auto;max-width:240px;padding:6px 9px}
.pstage.narrow .pstage-matrix .mx:not(.open) ol{display:none}
.pstage.narrow .pstage-matrix .mx:not(.open) h3{margin:0}
.pstage.mode-focus .pstage-matrix,.pstage.mode-away .pstage-matrix{display:none}
.pstage.narrow.has-matrix .pstage-cards{left:50%}
@media (max-width:640px){
  .pstage-model{display:none}
  .pstage-word{letter-spacing:.35em}
  .pstage-controls{gap:6px}
  .pstage-controls button{padding:4px 9px}
  .pstage-menu{margin-left:10px}
  .pstage-menu button{padding:4px 8px}
}
/* Build 265: name + menu on the first row, controls on the second, instead of squeezing (no wrapped or cut-off buttons). */
.pstage-controls button,.pstage-menu button{white-space:nowrap}
@media (max-width:760px){
  .pstage-top{flex-wrap:wrap;row-gap:10px}
  /* The buttons stand in two rows here: what is known starts under them. */
  .pstage.narrow .pstage-legend{top:112px}
  .pstage-controls{flex-basis:100%;justify-content:flex-end}
}
@media (max-width:420px){ .pstage-word{display:none} }
@media (prefers-reduced-motion:reduce){
  .pstage-orbit,.pstage-sat .spin,.pstage-beam,.pstage-hands .dot,.pstage.hands-on::after,.pstage-tasks .pip,.pstage-captions .said.live::after{animation:none}
}
`;
