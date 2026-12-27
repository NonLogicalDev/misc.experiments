import { assetUrl } from "../client/api";
import React from "react";
import type { Project } from "../model/types";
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
      <strong>{port}</strong>
      <div>
        <a href={assetUrl(id)}>{id} ↗</a>
      </div>
      {artifact?.locations?.length ? (
        artifact.locations.map((location) => (
          <code key={location}>{location}</code>
        ))
      ) : (
        <span className="binding-muted">No location recorded</span>
      )}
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
