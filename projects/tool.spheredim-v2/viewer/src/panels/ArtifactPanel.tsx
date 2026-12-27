import { assetUrl } from "../client/api";
import { useState, useEffect } from "react";
import { checkpointFor, type PanelProps } from "../workspace";
export function ArtifactPanel({ panel, context }: PanelProps) {
  const checkpoint = checkpointFor(panel, context),
    port = panel.component?.typedConfig?.port;
  const id = typeof port === "string" ? checkpoint?.outputs?.[port] : undefined;
  const artifact = context.project.artifacts?.find((a) => a.id === id);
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
      <div className="section-label">ARTIFACT · {port || "NO PORT"}</div>
      {id ? (
        <>
          <p>
            <a href={assetUrl(id)}>{id} ↗</a>
          </p>
          {artifact?.locations?.map((location) => (
            <code key={location}>{location}</code>
          ))}
          {artifact?.mediaType?.startsWith("image/") && (
            <img src={assetUrl(id)} alt={port} style={{ maxWidth: "100%" }} />
          )}
          {text && <pre>{text}</pre>}
        </>
      ) : (
        <p className="notes">No artifact for this port.</p>
      )}
    </div>
  );
}
