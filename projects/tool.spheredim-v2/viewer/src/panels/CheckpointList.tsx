import React from "react";
import type { Project, Selection } from "../model/types";
export function CheckpointList({
  project,
  selection,
  select,
}: {
  project: Project | null;
  selection: Selection | null;
  select: (s: Selection) => void;
}) {
  return (
    <aside className="sidebar">
      <div className="section-label spacing">
        CHECKPOINTS <span>{project?.checkpoints?.length || 0}</span>
      </div>
      <nav>
        {project?.checkpoints?.map((c) => (
          <button
            key={c.id}
            className={
              selection?.kind === "checkpoint" && selection.id === c.id
                ? "active"
                : ""
            }
            onClick={() => select({ kind: "checkpoint", id: c.id })}
          >
            <i>◇</i>
            {c.title || c.id}
          </button>
        ))}
      </nav>
    </aside>
  );
}
