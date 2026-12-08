import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { parseJson } from '../io/json.js';
import { readBoundedText } from '../io/read.js';

const execute = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));
const source = join(root, 'examples', 'field-cut.stage');
const fleet = join(root, 'examples', 'studio-fleet.json');

function run(...args) {
  return execute(process.execPath, ['bin/stagecraft.js', ...args], { cwd: root });
}

async function workspace(t) {
  const path = await mkdtemp(join(tmpdir(), 'stagecraft-cli-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

test('JSON boundaries identify duplicate keys after unescaping with input line position', () => {
  const raw = '{\r\n "actor": "tablet",\r\n "\\u0061ctor": "suite"\r\n}';
  assert.throws(() => parseJson(raw, 'request.json'), /request\.json:3:2: duplicate JSON key "actor"/);
  assert.throws(() => parseJson('{"top":{"x":true,"x":false}}', 'file'), /duplicate JSON key "x"/);
  const separate = parseJson('[{"x":1},{"x":2}]', 'file');
  assert.deepEqual(separate, [{ x: 1 }, { x: 2 }]);
  assert.deepEqual(parseJson('{"__proto__":1}', 'file'), JSON.parse('{"__proto__":1}'));
});

test('JSON integer and text framing is checked without accepting lossy values', () => {
  assert.deepEqual(parseJson('[0,-0,-9007199254740991,9007199254740991,null,true,false]', 'input'),
    [0, 0, Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, null, true, false]);
  for (const invalid of ['1.0', '5e1', '-2E+4']) {
    assert.throws(() => parseJson(invalid, 'input'), /must use an integer literal/);
  }
  for (const invalid of ['9007199254740992', '-9007199254740992']) {
    assert.throws(() => parseJson(invalid, 'input'), /safe range/);
  }
  for (const invalid of ['[0,]', '{"x":null,}', 'truefalse', '["\u0001"]']) {
    assert.throws(() => parseJson(invalid, 'input'), /^JsonInputError: input:1:/);
  }
  assert.throws(() => parseJson('"\\uD800"', 'input'), /unpaired Unicode surrogate/);
  assert.throws(() => parseJson('['.repeat(40) + ']'.repeat(40), 'input'), /nests too deeply/);
});

test('text reader keeps multibyte characters that cross chunk boundaries', async (t) => {
  const path = await workspace(t);
  const file = join(path, 'label');
  const text = 'a'.repeat(65535) + '创作图🎬';
  await writeFile(file, text);
  assert.equal(await readBoundedText(file, Buffer.byteLength(text)), text);
  await assert.rejects(readBoundedText(file, Buffer.byteLength(text) - 1), /file exceeds/);
  await assert.rejects(readBoundedText(path, 10000), /expected a regular file/);
  await writeFile(file, Buffer.from([0xc3, 0x28]));
  await assert.rejects(readBoundedText(file, 100), /not valid for encoding utf-8/);
});

test('failed compile leaves previous release bytes untouched', async (t) => {
  const path = await workspace(t);
  const release = join(path, 'release.bundle.json');
  const first = await run('compile', source, fleet, release);
  const previous = await readFile(release, 'utf8');
  const broken = join(path, 'broken.stage');
  const text = await readFile(source, 'utf8');
  await writeFile(broken, text.replace('otherwise master;', 'otherwise missing;'));
  await assert.rejects(run('compile', broken, fleet, release), (error) => {
    assert.equal(error.code, 1);
    assert.equal(error.stdout, '');
    assert.match(error.stderr, /broken\.stage:12:15: unknown stage missing/);
    return true;
  });
  assert.equal(await readFile(release, 'utf8'), previous);
  const explained = await run('explain', release);
  assert.equal(JSON.parse(first.stdout).id, JSON.parse(explained.stdout).id);
});

test('normal command accepts a BOM and enforces strict operation documents before journal creation', async (t) => {
  const temporary = await workspace(t);
  const release = join(temporary, 'field.bundle.json');
  const journal = join(temporary, 'workflow.journal');
  const request = join(temporary, 'request.json');
  await run('compile', source, fleet, release);
  await writeFile(request,
    '{"id":"open","kind":"open","expected":0,"actor":"tablet","actor":"phone","inputs":{"assignment":"file"}}');
  await assert.rejects(run('apply', release, journal, request), (error) => {
    assert.match(error.stderr, /duplicate JSON key "actor"/);
    return true;
  });
  await assert.rejects(run('inspect', release, journal), (error) => {
    assert.match(error.stderr, /STATE: session has not been opened/);
    return true;
  });
  await writeFile(request,
    '\uFEFF{"id":"open","kind":"open","expected":0,"actor":"phone","inputs":{"assignment":"file"}}');
  const opened = JSON.parse((await run('apply', release, journal, request)).stdout);
  assert.equal(opened.revision, 1);
  assert.equal(opened.owner, 'phone');
  await writeFile(request,
    '{"id":"cut","kind":"submit","expected":1,"actor":"phone","outputs":{"asset":"take","needsReview":false}}');
  const plan = JSON.parse((await run('preview', release, journal, request)).stdout);
  assert.equal(plan.decision.target, 'master');
  assert.equal(plan.basedOnEvent, opened.event);
  const state = JSON.parse((await run('inspect', release, journal)).stdout);
  assert.equal(state.revision, 1);
  assert.equal(state.stage, 'ingest');
  const result = JSON.parse((await run('apply', release, journal, request)).stdout);
  assert.equal(result.revision, 2);
  assert.equal(result.stage, plan.decision.target);
});
