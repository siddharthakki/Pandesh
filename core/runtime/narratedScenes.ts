/**
 * Scene types for the narrated video: what a scene shows is chosen from what it is given, and each type is drawn with
 * FFmpeg alone (no new renderer): a live website (guarded capture, camera pushes in on each claim under a spotlight),
 * a screenshot or picture file, existing footage, animated text, or an illustration (ComfyUI, else a drawn backdrop).
 *
 * Everything in this file is pure (inputs in, FFmpeg arguments out) so it is tested without a browser or GPU.
 */
import * as path from 'node:path';

export type SceneKind = 'website' | 'screenshot' | 'clip' | 'text' | 'illustration' | 'generated_video';

export interface SceneSpec {
  narration: string;
  visual: string;
  /** A public web page to show. Captured through the guarded open-web browser; the camera zooms to each `focus` text. */
  url?: string;
  /** Exact text on the page (or words in the picture's caption list) to spotlight, in the order they are spoken about. */
  focus?: string[];
  /** An existing picture or video on this PC (a product demonstration, a screenshot). */
  file?: string;
  /** For footage: the second to start from (the interesting moment, not the first frame). */
  from?: number;
  /** Words shown large on screen (a headline, a number, a call to action). */
  onScreenText?: string;
  /** Force a type; default 'auto' picks one from the fields above. */
  kind?: 'auto' | SceneKind;
}

/** Words that ask for movement the scene cannot get from a still picture. */
const MOTION = /\b(?:animat\w*|moving|motion|flythrough|fly-through|time-?lapse|slow motion|pans?|dolly|footage|b-roll|waves?|flows?|flying|running)\b/i;

export interface Box { x: number; y: number; w: number; h: number }
export interface FocusBox { box: Box; label: string }

const IMAGE_EXT = /\.(?:png|jpe?g|webp|bmp)$/i;
const VIDEO_EXT = /\.(?:mp4|mov|webm|mkv|m4v)$/i;

/** Which scene type a scene gets, and why (the reason goes in the production record). */
export function chooseSceneKind(s: SceneSpec): { kind: SceneKind; why: string } {
  const wanted = s.kind && s.kind !== 'auto' ? s.kind : null;
  const hasUrl = Boolean(s.url && s.url.trim());
  const file = (s.file ?? '').trim();
  if (wanted === 'website' && hasUrl) return { kind: 'website', why: 'requested, with a page address' };
  if (wanted === 'screenshot' && IMAGE_EXT.test(file)) return { kind: 'screenshot', why: 'requested, with a picture file' };
  if (wanted === 'clip' && VIDEO_EXT.test(file)) return { kind: 'clip', why: 'requested, with a video file' };
  if (wanted === 'text' && (s.onScreenText ?? '').trim()) return { kind: 'text', why: 'requested, with the words to show' };
  if (wanted === 'illustration') return { kind: 'illustration', why: 'requested' };
  if (wanted === 'generated_video') return { kind: 'generated_video', why: 'requested' };
  if (hasUrl) return { kind: 'website', why: 'the scene names a page address' };
  if (file && VIDEO_EXT.test(file)) return { kind: 'clip', why: 'the scene names a video file' };
  if (file && IMAGE_EXT.test(file)) return { kind: 'screenshot', why: 'the scene names a picture file' };
  const words = (s.onScreenText ?? '').trim();
  if (words && (!s.visual.trim() || /\b(?:title|headline|call to action|slogan|number|stat|quote|text card)\b/i.test(s.visual))) return { kind: 'text', why: 'the scene is about words on screen' };
  if (MOTION.test(s.visual)) return { kind: 'generated_video', why: 'nothing real to show and the scene asks for movement, so a short clip is generated on the GPU' };
  return { kind: 'illustration', why: 'nothing real to show, so a picture is made for the scene' };
}

export const SCENE_TRANSITIONS = ['fade', 'slideleft', 'circleopen', 'wipeleft', 'slideup', 'dissolve', 'wiperight', 'circleclose'] as const;
export const SCENE_XFADE_SECONDS = 0.4;
export const FOCUS_XFADE_SECONDS = 0.3;

/** A short on-screen label from a longer piece of page text: at most `max` characters, cut at a word, never mid-word. */
export function shortLabel(text: string, max = 30): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max + 1);
  const at = cut.lastIndexOf(' ');
  return `${cut.slice(0, at > 12 ? at : max).replace(/[,;:.\-]+$/, '')}...`;
}

/** A focus entry is the page text to find, optionally followed by " => " and the label to show ("Download for Windows => Free download"). */
export function parseFocus(entry: string): { text: string; label: string } {
  const [raw, custom] = entry.split('=>');
  const text = raw.trim();
  return { text, label: shortLabel((custom ?? '').trim() || text) };
}

export function transitionFor(index: number): string { return SCENE_TRANSITIONS[index % SCENE_TRANSITIONS.length]; }

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);
const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/**
 * The part of a captured page the camera shows at its closest, and the wider part it starts from.
 * Both have the video's aspect ratio and are centred on the box as far as the page allows.
 */
