import { expect, onTestFinished, test } from "bun:test";
import { registerMediaPreviews } from "../plugins/media/previews";
import { registerModelPreviews } from "../plugins/models/previews";
import { register as registerUSD } from "../plugins/usd";
import { previewFor, registerArtifactViewer, type Media } from "../src";
import { modelTargets } from "../src/panels/splatTargets";
import { viewersFor } from "../src/workspace/nodeViewers";

const prefix = "io.github.nonlogicaldev.spheredim.v1/";

test("artifact viewers match the exact provider, version and case before MIME", () => {
  onTestFinished(registerMediaPreviews());
  const a = "org.example.viewer.v1/Survey";
  const b = "com.example.viewer.v1/Survey";
  onTestFinished(registerArtifactViewer(a, () => ({ kind: "video" })));
  onTestFinished(registerArtifactViewer(b, () => ({ kind: "audio" })));
  onTestFinished(registerArtifactViewer(a.toLowerCase(), () => ({ kind: "archive" })));
  const file = { id: "a", mediaType: "IMAGE/JPEG; quality=95" };
  const kind = (asset: Media, hint?: Media) =>
    previewFor({ ...file, ...asset }, "data", hint)?.kind;
  expect(kind({ artifactType: a }, { artifactType: b })).toBe("video");
  expect(kind({}, { artifactType: b })).toBe("audio");
  expect(kind({ contentType: a })).toBe("video");
  expect(kind({}, { contentType: b })).toBe("audio");
  expect(kind({ contentType: a.toLowerCase() })).toBe("archive");
  for (const type of [a.toUpperCase(), a + ";v=1", a.replace(".v1/", ".v2/"), "Survey"])
    expect(kind({ contentType: type })).toBe("image");
  expect(previewFor({ ...file, artifactType: a, availability: "EVICTED" }, "data")).toBeUndefined();
});

test("registration rejects malformed names and cannot overwrite another viewer", () => {
  const factory = () => ({ kind: "image" as const });
  for (const type of [
    "Mesh", "model/ply", "/org.test/Mesh", "org.Test/Mesh", "org..test/Mesh",
    "org.1test/Mesh", "org.-test/Mesh", "org.test-/Mesh", "org_test.test/Mesh", "org.test/",
    "org.test/1Mesh", "org.test/Mesh-2", "org.test/Mesh/Part", "org.test/Mesh ",
    "org." + "a".repeat(64) + "/Mesh", "org.test/*",
  ]) expect(() => registerArtifactViewer(type, factory)).toThrow("Invalid artifact type");
  const type = "org.test-plugin.v1/Mesh_1";
  const remove = registerArtifactViewer(type, factory);
  onTestFinished(remove);
  expect(() => registerArtifactViewer(type, factory)).toThrow("already registered");
  remove();
  onTestFinished(registerArtifactViewer(type, factory));
  remove();
  expect(previewFor({ id: "a", artifactType: type }, "out")?.kind).toBe("image");
});

test("model viewers, targets and camera bindings use the same artifact types", () => {
  const node = { id: "export", checkpointId: "c", outputs: {
    cloud: { artifactType: prefix + "PointCloud" },
  } };
  const project = {
    id: "p",
    checkpoints: [{ id: "c", outputs: { cloud: "p", mesh: "m", cameras: "c", splats: "s" } }],
    artifacts: [
      { id: "p", contentType: prefix + "PointCloud" },
      { id: "m", artifactType: prefix + "Mesh", contentType: "model/vnd.spheredim.points+ply" },
      { id: "c", artifactType: prefix + "CameraPoses" },
      { id: "s", artifactType: prefix + "GaussianSplat" },
    ],
  };
  const remove = registerModelPreviews();
  onTestFinished(remove);
  const formats = ["points-ply", "mesh-ply", "poses", "rad"];
  for (const [i, artifact] of project.artifacts.entries()) {
    const preview = previewFor(artifact, "source");
    expect(preview?.kind === "panel" && preview.component.typedConfig)
      .toMatchObject({ format: formats[i], port: "source" });
  }
  expect(viewersFor(node, project).map((v) => [v.typedConfig?.format, v.typedConfig?.cameraPort]))
    .toEqual([["points-ply", "cameras"], ["mesh-ply", "cameras"], ["rad", "cameras"]]);
  for (const [family, id] of [["points", "p"], ["mesh", "m"], ["splat", "s"]] as const) {
    const { choices } = modelTargets(project, [], family);
    expect(choices).toHaveLength(1);
    expect(choices[0]).toMatchObject({ id, cameraId: "c" });
  }
  remove();
  expect(previewFor(project.artifacts[0], "source")).toBeUndefined();
});

