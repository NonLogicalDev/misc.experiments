import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import ActivityPanel, { jobGroups } from "../src/panels/ActivityPanel";
import { defaultWorkspace } from "../src/app/defaultWorkspace";
import { routeSelection, selectedTab } from "../src/workspace/routes";
import { readAttempts } from "../src/client/api";

const jobs = ["complete", "failed", "running", "complete", "delayed"].map(
  (status, i) => ({
    id: String(i),
    node_id: "step-" + i,
    graph_id: "scan",
    revision: "1",
    status,
  }),
);

test("status groups put active jobs first and keep all attempts in server order within each status", () => {
  const groups = jobGroups(jobs, true);
  expect(groups.map((g) => g.status)).toEqual([
    "running",
    "complete",
    "failed",
    "delayed",
  ]);
  expect(groups[1].jobs.map((j) => j.id)).toEqual(["0", "3"]);
  expect(jobGroups(jobs, false)).toEqual([{ status: "", jobs }]);
  expect(jobGroups([], true)).toEqual([]);
});

test("only live job logs open initially when a newer finished attempt exists", () => {
  const html = renderToStaticMarkup(
    <ActivityPanel project={{ id: "p" }} attempts={jobs} />,
  );
  expect(html.match(/<details[^>]* open/g)).toHaveLength(1);
  expect(html.indexOf("step-2")).toBeLessThan(html.indexOf("step-0"));
  expect(html).toContain('aria-pressed="true"');
  expect(html).toContain("Completed");
  expect(html).toContain("step-4");
});

test("show the most recent log when the queue is idle", () => {
  const html = renderToStaticMarkup(
    <ActivityPanel project={{ id: "p" }} attempts={jobs.slice(0, 2)} />,
  );
  expect(html.match(/<details[^>]* open/g)).toHaveLength(1);
  expect(html).toContain("0 running");
});

const graph = (revision: string) => ({
  id: "scan",
  revision,
  content: { typedConfig: {
    "@type": "/spheredim.project.v1.Graph",
    nodes: [{ id: "solve + fit", title: "Fit " + revision }],
  } },
});
const project = { id: "survey", resources: [graph("1"), graph("2")] };
const fit = { ...jobs[0], node_id: "solve + fit" };

function graphLinks(html: string) {
  const base = "https://viewer.example/projects/survey/?tab=ActivityPanel&checkpoint=stale";
  return [...html.matchAll(/<a [^>]*href="(\?[^"]+)"/g)].map(([, href]) =>
    new URL(href.replaceAll("&amp;", "&"), base));
}

test("running and collapsed jobs link to their own node and revision within the project", () => {
  const html = renderToStaticMarkup(<ActivityPanel project={project} workspace={defaultWorkspace}
    attempts={[fit, { ...fit, id: "run", status: "running", revision: "2" }]} />);
  const links = graphLinks(html);
  expect(links).toHaveLength(2);
  for (const [index, url] of links.entries()) {
    const revision = index ? "1" : "2";
    expect(url.pathname).toBe("/projects/survey/");
    expect(url.searchParams.get("tab")).toBe("graph");
    expect(url.searchParams.has("checkpoint")).toBe(false);
    expect(routeSelection(url.searchParams)).toEqual({
      kind: "node", graph: "scan", revision, id: "solve + fit",
    });
    expect(html).toContain(`aria-label="View solve + fit in graph scan, revision ${revision}"`);
  }
  expect(html.match(/<details[^>]* open/g)).toHaveLength(1);
  expect(html).toContain("Loading log");
  expect(html).toContain("Download log");
});

test("saved layouts use the tab containing the matching graph, respecting pinned revisions", () => {
  const panel = { component: { typedConfig: {
    "@type": "/spheredim.viewer.v1.GraphPanel", resourceId: "scan", revision: "2",
  } } };
  const tabs = [
    { title: "Review", root: { panel } },
    { title: "Review", root: defaultWorkspace.windows![0].tabs![0].root },
  ];
  const html = renderToStaticMarkup(<ActivityPanel project={project} attempts={[fit]}
    workspace={{ windows: [{ tabs }] }} />);
  const [url] = graphLinks(html);
  expect(selectedTab(tabs, url.searchParams).index).toBe(1);
  const pinned = renderToStaticMarkup(<ActivityPanel project={project} attempts={[fit]}
    workspace={{ windows: [{ tabs: tabs.slice(0, 1) }] }} />);
  expect(graphLinks(pinned)).toEqual([]);
});

test("missing graph origins, removed nodes and unavailable revisions keep logs without incorrect links", async () => {
  const saved = globalThis.fetch;
  try {
    globalThis.fetch = (async () => Response.json({ attempts: [
      { state: { status: "complete" } },
      { state: { origin: { attemptId: "history", nodeId: fit.node_id }, status: "running" } },
    ] })) as typeof fetch;
    const attempts = [...(await readAttempts()), { ...fit, revision: "gone" }, jobs[1]];
    const html = renderToStaticMarkup(<ActivityPanel project={project} attempts={attempts} />);
    expect(graphLinks(html)).toEqual([]);
    expect(html).toContain("3 total");
    expect(html).toContain("history");
    expect(html).toContain("Loading log");
  } finally {
    globalThis.fetch = saved;
  }
});

test("a running job shows elapsed time from its start and progress before the first image", async () => {
  const saved = globalThis.fetch;
  const start = new Date(Date.now() - 3723000).toISOString();
  try {
    globalThis.fetch = (async () => Response.json({ attempts: [
      { state: { origin: { attemptId: "new" }, status: "running", startedAt: start,
        observedAt: new Date().toISOString(), progress: { total: "12", unit: "images" } } },
      { state: { origin: { attemptId: "done" }, status: "complete", startedAt: start } },
      { state: { origin: { attemptId: "counter" }, status: "running", progress: { done: "6", unit: "frames" } } },
    ] })) as typeof fetch;
    const html = renderToStaticMarkup(<ActivityPanel project={project} attempts={await readAttempts()} />);
    expect(html.match(/Elapsed /g)).toHaveLength(1);
    expect(html).toContain("Elapsed 1h 2m ");
    expect(html).toContain("0 / 12 images · 0%");
    expect(html).toContain("6 frames");
    expect(html.match(/<progress/g)).toHaveLength(1);
  } finally {
    globalThis.fetch = saved;
  }
});

test("finished activities show their local start and fixed duration, including historical runs", () => {
  const html = renderToStaticMarkup(<ActivityPanel project={project} attempts={[
    { ...jobs[0], started_at: "2026-01-02T23:58:03Z", updated_at: "2026-01-03T00:00:04Z" },
    { ...jobs[1], id: "20260102T091517.120000000Z-19813", updated_at: "2026-01-02T09:15:17.905Z" },
    { ...jobs[3], id: "unknown", updated_at: "2026-01-02T09:15:17.905Z" },
  ]} />);
  expect(html).toContain('dateTime="2026-01-02T23:58:03.000Z"');
  expect(html).toContain("Ran 2m 1s");
  expect(html).toContain("Ran 785 ms");
  expect(html.match(/Ran /g)).toHaveLength(2);
  expect(html).toContain("Updated ");
  expect(html).not.toContain("Elapsed ");
});