export function cameraWindows(box: Box, page: { w: number; h: number }, frame: { w: number; h: number }, closeWidth: number, startWidth: number): { start: Box; end: Box } {
  const aspect = frame.h / frame.w;
  const make = (wanted: number): Box => {
    const w = even(clamp(wanted, 64, page.w));
    let h = even(w * aspect);
    let ww = w;
    if (h > page.h) { h = even(page.h); ww = even(h / aspect); }
    const cx = box.x + box.w / 2;
    const cy = box.y + box.h / 2;
    return { x: Math.round(clamp(cx - ww / 2, 0, Math.max(0, page.w - ww))), y: Math.round(clamp(cy - h / 2, 0, Math.max(0, page.h - h))), w: ww, h };
  };
  const start = make(startWidth);
  const end = make(Math.min(closeWidth, startWidth));
  return { start, end };
}

/** How wide the closest view is: wide enough to show the whole claim with some page around it. */
export function closeWidthFor(box: Box, pageWidth: number): number {
  return clamp(box.w * 1.5 + 200, pageWidth * 0.3, pageWidth * 0.85);
}

export interface WebSegment { seconds: number; window: Box; box: Box; label: string; zoomTo: number }

/**
 * One FFmpeg video filter for one camera move on a still page (input: `-loop 1 -framerate 30 -t seconds -i page.png`): crop the starting window, dim everything except the
 * box and outline it, scale up for smooth sub-pixel motion, push in to the closing view (eased, then held), and put the
 * label chip on at the bottom after half a second. Font is read from `font.ttf` in the working directory.
 */
