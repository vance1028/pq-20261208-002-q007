import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { compile } from '../release/compile.js';
import { canonical, digest } from '../release/canonical.js';
import { inspect, preview, transact } from '../session/journal.js';

const source = await readFile(new URL('../examples/field-cut.stage', import.meta.url), 'utf8');
const fleet = JSON.parse(await readFile(new URL('../examples/studio-fleet.json', import.meta.url), 'utf8'));
const release = compile(source, fleet);
const openOperation = { id: 'open', kind: 'open', expected: 0, actor: 'phone', inputs: { assignment: 'train' } };
const ingestOperation = {
  id: 'ingest',
  kind: 'submit',
  expected: 1,
  actor: 'phone',
  outputs: { asset: 'clip-8', needsReview: true },
};
const reviewOffer = { id: 'offer-review', kind: 'offer', expected: 2, actor: 'phone', to: 'tablet' };
const acceptReview = { id: 'accept-review', kind: 'accept', expected: 3, actor: 'tablet', offer: 'offer-review' };

async function sandbox(testContext) {
  const parent = await mkdtemp(join(tmpdir(), 'stagecraft-test-'));
  testContext.after(() => rm(parent, { recursive: true, force: true }));
  const journal = join(parent, 'take.journal');
  return {
    journal,
    apply: (operation) => transact(journal, release, operation),
    status: () => inspect(journal, release),
    preview: (operation) => preview(journal, release, operation),
    file: (revision) => join(journal, String(revision).padStart(8, '0') + '.event.json'),
  };
}

async function reviewing(coordinator) {
  await coordinator.apply(openOperation);
  await coordinator.apply(ingestOperation);
  await coordinator.apply(reviewOffer);
  return coordinator.apply(acceptReview);
}

test('typed compiled routing propagates through placement, handoff and durable replay', async (t) => {
  const studio = await sandbox(t);
  assert.equal((await reviewing(studio)).owner, 'tablet');

  const review = { id: 'review', kind: 'submit', expected: 4, actor: 'tablet', outputs: { score: 70, approved: true } };
  const plan = await studio.preview(review);
  assert.equal(plan.basedOnRevision, 4);
  assert.equal((await studio.status()).head, plan.basedOnEvent);
  assert.equal(plan.decision.target, 'master');
  assert.equal(plan.decision.rule, 1);
  assert.deepEqual(plan.decision.next.eligible, ['suite']);
  assert.equal(plan.decision.next.needsHandoff, true);
  assert.deepEqual(plan.decision.evaluated, [{ rule: 1, target: 'master', matched: true }]);

  const reviewed = await studio.apply(review);
  assert.equal(reviewed.revision, 5);
  assert.equal(reviewed.stage, plan.decision.target);
  await assert.rejects(studio.apply({
    id: 'illegal', kind: 'submit', expected: 5, actor: 'tablet', outputs: { render: 'bad' },
  }), { code: 'PLACEMENT' });
  await studio.apply({ id: 'to-suite', kind: 'offer', expected: 5, actor: 'tablet', to: 'suite' });
  await studio.apply({ id: 'take-suite', kind: 'accept', expected: 6, actor: 'suite', offer: 'to-suite' });
  const final = await studio.apply({
    id: 'final', kind: 'submit', expected: 7, actor: 'suite', outputs: { render: 'train-master' },
  });
  const onDisk = await studio.status();
  assert.deepEqual(onDisk.inputs, { assignment: 'train', reviewAll: false, minScore: 70 });
  assert.equal(onDisk.completed, true);
  assert.equal(onDisk.owner, 'suite');
  assert.equal(onDisk.stage, null);
  assert.deepEqual(onDisk.results.map(({ stage, actor, rule, target }) => [stage, actor, rule, target]), [
    ['ingest', 'phone', 1, 'review'],
    ['review', 'tablet', 1, 'master'],
    ['master', 'suite', null, 'done'],
  ]);
  assert.equal(onDisk.results[2].outputs.render, 'train-master');
  assert.equal(onDisk.head, final.event);
  assert.equal(onDisk.history.length, 8);
  const retry = await studio.apply({ ...review, outputs: { approved: true, score: 70 } });
  assert.equal(retry.event, reviewed.event);
  assert.equal(retry.owner, 'tablet');
  assert.equal(retry.completed, false);
  assert.equal(retry.replayed, true);
  assert.equal((await readdir(studio.journal)).length, 8);
});

