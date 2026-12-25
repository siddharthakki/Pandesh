/**
 * Build 260 "Jarvis voice": spoken or typed commands that change how Pandesh runs, decided by fixed patterns on the
 * host, never by a model guess.
 *
 *   "switch to your local brain" / "switch to Qwen" / "switch to Gemma 12B"  -> the chat model (like the model menu)
 *   "switch your voice to <name>" / "use the <name> voice"                  -> Voice Studio with that voice
 *   "use your normal voice"                                                 -> back to Piper
 *   "turn on Jarvis mode" / "turn off Jarvis mode"                          -> the butler persona
 *
 *   "what skills have you learned" / "save this as a skill" / "use the skill X" / "forget the skill X" -> skillCommands.ts (a typed table)
 *
 * A message only counts when the whole message is the command (after a wake word or "please"), so "switch to dark
 * mode in VS Code" or "can you use a deeper voice in the video" are never taken as one.
 */

import { parseSkillCommand, type SkillCommand } from './skillCommands';
import { modelQueryTokens } from '../../../../core/shared/modelQueryTokens';
export { modelQueryTokens };

export type JarvisCommand =
  | { kind: 'skill'; command: SkillCommand }
  | { kind: 'switch_model'; target: 'local' }
  | { kind: 'switch_model'; target: 'named'; query: string }
  | { kind: 'switch_voice'; voice: string }
  /** "which model are you using" / "model status": spoken from the model selection service. */
  | { kind: 'model_status' }
  /** "switch back" / "previous model". */
  | { kind: 'model_restore' }
  /** "how much memory is free": GPU and RAM, spoken. */
  | { kind: 'resource_status' }
  /** The answer to "Do you mean A or B?" (set by the host while a question is pending, never parsed from text). */
  | { kind: 'model_answer'; text: string }
  | { kind: 'normal_voice' }
  | { kind: 'persona'; on: boolean }
  /** Build 291: "restart Voice Studio" (also "start Voice Studio", "voice studio isn't working, restart it"). */
  | { kind: 'restart_voice_studio'; restart: boolean };

/** Model families a bare "switch to X" may name; anything else needs "model" or "brain" in the sentence. */
const MODEL_FAMILIES = ['strata', 'ollama', 'qwen', 'gemma', 'llama', 'mistral', 'phi', 'deepseek', 'gpt-oss', 'glm', 'granite', 'nemotron', 'olmo', 'smollm', 'hermes', 'muse', 'grok', 'kimi', 'minimax'];

const NORMAL_VOICE = /^(?:normal|default|usual|regular|old|own|standard|original|piper)$/;

