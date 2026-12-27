import { projectFrame, type Source, type View } from "./referenceProjection";
let source: Source;
self.onmessage = ({
  data,
}: MessageEvent<Source | { view: View; width: number; height: number }>) => {
  if ("pixels" in data) {
    source = data;
    return;
  }
  const { view, width, height } = data;
  const { pixels, hits } = projectFrame(source, view, width, height, true);
  self.postMessage(
    { width, height, pixels, hits },
    { transfer: [pixels.buffer] },
  );
};
