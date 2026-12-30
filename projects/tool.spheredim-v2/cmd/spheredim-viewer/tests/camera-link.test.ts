import { expect, test } from "bun:test";
import {
  cameraURL,
  cameraFromURL,
  initialCamera,
} from "../src/panels/cameraLink";

const href =
  "http://host/projects/dacha/?tab=preview&checkpoint=other&splat=wrong";
const camera = {
  position: [-1.3749839309, 1.0789915627, -0.2890798087],
  target: [-2.3694210572, 1.18343726, -0.30271425],
  fov_degrees: 50,
  up: [0, 0, 1],
  track_id: "garden",
};
const source = {
  artifact: "actual",
  format: "rad",
  checkpoint: "cp-actual",
  selectable: true,
  index: 0,
  follow: false,
};

test("copy pins the rendered artifact even when the inspector points elsewhere", () => {
  const short = new URL(cameraURL(href, camera, source, true));
  expect(short.searchParams.get("splat")).toBe("actual");
  expect(short.searchParams.has("checkpoint")).toBeFalse();
  expect(short.href).not.toContain("%2C");
  expect(cameraFromURL(short.search)?.position[0]).toBeCloseTo(
    camera.position[0],
    6,
  );
  const full = new URL(cameraURL(href, camera, source));
  expect(full.searchParams.get("checkpoint")).toBe("cp-actual");
  expect(cameraFromURL(full.search)?.position).toEqual(camera.position);
});

test("reload uses only the saved view for this exact history entry and panel", () => {
  const url = cameraURL(href, camera, source, true);
  const query = new URL(
    cameraURL(
      url,
      { ...camera, fov_degrees: 87, lens: 1, follow_orientation: true },
      { ...source, index: 704, follow: true },
    ),
  ).search;
  const state = {
    getItem: (key: string) =>
      key.endsWith(".panel") ? JSON.stringify({ href: url, query }) : null,
  };
  expect(initialCamera(url, "panel", state)).toMatchObject({
    fov: 87,
    index: 704,
    trackId: "garden",
    follow: true,
    continuous: true,
    lens: 1,
  });
  expect(initialCamera(url, "panel", undefined)?.fov).toBe(50);
  expect(initialCamera(url, "other", state)?.fov).toBe(50);
  expect(initialCamera(url + "&other=1", "panel", state)?.fov).toBe(50);
});

test("point layers and camera context survive compact sharing", () => {
  const url = new URL(
    cameraURL(
      href + "&hidden=other&tint=1",
      camera,
      { ...source, format: "points-ply", layer: "loft" },
      true,
    ),
  );
  expect(url.searchParams.get("points")).toBe("loft");
  expect(url.searchParams.get("hidden")).toBe("other");
  expect(url.searchParams.get("tint")).toBe("1");
});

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

test("a free camera on a named track leaves the pose for that track to resolve", () => {
  const query = "?camera=1,2,3,4,5,6,50&track=living";
  expect(cameraFromURL(query)?.index).toBeUndefined();
  expect(cameraFromURL(query)?.trackId).toBe("living");
  expect(cameraFromURL(query + "&pose=0")?.index).toBe(0);
});

test("close and wide zoom settings survive sharing and reload", () => {
  for (const fov_degrees of [1, 6.5, 140, 170]) {
    const url = cameraURL(href, { ...camera, fov_degrees }, source, true);
    expect(initialCamera(url, "panel", undefined)?.fov).toBe(fov_degrees);
  }
  for (const fov of [0, 180]) {
    expect(cameraFromURL("?camera=1,2,3,4,5,6," + fov)).toBeUndefined();
  }
});

test("free camera links keep their framing and default to recorded orientation on entering a track", () => {
  const link = new URL(cameraURL(href, camera, source));
  expect(cameraFromURL(link.search)).toMatchObject({
    follow: false, continuous: true, position: camera.position, target: camera.target,
  });
  const fixed = new URL(cameraURL(href, { ...camera, follow_orientation: false }, { ...source, follow: true }));
  expect(cameraFromURL(fixed.search)).toMatchObject({ follow: true, continuous: false });
});
