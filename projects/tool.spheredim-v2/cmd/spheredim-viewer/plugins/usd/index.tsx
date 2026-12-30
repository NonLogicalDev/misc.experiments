import { useEffect, useState, type ReactNode } from "react";
import { Download } from "lucide-react";
import { sceneUrl } from "../../src/scene/assets";
import { useRoute } from "../../src/workspace/routes";
import { assetUrl, resourceUrl } from "../../src/client/api";
import { registerSceneFormat, type LayoutProps } from "../../src/panels/previewRegistry";
import { registerGeometryReader, type Importer } from "../scene/compose";
import { stageInputs } from "./inputs";
import "./usd.css";
import { Hierarchy, packageHierarchy, type PackageHierarchy } from "./Hierarchy";
import { identity, readStage, writeStage, type StagePrim } from "./usdStage";

export * from "./usdStage";
export { stageInputs } from "./inputs";

export function register() {
  const packageReader: Importer = async (bytes, path) =>
    (await import("./geometry")).importUSD(bytes, path);
  packageReader.stream = async (url, signal) =>
    (await import("./stream")).streamUSDZ(url, signal);
  const remove = [
    registerGeometryReader("usda", async (bytes, path) =>
      (await import("./geometry")).importUSD(bytes, path)),
    registerGeometryReader("usdz", packageReader),
    registerSceneFormat("usdz", {
      mime: "model/vnd.usdz+zip",
      sourceName: "USDZ source",
      Open: OpenPackage,
    }),
    registerSceneFormat("usda", {
      mime: "model/vnd.usda",
      sourceName: "Scene source",
      Document: StageDocument,
      inputs: stageInputs,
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
      return { ...layer, resource: directory + layer.source };
    });
  return [{ id: "scene", title: port, format: "usda", port, cameraPort, ...(path && { resource: path }), matrix: identity, visible: true }];
}

function StageDocument({ id, port, cameraPort, children }: {
  port: string;
  cameraPort?: string;
  id: string;
  children: (layers: StagePrim[]) => ReactNode;
}) {
  const path = useRoute().get("stage") || undefined;
  const [doc, setDoc] = useState<{ layers: StagePrim[]; hierarchy?: PackageHierarchy }>();
  const [error, setError] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    async function read() {
      const response = await fetch(path ? resourceUrl(path) : assetUrl(id), { signal: abort.signal });
      if (!response.ok) throw Error("USD stage · HTTP " + response.status);
      const text = await response.text();
      if (path && /\.usdz\/stage\.usda$/i.test(path)) {
        const hierarchy = packageHierarchy(text, path);
        const layer = { id: "model", title: hierarchy.name, resource: hierarchy.resource,
          port: "model", format: "usdz", matrix: identity, visible: true };
        if (!abort.signal.aborted) setDoc({ layers: [layer], hierarchy });
        return;
      }
      const prims = documentLayers(text, port, cameraPort, path);
      if (!prims.length) throw Error("Empty USD stage");
      if (!abort.signal.aborted) setDoc({ layers: prims });
    }
    read().catch((e) => {
      if (!abort.signal.aborted) setError(String(e));
    });
    return () => abort.abort();
  }, [id, port, cameraPort, path]);
  if (doc?.hierarchy) return (
    <div className="usd-stage">
      {children(doc.layers)}
      <Hierarchy {...doc.hierarchy} />
    </div>
  );
  return doc ? (
    children(doc.layers)
  ) : (
    <div className="model-message">{error || "Reading USD stage…"}</div>
  );
}

function SaveLayout({ layers, settings }: LayoutProps) {
  const [exportError, setExportError] = useState("");
  function downloadStage() {
    try {
      const data = writeStage(
        layers.map((layer) => ({
          ...layer,
          visible: !settings.hidden.includes(layer.id),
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
        title="Save layout and port names. The assets stay in the project."
      >
        <Download size={13} /> Save layout (.usda)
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
      USDZ
    </a>
  );
}
