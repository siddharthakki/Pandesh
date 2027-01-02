import { describe, expect, it } from 'vitest';
import { meansThePhone, selectChatTools, type CapabilityMark } from '../runtime/chatToolSelection';

const ALL = ['request_tools', 'calculate', 'read_file', 'open_app', 'phone_act', 'phone_look', 'phone_apps', 'operate_open_app', 'operate_act', 'operate_read', 'desktop_act', 'web_research'];
const CAPS = new Map<string, CapabilityMark>([...['operate_open_app', 'operate_act', 'operate_read'].map((n) => [n, { capabilityId: 'operator' }] as const), ['desktop_act', { capabilityId: 'computer-use' }]]);
const offered = (requestText: string, previousUserText?: string) => selectChatTools(ALL, { requestText, previousUserText, capabilities: CAPS }).offered;
const PC = ['open_app', 'operate_open_app', 'operate_act', 'operate_read', 'desktop_act'];

describe('"on my phone" is the phone, not the app of the same name on this PC (2 January 2027)', () => {
  it.each(['Open the Calculator on my phone and work out 12 times 34 in it', 'open spotify on my android phone', 'Öffne den Rechner auf meinem Handy'.replace('Rechner', 'Kalender'), 'search for shoes in Chrome on the phone'])('%s', (text) => {
    const t = offered(text); expect(t.has('phone_act')).toBe(true); for (const n of PC) expect(t.has(n), n).toBe(false);
  });
  it('holds for the follow-up too', () => { const t = offered('now add 5 to it', 'Open the Calculator on my phone'); expect(t.has('phone_act')).toBe(true); expect(t.has('operate_open_app')).toBe(false); });
  it.each(['Open the Calculator', 'Open the Calculator on my PC and then on my phone', 'open notepad and write down my phone number'])('the PC keeps its apps: %s', (text) => { expect(offered(text).has('operate_open_app')).toBe(true); });
  it('a phone that is only talked about is not meant', () => { for (const t of ['call the phone company', 'put list.txt onto the phone from my PC', 'my phone number is new']) expect(meansThePhone(t), t).toBe(false); });
});
