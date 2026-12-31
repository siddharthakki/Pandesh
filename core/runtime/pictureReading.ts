/**
 * The text of a picture, read by the model that runs the turn when it can see, with plain OCR beside it.
 *
 * A photo of a receipt (27 Dec 2026): Tesseract read "4,10" as "4,120" and the total "14,80" as "14,88", in every setting that was tried, and
 * the answer was wrong by cents. The local model read the same picture right three times out of three, in 2 to 6 s, without a second model.
 * So its reading is the text. Where OCR has other figures, that is said, because a model can also imagine what it cannot read. Without a
 * model that sees, OCR stays what it was; without OCR on the PC, the model alone is enough.
 */
import { getActiveEngineConfig, isNonOllamaLocalRef, parseLocalModelRef } from './inference/engineRegistry';
import { createLocalVisionInspector, isLoopbackUrl, type ImageInspector } from './localVisionInspector';
import { activeModel } from './modelAwareness';

export const isPicture = (file: string): boolean => /\.(?:png|jpe?g|webp|bmp|gif)$/i.test(file);

const COPY = 'Copy the text of this picture line by line, exactly as printed. Names, numbers, dates and amounts exactly, columns with spaces between them. Write [?] for what you cannot read. Nothing else, no explanation. Is there no text in it, answer only: NO TEXT';

/** Null when nothing here can see, or there is no text. */
export async function readWithEyes(look: ImageInspector, file: string, signal?: AbortSignal): Promise<string | null> {
  const seen = await look({ path: file, kind: 'document', onlyActive: true, question: COPY, maxTokens: 2_500, signal }).catch(() => null);
  if (!seen?.ok) return null;
  const text = seen.text.replace(/^```\w*\n|\n```$/g, '').trim();
  return !text || /^\W*no text\W*$/i.test(text) ? null : text;
}

/**
 * Eyes for work outside a chat (a letter photographed with the phone): only when the model of the last chat is in memory right now. A picture
 * that comes in is no reason to load a model of 20 GB; then OCR reads it, and it can be read again later.
 */
export async function eyesIfLoaded(deps: { active?: typeof activeModel; fetchFn?: typeof fetch; engineUrl?: (id: string) => string | null } = {}): Promise<ImageInspector | null> {
  const active = (deps.active ?? activeModel)();
  if (!active || active.kind !== 'local' || !isNonOllamaLocalRef(active.name)) return null;
  const { engine, model } = parseLocalModelRef(active.name);
  const base = (deps.engineUrl ?? ((id: string) => getActiveEngineConfig().entries.find((e) => e.id === id)?.baseUrl ?? null))(engine)?.replace(/\/+$/, '').replace(/\/v1$/, '');
  if (!base || !isLoopbackUrl(base)) return null;
  try {
    const r = await (deps.fetchFn ?? fetch)(`${base}/running`, { signal: AbortSignal.timeout(1_500) });
    const running = (await r.json()) as { running?: Array<{ model?: string; state?: string }> };
    return r.ok && running.running?.some((m) => m.model === model && m.state === 'ready') ? createLocalVisionInspector({ active: () => active, ...(deps.engineUrl ? { engineUrl: deps.engineUrl } : {}), ...(deps.fetchFn ? { fetchFn: deps.fetchFn } : {}), timeoutMs: 60_000 }) : null;
  } catch { return null; }
}

const figures = (t: string): string[] => [...new Set((t.match(/\d[\d.,:]*/g) ?? []).map((n) => n.replace(/[.,:]+$/, '')))];

/** What OCR read as other figures than the model: said, so that a doubtful amount is checked and not passed on. */
export function otherFigures(eyes: string, ocr: string): string[] {
  const seen = new Set(figures(eyes));
  return figures(ocr).filter((n) => !seen.has(n)).slice(0, 12);
}

export interface PictureText { engine: string; sections: Array<{ page: null; text: string }>; notes: string[] }

/** `good`: the second reading is PP-OCRv6, which is right about figures far more often than Tesseract. */
export function twoReadings(eyes: string, ocr: string | null, good = false): PictureText {
  const notes: string[] = []; const sections = [{ page: null, text: eyes }];
  const other = ocr ? otherFigures(eyes, ocr) : [];
  if (other.length) notes.push(good ? `a second reading (OCR) has figures the text below does not have: ${other.join('; ')}. Either can be right: where there are items and a total, take what adds up; if an amount stays in doubt, say so.` : `plain OCR read some figures differently (${other.join('; ')}); it is often wrong on photos. Go by the text below. Where it has items and a total, check that they add up; if an amount stays in doubt, say so.`);
  // A long page the model did not copy to its end.
  if (ocr && ocr.replace(/\s+/g, '').length > eyes.replace(/\s+/g, '').length * 1.5 + 200) { notes.push('OCR found more text than the first reading; it follows as a second section'); sections.push({ page: null, text: ocr }); }
  return { engine: ocr ? 'local model (looked at the picture), compared with OCR' : 'local model (looked at the picture)', sections, notes };
}
