import fs from 'node:fs';
const f = process.argv[2];
const secs = Number(process.argv[3] || 100);
const NL = String.fromCharCode(10);
const lines = () => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split(NL) : []);
const t0 = Date.now();
while (Date.now() - t0 < secs * 1000) {
  if (lines().includes('DONE')) break;
  await new Promise((r) => setTimeout(r, 2000));
}
console.log(lines().filter((l) => l.startsWith('{')).length, 'lines', lines().includes('DONE') ? 'DONE' : 'running');