test('fallback depends on actual input, with a terminal hold decision retained after restart', async (t) => {
  const studio = await sandbox(t);
  await studio.apply({ ...openOperation, inputs: { assignment: 'bridge', minScore: 90, reviewAll: true } });
  const submitted = await studio.apply({ ...ingestOperation, outputs: { asset: 'clip-2', needsReview: false } });
  assert.equal(submitted.stage, 'review');
  await studio.apply(reviewOffer);
  await studio.apply(acceptReview);
  const review = {
    id: 'short', kind: 'submit', expected: 4, actor: 'tablet', outputs: { score: 89, approved: true },
  };
  const plan = await studio.preview(review);
  assert.equal(plan.decision.rule, null);
  assert.equal(plan.decision.evaluated[0].matched, false);
  assert.equal(plan.decision.next.stage, 'hold');
  assert.equal(plan.decision.next.needsHandoff, false);
  await studio.apply(review);
  await studio.apply({ id: 'note', kind: 'submit', expected: 5, actor: 'tablet', outputs: { reason: 'reshoot' } });
  const result = await inspect(studio.journal, release);
  assert.equal(result.results.at(-1).outputs.reason, 'reshoot');
  assert.equal(result.results.at(-2).target, 'hold');
  assert.equal(result.revision, 6);
});

test('active offer binds destination and freezes all holder writes until settled', async (t) => {
  const studio = await sandbox(t);
  await studio.apply(openOperation);
  await studio.apply(ingestOperation);
  await assert.rejects(studio.apply({ ...reviewOffer, to: 'phone' }), { code: 'HANDOFF' });
  await studio.apply(reviewOffer);
  await assert.rejects(studio.apply({ ...acceptReview, actor: 'suite' }), { code: 'OWNERSHIP' });
  await assert.rejects(studio.apply({ ...acceptReview, offer: 'unknown' }), { code: 'HANDOFF' });
  await assert.rejects(studio.apply({
    id: 'wrong-cancel', kind: 'cancel', expected: 3, actor: 'tablet', offer: reviewOffer.id,
  }), { code: 'OWNERSHIP' });
  await assert.rejects(studio.apply({ ...reviewOffer, id: 'parallel-offer', expected: 3 }), { code: 'HANDOFF' });
  await assert.rejects(studio.apply({
    id: 'blocked', kind: 'submit', expected: 3, actor: 'phone', outputs: {},
  }), { code: 'HANDOFF' });
  const canceled = await studio.apply({
    id: 'cancel', kind: 'cancel', expected: 3, actor: 'phone', offer: reviewOffer.id,
  });
  assert.equal(canceled.owner, 'phone');
  assert.equal(canceled.pending, null);
  await assert.rejects(studio.apply({ ...acceptReview, expected: 4 }), { code: 'HANDOFF' });
  const after = await studio.status();
  assert.equal(after.revision, 4);
  assert.equal(after.history.length, 4);
});

test('invalid inputs and wrong owners cannot consume revisions or request IDs', async (t) => {
  const studio = await sandbox(t);
  await assert.rejects(studio.status(), { code: 'STATE' });
  await assert.rejects(studio.apply({ ...openOperation, actor: 'tablet' }), { code: 'PLACEMENT' });
  await assert.rejects(studio.apply({ ...openOperation, expected: 1 }), { code: 'REVISION' });
  await assert.rejects(studio.apply({ ...openOperation, inputs: { minScore: 90 } }), { code: 'FIELDS' });
  await assert.rejects(studio.apply({ ...openOperation, inputs: { assignment: 'a', reviewAll: 'true' } }),
    { code: 'FIELDS' });
  await studio.apply(openOperation);
  await assert.rejects(studio.apply({ ...ingestOperation, actor: 'tablet' }), { code: 'OWNERSHIP' });
  await assert.rejects(studio.apply({ ...ingestOperation, outputs: { asset: 'clip' } }), { code: 'FIELDS' });
  await assert.rejects(studio.apply({ ...ingestOperation, outputs: { asset: 'clip', needsReview: 0 } }), { code: 'FIELDS' });
  assert.equal((await studio.status()).revision, 1);
  await studio.apply(ingestOperation);
  await assert.rejects(studio.apply({ ...ingestOperation, outputs: { asset: 'other', needsReview: true } }),
    { code: 'REUSED_ID' });
  await assert.rejects(studio.preview(reviewOffer), { code: 'REQUEST' });
  await assert.rejects(studio.preview(ingestOperation), { code: 'REUSED_ID' });
});