export function spotlightMoveFilter(seg: WebSegment, frame: { w: number; h: number }, fps = 30): string {
  const { window: win, box } = seg;
  const rx = Math.max(0, Math.round(box.x - win.x));
  const ry = Math.max(0, Math.round(box.y - win.y));
  const bw = Math.min(Math.round(box.w), win.w - rx);
  const bh = Math.min(Math.round(box.h), win.h - ry);
  const dim = 'color=black@0.55:t=fill';
  const spot = [
    `drawbox=x=0:y=0:w=iw:h=${ry}:${dim}`,
    `drawbox=x=0:y=${ry + bh}:w=iw:h=ih-${ry + bh}:${dim}`,
    `drawbox=x=0:y=${ry}:w=${rx}:h=${bh}:${dim}`,
    `drawbox=x=${rx + bw}:y=${ry}:w=iw-${rx + bw}:h=${bh}:${dim}`,
    `drawbox=x=${rx}:y=${ry}:w=${bw}:h=${bh}:color=0xFFE12A:t=6`,
  ].filter((f) => !/h=0:|w=0:/.test(f));
  const zoom = `1+(${seg.zoomTo.toFixed(4)}-1)*(1-pow(1-min(on/(${fps}*0.9),1),3))`;
  const labelText = shortLabel(seg.label, 34).replace(/[:\\'%]/g, ' ').replace(/\s+/g, ' ').trim().toUpperCase();
  const chip = labelText
    ? `,drawtext=fontfile=font.ttf:text='${labelText}':fontsize=${Math.round(frame.h / 17)}:fontcolor=0x0e0a1e:box=1:boxcolor=0xFFE12A:boxborderw=${Math.round(frame.h / 42)}:x=(w-text_w)/2:y=${Math.round(frame.h / 16)}:alpha='min(1,max(0,(t-0.5)/0.3))'`
    : '';
  return `crop=${win.w}:${win.h}:${win.x}:${win.y},${spot.join(',')},scale=${frame.w * 2}:-2:flags=lanczos,zoompan=z='${zoom}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${frame.w}x${frame.h}:fps=${fps}${chip},format=yuv420p`;
}

/** Plans the camera moves for a captured page: one move per found focus text, or one slow overview of the top of the page. */
export function planWebSegments(input: { boxes: FocusBox[]; page: { w: number; h: number }; frame: { w: number; h: number }; seconds: number }): WebSegment[] {
  const { page, frame } = input;
  const boxes = input.boxes.length ? input.boxes : [{ box: { x: 0, y: 0, w: page.w, h: page.w * frame.h / frame.w * 0.6 }, label: '' }];
  const n = boxes.length;
  const each = (input.seconds + FOCUS_XFADE_SECONDS * (n - 1)) / n;
  return boxes.map(({ box, label }) => {
    const closeW = input.boxes.length ? closeWidthFor(box, page.w) : page.w * 0.7;
    const startW = Math.min(page.w, closeW * 1.45);
    const { start, end } = cameraWindows(box, page, frame, closeW, startW);
    return { seconds: each, window: start, box, label, zoomTo: start.w / end.w };
  });
}

/** Joins the camera moves of one scene with short slides; returns the filter graph and the label of its output. */
export function joinMovesGraph(count: number, eachSeconds: number): { graph: string; out: string } {
  if (count <= 1) return { graph: '', out: '[0:v]' };
  const kinds = ['slideleft', 'slideup', 'wipeleft', 'slideright'];
  const parts: string[] = [];
  let prev = '[0:v]';
  let offset = 0;
  for (let i = 1; i < count; i += 1) {
    offset += eachSeconds - FOCUS_XFADE_SECONDS;
    parts.push(`${prev}[${i}:v]xfade=transition=${kinds[(i - 1) % kinds.length]}:duration=${FOCUS_XFADE_SECONDS}:offset=${offset.toFixed(3)}[m${i}]`);
    prev = `[m${i}]`;
  }
  return { graph: parts.join(';'), out: prev };
}

/** Footage or a picture file, filled to the frame, with a slow push toward the middle. Input 0 is the file. */
export function coverMoveFilter(frame: { w: number; h: number }, seconds: number, index: number, isVideo: boolean, fps = 30): string {
  const frames = Math.max(2, Math.round(seconds * fps));
  const z = index % 2 === 0 ? `1+0.10*on/${frames}` : `1.10-0.10*on/${frames}`;
  const pre = `scale=${frame.w * 2}:${frame.h * 2}:force_original_aspect_ratio=increase,crop=${frame.w * 2}:${frame.h * 2}`;
  if (isVideo) return `${pre},zoompan=z='${z}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${frame.w}x${frame.h}:fps=${fps},format=yuv420p`;
  return `${pre},zoompan=z='${z}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${frame.w}x${frame.h}:fps=${fps},format=yuv420p`;
}

/** Splits a headline into at most `maxLines` lines of about equal width: the split whose longest line is shortest. */
export function balancedLines(text: string, maxChars = 20, maxLines = 4): string[] {
  const words = text.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  if (words.length <= 1) return [words.join(' ')];
  const total = words.join(' ').length;
  const count = Math.max(1, Math.min(maxLines, words.length, Math.ceil(total / maxChars)));
  let best: string[] = [words.join(' ')];
  let bestScore = Infinity;
  const walk = (from: number, left: number, acc: string[]) => {
    if (left === 1) {
      const lines = [...acc, words.slice(from).join(' ')];
      const longest = Math.max(...lines.map((l) => l.length));
      const spread = lines.reduce((n, l) => n + Math.abs(l.length - total / count), 0);
      const score = longest * 100 + spread;
      if (score < bestScore) { bestScore = score; best = lines; }
      return;
    }
    for (let i = from + 1; i <= words.length - (left - 1); i += 1) walk(i, left - 1, [...acc, words.slice(from, i).join(' ')]);
  };
  walk(0, count, []);
  return best;
}

/** A short generated clip made to fill a longer scene: forward then backward (a boomerang), looped, cut to length, filled to the frame. Input 0 is the clip. */
export function boomerangFitFilter(frame: { w: number; h: number }, seconds: number, fps = 30): string {
  return `[0:v]split[a][b];[b]reverse[r];[a][r]concat=n=2:v=1,loop=loop=-1:size=2000:start=0,trim=duration=${seconds.toFixed(3)},setpts=PTS-STARTPTS,scale=${frame.w}:${frame.h}:flags=lanczos:force_original_aspect_ratio=increase,crop=${frame.w}:${frame.h},fps=${fps},format=yuv420p[v]`;
}

/** Words that slam in: a bold headline over a dark gradient, scaling up with a slight overshoot and fading in. */
export function textSceneFilter(text: string, frame: { w: number; h: number }, seconds: number): { filter: string; textFile: string } {
  const lines = balancedLines(text);
  const base = Math.round(frame.h / (lines.length > 2 ? 9 : 8));
  const size = `${base}*min(1,0.55+0.45*min(t/0.45,1))*(1+0.06*sin(min(t/0.45,1)*3.14159))`;
  const bg = `format=rgb24,geq=r='20+90*Y/${frame.h}':g='14+30*Y/${frame.h}':b='60+110*Y/${frame.h}'`;
  const filter = `${bg},drawtext=fontfile=font.ttf:textfile=headline.txt:fontcolor=white:fontsize='${size}':line_spacing=${Math.round(base * 0.12)}:borderw=${Math.round(base / 14)}:bordercolor=0x120a2a:x=(w-text_w)/2:y=(h-text_h)/2-${Math.round(frame.h * 0.07)}:alpha='min(1,t/0.25)',format=yuv420p`;
  void seconds;
  return { filter, textFile: lines.join('\n') };
}

export function describeKind(k: SceneKind): string {
  return { website: 'a live website (guarded capture, camera zoom with spotlight)', screenshot: 'a picture file with a camera move', clip: 'existing footage', text: 'animated words', illustration: 'an illustration', generated_video: 'a generated clip (GPU)' }[k];
}

export function fileLabel(file: string): string { return path.basename(file); }
