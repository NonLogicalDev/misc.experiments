import { useState } from "react";
import { USDAParser } from "three/addons/loaders/usd/USDAParser.js";
import { resourceUrl, unary } from "../../src/client/api";

export function packageHierarchy(text: string, path: string) {
  if (!text.startsWith("#usda 1.0") || !/\.usdz\/stage\.usda$/i.test(path))
    throw Error("Expected a USDZ hierarchy");
  const resource = path.slice(0, -"/stage.usda".length);
  // Only the explicitly requested package can supply geometry. Never fetch an
  // asset path authored in a remote stage or reinterpret it as a browser URL.
  const name = resource.slice(resource.lastIndexOf("/") + 1);
  const { specsByPath } = new USDAParser().parseData(text);
  for (const [, asset, target] of text.matchAll(/^\s*prepend payload = @([^@]+)@<([^>]+)>/gm)) {
    if (asset !== "../" + name || !Object.hasOwn(specsByPath, target))
      throw Error("Unexpected USD payload in package hierarchy");
  }
  const prims = Object.entries(specsByPath)
    .filter(([key]) => key !== "/" && !key.includes("."))
    .map(([key, spec]) => ({
      path: key,
      type: spec.fields.typeName || "Prim",
      extent: specsByPath[key + ".extent"]?.fields.default,
    }));
  if (!prims.length) throw Error("Empty USD hierarchy");
  return { prims, resource, name };
}

export type PackageHierarchy = ReturnType<typeof packageHierarchy>;

export function Hierarchy({ prims, resource }: PackageHierarchy) {
  const [filter, setFilter] = useState("");
  const [selected, select] = useState("");
  const needle = filter.trim().toLowerCase();
  const matches = prims.filter(({ path, type }) =>
    (type + " " + path).toLowerCase().includes(needle));
  const prim = prims.find((p) => p.path === selected);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function download(attribute?: string) {
    setBusy(true);
    setError("");
    try {
      const [provider, ...path] = resource.split("/");
      const result = await unary<{ usda: string }>(
        resourceUrl(provider + "/rpc/spheredim.usd.v1.UsdService/GetPrim"),
        { resource: path.join("/"), path: selected, attribute },
      );
      const bytes = Uint8Array.from(atob(result.usda), (c) => c.charCodeAt(0));
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob([bytes], { type: "model/vnd.usda" }));
      link.download = (attribute ?? "prim") + ".usda";
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    } catch {
      setError("Could not read the selected USD prim.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="usd-hierarchy">
      <summary>USD prims · {prims.length}</summary>
      <input type="search" placeholder="Filter by type or path" aria-label="Filter USD prims"
        value={filter} onChange={(e) => setFilter(e.target.value)} />
      <select size={8} aria-label="USD prim" value={selected} onChange={(e) => select(e.target.value)}>
        {matches.map(({ path, type }) => (
          <option value={path} key={path} title={path}>
            {"\u00a0".repeat(2 * (path.split("/").length - 2))}{path.split("/").at(-1)} · {type}
          </option>
        ))}
      </select>
      {!matches.length && <div>No matching prims</div>}
      {prim && <div>
        <code>{prim.path}</code>
        {Array.isArray(prim.extent) && <div>Extent · {prim.extent.join(", ")}</div>}
        <button disabled={busy} onClick={() => download()}>Download prim</button>
        {["Mesh", "Points"].includes(prim.type) &&
          <button disabled={busy} onClick={() => download("points")}>Points only</button>}
        {error && <div role="alert">{error}</div>}
      </div>}
    </details>
  );
}
