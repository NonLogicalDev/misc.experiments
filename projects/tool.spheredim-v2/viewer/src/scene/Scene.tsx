import { useRef, useState } from "react";
import type { Checkpoint } from "../model/types";
import { CameraControls } from "./CameraPicker";
import { useCameraSelection } from "./useCameraSelection";
import { useRenderer } from "./useRenderer";
import { sceneAssets } from "./assets";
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
  const { backend, error } = useRenderer(
    mount,
    sceneAssets(checkpoint),
    choice,
    showTrack,
  );
  return (
    <div className="scene-wrap">
      <div className="scene" ref={mount} />
      <div className="scene-help">
        Drag to orbit · scroll or pinch to zoom · {backend}{" "}
        <label>
          <input
            type="checkbox"
            checked={showTrack}
            onChange={(e) => setShowTrack(e.target.checked)}
          />{" "}
          {choice.connected ? "Track" : "Cameras"}
        </label>
      </div>
      {!externalControls && <CameraControls {...controls} />}
      {error && <div className="scene-error">{error}</div>}
    </div>
  );
}
