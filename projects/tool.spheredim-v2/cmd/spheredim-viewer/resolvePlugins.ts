import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

// Plugin sources belong to the local build. A reconstruction never supplies paths.
export function pluginEntries(root: string, selection: string) {
  const entries = new Set<string>();
  const visiting = new Set<string>();
  function visit(name: string) {
    if (!/^[a-z][a-z0-9-]*$/.test(name))
      throw new Error("Invalid viewer plugin name: " + name);
    const entry = resolve(root, name, "index.tsx");
    if (entries.has(entry)) return;
    if (visiting.has(name)) throw new Error("Cyclic viewer dependency: " + name);
    if (!existsSync(entry)) throw new Error("Unknown viewer plugin: " + name);
    visiting.add(name);
    const manifest = resolve(root, name, "plugin.json");
    if (existsSync(manifest)) {
      const { requires } = JSON.parse(readFileSync(manifest, "utf8"));
      if (!Array.isArray(requires) || requires.some((x) => typeof x !== "string"))
        throw new Error("Expected an array of plugin names in " + manifest);
      for (const dependency of requires) visit(dependency);
    }
    visiting.delete(name);
    entries.add(entry);
  }
  for (const name of selection.split(",")) if (name.trim()) visit(name.trim());
  return [...entries];
}
