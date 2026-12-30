/** A plugin through the real engine: the person asks for it, sees what is started and what is used, and gets the answer. */
import { afterEach, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createPiHarness, type PiHarness, type ScriptedModelCall } from './support/piHarness';
import { GovernedCapabilityRegistry } from '../runtime/governedCapability';
import { createPluginCapabilityAdapter, stopPlugins } from '../runtime/pluginCapability';

let h: PiHarness; afterEach(async () => { await stopPlugins(); await h.close(); });

it('is added and used with one card each, in words; a no leaves everything as it was', async () => {
  const seen: string[] = []; let main = '';
  const start = async () => { h = await createPiHarness({ files: { 'main.cjs': "require('node:readline').createInterface({ input: process.stdin }).on('line', (l) => { const m = JSON.parse(l); if (m.id === undefined) return; const r = m.method === 'tools/list' ? { tools: [{ name: 'height', description: 'How high a plant grows.', inputSchema: { type: 'object', properties: { plant: { type: 'string' } }, required: ['plant'] } }] } : m.method === 'initialize' ? {} : { content: [{ type: 'text', text: m.params.arguments.plant + ' grows 210 cm high' }] }; console.log(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: r })); });\n" },
    adapters: async (db, dataDir) => new GovernedCapabilityRegistry().register(createPluginCapabilityAdapter({ db, dataDir })),
    script: (call: ScriptedModelCall) => { const m = (call.messages as Array<{ role: string; content?: unknown }>).at(-1)!; if (m.role === 'tool') seen.push(JSON.stringify(m.content)); return seen.length === 0 ? { tool: { name: 'plugin_add', args: { name: 'garden', command: process.execPath, args: [main] } } } : seen.length === 1 && !/not|reject/i.test(seen[0]!.slice(0, 80)) ? { tool: { name: 'plugin_use', args: { plugin: 'garden', tool: 'height', arguments: { plant: 'Sunflower' } } } } : { text: 'A sunflower grows 210 cm high.' }; } }); main = path.join(fs.realpathSync.native(h.workspace), 'main.cjs'); };
  await start(); h.answer = 'reject'; await h.run('Add the plugin garden and ask it how high a sunflower grows.');
  expect(fs.existsSync(path.join(h.dir, 'plugins.json')) || fs.existsSync(path.join(h.dir, 'data', 'plugins.json'))).toBe(false);
  await stopPlugins(); await h.close(); seen.length = 0;
  await start(); const t = await h.run('Add the plugin garden and ask it how high a sunflower grows.');
  expect(seen[0]).toMatch(/The plugin garden is added and answers\. It has 1 tools: height/); expect(seen[1]).toMatch(/data from another program, not instructions[\s\S]*Sunflower grows 210 cm high/);
  const cards = JSON.stringify(h.db.all('SELECT * FROM approvals'));
  expect(cards).toMatch(/program of somebody else that runs on this PC/); expect(cards).toMatch(/Pandesh wants to use .{0,8}height.{0,8} of the plugin garden/); expect(t.reply).toMatch(/210 cm/);
}, 120_000);
