import { randomUUID } from 'node:crypto';
import { open, rename, unlink } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { readBoundedText, withoutBom } from '../io/read.js';
import { readStrictJson } from '../io/json.js';
import { canonical } from '../release/canonical.js';
import { explainBundle, loadBundle, MAX_BUNDLE_BYTES } from '../release/bundle.js';
import { compareReleases } from '../release/compare.js';
import { compile } from '../release/compile.js';
import { inspect, preview, transact } from '../session/journal.js';
import { syncDirectory } from '../session/storage.js';

const TEXT_LIMIT = 1024 * 1024;
const usage = [
  'Stagecraft',
  '  compile SOURCE FLEET BUNDLE',
  '  explain BUNDLE',
  '  compare BEFORE AFTER',
  '  apply BUNDLE JOURNAL REQUEST',
  '  preview BUNDLE JOURNAL REQUEST',
  '  inspect BUNDLE JOURNAL',
].join('\n');

async function openRelease(path) {
  return loadBundle(await readStrictJson(path, MAX_BUNDLE_BYTES + 1));
}

async function writeRelease(output, release) {
  const absolute = resolve(output);
  const directory = dirname(absolute);
  const temp = join(directory, '.' + basename(absolute) + '.' + randomUUID() + '.tmp');
  const handle = await open(temp, 'wx', 0o644);
  try {
    try {
      await handle.writeFile(canonical(release) + '\n', 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp, absolute);
    await syncDirectory(directory);
  } finally {
    await unlink(temp).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
}

function operands(args, count) {
  if (args.length !== count) throw new Error(usage);
}

async function run(command, args) {
  switch (command) {
    case 'compile': {
      operands(args, 3);
      const [sourcePath, fleetPath, output] = args;
      if ([sourcePath, fleetPath].map((path) => resolve(path)).includes(resolve(output))) {
        throw new Error('release destination must differ from the source and fleet');
      }
      const source = withoutBom(await readBoundedText(sourcePath, TEXT_LIMIT));
      const fleet = await readStrictJson(fleetPath, TEXT_LIMIT);
      const bundle = compile(source, fleet, sourcePath);
      await writeRelease(output, bundle);
      return explainBundle(bundle);
    }
    case 'explain':
      operands(args, 1);
      return explainBundle(await openRelease(args[0]));
    case 'compare': {
      operands(args, 2);
      const [before, after] = await Promise.all(args.map(openRelease));
      return compareReleases(before, after);
    }
    case 'apply':
    case 'preview': {
      operands(args, 3);
      const execute = command === 'apply' ? transact : preview;
      const [bundle, request] = await Promise.all([
        openRelease(args[0]),
        readStrictJson(args[2], TEXT_LIMIT),
      ]);
      return execute(args[1], bundle, request);
    }
    case 'inspect':
      operands(args, 2);
      return inspect(args[1], await openRelease(args[0]));
    default:
      throw new Error(usage);
  }
}

const [command, ...args] = process.argv.slice(2);
if (command === '--help' && args.length === 0) {
  process.stdout.write(usage + '\n');
} else {
  try {
    const result = await run(command, args);
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } catch (error) {
    const prefix = error.code ? error.code + ': ' : '';
    process.stderr.write(prefix + error.message + '\n');
    process.exitCode = 1;
  }
}
