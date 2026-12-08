import { canonical } from './canonical.js';

function byKey(list, key) {
  return new Map(list.map((entry) => [entry[key], entry]));
}

function equivalent(left, right) {
  return canonical(left) === canonical(right);
}

function compareNamed(before, after, key, describe) {
  const oldEntries = byKey(before, key);
  const newEntries = byKey(after, key);
  const added = [];
  const removed = [];
  const changed = [];
  const names = [...new Set([...oldEntries.keys(), ...newEntries.keys()])].sort();
  for (const name of names) {
    if (!oldEntries.has(name)) {
      added.push(newEntries.get(name));
      continue;
    }
    if (!newEntries.has(name)) {
      removed.push(oldEntries.get(name));
      continue;
    }
    const detail = describe(oldEntries.get(name), newEntries.get(name));
    if (detail) changed.push({ [key]: name, ...detail });
  }
  return { added, removed, changed };
}

function fields(before, after) {
  return compareNamed(before, after, 'name', (oldField, newField) => {
    if (equivalent(oldField, newField)) return null;
    return { before: oldField, after: newField };
  });
}

function compareRoutes(before, after) {
  const changes = [];
  const count = Math.max(before.length, after.length);
  for (let i = 0; i < count; i++) {
    const previous = before[i] ?? null;
    const next = after[i] ?? null;
    if (!equivalent(previous, next)) {
      changes.push({
        rule: i + 1,
        previousTarget: previous?.target ?? null,
        nextTarget: next?.target ?? null,
        guardChanged: !equivalent(previous?.code ?? null, next?.code ?? null),
      });
    }
  }
  return changes;
}

function arrayDelta(before, after) {
  const oldSet = new Set(before);
  const newSet = new Set(after);
  return {
    added: after.filter((value) => !oldSet.has(value)),
    removed: before.filter((value) => !newSet.has(value)),
  };
}

export function compareReleases(before, after) {
  const beforePlacement = byKey(before.placement, 'stage');
  const afterPlacement = byKey(after.placement, 'stage');
  const stages = compareNamed(before.flow.stages, after.flow.stages, 'name', (oldStage, newStage) => {
    const previouslyEligible = beforePlacement.get(oldStage.name).eligible;
    const nextEligible = afterPlacement.get(newStage.name).eligible;
    if (equivalent(oldStage, newStage) && equivalent(previouslyEligible, nextEligible)) return null;
    return {
      capabilities: arrayDelta(oldStage.requires, newStage.requires),
      eligible: arrayDelta(previouslyEligible, nextEligible),
      outputs: fields(oldStage.outputs, newStage.outputs),
      outputOrderChanged: !equivalent(
        oldStage.outputs.map(({ name }) => name),
        newStage.outputs.map(({ name }) => name),
      ),
      routes: compareRoutes(oldStage.routes, newStage.routes),
      fallbackBefore: oldStage.fallback,
      fallbackAfter: newStage.fallback,
    };
  });
  const devices = compareNamed(before.devices, after.devices, 'id', (oldDevice, newDevice) => {
    if (equivalent(oldDevice, newDevice)) return null;
    return { capabilities: arrayDelta(oldDevice.capabilities, newDevice.capabilities) };
  });
  return {
    previous: { id: before.id, workflow: before.flow.name, version: before.flow.version, entry: before.flow.entry },
    next: { id: after.id, workflow: after.flow.name, version: after.flow.version, entry: after.flow.entry },
    sameRelease: before.id === after.id,
    inputs: fields(before.flow.inputs, after.flow.inputs),
    inputOrderChanged: !equivalent(
      before.flow.inputs.map(({ name }) => name),
      after.flow.inputs.map(({ name }) => name),
    ),
    stageOrderChanged: !equivalent(
      before.flow.stages.map(({ name }) => name),
      after.flow.stages.map(({ name }) => name),
    ),
    devices,
    stages,
  };
}
