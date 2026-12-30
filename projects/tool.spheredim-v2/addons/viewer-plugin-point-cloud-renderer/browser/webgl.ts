import { pointCloud, setPointAppearance, type PointShape, type CameraChoice, type Current } from "./points";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { PLYLoader } from "three/examples/jsm/loaders/PLYLoader.js";

export function setupWebGL(
  el: HTMLElement,
  ply: Uint8Array,
  poses: Uint8Array,
  pointSize: number,
  showTrack: Current<boolean>,
  choice: Current<CameraChoice>,
  onFov: (degrees: number) => void,
  bindOrbitLook: (
    canvas: HTMLElement,
    camera: THREE.PerspectiveCamera,
    controls: OrbitControls,
    setFov: (degrees: number) => void,
  ) => () => void,
  transform?: number[],
) {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setClearColor(0x101923);
  el.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 1, 0.01, 100000);
  camera.up.set(0, 0, 1);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = false;
  const geometry = new PLYLoader().parse(ply.slice().buffer);
  const points = pointCloud(geometry, pointSize, 0x91c9bd, true);
  if (transform)
    points.applyMatrix4(new THREE.Matrix4().fromArray(transform).transpose());
  scene.add(points);
  const json = JSON.parse(new TextDecoder().decode(poses));
  if (!Array.isArray(json.positions))
    throw Error("Pose asset has no positions array");
  const vectors = json.positions
    .filter((p: unknown) => Array.isArray(p) && p.length >= 3)
    .map((p: number[]) => new THREE.Vector3(p[0], p[1], p[2]));
  const path = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints(vectors),
    new THREE.LineBasicMaterial({ color: 0xa995ed }),
  );
  const markers = new THREE.Points(
    path.geometry,
    new THREE.PointsMaterial({
      size: 4,
      color: 0xc1a5ff,
      sizeAttenuation: false,
      depthTest: false,
    }),
  );
  const playhead = new THREE.Points(
    new THREE.BufferGeometry().setFromPoints([new THREE.Vector3()]),
    new THREE.PointsMaterial({
      size: 10,
      color: 0xffc34a,
      sizeAttenuation: false,
      depthTest: false,
    }),
  );
  playhead.renderOrder = 2;
  scene.add(path, markers, playhead);
  const bounds = new THREE.Box3();
  bounds.expandByObject(points);
  bounds.expandByObject(path);
  const center = bounds.isEmpty()
    ? new THREE.Vector3()
    : bounds.getCenter(new THREE.Vector3());
  const radius = bounds.isEmpty()
    ? 1
    : Math.max(bounds.getSize(new THREE.Vector3()).length(), 1);
  controls.target.copy(center);
  camera.position
    .copy(center)
    .add(new THREE.Vector3(radius * 0.6, -radius * 0.9, radius * 0.6));
  camera.near = Math.max(radius / 10000, 0.001);
  camera.far = radius * 100;
  camera.updateProjectionMatrix();
  controls.update();
  let frame = 0,
    disposed = false;
  const invalidate = () => {
    if (!frame && !disposed)
      frame = requestAnimationFrame(() => {
        frame = 0;
        const { index, connected, follow } = choice.current;
        path.visible = connected && showTrack.current;
        markers.visible = showTrack.current;
        playhead.visible = !!vectors[index] && showTrack.current;
        if (vectors[index]) playhead.position.copy(vectors[index]);
        const orbit = camera.position.clone();
        if (follow && vectors[index]) camera.position.copy(vectors[index]);
        renderer.render(scene, camera);
        camera.position.copy(orbit);
      });
  };
  const releaseTouch = bindOrbitLook(
    renderer.domElement,
    camera,
    controls,
    (degrees) => {
      camera.fov = degrees;
      onFov(degrees);
      camera.updateProjectionMatrix();
      invalidate();
    },
  );
  controls.addEventListener("change", invalidate);
  const resize = () => {
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    const width = Math.max(el.clientWidth, 1),
      height = Math.max(el.clientHeight, 1);
    renderer.setSize(width, height);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    invalidate();
  };
  const observer = new ResizeObserver(resize);
  observer.observe(el);
  window.addEventListener("resize", resize);
  resize();
  return {
    invalidate,
    setPoints(size: number, shape: PointShape) {
      setPointAppearance(points.material, size, shape);
      invalidate();
    },
    dispose() {
      disposed = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", resize);
      controls.removeEventListener("change", invalidate);
      releaseTouch();
      controls.dispose();
      geometry.dispose();
      (points.material as THREE.Material).dispose();
      markers.material.dispose();
      playhead.material.dispose();
      playhead.geometry.dispose();
      path.geometry.dispose();
      (path.material as THREE.Material).dispose();
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}
