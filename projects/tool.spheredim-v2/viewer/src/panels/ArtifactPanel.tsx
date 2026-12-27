import { canonicalType } from "../model/registry";
import { panelRegistry } from "../workspace/context";
import type { Media } from "../model/types";
import {
  modelSourceKey,
  previewFor,
  plyFormat,
  modelPreview,
} from "./previewRegistry";
import { archiveListing, readPrefix } from "./assetRead";
import { modelTargets } from "./splatTargets";
import { PreviewLink } from "../workspace/PreviewLink";
import { typeLabel } from "../graph/media";
import { Download, X, FileBox } from "lucide-react";
import { useRef } from "react";
import { useViewer } from "../workspace";
import { assetUrl } from "../client/api";
import { ArtifactLocation } from "../inspector/ArtifactLocation";
import { useState, useEffect } from "react";
import { checkpointFor, type PanelProps } from "../workspace";
export function ArtifactPanel({ panel, context }: PanelProps) {
  const checkpoint = checkpointFor(panel, context),
    port = panel.component?.typedConfig?.port;
  const id = typeof port === "string" ? checkpoint?.outputs?.[port] : undefined;
  return id ? (
    <FilePreview key={id} id={id} port={port} hint={panel.hint} full />
  ) : (
    <p className="notes">No artifact for this port.</p>
  );
}

export function ArtifactButton({
  id,
  port,
  details,
}: {
  id: string;
  port: string;
  details?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  if (!details)
    return (
      <PreviewLink id={id} port={port} className="file-button">
        <FileBox size={13} />
        <span>{port}</span>
      </PreviewLink>
    );
  return (
    <>
      <button
        className="file-button"
        aria-label={port}
        onClick={() => {
          setOpen(true);
          dialog.current?.showModal();
        }}
        title={"Inspect " + id}
      >
        <FileBox size={13} />
        <span>{port}</span>
      </button>
      <dialog
        className="file-dialog"
        aria-label={port}
        ref={dialog}
        onClose={() => setOpen(false)}
      >
        <button
          aria-label="Close artifact"
          className="close-file"
          onClick={() => dialog.current?.close()}
        >
          <X size={15} />
        </button>
        {open && <FilePreview id={id} port={port} />}
      </dialog>
    </>
  );
}

function FilePreview({
  id,
  port,
  full,
  hint,
}: {
  id: string;
  port: string;
  full?: boolean;
  hint?: Media;
}) {
  const context = useViewer();
  const artifact = context.project.artifacts?.find((a) => a.id === id);
  const file = artifact?.locations?.[0]?.split("/").pop() || id;
  const size = Number(artifact?.sizeBytes);
  const [text, setText] = useState("");
  const [ply, setPly] = useState<string>();
  const preview = artifact && previewFor(artifact, port, hint);
  const kind = preview?.kind;
  useEffect(() => {
    const abort = new AbortController(),
      signal = abort.signal;
    async function read() {
      if (kind === "ply" && full)
        setPly(plyFormat(await readPrefix(id, 4096, signal)));
      if (kind === "archive") setText(await archiveListing(id, size, signal));
      if (kind === "text") {
        let value = await readPrefix(id, 65536, signal);
        if (size > 65536) value += "\n… preview truncated";
        else if (value.trimStart().match(/^[{[]/)) {
          try {
            value = JSON.stringify(JSON.parse(value), null, 2);
          } catch {}
        }
        setText(value);
      }
    }
    read().catch((e) => {
      if (!signal.aborted) setText(String(e));
    });
    return () => abort.abort();
  }, [id, kind, full, size]);
  const resolved = kind === "ply" && ply ? modelPreview(port, ply) : preview;
  const component = resolved?.kind === "panel" ? resolved.component : undefined;
  const name = canonicalType(component?.typedConfig?.["@type"]);
  const Panel = full && name && panelRegistry.get(name);
  const format = component?.typedConfig?.format;
  const catalog =
    Panel && format && format !== "poses"
      ? modelTargets(
          context.project,
          context.attempts,
          modelSourceKey(format),
          format === "gaussian-ply" ? id : undefined,
        )
      : undefined;
  const renderId = catalog?.aliases.get(id) ?? id;
  const target = catalog?.choices.find((t) => t.id === renderId);
  const config = { ...component?.typedConfig };
  if (target?.cameraId) config.cameraArtifactId = target.cameraId;
  if (renderId !== id) config.format = target?.format;
  return (
    <div className={"workspace-artifact" + (Panel ? " with-model" : "")}>
      <div className="file-heading">
        <strong>{port}</strong>
        {id !== renderId && <span>Paged preview</span>}
        {Number.isFinite(size) && (
          <span>
            {size < 1024
              ? size + " B"
              : size < 1048576
                ? (size / 1024).toFixed(1) + " KiB"
                : (size / 1048576).toFixed(1) + " MiB"}
          </span>
        )}
        <a href={assetUrl(id)} download={file}>
          <Download size={13} />
          Download
        </a>
      </div>
      <code>
        {typeLabel(artifact)} · {id}
      </code>
      <ArtifactLocation id={id} fallbackLocations={artifact?.locations} />
      {full && !preview && (
        <p className="notes">No preview registered for this file type.</p>
      )}
      {Panel && (
        <Panel
          context={context}
          panel={{
            id: "asset-" + id,
            preview: format !== "points-ply",
            inputs: { [port]: renderId },
            component: { ...component, typedConfig: config },
          }}
        />
      )}
      {kind === "audio" && <audio controls src={assetUrl(id)} />}
      {kind === "video" && (
        <video controls preload="metadata" src={assetUrl(id)} />
      )}
      {kind === "image" && (
        <img src={assetUrl(id)} alt={port} style={{ maxWidth: "100%" }} />
      )}
      {text && <pre>{text}</pre>}
    </div>
  );
}
