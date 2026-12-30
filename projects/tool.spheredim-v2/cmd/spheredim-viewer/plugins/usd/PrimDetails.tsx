import { useState } from "react";
import { copyText } from "../../src/client/copy";
import { identity as unitMatrix } from "../scene/layers";
import { fileSize } from "../../src/model/fileSize";
import { unavailableReason } from "../../src/model/types";
import { resourcePrefix } from "../../src/client/resources";
import type { TreePrim } from "./tree";
import type { Sources } from "./provenance";

const formats = new Map(Object.entries({
  poses: "Camera poses", rad: "Gaussian splats", spz: "Gaussian splats",
  splat: "Gaussian splats", "gaussian-ply": "Gaussian splats",
  "points-ply": "Point cloud", "mesh-ply": "Mesh", usdz: "USD package", usda: "USD stage",
}));
export function dataType(p: TreePrim) {
  const format = p.attributes?.["spheredim:format"];
  return format && formats.get(format) || p.type;
}
export function sourceName(p: TreePrim) {
  const attrs = p.attributes;
  return attrs?.["spheredim:source"]?.replace(/^@|@$/g, "") ||
    attrs?.["spheredim:resource"]?.split("/").at(-1);
}

type Source = ReturnType<Sources["find"]>;

function Producer({ source }: { source: Source }) {
  const { writer, checkpoint } = source;
  if (!writer) return <>No recorded producer</>;
  const { job } = writer;
  const params = new URLSearchParams({
    tab: "graph", graph: job.graph_id, revision: job.revision, node: job.node_id,
  });
  return <a href={"?" + params}>
    {checkpoint && "#" + checkpoint.number + " "}{checkpoint?.title || job.node_id}
  </a>;
}

function Input({ name, source }: { name: string; source: Source }) {
  return <div>
    <dt>{name}</dt>
    <dd>{source.writer ? <Producer source={source} /> :
      source.artifact?.locations?.[0] || source.id}</dd>
  </div>;
}

function ResourceURI({ uri }: { uri: string }) {
  const [result, setResult] = useState("Copy");
  return <div className="usd-uri">
    <code>{uri}</code>
    <button type="button" aria-label="Copy resource URI" onClick={async () =>
      setResult(await copyText(uri) ? "Copied" : "Select text")}>{result}</button>
  </div>;
}

function display(value: string) {
  if (/^[{[]/.test(value)) {
    try { return JSON.stringify(JSON.parse(value), null, 2); } catch { /* plain text */ }
  }
  return value;
}

export function PrimDetails({ prim, count, catalog, bindings }: {
  prim: TreePrim; count?: number; catalog: Sources; bindings: Record<string, string>;
}) {
  const attrs = prim.attributes ?? {};
  const port = attrs["spheredim:port"];
  const uri = attrs["spheredim:resource"];
  const ref = uri || (
    port && Object.hasOwn(bindings, port) ? bindings[port] : undefined);
  const source = ref ? catalog.find(ref) : undefined;
  const name = sourceName(prim);
  const { artifact, writer } = source ?? {};
  const inputs = Object.entries(writer?.job.inputs ?? {});
  const same = inputs.find(([key]) => key === writer?.port);
  const others = inputs.filter(pair => pair !== same);
  const url = artifact && !unavailableReason(artifact) &&
    "?" + new URLSearchParams({ tab: "preview", asset: artifact.id, port: port || "artifact" });
  const matrix = attrs["xformOp:transform"];
  const identity = matrix === JSON.stringify(unitMatrix);
  const location = uri || artifact?.locations?.find(s => s.startsWith(resourcePrefix));
  const title = attrs["spheredim:title"] || prim.path.split("/").at(-1);
  return <section aria-label="Prim details">
    <h3>{title}</h3>
    <dl>
      <dt>Data</dt><dd>{dataType(prim)}{artifact?.sizeBytes && " · " + fileSize(Number(artifact.sizeBytes))}</dd>
      {(name || ref) && <><dt>Source</dt><dd>{url ? <a href={url}>{name || artifact?.id}</a> : name || ref}
        {port && " · port " + port}</dd></>}
      {writer && source && <><dt>Produced by</dt><dd><Producer source={source} /></dd></>}
      {same && <><dt>Input · {same[0]}</dt><dd><Producer source={catalog.find(same[1])} /></dd></>}
      {count != null && <><dt>Children</dt><dd>{count}</dd></>}
      {attrs["spheredim:cameraPort"] && <><dt>Camera port</dt><dd>{attrs["spheredim:cameraPort"]}</dd></>}
      {attrs["spheredim:metadata:poseCount"] && <><dt>Poses</dt><dd>{attrs["spheredim:metadata:poseCount"]}</dd></>}
      {attrs["spheredim:metadata:trainingGaussianCount"] && <><dt>Gaussians</dt><dd>{attrs["spheredim:metadata:trainingGaussianCount"]}</dd></>}
      {matrix && <><dt>Transform</dt><dd>{identity ? "Identity" : matrix}</dd></>}
      <dt>{prim.type}</dt><dd>{prim.path}</dd>
    </dl>
    {location && <ResourceURI uri={location} />}
    {others.length > 0 && <details><summary>Other inputs ({others.length})</summary>
      <dl>{others.map(([key, id]) => <Input key={key} name={key} source={catalog.find(id)} />)}</dl>
    </details>}
    {source && <details><summary>Artifact and storage locations</summary>
      <dl>
        <dt>Artifact ID</dt><dd>{source.id}</dd>
        {writer && <>
          <dt>Graph</dt><dd>{writer.job.graph_id} · revision {writer.job.revision}</dd>
          <dt>Output</dt><dd>{writer.job.node_id} / {writer.port}</dd>
          <dt>Attempt</dt><dd>{writer.job.id}</dd>
          <dt>Checkpoint</dt><dd>{writer.job.checkpoint_id}</dd>
        </>}
        {artifact?.locations?.map(path => <div key={path}>
          <dt>{path.startsWith(resourcePrefix) ? "Resource" : "Project path"}</dt><dd>{path}</dd>
        </div>)}
      </dl>
    </details>}
    <details><summary>USD attributes ({Object.keys(attrs).length})</summary>
      <dl>
        {Array.isArray(prim.extent) && <><dt>Bounds</dt><dd>{prim.extent.join(", ")}</dd></>}
        {Object.entries(attrs).map(([key, value]) =>
          <div key={key}><dt>{key}</dt><dd>{display(value)}</dd></div>)}
      </dl>
    </details>
  </section>;
}
