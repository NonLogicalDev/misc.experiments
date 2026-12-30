import { MIN_FOV, MAX_FOV } from "../scene/touchLook";
import { useId, useRef } from "react";
import { SlidersHorizontal } from "lucide-react";
export type ConeOptions = { scale: number; fixed: boolean };
type Props = {
  joysticks: boolean;
  setJoysticks: (enabled: boolean) => void;
  up: "Z" | "Y";
  setUp: (value: "Z" | "Y") => void;
  cones: ConeOptions;
  setCones: (options: ConeOptions) => void;
  showTrack?: boolean;
  setShowTrack: (value: boolean) => void;
  fov: number;
  defaultFov: number;
  setFov: (degrees: number) => void;
  showPoses?: boolean;
  setShowPoses: (value: boolean) => void;
  lensNames?: string[];
  lensCount: number;
  lens: number;
  setLens: (value: number) => void;
  hasDirection: boolean;
  continuous: boolean;
  setContinuous: (value: boolean) => void;
  snap: () => void;
};
export function CameraOptions({
  joysticks,
  setJoysticks,
  up,
  setUp,
  fov,
  defaultFov,
  setFov,
  cones,
  setCones,
  lensNames,
  showTrack,
  setShowTrack,
  showPoses,
  setShowPoses,
  lensCount,
  lens,
  setLens,
  hasDirection,
  continuous,
  setContinuous,
  snap,
}: Props) {
  const id = useId(),
    menu = useRef<HTMLDivElement>(null);
  return (
    <>
      <button
        className="camera-options-trigger"
        title="Camera options"
        aria-label="Camera options"
        aria-description={`Vertical field of view ${Math.round(fov)}°`}
        popoverTarget={id}
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          if (!menu.current) return;
          menu.current.style.left =
            Math.max(5, Math.min(rect.right - 210, innerWidth - 217)) + "px";
          menu.current.style.maxHeight = Math.max(0, rect.top - 10) + "px";
          menu.current.style.bottom = innerHeight - rect.top + 4 + "px";
        }}
      >
        <span className="fov-readout" title="Vertical field of view">
          <span>FOV </span>
          {Math.round(fov)}°
        </span>
        <SlidersHorizontal size={15} />
      </button>
      <div
        ref={menu}
        id={id}
        className="camera-options"
        popover="auto"
        role="group"
        aria-label="Camera options"
      >
        <div className="fov-control">
          <label>
            FOV
            <input
              type="range"
              aria-label="Field of view"
              min={MIN_FOV}
              max={MAX_FOV}
              step={1}
              value={Math.round(fov)}
              aria-valuetext={Math.round(fov) + "°"}
              onChange={(e) => setFov(e.target.valueAsNumber)}
            />
            <span>{Math.round(fov)}°</span>
          </label>
          <button
            type="button"
            aria-label="Reset field of view"
            onClick={() => setFov(defaultFov)}
          >
            Reset
          </button>
        </div>
        <label>
          Up axis
          <select
            value={up}
            onChange={(e) => setUp(e.target.value as "Z" | "Y")}
          >
            <option>Z</option>
            <option>Y</option>
          </select>
        </label>
        <label>
          <input
            type="checkbox"
            checked={joysticks}
            onChange={(e) => setJoysticks(e.target.checked)}
          />
          Virtual joysticks
        </label>
        {showPoses !== undefined && (
          <label>
            <input
              type="checkbox"
              checked={showPoses}
              onChange={(e) => setShowPoses(e.target.checked)}
            />
            Show camera poses
          </label>
        )}
        {showPoses && hasDirection && (
          <div className="cone-options">
            <label>
              Cone size
              <input
                type="range"
                aria-label="Cone size"
                min={0.1}
                max={3}
                step={0.05}
                value={cones.scale}
                onChange={(e) =>
                  setCones({ ...cones, scale: e.target.valueAsNumber })
                }
              />
              <span>{Math.round(cones.scale * 100)}%</span>
            </label>
            <label>
              <input
                type="checkbox"
                checked={cones.fixed}
                onChange={(e) =>
                  setCones({ ...cones, fixed: e.target.checked })
                }
              />
              Fixed screen size
            </label>
          </div>
        )}
        {showTrack !== undefined && (
          <label>
            <input
              type="checkbox"
              checked={showTrack}
              onChange={(e) => setShowTrack(e.target.checked)}
            />
            Show track
          </label>
        )}
        {lensCount > 1 && (
          <label>
            Direction
            <select
              aria-label="Lens direction"
              value={lens}
              onChange={(e) => setLens(Number(e.target.value))}
            >
              {Array.from({ length: lensCount }, (_, i) => (
                <option key={i} value={i}>
                  {lensNames?.[i] || "Lens " + (i + 1)}
                </option>
              ))}
            </select>
          </label>
        )}
        {(hasDirection || continuous) && (
          <>
            <label title="Use the recorded direction at each track point">
              <input
                type="checkbox"
                checked={continuous}
                onChange={(e) => setContinuous(e.target.checked)}
              />
              Follow orientation
            </label>
            <button
              disabled={!hasDirection}
              onClick={() => {
                snap();
                menu.current?.hidePopover();
              }}
            >
              Snap orientation
            </button>
          </>
        )}
      </div>
    </>
  );
}
