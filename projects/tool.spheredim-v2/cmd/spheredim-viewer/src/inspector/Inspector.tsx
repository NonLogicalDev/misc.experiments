import { AmendNode } from "./AmendNode";
import { Lineage } from "./Lineage";
import { RetentionBadge } from "../panels/RetentionBadge";
import type { Selection } from "../model/types";
import { nodeType } from "../model/registry";
import React from "react";
import type { Attempt, Checkpoint, Node, Project } from "../model/types";
import { MediaLabel, ArtifactBinding, AttemptBindings } from "./Bindings";
type Props = {
  selection?: Selection | null;
  select: (s: Selection) => void;
  attempts: Attempt[];
  result?: Checkpoint;
  item?: Node | Checkpoint;
  node?: Node;
  inputIds?: Record<string, string>;
  checkpoint?: Checkpoint;
  project: Project | null;
  inspectTab: "overview" | "state";
  setInspectTab: (value: "overview" | "state") => void;
  attempt?: Attempt;
  attemptId: string;
  setAttemptId: (id: string) => void;
  nodeAttempts: Attempt[];
};
export function Inspector({
  selection,
  select,
  attempts,
  result,
  item,
  node,
  inputIds,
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
      {item ? (
        <>
          <div className="inspector-heading">
            <span className="kind">{node ? nodeType(node) : "Checkpoint"}</span>
            <RetentionBadge tag={(checkpoint ?? result)?.retentionTag} scope="Checkpoint" />
            {attempt && (
              <span
                className="inspector-status"
                data-status={attempt.status}
                title={`Selected attempt · ${attempt.id}`}
              >
                {attempt.status}
              </span>
            )}
          </div>
          <h2>{item.title || item.id}</h2>
          <div className="tabs">
            {(["overview", "state"] as const).map((t) => (
              <button
                key={t}
                aria-pressed={inspectTab === t}
                className={inspectTab === t ? "active" : ""}
                onClick={() => setInspectTab(t)}
              >
                {t}
              </button>
            ))}
            {node && project && selection?.kind === "node" && (
              <AmendNode key={[selection.graph, selection.revision, node.id].join("/")} address={selection} node={node} project={project} />
            )}
          </div>
          {inspectTab === "overview" ? (
            <>
              {(item.notes || checkpoint?.notes) && (
                <p className="notes">{item.notes || checkpoint?.notes}</p>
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
                        (inputIds?.[port] ?? dependency.artifactId) ? (
                          <ArtifactBinding
                            key={port}
                            port={port}
                            side="input"
                            id={inputIds?.[port] ?? dependency.artifactId!}
                            project={project}
                          />
                        ) : (
                          <div className="binding" key={port}>
                            <strong>{port}</strong>
                            <MediaLabel info={dependency} />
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
                  {nodeType(node) === "Loader" ||
                  checkpoint ? null : attempt?.outputs &&
                    Object.keys(attempt.outputs).length ? (
                    <AttemptBindings
                      title="Published outputs"
                      side="output"
                      bindings={attempt.outputs}
                      project={project}
                    />
                  ) : (
                    node.outputs && (
                      <>
                        <h3>Declared outputs</h3>
                        {Object.entries(node.outputs).map(([port, output]) =>
                          output.artifactId ? (
                            <ArtifactBinding
                              key={port}
                              port={port}
                              side="output"
                              id={output.artifactId}
                              project={project}
                            />
                          ) : (
                            <div className="binding" key={port}>
                              <strong>{port}</strong>
                              <MediaLabel info={output} />
                            </div>
                          ),
                        )}
                      </>
                    )
                  )}
                </>
              )}
              {node && nodeType(node) === "Loader" && (
                <AttemptBindings
                  title="Saved outputs"
                  side="output"
                  bindings={Object.fromEntries(
                    Object.entries(node.outputs || {}).map(([port, value]) => [
                      port,
                      value.artifactId!,
                    ]),
                  )}
                  project={project}
                />
              )}
              {checkpoint && (!node || nodeType(node) !== "Loader") && (
                <AttemptBindings
                  title="Checkpoint outputs"
                  side="output"
                  bindings={checkpoint.outputs}
                  project={project}
                />
              )}
              {result &&
                project &&
                Boolean(
                  result.origins?.length || result.parentIds?.length || attempt,
                ) && (
                  <Lineage
                    project={project}
                    checkpoint={result}
                    attempts={attempts}
                    select={select}
                  />
                )}
            </>
          ) : (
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
                    side="input"
                    bindings={attempt.inputs}
                    project={project}
                  />
                  <AttemptBindings
                    title="Published outputs"
                    side="output"
                    bindings={attempt.outputs}
                    project={project}
                  />
                </>
              )}
            </>
          )}
        </>
      ) : (
        <p className="notes">Select a checkpoint or graph node.</p>
      )}
    </aside>
  );
}
