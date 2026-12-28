import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ModelPanel } from "../src/panels/ModelPanel";
import { correspondingPose, splatTargets } from "../src/panels/splatTargets";
import type { Project } from "../src/model/types";

function panel(id: string, camera?: string) {
  return {
    checkpointId: "page-" + id,
    component: {
      typedConfig: {
        "@type": "/spheredim.viewer.v1.ModelPanel",
        port: "preview",
        format: "rad",
        ...(camera ? { cameraArtifactId: camera } : { cameraPort: "poses" }),
      },
    },
  };
}
function workspace(revision: string, name: string, camera: string) {
  return {
    id: "review",
    revision,
    content: {
      typedConfig: {
        "@type": "/spheredim.viewer.v1.Workspace",
        windows: [
          {
            tabs: [
              { title: name, root: { panel: panel("b", camera) } },
              { title: "Original", root: { panel: panel("a") } },
            ],
          },
        ],
      },
    },
  };
}

const project: Project = {
  id: "scan",
  artifacts: ["a", "b"].flatMap((id) => [
    { id: "ply-" + id, contentType: "model/vnd.spheredim.splat+ply" },
    { id: "rad-" + id, contentType: "model/vnd.spheredim.splat+rad" },
    { id: "camera-" + id, contentType: "application/vnd.spheredim.track+json" },
  ]),
  checkpoints: [
    { id: "capture" },
    ...["a", "b"].flatMap((id) => [
      {
        id: "train-" + id,
        parentIds: ["capture"],
        outputs: { splat: "ply-" + id, poses: "camera-" + id },
      },
      {
        id: "page-" + id,
        parentIds: ["train-" + id],
        outputs: { preview: "rad-" + id },
      },
    ]),
  ],
  resources: [
    workspace("1", "Earlier", "old-track"),
    workspace("2", "Refined", "new-track"),
  ],
};
const attempts = ["a", "b"].map((id) => ({
  id,
  graph_id: "g",
  revision: "1",
  node_id: "page",
  status: "complete",
  inputs: { splat: "ply-" + id },
  outputs: { preview: "rad-" + id },
}));

test("the latest panel bindings override inherited camera ports on the matching preview only", () => {
  const { choices, aliases } = splatTargets(project, attempts);
  expect(choices.map((t) => [t.id, t.title, t.cameraId, t.scene])).toEqual([
    ["rad-b", "Refined", "new-track", "capture"],
    ["rad-a", "Original", "camera-a", "capture"],
  ]);
  expect(aliases.get("ply-b")).toBe("rad-b");
});

test("unpublished previews and other branches cannot supersede a model", () => {
  const { choices, aliases } = splatTargets({ ...project, resources: [] }, [
    attempts[0],
    { ...attempts[1], status: "failed" },
  ]);
  expect(aliases.has("ply-b")).toBeFalse();
  expect(choices.find((t) => t.id === "ply-b")?.cameraId).toBe("camera-b");
  expect(choices.find((t) => t.id === "rad-a")?.cameraId).toBe("camera-a");
});

test("a panel opened on the raw fit selects its exact paged output", () => {
  const html = renderToStaticMarkup(
    <ModelPanel
      panel={{
        checkpointId: "train-a",
        component: { typedConfig: { format: "gaussian-ply", port: "splat" } },
      }}
      context={{
        project,
        attempts,
        selection: { kind: "checkpoint", id: "page-b" },
        checkpointList: null,
        inspector: null,
        renderGraph: () => null,
      }}
    />,
  );
  expect(html).toContain('aria-label="Splat source"');
  expect(html).toContain("<b>#3</b><strong>Original</strong>");
  expect(html).toContain('title="Inspect rad-a"');
  expect(html).not.toContain("ply-a");
});

test("follow mode matches the same source after a resample and never substitutes a different frame", () => {
  const photos = [
    { name: "first", sourceFrame: 0 },
    { name: "later", sourceFrame: 82 },
  ];
  expect(correspondingPose({ sourceFrame: 82 }, photos)).toBe(1);
  expect(correspondingPose({ sourceFrame: 0 }, photos)).toBe(0);
  expect(correspondingPose({ sourceFrame: 12 }, photos)).toBe(-1);
  expect(correspondingPose({ name: "later" }, photos)).toBe(1);
});

test("eviction removes a paged alias without hiding the surviving original", () => {
  const { choices, aliases } = splatTargets(
    {
      ...project,
      artifacts: project.artifacts?.map((a) =>
        a.id === "rad-a" ? { ...a, availability: "EVICTED" }
          : a.id === "camera-a" ? { ...a, availability: "EXPIRED" } : a,
      ),
    },
    [{ id: "page", status: "complete", inputs: { splat: "ply-a" }, outputs: { preview: "rad-a" } }],
  );
  expect(choices.find((t) => t.id === "ply-a")).toMatchObject({ cameraId: undefined });
  expect(aliases.has("ply-a")).toBe(false);
  expect(choices.some((t) => t.id === "rad-a")).toBe(false);
});
