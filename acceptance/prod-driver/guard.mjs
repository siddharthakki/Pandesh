// Results hold private production responses: an output path inside a git repository is redirected to the private folder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
export function safeOutputPath(requested) {
  const abs = path.resolve(requested);
  let dir = path.dirname(abs);
  for (;;) {
    if (fs.existsSync(path.join(dir, '.git'))) {
      const privateDir = path.join(os.homedir(), 'PandeshPrivate', 'acceptance');
      fs.mkdirSync(privateDir, { recursive: true });
      return path.join(privateDir, path.basename(abs));
    }
    const up = path.dirname(dir);
    if (up === dir) return abs;
    dir = up;
  }
}
