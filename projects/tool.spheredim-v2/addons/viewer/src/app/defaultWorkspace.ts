import type { WorkspaceSpec } from "../workspace";

const panel = (type: string) => ({
  panel: {
    id: type,
    component: { typedConfig: { "@type": "/spheredim.viewer.v1." + type } },
  },
});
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
      ],
    },
  ],
};
