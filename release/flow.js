import { fieldTypes, verifyGuard } from '../language/guards.js';
import { checkFields, exactKeys, validName, validVersion } from '../language/types.js';

export const DONE = 'done';
export const MAX_STAGES = 256;
export const MAX_ROUTES = 64;
export const MAX_REQUIREMENTS = 32;

export class FlowError extends Error {
  constructor(message, stage, target) {
    super(message);
    this.name = 'FlowError';
    this.stage = stage;
    this.target = target;
  }
}

export function targetsOf(stage) {
  return [...stage.routes.map(({ target }) => target), stage.fallback];
}

export function checkGraph(entry, stages) {
  const byName = new Map(stages.map((stage) => [stage.name, stage]));
  if (!byName.has(entry)) throw new FlowError('unknown start stage ' + entry);
  for (const stage of stages) {
    for (const target of targetsOf(stage)) {
      if (target !== DONE && !byName.has(target)) {
        throw new FlowError('unknown stage ' + target, stage.name, target);
      }
    }
  }

  const active = new Set();
  const visited = new Set();
  function visit(name, parent) {
    if (name === DONE || visited.has(name)) return;
    if (active.has(name)) {
      throw new FlowError('cycle in workflow: ' + [...active, name].join(' -> '), parent, name);
    }
    active.add(name);
    for (const next of targetsOf(byName.get(name))) visit(next, name);
    active.delete(name);
    visited.add(name);
  }
  visit(entry);
  for (const stage of stages) {
    if (!visited.has(stage.name)) throw new FlowError('unreachable stage ' + stage.name, stage.name);
  }
}

export function checkRequirements(requirements, label) {
  if (!Array.isArray(requirements) || requirements.length < 1 || requirements.length > MAX_REQUIREMENTS ||
      new Set(requirements).size !== requirements.length || !requirements.every(validName)) {
    throw new Error(label + ' must list distinct capability names');
  }
}

function checkStage(stage, inputs) {
  const keys = ['name', 'requires', 'outputs', 'routes', 'fallback'];
  if (!exactKeys(stage, keys) || !validName(stage.name) || stage.name === DONE ||
      !validName(stage.fallback)) {
    throw new Error('invalid stage declaration');
  }
  checkRequirements(stage.requires, stage.name);
  checkFields(stage.outputs, { defaults: false, label: stage.name + ' outputs' });
  if (!Array.isArray(stage.routes) || stage.routes.length > MAX_ROUTES) {
    throw new Error('invalid route list in ' + stage.name);
  }
  const fields = fieldTypes(inputs, stage.outputs);
  for (const route of stage.routes) {
    if (!exactKeys(route, ['target', 'code']) || !validName(route.target)) {
      throw new Error('invalid route in ' + stage.name);
    }
    verifyGuard(route.code, fields);
  }
}

export function verifyFlow(flow) {
  const keys = ['name', 'version', 'inputs', 'entry', 'stages'];
  if (!exactKeys(flow, keys) || !validName(flow.name) || !validVersion(flow.version) ||
      !validName(flow.entry) || !Array.isArray(flow.stages) ||
      flow.stages.length < 1 || flow.stages.length > MAX_STAGES) {
    throw new Error('invalid workflow header or stage count');
  }
  checkFields(flow.inputs, { defaults: true, label: 'workflow inputs' });
  const seen = new Set();
  for (const stage of flow.stages) {
    checkStage(stage, flow.inputs);
    if (seen.has(stage.name)) throw new Error('duplicate stage ' + stage.name);
    seen.add(stage.name);
  }
  checkGraph(flow.entry, flow.stages);
}
