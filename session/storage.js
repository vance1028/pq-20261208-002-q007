import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, mkdir, open, readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { readBoundedText } from '../io/read.js';
import { parseJson } from '../io/json.js';
import { canonical, digest, validDigest } from '../release/canonical.js';
import { exactKeys } from '../language/types.js';
import { SessionError } from './operations.js';

const EVENT_NAME = /^([0-9]{8})\.event\.json$/;
const EVENT_LIMIT = 4096;
const MAX_EVENT_BYTES = 2 * 1024 * 1024;
const EVENT_KEYS = ['format', 'sequence', 'release', 'previous', 'operation', 'receipt', 'hash'];

function eventName(sequence) {
  return String(sequence).padStart(8, '0') + '.event.json';
}

function corrupt(message) {
  return new SessionError('JOURNAL', 'journal: ' + message);
}

async function availableNames(directory) {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const events = [];
  for (const entry of entries) {
    const match = EVENT_NAME.exec(entry.name);
    if (!match) {
      if (entry.name.startsWith('.pending-') && entry.isFile()) continue;
      throw corrupt('unexpected entry ' + entry.name);
    }
    if (!entry.isFile()) throw corrupt('event slot is not a regular file: ' + entry.name);
    events.push({ number: Number(match[1]), name: entry.name });
  }
  if (events.length > EVENT_LIMIT) throw corrupt('event count exceeds the configured limit');
  return events.sort((a, b) => a.number - b.number);
}

async function readEvent(path) {
  const text = await readBoundedText(path, MAX_EVENT_BYTES, { refuseLink: true });
  const event = parseJson(text, path);
  if (text !== canonical(event) + '\n') throw corrupt('event is not in canonical form');
  return event;
}

export function makeEvent(sequence, release, previous, operation, receipt) {
  const body = { format: 1, sequence, release, previous, operation, receipt };
  return { ...body, hash: digest(body) };
}

export async function* readEvents(directory, release) {
  const entries = await availableNames(directory);
  let previous = null;
  let sequence = 1;
  for (const { number, name } of entries) {
    if (number !== sequence) throw corrupt('missing event ' + sequence);
    let event;
    try {
      event = await readEvent(join(directory, name));
    } catch (error) {
      if (error instanceof SessionError) throw error;
      throw corrupt('cannot read ' + name + ': ' + error.message);
    }
    if (!exactKeys(event, EVENT_KEYS) || event.sequence !== sequence ||
        event.previous !== previous || event.format !== 1 || !validDigest(event.release) ||
        !validDigest(event.hash)) {
      throw corrupt('invalid event envelope at sequence ' + sequence);
    }
    const { hash, ...body } = event;
    if (digest(body) !== hash) throw corrupt('digest mismatch at sequence ' + sequence);
    if (event.release !== release) {
      if (sequence === 1) throw new SessionError('RELEASE', 'session belongs to release ' + event.release);
      throw corrupt('release changed at sequence ' + sequence);
    }
    yield event;
    previous = hash;
    sequence++;
  }
}

export async function syncDirectory(directory) {
  if (process.platform === 'win32') return;
  const handle = await open(directory, constants.O_RDONLY);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function removePending(temporary) {
  try {
    await unlink(temporary);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

export async function commitEvent(directory, event) {
  if (event.sequence > EVENT_LIMIT) throw new SessionError('LIMIT', 'session journal is full');
  const data = canonical(event) + '\n';
  if (Buffer.byteLength(data) > MAX_EVENT_BYTES) {
    throw new SessionError('LIMIT', 'event exceeds the journal limit');
  }
  try {
    await mkdir(directory, { mode: 0o700 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  if (event.sequence === 1) await syncDirectory(join(directory, '..'));
  const temporary = join(directory, '.pending-' + randomUUID());
  const permanent = join(directory, eventName(event.sequence));
  try {
    const handle = await open(temporary, 'wx', 0o600);
    try {
      await handle.writeFile(data, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      // The link succeeds only if no other writer claimed this revision.
      await link(temporary, permanent);
    } catch (error) {
      if (error.code === 'EEXIST') return false;
      throw error;
    }
    await syncDirectory(directory);
    return true;
  } finally {
    await removePending(temporary);
  }
}
