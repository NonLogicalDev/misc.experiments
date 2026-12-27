import { expect, test } from "bun:test";
import { cameraURL, cameraFromURL } from "../src/panels/cameraLink";

test("a view URL preserves framing, up axis and project", () => {
  const original = {
    position: [-1, 1, 2],
    target: [0, 1, 0],
    fov_degrees: 57,
    up: [0, 1, 0],
  };
  const url = new URL(
    cameraURL("http://example.test/projects/room/?debug=1", original),
  );
  expect(url.pathname).toBe("/projects/room/");
  expect(url.searchParams.get("debug")).toBe("1");
  expect(cameraFromURL(url.search)).toMatchObject({
    position: original.position,
    target: original.target,
    fov: 57,
    up: "Y",
  });
});
test("invalid cameras fall back to framing the scene", () => {
  for (const v of [
    "0,0,0,0,0,0,35",
    "0,0,,1,0,0,45",
    "0,0,1,0,0,0,NaN",
    "1,2,3",
  ])
    expect(cameraFromURL("?camera=" + v)).toBeUndefined();
});
