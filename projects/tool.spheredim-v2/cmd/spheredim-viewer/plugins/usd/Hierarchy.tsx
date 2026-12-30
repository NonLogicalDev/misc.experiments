import { useState } from "react";
import { USDAParser } from "three/addons/loaders/usd/USDAParser.js";
import { resourceUrl } from "../../src/client/api";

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
  const query = resource + "/prim.usda";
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
        <a href={resourceUrl(query, { path: selected })} download="prim.usda">Download prim</a>
        {["Mesh", "Points"].includes(prim.type) &&
          <a href={resourceUrl(query, { path: selected, attribute: "points" })} download="points.usda">Points only</a>}
      </div>}
    </details>
  );
}
