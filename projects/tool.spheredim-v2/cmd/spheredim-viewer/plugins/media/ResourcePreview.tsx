import { useEffect, useState } from "react";
import { assetUrl, resourceUrl } from "../../src/client/api";
import { resourcePrefix } from "../../src/client/resources";
import { fileSize } from "../../src/model/fileSize";
import { unavailableReason, type Artifact } from "../../src/model/types";
import { ArchiveBrowser } from "./ArchiveBrowser";
import { previewBytes, readMemberText } from "./archive";
import "./resource-preview.css";

type FileInfo = { name: string; size?: number; contentType?: string };
type Source = FileInfo & { url: string };

function fileKind({ name, contentType }: FileInfo) {
  const mime = contentType?.split(";")[0].trim().toLowerCase() ?? "";
  if (/\.(zip|usdz)$/i.test(name) || /^(application\/(x-zip-compressed|zip)|model\/vnd\.usdz\+zip)$/.test(mime)) return "archive";
  if (/\.ply$/i.test(name) || /\/(x-)?ply$/.test(mime)) return "ply";
  if (mime.startsWith("image/") || /\.(jpe?g|png|gif|webp|avif|svg|bmp|ico)$/i.test(name)) return "image";
  if (mime.startsWith("audio/") || /\.(mp3|wav|m4a|ogg|flac|opus)$/i.test(name)) return "audio";
  if (mime.startsWith("video/") || /\.(mp4|mov|webm|m4v|ogv)$/i.test(name)) return "video";
  if (/[+/]json$/.test(mime) || /\.json$/i.test(name)) return "json";
  if (mime.startsWith("text/") || /[+/]xml$/.test(mime) ||
      /\.(txt|csv|tsv|log|md|obj|mtl|usda|xml|ya?ml|toml|ini|jsonl|ndjson|html?|css|js|ts|py|sh)$/i.test(name)) return "text";
  return "binary";
}

export function ResourcePreview({ uri, ...info }: FileInfo & { uri: string }) {
  let url;
  try {
    if (!uri.startsWith(resourcePrefix)) throw Error();
    url = resourceUrl(uri.slice(resourcePrefix.length));
  } catch {
    return <p>Invalid resource path.</p>;
  }
  const archive = fileKind(info) === "archive" && info.size !== 0;
  return <div className="resource-preview" key={uri}>
    {archive ? <ArchiveBrowser uri={uri} preview={entry =>
      <FilePreview name={entry.name} size={entry.size} url={entry.url!} />} /> :
      <FilePreview {...info} url={url} />}
  </div>;
}

export function ProjectFilePreview({ artifact, name }: { artifact: Artifact; name: string }) {
  const reason = unavailableReason(artifact);
  if (reason) return <p>File unavailable ({reason}).</p>;
  const { id, sizeBytes } = artifact;
  const info = { name, size: Number(sizeBytes), contentType: artifact.mediaType || artifact.contentType };
  // Restrict archives to the project asset. A secondary resource location
  // would switch ArchiveBrowser to provider lookup and project navigation.
  return <div className="resource-preview" key={id}>
    {fileKind(info) === "archive" && info.size !== 0
      ? <ArchiveBrowser artifact={{ id, sizeBytes }} />
      : <FilePreview {...info} url={assetUrl(id)} />}
  </div>;
}

function FilePreview(source: Source) {
  const { size, url, name } = source;
  const kind = fileKind(source);
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const fail = () => setFailed(true);
  if (size === 0) return <p>Empty file</p>;
  if (failed) return <p>File unavailable or unsupported by this browser.</p>;
  if (kind === "image") {
    if (!open && !(size !== undefined && size > 0 && size <= 16 * 1024 ** 2))
      return <button className="resource-load" onClick={() => setOpen(true)}>
        Load image ({fileSize(size ?? NaN)})</button>;
    return <img alt={name} src={url} onError={fail} />;
  }
  if (kind === "audio" || kind === "video") {
    const Player = kind;
    return <Player controls preload="none" src={url} onError={fail} />;
  }
  return <Prefix source={source} />;
}

function Prefix({ source }: { source: Source }) {
  const { url, name, size, contentType } = source;
  const [message, setMessage] = useState("Loading…");
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    readOverview({ url, name, size, contentType }, signal)
      .then(value => { if (!signal.aborted) setMessage(value); })
      .catch(err => { if (!signal.aborted) setMessage("Preview unavailable. " + String(err)); });
    return () => controller.abort();
  }, [url, name, size, contentType]);
  return <pre>{message}</pre>;
}

export async function readOverview(source: Source, signal: AbortSignal) {
  const kind = fileKind(source);
  if (kind === "json" || kind === "text")
    return readMemberText({ ...source, size: source.size ?? NaN,
      name: kind === "json" ? "preview.json" : source.name }, signal);

  const bytes = await previewBytes(source.url, kind === "ply" ? 65536 : 256, signal);
  if (!bytes.length) return "Empty file";
  if (kind === "ply") {
    const header = new TextDecoder().decode(bytes).match(/^ply\r?\n[\s\S]*?\nend_header(?=\r?\n|$)/);
    if (header) return header[0];
  }
  const sample = bytes.subarray(0, 256);
  const lines = ["Binary preview · " + fileSize(sample.length), ""];
  for (let i = 0; i < sample.length; i += 16) {
    const row = sample.subarray(i, i + 16);
    const hex = Array.from(row, x => x.toString(16).padStart(2, "0")).join(" ");
    const ascii = Array.from(row, x => x >= 32 && x < 127 ? String.fromCharCode(x) : ".").join("");
    lines.push(i.toString(16).padStart(4, "0") + "  " + hex.padEnd(47) + "  " + ascii);
  }
  return lines.join("\n");
}
