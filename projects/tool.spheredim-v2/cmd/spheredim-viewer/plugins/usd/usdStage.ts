import {
  USDAParser,
  type UsdaBlock,
} from "three/addons/loaders/usd/USDAParser.js";

import { resourceParts, validateResourceURI } from "../../src/client/resources";
import { type LayerSpec as StagePrim, validateMatrix } from "../scene/layers";
export {
  type LayerSpec as StagePrim,
  identity,
  validateMatrix,
} from "../scene/layers";
const formats = new Set([
  "usdz",
  "usda",
  "mesh-ply",
  "points-ply",
  "gaussian-ply",
  "splat",
  "spz",
  "rad",
  "poses",
]);
function binding(name: string) {
  if (
    typeof name !== "string" ||
    !/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(name) ||
    Object.hasOwn(Object.prototype, name) ||
    name === "prototype"
  )
    throw Error("Expected a safe SphereDim ID or port name");
}

function validate(prims: StagePrim[]) {
  const ids = new Set<string>();
  for (const p of prims) {
    binding(p.id);
    if (ids.has(p.id)) throw Error("Duplicate SphereDim ID " + p.id);
    ids.add(p.id);
    binding(p.port);
    if (p.resource !== undefined) validateResourceURI(p.resource);
    if (p.source !== undefined) {
      if (typeof p.source !== "string" || /[:@"'\[\]]/.test(p.source))
        throw Error("Expected a relative USD asset path");
      resourceParts("source/" + p.source);
    }
    if (p.metadata !== undefined) {
      if (!p.metadata || typeof p.metadata !== "object" || Array.isArray(p.metadata))
        throw Error("Expected a metadata record");
      for (const [key, value] of Object.entries(p.metadata)) {
        if (!/^[A-Za-z_]\w*$/.test(key) || Object.hasOwn(Object.prototype, key) || key === "prototype")
          throw Error("Invalid metadata key " + key);
        if (typeof value !== "string" || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value))
          throw Error("Invalid metadata value for " + key);
      }
    }
    if (p.cameraPort !== undefined) binding(p.cameraPort);
    if (!formats.has(p.format))
      throw Error("Unsupported stage format " + p.format);
    if (typeof p.visible !== "boolean") throw Error("Invalid visibility");
    if (
      typeof p.title !== "string" ||
      /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(p.title)
    )
      throw Error("Invalid stage title");
    if (p.size !== undefined && (!Number.isFinite(p.size) || p.size <= 0))
      throw Error("Expected a positive point size");
    validateMatrix(p.matrix);
  }
}

// USD uses row vectors, so its translation lives in the fourth row.
function transpose(m: number[]) {
  return m.map((_, i) => m[(i % 4) * 4 + Math.floor(i / 4)]);
}

const id = "custom string spheredim:id";
const title = "custom string spheredim:title";
const format = "custom token spheredim:format";
const port = "custom string spheredim:port";
const source = "custom asset spheredim:source";
const resource = "custom string spheredim:resource";
const camera = "custom string spheredim:cameraPort";
const size = "custom double spheredim:pointSizePx";
const metadataPrefix = "custom string spheredim:metadata:";
const visibility = "token visibility";
const matrix = "matrix4d xformOp:transform";
const order = "uniform token[] xformOpOrder";
const fields = new Set([
  id,
  title,
  format,
  port,
  source,
  resource,
  camera,
  size,
  visibility,
  matrix,
  order,
]);

export function writeStage(prims: StagePrim[]): string {
  validate(prims);
  const lines = [
    "#usda 1.0",
    "(",
    '    defaultPrim = "World"',
    "    metersPerUnit = 1",
    '    upAxis = "Z"',
    ")",
    "",
    'def Xform "World"',
    "{",
  ];
  for (const p of prims) {
    // Escape punctuation so a-b, a_b and a.b are distinct USD identifiers.
    const name = p.id
      .replaceAll("_", "__")
      .replaceAll("-", "_h")
      .replaceAll(".", "_d");
    const usd = transpose(p.matrix);
    const rows = [0, 4, 8, 12].map(
      (i) => "(" + usd.slice(i, i + 4).join(", ") + ")",
    );
    function attr(field: string, value: string | number | undefined) {
      if (value !== undefined)
        lines.push(`        ${field} = ${JSON.stringify(value)}`);
    }
    lines.push(`    def Xform "Layer_${name}"`, "    {");
    attr(id, p.id);
    attr(title, p.title);
    attr(format, p.format);
    attr(port, p.port);
    if (p.source) lines.push(`        ${source} = @${p.source}@`);
    attr(resource, p.resource);
    attr(camera, p.cameraPort);
    attr(size, p.size);
    for (const [key, value] of Object.entries(p.metadata ?? {}))
      attr(metadataPrefix + key, value);
    attr(visibility, p.visible ? "inherited" : "invisible");
    lines.push(
      `        ${matrix} = (${rows.join(", ")})`,
      `        ${order} = ["xformOp:transform"]`,
      "    }",
    );
  }
  return [...lines, "}", ""].join("\n");
}

// usdcat may change quote styles and emit multiline labels. Normalize quoted
// strings before Three.js counts square brackets for array continuations.
function normalize(text: string) {
  if (!/^#usda 1\.0[ \t]*\r?\n/.test(text)) throw Error("Expected #usda 1.0");
  const tokens = /#[^\n]*|("""|'''|"|')((?:\\.|(?!\1)[^\\])*)\1/g;
  const escapes: Record<string, string> = {
    n: "\n",
    r: "\r",
    t: "\t",
    '"': '"',
    "'": "'",
    "\\": "\\",
  };
  const body = text
    .slice(text.indexOf("\n"))
    .replace(tokens, (_, quote, content) => {
      if (!quote) return "";
      const value = content.replace(/\\(.)/g, (_: string, code: string) => {
        if (!(code in escapes)) throw Error("Unsupported USDA string escape");
        return escapes[code];
      });
      return JSON.stringify(value)
        .replaceAll("[", "\\u005b")
        .replaceAll("'", "\\u0027");
    });
  return [
    "#usda 1.0",
    ...body
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean),
  ];
}

// Three's parseText silently coalesces duplicate definitions and ignores some
// statements. Check that the parsed tree accounts for every declaration.
function checkStructure(root: UsdaBlock, lines: string[]) {
  let i = 0;
  function consume(expected: string) {
    if (lines[i++] !== expected)
      throw Error("Duplicate or unsupported USDA declaration near line " + i);
  }
  function walk(block: UsdaBlock, depth: number) {
    if (depth > 2) throw Error("Unsupported nested USD prim");
    for (const [key, value] of Object.entries(block)) {
      if (typeof value === "string") {
        const line = lines[i++];
        const at = line?.indexOf("=");
        if (
          !line ||
          at < 0 ||
          line.slice(0, at).trim() !== key ||
          line.slice(at + 1).trim() !== value
        )
          throw Error("Duplicate or unsupported USDA attribute " + key);
      } else {
        const meta = key === "#usda 1.0";
        if (!meta && lines[i] === key + " {") i++;
        else {
          consume(key);
          consume(meta ? "(" : "{");
        }
        walk(value, depth + 1);
        consume(meta ? ")" : "}");
      }
    }
  }
  walk(root, 0);
  if (i !== lines.length) throw Error("Unsupported USDA content after /World");
}

function scalar(block: UsdaBlock, key: string) {
  const value = block[key];
  if (typeof value !== "string")
    throw Error("Missing or invalid USDA field " + key);
  return value;
}

function string(block: UsdaBlock, key: string): string {
  const raw = scalar(block, key);
  if (!raw.startsWith('"')) throw Error("Expected a quoted string for " + key);
  return JSON.parse(raw);
}

function number(raw: string) {
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw))
    throw Error("Expected a numeric USD value");
  return Number(raw);
}

