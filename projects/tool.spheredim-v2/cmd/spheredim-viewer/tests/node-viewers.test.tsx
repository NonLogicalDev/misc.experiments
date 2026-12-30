import { register as registerWeb } from "../plugins/web";
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { withNodeViewers, checkpointNode, linkedCheckpoint } from "../src/workspace/nodeViewers";
import { Workspace, type PanelContext } from "../src/workspace";
import { registerBuiltinPanels } from "../src/panels/register";
import { defaultWorkspace } from "../src/app/defaultWorkspace";
registerBuiltinPanels();
registerWeb();
const node = {
  id: "capture",
  checkpointId: "c",
  viewers: [
    {
      name: "Field",
      typedConfig: {
        "@type": "/spheredim.viewer.v1.ViewerPanel",
        module: "field",
      },
    },
  ],
};
const graph = {
  id: "g",
  revision: "1",
  content: { typedConfig: { nodes: [node] } },
};
const context: PanelContext = {
  project: { id: "p" },
  attempts: [],
  selection: null,
  checkpointList: null,
  inspector: null,
  renderGraph: () => null,
};
test("only declared viewers appear and ambiguous references do not pick a viewer", () => {
  expect(checkpointNode([graph], { id: "c" })).toEqual(node);
  expect(
    checkpointNode([graph, { ...graph, revision: "2" }], { id: "c" }),
  ).toBeUndefined();
  expect(withNodeViewers(defaultWorkspace, { id: "other" })).toBe(
    defaultWorkspace,
  );
  const html = renderToStaticMarkup(
    <Workspace
      workspace={withNodeViewers(defaultWorkspace, node)}
      context={context}
    />,
  );
  expect(html).toMatch(/Graph.*Activity.*separator.*Field/);
  expect(html).not.toContain(">Scene<");
});
test("mounted viewers receive explicit node, attempt and checkpoint identity", () => {
  const ws = withNodeViewers({}, node);
  const html = renderToStaticMarkup(
    <Workspace
      workspace={ws}
      context={{
        ...context,
        selection: { kind: "node", graph: "g", revision: "1", id: "capture" },
        selectedCheckpoint: { id: "c" },
        selectedAttempt: {
          id: "a",
          graph_id: "g",
          revision: "1",
          node_id: "capture",
          status: "complete",
        },
      }}
    />,
  );
  expect(html).toContain(
    "/viewers/field/?checkpoint=c&amp;graph=g&amp;revision=1&amp;node=capture&amp;attempt=a",
  );
});

test("compact node viewer links recover only a unique producing checkpoint", () => {
  const cp = { id: "cp", outputs: { preview: "rad" }, origins: [{nodeId: "page"}] };
  const project = {id: "p", checkpoints: [cp]};
  const route = new URLSearchParams("tab=node-page-0&splat=rad");
  expect(linkedCheckpoint(project, route)).toEqual({kind:"checkpoint", id:"cp"});
  expect(linkedCheckpoint({...project,checkpoints:[cp, {...cp,id:"dup"}]}, route)).toBeUndefined();
  for (const query of ["tab=graph&splat=rad","tab=node-page-0&splat=unknown","tab=node-fit-0&splat=rad"]) {
    expect(linkedCheckpoint(project,new URLSearchParams(query))).toBeUndefined();
  }
});
