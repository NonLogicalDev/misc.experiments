import { expect, test } from "bun:test";
import { poseCollection } from "../plugins/scene/poseCollection";
import { referencePhotoUrl } from "../src/scene/referencePhoto";

const track = "resource:workstation/run/poses.json";
const resource = "resource:scanner/my walk.zip";

test("a pose identifies its own archive member independently of the project", () => {
  const table = poseCollection({
    positions: [[0, 0, 0]],
    cameraPoses: [{ sourceFrame: 42, reference: { resource, member: "Trip 1/42+1.jpg" } }],
  });
  expect(referencePhotoUrl(track, 0, table.cameraPoses[0].reference))
    .toBe("/api/resources/scanner/my%20walk.zip/member?name=Trip+1%2F42%2B1.jpg");
  expect(referencePhotoUrl(track, 0, {resource: "resource:photos/south wall.jpg"}))
    .toBe("/api/resources/photos/south%20wall.jpg");
});

test("project references use the selected pose index and only an exact, unique location", () => {
  const a = { id: "track-one", locations: ["local/path", track] };
  const b = { id: "track-two", locations: [track] };
  expect(referencePhotoUrl("track-one", 2)).toBe("/api/references/track-one/2");
  expect(referencePhotoUrl(track, 2, undefined, [a])).toBe("/api/references/track-one/2");
  expect(referencePhotoUrl(track, 2, undefined, [a,b])).toBeUndefined();
  expect(referencePhotoUrl("resource:other/run/poses.json", 2, undefined, [a])).toBeUndefined();
});

test("invalid photo bindings do not fetch another picture or contact another host", () => {
  for (const photo of [
    { resource: "https://example.org/photo.jpg" }, { resource: "resource:files/../photo.jpg" },
    { resource, member: "/path.jpg" }, { resource, member: "../image.jpg" },
  ]) expect(referencePhotoUrl("track", 0, photo)).toBeUndefined();
});
