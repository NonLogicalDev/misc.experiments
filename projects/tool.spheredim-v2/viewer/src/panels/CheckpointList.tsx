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
  const id = selection?.kind === "checkpoint" ? selection.id : "";
  return (
    <label className="checkpoint-picker">
      Checkpoint
      <select
        aria-label="Checkpoint"
        value={id}
        onChange={(e) => select({ kind: "checkpoint", id: e.target.value })}
      >
        <option value="" disabled>
          Select checkpoint
        </option>
        {project?.checkpoints?.map((c) => (
          <option value={c.id} key={c.id}>
            {c.title || c.id}
          </option>
        ))}
      </select>
    </label>
  );
}
