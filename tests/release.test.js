import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { canonical, digest } from '../release/canonical.js';
import { compile } from '../release/compile.js';
import { explainBundle, loadBundle } from '../release/bundle.js';

const source = await readFile(new URL('../examples/field-cut.stage', import.meta.url), 'utf8');
const fleet = JSON.parse(await readFile(new URL('../examples/studio-fleet.json', import.meta.url), 'utf8'));

function edited(edit) {
  const release = structuredClone(compile(source, fleet));
  edit(release);
  const { id, ...body } = release;
  release.id = digest(body);
  return release;
}

test('release is independent of formatting, comments, file labels and fleet list ordering', () => {
  const original = compile(source, fleet, 'field.stage');
  const shuffled = {
    devices: [...fleet.devices].reverse().map((device) => ({
      capabilities: [...device.capabilities].reverse(),
      id: device.id,
    })),
  };
  const reformatted = '\r\n# editorial name\r\n' + source.replaceAll('\n', '\r\n');
  const clone = compile(reformatted, shuffled, 'a completely different label.stage');
  assert.equal(original.id, clone.id);
  assert.equal(canonical(original), canonical(clone));
  assert.equal(loadBundle(JSON.parse(canonical(original))).id, original.id);
});

test('a route predicate and capability plan are both part of release identity', () => {
  const original = compile(source, fleet);
  const changedPredicate = compile(source.replace('>=', '>'), fleet);
  const expandedFleet = compile(source, {
    devices: [...fleet.devices, { id: 'backup', capabilities: ['color', 'exportTool'] }],
  });
  assert.notEqual(changedPredicate.id, original.id);
  assert.notEqual(expandedFleet.id, changedPredicate.id);
  assert.notEqual(expandedFleet.id, original.id);
  assert.deepEqual(explainBundle(expandedFleet).stages.find((stage) => stage.name === 'master').eligible,
    ['backup', 'suite']);
});

test('outline exposes joins and maximum path length independent of declaration order', () => {
  const release = compile(source, fleet);
  const topology = explainBundle(release).topology;
  assert.equal(topology.maxStageCount, 3);
  assert.deepEqual(topology.terminalStages, ['hold', 'master']);
  const master = topology.stages.find((stage) => stage.name === 'master');
  assert.deepEqual(master.predecessors, ['ingest', 'review']);
  assert.equal(master.orderDepth, 2);
  assert.equal(topology.stages[0].name, 'ingest');
});

test('multiple stage capabilities must be satisfied by the same device', () => {
  const split = { devices: [
    { id: 'photo', capabilities: ['camera'] },
    { id: 'audit', capabilities: ['viewer', 'color'] },
    { id: 'finish', capabilities: ['exportTool'] },
  ] };
  assert.throws(() => compile(source, split), /no device can run master \(requires color, exportTool\)/);
  const release = compile(source, fleet);
  assert.deepEqual(release.placement.map(({ stage, eligible }) => [stage, eligible]), [
    ['ingest', ['phone']],
    ['review', ['suite', 'tablet']],
    ['master', ['suite']],
    ['hold', ['suite', 'tablet']],
  ]);
});

test('a missing start or next stage reports its authored location', () => {
  assert.throws(() => compile(source.replace('start ingest;', 'start typo;'), fleet, 'start.stage'),
    /start\.stage:6:9: unknown start stage typo/);
  assert.throws(() => compile(source.replace('otherwise master;', 'otherwise typo;'), fleet, 'route.stage'),
    /route\.stage:12:15: unknown stage typo/);
  assert.throws(() => compile(source.replace('goto review when', 'goto nonexistent when'), fleet, 'route.stage'),
    /route\.stage:11:10: unknown stage nonexistent/);
});

test('cycles, unreachable stages and the reserved terminal name cannot enter a release', () => {
  const cycle = source.replace('otherwise hold;', 'otherwise ingest;');
  assert.throws(() => compile(cycle, fleet, 'cycle.stage'), /cycle\.stage:\d+:\d+: cycle in workflow/);
  const unreachable = source.replace('otherwise hold;', 'otherwise done;');
  assert.throws(() => compile(unreachable, fleet), /unreachable stage hold/);
  const self = source.replace('otherwise done;', 'otherwise master;');
  assert.throws(() => compile(self, fleet), /cycle in workflow:.*master/);
  assert.throws(() => compile(source.replace('stage hold ', 'stage done '), fleet), /invalid stage name done/);
});

test('fleet parsing rejects duplicates, unsupported fields and empty capability sets', () => {
  assert.throws(() => compile(source, { devices: [fleet.devices[0], fleet.devices[0]] }), /duplicate device/);
  assert.throws(() => compile(source, { devices: [{ id: 'desk', capabilities: ['camera', 'camera'] }] }),
    /distinct capability names/);
  assert.throws(() => compile(source, { devices: [{ id: 'desk', capabilities: [] }] }),
    /distinct capability names/);
  assert.throws(() => compile(source, { devices: [{ id: '../desk', capabilities: ['camera'] }] }),
    /invalid device/);
  assert.throws(() => compile(source, { devices: [], future: true }), /fleet must contain/);
});

test('loading checks digest even when edited workflow still obeys the shape', () => {
  const changed = structuredClone(compile(source, fleet));
  changed.flow.version = '1.2.1';
  assert.throws(() => loadBundle(changed), /digest does not match/);
  const wrongFormat = edited((release) => { release.format = 2; });
  assert.throws(() => loadBundle(wrongFormat), /unsupported or malformed release bundle/);
  const extraKey = edited((release) => { release.untrusted = true; });
  assert.throws(() => loadBundle(extraKey), /unsupported or malformed release bundle/);
});

test('a recomputed digest cannot authorize a fabricated device placement', () => {
  const release = edited((draft) => {
    draft.placement.find((entry) => entry.stage === 'master').eligible.push('tablet');
  });
  assert.throws(() => loadBundle(release), /placement does not match device capabilities for master/);
  const swapped = edited((draft) => { draft.devices.reverse(); });
  assert.throws(() => loadBundle(swapped), /devices are not canonical/);
});

test('a recomputed digest cannot bypass guard verification or reintroduce cycles', () => {
  const guard = edited((release) => { release.flow.stages[0].routes[0].code = [['read', 'out', 'other']]; });
  assert.throws(() => loadBundle(guard), /invalid guard field reference/);
  const route = edited((release) => { release.flow.stages[0].fallback = 'ingest'; });
  assert.throws(() => loadBundle(route), /cycle in workflow/);
  const field = edited((release) => {
    release.flow.stages[0].outputs[0].default = 'should come from a submission';
  });
  assert.throws(() => loadBundle(field), /invalid field declaration/);
});

test('release data returned to the caller cannot change beneath a session', () => {
  const release = compile(source, fleet);
  assert.throws(() => release.flow.stages[0].routes[0].code.push(['!']), TypeError);
  const input = JSON.parse(canonical(release));
  const loaded = loadBundle(input);
  input.flow.stages[0].fallback = 'review';
  assert.equal(loaded.flow.stages[0].fallback, 'master');
  assert.throws(() => { loaded.devices[0].capabilities[0] = 'changed'; }, TypeError);
});
