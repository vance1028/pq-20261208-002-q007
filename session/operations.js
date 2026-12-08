import { bindFields, exactKeys, record, typeOf, validName } from '../language/types.js';
import { explainResult } from './routing.js';

const OPERATION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/;
const baseKeys = ['id', 'kind', 'expected', 'actor'];
const EXTRA_KEYS = new Map([
  ['open', ['inputs']],
  ['offer', ['to']],
  ['accept', ['offer']],
  ['cancel', ['offer']],
  ['submit', ['outputs']],
]);

export class SessionError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'SessionError';
    this.code = code;
  }
}

function reject(code, message) {
  throw new SessionError(code, message);
}

function validId(value) {
  return typeof value === 'string' && OPERATION_ID.test(value);
}

function checkPayload(value, label) {
  if (!record(value) || Object.keys(value).length > 64 ||
      Object.entries(value).some(([key, field]) => !validName(key) || !typeOf(field))) {
    reject('REQUEST', label + ' must contain only valid scalar fields');
  }
}

export function checkOperation(operation) {
  if (!record(operation)) reject('REQUEST', 'operation must be an object');
  const extras = EXTRA_KEYS.get(operation.kind);
  if (!extras || !exactKeys(operation, [...baseKeys, ...extras]) ||
      !validId(operation.id) || !validName(operation.actor) ||
      !Number.isSafeInteger(operation.expected) || operation.expected < 0) {
    reject('REQUEST', 'invalid operation kind, ID, actor, revision or fields');
  }
  switch (operation.kind) {
    case 'open':
      checkPayload(operation.inputs, 'inputs');
      break;
    case 'submit':
      checkPayload(operation.outputs, 'outputs');
      break;
    case 'offer':
      if (!validName(operation.to)) reject('REQUEST', 'offer destination is invalid');
      break;
    default:
      if (!validId(operation.offer)) reject('REQUEST', 'offer ID is invalid');
  }
}

export function executionContext(bundle) {
  return {
    entry: bundle.flow.entry,
    fields: bundle.flow.inputs,
    devices: new Set(bundle.devices.map(({ id }) => id)),
    stages: new Map(bundle.flow.stages.map((stage) => [stage.name, stage])),
    eligible: new Map(bundle.placement.map(({ stage, eligible }) => [stage, eligible])),
  };
}

function requireEligible(context, stage, actor) {
  if (!context.eligible.get(stage)?.includes(actor)) {
    reject('PLACEMENT', actor + ' cannot run stage ' + stage);
  }
}

function bind(fields, values, label) {
  try {
    return bindFields(fields, values, label);
  } catch (error) {
    reject('FIELDS', error.message);
  }
}

function open(context, operation) {
  requireEligible(context, context.entry, operation.actor);
  return {
    revision: 1,
    stage: context.entry,
    owner: operation.actor,
    inputs: bind(context.fields, operation.inputs, 'inputs'),
    pending: null,
    completed: false,
    results: [],
  };
}

export function prepareSubmission(context, state, operation) {
  requireEligible(context, state.stage, operation.actor);
  const stage = context.stages.get(state.stage);
  const outputs = bind(stage.outputs, operation.outputs, 'outputs for ' + stage.name);
  const decision = explainResult(context, stage.name, state.inputs, outputs, operation.actor);
  return { stage: stage.name, outputs, decision };
}

function submit(context, state, operation) {
  const { stage, outputs, decision } = prepareSubmission(context, state, operation);
  const result = {
    stage,
    actor: operation.actor,
    operation: operation.id,
    outputs,
    target: decision.target,
    rule: decision.rule,
  };
  return {
    ...state,
    stage: decision.next.stage,
    completed: decision.next.completed,
    results: [...state.results, result],
  };
}

function pendingAction(state, operation) {
  if (!state.pending || state.pending.id !== operation.offer) {
    reject('HANDOFF', 'no matching pending offer');
  }
  const accepting = operation.kind === 'accept';
  const authorized = accepting ? state.pending.to : state.owner;
  if (operation.actor !== authorized) reject('OWNERSHIP', 'actor cannot resolve this offer');
  return { ...state, pending: null, owner: accepting ? operation.actor : state.owner };
}

function requireHolder(state, operation) {
  if (operation.actor !== state.owner) reject('OWNERSHIP', state.owner + ' holds the session');
  if (state.pending) reject('HANDOFF', 'resolve the pending offer before continuing');
}

function holderAction(context, state, operation) {
  requireHolder(state, operation);
  if (operation.kind === 'submit') return submit(context, state, operation);
  if (operation.to === state.owner) reject('HANDOFF', 'a handoff requires a different destination');
  requireEligible(context, state.stage, operation.to);
  return { ...state, pending: { id: operation.id, from: operation.actor, to: operation.to } };
}

function requireRevision(state, operation) {
  const revision = state?.revision ?? 0;
  if (operation.expected !== revision) {
    reject('REVISION', 'expected revision ' + operation.expected + ', current revision is ' + revision);
  }
}

export function previewSubmission(context, state, operation) {
  requireRevision(state, operation);
  if (!state || state.completed) reject('STATE', 'session has no active stage');
  requireHolder(state, operation);
  return prepareSubmission(context, state, operation);
}

export function transition(context, state, operation) {
  requireRevision(state, operation);
  if (!context.devices.has(operation.actor)) reject('PLACEMENT', 'unknown device ' + operation.actor);
  if (operation.kind === 'open') {
    if (state) reject('STATE', 'session is already open');
    return open(context, operation);
  }
  if (!state || state.completed) reject('STATE', 'session has no active stage');
  const resolvesOffer = operation.kind === 'accept' || operation.kind === 'cancel';
  const next = resolvesOffer ? pendingAction(state, operation) : holderAction(context, state, operation);
  return { ...next, revision: operation.expected + 1 };
}

export function summarize(state) {
  return {
    revision: state.revision,
    stage: state.stage,
    owner: state.owner,
    pending: state.pending,
    completed: state.completed,
  };
}
