import { canonical } from '../release/canonical.js';
import { checkOperation, executionContext, SessionError, previewSubmission, summarize, transition } from './operations.js';
import { commitEvent, makeEvent, readEvents, syncDirectory } from './storage.js';

async function restore(directory, bundle, context) {
  let state = null;
  let head = null;
  const byId = new Map();
  const history = [];
  for await (const event of readEvents(directory, bundle.id)) {
    const { operation, receipt, sequence } = event;
    try {
      checkOperation(operation);
      if (byId.has(operation.id)) throw new Error('operation ID was already used');
      state = transition(context, state, operation);
      if (canonical(summarize(state)) !== canonical(receipt)) throw new Error('receipt differs from replay');
    } catch (error) {
      throw new SessionError('JOURNAL', 'journal: invalid decision at revision ' + sequence + ': ' + error.message);
    }
    byId.set(operation.id, event);
    history.push({
      revision: sequence,
      hash: event.hash,
      operation: operation.id,
      kind: operation.kind,
      actor: operation.actor,
      receipt,
    });
    head = event.hash;
  }
  return { state, head, byId, history };
}

async function lookupRetry(directory, snapshot, operation) {
  const previous = snapshot.byId.get(operation.id);
  if (!previous) return null;
  if (canonical(previous.operation) !== canonical(operation)) {
    throw new SessionError('REUSED_ID', 'operation ID already identifies a different request');
  }
  await syncDirectory(directory);
  return { ...previous.receipt, event: previous.hash, replayed: true };
}

export async function transact(directory, bundle, operation) {
  checkOperation(operation);
  operation = structuredClone(operation);
  const context = executionContext(bundle);
  const snapshot = await restore(directory, bundle, context);
  const retry = await lookupRetry(directory, snapshot, operation);
  if (retry) return retry;
  const state = transition(context, snapshot.state, operation);
  const receipt = summarize(state);
  const event = makeEvent(state.revision, bundle.id, snapshot.head, operation, receipt);
  if (await commitEvent(directory, event)) {
    return { ...receipt, event: event.hash, replayed: false };
  }
  // A peer reached the same revision during validation. A retry of the exact
  // winning request can still succeed without writing another event.
  const current = await restore(directory, bundle, context);
  const racingRetry = await lookupRetry(directory, current, operation);
  if (racingRetry) return racingRetry;
  throw new SessionError('REVISION', 'another writer committed revision ' + state.revision);
}

export async function preview(directory, bundle, operation) {
  checkOperation(operation);
  if (operation.kind !== 'submit') throw new SessionError('REQUEST', 'preview expects a submit request');
  const context = executionContext(bundle);
  const snapshot = await restore(directory, bundle, context);
  if (snapshot.byId.has(operation.id)) {
    throw new SessionError('REUSED_ID', 'preview requires an unused operation ID');
  }
  const result = previewSubmission(context, snapshot.state, operation);
  return {
    release: bundle.id,
    basedOnRevision: snapshot.state.revision,
    basedOnEvent: snapshot.head,
    operation: operation.id,
    ...result,
  };
}

export async function inspect(directory, bundle) {
  const snapshot = await restore(directory, bundle, executionContext(bundle));
  if (!snapshot.state) throw new SessionError('STATE', 'session has not been opened');
  return {
    release: bundle.id,
    head: snapshot.head,
    ...snapshot.state,
    eligible: snapshot.state.completed ? [] :
      bundle.placement.find(({ stage }) => stage === snapshot.state.stage).eligible,
    history: snapshot.history,
  };
}
