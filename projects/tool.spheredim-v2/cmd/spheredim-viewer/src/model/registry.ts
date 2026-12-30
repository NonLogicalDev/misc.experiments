// Dispatch by canonical, versioned protobuf name, independent of URL prefix.
export const types = {
  graph: "spheredim.project.v1.Graph",
  scene: "spheredim.viewer.v1.Scene",
  path: "spheredim.viewer.v1.CameraTrack",
  poses: "spheredim.viewer.v1.CameraPoses",
  points: "spheredim.viewer.v1.PointCloud",
  command: "spheredim.compute.v1.Command",
  native: "spheredim.compute.v1.Native",
} as const;
export const extensionRegistry = new Map<string, string>([
  [types.graph, "graph"],
  [types.scene, "scene"],
  [types.path, "path"],
  [types.poses, "poses"],
  [types.points, "points"],
  [types.command, "command"],
  [types.native, "native"],
]);

/** Keep the complete protobuf name and version while ignoring the URL prefix. */
export function canonicalType(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const name = value.slice(value.lastIndexOf("/") + 1);
  return name || undefined;
}
export function matchesType(value: unknown, expected: string): boolean {
  return canonicalType(value) === expected;
}
export function extensionKind(value: unknown): string | undefined {
  const name = canonicalType(value);
  return name ? extensionRegistry.get(name) : undefined;
}

export function nodeType(node: { typedConfig?: Record<string, unknown> }) {
  const name =
    canonicalType(node.typedConfig?.["@type"])?.split(".").pop() ?? "Node";
  return (
    name.replace(/Node$/, "").replace(/([a-z])([A-Z])/g, "$1 $2") || "Node"
  );
}
