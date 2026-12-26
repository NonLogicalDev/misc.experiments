import {readFile, rename, stat, unlink, writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {gunzipSync} from 'node:zlib';
import {transcodeSpz} from '@sparkjsdev/spark';
import {parseSplatHeader} from './splats.mjs';

// SPZ v3 stores signed 24-bit coordinates. Preserve precision without wrapping
// distant points in scenes whose world units vary between reconstructions.
export async function encodePreview(input, output) {
  if (resolve(input) === resolve(output) || !output.endsWith('.spz')) {
    throw Error('Choose a separate .spz output');
  }
  const before = await stat(input);
  const bytes = await readFile(input);
  const {offset, count, stride, fields} = parseSplatHeader(bytes);
  if (!count || offset + count * stride !== bytes.length) throw Error('Expected a complete vertex-only PLY');
  let extent = 0;
  for (let pos = offset; pos < bytes.length; pos += stride) {
    for (let k = 0; k < 3; k++) extent = Math.max(extent, Math.abs(bytes.readFloatLE(pos + fields[k])));
  }
  let fractionalBits = 14;
  while (fractionalBits > 0 && extent * 2 ** fractionalBits > 0x7fffff) fractionalBits--;
  if (!Number.isFinite(extent) || extent > 0x7fffff) throw Error('Position outside SPZ range');
  const {fileBytes, clippedCount} = await transcodeSpz({
    inputs: [{fileBytes: bytes, fileType: 'ply'}],
    version: 3, maxSh: 3, fractionalBits,
  });
  const decoded = gunzipSync(fileBytes);
  if (clippedCount || decoded.toString('ascii', 0, 4) !== 'NGSP' ||
      decoded.readUInt32LE(4) !== 3 || decoded.readUInt32LE(8) !== count ||
      decoded[13] !== fractionalBits) throw Error('Invalid SPZ preview');
  const after = await stat(input);
  if (before.ino !== after.ino || before.size !== after.size || before.mtimeMs !== after.mtimeMs) {
    throw Error('Checkpoint changed during encoding');
  }
  const tmp = output + '.' + process.pid + '.tmp';
  try {
    await writeFile(tmp, fileBytes, {mode: 0o600, flag: 'wx'});
    await rename(tmp, output);
  } finally {
    await unlink(tmp).catch(() => {});
  }
  return {count, fractionalBits, shDegree: decoded[12], inputBytes: bytes.length, outputBytes: fileBytes.length};
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv.length !== 4) throw Error('Usage: node encode-preview.mjs <splat.ply> <preview.spz>');
  console.log(JSON.stringify(await encodePreview(process.argv[2], process.argv[3])));
}
