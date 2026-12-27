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
    <FilePreview id={id} port={port} />
  ) : (
    <p className="notes">No artifact for this port.</p>
  );
}

export function ArtifactButton({ id, port }: { id: string; port: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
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

function FilePreview({ id, port }: { id: string; port: string }) {
  const { project } = useViewer();
  const artifact = project.artifacts?.find((a) => a.id === id);
  const file = artifact?.locations?.[0]?.split("/").pop() || id;
  const size = Number(artifact?.sizeBytes);

  const [text, setText] = useState("");
  useEffect(() => {
    setText("");
    if (
      !id ||
      !(
        artifact?.mediaType?.startsWith("text/") ||
        artifact?.mediaType?.includes("json")
      )
    )
      return;
    const abort = new AbortController();
    (async () => {
      try {
        const response = await fetch(assetUrl(id), {
          signal: abort.signal,
          headers: { Range: "bytes=0-65535" },
        });
        if (!response.ok) throw Error(`HTTP ${response.status}`);
        const reader = response.body?.getReader();
        if (!reader) return;
        const chunks: Uint8Array[] = [];
        let size = 0,
          truncated = false;
        while (size < 65536) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value) {
            const part = value.subarray(0, 65536 - size);
            chunks.push(part);
            size += part.length;
            if (part.length < value.length) {
              truncated = true;
              break;
            }
          }
        }
        if (size === 65536) truncated = true;
        await reader.cancel();
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.length;
        }
        if (!abort.signal.aborted)
          setText(
            new TextDecoder().decode(bytes) +
              (truncated ? "\n… preview truncated" : ""),
          );
      } catch (e) {
        if (!abort.signal.aborted) setText(String(e));
      }
    })();
    return () => abort.abort();
  }, [id, artifact?.mediaType]);
  return (
    <div className="workspace-artifact">
      <div className="file-heading">
        <strong>{port}</strong>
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
      {artifact?.mediaType?.startsWith("image/") && (
        <img src={assetUrl(id)} alt={port} style={{ maxWidth: "100%" }} />
      )}
      {text && <pre>{text}</pre>}
    </div>
  );
}