function readMatrix(raw: string) {
  const rows = JSON.parse(raw.replaceAll("(", "[").replaceAll(")", "]"));
  if (
    /[\[\]]/.test(raw) ||
    !Array.isArray(rows) ||
    rows.length !== 4 ||
    rows.some((r) => !Array.isArray(r) || r.length !== 4)
  )
    throw Error("Expected a USD matrix4d");
  return transpose(rows.flat());
}

function readPrim(key: string, block: string | UsdaBlock): StagePrim {
  if (typeof block === "string" || !/^def Xform "[A-Za-z_]\w*"$/.test(key))
    throw Error("Expected an Xform child of /World, got " + key);
  const metadata: [string, string][] = [];
  for (const attr of Object.keys(block)) {
    if (attr.startsWith(metadataPrefix))
      metadata.push([attr.slice(metadataPrefix.length), string(block, attr)]);
    else if (!fields.has(attr)) throw Error("Unsupported USDA attribute " + attr);
  }
  if (!/^\[\s*"xformOp:transform"\s*\]$/.test(scalar(block, order)))
    throw Error("Only one static xformOp:transform is supported");
  const asset = source in block ? scalar(block, source) : undefined;
  if (asset !== undefined && !/^@[^@]+@$/.test(asset))
    throw Error("Expected a USD asset path");
  const token = string(block, visibility);
  if (token !== "inherited" && token !== "invisible")
    throw Error("Unsupported USD visibility " + token);
  return {
    id: string(block, id),
    title: string(block, title),
    format: string(block, format),
    port: string(block, port),
    ...(asset !== undefined && { source: asset.slice(1, -1) }),
    ...(resource in block && { resource: string(block, resource) }),
    ...(camera in block && { cameraPort: string(block, camera) }),
    ...(size in block && { size: number(scalar(block, size)) }),
    ...(metadata.length > 0 && { metadata: Object.fromEntries(metadata) }),
    visible: token === "inherited",
    matrix: readMatrix(scalar(block, matrix)),
  };
}

export function readStage(usda: string): StagePrim[] {
  const lines = normalize(usda);
  const root = new USDAParser().parseText(lines.join("\n"));
  checkStructure(root, lines);
  const header = root["#usda 1.0"];
  const world = root['def Xform "World"'];
  if (
    !header ||
    typeof header !== "object" ||
    !world ||
    typeof world !== "object" ||
    Object.keys(root).length !== 2 ||
    Object.keys(header).some(
      (key) => !["defaultPrim", "metersPerUnit", "upAxis", "doc"].includes(key),
    ) ||
    string(header, "defaultPrim") !== "World" ||
    string(header, "upAxis") !== "Z" ||
    number(scalar(header, "metersPerUnit")) !== 1
  )
    throw Error("Expected a single Z-up /World Xform in metres");
  // usdcat --flatten can add a documentation string about the root layer.
  if ("doc" in header) string(header, "doc");
  const prims = Object.entries(world).map(([key, block]) =>
    readPrim(key, block),
  );
  validate(prims);
  return prims;
}