test('competing different submissions claim a single immutable revision', async (t) => {
  const studio = await sandbox(t);
  await studio.apply(openOperation);
  const left = { ...ingestOperation, id: 'left' };
  const right = { ...ingestOperation, id: 'right', outputs: { asset: 'other', needsReview: false } };
  const attempts = await Promise.allSettled([studio.apply(left), studio.apply(right)]);
  const winner = attempts.findIndex(({ status }) => status === 'fulfilled');
  assert.ok(winner === 0 || winner === 1);
  assert.equal(attempts[1 - winner].reason.code, 'REVISION');
  const status = await studio.status();
  assert.equal(status.revision, 2);
  assert.equal(status.head, attempts[winner].value.event);
  assert.equal(status.results[0].operation, [left, right][winner].id);
  assert.equal((await readdir(studio.journal)).length, 2);
  const acknowledged = await studio.apply([left, right][winner]);
  assert.equal(acknowledged.replayed, true);
  assert.equal(acknowledged.event, status.head);
});

test('identical concurrent opens return the same event and leave one slot', async (t) => {
  const studio = await sandbox(t);
  const [first, second] = await Promise.all([studio.apply(openOperation), studio.apply(openOperation)]);
  assert.equal(first.event, second.event);
  assert.equal(Number(first.replayed) + Number(second.replayed), 1);
  assert.equal((await studio.status()).revision, 1);
  assert.deepEqual(await readdir(studio.journal), ['00000001.event.json']);
});

test('incomplete temp data is ignored while the last published receipt stays valid', async (t) => {
  const studio = await sandbox(t);
  const opened = await studio.apply(openOperation);
  await writeFile(join(studio.journal, '.pending-stopped'), 'uncommitted partial write');
  const resumed = await studio.status();
  assert.equal(resumed.head, opened.event);
  assert.equal(resumed.revision, 1);
  assert.equal((await studio.apply(ingestOperation)).revision, 2);
  assert.equal((await studio.status()).history.length, 2);
});

test('damaged committed contents and missing committed prefixes fail closed', async (t) => {
  const studio = await sandbox(t);
  await studio.apply(openOperation);
  await studio.apply(ingestOperation);
  const path = studio.file(2);
  const event = JSON.parse(await readFile(path, 'utf8'));
  event.operation.outputs.asset = 'unrecorded';
  await writeFile(path, canonical(event) + '\n');
  await assert.rejects(studio.status(), /digest mismatch at sequence 2/);
  await assert.rejects(studio.apply(reviewOffer), { code: 'JOURNAL' });
  await unlink(studio.file(1));
  await assert.rejects(studio.status(), /missing event 1/);
});

test('a structurally sound event hash still requires the same semantic receipt', async (t) => {
  const studio = await sandbox(t);
  await studio.apply(openOperation);
  await studio.apply(ingestOperation);
  const path = studio.file(2);
  const { hash, ...body } = JSON.parse(await readFile(path, 'utf8'));
  assert.equal(body.receipt.stage, 'review');
  body.receipt.stage = 'master';
  const forged = { ...body, hash: digest(body) };
  assert.notEqual(forged.hash, hash);
  await writeFile(path, canonical(forged) + '\n');
  await assert.rejects(studio.status(), /receipt differs from replay/);
});

test('another compatible-looking release cannot read or resume an existing journal', async (t) => {
  const studio = await sandbox(t);
  await studio.apply(openOperation);
  const revised = compile(source.replace('1.2.0', '1.2.1'), fleet);
  await assert.rejects(inspect(studio.journal, revised), { code: 'RELEASE' });
  await assert.rejects(transact(studio.journal, revised, ingestOperation), { code: 'RELEASE' });
  assert.equal((await studio.status()).release, release.id);
  assert.equal((await studio.status()).revision, 1);
});
