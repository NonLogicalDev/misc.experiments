import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { register } from "../plugins/media";
import { defaultWorkspace, withArtifactServers } from "../src/app/defaultWorkspace";
import { ArtifactServerList } from "../src/panels/ArtifactServersPanel";
import { registerServiceDetail } from "../src/panels/serviceDetails";
import { selectedTab } from "../src/workspace/routes";

test("the registry is available alongside saved panels without breaking existing links", () => {
  const saved = { title: "Old files", root: { panel: { id: "artifacts" } } };
  const workspace = withArtifactServers({ windows: [{ tabs: [saved] }] });
  const tabs = withArtifactServers(workspace).windows!.flatMap(w => w.tabs ?? []);
  const open = (key: string) => tabs[selectedTab(tabs, new URLSearchParams({ tab: key })).index];
  expect(open("artifacts").title).toBe("Old files");
  expect(open("artifacts-2").title).toBe("Artifacts");
  expect(tabs.filter(t => t.title === "Artifacts")).toHaveLength(1);
  const defaults = withArtifactServers(defaultWorkspace).windows!.flatMap(w => w.tabs ?? []);
  expect(defaults.filter(t => t.title === "Artifacts")).toHaveLength(1);
});

test("the registry shows public routes and counts each available artifact once per server", () => {
  const html = renderToStaticMarkup(<ArtifactServerList
    project={{ id: "scan", artifacts: [
      { id: "a", locations: ["resource:nas/a", "resource:nas/b", "resource:offline/a"] },
      { id: "b", availability: "EXPIRED", locations: ["resource:nas/c", "resource:gone/c"] },
    ] }}
    servers={[{ id: "nas", endpoint: "[::1]:9000", description: "Survey archive", implementations: [
      { name: "files", defaultReader: true },
      { name: "usd", prefix: "scenes", operations: ["stage.usda"] },
      { name: "metadata", services: ["scan.v1.Index"] },
    ] }]}
  />);
  for (const text of ["[::1]:9000", "Survey archive", "Default reader", "resource:nas/scenes/",
    "/stage.usda", "RPC only", "scan.v1.Index", "1 artifact in this project", "offline"])
    expect(html).toContain(text);
  expect(html).not.toContain("gone");
});

test("an empty registry is distinct from a server that only reports its ID", () => {
  const view = (servers: { id: string }[]) =>
    renderToStaticMarkup(<ArtifactServerList project={{ id: "scan" }} servers={servers} />);
  expect(view([])).toContain("No artifact servers");
  expect(view([{ id: "older" }])).toContain("Configuration unavailable");
});

test("Artifacts renders a plugin's details only on routes advertising its service", () => {
  const view = () => renderToStaticMarkup(<ArtifactServerList project={{ id: "scan" }} servers={[
    { id: "nas", implementations: [
      { name: "index", prefix: "photos", services: ["scan.v1.Index"] },
      { name: "files", services: ["scan.v1.Reader"] },
    ] },
  ]} />);
  const remove = registerServiceDetail("scan.v1.Index", ({ server, implementation }) =>
    <span>Index at {server.id}/{implementation.prefix}</span>);
  try {
    expect(view().match(/Index at [^<]*/g)).toEqual(["Index at nas/photos"]);
  } finally {
    remove();
  }
  expect(view()).not.toContain("Index at");
});

test("the media plugin offers Browse for each mounted file service", () => {
  const view = () => renderToStaticMarkup(<ArtifactServerList project={{ id: "scan" }} servers={[
    { id: "survey", implementations: [
      { name: "reader", services: ["spheredim.files.v1.FileService"] },
      { name: "archive", prefix: "old", services: ["spheredim.files.v1.FileService"] },
      { name: "catalog", prefix: "index", services: ["scan.v1.Index"] },
    ] },
  ]} />);
  const remove = register();
  try {
    const html = view();
    expect(html).toContain('aria-label="Browse files on survey"');
    expect(html).toContain('aria-label="Browse files on survey/old"');
    expect(html).not.toContain("Browse files on survey/index");
    expect(html).not.toContain("<dialog");
  } finally {
    remove();
  }
  expect(view()).not.toContain("Browse files on");
});

test("project storage remains accessible when no provider publishes the files", () => {
  const remove = register();
  try {
    const project = { id: "room", artifacts: [
      { id: "local", locations: ["assets/camera.json"] },
      { id: "remote", locations: ["resource:survey/data"] },
    ] };
    const html = renderToStaticMarkup(<ArtifactServerList project={project} servers={[]} />);
    expect(html).toContain('aria-label="Browse local project files"');
    expect(html).toContain('1 local file');
    expect(html).toContain('survey');
  } finally {
    remove();
  }
});
