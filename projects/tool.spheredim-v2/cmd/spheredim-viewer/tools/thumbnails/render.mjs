// Render once on the viewer host. Clients only need the JPEGs and manifest.
import { chromium } from "playwright-core";
import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";

const [base, config, output, ...selection] = process.argv.slice(2);
if (!output) throw Error("Usage: node render.mjs VIEWER_URL SOURCES.json DIRECTORY [PROJECT_ID ...]");
const { origin } = new URL(base);
const sources = JSON.parse(await readFile(config, "utf8"));
const ids = selection.length ? selection : Object.keys(sources);
await mkdir(output, { recursive: true });
const index = join(output, "manifest.json");
const manifest = new Map();
if (selection.length) {
  try {
    for (const [id, file] of Object.entries(JSON.parse(await readFile(index, "utf8"))))
      manifest.set(id, file);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

function sourceURL(id, source) {
  const project = "/projects/" + id + "/";
  if ([source.view, source.image, source.artifact].filter(Boolean).length !== 1)
    throw Error(id + ": choose one view, image or artifact");
  const url = new URL(source.view || source.image || project + "api/assets/" + encodeURIComponent(source.artifact), origin);
  if (url.origin !== origin || url.username || url.password ||
      (source.view ? url.pathname !== project : ![project + "api/", "/api/resources/"].some(p => url.pathname.startsWith(p))))
    throw Error(id + ": use a viewer link for this project or a local image resource");
  return url.href;
}

async function capture(page, url, source) {
  if (!source.view) {
    // Project assets may be served as application/octet-stream. Let the
    // browser decode the bytes, and avoid pulling a model as an image.
    const limit = 64 * 1024 * 1024;
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(60000) });
    if (!response.ok || Number(response.headers.get("content-length")) > limit) {
      await response.body?.cancel();
      throw Error("Expected an image up to 64 MiB, HTTP " + response.status);
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > limit) throw Error("Image exceeds 64 MiB");
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }

  await page.goto(url, { waitUntil: "domcontentloaded" });
  const canvas = page.locator(".model-canvas canvas:visible").first();
  await canvas.waitFor({ timeout: 60000 });
  await page.addStyleTag({ content: `
    .model-panel { position: fixed !important; inset: 0 !important; z-index: 10000; }
    .model-panel > :not(.model-canvas) { visibility: hidden !important; }
    .model-canvas { position: absolute !important; inset: 0 !important; }
  ` });
  // Paged scenes stream more detail after the first visible frame.
  await page.locator(".model-status").waitFor({ state: "detached", timeout: 60000 });
  await page.waitForTimeout(source.settleMs ?? 3500);
  return page.screenshot({ timeout: 90000 });
}

async function thumbnail(page, data, source) {
  const encoded = await page.evaluate(async ({ data, rotate = 0, crop }) => {
    const img = new Image();
    img.src = "data:image/png;base64," + data;
    await img.decode();
    const [x, y, w, h] = crop ?? [0, 0, img.width, img.height];
    if (![0, 90, 180, 270].includes(rotate) || ![x,y,w,h].every(Number.isInteger) ||
        x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > img.width || y + h > img.height)
      throw Error("Invalid rotation or source pixel crop");
    const canvas = document.createElement("canvas");
    canvas.width = 480;
    canvas.height = 270;
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    ctx.translate(240, 135);
    ctx.rotate(rotate * Math.PI / 180);
    const scale = rotate % 180 ? Math.max(270 / w, 480 / h) : Math.max(480 / w, 270 / h);
    ctx.scale(scale, scale);
    ctx.drawImage(img, x, y, w, h, -w / 2, -h / 2, w, h);
    const pixels = ctx.getImageData(0, 0, 480, 270).data;
    if (!pixels.some((v, i) => Math.abs(v - pixels[i % 4]) > 8)) throw Error("Blank frame");
    return canvas.toDataURL("image/jpeg", 0.88).split(",")[1];
  }, { data: data.toString("base64"), rotate: source.rotate, crop: source.crop });
  return Buffer.from(encoded, "base64");
}

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM,
  args: ["--use-gl=angle", "--use-angle=swiftshader"],
});
try {
  for (const id of ids) {
    if (!/^[\w-][\w.-]{0,159}$/.test(id) || !Object.hasOwn(sources, id)) throw Error("Unknown project " + id);
    const source = sources[id];
    const url = sourceURL(id, source);
    const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
    console.log("Rendering", id);
    const jpeg = await thumbnail(page, await capture(page, url, source), source);
    await page.close();
    const hash = createHash("sha256").update(jpeg).digest("hex").slice(0, 16);
    const filename = id + "-" + hash + ".jpg";
    await writeFile(join(output, filename), jpeg);
    manifest.set(id, filename);
  }
  const tmp = index + "." + process.pid;
  await writeFile(tmp, JSON.stringify(Object.fromEntries(manifest), null, 2) + "\n");
  await rename(tmp, index);
} finally {
  await browser.close();
}
