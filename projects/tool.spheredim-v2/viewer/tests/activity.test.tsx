import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import ActivityPanel, { jobGroups } from "../src/panels/ActivityPanel";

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
