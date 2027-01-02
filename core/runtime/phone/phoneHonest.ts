/**
 * An order for the phone is done on the phone, in this turn. Asked a second time to work something out in the phone's calculator, the model wrote its
 * earlier answer once more and touched nothing; the time before, the number it told as the phone's stood nowhere on the screen (2 January 2027).
 */
import { meansThePhone } from '../chatToolSelection';

export interface PhoneCall { tool: string; status: string; text: string }
export interface PhoneGap { /** For the model, once. */ ask: string; /** For the person, when that did not help. */ say: string }

const ORDERS = /(?<!\p{L})(?:open|start|launch|tap|press|type|enter|scroll|close|play|set|turn|switch|search|work\s+out|calculate|write|add|öffne|starte?|tippe?|drücke?|schreib\w*|such\w*|schlie(?:ß|ss)e?|spiele?|stell\w*|rechne?|berechne)(?!\p{L})/iu;
/** "What can you do on my phone", "can you open apps on my phone?": about it, and no order. */
const ASKS_ABOUT = /^\s*(?:what|which|how|why|who|when|where|is|are|do|does|did|was|were|welche\w*|was|wie|warum|wer|wann|wo)\b|\b(?:can|could|kannst|könntest)\s+(?:you|du)\b[^?]*\bapps\b/i;
export const ordersPhoneWork = (request: string): boolean => meansThePhone(request) && ORDERS.test(request) && !ASKS_ABOUT.test(request);

const bare = (s: string): string => s.replace(/[\s.,'’]/g, '');
/** Numbers of two digits and more, without the times of day and without what the person wrote. */
function tells(reply: string, request: string): string[] {
  const asked = new Set((request.match(/\d+/g) ?? []));
  return [...new Set((reply.replace(/\b\d{1,2}:\d{2}\b/g, ' ').match(/\d[\d.,'’ ]*\d/g) ?? []).map(bare))].filter((n) => !asked.has(n) && !/^(?:19|20)\d\d$/.test(n));
}

export function phoneGap(request: string, reply: string, calls: readonly PhoneCall[]): PhoneGap | null {
  if (!ordersPhoneWork(request)) return null;
  const phone = calls.filter((c) => /^phone_(?:act|look|send|reply)$/.test(c.tool)); const worked = phone.filter((c) => c.status === 'completed');
  if (!phone.length) return {
    ask: 'Pandesh: nothing was done on the phone in this turn; an answer from an earlier turn does not count. Do it now with phone_act, then tell only what its screen shows. If it cannot be done, say so.',
    say: 'I did nothing on your phone this time.',
  };
  if (!worked.length) return null; // it failed, and the reply is judged by that
  const screens = bare(worked.map((c) => c.text).join('\n')); const unseen = tells(reply, request).filter((n) => !screens.includes(n));
  return unseen.length ? {
    ask: `Pandesh: ${unseen.slice(0, 3).join(', ')} does not stand on any screen the phone has shown in this turn. Finish it on the phone (tap the keys one after the other when typing does not work), look at the screen, and tell what stands there. If it cannot be done there, say so.`,
    say: `${unseen.slice(0, 3).join(', ')} is not from your phone: its screen did not show that.`,
  } : null;
}
