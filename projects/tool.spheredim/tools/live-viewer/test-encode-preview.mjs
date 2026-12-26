import assert from 'node:assert/strict';
import {test} from 'node:test';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readFile, writeFile, mkdtemp, rm} from 'node:fs/promises';
import {gunzipSync} from 'node:zlib';
import {encodePreview} from './encode-preview.mjs';

test('SPZ adapts fixed point precision and preserves the previous preview on bad input', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'spheredim-encode-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const src = join(dir, 'splat.ply');
  const dest = join(dir, 'preview.spz');
  const props = 'x y z nx ny nz f_dc_0 f_dc_1 f_dc_2 opacity scale_0 scale_1 scale_2 rot_0 rot_1 rot_2 rot_3';
  const header = Buffer.from(['ply', 'format binary_little_endian 1.0', 'element vertex 1',
    ...props.split(' ').map(p => 'property float ' + p), 'end_header', ''].join('\n'));
  const fields = new Float32Array([720, -41, 0.125, 0, 0, 0, .1, .2, .3, .8, -4, -4, -4, 1, 0, 0, 0]);
  await writeFile(src, Buffer.concat([header, Buffer.from(fields.buffer)]));
  const meta = await encodePreview(src, dest);
  const data = gunzipSync(await readFile(dest));
  assert.equal(meta.count, 1);
  assert.equal(meta.fractionalBits, 13);
  for (let i = 0; i < 3; ++i) assert.equal(data.readIntLE(16 + i * 3, 3) / 8192, fields[i]);
  await writeFile(src, header);
  await assert.rejects(encodePreview(src, dest), /complete/);
  assert.deepEqual(gunzipSync(await readFile(dest)), data);
});
