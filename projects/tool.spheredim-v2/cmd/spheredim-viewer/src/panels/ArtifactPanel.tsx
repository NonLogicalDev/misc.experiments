import { FileActions } from "./FileActions";
import { fileSize } from "../model/fileSize";
import { RetentionBadge } from "./RetentionBadge";
import { unavailableReason } from "../model/types";
import { canonicalType } from "../model/registry";
import { panelRegistry } from "../workspace/context";
import type { Media } from "../model/types";
import {
  modelSourceKey,
  sceneFormats,
  previewFor,
  plyFormat,
  modelPreview,
} from "./previewRegistry";
import { artifactPanelId } from "../workspace/routes";
import { archiveListing, readHexPrefix, readPrefix } from "./assetRead";
import { modelTargets } from "./splatTargets";
import { PreviewLink } from "../workspace/PreviewLink";
import { typeLabel } from "../graph/media";
import { Download, X, FileBox } from "lucide-react";
import { useRef } from "react";
import { useViewer } from "../workspace";
import { assetUrl, readImpact, type ArtifactImpact } from "../client/api";
import { ArtifactLocation } from "../inspector/ArtifactLocation";
import { useState, useEffect } from "react";
import { checkpointFor, type PanelProps } from "../workspace";
export function ArtifactPanel({ panel, context }: PanelProps) {
  const checkpoint = checkpointFor(panel, context),
    port = panel.component?.typedConfig?.port;
  const id = typeof port === "string" ? checkpoint?.outputs?.[port] : undefined;
  if (id && !context.project.artifacts?.some((a) => a.id === id))
    return <p className="notes">Artifact unavailable · {id}</p>;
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
  side,
}: {
  id: string;
  port: string;
  details?: boolean;
  side?: "input" | "output";
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  if (!details)
    return (
      <PreviewLink id={id} port={port} side={side} className="file-button">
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
        {open && <FilePreview key={id} id={id} port={port} />}
      </dialog>
    </>
  );
}

function Impact({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  const [impact, setImpact] = useState<ArtifactImpact | null>();
  useEffect(() => {
    if (!open) return;
    const abort = new AbortController();
    setImpact(undefined);
    readImpact(id, abort.signal)
      .then((result) => { if (!abort.signal.aborted) setImpact(result); })
      .catch(() => { if (!abort.signal.aborted) setImpact(null); });
    return () => abort.abort();
  }, [id, open]);
  return (
    <details className="artifact-impact" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Eviction impact</summary>
      {!impact ? (
        <p>{impact === null ? "Could not check usage." : "Checking usage…"}</p>
      ) : (
        <>
          <p><span title={impact.bytes.toLocaleString() + " bytes"}>{fileSize(impact.bytes)}</span> on disk · History stays available.</p>
          {([
            ["Blocked by", impact.blockers],
            ["Missing files", impact.missing],
            ["Viewer tabs", impact.tabs],
            ["Checkpoints", impact.checkpoints],
            ["Graph bindings", impact.graphs],
            ["Run history", impact.attempts],
          ] as const).map(([label, rows]) =>
            rows?.length ? (
              <details key={label} open={label === "Blocked by"}>
                <summary>{label} · {rows.length}</summary>
                {rows.map((row) => <code key={row}>{row}</code>)}
              </details>
            ) : null,
          )}
        </>
      )}
    </details>
  );
}

function BytePreview({ id, expanded }: { id: string; expanded: boolean }) {
  const [open, setOpen] = useState(expanded);
  const [bytes, setBytes] = useState("");
  useEffect(() => {
    if (!open || bytes) return;
    const abort = new AbortController();
    readHexPrefix(id, abort.signal)
      .then((value) => {
        if (!abort.signal.aborted) setBytes(value);
      })
      .catch((e) => {
        if (!abort.signal.aborted) setBytes(String(e));
      });
    return () => abort.abort();
  }, [open, id, bytes]);
  return (
    <details
      className="artifact-impact"
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>First bytes · up to 256</summary>
      {open && <pre>{bytes || "Reading bytes…"}</pre>}
    </details>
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
  const Browser = full && preview?.kind === "archive" && preview.Browser;
  useEffect(() => {
    const abort = new AbortController(),
      signal = abort.signal;
    async function read() {
      if (kind === "ply" && full)
        setPly(plyFormat(await readPrefix(id, 4096, signal)));
      if (kind === "archive" && !Browser) setText(await archiveListing(id, size, signal));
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
  }, [id, kind, full, size, Browser]);
  const reason = unavailableReason(artifact);
  if (reason)
    return (
      <div className="workspace-artifact">
        <div className="file-heading">
          <strong>{port}</strong>
          <RetentionBadge tag={artifact?.retentionTag} scope="Artifact" />
          <span>{reason}</span>
        </div>
        <code>{typeLabel(artifact)} · {id}</code>
        <p className="notes">
          {reason === "Expired"
            ? "This file is marked for collection. Retain it before cleanup to restore access."
            : "The file was removed. Its checkpoint and run history are still available."}
        </p>
        <Impact id={id} />
      </div>
    );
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
        <RetentionBadge tag={artifact?.retentionTag} scope="Artifact" />
        {id !== renderId && <span>Paged preview</span>}
        {Number.isFinite(size) && (
          <span title={size.toLocaleString() + " bytes"}>{fileSize(size)}</span>
        )}
        {size !== 0 && <FileActions {...artifact} source={id} hint={hint} name={file} url={assetUrl(id)} />}
        <a href={assetUrl(id)} download={file}>
          <Download size={13} />
          Download
        </a>
      </div>
      <code>
        {typeLabel(artifact) || "Unknown type"} · {id}
      </code>
      <ArtifactLocation id={id} fallbackLocations={artifact?.locations} />
      <Impact id={id} />
      {size === 0 ? (
        <p className="notes">Empty file.</p>
      ) : kind !== "text" ? (
        <BytePreview id={id} expanded={!preview} />
      ) : null}
      {Browser && artifact && <Browser artifact={artifact} />}
      {Panel && (
        <Panel
          context={context}
          panel={{
            id: artifactPanelId(id),
            preview: format !== "points-ply" && !sceneFormats.has(format),
            inputs: {
              ...sceneFormats.get(format)?.inputs?.(context.project, id),
              [port]: renderId,
            },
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
