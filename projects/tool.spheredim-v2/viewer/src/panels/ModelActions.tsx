import { useEffect, useState } from "react";
import { Copy, Image as Photo, ChevronDown, ChevronUp } from "lucide-react";
import { ArtifactButton } from "./ArtifactPanel";
import { Reference } from "./Reference";
import { copyText } from "../client/copy";

type Props = {
  project: string;
  checkpoint?: string;
  artifact: string;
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
          url: location.href,
          project,
          checkpoint,
          artifact,
          port,
          format,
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
        <button onClick={copy}>
          <Copy size={13} />
          {copied ? "Copied" : "Copy view"}
        </button>
        <ArtifactButton id={artifact} port="Artifact" />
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
            Reference {open && "#" + (index + 1)}{" "}
            {open ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
          </button>
          {open && (
            <Reference
              id={cameraId}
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
