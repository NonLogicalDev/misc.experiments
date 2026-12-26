import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

// Only paths from the local producer are passed to the decoder. The browser
// selects a scene and a non-negative frame number.
export function referenceRequest(loaded, frame) {
  const ref = loaded?.scene.reference;
  if (!ref?.dataset || !ref.calibration || !ref.file || !loaded.scene.trajectory?.poses) return null;
  if (!Number.isSafeInteger(frame) || frame < 0) return null;
  const path = loaded.resolveScene;
  return {
    source: path(ref.file),
    dataset: path(ref.dataset),
    calibration: path(ref.calibration),
    poses: path(loaded.scene.trajectory.poses),
    n: frame,
  };
}

function decoder() {
  const script = fileURLToPath(new URL('../native-sfm/reference_frames.py', import.meta.url));
  const worker = spawn(
    'uv',
    [
      'run',
      '--no-project',
      '--offline',
      '--python',
      '3.14',
      '--with',
      'numpy==2.5.4',
      '--with',
      'scipy==1.18.1',
      '--with',
      'opencv-python-headless==5.0.0.93',
      'python',
      '-B',
      script,
    ],
    { stdio: ['pipe', 'pipe', 'inherit'] },
  );
  const lines = createInterface({ input: worker.stdout });
  let pending;
  const failed = () => {
    pending?.reject(new Error('Reference decoder stopped'));
    pending = null;
  };
  worker.on('error', failed);
  worker.stdin.on('error', failed);
  worker.on('exit', failed);
  lines.on('line', (line) => {
    try {
      pending?.resolve(JSON.parse(line));
    } catch (error) {
      pending?.reject(error);
    }
    pending = null;
  });
  return {
    read(key) {
      return new Promise((resolve, reject) => {
        if (!worker.stdin.writable) return reject(new Error('Decoder unavailable'));
        pending = { resolve, reject };
        worker.stdin.write(key + '\n');
      });
    },
    close() {
      worker.stdin.end();
    },
  };
}

export function referenceServer(reader, createDecoder = decoder) {
  const cache = new Map();
  let worker,
    queue = Promise.resolve();
  async function send(req, res) {
    const query = new URL(req.url, 'http://localhost').searchParams;
    const loaded = await reader.loadScene(query.get('scene')).catch(() => null);
    const request = referenceRequest(loaded, query.get('frame') ? Number(query.get('frame')) : null);
    if (!request) {
      res.statusCode = 404;
      return res.end();
    }
    const key = JSON.stringify(request);
    // Serialize seeks and skip requests superseded while the timeline moved.
    const next = queue.then(async () => {
      if (res.destroyed) return;
      let image = cache.get(key);
      if (!image) {
        worker ??= createDecoder();
        const result = await worker.read(key);
        if (!result.jpeg) {
          res.statusCode = 404;
          return res.end();
        }
        image = { bytes: Buffer.from(result.jpeg, 'base64'), video: result.video, basis: result.basis };
      }
      cache.delete(key);
      cache.set(key, image);
      if (cache.size > 12) cache.delete(cache.keys().next().value);
      if (res.destroyed) return;
      res.setHeader('Content-Type', 'image/jpeg');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Reference-Basis', JSON.stringify(image.basis));
      res.setHeader('X-Reference-Source', image.video ? 'video' : 'dataset');
      res.end(image.bytes);
    });
    queue = next.catch(() => {
      worker?.close();
      worker = null;
    });
    return next;
  }
  return {
    send,
    close() {
      worker?.close();
      cache.clear();
    },
  };
}
