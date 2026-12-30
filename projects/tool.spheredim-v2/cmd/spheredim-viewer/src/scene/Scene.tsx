import { useRef, useState } from "react";
import type { Checkpoint } from "../model/types";
import { CameraControls } from "./CameraPicker";
import { useCameraSelection } from "./useCameraSelection";
import { useRenderer } from "./useRenderer";
import { sceneAssets } from "./assets";
import { useRoute } from "../workspace/routes";
import { PointControls, pointStyle } from "../panels/PointControls";
import "./scene.css";

export default function Scene({
  checkpoint,
  externalControls = false,
}: {
  checkpoint: Checkpoint;
  externalControls?: boolean;
}) {
  const mount = useRef<HTMLDivElement>(null);
  const [showTrack, setShowTrack] = useState(true);
  const controls = useCameraSelection(checkpoint);
  const choice = controls.selection;
  const assets = sceneAssets(checkpoint);
  const { backend, error, fov } = useRenderer(
    mount,
    assets,
    choice,
    showTrack,
    controls.stage,
    pointStyle(useRoute()),
  );
  return (
    <div className="scene-wrap">
      <div className="scene" ref={mount} />
      <div className="scene-help">
        FOV {Math.round(fov)}° · Drag to orbit · Two fingers to look · Pinch or
        wheel to zoom · {backend}{" "}
        <label>
          <input
            type="checkbox"
            checked={showTrack}
            onChange={(e) => setShowTrack(e.target.checked)}
          />{" "}
          {choice.connected ? "Track" : "Cameras"}
        </label>
      </div>
      {assets.points && <PointControls defaultSize={assets.pointSize} />}
      {!externalControls && <CameraControls {...controls} />}
      {error && <div className="scene-error">{error}</div>}
    </div>
  );
}
