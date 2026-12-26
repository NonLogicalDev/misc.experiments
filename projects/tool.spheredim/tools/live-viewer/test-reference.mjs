import assert from 'node:assert/strict';
import { Quaternion, Vector3 } from 'three';
import { referenceRequest, referenceServer } from './reference.mjs';
import { referenceRotation } from './reference-view.mjs';

const axes = [1, 0, 0, 0, 0, 1, 0, -1, 0];
const align = new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), new Vector3(0, 1, 0));
const look = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2);
const rotation = referenceRotation(axes, align, new Quaternion());
const center = new Vector3(0, 0, -1);
assert.ok(
  center
    .clone()
    .applyMatrix3(rotation)
    .distanceTo(new Vector3(0, 0, 1)) < 1e-8,
);
assert.ok(new Vector3(0, 1, 0).applyMatrix3(rotation).distanceTo(new Vector3(0, -1, 0)) < 1e-8);
assert.ok(
  center
    .clone()
    .applyMatrix3(referenceRotation(axes, align, look))
    .distanceTo(new Vector3(-1, 0, 0)) < 1e-8,
);
const roll = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 0.71);
assert.ok(
  referenceRotation(axes, roll.clone().multiply(align), roll.clone().multiply(look)).elements.every(
    (x, i) => Math.abs(x - referenceRotation(axes, align, look).elements[i]) < 1e-8,
  ),
);
const profile = {
  scene: {
    trajectory: { poses: 'poses.json' },
    reference: { dataset: 'train', file: 'video.insv', calibration: 'lens.json' },
  },
  resolveScene: (name) => '/scene/' + name,
};
assert.equal(referenceRequest(profile, -1), null);
assert.equal(referenceRequest(profile, 0).source, '/scene/video.insv');
assert.equal(referenceRequest({ scene: { reference: { file: 'clip.mp4' } } }, 0), null);
let reads = 0,
  closed = false;
const server = referenceServer({ loadScene: async (id) => (id === 'test' ? profile : null) }, () => ({
  async read(key) {
    reads++;
    return { jpeg: Buffer.from(String(JSON.parse(key).n)).toString('base64'), basis: axes, video: true };
  },
  close() {
    closed = true;
  },
}));
async function frame(n, scene = 'test', destroyed = false) {
  const res = {
    destroyed,
    headers: {},
    setHeader(key, value) {
      this.headers[key] = value;
    },
    end(body) {
      this.body = body?.toString();
    },
  };
  await server.send({ url: '/?scene=' + scene + '&frame=' + n }, res);
  return res;
}
assert.equal((await frame(3, 'missing')).statusCode, 404);
assert.equal((await frame('../a')).statusCode, 404);
await frame(44, 'test', true);
const [a, b] = await Promise.all([frame(33), frame(33)]);
assert.equal(reads, 1);
assert.equal(a.body, '33');
assert.equal(b.headers['X-Reference-Source'], 'video');
assert.deepEqual(JSON.parse(a.headers['X-Reference-Basis']), axes);
for (let i = 0; i < 12; i++) await frame(i);
await frame(33);
assert.equal(reads, 14);
server.close();
assert.ok(closed);
console.log('PASS reference reprojection, orientation, canceled seeks and bounded frame cache');
