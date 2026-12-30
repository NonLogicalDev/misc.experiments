import { Inspector } from "../src/inspector/Inspector";
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Lineage } from "../src/inspector/Lineage";
import { CheckpointList } from "../src/panels/CheckpointList";

function history(updated_at?: string) {
  const attempt = {
    id: "full-attempt-id",
    checkpoint_id: "model",
    graph_id: "pipeline",
    node_id: "fuse",
    revision: "2",
    updated_at,
    status: "complete",
    inputs: { poses: "source-poses", depth: "source-depth" },
    outputs: { poses: "corrected-poses" },
  };
  return renderToStaticMarkup(
    <Lineage
      project={{ id: "scan", checkpoints: [{ id: "scan", title: "Capture" }] }}
      checkpoint={{ id: "model", parentIds: ["scan"] }}
      attempts={[attempt]}
      select={() => {}}
    />,
  );
}

test("history groups artifacts by direction and keeps run metadata accessible", () => {
  const html = history("2026-12-27T02:10:55Z");
  expect(html).toContain('aria-label="Inputs"');
  expect(html).toContain('aria-label="Outputs"');
  for (const id of ["source-poses", "source-depth", "corrected-poses"])
    expect(html).toContain('title="Inspect ' + id + '"');
  expect(html).toContain("full-attempt-id");
  expect(html).toContain("2026-12-27T02:10:55.000Z");
  expect(html).toContain("Capture");
});

test("history without a valid update time keeps the identifier and omits the time", () => {
  for (const value of [undefined, "unknown"]) {
    const html = history(value);
    expect(html).not.toContain("<time");
    expect(html).toContain("full-attempt-id");
  }
});

test("a checkpoint node exposes its saved recording without a run", () => {
  const node = {
    id: "scanner",
    title: "Scanner",
    checkpointId: "raw",
    typedConfig: { "@type": "/spheredim.project.v1.CheckpointNode" },
  };
  const checkpoint = { id: "raw", outputs: { recording: "archive" } };
  const html = renderToStaticMarkup(
    <Inspector
      project={{ id: "ios", checkpoints: [checkpoint] }}
      checkpoint={checkpoint}
      item={node}
      node={node}
      result={checkpoint}
      attempts={[]}
      nodeAttempts={[]}
      attemptId=""
      setAttemptId={() => {}}
      select={() => {}}
      inspectTab="overview"
      setInspectTab={() => {}}
    />,
  );
  expect(html).toContain("Checkpoint outputs");
  expect(html).toContain('title="Inspect archive"');
  expect(html).not.toContain("No recorded run");
  expect(html).not.toContain("data-retention");
});

test("the inspector keeps checkpoint retention separate from artifact retention and availability", () => {
  const checkpoint = {
    id: "result",
    retentionTag: "MAINLINE" as const,
    outputs: { metadata: "derived" },
  };
  const html = renderToStaticMarkup(
    <Inspector
      project={{
        id: "scan",
        checkpoints: [checkpoint],
        artifacts: [{ id: "derived", retentionTag: "TEMP", availability: "EVICTED" }],
      }}
      item={checkpoint}
      checkpoint={checkpoint}
      attempts={[]}
      nodeAttempts={[]}
      attemptId=""
      setAttemptId={() => {}}
      select={() => {}}
      inspectTab="overview"
      setInspectTab={() => {}}
    />,
  );
  expect(html).toContain("Checkpoint retention · Mainline");
  expect(html).toContain("Artifact retention · Temp");
  expect(html).toContain("Evicted · derived");
});

test("the history filter stays hidden on legacy projects", () => {
  const render = (tagged: boolean) => renderToStaticMarkup(
    <CheckpointList
      project={{ id: "scan", checkpoints: [
        { id: "a", retentionTag: tagged ? "INTERMEDIATE" : "RETENTION_TAG_UNSPECIFIED" },
        { id: "b" },
      ] }}
      selection={null}
      select={() => {}}
    />,
  );
  expect(render(false)).not.toContain("Checkpoint retention");
  const html = render(true);
  expect(html).toContain("Checkpoint retention");
  for (const label of ["All tags", "Mainline", "Intermediate", "Temp", "Unclassified"]) {
    expect(html).toContain(">" + label + "</option>");
  }
});
