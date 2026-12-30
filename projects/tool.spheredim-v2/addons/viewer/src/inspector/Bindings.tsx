import { unavailableReason } from "../model/types";
import { typeLabel, mediaColor } from "../graph/media";
import type { Media } from "../model/types";
import { ArtifactButton } from "../panels/ArtifactPanel";
import { RetentionBadge } from "../panels/RetentionBadge";
import React from "react";
import { ArtifactLocation } from "./ArtifactLocation";
import type { Project } from "../model/types";
export function MediaLabel({ info }: { info?: Media }) {
  const title = typeLabel(info);
  if (!title) return null;
  return (
    <span
      className="media-label"
      style={{ "--media": mediaColor(info) } as React.CSSProperties}
      title={title}
    >
      {info?.contentType || info?.mediaType}
      {!!info?.memberMediaTypes?.length && " · collection"}
    </span>
  );
}
export function ArtifactBinding({
  port,
  id,
  project,
  side,
}: {
  port: string;
  id: string;
  project: Project | null;
  side?: "input" | "output";
}) {
  const artifact = project?.artifacts?.find((a) => a.id === id);
  return (
    <div className="binding">
      <ArtifactButton port={port} id={id} side={side} />
      <RetentionBadge tag={artifact?.retentionTag} scope="Artifact" />
      <MediaLabel info={artifact} />
      {unavailableReason(artifact) ? (
        <code>{unavailableReason(artifact)} · {id}</code>
      ) : (
        <ArtifactLocation id={id} fallbackLocations={artifact?.locations} />
      )}
    </div>
  );
}
export function AttemptBindings({
  title,
  bindings,
  project,
  side,
}: {
  title: string;
  bindings?: Record<string, string>;
  project: Project | null;
  side?: "input" | "output";
}) {
  return (
    <>
      <h3>{title}</h3>
      {Object.entries(bindings || {}).length ? (
        Object.entries(bindings || {}).map(([port, id]) => (
          <ArtifactBinding
            key={port}
            port={port}
            id={id}
            project={project}
            side={side}
          />
        ))
      ) : (
        <p className="notes">No bindings recorded.</p>
      )}
    </>
  );
}
