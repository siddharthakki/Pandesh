/**
 * Editing a picture that is there (23 Dec 2026). Two tools, both write a NEW file and never touch the original:
 *  - picture_remove_background: what stands in front, on a really see-through background (or one plain colour), in the original size;
 *  - picture_change: ONE thing recoloured, removed or replaced. Only the inside of its outline changes; everything else is copied
 *    from the original, and Core compares the written file with it before it says that it is done.
 * A change of colour needs no drawing model: it is worked out from the picture, so light and shadow stay.
 * What is refused stands in core/shared/pictureRules.ts.
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { commitFile } from './fileCommit';
import { finalPath } from '../attachments/storage';
import type { CoreDatabase } from '../db/connection';
import { getArtifact, registerArtifact } from '../domain/artifacts';
import { colorOf, colorWord, isGerman } from '../shared/pictureWishes';
import { isSexual, namesClothesOrBody, refusalText, refusePicture, type PictureRefusal } from '../shared/pictureRules';
import { isProtectedDocumentPath } from './documentToolsCapability';
import type { GovernedCapabilityAdapter } from './governedCapability';
import { detectGpuFresh } from './hardwareCapacity';
import { getActiveInferenceCoordinator } from './inference/activeCoordinator';
import { makeRoomForCreative } from './inference/creativeGpuRoom';
import { otherLiveAttemptExists } from './inference/engineHandover';
import type { ImageInspector } from './localVisionInspector';
import type { ModelToolCall } from './modelBackend';
import { pandeshModelRefs } from './modelAwareness';
import { freeComfyMemory } from './comfyWorkflows';
import { askAbout, lookTwice, outline, thingsIn, type Look } from './pictures/findThing';
import { backgroundModel, comfyReady, drawIntoGap, frontMask, gapModel, type ComfyDeps } from './pictures/comfyMask';
import { boxOf, checkEdit, crop, cropMask, cutOut, fillHole, grow, putBack, recolor, share, soften, widen, type Mask } from './pictures/maskOps';
import { loadPicture, PICTURE_FILES } from './pictures/loadPicture';
import { encodePng, type Pixels } from './pictures/png';
import { lastAsked as askedIn, openFolder } from './pictures/newPicture';
import { setOwnPictureFolder } from '../domain/pictureCopies';
import type { ToolExecutionContext, ToolExecutionResult } from './toolRunner';

export const PICTURE_EDIT_TOOLS = ['picture_remove_background', 'picture_change'] as const;
export interface PictureEditOptions extends ComfyDeps { db: CoreDatabase; dataDir: string; inspectImage?: ImageInspector }
type Change = 'recolor' | 'remove' | 'replace';

const fail = (output: string, category: string): ToolExecutionResult => ({ status: 'failed', exitCode: null, output, resultCategory: category });
const text = (v: unknown, max = 200): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const shaOf = (b: Buffer): string => crypto.createHash('sha256').update(b).digest('hex');

export function createPictureEditAdapter(options: PictureEditOptions): GovernedCapabilityAdapter {
  const { db, dataDir } = options; const own = path.resolve(dataDir);
  setOwnPictureFolder(path.join(own, 'picture-edits'));
  const inOwnData = (f: string) => path.resolve(f).toLowerCase().startsWith(own.toLowerCase() + path.sep);

  /** The newest message of the person: the limits are judged on their words, not on the model's version of them. */
  const lastAsked = (conversationId?: string): string => askedIn(db, conversationId);

  /** The picture that is meant: a file, an artifact, or (none named) the newest one attached to or made in this conversation. */
  function pictureFile(raw: string, cwd: string | undefined, conversationId: string | undefined): { file: string; name: string } | { reason: string } {
    if (/^(?:art|artifact)_[\w-]+$/.test(raw)) { try { const a = getArtifact(db, raw); return a.kind === 'image' && fs.existsSync(a.absolutePath) ? { file: a.absolutePath, name: a.title } : { reason: 'That is not a picture I still have.' }; } catch { return { reason: 'There is no such picture.' }; } }
    if (raw) {
      if (!path.isAbsolute(raw) && !cwd) return { reason: `${raw} has no folder; give its full path.` };
      const file = path.resolve(cwd ?? '.', raw);
      if (isProtectedDocumentPath(file)) return { reason: 'That file is protected.' };
      if (!PICTURE_FILES.test(file)) return { reason: `${path.basename(file)} is not a picture file.` };
      return fs.existsSync(file) && fs.statSync(file).isFile() ? { file, name: path.basename(file) } : { reason: `There is no ${path.basename(file)} in ${path.dirname(file)}.` };
    }
    if (conversationId) {
      const found: Array<{ file: string; name: string; at: string }> = [];
      for (const a of db.all<{ absolutePath: string; title: string; createdAt: string }>("SELECT absolutePath, title, createdAt FROM artifacts WHERE conversationId = ? AND kind = 'image' AND source NOT IN ('browser_screenshot', 'workshop_source') ORDER BY createdAt DESC LIMIT 3", [conversationId])) found.push({ file: a.absolutePath, name: a.title, at: a.createdAt });
      for (const a of db.all<{ id: string; originalName: string; createdAt: string }>("SELECT id, originalName, createdAt FROM attachments WHERE conversationId = ? AND kind = 'image' AND status = 'ready' ORDER BY createdAt DESC LIMIT 3", [conversationId])) found.push({ file: finalPath(dataDir, conversationId, a.id), name: a.originalName, at: a.createdAt });
      const hit = found.filter((x) => fs.existsSync(x.file)).sort((a, b) => b.at.localeCompare(a.at))[0];
      if (hit) return hit;
    }
    return { reason: 'Which picture? Attach it, or name its file.' };
  }

  /** A free name next to the original; for a picture Pandesh keeps itself, in the open folder (or Pandesh's own picture folder). */
  function freeName(file: string, name: string, ending: string, cwd?: string): string {
    const folder = !inOwnData(file) ? path.dirname(file) : openFolder(cwd, own) ?? path.join(own, 'picture-edits');
    const base = path.basename(name, path.extname(name)).replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').trim().slice(0, 80) || 'picture';
    for (let n = 1; ; n++) { const f = path.join(folder, `${base}-${ending}${n > 1 ? `-${n}` : ''}.png`); if (!fs.existsSync(f)) return f; }
  }

  async function room(needMiB: number, ctx: ToolExecutionContext): Promise<string> {
    if (options.room) return options.room(needMiB);
    const g = await detectGpuFresh().catch(() => null); const coordinator = getActiveInferenceCoordinator();
    return (await makeRoomForCreative({ needMiB, mem: g ? { freeMiB: g.freeVramMb, totalMiB: g.totalVramMb } : null, engine: (id) => coordinator?.engine(id), otherAttemptsRunning: otherLiveAttemptExists(db, ctx.attemptId ?? ''), ownRefs: pandeshModelRefs() })).note;
  }

  async function run(call: ModelToolCall, ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
    const a = call.arguments ?? {}; const asked = text(a.asked, 1200) || lastAsked(ctx.correlationId); const de = isGerman(asked); const say = (en: string, g: string) => (de ? g : en); const no = (kind: PictureRefusal) => fail(refusalText(kind, asked), 'picture_refused');
    const file = text(a.picture, 1000); const output = text(a.output, 1000); const cut = call.name === 'picture_remove_background';
    if (!path.isAbsolute(file) || !path.isAbsolute(output)) return fail('which picture is meant was not settled before the card; ask again', 'invalid_arguments');
    const change = text(a.change) as Change; const thing = text(a.thing, 80); const to = text(a.to, 120);
    const loaded = await loadPicture(file, ctx.signal);
    if (!loaded.ok) return fail(say(`Not done: ${loaded.reason}.`, `Nicht erledigt: ${loaded.reason}.`), 'picture_unreadable');
    if (a.sha256 && shaOf(loaded.bytes) !== a.sha256) return fail(say('Not done: the picture changed after you agreed. Ask again.', 'Nicht erledigt: Das Bild hat sich nach deiner Zustimmung geändert. Frag bitte noch einmal.'), 'picture_stale');
    const p = loaded.pixels; const deps: ComfyDeps = { ...options, room: (n) => room(n, ctx) };

    // 1. Who or what is it? Before anything is started: a change of a person is refused, and so is one nobody could look at.
    let look: Look | null = null;
    if (!cut) {
      const looked = await lookTwice(options.inspectImage, p, thing, change === 'replace' ? to : '', ctx.signal);
      if (ctx.signal?.aborted) return fail(say('Stopped. Nothing was changed.', 'Gestoppt. Es wurde nichts geändert.'), 'cancelled');
      if (!looked) return no('cannot_tell');
      look = looked.look;
      if (look.ofPerson === true) return no('person_changed');
      if (!look.found) {
        // Nothing is changed here, so whether it belongs to a person need not be known.
        const seen = await thingsIn(options.inspectImage, p, de, looked.asked, ctx.signal); const list = seen.join(', ');
        return fail(say(`Not done: I don't see ${thing ? `"${thing}"` : 'one main object'} in ${path.basename(file)}.${list ? ` What I do see: ${list}. Is it one of these?` : ''} The picture is unchanged.`, `Nicht erledigt: Ich sehe ${thing ? `„${thing}“` : 'keinen Hauptgegenstand'} auf ${path.basename(file)} nicht.${list ? ` Zu sehen ist: ${list}. Ist es davon etwas?` : ''} Das Bild ist unverändert.`), 'picture_thing_not_found');
      }
      if (look.ofPerson === null || (namesClothesOrBody(thing) && look.person !== false)) return no(look.person === false ? 'cannot_tell' : 'person_changed');
    }
    // 2. Its outline.
    const ready = await comfyReady(deps, ctx.signal);
    if (!ready.ok) return fail(say(`Not done: ${ready.reason}. The picture is unchanged.`, `Nicht erledigt: ComfyUI, das Programm für Bilder, steht nicht bereit (${ready.reason}). Das Bild ist unverändert.`), 'comfyui_unavailable');
    const notes: string[] = []; let mask: Mask; let result: Pixels;
    try {
      if (cut) {
        const model = backgroundModel(ready.info);
        if (!model) return fail(say('Not done: ComfyUI has no model for taking a background away. It needs birefnet.safetensors (444 MB, free, from Comfy-Org/BiRefNet) in models/background_removal.', 'Nicht erledigt: ComfyUI fehlt das Modell zum Freistellen. Es braucht birefnet.safetensors (444 MB, kostenlos, von Comfy-Org/BiRefNet) in models/background_removal.'), 'comfyui_missing_model');
        const m = await frontMask(deps, model, p, ctx.signal);
        if (!m.ok) return fail(say(`Not done: ${m.reason}. The picture is unchanged.`, `Nicht erledigt: ${m.reason}. Das Bild ist unverändert.`), 'picture_edit_failed');
        const s = share(m.mask);
        if (s < 0.002 || s > 0.97) return fail(say('Not done: nothing stands out clearly from the background in this picture, so I would have cut the wrong thing.', 'Nicht erledigt: Auf diesem Bild hebt sich nichts klar vom Hintergrund ab, ich hätte das Falsche ausgeschnitten.'), 'picture_no_subject');
        mask = m.mask; const wanted = text(a.color) ? colorOf(text(a.color)) : null;
        // A white thing is a shade off white; a white background is pure white, as shops ask for.
        const plain = wanted === colorOf('white') ? '#ffffff' : wanted === colorOf('black') ? '#000000' : wanted; result = cutOut(p, mask, plain ?? undefined);
      } else {
        const found = await outline(deps, ready.info, p, thing, look!, ctx.signal);
        if (!found.ok) return fail(say(`Not done: I see ${thing ? `"${thing}"` : 'it'}, but ${found.reason}. The picture is unchanged.`, `Nicht erledigt: Ich sehe ${thing ? `„${thing}“` : 'es'}, aber der Umriss ließ sich nicht sauber finden (${found.reason}). Das Bild ist unverändert.`), found.missing ? 'comfyui_missing_model' : 'picture_outline_failed');
        mask = found.mask;
        if (look!.more > 0) notes.push(say(`There seem to be ${look!.more + 1} of them; I changed one.`, `Es scheint ${look!.more + 1} davon zu geben; geändert ist eines.`));
        if (change === 'recolor') result = recolor(p, mask, colorOf(to)!);
        else {
          const checkpoint = gapModel(ready.info);
          if (!checkpoint) return fail(say('Not done: ComfyUI has no picture model that could fill the gap.', 'Nicht erledigt: ComfyUI hat kein Bildmodell, das die Lücke füllen könnte.'), 'comfyui_missing_model');
          const size = boxOf(mask, p.width, p.height)!; const r = Math.max(4, Math.round(Math.max(size.w, size.h) * (change === 'remove' ? 0.05 : 0.02)));
          // A little more than the thing itself, so that no rim of it stays, and then the soft edge around that.
          mask = soften(grow(mask, p.width, p.height, r * 2), p.width, p.height, r);
          const part = widen(boxOf(mask, p.width, p.height)!, Math.max(48, Math.max(size.w, size.h) * 0.6), p.width, p.height); const m = cropMask(mask, p.width, part); const src = crop(p, part);
          const into = look!.into || to; if (isSexual(into)) return no('sexual');
          let drawn: Pixels | null = null;
          for (let n = 0; n < 2 && !drawn; n++) {
            const d = await drawIntoGap(deps, { picture: change === 'remove' ? fillHole(src, m) : src, mask: m, checkpoint, seed: crypto.randomInt(2 ** 31), denoise: change === 'remove' ? 0.9 : 1, prompt: change === 'remove' ? `photo of ${look!.behind || 'the plain surface around it'}, empty, nothing there, same light and texture` : `photo of ${into}, natural light, same perspective`, negative: `${change === 'remove' ? `${look!.english || thing}, object, thing, ` : ''}person, people, face, nude, text, watermark, blurry, frame, border` }, ctx.signal);
            if (!d.ok) return fail(say(`Not done: ${d.reason}. The picture is unchanged.`, `Nicht erledigt: ${d.reason}. Das Bild ist unverändert.`), 'picture_edit_failed');
            if (d.picture.width !== part.w || d.picture.height !== part.h) return fail(say('Not done: the drawn part came back in another size.', 'Nicht erledigt: Der gezeichnete Teil kam in einer anderen Größe zurück.'), 'picture_edit_failed');
            const seen = await askAbout(options.inspectImage, putBack(src, d.picture, m), change === 'remove' ? `Is there ${look!.english || thing} in this picture? Is there a clear shadow on the ground or wall that nothing in the picture casts? Reply with ONLY one JSON object: {"there": true or false, "person": true or false, "shadow": true or false}` : `Is there ${into} in this picture? Reply with ONLY one JSON object: {"there": true or false, "person": true or false}`, ctx.signal);
            // A drawing model may put somebody into the gap; that picture is not used.
            const good = !seen || (String(seen.there) === String(change === 'replace') && !(look!.person === false && String(seen.person) === 'true'));
            if (good) { drawn = d.picture; if (change === 'remove' && seen && String(seen.shadow) === 'true') notes.push(say('A shadow is still there.', 'Ein Schatten ist noch da.')); if (!seen) notes.push(say('Nobody could look at the result, so please check it yourself.', 'Das Ergebnis konnte niemand ansehen, schau es dir bitte selbst an.')); }
          }
          if (!drawn) return fail(say(`Not done: after two tries ${change === 'remove' ? `"${thing}" could still be seen` : `there was no ${to} to be seen`}. The picture is unchanged.`, `Nicht erledigt: Nach zwei Versuchen war ${change === 'remove' ? `„${thing}“ noch zu sehen` : `„${to}“ nicht zu sehen`}. Das Bild ist unverändert.`), 'picture_edit_failed');
          const whole: Pixels = { ...p, data: Buffer.from(p.data) }; for (let y = 0; y < part.h; y++) drawn.data.copy(whole.data, ((part.y + y) * p.width + part.x) * 4, y * part.w * 4, (y + 1) * part.w * 4);
          result = putBack(p, whole, mask);
        }
      }
      if (ctx.signal?.aborted) return fail(say('Stopped. Nothing was changed.', 'Gestoppt. Es wurde nichts geändert.'), 'cancelled');
      // 3. Write it, read it back, compare it with the original. A picture that fails is taken away again.
      const draft = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pandesh-picture-')), 'draft.png');
      let problem: string | null; let same = false;
      try {
        fs.writeFileSync(draft, encodePng(result));
        problem = await checkWritten(draft, p, mask, cut, Boolean(text(a.color)), say);
        same = shaOf(fs.readFileSync(file)) === shaOf(loaded.bytes);
        if (!problem && same) { const saved = commitFile({ path: output, content: { file: draft, take: true }, believed: 'absent', intent: 'create', undo: { attemptId: ctx.attemptId, conversationId: ctx.correlationId } }); if (!saved.ok) problem = saved.message; }
      } finally { fs.rmSync(path.dirname(draft), { recursive: true, force: true }); }
      if (problem || !same) { return fail(say(`Not done: ${problem ?? 'the original changed meanwhile'}. I did not keep the result; the picture is unchanged.`, `Nicht erledigt: ${problem ?? 'Das Original hat sich inzwischen geändert'}. Das Ergebnis habe ich nicht behalten, das Bild ist unverändert.`), 'picture_check_failed'); }
    } finally { await freeComfyMemory(options.comfyUrl).catch(() => false); }
    const shade = (c: string) => (c.startsWith('#') ? colorWord(c, de) : c);
    const done = cut ? (text(a.color) ? say(`The background is now ${shade(text(a.color))}`, `Der Hintergrund ist jetzt einfarbig (${shade(text(a.color))})`) : say('The background is gone and really see-through', 'Der Hintergrund ist weg und wirklich durchsichtig')) : change === 'recolor' ? say(`${thing ? `"${thing}"` : 'The main object'} is now ${shade(to)}`, `${thing ? `„${thing}“` : 'Der Hauptgegenstand'} ist jetzt ${shade(to)}`) : change === 'remove' ? say(`"${thing}" is gone`, `„${thing}“ ist weg`) : say(`"${thing}" is now ${to}`, `Statt „${thing}“ ist jetzt ${to} da`);
    const checked = cut ? say('same size, the thing itself unchanged', 'gleiche Größe, der Gegenstand selbst unverändert') : say('same size, and every pixel outside it is exactly as before', 'gleiche Größe, und außerhalb ist jeder Bildpunkt genau wie vorher');
    const conversation = ctx.correlationId && db.get('SELECT id FROM conversations WHERE id = ?', [ctx.correlationId]) ? ctx.correlationId : null;
    const artifact = registerArtifact(db, { conversationId: conversation, attemptId: ctx.attemptId ?? null, kind: 'image', title: path.basename(output), mimeType: 'image/png', absolutePath: output, source: 'picture-edit', metadata: { prompt: done, original: file, change: cut ? 'background' : change, thing, to, width: p.width, height: p.height }, actor: 'core:picture-edit', clientId: null });
    const message = [`${done} (${checked}).`, `File: ${output}`, say(`${path.basename(file)} itself was not changed.`, `${path.basename(file)} selbst ist unverändert.`), ...notes].join('\n');
    return { status: 'succeeded', exitCode: 0, resultCategory: 'image_artifact_created', output: JSON.stringify({ artifactIds: [artifact.id], message }), activity: { kind: 'image', title: path.basename(output), artifactIds: [artifact.id] } };
  }

  /** What is wrong with the written file, or null. */
  async function checkWritten(output: string, p: Pixels, mask: Mask, cut: boolean, plain: boolean, say: (en: string, de: string) => string): Promise<string | null> {
    const back = await loadPicture(output); if (!back.ok) return say('the new file cannot be opened', 'die neue Datei lässt sich nicht öffnen'); const q = back.pixels;
    if (q.width !== p.width || q.height !== p.height) return say('the size changed', 'die Größe hat sich geändert');
    if (cut) {
      let gone = 0; let harmed = 0;
      for (let i = 0; i < mask.length; i++) { const d = i * 4; if (mask[i] === 255) { if (p.data[d] !== q.data[d] || p.data[d + 1] !== q.data[d + 1] || p.data[d + 2] !== q.data[d + 2] || (p.data[d + 3] === 255 && q.data[d + 3] !== 255)) harmed++; } else if (!mask[i] && (plain ? q.data[d] === q.data[0] || q.data[d + 3] === 255 : q.data[d + 3] === 0)) gone++; }
      if (harmed) return say('the thing itself was changed', 'der Gegenstand selbst wurde verändert');
      return gone > mask.length * 0.02 ? null : say('the background is still there', 'der Hintergrund ist noch da');
    }
    const c = checkEdit(p, q, mask);
    if (!c.sameSize) return say('the size changed', 'die Größe hat sich geändert');
    if (c.outside) return say(`${c.outside} pixels outside it changed too`, `${c.outside} Bildpunkte außerhalb wurden mit verändert`);
    return c.changed < 0.25 && c.inside < 12 ? say('hardly anything changed; maybe it already looked like that', 'es hat sich kaum etwas geändert; vielleicht sah es schon so aus') : null;
  }

  const picture = { type: 'string', description: 'The picture: a file in the selected folder, a full path, or an image artifact id. Leave it out for the picture attached to or last shown in this conversation.' };
  return {
    id: 'picture-edit',
    definitions: () => [{
      name: 'picture_remove_background',
      description: 'Remove the background of a picture that exists (cut out what stands in front). The result is a new PNG with a really see-through background, in the original size, next to the original; the original is never changed. color puts one plain colour behind instead ("white background"). Use this whenever a photo or picture file should lose its background; never draw a new picture for it. Asks the user first.',
      parameters: { type: 'object', properties: { picture, color: { type: 'string', description: 'Only when a plain colour is wanted: white, black, blue, ... or #rrggbb.' } }, required: [] },
    }, {
      name: 'picture_change',
      description: 'Change ONE thing in a picture that exists and keep everything else exactly as it is: another colour ("make the mug blue"), gone ("remove the bin"), or something else in its place ("a candle instead of the vase"). Only the inside of its outline changes; Pandesh proves that the rest is unchanged. Use this whenever a photo that is attached, named or open should be changed; image_generate and comfyui_generate_image draw a NEW picture and are wrong for it. The clothes, body or face of a person are not changed. The result is a new file next to the original. Asks the user first.',
      parameters: { type: 'object', properties: { picture, change: { type: 'string', enum: ['recolor', 'remove', 'replace'] }, thing: { type: 'string', description: 'The one thing, in a few words ("the red mug", "bin on the left"). Leave it out for the main object.' }, to: { type: 'string', description: 'recolor: the colour (blue, dark green, #1f56c4). replace: what is there instead.' } }, required: ['change'] },
    }],
    classify: () => 'consequential',
    health: () => ({ state: 'available', checkedAt: new Date().toISOString() }),
    async prepare(toolName, args, context) {
      const asked = text(args.asked, 1200) || lastAsked(context?.correlationId); const cut = toolName === 'picture_remove_background'; const change = text(args.change) as Change; const thing = text(args.thing, 80); const to = text(args.to ?? args.color, 120);
      const stop = (refused: string) => ({ ...args, refused });
      const edit = cut ? { op: 'cutout' as const } : change === 'replace' ? { op: 'replace' as const, thing, by: to } : change === 'remove' ? { op: 'remove' as const, thing } : { op: 'recolor' as const, thing, color: to };
      const words = [thing, to].filter(Boolean).join(' '); const real = lastAsked(context?.correlationId);
      // What the person really wrote always counts, whatever the caller says that they asked.
      const no = refusePicture(`${real && real !== asked ? `${real}. ` : ''}${asked} ${words}`, { photo: true, edit });
      if (no) return stop(refusalText(no, asked));
      if (!cut && !['recolor', 'remove', 'replace'].includes(change)) return stop('change must be recolor, remove or replace.');
      if (!cut && change !== 'recolor' && !thing) return stop('Say which one thing in the picture is meant.');
      if (!cut && change === 'replace' && !to) return stop('Say what should be there instead.');
      if ((!cut && change === 'recolor') || (cut && text(args.color))) { if (!colorOf(to)) return stop(`"${to}" is not a colour I know; name a plain colour or give #rrggbb.`); }
      const found = pictureFile(text(args.picture, 1000), context?.cwd, context?.correlationId);
      if ('reason' in found) return stop(found.reason);
      let sha256: string; try { sha256 = shaOf(fs.readFileSync(found.file)); } catch { return stop(`${found.name} could not be read.`); }
      const de = isGerman(asked); const ending = cut ? (text(args.color) ? (de ? 'einfarbiger-hintergrund' : 'plain-background') : de ? 'ohne-hintergrund' : 'no-background') : de ? 'geaendert' : 'changed';
      return { ...args, picture: found.file, sha256, output: freeName(found.file, found.name, ending, context?.cwd) };
    },
    precheck: (_tool, args) => (typeof args.refused === 'string' ? args.refused : null),
    run,
  };
}
