import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { USDAParser } from "three/addons/loaders/usd/USDAParser.js";
import { packageIndex, watchIndexes, type PrimInfo } from "./packageIndex";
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

export type PackageSource = { title: string; url: string; resource?: string };

export function Hierarchy({ packages }: { packages: PackageSource[] }) {
  const [opened, setOpened] = useState(false);
  const [url, choose] = useState("");
  const current = packages.find((p) => p.url === url) ?? packages[0];
  return (
    <details className="usd-hierarchy" onToggle={(e) => setOpened(e.currentTarget.open)}>
      <summary>Browse objects</summary>
      {packages.length > 1 && (
        <select aria-label="Model" value={current.url} onChange={(e) => choose(e.target.value)}>
          {packages.map((p, index) => <option key={index} value={p.url}>{p.title}</option>)}
        </select>
      )}
      {opened && <Browser key={current.url} {...current} />}
    </details>
  );
}

type Child = { path: string; typeName?: string; hasChildren?: boolean; hasPayload?: boolean };

function objectName(path: string) {
  const name = path.split("/").at(-1)!;
  return name.replace(/_+/g, " ").trim() || name;
}

function objectType(type: string) {
  switch (type) {
    case "Xform": return "Group";
    case "Prim": return "Object";
    case "GeomSubset": return "Face group";
    default: return type;
  }
}

function Browser({ url, resource }: PackageSource) {
  const index = useSyncExternalStore(watchIndexes, () => packageIndex(url));
  const local = useMemo(() => index?.(), [index]);
  const [filter, setFilter] = useState("");
  const [selected, select] = useState("");
  const [parent, setParent] = useState("/");
  const [branches, setBranches] = useState(new Map<string, PrimInfo[]>());
  const [all, setAll] = useState<PrimInfo[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [provider, ...parts] = resource?.split("/") ?? [];
  const base = provider + "/rpc/spheredim.usd.v1.UsdService/";
  const file = parts.join("/");
  const prims = local ?? all ?? branches.get(parent);
  const needle = filter.trim().toLowerCase();
  const matches = !needle ? prims : prims?.filter(({ path, type }) =>
    `${objectName(path)} ${objectType(type)} ${type} ${path}`.toLowerCase().includes(needle));
  const prim = prims?.find((p) => p.path === selected);

  function browse(path: string) {
    setParent(path);
    select("");
    setFilter("");
    setError("");
  }

  // Prefer the renderer's crate index. A hidden or unsupported package may
  // instead expose just the current branch through its OpenUSD provider.
  useEffect(() => {
    if (local) setError("");
    if (prims || !resource) return;
    const request = new AbortController();
    unary<{ children?: Child[] }>(resourceUrl(base + "ListChildren"),
      { resource: file, path: parent }, request.signal)
      .then(({ children }) => {
        const rows = (children ?? []).map((p) => ({
          path: p.path, type: p.typeName || "Prim", expandable: p.hasChildren || p.hasPayload,
        }));
        if (!request.signal.aborted)
          setBranches((previous) => new Map(previous).set(parent, rows));
      })
      .catch(() => {
        if (!request.signal.aborted) setError("Could not list this branch.");
      });
    return () => request.abort();
  }, [base, file, parent, prims, resource, local]);

  async function loadAll() {
    setBusy(true);
    setError("");
    try {
      const path = resource + "/stage.usda";
      const response = await fetch(resourceUrl(path), { redirect: "error" });
      if (!response.ok) throw Error("Stage unavailable");
      setAll(packageHierarchy(await response.text(), path).prims);
      browse("/");
    } catch {
      setError("Could not load all objects.");
    } finally {
      setBusy(false);
    }
  }

  async function download(attribute?: string) {
    setBusy(true);
    setError("");
    try {
      const result = await unary<{ usda: string }>(
        resourceUrl(base + "GetPrim"), { resource: file, path: selected, attribute },
      );
      const bytes = Uint8Array.from(atob(result.usda), (c) => c.charCodeAt(0));
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob([bytes], { type: "model/vnd.usda" }));
      link.download = (attribute ?? "prim") + ".usda";
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    } catch {
      setError("Could not read the selected object.");
    } finally {
      setBusy(false);
    }
  }

  if (!resource && !local) return <p>Object details are available for visible, indexed models.</p>;
  return (
    <>
      {!local && !all && (
        <div>
          {parent !== "/" && <span>{objectName(parent)}</span>}
          {parent !== "/" && <button onClick={() => browse(parent.slice(0, parent.lastIndexOf("/")) || "/")}>Up</button>}
          <button disabled={busy} onClick={loadAll}>Load all objects</button>
        </div>
      )}
      <input type="search" placeholder="Find an object" aria-label="Filter objects"
        value={filter} onChange={(e) => setFilter(e.target.value)} />
      <select size={8} aria-label="Scene object" value={selected} onChange={(e) => select(e.target.value)}>
        {matches?.map(({ path, type, expandable }) => (
          <option value={path} key={path} title={path}>
            {"\u00a0".repeat(Math.max(0, 2 * (path.split("/").length - 2)))}{objectName(path)} · {objectType(type)}{expandable ? " ›" : ""}
          </option>
        ))}
      </select>
      {matches ? <div>{matches.length} {matches.length === 1 ? "object" : "objects"}</div> : !error && <div>Loading objects…</div>}
      {prim && <div>
        <details>
          <summary>Details</summary>
          <code>{prim.path}</code>
          {Array.isArray(prim.extent) && <div>Bounds · {prim.extent.join(", ")}</div>}
        </details>
        {prim.expandable && <button onClick={() => browse(prim.path)}>Expand</button>}
        {resource && <button disabled={busy} onClick={() => download()}>Download object</button>}
        {resource && ["Mesh", "Points"].includes(prim.type) &&
          <button disabled={busy} onClick={() => download("points")}>Points only</button>}
      </div>}
      {error && <div role="alert">{error}</div>}
    </>
  );
}
