import { useEffect, useState, type ReactNode } from "react";
import { Download } from "lucide-react";
import { portableLayers, sources } from "./provenance";
import { registerFileAction } from "../../src/panels/FileActions";
import { InspectTree } from "./InspectTree";
import { sceneUrl } from "../../src/scene/assets";
import { useRoute } from "../../src/workspace/routes";
import { assetUrl, resourceUrl } from "../../src/client/api";
import { registerSceneFormat, type LayoutProps } from "../../src/panels/previewRegistry";
import { registerGeometryReader, type Importer } from "../scene/compose";
import { stageInputs } from "./inputs";
import "./usd.css";
import { Hierarchy, type PackageSource } from "./Hierarchy";
import { resourcePrefix } from "../../src/client/resources";
import { identity, readStage, writeStage, type StagePrim } from "./usdStage";

export * from "./usdStage";
export { stageInputs } from "./inputs";

export function register() {
  const packageReader: Importer = async (bytes, path) =>
    (await import("./geometry")).importUSD(bytes, path);
  packageReader.stream = async (url, signal) =>
    (await import("./stream")).streamUSDZ(url, signal);
  const remove = [
    registerFileAction("usd-tree", InspectTree),
    registerGeometryReader("usda", async (bytes, path) =>
      (await import("./geometry")).importUSD(bytes, path)),
    registerGeometryReader("usdz", packageReader),
    registerSceneFormat("usdz", {
      mime: "model/vnd.usdz+zip",
      sourceName: "Model",
      Open: OpenPackage,
    }),
    registerSceneFormat("usda", {
      mime: "model/vnd.usda",
      sourceName: "Scene source",
      Document: StageDocument,
      inputs: stageInputs,
      LayerControls: Objects,
      SaveLayout,
    }),
  ];
  return () => remove.forEach((off) => off());
}

export function documentLayers(text: string, port: string, cameraPort?: string, path?: string): StagePrim[] {
  if (!text.startsWith("#usda 1.0")) throw Error("Expected a USDA document");
  if (text.includes("spheredim:") || !/\bdef\s+(Mesh|Points|Cube|Sphere|Cylinder|Cone|Capsule)\s+"/.test(text))
    return readStage(text).map((layer) => {
      if (!path || !layer.source || layer.resource) return layer;
      const directory = path.slice(0, path.lastIndexOf("/") + 1);
      return { ...layer, resource: resourcePrefix + directory + layer.source };
    });
  return [{ id: "scene", title: port, format: "usda", port, cameraPort, ...(path && { resource: resourcePrefix + path }), matrix: identity, visible: true }];
}

function StageDocument({ id, port, cameraPort, children }: {
  port: string;
  cameraPort?: string;
  id: string;
  children: (layers: StagePrim[]) => ReactNode;
}) {
  const path = useRoute().get("stage") || undefined;
  const [doc, setDoc] = useState<{ layers: StagePrim[] }>();
  const [error, setError] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    async function read() {
      // A package link is enough to start the range reader. Its path table
      // also drives the prim inspector, so no flattened stage is requested.
      if (path && /\.usdz\/stage\.usda$/i.test(path)) {
        const resource = path.slice(0, -"/stage.usda".length);
        setDoc({ layers: [{ id: "model", title: resource.split("/").at(-1)!.replace(/\.usdz$/i, "") || "Model",
          resource: resourcePrefix + resource, port: "model", format: "usdz", matrix: identity, visible: true }] });
        return;
      }
      const response = await fetch(path ? resourceUrl(path) : assetUrl(id), { signal: abort.signal });
      if (!response.ok) throw Error("Scene · HTTP " + response.status);
      const text = await response.text();
      const prims = documentLayers(text, port, cameraPort, path);
      if (!prims.length) throw Error("Empty scene");
      if (!abort.signal.aborted) setDoc({ layers: prims });
    }
    read().catch((e) => {
      if (!abort.signal.aborted) setError(String(e));
    });
    return () => abort.abort();
  }, [id, port, cameraPort, path]);
  return doc ? (
    children(doc.layers)
  ) : (
    <div className="model-message">{error || "Opening scene…"}</div>
  );
}

function Objects({ project, layers }: LayoutProps) {
  const packages: PackageSource[] = [];
  for (const layer of layers) {
    if (layer.format !== "usdz") continue;
    const id = layer.artifact;
    const location = id.startsWith(resourcePrefix) ? id
      : project.artifacts?.find((a) => a.id === id)?.locations?.[0];
    const resource = location?.startsWith(resourcePrefix)
      ? location.slice(resourcePrefix.length) : undefined;
    packages.push({ title: layer.title, url: sceneUrl(id), resource });
  }
  return packages.length ? <Hierarchy packages={packages} /> : null;
}

function SaveLayout({ project, attempts = [], layers, settings }: LayoutProps) {
  const [exportError, setExportError] = useState("");
  function downloadStage() {
    try {
      const catalog = sources(project, attempts);
      const data = writeStage(
        portableLayers(layers, catalog).map((layer) => ({
          ...layer,
          visible: layers.some(l => l.id === layer.id) && !settings.hidden.includes(layer.id),
          size:
            layer.format === "points-ply"
              ? (settings.size ?? layer.size)
              : undefined,
        })),
      );
      const a = document.createElement("a");
      a.href = URL.createObjectURL(
        new Blob([data], { type: "model/vnd.usda" }),
      );
      a.download = "scene.usda";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      setExportError("");
    } catch (error) {
      setExportError(String(error));
    }
  }
  return (
    <>
      <button
        type="button"
        className="save-stage"
        onClick={downloadStage}
        title="Download the layout as USDA. The source files stay in place."
      >
        <Download size={13} /> Save layout
      </button>
      {exportError && <div role="alert">{exportError}</div>}
    </>
  );
}

function OpenPackage({ id, project }: { id: string; project: string }) {
  return (
    <a
      className="usd-open"
      href={sceneUrl(id)}
      rel="ar"
      download={
        typeof document === "undefined" ||
        !document.createElement("a").relList.supports?.("ar")
          ? project + ".usdz"
          : undefined
      }
      title="Open in Quick Look or download the USDZ scene"
    >
      <img
        width="14"
        height="14"
        alt=""
        src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' fill='none' stroke='%23cbbaff' viewBox='0 0 24 24' stroke-width='1.7'%3E%3Cpath d='M12 2 2 7v10l10 5 10-5V7L12 2ZM2 7l10 5 10-5M12 12v10'/%3E%3C/svg%3E"
      />
      Export model
    </a>
  );
}
