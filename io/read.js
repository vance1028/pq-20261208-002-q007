import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

function fileFlags(refuseLink) {
  const nonBlocking = constants.O_NONBLOCK ?? 0;
  const noFollow = refuseLink ? (constants.O_NOFOLLOW ?? 0) : 0;
  return constants.O_RDONLY | nonBlocking | noFollow;
}

export async function readBoundedText(path, byteLimit, { refuseLink = false } = {}) {
  const handle = await open(path, fileFlags(refuseLink));
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error('expected a regular file: ' + path);
    if (info.size > byteLimit) throw new Error('file exceeds ' + byteLimit + ' bytes: ' + path);
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
    const buffer = Buffer.allocUnsafe(64 * 1024);
    const chunks = [];
    let remaining = byteLimit;
    for (;;) {
      const length = Math.min(buffer.length, remaining + 1);
      const { bytesRead } = await handle.read(buffer, 0, length, null);
      if (bytesRead > remaining) throw new Error('file exceeds ' + byteLimit + ' bytes: ' + path);
      if (bytesRead === 0) break;
      remaining -= bytesRead;
      chunks.push(decoder.decode(buffer.subarray(0, bytesRead), { stream: true }));
    }
    chunks.push(decoder.decode());
    return chunks.join('');
  } finally {
    await handle.close();
  }
}

export function withoutBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}
