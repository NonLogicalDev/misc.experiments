import { cameraURL } from "./cameraLink";
import { useEffect, useState } from "react";
import {
  Check,
  Copy,
  Image as Photo,
  ChevronDown,
  ChevronUp,
} from "lucide-react";
import { ArtifactButton } from "./ArtifactPanel";
import { Reference } from "./Reference";
import { copyText } from "../client/copy";
import type { Cloud } from "../scene/pointLayers";

type Props = {
  project: string;
  checkpoint?: string;
  artifact: string;
  targets?: { id: string; title: string }[];
  activeLayer?: Cloud;
  layers?: Cloud[];
  switchTarget: (id: string) => void;
  port: string;
  format: string;
  cameraId?: string;
  index: number;
  follow: boolean;
  read: () => Record<string, unknown> | null;
};
export function ModelActions({
  project,
  checkpoint,
  artifact,
  targets,
  activeLayer,
  layers,
  switchTarget,
  port,
  format,
  cameraId,
  index,
  follow,
  read,
}: Props) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [manual, setManual] = useState("");
  useEffect(() => {
    setCopied(false);
    setManual("");
  }, [artifact]);
  useEffect(() => {
    if (copied) {
      const timer = setTimeout(() => setCopied(false), 1600);
      return () => clearTimeout(timer);
    }
  }, [copied]);
  async function copy() {
    const camera = read();
    if (!camera) return;
    const text =
      "SphereDim view info (v2)\n" +
      JSON.stringify(
        {
          schema: "spheredim-view-info-v2",
          url: cameraURL(location.href, camera),
          project,
          checkpoint,
          artifact,
          port,
          format,
          ...(activeLayer
            ? {
                active_layer: activeLayer.id,
                layers: layers?.map((l) => ({
                  id: l.id,
                  artifact: l.artifact,
                  poses: l.cameraId,
                  world_from_layer: l.matrix,
                })),
              }
            : {}),
          track: cameraId ? { artifact: cameraId, index, follow } : null,
          camera: {
            coordinate_system: "Three.js world",
            ...camera,
            dpr: devicePixelRatio,
          },
        },
        null,
        2,
      );
    const ok = await copyText(text);
    setCopied(ok);
    setManual(ok ? "" : text);
  }
  return (
    <>
      <div className="view-actions">
        {targets && targets.length > 0 && (
          <label className="splat-target">
            <span>Source</span>
            <select
              aria-label={
                format === "points-ply"
                  ? "Point cloud source"
                  : format === "mesh-ply"
                    ? "Mesh source"
                    : "Splat source"
              }
              value={activeLayer?.id ?? artifact}
              title={
                targets.find(
                  (target) => target.id === (activeLayer?.id ?? artifact),
                )?.title
              }
              onChange={(event) => switchTarget(event.currentTarget.value)}
            >
              {targets.map((target) => (
                <option value={target.id} key={target.id}>
                  {target.title}
                </option>
              ))}
            </select>
            <ChevronDown size={13} aria-hidden="true" />
          </label>
        )}
        <button
          onClick={copy}
          aria-label={copied ? "Copied" : "Copy view"}
          title="Copy view"
        >
          {copied ? <Check size={13} /> : <Copy size={13} />}
          <span>{copied ? "Copied" : "Copy view"}</span>
        </button>
        <ArtifactButton details id={artifact} port="Artifact" />
        {manual && (
          <textarea
            autoFocus
            onFocus={(e) => e.target.select()}
            onBlur={() => setManual("")}
            readOnly
            value={manual}
            aria-label="Copy view manually"
          />
        )}
      </div>
      {cameraId && (
        <div className="reference" data-open={open}>
          <button aria-expanded={open} onClick={() => setOpen(!open)}>
            <Photo size={14} />
            <span>Reference</span>
            {open && "#" + (index + 1)}
            {open ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
          </button>
          {open && (
            <Reference
              id={cameraId}
              matrix={activeLayer?.matrix}
              index={index}
              follow={follow}
              read={read}
            />
          )}
        </div>
      )}
    </>
  );
}
