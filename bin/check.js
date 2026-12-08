import { spawnSync } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

async function* modules(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) yield* modules(path);
    else if (entry.isFile() && path.endsWith('.js')) yield path;
  }
}

const root = fileURLToPath(new URL('../', import.meta.url));
let checked = 0;
for (const part of ['bin', 'io', 'language', 'release', 'session', 'examples', 'tests']) {
  for await (const path of modules(join(root, part))) {
    const result = spawnSync(process.execPath, ['--check', path], { stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exit(result.status ?? 1);
    checked++;
  }
}
process.stdout.write('Syntax verified for ' + checked + ' JavaScript modules.\n');
