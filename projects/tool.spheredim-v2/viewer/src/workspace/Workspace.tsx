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
}: {
  layout?: LayoutSpec;
  context: PanelContext;
  bus: PanelBus;
  path: string;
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
  const [active, setActive] = useState(() =>
    Math.max(
      0,
      tabs.findIndex((t) => t.initial),
    ),
  );
  const index = Math.min(active, Math.max(0, tabs.length - 1));
  return (
    <WorkspaceProvider value={context}>
      <div className="workspace">
        {tabs.length > 1 && (
          <div
            className="workspace-tabs"
            role="group"
            aria-label="Project views"
          >
            {tabs.map((tab, i) => (
              <React.Fragment key={i}>
                {i > 0 && (tabs[i - 1].group ?? "") !== (tab.group ?? "") && (
                  <span role="separator" aria-orientation="vertical" />
                )}
                <button
                  aria-pressed={index === i}
                  className={index === i ? "active" : ""}
                  onClick={() => setActive(i)}
                >
                  {tab.title || `Tab ${i + 1}`}
                </button>
              </React.Fragment>
            ))}
          </div>
        )}
        <div className="workspace-content">
          {tabs.length ? (
            <Layout
              key={index}
              layout={tabs[index].root}
              context={context}
              bus={bus}
              path={`tab.${index}`}
            />
          ) : (
            <div className="empty">Workspace has no tabs.</div>
          )}
        </div>
      </div>
    </WorkspaceProvider>
  );
}
