import { exactKeys } from '../language/types.js';
import { canonical, digest, freezeTree, validDigest } from './canonical.js';
import { checkPlacement, derivePlacement, normalizeFleet } from './devices.js';
import { verifyFlow } from './flow.js';
import { outline } from './outline.js';

const FORMAT = 1;
export const MAX_BUNDLE_BYTES = 12 * 1024 * 1024;

export function createBundle(flow, fleet) {
  verifyFlow(flow);
  const devices = normalizeFleet(fleet);
  const placement = derivePlacement(flow.stages, devices);
  const body = { format: FORMAT, flow, devices, placement };
  const bundle = { id: digest(body), ...body };
  if (Buffer.byteLength(canonical(bundle)) > MAX_BUNDLE_BYTES) throw new Error('release is too large');
  return freezeTree(bundle);
}

export function loadBundle(document) {
  if (!exactKeys(document, ['id', 'format', 'flow', 'devices', 'placement']) ||
      document.format !== FORMAT || !validDigest(document.id)) {
    throw new Error('unsupported or malformed release bundle');
  }
  const { id, ...body } = document;
  verifyFlow(body.flow);
  const normalized = normalizeFleet({ devices: body.devices });
  if (canonical(normalized) !== canonical(body.devices)) throw new Error('devices are not canonical');
  checkPlacement(body.placement, derivePlacement(body.flow.stages, normalized));
  if (digest(body) !== id) throw new Error('release digest does not match contents');
  return freezeTree(structuredClone(document));
}

export function explainBundle(bundle) {
  const { flow, id, format, placement } = bundle;
  return {
    id,
    format,
    workflow: flow.name,
    version: flow.version,
    entry: flow.entry,
    inputs: flow.inputs,
    topology: outline(flow),
    stages: flow.stages.map((stage, i) => ({
      name: stage.name,
      eligible: placement[i].eligible,
      requires: stage.requires,
      outputs: stage.outputs,
      conditionalTargets: stage.routes.map(({ target }) => target),
      fallback: stage.fallback,
    })),
  };
}