test("USD stage and package artifact types follow USD plugin lifetime", () => {
  onTestFinished(registerModelPreviews());
  const stage = { artifactType: prefix + "UsdStage" };
  const pkg = { contentType: prefix + "UsdPackage" };
  const node = { id: "export", outputs: { stage, pkg } };
  const project = {
    id: "p", checkpoints: [{ id: "c", outputs: { pkg: "p" } }],
    artifacts: [{ id: "p", ...pkg }],
  };
  const previews = () => [stage, pkg].map((asset) => {
    const p = previewFor({ id: "asset", ...asset }, "port");
    return p?.kind === "panel" ? p.component.typedConfig?.format : undefined;
  });
  expect(previews()).toEqual([undefined, undefined]);
  const remove = registerUSD();
  onTestFinished(remove);
  expect(previews()).toEqual(["usda", "usdz"]);
  expect(viewersFor(node).map((v) => v.name)).toEqual(["USDA", "USDZ"]);
  expect(modelTargets(project, [], "scene").choices[0]).toMatchObject({ id: "p", format: "usdz" });
  remove();
  expect(previews()).toEqual([undefined, undefined]);
  expect(viewersFor(node)).toEqual([]);
  expect(modelTargets(project, [], "scene").choices).toEqual([]);
});

test("a provider's exact custom viewer wins over a shared model encoding", () => {
  const asset = {
    id: "a",
    artifactType: "org.example.scan.v2/Mesh",
    mediaType: "MODEL/VND.SPHEREDIM.POINTS+PLY; version=1",
  };
  const node = { id: "n", outputs: { result: asset } };
  onTestFinished(registerModelPreviews());
  const remove = registerArtifactViewer(asset.artifactType, () => ({ kind: "text" }));
  onTestFinished(remove);
  expect(previewFor(asset, "result")?.kind).toBe("text");
  expect(viewersFor(node)).toEqual([]);
  remove();
  expect(previewFor(asset, "result")?.kind).toBe("panel");
  expect(viewersFor(node)[0]?.typedConfig?.format).toBe("points-ply");
});

test("a duplicate model registration leaves no other partial registrations", () => {
  const mesh = { id: "m", artifactType: prefix + "Mesh" };
  const poses = { id: "p", artifactType: prefix + "CameraPoses" };
  onTestFinished(registerArtifactViewer(mesh.artifactType, () => ({ kind: "image" })));
  expect(registerModelPreviews).toThrow("already registered");
  expect(previewFor(mesh, "result")?.kind).toBe("image");
  expect(previewFor(poses, "result")).toBeUndefined();
  expect(viewersFor({ id: "n", outputs: { mesh } })).toEqual([]);
});

test("HEAD discovers a viewer without downloading the resource", async () => {
  const { inspectResource } = await import("../src/client/api");
  const original = globalThis.fetch;
  onTestFinished(() => { globalThis.fetch = original; });
  onTestFinished(registerArtifactViewer("org.example.viewer.v1/Survey", () => ({ kind: "text" })));
  globalThis.fetch = Object.assign(async (url: RequestInfo | URL, init?: RequestInit) => {
    expect(url).toBe("/api/resources/survey/run/a%20b");
    expect(init?.method).toBe("HEAD");
    return new Response(null, { headers: {
      "Content-Length": "4000000000",
      "Content-Type": "application/octet-stream",
      "X-SphereDim-Artifact-Type": "org.example.viewer.v1/Survey",
    } });
  }, original);
  const resource = await inspectResource("survey/run/a b");
  expect(resource.sizeBytes).toBe("4000000000");
  expect(previewFor(resource, "data")).toEqual({ kind: "text" });
});
