import { expect, test } from "bun:test";
import { contentRange, parseLine, parseLog } from "../src/panels/log-parser";
test("timestamps are retained verbatim and historical lines have no fabricated time", () => {
  expect(parseLine("2026-12-27T12:34:56Z finished")).toEqual({
    time: "2026-12-27T12:34:56Z",
    text: "finished",
  });
  expect(parseLine("2026-12-27T12:34:56.123456789+02:00 work")).toEqual({
    time: "2026-12-27T12:34:56.123456789+02:00",
    text: "work",
  });
  expect(parseLine("historical output")).toEqual({ text: "historical output" });
});
test("recognizes group markers and expands the preceding group when requested", () => {
  const sections = parseLog(
    "first\n--- prepare\none\n~~~ compile\ntwo\n^^^ +++\n+++ upload\nthree\n",
  );
  expect(sections.map((s) => s.title)).toEqual([
    undefined,
    "prepare",
    "compile",
    "upload",
  ]);
  expect(sections.map((s) => s.kind)).toEqual([
    "plain",
    "normal",
    "expanded",
    "expanded",
  ]);
  expect(sections.at(-1)?.lines.map((l) => l.text)).toEqual(["three"]);
});
test("adding earlier sections keeps IDs for existing headings", () => {
  const old = parseLog("--- later\nx\n+++ final\ny");
  const next = parseLog("--- earlier\nz\n--- later\nx\n+++ final\ny");
  expect(next.slice(1).map((x) => x.id)).toEqual(old.map((x) => x.id));
});
test("validates response byte ranges", () => {
  expect(contentRange("bytes 1024-2047/4096")).toEqual({
    start: 1024,
    end: 2047,
    total: 4096,
  });
  expect(contentRange("bytes */4096")).toBeUndefined();
  expect(contentRange("bytes 9-3/20")).toBeUndefined();
});

test("unmarked historical logs are foldable without losing line order", () => {
  const lines = Array.from({ length: 120 }, (_, i) => String(i));
  const sections = parseLog(lines.join("\n"));
  expect(sections).toHaveLength(3);
  expect(sections.flatMap((s) => s.lines.map((l) => l.text))).toEqual(lines);
});
