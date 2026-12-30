import type { CameraTable } from "../../plugins/scene/pointLayers";
import { useState, useEffect, useRef } from "react";
import { referencePhotoUrl } from "../scene/referencePhoto";
import { useViewer } from "../workspace";

import { canProject, uprightTurns } from "./referenceProjection";
import "./reference.css";

type Props = {
  records?: CameraTable;
  id: string;
  index: number;
} & (
  | { sourceOnly: true; follow?: never; read?: never }
  | {
      sourceOnly?: false;
      follow: boolean;
      read: () => Record<string, unknown> | null;
    }
);

export function Reference({
  records,
  id,
  index,
  follow = false,
  read,
  sourceOnly,
}: Props) {
  const [aligned, setAligned] = useState(follow);

  const [frame, setFrame] = useState<{
    url: string;
    image?: HTMLImageElement;
  }>();
  const [outside, setOutside] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const outline = useRef<HTMLSpanElement>(null);
  const live = useRef(read);
  live.current = read;
  const pose = records?.cameraPoses[index];
  const { project: snapshot } = useViewer();
  const url = referencePhotoUrl(id, index, pose?.reference, snapshot.artifacts);
  const image = url && frame?.url === url ? frame.image : undefined;
  const available = canProject(pose);
  const project = aligned && available;
  useEffect(() => setAligned(follow), [follow]);

  useEffect(() => {
    if (!url) return;
    const img = new Image();
    img.onload = () => setFrame({ url, image: img });
    img.onerror = () => setFrame({ url });
    const timer = setTimeout(() => {
      img.src = url;
    }, 80);
    return () => {
      clearTimeout(timer);
      img.onload = img.onerror = null;
      img.removeAttribute("src");
    };
  }, [url]);

  useEffect(() => {
    setOutside(false);
    const target = canvas.current;
    const context = target?.getContext("2d");
    if (!image || !target || !context) return;
    const w = image.naturalWidth,
      h = image.naturalHeight;
    if (!project || !pose) {
      const turns = uprightTurns(pose, records?.up);
      target.width = turns % 2 ? h : w;
      target.height = turns % 2 ? w : h;
      context.translate(target.width / 2, target.height / 2);
      context.rotate((turns * Math.PI) / 2);
      context.drawImage(image, -w / 2, -h / 2);
      return;
    }
    const source = document.createElement("canvas");
    source.width = w;
    source.height = h;
    const sourceContext = source.getContext("2d")!;
    sourceContext.drawImage(image, 0, 0);
    const pixels = new Uint32Array(
      sourceContext.getImageData(0, 0, w, h).data.buffer,
    );
    source.width = source.height = 0;
    const worker = new Worker(
      new URL("./reference.worker.ts", import.meta.url),
      { type: "module" },
    );
    worker.postMessage({ pose, pixels, width: w, height: h }, [pixels.buffer]);
    let busy = false,
      previous = "",
      raf = 0;
    worker.onmessage = ({ data: { pixels, width, height, hits, frame } }) => {
      if (target.width !== width || target.height !== height) {
        target.width = width;
        target.height = height;
      }
      context.putImageData(
        new ImageData(new Uint8ClampedArray(pixels.buffer), width, height),
        0,
        0,
      );
      if (outline.current) {
        outline.current.style.width = frame.width * 100 + "%";
        outline.current.style.height = frame.height * 100 + "%";
      }
      setOutside(!hits);
      busy = false;
    };
    worker.onerror = () => setAligned(false);
    function update() {
      raf = requestAnimationFrame(update);
      if (busy) return;
      const view = live.current?.();
      if (
        !view ||
        !Array.isArray(view.quaternion_xyzw) ||
        typeof view.aspect !== "number" ||
        !(view.aspect > 0)
      )
        return;
      const { clientWidth, clientHeight } = target!;
      if (!clientWidth || !clientHeight) return;
      const scale = Math.min(
        devicePixelRatio,
        1.5,
        800 / clientWidth,
        640 / clientHeight,
      );
      const width = Math.max(1, Math.round(clientWidth * scale));
      const height = Math.max(1, Math.round(clientHeight * scale));
      const key = [
        ...view.quaternion_xyzw,
        view.fov_degrees,
        view.aspect,
        width,
        height,
      ].join();
      if (key === previous) return;
      previous = key;
      busy = true;
      worker.postMessage({ view, width, height });
    }
    update();
    return () => {
      cancelAnimationFrame(raf);
      worker.terminate();
    };
  }, [image, project, pose, records]);
  return (
    <>
      <div className="reference-preview">
        {image ? (
          <canvas
            ref={canvas}
            key={url}
            aria-label={
              project ? "Reference aligned to view" : "Source photograph"
            }
          />
        ) : (
          <span>
            {!url || frame?.url === url ? "Reference unavailable" : "Seeking…"}
          </span>
        )}
        {project && image && (
          <span
            className="reference-viewport"
            ref={outline}
            aria-hidden="true"
          />
        )}
        {project && outside && image && (
          <span className="reference-empty">Outside camera view</span>
        )}
      </div>
      {!sourceOnly && (
        <div className="reference-heading">
          <strong>
            {pose?.sourceFrame != null
              ? "Frame " + pose.sourceFrame
              : "Pose " + (index + 1)}
          </strong>
          {available && (
            <div
              className="reference-mode"
              role="group"
              aria-label="Reference framing"
            >
              <button aria-pressed={project} onClick={() => setAligned(true)}>
                Aligned
              </button>
              <button aria-pressed={!project} onClick={() => setAligned(false)}>
                Source
              </button>
            </div>
          )}
        </div>
      )}
    </>
  );
}
