import * as fs from 'node:fs'; import * as path from 'node:path'; import { describe, it } from 'vitest';
import { CuaDriverClient, createOperatorCapabilityAdapter, resolveCuaDriverBin } from '../runtime/operatorCapability';
import { nativeWindowText as n } from '../runtime/windowText';
describe.skipIf(process.env.CU_ISOLATED_DESKTOP !== '1')('p', () => { it('probe', async () => {
  const ws = process.env.PANDESH_LIVE_WORKSPACE!; const d = new CuaDriverClient(resolveCuaDriverBin()!); const a = createOperatorCapabilityAdapter({ driver: d, dataDir: ws }); const ctx = { cwd: ws, correlationId: 'p' } as never;
  const run = async (name: string, args: Record<string, unknown>) => { const r = await a.run({ id: name, name, arguments: args } as never, ctx); console.log('[P]', JSON.stringify(args).slice(0, 200), '->', JSON.stringify(r.output.split('What the window')[0].slice(0, 500))); return r; };
  const lf = path.join(ws, 'lf.txt'); const crlf = path.join(ws, 'crlf.txt'); fs.writeFileSync(lf, 'one\ntwo\n'); fs.writeFileSync(crlf, 'one\r\ntwo\r\n');
  await run('operate_open_app', { app: 'notepad++' });
  const T = 'Monday: potato with beans\nTuesday: potato soup\nWednesday: pasta\nThursday: fried rice, no price given\n';
  await run('operate_act', { app: 'notepad++', steps: [{ action: 'open_file', text: lf }] });
  const real = d.call.bind(d); (d as any).call = async (name: string, args: any, ...r: any[]) => { const out = await (real as any)(name, args, ...r); if (name === 'run_steps') console.log('[P] call', JSON.stringify(args).slice(0, 700), '=>', out.text.replace(/\s+/g, ' ').slice(0, 500)); return out; };
  await run('operate_act', { app: 'notepad++', steps: [{ action: 'type', text: 'x\ny' }] });
  await run('operate_act', { app: 'notepad++', steps: [{ action: 'type', text: T }] });
  await run('operate_act', { app: 'notepad++', steps: [{ action: 'type', text: 'p\nq' }, { action: 'scroll', direction: 'down' }] });
  await run('operate_act', { app: 'notepad++', steps: [{ action: 'hotkey', keys: ['ctrl', 's'] }] }); console.log('[P] disk', JSON.stringify(fs.readFileSync(lf, 'utf8')));
  d.stop();
}, 200_000); });