/** Lowercase, drop a leading wake word / "please" and trailing punctuation. */
export function normalizeCommandText(text: string): string {
  let s = text.trim().toLowerCase().replace(/[“”"]/g, '').replace(/\s+/g, ' ');
  s = s.replace(/[.!?,;:]+$/g, '').trim();
  // Typed on a phone: "Switch thr model to muse glimmer" was explained instead of done (20 Dec 2026).
  s = s.replace(/\b(?:thr|teh|hte|tge|rhe|tje|thw)\b/g, 'the').replace(/\b(?:modle|mdoel|modell|modal|moddel|nodel)\b/g, 'model').replace(/^(?:swich|swtich|siwtch|switvh|swithc)\b/, 'switch');
  for (let i = 0; i < 3; i += 1) {
    const before = s;
    // "Jarvis, switch to Qwen" drops the name; "Jarvis mode on" keeps it.
    s = s.replace(/^(?:hey |ok |okay )?(?:jarvis|pandesh)[,:]?\s+(?!(?:mode|persona)\b)/, '')
      .replace(/^(?:please|now|right|ok|okay|alright)[,]?\s+/, '')
      .replace(/^(?:can|could|would|will) you(?: please)?\s+/, '')
      .replace(/\s+please$/, '')
      .replace(/[.!?,;:]+$/g, '')
      .trim();
    if (s === before) break;
  }
  return s;
}

function parseVoiceName(raw: string): JarvisCommand | null {
  const name = raw.replace(/^(?:the|a|an|your)\s+/, '').replace(/\s+voice$/, '').trim();
  if (!name || name.split(' ').length > 4) return null;
  if (NORMAL_VOICE.test(name)) return { kind: 'normal_voice' };
  return { kind: 'switch_voice', voice: name };
}

export function parseJarvisCommand(text: string): JarvisCommand | null {
  if (text.length > 120) return null;
  const s = normalizeCommandText(text);
  if (!s) return null;

  // Skills: a small typed table (skillCommands.ts).
  const skill = parseSkillCommand(s);
  if (skill) return { kind: 'skill', command: skill };

  // Persona.
  if (/^(?:turn on|enable|activate|start|switch on) (?:the )?(?:jarvis|butler)(?: mode| persona| personality)?$/.test(s)
    || /^(?:jarvis|butler) (?:mode|persona) on$/.test(s)
    || /^(?:be|act like|talk like) (?:jarvis|a butler|my butler)(?: again)?$/.test(s)) {
    return { kind: 'persona', on: true };
  }
  if (/^(?:turn off|disable|deactivate|stop|switch off) (?:the )?(?:jarvis|butler)(?: mode| persona| personality)?$/.test(s)
    || /^(?:jarvis|butler) (?:mode|persona) off$/.test(s)
    || /^stop (?:being|acting like|talking like) (?:jarvis|a butler)$/.test(s)
    || /^(?:use|go back to|back to) (?:your )?normal (?:personality|persona|manner)$/.test(s)) {
    return { kind: 'persona', on: false };
  }

  // Voice Studio service.
  if (/^(?:restart|reboot|reload|relaunch) (?:the )?voice ?studio(?: again| now)?$/.test(s)) return { kind: 'restart_voice_studio', restart: true };
  if (/^(?:start|launch|open|run|turn on) (?:up )?(?:the )?voice ?studio(?: again| now)?$/.test(s)) return { kind: 'restart_voice_studio', restart: false };

  // Voice.
  if (/^(?:(?:use|go back to|switch back to|change back to|back to) (?:your |the )?(?:normal|default|usual|regular|old|own|standard|original) voice|normal voice)(?: again)?$/.test(s)) {
    return { kind: 'normal_voice' };
  }
  let m = /^(?:switch|change|set|swap) (?:your |the )?voice (?:to|over to) (.+)$/.exec(s);
  if (m) return parseVoiceName(m[1]);
  m = /^(?:use|speak with|talk with|speak in|talk in) (?:the |your )?(.+?) voice$/.exec(s);
  if (m) return parseVoiceName(m[1]);

  // Model: status and switch back (before the named switch: "switch back to the previous model" is not a model called previous).
  if (/^(?:(?:which|what) (?:model|brain) (?:are you|is) (?:using|running|on|active|selected|loaded)(?: now| right now| at the moment)?|(?:what(?:'s| is)) your (?:model|brain)(?: now| right now)?|model status|(?:which|what) model(?: is this)?)$/.test(s)) return { kind: 'model_status' };
  if (/^(?:how much (?:memory|ram|vram|gpu memory|graphics memory) (?:is|do you have|have you got)(?: left| free| available)?(?: free| left| available)?|how much (?:memory|ram|vram) (?:is )?(?:free|left|available)|(?:what(?:'s| is)) (?:the )?(?:gpu|memory|ram|vram)(?: status| usage| free)?|gpu status|memory status)$/.test(s)) return { kind: 'resource_status' };
  if (/^(?:switch|go|change|swap) back$/.test(s)
    || /^(?:switch|go|change|swap) back to (?:the |your )?(?:previous|last|earlier|former|old)(?: one| model| brain)?$/.test(s)
    || /^(?:use|restore) (?:the |your )?(?:previous|last|earlier|former) (?:one|model|brain)$/.test(s)
    || /^(?:previous|last) model$/.test(s)) return { kind: 'model_restore' };

  // Model.
  m = /^(?:switch|change|swap|set) (?:your |the )?(?:brain|model|mind) (?:to|over to) (.+)$/.exec(s);
  let explicitModel = Boolean(m);
  if (!m) m = /^(?:switch|change|swap|go|move)(?: over| back)? to (.+)$/.exec(s);
  if (!m) { m = /^(?:use|select|pick|load) (?:the )?model (.+)$/.exec(s); explicitModel = Boolean(m); }
  if (!m) m = /^(?:wechs(?:el|le|ele)|schalte?)(?: das model| dein model)? (?:zu|auf) (.+?)(?: um)?$/.exec(s);
  if (!m) m = /^use (.+?) (?:as your |for your )?(?:brain|model)$/.exec(s);
  if (!m) return null;
  let target = m[1].replace(/^(?:the|your)\s+/, '').trim();
  if (/^local (?:brain|model|mind|ai)$|^(?:this pc|the pc|offline)(?: brain| model)?$|^auto(?:matic)?(?: model)?$/.test(target)) {
    return { kind: 'switch_model', target: 'local' };
  }
  const saidModel = /\s(?:brain|model)$/.test(target);
  target = target.replace(/\s+(?:brain|model)$/, '').trim();
  const family = MODEL_FAMILIES.some((f) => target.startsWith(f));
  if (!target || (!family && !explicitModel && !saidModel)) return null;
  if (target.split(' ').length > 5) return null;
  return { kind: 'switch_model', target: 'named', query: target };
}

/**
 * The installed model a spoken name means, or null. Every token must appear in the model name
 * ("gemma 12b" matches "gemma4:12b"); among several matches the shortest name wins (the plain variant).
 */
export function resolveModelQuery(query: string, installed: readonly string[]): string | null {
  const tokens = modelQueryTokens(query);
  if (tokens.length === 0) return null;
  const matches = installed.filter((name) => {
    const n = name.toLowerCase();
    return tokens.every((t) => n.includes(t));
  });
  if (matches.length === 0) return null;
  return [...matches].sort((a, b) => a.length - b.length || a.localeCompare(b))[0];
}

/** The Voice Studio voice a spoken name means: exact (case-insensitive), then the only name that starts with it. */
export function resolveVoiceName(spoken: string, voices: readonly string[]): string | null {
  const want = spoken.trim().toLowerCase();
  const exact = voices.find((v) => v.toLowerCase() === want);
  if (exact) return exact;
  const starts = voices.filter((v) => v.toLowerCase().startsWith(want));
  if (starts.length === 1) return starts[0];
  const contains = voices.filter((v) => v.toLowerCase().includes(want));
  return contains.length === 1 ? contains[0] : null;
}

/** The confirmation, in the active persona's words. Facts (model and voice names) are always exact. */
export function jarvisReply(persona: 'standard' | 'butler', plain: string, butler: string): string {
  return persona === 'butler' ? butler : plain;
}
