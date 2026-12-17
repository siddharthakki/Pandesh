// The Pandesh panda as a living character. Geometry is the brand master (docs/brand/pandesh-icon.svg);
// only the eyes change colour, as the brand rules allow: teal = present, amber = needs you, closed = paused.
// Usage: <span class="pd" data-state="present" data-follow data-rise></span>, then Pandesh.panda.mount().
(function () {
  'use strict';
  var reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  var SVG = '<svg class="pd-svg" viewBox="56 102 400 300" aria-hidden="true" focusable="false">' +
    '<g class="pd-body">' +
    '<path d="M68 318A188 188 0 1 1 444 318A188 188 0 1 1 68 318Z" fill="#eaf0f2"/>' +
    '<circle cx="132" cy="164" r="52" fill="#05070a"/><circle cx="380" cy="164" r="52" fill="#05070a"/>' +
    '<path d="M142.37 296.71L141.64 337.94A34 34 0 0 0 206.94 351.82L223.03 313.86A42 42 0 1 0 142.37 296.71Z" fill="#05070a"/>' +
    '<path d="M288.97 313.86L305.06 351.82A34 34 0 0 0 370.36 337.94L369.63 296.71A42 42 0 1 0 288.97 313.86Z" fill="#05070a"/>' +
    '<g class="pd-eyes"><circle class="pd-eye" cx="184.37" cy="297.46" r="19"/><circle class="pd-eye" cx="327.63" cy="297.46" r="19"/></g>' +
    '</g></svg>';
  var all = [];
  var pointer = null;

  function blink(p, twice) {
    if (reduce || p.el.getAttribute('data-state') === 'paused') return;
    p.el.classList.remove('pd-blink'); void p.el.offsetWidth; p.el.classList.add('pd-blink');
    if (twice) setTimeout(function () { blink(p) }, 260);
  }
  function schedule(p) {
    clearTimeout(p.t);
    p.t = setTimeout(function () { if (p.visible) blink(p, Math.random() < .25); schedule(p) }, 2600 + Math.random() * 3800);
  }
  function look(p) {
    if (reduce || !p.follow) return;
    var r = p.el.getBoundingClientRect(), x = 0, y = 0;
    var tx = p.target ? p.target() : pointer;
    if (tx) {
      var dx = tx[0] - (r.left + r.width / 2), dy = tx[1] - (r.top + r.height * .62), d = Math.hypot(dx, dy) || 1, k = Math.min(1, d / 260);
      x = dx / d * 7 * k; y = dy / d * 5 * k;
    }
    p.el.style.setProperty('--ex', x.toFixed(2) + 'px'); p.el.style.setProperty('--ey', y.toFixed(2) + 'px');
  }
  function mount(root) {
    [].forEach.call((root || document).querySelectorAll('.pd:not(.pd-on)'), function (el) {
      el.classList.add('pd-on'); el.insertAdjacentHTML('beforeend', SVG);
      var p = { el: el, follow: el.hasAttribute('data-follow'), visible: false, t: 0, target: null };
      el.pandesh = { set: function (s) { if (el.getAttribute('data-state') !== s) { el.setAttribute('data-state', s); if (s !== 'paused') blink(p) } }, blink: function (t) { blink(p, t) }, lookAt: function (fn) { p.target = fn; look(p) }, rise: function () { el.classList.add('pd-up') } };
      if (!el.getAttribute('data-state')) el.setAttribute('data-state', 'present');
      all.push(p);
      if ('IntersectionObserver' in window) new IntersectionObserver(function (e) {
        p.visible = e[0].isIntersecting;
        if (p.visible && el.hasAttribute('data-rise') && !el.hasAttribute('data-rise-manual')) setTimeout(function () { el.classList.add('pd-up') }, reduce ? 0 : 250);
      }, { threshold: .2 }).observe(el);
      else { p.visible = true; el.classList.add('pd-up') }
      schedule(p);
    });
  }
  var raf = 0;
  addEventListener('pointermove', function (e) {
    pointer = [e.clientX, e.clientY];
    if (!raf) raf = requestAnimationFrame(function () { raf = 0; all.forEach(function (p) { if (p.visible) look(p) }) });
  }, { passive: true });
  addEventListener('scroll', function () { if (!raf) raf = requestAnimationFrame(function () { raf = 0; all.forEach(function (p) { if (p.visible) look(p) }) }) }, { passive: true });
  // a panda with data-watch='<selector>' turns amber while that container holds an open approval card (.ask:not(.done))
  function watch() {
    [].forEach.call(document.querySelectorAll('.pd[data-watch]'), function (el) {
      var box = document.querySelector(el.getAttribute('data-watch')); if (!box || !el.pandesh) return;
      var sync = function () { var open = !!box.querySelector('.ask:not(.done)'); var was = el.getAttribute('data-state'); el.pandesh.set(open ? 'needs' : 'present'); if (was === 'needs' && !open) el.pandesh.blink(true) };
      new MutationObserver(sync).observe(box, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] }); sync();
    });
  }
  window.Pandesh = window.Pandesh || {};
  window.Pandesh.panda = { mount: mount, look: function () { all.forEach(look) } };
  mount(); watch();
})();
