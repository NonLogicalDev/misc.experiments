import { pluginEntries } from "./resolvePlugins";
import { defineConfig } from "vite";

// Only local code selected at build time may register plugins. Project files
// select panels by protobuf type, never by a JavaScript path.
export default defineConfig(() => {
  const entries = pluginEntries("plugins", process.env.SPHEREDIM_PLUGINS ?? "");
  const id = "virtual:spheredim-plugins";
  return {
    plugins: [
      {
        name: "spheredim-plugins",
        resolveId(source) {
          if (source === id) return "\0" + id;
        },
        load(source) {
          if (source !== "\0" + id) return;
          const imports = entries.map(
            (path, i) => `import { register as p${i} } from ${JSON.stringify(path)};`,
          );
          const calls = entries.map((_, i) => `p${i}();`);
          return [...imports, "export function registerPlugins() {", ...calls, "}"].join("\n");
        },
      },
    ],
  };
});
