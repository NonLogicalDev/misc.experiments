import { useEffect, useState } from "react";
import { Layers } from "lucide-react";
import type { Group, Points, PointsMaterial, BufferGeometry } from "three";
import { assetUrl } from "../client/api";
import type { Cloud } from "../scene/pointLayers";
import { Range } from "./CameraTimeline";

type Dots = Points<BufferGeometry, PointsMaterial>;
export type CloudGroup = { group: Group; objects: Dots[]; layers: Cloud[] };

// Keep decoded geometry when switching the active camera track.
export function useCloudGroup(layers: Cloud[]) {
  const [group, setGroup] = useState<CloudGroup>();
  const [error, setError] = useState("");
  useEffect(() => {
    setError("");
    if (!layers.length) return;
    const abort = new AbortController();
    const objects: Dots[] = [];
    function release() {
      abort.abort();
      for (const dots of objects) {
        dots.removeFromParent();
        dots.geometry.dispose();
        dots.material.dispose();
      }
    }
    async function load() {
      const [THREE, { coloredGeometry }] = await Promise.all([
        import("three"),
        import("./ply"),
      ]);
      const group = new THREE.Group();
      for (const layer of layers) {
        if (abort.signal.aborted) return;
        const response = await fetch(assetUrl(layer.artifact), {
          signal: abort.signal,
        });
        if (!response.ok)
          throw Error(layer.title + " · HTTP " + response.status);
        const bytes = await response.arrayBuffer();
        if (abort.signal.aborted) return;
        let geometry = coloredGeometry(bytes);
        if (!geometry) {
          const { PLYLoader } = await import(
            "three/examples/jsm/loaders/PLYLoader.js"
          );
          if (abort.signal.aborted) return;
          geometry = new PLYLoader().parse(bytes);
        }
        const dots = new THREE.Points(
          geometry,
          new THREE.PointsMaterial({
            size: layer.size,
            sizeAttenuation: false,
            toneMapped: false,
            vertexColors: geometry.hasAttribute("color"),
          }),
        );
        dots.name = layer.id;
        dots.matrixAutoUpdate = false;
        dots.matrix.fromArray(layer.matrix).transpose();
        dots.visible = layer.visible;
        objects.push(dots);
        group.add(dots);
      }
      if (!abort.signal.aborted) setGroup({ objects, layers, group });
    }
    load().catch((e) => {
      if (!abort.signal.aborted) {
        setError(String(e));
        release();
      }
    });
    return release;
  }, [layers]);
  return { clouds: group?.layers === layers ? group : undefined, error };
}

type Settings = { hidden: string[]; tint: boolean; size?: number };
export function styleClouds(clouds: CloudGroup, settings: Settings) {
  clouds.objects.forEach((dots, i) => {
    const layer = clouds.layers[i],
      mat = dots.material;
    dots.visible = !settings.hidden.includes(layer.id);
    mat.size = settings.size ?? layer.size;
    const rgb = !settings.tint && dots.geometry.hasAttribute("color");
    if (mat.vertexColors !== rgb) {
      mat.vertexColors = rgb;
      mat.needsUpdate = true;
    }
    mat.color.set(settings.tint ? layer.color : rgb ? "#ffffff" : "#a8c5cf");
  });
}

export function PointLayers({
  layers,
  settings,
  change,
}: {
  layers: Cloud[];
  settings: Settings;
  change: (next: Settings) => void;
}) {
  const size = settings.size ?? layers[0].size;
  return (
    <details className="cloud-layers">
      <summary>
        <Layers size={14} /> Layers · {layers.length - settings.hidden.length}/
        {layers.length}
      </summary>
      <div>
        {layers.map((l) => (
          <label key={l.id}>
            <input
              type="checkbox"
              checked={!settings.hidden.includes(l.id)}
              onChange={(e) =>
                change({
                  ...settings,
                  hidden: e.currentTarget.checked
                    ? settings.hidden.filter((id) => id !== l.id)
                    : [...settings.hidden, l.id],
                })
              }
            />
            <span style={{ background: l.color }} />
            {l.title}
          </label>
        ))}
        <label>
          <input
            type="checkbox"
            checked={settings.tint}
            onChange={(e) =>
              change({ ...settings, tint: e.currentTarget.checked })
            }
          />
          Color by scan
        </label>
        <label>
          Size{" "}
          <Range
            min={1}
            max={10}
            value={size}
            label="Point size"
            valueText={size + " px"}
            onChange={(size) => change({ ...settings, size })}
          />
          {size} px
        </label>
      </div>
    </details>
  );
}
