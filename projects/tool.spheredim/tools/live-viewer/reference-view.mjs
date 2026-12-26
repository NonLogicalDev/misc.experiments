import * as THREE from 'three';

// Camera rays are in Three's local coordinates. Undo the scene alignment,
// then express the ray in the panorama's right/down/forward basis.
export function referenceRotation(basis, alignment, orientation, out = new THREE.Matrix3()) {
  const q = alignment.clone().invert().multiply(orientation);
  const rotation = new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(q));
  return out
    .set(...basis)
    .transpose()
    .multiply(rotation);
}

export function createReferenceView(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: false, antialias: false });
  const scene = new THREE.Scene();
  const camera = new THREE.Camera();
  const uniforms = {
    source: { value: null },
    sourceFromEye: { value: new THREE.Matrix3() },
    halfSize: { value: new THREE.Vector2() },
    panorama: { value: false },
  };
  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: `
      varying vec2 uvScreen;
      void main(){
        uvScreen=uv;
        gl_Position=vec4(position.xy,0.,1.);
      }`,
    fragmentShader: `
      uniform sampler2D source;
      uniform mat3 sourceFromEye;
      uniform vec2 halfSize;
      uniform bool panorama;
      varying vec2 uvScreen;
      void main(){
        vec2 uv=uvScreen;
        if(!panorama){
          vec3 ray=normalize(sourceFromEye*vec3((uvScreen*2.-1.)*halfSize,-1.));
          uv=vec2(.5+atan(ray.x,ray.z)/6.28318530718,.5-asin(clamp(ray.y,-1.,1.))/3.14159265359);
        }
        gl_FragColor=texture2D(source,uv);
      }`,
    depthTest: false,
    depthWrite: false,
  });
  const plane = new THREE.PlaneGeometry(2, 2);
  const quad = new THREE.Mesh(plane, material);
  quad.frustumCulled = false;
  scene.add(quad);
  let basis,
    view,
    alignment,
    dirty = true;
  const previous = new THREE.Matrix3();
  function draw() {
    if (!view || !uniforms.source.value) return;
    const aspect = uniforms.panorama.value ? 2 : view.aspect;
    const height = Math.min(
      900,
      Math.round(Math.min(canvas.clientHeight, canvas.clientWidth / aspect) * Math.min(devicePixelRatio, 2)),
    );
    if (!height) return;
    const width = Math.max(1, Math.round(height * aspect));
    const tangent = Math.tan((view.fov * Math.PI) / 360);
    const matrix = referenceRotation(basis, alignment, view.quaternion, uniforms.sourceFromEye.value);
    if (width !== canvas.width || height !== canvas.height) {
      renderer.setSize(width, height, false);
      dirty = true;
    }
    if (
      !dirty &&
      previous.equals(matrix) &&
      uniforms.halfSize.value.y === tangent &&
      uniforms.halfSize.value.x === view.aspect * tangent
    )
      return;
    previous.copy(matrix);
    uniforms.halfSize.value.set(view.aspect * tangent, tangent);
    renderer.render(scene, camera);
    dirty = false;
  }
  const observer = new ResizeObserver(draw);
  observer.observe(canvas);
  return {
    update(current, sceneAlignment) {
      view = current;
      alignment = sceneAlignment;
      draw();
    },
    panorama(enabled) {
      uniforms.panorama.value = enabled;
      dirty = true;
      draw();
    },
    image(img, axes) {
      uniforms.source.value?.dispose();
      basis = axes;
      const texture = new THREE.Texture(img);
      texture.wrapS = THREE.RepeatWrapping;
      texture.needsUpdate = true;
      uniforms.source.value = texture;
      dirty = true;
      draw();
    },
    dispose() {
      observer.disconnect();
      uniforms.source.value?.dispose();
      plane.dispose();
      material.dispose();
      renderer.dispose();
    },
  };
}
