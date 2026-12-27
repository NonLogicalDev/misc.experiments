import { Lineage } from "./Lineage";
import type { Selection } from "../model/types";
import { LogTail } from "../panels/LogTail";
import { nodeType } from "../model/registry";
import React from "react";
import type { Attempt, Checkpoint, Node, Project } from "../model/types";
import { ArtifactBinding, AttemptBindings } from "./Bindings";
type Props = {
  select: (s: Selection) => void;
  attempts: Attempt[];
  result?: Checkpoint;
  item?: Node | Checkpoint;
  node?: Node;
  checkpoint?: Checkpoint;
  project: Project | null;
  inspectTab: "overview" | "state" | "logs";
  setInspectTab: (value: "overview" | "state" | "logs") => void;
  attempt?: Attempt;
  attemptId: string;
  setAttemptId: (id: string) => void;
  nodeAttempts: Attempt[];
};
export function Inspector({
  select,
  attempts,
  result,
  item,
  node,
  checkpoint,
  project,
  inspectTab,
  setInspectTab,
  attempt,
  attemptId,
  setAttemptId,
  nodeAttempts,
}: Props) {
  return (
    <aside className="inspector">
      <div className="section-label">INSPECTOR</div>
      {item ? (
        <>
          <div className="kind">
            {node ? nodeType(node).toUpperCase() : "CHECKPOINT"}
          </div>
          <h2>{item.title || item.id}</h2>
          <div className="tabs">
            {(["overview", "state", "logs"] as const).map((t) => (
              <button
                key={t}
                className={inspectTab === t ? "active" : ""}
                onClick={() => setInspectTab(t)}
              >
                {t}
              </button>
            ))}
          </div>
          {inspectTab === "overview" ? (
            <>
              {(item.notes || checkpoint?.notes) && (
                <p className="notes">{item.notes || checkpoint?.notes}</p>
              )}
              {result && project && (
                <Lineage
                  project={project}
                  checkpoint={result}
                  attempts={attempts}
                  select={select}
                />
              )}
              {node && (node.executor || node.dependencies || node.outputs) && (
                <>
                  {node.executor && (
                    <>
                      <h3>Executor</h3>
                      <p>{node.executor.name || nodeType(node.executor)}</p>
                    </>
                  )}
                  <h3>Dependencies</h3>
                  {Object.entries(node.dependencies || {}).length ? (
                    Object.entries(node.dependencies || {}).map(
                      ([port, dependency]) =>
                        dependency.artifactId ? (
                          <ArtifactBinding
                            key={port}
                            port={port}
                            id={dependency.artifactId}
                            project={project}
                          />
                        ) : (
                          <div className="binding" key={port}>
                            <strong>{port}</strong>
                            <div>
                              {dependency.upstream
                                ? `Upstream node ${dependency.upstream.nodeId} · port ${dependency.upstream.port}`
                                : "Source not specified"}
                            </div>
                          </div>
                        ),
                    )
                  ) : (
                    <p className="notes">No dependencies.</p>
                  )}
                  {attempt?.outputs ? (
                    <AttemptBindings
                      title="Published outputs"
                      bindings={attempt.outputs}
                      project={project}
                    />
                  ) : (
                    node.outputs && (
                      <>
                        <h3>Declared outputs</h3>
                        <p>{Object.keys(node.outputs).join(", ")}</p>
                      </>
                    )
                  )}
                </>
              )}
              {checkpoint && (
                <>
                  <AttemptBindings
                    title="Checkpoint artifacts"
                    bindings={checkpoint.outputs}
                    project={project}
                  />
                </>
              )}
            </>
          ) : inspectTab === "state" ? (
            <>
              <h3>Node data</h3>
              <pre>{JSON.stringify(item, null, 2)}</pre>
              {attempt && (
                <>
                  <label className="attempt-label">
                    ATTEMPT
                    <select
                      value={attemptId}
                      onChange={(e) => setAttemptId(e.target.value)}
                    >
                      {nodeAttempts.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.id} · {a.status}
                        </option>
                      ))}
                    </select>
                  </label>
                  <h3>Attempt</h3>
                  <pre>{JSON.stringify(attempt, null, 2)}</pre>
                  <AttemptBindings
                    title="Resolved inputs"
                    bindings={attempt.inputs}
                    project={project}
                  />
                  <AttemptBindings
                    title="Published outputs"
                    bindings={attempt.outputs}
                    project={project}
                  />
                </>
              )}
            </>
          ) : (
            <>
              {nodeAttempts.length ? (
                <>
                  <label className="attempt-label">
                    ATTEMPT
                    <select
                      value={attemptId}
                      onChange={(e) => setAttemptId(e.target.value)}
                    >
                      {nodeAttempts.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.id} · {a.status}
                        </option>
                      ))}
                    </select>
                  </label>
                  {attempt && (
                    <LogTail
                      key={attempt.id}
                      id={attempt.id}
                      running={attempt.status === "running"}
                    />
                  )}
                </>
              ) : (
                <p className="notes">
                  No attempts or logs available for this node.
                </p>
              )}
            </>
          )}
          {inspectTab !== "logs" && nodeAttempts.length > 0 && (
            <div className="attempt-summary">
              <span>Selected attempt</span>
              <strong>{attempt?.status}</strong>
            </div>
          )}
        </>
      ) : (
        <p className="notes">Select a checkpoint or graph node.</p>
      )}
    </aside>
  );
}
