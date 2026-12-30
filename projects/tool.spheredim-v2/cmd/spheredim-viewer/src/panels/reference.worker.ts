import {
  projectFrame,
  referenceFraming,
  type Source,
  type View,
} from "./referenceProjection";
let source: Source;
self.onmessage = ({
  data,
}: MessageEvent<Source | { view: View; width: number; height: number }>) => {
  if ("pixels" in data) {
    source = data;
    return;
  }
  const { view, width, height } = data;
  const framing = referenceFraming(view, width, height);
  const { pixels, hits } = projectFrame(source, framing.view, width, height);
  self.postMessage(
    { width, height, pixels, hits, frame: framing.frame },
    { transfer: [pixels.buffer] },
  );
};
