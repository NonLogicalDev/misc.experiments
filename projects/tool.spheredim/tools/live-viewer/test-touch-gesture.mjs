import assert from 'node:assert/strict';
import { PerspectiveCamera, Vector3 } from 'three';
import { touchGesture, pairedMotion, rotateView, zoomFov, wheelMotion } from './touch-gesture.mjs';

const g = touchGesture();
assert.equal(g.down(1, 10, 20), 1);
assert.deepEqual(g.move(1, 20, 25), { count: 1, from: { x: 10, y: 20 }, to: { x: 20, y: 25 }, scale: 1 });
assert.equal(g.down(2, 100, 25), 2);
let p = g.move(2, 120, 25);
assert.deepEqual(p.from, { x: 60, y: 25 });
assert.deepEqual(p.to, { x: 70, y: 25 });
assert.equal(p.scale, 1.25);
assert.equal(g.up(2), 1);
assert.deepEqual(g.move(1, 21, 26), { count: 1, from: { x: 20, y: 25 }, to: { x: 21, y: 26 }, scale: 1 });
g.clear();
assert.deepEqual(g.ids(), []);
assert.equal(g.move(1, 0, 0), null);
console.log('PASS touch transitions, paired drag and pinch, cancellation');

const rect = { width: 640, height: 480, left: 0, top: 0 };
const pair = pairedMotion();
g.down(1, 20, 40);
g.down(2, 80, 40);
pair.add(g.move(1, 5, 40));
pair.add(g.move(2, 95, 40));
const pinch = pair.take();
assert.equal(pinch.dx, 0);
assert.equal(pinch.dy, 0);
assert.equal(pinch.scale, 1.5);
const zoom = zoomFov(55, pinch.scale);
assert.ok(zoom < 55);
assert.ok(Math.abs(zoomFov(zoom, 1 / pinch.scale) - 55) < 1e-8);
assert.equal(zoomFov(55, 100), 10);
assert.equal(zoomFov(55, 0.01), 115);
pair.add(g.move(1, 12, 60));
pair.add(g.move(2, 118, 60));
const both = pair.take();
assert.equal(both.dx, 15);
assert.equal(both.dy, 20);
assert.ok(both.scale > 1);
for (const rotationMode of ['free', 'turntable']) {
  for (const [viewMode, centerMode] of [
    ['track', 'point'],
    ['orbit', 'point'],
    ['orbit', 'pivot'],
  ]) {
    const camera = new PerspectiveCamera(55, 2, 0.1, 1000);
    camera.position.set(1, 2, 3);
    const target = new Vector3(1, 2, 2);
    const options = { rotationMode, viewMode, centerMode, pivotDistance: 1 };
    rotateView(camera, target, pinch, options, rect);
    assert.equal(camera.quaternion.w, 1);
    rotateView(camera, target, both, options, rect);
    assert.ok(camera.quaternion.w < 1);
    assert.ok(Math.abs(camera.position.distanceTo(target) - 1) < 1e-8);
    if (centerMode === 'pivot') {
      assert.deepEqual(target.toArray(), [1, 2, 2]);
      assert.notDeepEqual(camera.position.toArray(), [1, 2, 3]);
    } else assert.deepEqual(camera.position.toArray(), [1, 2, 3]);
    assert.ok(camera.getWorldDirection(new Vector3()).add(camera.position).distanceTo(target) < 1e-8);
  }
}
const scroll = { deltaMode: 0, deltaX: 0, deltaY: 22 };
assert.equal(wheelMotion(scroll).dy, -22);
assert.equal(wheelMotion({ ...scroll, deltaX: 11 }).dx, -11);
assert.ok(wheelMotion({ ...scroll, ctrlKey: true, deltaY: -5 }).scale > 1);
assert.ok(wheelMotion({ ...scroll, deltaMode: 1, deltaY: 3 }).scale < 1);
assert.ok(wheelMotion({ ...scroll, deltaY: 100 }).scale < 1);
console.log(
  'PASS two-finger rotation around fixed camera or pivot, simultaneous zoom, FOV limits and trackpad',
);
