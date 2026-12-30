import { TrackRecorder } from "./TrackRecorder";
import type { CameraFrame } from "../scene/cameraTrack";
import { SourcePicker } from "./SourcePicker";
import { assetUrl } from "../client/api";
import { cameraURL } from "./cameraLink";
import { useEffect, useState, useRef } from "react";
import {
  Check,
  Radar,
  ScatterChart,
  Copy,
  Link2,
  Image as Photo,
  ChevronDown,
  ChevronUp,
} from "lucide-react";
import { ArtifactButton } from "./ArtifactPanel";
import { Reference } from "./Reference";
import { copyText } from "../client/copy";
import { PoseRadar } from "./PoseRadar";
import type { RadarPose, RadarView } from "../scene/poseRadar";
import type { CameraSource, Cloud } from "../scene/pointLayers";

export type CameraOverlay = "radar" | "reference" | null;
type Props = {
  features?: React.ReactNode;
  dots: boolean;
  toggleDots: () => void;
  overlay: CameraOverlay;
  setOverlay: (overlay: CameraOverlay) => void;
  project: string;
  checkpoint?: string;
  artifact: string;
  usdz?: string;
  targets?: { id: string; title: string }[];
  activeLayer?: Cloud;
  layers?: Cloud[];
  switchTarget: (id: string) => void;
  port: string;
  format: string;
  cameraId?: string;
  table?: CameraSource["table"];
  index: number;
  follow: boolean;
  sources: CameraSource[];
  visit: (pose: RadarPose) => void;
  read: () => (RadarView & CameraFrame & { aspect: number } & Record<string, unknown>) | null;
  seek: (frame: CameraFrame, persist: boolean) => void;
};
export function ModelActions({
  features,
  dots,
  toggleDots,
  overlay,
  setOverlay,
  project,
  checkpoint,
  artifact,
  usdz,
  targets,
  activeLayer,
  layers,
  switchTarget,
  port,
  format,
  cameraId,
  table,
  index,
  follow,
  read,
  seek,
  sources,
  visit,
}: Props) {
  const open = overlay === "reference";
  const radar = overlay === "radar";
  const radarButton = useRef<HTMLButtonElement>(null);
  const hasRadar = sources.some((s) => s.table.cameraPoses.length);
  useEffect(() => {
    if (!radar) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOverlay(null);
        radarButton.current?.focus();
      }
    };
    const menu = radarButton.current
      ?.closest(".model-panel")
      ?.querySelector<HTMLDetailsElement>(".cloud-layers");
    const opened = () => {
      if (menu?.open) setOverlay(null);
    };
    if (menu) menu.open = false;
    menu?.addEventListener("toggle", opened);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("keydown", close);
      menu?.removeEventListener("toggle", opened);
    };
  }, [radar, setOverlay]);
  const [copied, setCopied] = useState<"view" | "link" | null>(null);
  const [manual, setManual] = useState("");
  useEffect(() => {
    setCopied(null);
    setManual("");
  }, [artifact]);
  useEffect(() => {
    if (copied) {
      const timer = setTimeout(() => setCopied(null), 1600);
      return () => clearTimeout(timer);
    }
  }, [copied]);
  async function copy(kind: "view" | "link") {
    const camera = read();
    if (!camera) return;
    const url = cameraURL(
      location.href,
      camera,
      {
        artifact,
        format,
        checkpoint,
        layer: activeLayer?.id,
        selectable: !!targets?.length,
        index: cameraId ? index : undefined,
        follow,
      },
      kind === "link",
    );
    const text =
      kind === "link"
        ? url
        : "SphereDim view info (v2)\n" +
          JSON.stringify(
            {
              schema: "spheredim-view-info-v2",
              url,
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
                      port: l.port,
                      format: l.format,
                      camera_port: l.cameraPort,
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
    setCopied(ok ? kind : null);
    setManual(ok ? "" : text);
  }
  return (
    <>
      <div className="view-actions">
        {targets && targets.length > 0 && (
          <SourcePicker
            targets={targets}
            value={activeLayer?.id ?? artifact}
            name={format === "usda" ? "Scene source"
              : format === "usdz" ? "USDZ source"
              : format === "points-ply" ? "Point cloud source"
              : format === "mesh-ply" ? "Mesh source"
              : "Splat source"}
            choose={switchTarget}
          />
        )}
        {["rad", "spz", "splat", "gaussian-ply"].includes(format) && (
          <button
            type="button"
            className="gaussian-dots"
            aria-pressed={dots}
            aria-label="Gaussian dots"
            title={dots ? "Show Gaussian splats" : "Show Gaussian centers as dots"}
            onClick={toggleDots}
          >
            <ScatterChart size={15} />
            <span>Dots</span>
          </button>
        )}
        {features}
        <TrackRecorder
          key={artifact}
          project={project}
          artifact={artifact}
          read={read}
          seek={seek}
          link={view => cameraURL(location.href, view, {
            artifact, format, checkpoint, layer: activeLayer?.id,
            selectable: !!targets?.length, follow: false,
          }, true)}
        />
        <button
          onClick={() => copy("link")}
          aria-label={copied === "link" ? "Link copied" : "Copy short link"}
          title="Copy short link to this view"
        >
          {copied === "link" ? <Check size={13} /> : <Link2 size={13} />}
          <span>{copied === "link" ? "Copied" : "Copy link"}</span>
        </button>
        <button
          onClick={() => copy("view")}
          aria-label={copied === "view" ? "Copied" : "Copy view"}
          title="Copy full view info (JSON)"
        >
          {copied === "view" ? <Check size={13} /> : <Copy size={13} />}
          <span>{copied === "view" ? "Copied" : "Copy view"}</span>
        </button>
        {usdz && (
          <a
            className="usd-open"
            href={assetUrl(usdz)}
            rel="ar"
            download={
              typeof document === "undefined" ||
              !document.createElement("a").relList.supports?.("ar")
                ? project + ".usdz"
                : undefined
            }
            title="Open in Quick Look or download the USDZ scene"
          >
            <img
              width="14"
              height="14"
              alt=""
              src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' fill='none' stroke='%23cbbaff' viewBox='0 0 24 24' stroke-width='1.7'%3E%3Cpath d='M12 2 2 7v10l10 5 10-5V7L12 2ZM2 7l10 5 10-5M12 12v10'/%3E%3C/svg%3E"
            />
            USDZ
          </a>
        )}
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
      {(cameraId || hasRadar) && (
        <div className="reference-controls" data-radar={hasRadar}>
          {hasRadar && (
            <button
              type="button"
              ref={radarButton}
              aria-label="Pose radar"
              title="Nearby poses by distance and angle"
              aria-expanded={radar}
              onClick={() => setOverlay(radar ? null : "radar")}
            >
              <Radar size={15} />
              <span>Radar</span>
            </button>
          )}
          {cameraId && (
            <button
              aria-expanded={open}
              aria-label="Reference"
              onClick={() => setOverlay(open ? null : "reference")}
            >
              <Photo size={14} />
              <span>Reference</span>

              {open ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            </button>
          )}
        </div>
      )}
      {cameraId && (
        <div className="reference" hidden={!open}>
          {open && (
            <Reference
              id={cameraId}
              records={table}
              index={index}
              follow={follow}
              read={read}
            />
          )}
        </div>
      )}
      {hasRadar && radar && (
        <PoseRadar
          cameraId={cameraId}
          sources={sources}
          read={read}
          visit={(pose) => {
            setOverlay(null);
            visit(pose);
          }}
        />
      )}
    </>
  );
}
