/**
 * Which local model a Bot works with. A Bot nobody gave a model of its own follows the model set in Pandesh, read when
 * it starts to work: a Bot created in November kept gemma4:12b for good, so every morning it put a second model on the
 * card next to the one Pandesh works with (seen 24 December 2026: six minutes for one report).
 * A cloud choice is never followed: then the Bot stays with what its profile has.
 */
import type { CoreDatabase } from '../../db/connection';
import { getActiveEngineConfig, parseLocalModelRef, readEngineConfig } from '../inference/engineRegistry';
import { DEFAULT_BOT_MODEL } from './hermesBotRuntime';

export interface BotModelTarget { model: string; baseUrl: string; ref: string }

/** null: keep the model of the profile. A Bot whose record names another model than the default was given it on purpose. */
export function botModelTarget(db: CoreDatabase, botModel: string, dataDir?: string): BotModelTarget | null {
  if (botModel !== DEFAULT_BOT_MODEL) return null;
  let ref: string | null = null;
  try { ref = db.get<{ ref: string }>("SELECT ref FROM model_selection WHERE scope = 'default' AND scopeId = ''")?.ref ?? null; } catch { return null; }
  if (!ref || ref.includes('::')) return null;
  const { engine, model } = parseLocalModelRef(ref);
  if (/[\s'"#]/.test(model)) return null;   // it goes into a config file as one plain word
  const active = getActiveEngineConfig().entries;
  const entry = (active.length ? active : readEngineConfig({ dataDir }).entries).find((e) => e.id === engine);
  return entry ? { model, baseUrl: `${entry.baseUrl}/v1`, ref } : null;
}
