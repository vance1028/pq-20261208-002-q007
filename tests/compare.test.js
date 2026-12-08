import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { compile } from '../release/compile.js';
import { compareReleases } from '../release/compare.js';

const source = await readFile(new URL('../examples/field-cut.stage', import.meta.url), 'utf8');
const fleet = JSON.parse(await readFile(new URL('../examples/studio-fleet.json', import.meta.url), 'utf8'));

test('release comparison attributes both rule and qualified-device changes', () => {
  const before = compile(source, fleet);
  const updated = source.replace('version "1.2.0"', 'version "1.2.1"')
    .replace('minScore: int = 70', 'minScore: int = 80')
    .replace('out.score >=', 'out.score >');
  const after = compile(updated, {
    devices: [...fleet.devices, { id: 'portable', capabilities: ['exportTool', 'color'] }],
  });
  const changes = compareReleases(before, after);
  assert.equal(changes.previous.id, before.id);
  assert.equal(changes.next.id, after.id);
  assert.equal(changes.sameRelease, false);
  assert.equal(changes.stageOrderChanged, false);
  assert.deepEqual(changes.inputs.changed.map(({ name, before, after }) => [name, before.default, after.default]),
    [['minScore', 70, 80]]);
  const review = changes.stages.changed.find(({ name }) => name === 'review');
  assert.deepEqual(review.routes, [{ rule: 1, previousTarget: 'master', nextTarget: 'master', guardChanged: true }]);
  const master = changes.stages.changed.find(({ name }) => name === 'master');
  assert.deepEqual(master.eligible, { added: ['portable'], removed: [] });
  assert.deepEqual(master.routes, []);
  assert.equal(changes.devices.added[0].id, 'portable');
});

test('comparison retains priority when two guarded routes exchange positions', () => {
  const a = 'goto review when input.reviewAll || out.needsReview;';
  const b = 'goto hold when input.minScore > 90;';
  const before = compile(source.replace(a, a + '\n' + b), fleet);
  const after = compile(source.replace(a, b + '\n' + a), fleet);
  const diff = compareReleases(before, after);
  assert.deepEqual(diff.stages.changed[0].routes.map(({ rule, previousTarget, nextTarget }) =>
    [rule, previousTarget, nextTarget]), [[1, 'review', 'hold'], [2, 'hold', 'review']]);
  assert.deepEqual(compareReleases(before, before).stages.changed, []);
});
