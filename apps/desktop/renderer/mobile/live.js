/*
 * Pandesh Live: talking with Pandesh without touching the phone. It listens, sends what was said, reads the answer aloud and
 * listens again. This file has the order of the talk (no page, no microphone: they are handed in) and the picture: our panda in
 * a ball of light. Recording, understanding (on the PC) and reading aloud are those of app.js.
 */
(function (root) {
  'use strict';

  /** Rounds in which nobody spoke, before the microphone is closed. */
  var SILENT_ROUNDS = 3;
  /** A long answer is read to here, and the rest stays in the chat. */
  var SPOKEN_CHARS = 600;

  /** The part of an answer that is read aloud: whole sentences, and a word about the rest. */
  function partToSpeak(plain, max) {
    var text = String(plain || '').trim(); var limit = max || SPOKEN_CHARS;
    if (text.length <= limit) return { text: text, more: false };
    var cut = text.slice(0, limit); var end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
    if (end < limit * 0.4) end = cut.lastIndexOf(' ') - 1;
    return { text: (end > 0 ? cut.slice(0, end + 1) : cut).trim(), more: true };
  }

  /** An answer in pieces of whole sentences: the first is spoken while the next is being made. */
  function pieces(text, max) {
    var out = []; var limit = max || 220;
    (String(text || '').match(/[^.!?…]+[.!?…]*\s*/g) || []).forEach(function (s) {
      var last = out.length - 1;
      if (last >= 0 && out[last].length + s.length <= (last === 0 ? 90 : limit)) out[last] += s; else out.push(s);
    });
    return out.map(function (s) { return s.trim(); }).filter(function (s) { return /[\p{L}\p{N}]/u.test(s); });
  }

  /** The voices of the PC speak English; German is read by the phone. */
  function isGerman(text) {
    var words = String(text || '').toLowerCase().match(/[a-zäöüß]+/g) || []; var hits = words.filter(function (w) { return /^(?:der|die|das|und|ist|nicht|ich|du|sie|wir|ein|eine|mit|für|auf|den|dem|zu|von|im|am|es|hast|hat|sind|heute|morgen|uhr|noch|kein|keine)$/.test(w) || /[äöüß]/.test(w); }).length;
    return words.length > 0 && hits / words.length > 0.2;
  }

  /**
   * The order of the talk. `io`: listen(), stopListening(), speak(text, done), stopSpeaking(), show(state), later(fn, ms).
   * States: off, listening, understanding, thinking, speaking, paused, asking (a card waits for the person).
   */
  function createTalk(io) {
    var state = 'off'; var silent = 0; var turn = 0;
    function to(next) { state = next; turn += 1; io.show(next); }
    function listen() { to('listening'); io.listen(); }
    return {
      state: function () { return state; },
      begin: function () { if (state !== 'off') return; silent = 0; listen(); },
      end: function () { if (state === 'off') return; to('off'); io.stopListening(); io.stopSpeaking(); },
      pause: function () { if (state === 'off' || state === 'paused') return; to('paused'); io.stopListening(); io.stopSpeaking(); },
      /** The ball was tapped: stop talking and listen, stop waiting, or say that one is done. */
      tap: function (finish) {
        silent = 0;
        if (state === 'speaking') { io.stopSpeaking(); listen(); } else if (state === 'paused') listen(); else if (state === 'listening' && finish) finish();
      },
      heardNothing: function () {
        if (state !== 'listening' && state !== 'understanding') return;
        silent += 1;
        if (silent >= SILENT_ROUNDS) to('paused'); else { to('listening'); var mine = turn; io.later(function () { if (state === 'listening' && turn === mine) io.listen(); }, 200); }
      },
      understanding: function () { if (state === 'listening') to('understanding'); },
      sent: function () { if (state === 'off') return; silent = 0; to('thinking'); },
      answer: function (text) {
        if (state !== 'thinking' && state !== 'asking') return;
        var part = partToSpeak(text);
        if (!part.text) { listen(); return; }
        to('speaking'); var mine = turn;
        io.speak(part.more ? part.text + ' … The rest is in the chat.' : part.text, function () { if (state === 'speaking' && turn === mine) { to('listening'); var again = turn; io.later(function () { if (state === 'listening' && turn === again) io.listen(); }, 350); } });
      },
      /** The turn is over on the PC. When no answer came with it, the person is not left waiting. */
      turnOver: function () { if (state !== 'thinking') return; var mine = turn; io.later(function () { if (state === 'thinking' && turn === mine) to('paused'); }, 4000); },
      failed: function () { if (state === 'off' || state === 'paused') return; to('paused'); io.stopListening(); },
      card: function (open) {
        if (open && (state === 'thinking' || state === 'listening' || state === 'speaking')) { to('asking'); io.stopListening(); io.stopSpeaking(); } else if (!open && state === 'asking') to('thinking');
      },
    };
  }

  // ------------------------------------------------------------------------------------------------------------
  // The picture

  var LOOK = {
    off: { hue: 172, spin: 0.10, wild: 0.02, glow: 0.35 }, paused: { hue: 205, spin: 0.08, wild: 0.02, glow: 0.35 },
    listening: { hue: 172, spin: 0.28, wild: 0.06, glow: 0.8 }, understanding: { hue: 200, spin: 0.7, wild: 0.05, glow: 0.7 },
    thinking: { hue: 262, spin: 1.0, wild: 0.05, glow: 0.75 }, speaking: { hue: 340, spin: 0.45, wild: 0.11, glow: 1 }, asking: { hue: 42, spin: 0.15, wild: 0.03, glow: 0.8 },
  };

  function createBall(canvas) {
    var g = canvas.getContext('2d'); if (!g) { var no = function () { /* a browser that cannot draw: the talk works without the picture */ }; return { set: no, level: no, start: no, stop: no, draw: no }; }
    var raf = 0; var passed = 0.03; var state = 'off'; var level = 0; var heard = 0; var last = 0; var t = 0; var turned = 0;
    var now = Object.assign({}, LOOK.off); var calm = root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var dust = []; for (var i = 0; i < 34; i += 1) dust.push({ a: (i * 2.399) % 6.283, r: 0.62 + ((i * 37) % 50) / 130, s: 0.6 + (i % 4) * 0.45, v: 0.03 + (i % 5) * 0.012 });

    function size() {
      var box = canvas.getBoundingClientRect(); var k = Math.min(2, root.devicePixelRatio || 1); var w = Math.round(box.width * k); var hgt = Math.round(box.height * k);
      if (canvas.width !== w || canvas.height !== hgt) { canvas.width = w; canvas.height = hgt; }
      return { w: w, h: hgt, r: Math.min(w, hgt) * 0.36 };
    }

    function ring(R, tilt, phase, push, color, width) {
      g.beginPath();
      for (var n = 0; n <= 72; n += 1) {
        var a = (n / 72) * Math.PI * 2; var wave = 1 + push * Math.sin(a * 3 + phase * 2.1) + push * 0.6 * Math.sin(a * 5 - phase * 1.3);
        var x = Math.cos(a) * R * wave; var y = Math.sin(a) * R * wave * Math.cos(tilt + phase * 0.35);
        var c = Math.cos(tilt * 1.7 + phase * 0.12); var s = Math.sin(tilt * 1.7 + phase * 0.12); var px = x * c - y * s; var py = x * s + y * c;
        if (n) g.lineTo(px, py); else g.moveTo(px, py);
      }
      g.strokeStyle = color; g.lineWidth = width; g.stroke();
    }

    /** Our panda, the shapes of the logo. Eyes: wide and bright while it listens, up while it thinks, closed for a moment now and then. */
    function panda(u, k) {
      var bob = calm ? 0 : Math.sin(t * 1.6) * u * 0.02; var nod = state === 'speaking' && !calm ? Math.abs(Math.sin(t * 7)) * u * 0.035 : 0;
      g.save(); g.translate(0, bob - nod + u * 0.06);
      function dot(x, y, rx, ry, fill, turn) { g.beginPath(); g.ellipse(x * u, y * u, rx * u, ry * u, turn || 0, 0, Math.PI * 2); g.fillStyle = fill; g.fill(); }
      var ear = state === 'listening' ? 0.05 + level * 0.06 : 0;
      dot(-0.62, -0.58 - ear, 0.26, 0.26, '#0A0D14'); dot(0.62, -0.58 - ear, 0.26, 0.26, '#0A0D14');
      dot(0, 0, 0.92, 0.82, '#E9EEF1');
      dot(-0.37, 0.02, 0.215, 0.285, '#0A0D14', 0.42); dot(0.37, 0.02, 0.215, 0.285, '#0A0D14', -0.42);
      var blink = !calm && t % 4.3 < 0.13 ? 0.08 : 1; var up = state === 'thinking' || state === 'understanding' ? -0.07 : 0; var side = state === 'thinking' && !calm ? Math.sin(t * 0.9) * 0.05 : 0;
      var eye = (state === 'listening' ? 0.115 : state === 'paused' || state === 'off' ? 0.085 : 0.1) + level * 0.02; var open = state === 'paused' || state === 'off' ? 0.45 : 1;
      g.shadowColor = '#34DDCB'; g.shadowBlur = u * (state === 'listening' ? 0.3 : 0.14) * k;
      dot(-0.35 + side, -0.02 + up, eye, eye * blink * open, '#34DDCB'); dot(0.35 + side, -0.02 + up, eye, eye * blink * open, '#34DDCB');
      g.shadowBlur = 0;
      dot(0, 0.3, 0.09, 0.06, '#0A0D14');
      var mouth = state === 'speaking' ? (calm ? 0.05 : level ? 0.015 + heard * 0.12 : 0.03 + Math.abs(Math.sin(t * 9) * Math.cos(t * 3.1)) * 0.09) : 0;
      if (mouth) dot(0, 0.48, 0.1, mouth, '#0A0D14');
      else { g.beginPath(); g.arc(-0.07 * u, 0.4 * u, 0.07 * u, 0.2, Math.PI * 0.85); g.moveTo(0.14 * u, 0.42 * u); g.arc(0.07 * u, 0.4 * u, 0.07 * u, 0.3, Math.PI * 0.95); g.strokeStyle = '#0A0D14'; g.lineWidth = u * 0.028; g.lineCap = 'round'; g.stroke(); }
      g.restore();
    }

    function draw() {
      var b = size(); if (!b.w || !b.h) return;
      var want = LOOK[state] || LOOK.off; var ease = calm ? 1 : 1 - Math.exp(-passed * 2.6); ['spin', 'wild', 'glow'].forEach(function (k) { now[k] += (want[k] - now[k]) * ease; });
      now.hue += ((want.hue - now.hue + 540) % 360 - 180) * ease; now.hue = (now.hue + 360) % 360;      // the short way round the colours
      heard += (level - heard) * 0.25; var voice = state === 'speaking' && !calm && !level ? 0.35 + 0.35 * Math.abs(Math.sin(t * 5.3) * Math.sin(t * 2.2)) : heard;
      g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, b.w, b.h); g.translate(b.w / 2, b.h / 2);
      var R = b.r * (1 + voice * 0.08);
      var halo = g.createRadialGradient(0, 0, R * 0.3, 0, 0, R * 1.38); halo.addColorStop(0, 'hsla(' + now.hue + ',90%,60%,' + 0.26 * now.glow + ')'); halo.addColorStop(0.7, 'hsla(' + (now.hue + 40) + ',90%,55%,' + 0.12 * now.glow + ')'); halo.addColorStop(1, 'hsla(' + now.hue + ',90%,50%,0)');
      g.fillStyle = halo; g.beginPath(); g.arc(0, 0, R * 1.38, 0, Math.PI * 2); g.fill();
      g.globalCompositeOperation = 'lighter';
      for (var i = 0; i < 13; i += 1) ring(R, i * 0.242, turned + i * 0.5, now.wild * (0.5 + voice * 1.4), 'hsla(' + (now.hue + i * 9 - 40) + ',95%,' + (62 + (i % 3) * 6) + '%,' + (0.2 + now.glow * 0.3) + ')', Math.max(1, b.r * (i % 4 ? 0.006 : 0.013)));
      dust.forEach(function (d) { var a = d.a + t * d.v * (calm ? 0 : 1); g.beginPath(); g.arc(Math.cos(a) * b.r * d.r * 1.65, Math.sin(a) * b.r * d.r * 1.65, d.s * b.r * 0.011, 0, Math.PI * 2); g.fillStyle = 'hsla(' + (now.hue + (d.s > 1.2 ? 150 : 10)) + ',95%,72%,' + (0.25 + 0.35 * Math.abs(Math.sin(t * d.s + d.a))) + ')'; g.fill(); });
      g.globalCompositeOperation = 'source-over';
      panda(b.r * 0.6, 1);
    }

    function frame(at) {
      raf = root.requestAnimationFrame(frame);
      if (at - last < 30) return;                      // about 30 pictures a second: enough, and easy on the battery
      passed = last ? Math.min(1, (at - last) / 1000) : 0.03; var dt = last ? Math.min(0.1, (at - last) / 1000) : 0.03; last = at; t += dt; turned += dt * now.spin * 1.6;
      draw();
    }
    // Without movement nothing draws it again when its place changes (the keyboard opens or closes), and it would stay stretched.
    if (calm && root.ResizeObserver) new root.ResizeObserver(draw).observe(canvas);
    return {
      set: function (s) { state = s; level = 0; if (calm) draw(); },
      level: function (v) { level = Math.max(0, Math.min(1, v)); },
      start: function () { if (calm) { draw(); return; } if (!raf) { last = 0; raf = root.requestAnimationFrame(frame); } },
      stop: function () { if (raf) root.cancelAnimationFrame(raf); raf = 0; },
      draw: draw,
    };
  }

  root.PandeshLive = { createTalk: createTalk, createBall: createBall, partToSpeak: partToSpeak, pieces: pieces, isGerman: isGerman, SILENT_ROUNDS: SILENT_ROUNDS };
})(typeof window !== 'undefined' ? window : globalThis);
