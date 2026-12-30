import { expect, test } from "bun:test";
import { inspectArchive, readMemberText } from "../plugins/media/archive";

test("a mounted file service can list an archive and preview a selected file without downloading the ZIP", async () => {
  const saved = globalThis.fetch;
  const signal = new AbortController().signal;
  const service = "spheredim.files.v1.FileService";
  const root = "/api/resources/scans/imports/";
  const name = "scan 1/pose+1.json";
  const uri = "resource:scans/imports/data/scan 1.zip";
  try {
    globalThis.fetch = (async (url, options) => {
      if (url === "/api/rpc/spheredim.rpc.v1.ArtifactRegistry/List")
        return Response.json({ servers: [{ id: "scans", implementations: [
          { name: "files", services: [service], prefix: "imports" },
        ] }] });
      if (url === root + "rpc/" + service + "/Inspect") {
        expect(JSON.parse(String(options?.body))).toEqual({ path: "data/scan 1.zip" });
        return Response.json({ members: [
          { name: "locked", bytes: "5" },
          { name, bytes: "7", href: "member?name=scan+1%2Fpose%2B1.json" },
        ] });
      }
      expect(url).toBe(root + "data/scan%201.zip/member?name=scan+1%2Fpose%2B1.json");
      expect(new Headers(options?.headers).get("Range")).toBe("bytes=0-65535");
      return new Response('{"x":1}', { status: 206 });
    }) as typeof fetch;
    const entries = await inspectArchive(uri, signal);
    expect(entries?.length).toBe(2);
    const file = entries!.find(e => e.name === name)!;
    expect(JSON.parse(await readMemberText(file, signal))).toEqual({ x: 1 });
    expect(entries!.find(e => e.name === "locked")?.url).toBeUndefined();
  } finally {
    globalThis.fetch = saved;
  }
});

test("text previews reject a server that ignores the member range", async () => {
  const saved = globalThis.fetch;
  try {
    globalThis.fetch = (async () => new Response("entire mesh")) as typeof fetch;
    const member = { name: "mesh.obj", size: 9000000, url: "/file/member?name=mesh.obj" };
    await expect(readMemberText(member, new AbortController().signal)).rejects.toThrow("Partial read");
  } finally {
    globalThis.fetch = saved;
  }
});
