import { test, expect } from "bun:test";
import { graphMedia, typeLabel, mediaColor } from "../src/graph/media";
test("connected ports share a stable type even through a checkpoint alias", () => {
  const info = {
    contentType: "application/vnd.example.images+zip",
    mediaType: "application/zip",
    memberMediaTypes: ["image/jpeg"],
  };
  const media = graphMedia(
    {
      nodes: [
        { id: "load", checkpointId: "cp" },
        {
          id: "compute",
          dependencies: {
            source: { upstream: { nodeId: "load", port: "images" } },
          },
        },
      ],
    },
    {
      id: "test",
      checkpoints: [{ id: "cp", outputs: { images: "x" } }],
      artifacts: [{ id: "x", ...info }],
    },
  );
  expect(typeLabel(media.input("compute", "source"))).toContain("image/jpeg");
  expect(mediaColor(media.input("compute", "source"))).toBe(
    mediaColor(media.output("load", "images")),
  );
  expect(mediaColor({ contentType: "model/vnd.spheredim.splat+ply" })).not.toBe(
    mediaColor({ contentType: "model/vnd.spheredim.mesh+ply" }),
  );
});
