import type { WorkspaceSpec } from "../workspace";
import { canonicalType } from "../model/registry";
import { tabKeys } from "../workspace/routes";

const panel = (type: string) => ({
  panel: {
    id: type,
    component: { typedConfig: { "@type": "/spheredim.viewer.v1." + type } },
  },
});
const artifacts = {
  title: "Artifacts",
  group: "project",
  root: { panel: { ...panel("ArtifactServersPanel").panel, id: "artifacts" } },
};

// Saved workspaces predate the registry tab. Keep their panel IDs and links.
export function withArtifactServers(workspace: WorkspaceSpec): WorkspaceSpec {
  const windows = workspace.windows ?? [];
  const tabs = windows.flatMap((w) => w.tabs ?? []);
  const type = (tab: (typeof tabs)[number]) =>
    canonicalType(tab.root?.panel?.component?.typedConfig?.["@type"]);
  if (tabs.some(t => type(t) === "spheredim.viewer.v1.ArtifactServersPanel")) return workspace;

  const activity = tabs.find(t => type(t) === "spheredim.viewer.v1.ActivityPanel");
  const target = activity ? windows.find(w => w.tabs?.includes(activity)) : windows[0];
  if (!target) return workspace;
  const keys = new Set(tabKeys(tabs));
  let id = "artifacts";
  for (let i = 2; keys.has(id); i++) id = "artifacts-" + i;
  const revised = [...(target.tabs ?? [])];
  revised.splice(activity ? revised.indexOf(activity) + 1 : revised.length, 0, {
    ...artifacts,
    group: activity?.group ?? artifacts.group,
    root: { panel: { ...artifacts.root.panel, id } },
  });
  return {
    ...workspace,
    windows: windows.map(w => w === target ? { ...w, tabs: revised } : w),
  };
}

export const defaultWorkspace: WorkspaceSpec = {
  windows: [
    {
      tabs: [
        {
          title: "Graph",
          group: "project",
          root: {
            split: {
              fraction: 0.18,
              first: panel("CheckpointList"),
              second: {
                split: {
                  fraction: 0.7,
                  first: panel("GraphPanel"),
                  second: panel("Inspector"),
                },
              },
            },
          },
        },
        { title: "Activity", group: "project", root: panel("ActivityPanel") },
        artifacts,
      ],
    },
  ],
};
