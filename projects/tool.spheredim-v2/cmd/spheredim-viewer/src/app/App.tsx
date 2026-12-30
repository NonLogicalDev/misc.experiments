import { graphPorts } from "../model/ports";
import {
  navigate,
  compositionRoute,
  useRoute,
  selectionRoute,
  routeSelection,
} from "../workspace/routes";
import { recordedAttempts } from "../model/lineage";
import { checkpointNode, linkedCheckpoint, previewWorkspace } from "../workspace/nodeViewers";
import React, { useEffect, useMemo, useState } from "react";
import type { Selection, Node } from "../model/types";
import { matchesType, types } from "../model/registry";
import { Workspace, type WorkspaceSpec } from "../workspace";
import { ProjectPicker } from "../workspace/ProjectPicker";
import { GraphView } from "../graph/GraphView";
import { CheckpointList } from "../panels/CheckpointList";
import { Inspector } from "../inspector/Inspector";
import { useProjectSession } from "../client/useProjectSession";
import { chooseSceneCheckpoint } from "../model/sceneSelection";
import { defaultWorkspace, withArtifactServers } from "./defaultWorkspace";
export default function App() {
  const {
    project,
    attempts,
    selection: defaultSelection,
    error,
  } = useProjectSession();
  const requested = useRoute();
  const route = compositionRoute(requested, project);
  const stale = route !== requested;
  useEffect(() => {
    if (stale) navigate(route, true);
  }, [stale, route.toString()]);
  const selection = useMemo(
    () =>
      routeSelection(route) ?? linkedCheckpoint(project, route) ?? (route.has("graph") ? null : defaultSelection),
    [route.toString(), defaultSelection, project],
  );
  const [inspectTab, setInspectTab] = useState<"overview" | "state">(
      "overview",
    ),
    [attemptId, setAttemptId] = useState(""),
    [lastCheckpointId, setLastCheckpointId] = useState("");
  const graphs =
    project?.resources?.filter((r) =>
      matchesType(r.content.typedConfig?.["@type"], types.graph),
    ) || [];
  const node =
    selection?.kind === "node"
      ? (graphs
          .find(
            (r) =>
              r.id === selection.graph && r.revision === selection.revision,
          )
          ?.content.typedConfig?.nodes?.find(
            (n: Node) => n.id === selection.id,
          ) as Node | undefined)
      : undefined;
  const checkpoint =
    selection?.kind === "checkpoint"
      ? project?.checkpoints?.find((c) => c.id === selection.id)
      : node?.checkpointId
        ? project?.checkpoints?.find((c) => c.id === node.checkpointId)
        : undefined;
  const nodeAttempts = useMemo(
    () =>
      selection?.kind === "node" && !checkpoint
        ? attempts.filter(
            (a) =>
              a.node_id === selection.id &&
              a.graph_id === selection.graph &&
              a.revision === selection.revision,
          )
        : checkpoint
          ? recordedAttempts(checkpoint, attempts)
          : [],
    [attempts, selection, checkpoint],
  );
  useEffect(() => {
    setAttemptId((id) =>
      nodeAttempts.some((a) => a.id === id) ? id : nodeAttempts[0]?.id || "",
    );
  }, [nodeAttempts]);
  const attempt =
    nodeAttempts.find((a) => a.id === attemptId) ?? nodeAttempts[0];
  const sceneCheckpoint = chooseSceneCheckpoint(
    project,
    selection,
    node,
    nodeAttempts,
    attemptId,
    lastCheckpointId,
  );
  useEffect(() => {
    if (sceneCheckpoint) setLastCheckpointId(sceneCheckpoint.id);
  }, [sceneCheckpoint?.id]);
  const result =
    checkpoint ?? (attempt?.checkpoint_id ? sceneCheckpoint : undefined);
  const item = node || checkpoint;
  const select = (s: Selection) => {
    navigate(selectionRoute(route, s), true);
    setAttemptId("");
    setInspectTab("overview");
  };
  const workspace = project?.resources
    ?.slice()
    .reverse()
    .find((r) =>
      matchesType(
        r.content.typedConfig?.["@type"],
        "spheredim.viewer.v1.Workspace",
      ),
    )?.content.typedConfig as WorkspaceSpec | undefined;
  const owner =
    selection?.kind === "node" ? node : checkpointNode(graphs, checkpoint);
  const graph =
    selection?.kind === "node"
      ? graphs.find(
          (g) => g.id === selection.graph && g.revision === selection.revision,
        )
      : undefined;
  const bindings =
    project && graph && node
      ? graphPorts(project, graph, attempts).bindings(node, attempt)
      : undefined;
  const base = useMemo(() => workspace ? withArtifactServers(workspace) : defaultWorkspace, [workspace]);
  const layout = project
    ? previewWorkspace(base, route, project, owner, graph, bindings, checkpoint)
    : base;
  const checkpointList = (
    <CheckpointList
      attempts={attempts}
      project={project}
      selection={
        checkpoint ? { kind: "checkpoint", id: checkpoint.id } : selection
      }
      select={select}
    />
  );
  const inspector = (
    <Inspector
      selection={selection}
      select={select}
      attempts={attempts}
      result={result}
      item={item}
      node={node}
      inputIds={bindings?.values}
      checkpoint={checkpoint}
      project={project}
      inspectTab={inspectTab}
      setInspectTab={setInspectTab}
      attempt={attempt}
      attemptId={attemptId}
      setAttemptId={setAttemptId}
      nodeAttempts={nodeAttempts}
    />
  );
  // Plugins also read the URL. Clear stale overrides before mounting one.
  if (stale) return null;
  return (
    <div className="app">
      {!project && error && <header className="project-header"><ProjectPicker /></header>}
      {error && <div className="error">{error}</div>}
      {project ? (
        <Workspace
          workspace={layout}
          context={{
            project,
            attempts,
            selection,
            selectedCheckpoint: sceneCheckpoint,
            selectedAttempt: attempt,
            checkpointList,
            renderHistory: (graph, revisions, running) =>
              React.cloneElement(checkpointList, { graph, revisions, running }),
            inspector,
            renderGraph: (resource) => (
              <GraphView
                result={result}
                project={project}
                attempts={attempts}
                resource={resource}
                selected={selection}
                onSelect={select}
              />
            ),
          }}
        />
      ) : (
        <div className="empty">{!error && "Opening project…"}</div>
      )}
    </div>
  );
}
