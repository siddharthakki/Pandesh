/**
 * The first run's own styles, injected with it (the Stage does the same), so nothing of it is paid for afterwards.
 *
 * Every element's plain state is its finished state; motion only ever animates *towards* it. So "no effects", the system's
 * "reduce motion" (app.css switches all animation off) and a skipped intro all show the complete picture, never a blank one.
 */
export const UNBOXING_CSS = `
.unbox{--teal:#40e8d6;--violet:#9678ff;--ink:#edf3ff;--soft:#b4bfdb;--glass:rgba(13,17,36,.72);--edge:rgba(150,175,255,.2);
  position:fixed;inset:0;z-index:1200;overflow:hidden;background:#04050d;color:var(--ink);color-scheme:dark;font:15px/1.55 "Segoe UI Variable Text","Segoe UI",system-ui,sans-serif}
.unbox :focus-visible{outline:2px solid var(--teal);outline-offset:3px;border-radius:10px}
.unbox h1:focus{outline:none}
.unbox p{margin:0 0 10px}
.unbox code{font:12.5px/1.5 "Cascadia Mono",Consolas,monospace;color:#c9fff6;background:rgba(64,232,214,.09);border-radius:6px;padding:2px 6px;overflow-wrap:anywhere}

.ub-sky,.ub-field{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
.ub-field{z-index:4}
.ub-sky i{position:absolute;width:88vmax;height:88vmax;border-radius:50%;opacity:.5}
.ub-sky i:nth-child(1){left:-32vmax;top:-26vmax;background:radial-gradient(circle,rgba(38,170,178,.36),rgba(38,170,178,0) 64%)}
.ub-sky i:nth-child(2){right:-34vmax;bottom:-36vmax;background:radial-gradient(circle,rgba(112,78,232,.42),rgba(112,78,232,0) 64%)}
.ub-sky i:nth-child(3){left:14vw;top:34vh;width:56vmax;height:56vmax;background:radial-gradient(circle,rgba(70,92,214,.24),rgba(70,92,214,0) 62%)}
.m-full .ub-sky i{animation:ub-float 26s ease-in-out infinite alternate}
.m-full .ub-sky i:nth-child(2){animation-duration:33s;animation-direction:alternate-reverse}
@keyframes ub-float{from{transform:translate3d(-3vw,2vh,0) scale(1)}to{transform:translate3d(4vw,-3vh,0) scale(1.12)}}

/* The wordmark: large in the intro, then the quiet name in the corner. */
.ub-word{position:absolute;z-index:3;left:34px;top:26px;font-weight:300;font-size:13px;letter-spacing:.5em;color:rgba(237,243,255,.85);white-space:nowrap}
.act-awakening .ub-word,.act-handover .ub-word{left:0;right:0;top:7.5vh;text-align:center;font-size:clamp(34px,6.4vw,92px);font-weight:200;letter-spacing:.34em;text-indent:.34em;line-height:1.2}
.act-awakening .ub-word span,.act-handover .ub-word span{display:inline-block;text-indent:0;color:#f4f8ff;text-shadow:0 0 26px rgba(64,232,214,.5),0 0 80px rgba(150,120,255,.55)}

/* The panda keeps one size, so his 3D canvas is never rebuilt; only the box he stands in moves. */
.ub-panda-at{position:absolute;z-index:3;left:50%;bottom:27vh;width:min(46vw,540px);height:53vh;transform:translate3d(-50%,0,0);transition:transform 1.1s cubic-bezier(.22,.8,.2,1);pointer-events:none}
.act-discovery .ub-panda-at,.act-magic .ub-panda-at{transform:translate3d(calc(-50% - 27vw),12vh,0) scale(1.06)}
.ub-panda,.ub-panda canvas,.ub-still{position:absolute;inset:0;width:100%;height:100%}
.ub-panda canvas[hidden]{display:none}
.ub-panda canvas{z-index:1}.ub-still{z-index:1;display:grid;place-items:center}.ub-still img{height:78%;aspect-ratio:1;border-radius:50%;object-fit:cover;box-shadow:0 0 0 3px rgba(110,255,236,.5),0 0 60px rgba(126,110,255,.5)}
.is-real canvas,.ub-still{animation:ub-arrive 1.2s cubic-bezier(.2,.8,.2,1) backwards}
@keyframes ub-arrive{from{opacity:0;transform:translate3d(0,26px,0) scale(.94)}}
.ub-panda-light{position:absolute;left:50%;bottom:-40%;width:130%;height:165%;transform:translateX(-50%);background:radial-gradient(ellipse 36% 46% at 50% 48%,rgba(126,110,255,.36),rgba(126,110,255,0) 100%),radial-gradient(ellipse 30% 24% at 50% 74%,rgba(64,232,214,.3),rgba(64,232,214,0) 100%)}
.ub-panda-floor{position:absolute;left:50%;bottom:-5%;width:74%;height:13%;transform:translateX(-50%);border-radius:50%;background:radial-gradient(closest-side,rgba(110,255,236,.5),rgba(120,110,255,.24) 52%,rgba(120,110,255,0))}
.m-full .is-waking .ub-panda-light{animation:ub-breathe 2.6s ease-in-out infinite}
@keyframes ub-breathe{50%{opacity:.35}}
.m-full .do-triumph,.m-light .do-triumph,.m-full .do-payoff,.m-light .do-payoff{animation:ub-hop .7s cubic-bezier(.3,.6,.3,1) 1.2s 2}
@keyframes ub-hop{40%{transform:translateY(-20px)}}

/* Act 1. Before its beat a part waits, unseen; after it, it is simply there. */
.ub-intro{position:absolute;z-index:6;left:0;right:0;bottom:6.5vh;display:flex;flex-direction:column;align-items:center;gap:16px;text-align:center;padding:0 24px}
.ub-say h1{margin:0 0 4px;font-size:clamp(22px,2.7vw,34px);font-weight:350;letter-spacing:-.01em}
.ub-say p{margin:0;max-width:52ch;color:var(--soft);font-size:16px}
.act-awakening .ub-word span{transition:opacity 1.3s ease 1.05s}
.act-awakening .ub-panda-at{transition:opacity .9s ease}
.act-awakening .ub-say{transition:opacity .8s ease,transform .8s cubic-bezier(.2,.8,.2,1)}
.act-awakening:not(.b-word) .ub-word span,.act-awakening:not(.b-panda) .ub-panda-at,.act-awakening:not(.b-speak) .ub-say{opacity:0}
.act-awakening:not(.b-word) .ub-word span{transition:none}
.act-awakening:not(.b-speak) .ub-say{transform:translateY(10px)}
.m-still *,.m-still *::before,.m-still *::after{transition:none!important;animation:none!important}

/* Glass */
.ub-glass{position:absolute;z-index:5;left:46vw;right:max(4vw,30px);top:76px;bottom:44px;max-width:760px;display:flex;flex-direction:column;border-radius:26px;background:linear-gradient(155deg,rgba(28,35,70,.74),var(--glass) 42%);border:1px solid var(--edge);
  box-shadow:0 40px 110px rgba(0,0,0,.55),0 0 80px rgba(110,90,255,.12),inset 0 1px 0 rgba(255,255,255,.12);backdrop-filter:blur(20px) saturate(1.25);animation:ub-in .8s cubic-bezier(.2,.8,.2,1) .15s backwards}
.m-light .ub-glass,.m-still .ub-glass{backdrop-filter:none;background:rgba(13,17,36,.95)}
@keyframes ub-in{from{opacity:0;transform:translate3d(34px,0,0)}}
.ub-body{flex:1;min-height:0;overflow:auto;padding:8px 32px 18px;scrollbar-width:thin;scrollbar-color:rgba(150,175,255,.3) transparent;animation:ub-page .5s cubic-bezier(.2,.8,.2,1) backwards}
@keyframes ub-page{from{opacity:0;transform:translate3d(16px,0,0)}}
.ub-body h1{margin:0 0 4px;font-size:28px;line-height:1.2;font-weight:380;letter-spacing:-.015em}
.ub-body h2{margin:22px 0 8px;font-size:15px;font-weight:600}
.ub-step{color:#8ff3e6;font-size:12.5px;margin-bottom:6px!important}
.ub-lead{color:var(--soft);margin-bottom:18px!important}
.ub-nav{display:flex;gap:10px;align-items:center;padding:14px 32px 20px;border-top:1px solid rgba(150,175,255,.12)}
.ub-nav .grow{flex:1}
.ub-big{flex-wrap:wrap}.ub-big .ub-btn:not(.link){min-height:46px;padding:11px 24px;font-size:16px}.ub-big .ub-btn.link{min-height:44px}
.ub-easy{font-size:16px}.ub-easy dl{display:grid;grid-template-columns:auto 1fr;gap:6px 18px}.ub-easy dt{color:#98a4c4}.ub-easy dd{margin:0;min-width:0}
.ub-todo li{color:var(--ink);font-size:17px}

/* What is set up: four stars on a line. A star lights only for a fact. */
.ub-path{list-style:none;display:flex;margin:0;padding:20px 32px 14px}
.ub-path li{position:relative;flex:1;display:flex;flex-direction:column;align-items:center;gap:7px;font-size:12.5px;color:#98a4c4}
.ub-path li+li::before{content:"";position:absolute;right:calc(50% + 13px);top:9px;width:calc(100% - 26px);height:2px;border-radius:2px;background:rgba(150,175,255,.18)}
.ub-path li.done+li.done::before{background:linear-gradient(90deg,var(--teal),var(--violet));box-shadow:0 0 12px rgba(64,232,214,.55)}
.ub-star{width:20px;height:20px;background:rgba(150,175,255,.3);clip-path:polygon(50% 0,61% 39%,100% 50%,61% 61%,50% 100%,39% 61%,0 50%,39% 39%)}
.ub-path li.done{color:var(--ink)}
.ub-path li.done .ub-star{background:linear-gradient(140deg,#fff,#7ef7e6 45%,#a48bff);animation:ub-light 1.1s cubic-bezier(.2,.9,.2,1) backwards}
.ub-path li.done::after{content:"";position:absolute;top:-9px;left:50%;width:38px;height:38px;margin-left:-19px;border-radius:50%;background:radial-gradient(circle,rgba(64,232,214,.42),rgba(64,232,214,0) 68%)}
@keyframes ub-light{from{transform:scale(.2) rotate(-90deg)}45%{transform:scale(1.9) rotate(20deg)}}

/* A spell in progress: the ring is the work's own percentage where it reports one, else it only turns. */
.ub-ring{position:absolute;top:-9px;left:50%;width:38px;height:38px;margin-left:-19px;border-radius:50%;background:conic-gradient(var(--teal),var(--violet) calc(var(--p)*1%),rgba(150,175,255,.2) calc(var(--p)*1%));-webkit-mask:radial-gradient(circle,transparent 15px,#000 16px);mask:radial-gradient(circle,transparent 15px,#000 16px)}
.ub-ring.turns{background:conic-gradient(rgba(64,232,214,0),var(--teal))}
.m-full .ub-ring.turns,.m-light .ub-ring.turns{animation:ub-turn 1.6s linear infinite}
@keyframes ub-turn{to{transform:rotate(1turn)}}
.ub-path li.casting{color:var(--ink)}
.ub-path li.casting .ub-star{background:linear-gradient(140deg,#cfd6ff,#8f7bff)}
.m-full .ub-path li.casting .ub-star{animation:ub-throb 1.3s ease-in-out infinite}
@keyframes ub-throb{50%{transform:scale(1.45)}}

/* The payoff: the frame narrows like a film, the page steps back, and he has the scene. Any click or key ends it. */
.ub-spells{position:absolute;inset:0;width:100%;height:100%;z-index:8;pointer-events:none}
.unbox::before,.unbox::after{content:"";position:absolute;z-index:9;left:0;right:0;height:6.2vh;background:#000;pointer-events:none;transition:transform .7s cubic-bezier(.3,.7,.2,1)}
.unbox::before{top:0;transform:translateY(-101%)}.unbox::after{bottom:0;transform:translateY(101%)}
.unbox.payoff::before,.unbox.payoff::after{transform:none}
.ub-body,.ub-nav,.ub-bar{transition:opacity .6s}
.payoff .ub-body{opacity:.1}.payoff .ub-nav{opacity:0}.payoff .ub-bar{opacity:0}
.ub-panda{transition:transform 3.6s cubic-bezier(.15,.6,.2,1)}
.payoff .ub-panda{transform:scale(1.13)}
.ub-title{position:absolute;z-index:10;left:0;right:0;bottom:10vh;margin:0!important;text-align:center;pointer-events:none;text-shadow:0 2px 30px #04050d,0 0 60px #04050d}
.ub-title b{display:block;font-size:clamp(34px,5.2vw,74px);font-weight:250;line-height:1.1;letter-spacing:-.02em;color:#fff;text-shadow:0 0 34px rgba(255,170,214,.65),0 2px 40px #04050d}
.ub-title span{display:block;margin-top:8px;font-size:17px;color:#d8fff9}
.ub-title b{animation:ub-reveal 1.5s cubic-bezier(.15,.7,.2,1) .4s backwards}.ub-title span{animation:ub-reveal 1s ease 1.2s backwards}
@keyframes ub-reveal{from{opacity:0;letter-spacing:.14em;filter:blur(12px)}}

/* Buttons */
.ub-btn{font:inherit;font-size:14.5px;color:var(--ink);background:rgba(150,175,255,.1);border:1px solid rgba(150,175,255,.26);border-radius:12px;padding:9px 18px;cursor:pointer;transition:background .2s,border-color .2s,box-shadow .2s,transform .12s}
.ub-btn:hover:not(:disabled){background:rgba(150,175,255,.2);border-color:rgba(150,175,255,.5)}
.ub-btn:active:not(:disabled){transform:translateY(1px)}
.ub-btn:disabled,.ub-choice:disabled{opacity:.5;cursor:default}
.ub-btn.primary{color:#03110f;font-weight:600;border-color:transparent;background:linear-gradient(110deg,#5cf2df,#7fd8ff 55%,#b3a1ff);box-shadow:0 8px 30px rgba(64,232,214,.26)}
.ub-btn.primary:hover:not(:disabled){box-shadow:0 8px 40px rgba(64,232,214,.5)}
.ub-btn.ghost{background:none;border-color:rgba(150,175,255,.2);color:var(--soft)}
.ub-btn.link{padding:2px 4px;background:none;border-color:transparent;color:#8ff3e6;text-decoration:underline;text-underline-offset:3px}
.ub-intro .ub-btn{min-width:172px;padding:12px 26px;border-radius:999px}
.ub-row{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin:12px 0}
.ub-bar{position:absolute;z-index:7;right:26px;top:20px;display:flex;gap:4px;align-items:center;font-size:13px}
.ub-bar button,.ub-bar label{font:inherit;color:var(--soft);background:none;border:0;border-radius:999px;padding:7px 12px;cursor:pointer}
.ub-bar button:hover,.ub-bar label:hover{color:#fff;background:rgba(150,175,255,.12)}
.ub-bar select{font:inherit;color:var(--ink);background:#12172e;border:1px solid rgba(150,175,255,.26);border-radius:8px;padding:2px 6px}

/* Act 2 */
.ub-scan{position:relative;list-style:none;margin:0 0 16px;padding:0;overflow:hidden}
.ub-scan li:not(.ub-beam){display:grid;grid-template-columns:112px 1fr;column-gap:14px;align-items:baseline;min-height:62px;padding:9px 4px;border-bottom:1px solid rgba(150,175,255,.12)}
.ub-scan .k{color:#98a4c4;font-size:13.5px}
.ub-scan strong{font-size:20px;font-weight:420;letter-spacing:-.01em;line-height:1.25}
.ub-scan .d{grid-column:2;color:var(--soft);font-size:13.5px}
.ub-scan .in strong,.ub-scan .in .d{animation:ub-develop .75s cubic-bezier(.2,.8,.2,1) backwards}
.ub-scan .t-found strong{color:#d8fff9;text-shadow:0 0 22px rgba(64,232,214,.45)}
.ub-scan .t-unknown strong{color:#ffdca6}
@keyframes ub-develop{from{opacity:0;filter:blur(9px);transform:translate3d(-12px,0,0)}}
.ub-beam{display:none;position:absolute;left:0;right:0;top:0;height:100%;border:0;background:linear-gradient(to bottom,rgba(64,232,214,0) 62%,rgba(64,232,214,.16) 97%,rgba(190,255,247,.9))}
.m-full .busy .ub-beam,.m-light .busy .ub-beam{display:block;animation:ub-sweep 1.5s cubic-bezier(.5,0,.5,1) infinite}
@keyframes ub-sweep{from{transform:translateY(-100%)}to{transform:translateY(30%);opacity:0}}
.ub-verdict{font-size:16px;color:#e4ebff;animation:ub-page .6s ease backwards}

/* Act 3 */
.ub-card{margin:12px 0;padding:16px 18px;border-radius:16px;background:rgba(150,175,255,.075);border:1px solid rgba(150,175,255,.18)}
.ub-card>strong{display:block;font-size:16px;font-weight:600;margin-bottom:4px}
.ub-card p{color:var(--soft)}.ub-card>:last-child{margin-bottom:0}
.ub-card.ask{border-color:rgba(64,232,214,.5);box-shadow:0 0 44px rgba(64,232,214,.12)}
.ub-card.warn{border-color:rgba(255,196,110,.42);background:rgba(255,190,100,.08)}
.ub-card.good{border-color:rgba(64,232,214,.5);background:rgba(64,232,214,.09)}
.ub-card dl{display:grid;grid-template-columns:auto 1fr;gap:6px 18px;margin:12px 0}
.ub-card dt{color:#98a4c4}.ub-card dd{margin:0;min-width:0}
.ub-card progress{display:block;width:100%;height:10px;margin:12px 0;appearance:none;border:0;border-radius:9px;overflow:hidden;background:rgba(150,175,255,.16)}
.ub-card progress::-webkit-progress-bar{background:rgba(150,175,255,.16)}
.ub-card progress::-webkit-progress-value{background:linear-gradient(90deg,var(--teal),var(--violet));border-radius:9px;transition:width .6s}
.ub-total{display:flex;align-items:flex-end;gap:12px;margin-bottom:8px}.ub-pull{position:relative;flex:1;padding:76px 74px 0 0}.ub-card .ub-pull progress{margin:0}
.ub-tug{position:absolute;bottom:-7px;width:74px;height:100px;opacity:0;transition:left .6s,opacity .5s}.ub-tug.is-here{opacity:1}.ub-tug canvas{position:absolute;left:-13px;bottom:0;width:100px;height:100px}
.ub-tug i{position:absolute;left:0;bottom:22px;width:34px;height:2px;border-radius:2px;background:linear-gradient(90deg,var(--violet),#e6c98a);transform:rotate(-36deg);transform-origin:0 100%;bottom:9px}.m-full .ub-tug.is-here i{animation:ub-taut .5s ease-in-out infinite}
@keyframes ub-taut{50%{transform:rotate(-33deg) scaleX(1.05)}}
.ub-total>span{line-height:1}
.ub-total>span{min-width:3.2em;text-align:right;color:var(--ink);font-variant-numeric:tabular-nums}
.ub-card .ub-count{font-size:13px;margin:0 0 8px;font-variant-numeric:tabular-nums}
.ub-live{list-style:none;margin:0 0 12px;padding:0}.ub-live li{display:grid;grid-template-columns:14px 1fr auto;gap:2px 10px;align-items:center;padding:5px 0;color:#8f9bbd}
.ub-live li>i{width:9px;height:9px;border-radius:50%;border:1.5px solid rgba(150,175,255,.5)}.ub-live [data-state=done]>i{background:var(--teal);border-color:var(--teal)}.ub-live [data-state=now]>i{border-color:var(--violet);background:var(--violet);box-shadow:0 0 12px var(--violet)}
.m-full .ub-live [data-state=now]>i{animation:ub-breathe 1.4s ease-in-out infinite}.ub-live [data-state=done]{color:var(--soft)}.ub-live [data-state=now]{color:var(--ink)}
.ub-live time{font-size:13px;font-variant-numeric:tabular-nums}.ub-live small{grid-column:2/-1;font-size:13px;color:var(--soft);overflow-wrap:anywhere}.ub-live progress{grid-column:2/-1;height:6px;margin:4px 0}
.ub-live em{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
.ub-log ol{list-style:none;margin:6px 0 0;padding:0;max-height:150px;overflow:auto;font-size:12.5px}.ub-log li{padding:1px 0;overflow-wrap:anywhere}.ub-log time{color:#8f9bbd;font-variant-numeric:tabular-nums;margin-right:6px}
.ub-flow{height:4px;margin:12px 0;border-radius:4px;overflow:hidden;background:rgba(150,175,255,.16)}
.ub-flow i{display:block;width:34%;height:100%;border-radius:4px;background:linear-gradient(90deg,transparent,var(--teal),var(--violet),transparent)}
.m-full .ub-flow i,.m-light .ub-flow i{animation:ub-flow 1.9s ease-in-out infinite}
@keyframes ub-flow{from{transform:translateX(-110%)}to{transform:translateX(310%)}}
.ub-choices{display:flex;flex-direction:column;gap:9px;margin:12px 0}
.ub-choice{width:100%;font:inherit;text-align:left;color:var(--ink);background:rgba(150,175,255,.075);border:1px solid rgba(150,175,255,.18);border-radius:14px;padding:12px 16px;cursor:pointer;transition:border-color .2s,background .2s,box-shadow .2s}
.ub-choice:hover:not(:disabled){border-color:rgba(64,232,214,.6);background:rgba(64,232,214,.09)}
.ub-choice.on{border-color:var(--teal);box-shadow:0 0 30px rgba(64,232,214,.18)}
.ub-choice strong{display:block;font-weight:560;overflow-wrap:anywhere}.ub-choice span{color:var(--soft);font-size:13.5px}
.ub-choice em{margin-left:10px;font-style:normal;font-size:12px;font-weight:600;color:#8ff3e6}
.ub-fact{color:var(--soft)}.ub-fact.ok{color:#a9f7ea}.ub-fact.warn{color:#ffdca6}
.ub-note{color:var(--soft);font-size:14px}.ub-note.bad{color:#ffb9ae}
.ub-list{margin:0;padding:0;list-style:none}.ub-list li{padding:7px 0;border-bottom:1px solid rgba(150,175,255,.1);color:var(--soft)}
.ub-list strong{color:var(--ink);font-weight:560}.ub-list .ok strong{color:#a9f7ea}.ub-list .need strong{color:#ffdca6}
.ub-more{margin-top:14px;color:var(--soft);font-size:14px}.ub-more summary{cursor:pointer;color:var(--ink);padding:4px 0}.ub-more ul{padding-left:18px}.ub-more li{margin-bottom:8px}
.ub-line{position:absolute;z-index:6;left:calc(23vw - 170px);width:340px;bottom:5vh;margin:0!important;text-align:center;font-size:19px;font-style:italic;color:#e9e4ff;text-shadow:0 0 24px rgba(150,120,255,.9);animation:ub-arrive .7s cubic-bezier(.2,.8,.2,1) backwards}

/* The handover: he waves, then heads for the corner of the screen. */
.act-handover .ub-panda-at{transform-origin:50% 100%}
.m-full.act-handover .ub-panda-at,.m-light.act-handover .ub-panda-at{animation:ub-home .95s cubic-bezier(.6,0,.75,.4) 1.6s forwards}
@keyframes ub-home{to{transform:translate3d(calc(-50% + 43vw),20vh,0) scale(.12);opacity:0}}

/* A short window: the scan in two columns, so all six finds are in view above the button. */
@media (max-height:820px) and (min-width:901px){
  .ub-scan{display:grid;grid-template-columns:1fr 1fr;column-gap:18px;margin-bottom:8px}
  .ub-scan li:not(.ub-beam){display:flex;flex-direction:column;align-items:flex-start;min-height:0;padding:6px 2px}
  .ub-scan strong{font-size:17px}
  .ub-scan+.ub-verdict{font-size:14.5px;margin-bottom:4px}
  .ub-easy{font-size:14.5px}.ub-todo li{font-size:15px;padding:5px 0}.ub-easy h2{margin:12px 0 4px}.ub-easy p{margin-bottom:7px}.ub-easy .ub-lead{margin-bottom:8px!important}
}
@media (max-width:900px),(max-height:560px){
  .ub-glass{left:18px;right:18px;top:64px;bottom:18px;max-width:none}
  .act-discovery .ub-panda-at,.act-magic .ub-panda-at,.ub-line{display:none}
  .act-discovery .ub-word,.act-magic .ub-word{display:none}
  .ub-body,.ub-nav,.ub-path{padding-left:20px;padding-right:20px}
}
@media (max-width:560px){.ub-bar{right:8px;left:8px;justify-content:center;top:12px;font-size:12px}.ub-bar button,.ub-bar label{padding:6px 8px}.ub-scan li:not(.ub-beam){grid-template-columns:86px 1fr}}
@media (forced-colors:active){.ub-star{forced-color-adjust:none}.ub-glass,.ub-card,.ub-choice{border:1px solid}}
`;
