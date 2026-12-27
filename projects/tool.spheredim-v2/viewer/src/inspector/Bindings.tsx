import { typeLabel, mediaColor } from "../graph/media";
import type { Media } from "../model/types";
import { ArtifactButton } from "../panels/ArtifactPanel";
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
}: {
  port: string;
  id: string;
  project: Project | null;
}) {
  const artifact = project?.artifacts?.find((a) => a.id === id);
  return (
    <div className="binding">
      <ArtifactButton port={port} id={id} />
      <MediaLabel info={artifact} />
      <ArtifactLocation id={id} fallbackLocations={artifact?.locations} />
    </div>
  );
}
export function AttemptBindings({
  title,
  bindings,
  project,
}: {
  title: string;
  bindings?: Record<string, string>;
  project: Project | null;
}) {
  return (
    <>
      <h3>{title}</h3>
      {Object.entries(bindings || {}).length ? (
        Object.entries(bindings || {}).map(([port, id]) => (
          <ArtifactBinding key={port} port={port} id={id} project={project} />
        ))
      ) : (
        <p className="notes">No bindings recorded.</p>
      )}
    </>
  );
}
