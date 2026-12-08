import { exactKeys, validName } from '../language/types.js';
import { checkRequirements } from './flow.js';

const MAX_DEVICES = 128;

export function normalizeFleet(fleet) {
  if (!exactKeys(fleet, ['devices']) || !Array.isArray(fleet.devices) ||
      fleet.devices.length < 1 || fleet.devices.length > MAX_DEVICES) {
    throw new Error('fleet must contain between 1 and ' + MAX_DEVICES + ' devices');
  }
  const names = new Set();
  const devices = fleet.devices.map((device) => {
    if (!exactKeys(device, ['id', 'capabilities']) || !validName(device.id)) {
      throw new Error('invalid device declaration');
    }
    if (names.has(device.id)) throw new Error('duplicate device ' + device.id);
    names.add(device.id);
    checkRequirements(device.capabilities, 'device ' + device.id);
    return { id: device.id, capabilities: [...device.capabilities].sort() };
  });
  return devices.sort((left, right) => left.id < right.id ? -1 : Number(left.id > right.id));
}

export function derivePlacement(stages, devices) {
  const capabilitySets = new Map(devices.map(({ id, capabilities }) => [id, new Set(capabilities)]));
  return stages.map(({ name, requires }) => {
    const eligible = [];
    for (const [id, capabilities] of capabilitySets) {
      if (requires.every((requirement) => capabilities.has(requirement))) eligible.push(id);
    }
    if (eligible.length === 0) {
      throw new Error('no device can run ' + name + ' (requires ' + requires.join(', ') + ')');
    }
    return { stage: name, eligible };
  });
}

export function checkPlacement(placement, expected) {
  if (!Array.isArray(placement) || placement.length !== expected.length) {
    throw new Error('placement does not match workflow stages');
  }
  for (let i = 0; i < expected.length; i++) {
    const { stage, eligible } = expected[i];
    const actual = placement[i];
    if (!exactKeys(actual, ['stage', 'eligible']) || actual.stage !== stage ||
        !Array.isArray(actual.eligible) || actual.eligible.length !== eligible.length ||
        eligible.some((id, index) => actual.eligible[index] !== id)) {
      throw new Error('placement does not match device capabilities for ' + stage);
    }
  }
}
