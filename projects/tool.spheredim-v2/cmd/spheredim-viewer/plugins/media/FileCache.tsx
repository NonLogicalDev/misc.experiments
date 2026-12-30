import { useEffect, useState } from "react";
import { CallError, resourceUrl, unary } from "../../src/client/api";
import { fileSize } from "../../src/model/fileSize";
import type { ServiceDetailProps } from "../../src/panels/serviceDetails";
import { fileService } from "./archive";
import "./archive.css";

type CacheInfo = { limitBytes?: string; usedBytes?: string; sourceBytes?: string; hitBytes?: string };

export async function readCacheInfo(id: string, prefix: string | undefined, signal: AbortSignal) {
  const url = resourceUrl([id, prefix, "rpc", fileService, "GetCacheInfo"].filter(Boolean).join("/"));
  try {
    return await unary<CacheInfo>(url, {}, AbortSignal.any([signal, AbortSignal.timeout(3500)]));
  } catch (error) {
    // Older file services advertise the same name but lack this method.
    if (error instanceof CallError && [404, 405, 501].includes(error.status)) return null;
    throw error;
  }
}

export function CacheUsage({ limitBytes, usedBytes, sourceBytes, hitBytes }: CacheInfo) {
  const limit = Number(limitBytes ?? 0), used = Number(usedBytes ?? 0);
  if (!Number.isFinite(limit) || !Number.isFinite(used) || used < 0 || used > limit) return null;
  if (!limit) return <div className="file-cache">File cache disabled</div>;
  // ProtoJSON carries bytes only. Prefer decimal units for round decimal limits.
  const base = limit % 1000 === 0 ? 1000 : 1024;
  const hasReadStats = sourceBytes !== undefined && hitBytes !== undefined;
  const label = hasReadStats ? "File cache" : "ZIP cache";
  return <div className="file-cache">
    {label}
    <meter aria-label={label + " usage"} value={used} max={limit} />
    <span>{fileSize(used, base)} / {fileSize(limit, base)}</span>
    {hasReadStats && (
      <span title="Cumulative file and cache reads since this service started. File reads include read-ahead.">
        {fileSize(Number(sourceBytes), base)} from files · {fileSize(Number(hitBytes), base)} from cache
      </span>
    )}
  </div>;
}

export function FileCache({ server, implementation }: ServiceDetailProps) {
  const [info, setInfo] = useState<CacheInfo | null>();
  const unsupported = info === null;
  useEffect(() => {
    // Each registry refresh supplies a new server. Skip unsupported endpoints until remount.
    if (unsupported) return;
    const controller = new AbortController();
    const { signal } = controller;
    readCacheInfo(server.id, implementation.prefix, signal).then(
      result => { if (!signal.aborted) setInfo(result); },
      () => { if (!signal.aborted) setInfo(undefined); },
    );
    return () => controller.abort();
  }, [server, implementation.prefix, unsupported]);
  return info ? <CacheUsage {...info} /> : null;
}
