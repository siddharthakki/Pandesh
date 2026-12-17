// The Pandesh universe (home page, #universe). Eight planets orbit the panda; each opens real runs from /showcase/
// or, where there is no recording, the evidence there is and says so. Needs panda.js first.
(function () {
  'use strict';
  var d = document, root = d.getElementById('universe');
  if (!root) return;
  var reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  var save = navigator.connection && navigator.connection.saveData;
  var BASE = root.getAttribute('data-base') || '';

  var PLANETS = [
    { id: 'intelligence', name: 'Intelligence', hue: 186, orbit: 0, a: 0.2,
      line: 'Local models on your GPU. Cloud only when you allow it.',
      runs: [['research-with-sources', 'Research with sources'], ['free-space-in-5-seconds', 'Answer in 5 seconds, no model']],
      more: ['local-ai-assistant/', 'Local AI assistant'] },
    { id: 'computer', name: 'Computer', hue: 200, orbit: 1, a: 0.05,
      line: 'Reads your drives, works in its own browser, and stops before anything is sent.',
      runs: [['fill-a-web-form', 'Fill a web form, stop before sending'], ['analyse-my-pc', 'Analyse my PC in the background']],
      more: ['windows-ai-agent/', 'Windows AI agent'] },
    { id: 'engineering', name: 'Engineering', hue: 168, orbit: 2, a: 0.55,
      line: 'Runs the tests, finds the bug, fixes it and proves it with a re-run.',
      runs: [['fix-failing-tests', 'Fix failing tests']],
      more: ['showcase/', 'All challenges'] },
    { id: 'creativity', name: 'Creativity', hue: 32, orbit: 0, a: 0.55,
      line: 'Pictures on your own GPU and narrated videos, start to finish.',
      runs: [['create-a-video', 'Create a narrated video'], ['create-a-picture', 'Create a picture on your GPU']],
      more: ['showcase/create-a-video/', 'How the video was made'] },
    { id: 'personal', name: 'Personal', hue: 140, orbit: 1, a: 0.42,
      line: 'Morning briefings, appointments, reminders and scheduled tasks.',
      evidence: ['Morning briefing from real Google accounts, per account', 'Upcoming appointments from live sources, nothing invented', 'Payment reminder: the row is right and the notification fires', 'A one-time task that runs exactly once'],
      evidenceNote: 'All four passed on the installed app (Build 325, 15 December 2026). There is no screen recording yet: a reminder alert is a Windows notification the recorder cannot see.',
      more: ['benchmarks/#live', 'See the live results'] },
    { id: 'memory', name: 'Memory', hue: 265, orbit: 2, a: 0.08,
      line: 'A Second Brain on your disk. Correct it or make it forget in plain words.',
      runs: [['remember-correct-forget', 'Remember, correct, forget']],
      more: ['showcase/remember-correct-forget/', 'The whole run'] },
    { id: 'room', name: 'Agent Room', hue: 210, orbit: 1, a: 0.78,
      line: 'Claude Code, OpenCode and ChatGPT in one chat with you.',
      pending: 'No recording yet. The run recorded on 16 December did not reach a useful result: OpenCode was working in the wrong folder. It will be shown when one does.',
      more: ['#room', 'How the Room works'] },
    { id: 'control', name: 'Control', hue: 186, orbit: 2, a: 0.3,
      line: 'Every consequential step asks first. Say no, and nothing runs.',
      runs: [['say-no-nothing-runs', 'Say no, and nothing runs'], ['plan-only-mode', 'Plan only: hands off your files'], ['rename-with-approval', 'Rename a file, verified on disk']],
      more: ['windows-ai-agent/#how-h', 'How it stays safe'] }
  ];
  var ORBITS = [{ rx: .25, ry: .13, srx: .2, sry: .15, speed: .035 }, { rx: .36, ry: .2, srx: .31, sry: .27, speed: .024 }, { rx: .47, ry: .27, srx: .42, sry: .39, speed: .017 }];

  var stage = root.querySelector('.uv-stage'), sun = root.querySelector('.uv-sun .pd'), panel = root.querySelector('.uv-panel');
  var rings = root.querySelector('.uv-rings');
  var ringEls = ORBITS.map(function () { var r = d.createElement('i'); r.className = 'uv-ring'; rings.appendChild(r); return r });
function radii(o, W, H, small) { return small ? [o.srx * W, o.sry * H] : [o.rx * W, o.ry * H] }
  var btns = PLANETS.map(function (p, i) {
    var b = d.createElement('button');
    b.type = 'button'; b.className = 'uv-p'; b.style.setProperty('--h', p.hue);
    b.setAttribute('aria-controls', 'uv-panel'); b.setAttribute('aria-pressed', 'false');
    b.innerHTML = '<i class="uv-orb" aria-hidden="true"></i><span class="uv-n">' + p.name + '</span>';
    b.addEventListener('click', function () { select(i, true) });
    b.addEventListener('pointerenter', function () { hover = i });
    b.addEventListener('pointerleave', function () { hover = -1 });
    stage.appendChild(b);
    return b;
  });

  var t = 0, hover = -1, sel = -1, running = false, visible = false, awake = reduce, awakeAt = 0, last = 0, spread = reduce ? 1 : 0;
  function place() {
    if (awake && spread < 1) spread = Math.min(1, (performance.now() - awakeAt) / 1100);
    var W = stage.clientWidth, H = stage.clientHeight, small = W < 620;
    ORBITS.forEach(function (o, k) { var R = radii(o, W, H, small); ringEls[k].style.width = 2 * R[0] + 'px'; ringEls[k].style.height = 2 * R[1] + 'px' });
    PLANETS.forEach(function (p, i) {
      var o = ORBITS[p.orbit], ang = (p.a + t * o.speed) * Math.PI * 2;
      var R = radii(o, W, H, small), rx = R[0] * spread, ry = R[1] * spread;
      var x = W / 2 + Math.cos(ang) * rx, y = H / 2 + Math.sin(ang) * ry, depth = (Math.sin(ang) + 1) / 2;
      var s = (.72 + depth * .42) * (i === sel ? 1.25 : 1);
      btns[i].style.transform = 'translate(' + x.toFixed(1) + 'px,' + y.toFixed(1) + 'px) translate(-50%,-50%) scale(' + s.toFixed(3) + ')';
      btns[i].style.zIndex = String(10 + Math.round(depth * 20));
      btns[i].style.opacity = String(spread < 1 ? spread : (sel >= 0 && i !== sel ? .55 : 1));
    });
  }
  function frame(now) {
    var dt = Math.min(.05, (now - last) / 1000 || .016); last = now;
    if (hover < 0 && sel < 0) t += dt;
    place();
    if (running) requestAnimationFrame(frame);
  }
  function start() { if (running || reduce) return; running = true; last = performance.now(); requestAnimationFrame(frame) }
  function stop() { running = false }

  // the awakening: dark, a teal light, the panda rises and opens its eyes, then the planets fly out to their orbits
  function awaken() {
    if (root.classList.contains('uv-awake')) return;
    root.classList.add('uv-awake');
    if (reduce) { awake = true; spread = 1; place(); sun && sun.pandesh && sun.pandesh.rise(); return }
    setTimeout(function () { sun && sun.pandesh && sun.pandesh.rise() }, 500);
    setTimeout(function () { sun && sun.pandesh && sun.pandesh.blink(true); awake = true; awakeAt = performance.now(); setTimeout(place, 1150) }, 1500);
  }
  if ('IntersectionObserver' in window) new IntersectionObserver(function (e) {
    visible = e[0].isIntersecting;
    if (visible) { awaken(); start() } else stop();
  }, { threshold: .35 }).observe(stage);
  else { awaken(); start() }

  // the panel
  var vid = panel.querySelector('video'), title = panel.querySelector('.uv-t'), line = panel.querySelector('.uv-l'),
    tabs = panel.querySelector('.uv-tabs'), media = panel.querySelector('.uv-media'), note = panel.querySelector('.uv-note'),
    more = panel.querySelector('.uv-more'), whole = panel.querySelector('.uv-whole'), close = panel.querySelector('.uv-close');
  function play(slug, label) {
    media.hidden = false; note.hidden = true;
    vid.poster = BASE + 'showcase/' + slug + '/poster.jpg';
    vid.src = BASE + 'showcase/' + slug + '/run.mp4';
    vid.setAttribute('aria-label', 'Recording: ' + label);
    whole.href = BASE + 'showcase/' + slug + '/'; whole.textContent = 'See the whole run: ' + label + ' →';
    [].forEach.call(tabs.children, function (b) { b.setAttribute('aria-selected', String(b.getAttribute('data-slug') === slug)) });
    if (!reduce && !save) { var pr = vid.play(); if (pr && pr.catch) pr.catch(function () { vid.controls = true }) } else vid.controls = true;
  }
  function select(i, user) {
    sel = i; var p = PLANETS[i];
    btns.forEach(function (b, k) { b.setAttribute('aria-pressed', String(k === i)) });
    root.classList.add('uv-open'); panel.hidden = false;
    panel.style.setProperty('--h', p.hue);
    title.textContent = p.name; line.textContent = p.line;
    more.href = BASE + p.more[0]; more.textContent = p.more[1];
    tabs.innerHTML = '';
    if (p.runs) {
      if (p.runs.length > 1) p.runs.forEach(function (r) {
        var b = d.createElement('button'); b.type = 'button'; b.setAttribute('role', 'tab'); b.setAttribute('data-slug', r[0]); b.textContent = r[1];
        b.addEventListener('click', function () { play(r[0], r[1]) }); tabs.appendChild(b);
      });
      play(p.runs[0][0], p.runs[0][1]);
      sun && sun.pandesh && sun.pandesh.set('present');
    } else {
      vid.pause(); vid.removeAttribute('src'); vid.load(); media.hidden = true; note.hidden = false; whole.textContent = ''; whole.removeAttribute('href');
      note.innerHTML = p.evidence
        ? '<p class="uv-ev-h">Tested live, not recorded</p><ul>' + p.evidence.map(function (x) { return '<li>' + x + '</li>' }).join('') + '</ul><p>' + p.evidenceNote + '</p>'
        : '<p class="uv-ev-h">Honest status</p><p>' + p.pending + '</p>';
      sun && sun.pandesh && sun.pandesh.set(p.pending ? 'needs' : 'present');
    }
    if (sun && sun.pandesh) sun.pandesh.lookAt(function () { var r = btns[i].getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2] });
    place();
    if (user && innerWidth < 900) panel.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'nearest' });
  }
  close.addEventListener('click', function () {
    sel = -1; root.classList.remove('uv-open'); panel.hidden = true; vid.pause();
    btns.forEach(function (b) { b.setAttribute('aria-pressed', 'false') });
    sun && sun.pandesh && (sun.pandesh.set('present'), sun.pandesh.lookAt(null));
    place();
  });
  root.addEventListener('keydown', function (e) { if (e.key === 'Escape' && sel >= 0) close.click() });
  addEventListener('resize', place);
  window.Pandesh && window.Pandesh.panda && window.Pandesh.panda.mount(root);
  place();
})();
