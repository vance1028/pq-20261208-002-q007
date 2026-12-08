import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const temporary = await mkdtemp(join(tmpdir(), 'stagecraft-demo-'));
const bundle = join(temporary, 'field.bundle.json');
const journal = join(temporary, 'field.journal');
const request = join(temporary, 'request.json');
function run(...args) {
  return JSON.parse(execFileSync(process.execPath, ['bin/stagecraft.js', ...args], {
    cwd: root,
    encoding: 'utf8',
  }));
}
async function apply(id, kind, expected, actor, attributes) {
  await writeFile(request, JSON.stringify({ id, kind, expected, actor, ...attributes }));
  return run('apply', bundle, journal, request);
}

try {
  const release = run('compile', 'examples/field-cut.stage', 'examples/studio-fleet.json', bundle);
  assert.equal(release.entry, 'ingest');
  assert.deepEqual(release.stages.find((stage) => stage.name === 'master').eligible, ['suite']);
  await apply('open', 'open', 0, 'phone', { inputs: { assignment: 'harbor' } });
  const ingest = await apply('ingest', 'submit', 1, 'phone', { outputs: { asset: 'clip-23', needsReview: true } });
  assert.equal(ingest.stage, 'review');
  await apply('to-tablet', 'offer', 2, 'phone', { to: 'tablet' });
  await apply('take-tablet', 'accept', 3, 'tablet', { offer: 'to-tablet' });
  const review = await apply('review', 'submit', 4, 'tablet', { outputs: { score: 70, approved: true } });
  assert.equal(review.stage, 'master');
  await apply('to-suite', 'offer', 5, 'tablet', { to: 'suite' });
  await apply('take-suite', 'accept', 6, 'suite', { offer: 'to-suite' });
  const delivery = await apply('render', 'submit', 7, 'suite', { outputs: { render: 'harbor-final-01' } });

  const replay = await apply('review', 'submit', 4, 'tablet', { outputs: { approved: true, score: 70 } });
  assert.equal(replay.event, review.event);
  assert.equal(replay.replayed, true);
  const status = run('inspect', bundle, journal);
  assert.equal(status.release, release.id);
  assert.equal(status.revision, 8);
  assert.equal(status.head, delivery.event);
  assert.equal(status.completed, true);
  assert.deepEqual(status.results.map(({ stage, actor }) => [stage, actor]),
    [['ingest', 'phone'], ['review', 'tablet'], ['master', 'suite']]);
  assert.equal(status.results.at(-1).outputs.render, 'harbor-final-01');
  console.log(JSON.stringify({
    release: status.release,
    stages: status.results.map(({ stage, actor, outputs }) => ({ stage, actor, outputs })),
    revision: status.revision,
    replayedReview: replay.replayed,
    completed: status.completed,
  }, null, 2));
} finally {
  await rm(temporary, { recursive: true, force: true });
}
