import { navigate, tabKeys, tabRoute, useRoute } from "./routes";
import { InspectorGrip } from "./InspectorGrip";
import { ProjectPicker } from "./ProjectPicker";
import { LogDrawer } from "../panels/LogDrawer";
import { Workflow, Activity, Box, Orbit, File, PanelRight } from "lucide-react";
import React, { useMemo, useState } from "react";
import { canonicalType } from "../model/registry";
import {
  panelRegistry,
  WorkspaceProvider,
  type LayoutSpec,
  type WorkspaceSpec,
  type PanelContext,
} from "./context";
import {
  createPanelBus,
  PanelChannelProvider,
  type PanelBus,
} from "./channels";

function Layout({
  layout,
  context,
  bus,
  path,
  resizable,
}: {
  layout?: LayoutSpec;
  context: PanelContext;
  bus: PanelBus;
  path: string;
  resizable?: boolean;
}): React.ReactNode {
  if (layout?.panel) {
    const name = canonicalType(layout.panel.component?.typedConfig?.["@type"]);
    const Component = name && panelRegistry.get(name);
    return (
      <section className="workspace-panel" data-panel-id={layout.panel.id}>
        {Component ? (
          <PanelChannelProvider bus={bus} panelId={layout.panel.id || path}>
            <Component panel={layout.panel} context={context} />
          </PanelChannelProvider>
        ) : (
          <div className="empty">
            Unsupported panel: {name || "unspecified"}
          </div>
        )}
      </section>
    );
  }
  if (layout?.split) {
    const split = layout.split,
      fraction =
        Number.isFinite(split.fraction) && split.fraction! > 0
          ? Math.max(0.05, Math.min(0.95, split.fraction!))
          : 0.5;
    return (
      <div
        className={
          "workspace-split " + (split.vertical ? "vertical" : "horizontal")
        }
      >
        <div style={{ flex: `${fraction} 1 0` }}>
          <Layout
            layout={split.first}
            context={context}
            bus={bus}
            path={path + ".first"}
          />
        </div>
        {resizable && <InspectorGrip />}
        <div style={{ flex: `${1 - fraction} 1 0` }}>
          <Layout
            layout={split.second}
            context={context}
            bus={bus}
            path={path + ".second"}
          />
        </div>
      </div>
    );
  }
  return <div className="empty">Empty workspace layout.</div>;
}
function kind(layout?: LayoutSpec) {
  return canonicalType(layout?.panel?.component?.typedConfig?.["@type"])
    ?.split(".")
    .pop();
}
function tabIcon(layout?: LayoutSpec): typeof Box {
  if (layout?.split) return tabIcon(layout.split.first);
  switch (kind(layout)) {
    case "GraphPanel":
    case "CheckpointList":
      return Workflow;
    case "ActivityPanel":
      return Activity;
    case "ModelPanel":
      return layout?.panel?.component?.typedConfig?.format === "mesh-ply"
        ? Box
        : Orbit;
    default:
      return File;
  }
}

export function Workspace({
  workspace,
  context,
}: {
  workspace: WorkspaceSpec;
  context: PanelContext;
}) {
  const linkKey = JSON.stringify(workspace.links || []);
  const bus = useMemo(
    () => createPanelBus(JSON.parse(linkKey)),
    [context.project.id, linkKey],
  );
  const tabs = (workspace.windows || []).flatMap((window) => window.tabs || []);
  const route = useRoute();
  const keys = tabKeys(tabs);
  const requested = keys.indexOf(route.get("tab") ?? "");
  const index =
    requested >= 0
      ? requested
      : Math.max(
          0,
          tabs.findIndex((t) => t.initial),
        );
  const key = keys[index];
  // A pinned tab keeps its comparison source when the user visits History.
  const sources = React.useRef(new Map<string, string>());
  const source = route.get("splat");
  const pin = tabs[index]?.root?.panel?.checkpointId;
  React.useEffect(() => {
    if (!pin) return;
    if (source) sources.current.set(key, source);
    else sources.current.delete(key);
  }, [key, source, pin]);
  React.useEffect(() => {
    if (key && !route.has("tab")) {
      const params = new URLSearchParams(location.search);
      params.set("tab", key);
      navigate(params, true);
    }
  }, [key]);
  const [inspecting, setInspecting] = useState(
    () => typeof window === "undefined" || window.innerWidth >= 690,
  );
  const root = tabs[index]?.root;
  // Fold the original three-panel graph's checkpoint rail into its toolbar.
  const canvas =
    kind(root?.split?.first) === "CheckpointList" &&
    kind(root?.split?.second?.split?.first) === "GraphPanel"
      ? root!.split!.second
      : root;
  const graph =
    kind(canvas?.split?.first) === "GraphPanel" &&
    kind(canvas?.split?.second) === "Inspector";
  const displayed = graph && !inspecting ? canvas?.split?.first : canvas;
  const pinned =
    (source &&
      context.project.checkpoints?.find((cp) =>
        Object.values(cp.outputs ?? {}).includes(source),
      )?.id) ||
    root?.panel?.checkpointId;
  const job = pinned
    ? context.attempts.find((a) => a.checkpoint_id === pinned)
    : context.selectedAttempt;
  return (
    <WorkspaceProvider value={context}>
      <div className="workspace">
        <header className="project-header">
          <ProjectPicker project={context.project} />
          {tabs.length > 1 && (
            <div
              className="workspace-tabs"
              role="group"
              aria-label="Project views"
            >
              {tabs.map((tab, i) => {
                const Icon = tabIcon(tab.root);
                return (
                  <React.Fragment key={i}>
                    {i > 0 &&
                      (tabs[i - 1].group ?? "") !== (tab.group ?? "") && (
                        <span role="separator" aria-orientation="vertical" />
                      )}
                    <button
                      aria-pressed={index === i}
                      className={index === i ? "active" : ""}
                      onClick={() => {
                        if (i === index) return;
                        const next = tabRoute(route, keys[i]);
                        const saved = sources.current.get(keys[i]);
                        if (saved) next.set("splat", saved);
                        navigate(next);
                      }}
                    >
                      <Icon size={14} />
                      {tab.title || `Tab ${i + 1}`}
                    </button>
                  </React.Fragment>
                );
              })}
            </div>
          )}
          {graph && (
            <button
              className="inspector-toggle"
              aria-label="Inspector"
              title="Toggle inspector"
              aria-pressed={inspecting}
              onClick={() => setInspecting(!inspecting)}
            >
              <PanelRight size={15} />
            </button>
          )}
        </header>
        <div className={"workspace-content" + (graph ? " graph-layout" : "")}>
          {tabs.length ? (
            <Layout
              key={key}
              resizable={graph}
              layout={displayed}
              context={context}
              bus={bus}
              path={`tab.${index}`}
            />
          ) : (
            <div className="empty">Workspace has no tabs.</div>
          )}
        </div>
        {kind(root) !== "ActivityPanel" && (
          <LogDrawer job={job} context={context} />
        )}
      </div>
    </WorkspaceProvider>
  );
}
