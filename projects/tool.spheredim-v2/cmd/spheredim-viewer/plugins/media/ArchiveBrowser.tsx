import { useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Download, File, Image } from "lucide-react";
import type { Artifact } from "../../src/model/types";
import { fileSize } from "../../src/model/fileSize";
import { resourcePrefix } from "../../src/client/resources";
import { archiveListing } from "../../src/panels/assetRead";
import { navigate, useRoute } from "../../src/workspace/routes";
import { inspectArchive, readMemberText, type ArchiveEntry } from "./archive";
import "./archive.css";

const image = /\.(jpe?g|png|gif|webp|avif)$/i;
const text = /\.(json|txt|csv|log|md|obj|mtl|usda|xml|ya?ml)$/i;
const pageSize = 50;

export function ArchiveBrowser({ artifact }: { artifact: Artifact }) {
  const [entries, setEntries] = useState<ArchiveEntry[]>();
  const [message, setMessage] = useState("Reading archive directory…");
  const uri = artifact.locations?.find(loc => loc.startsWith(resourcePrefix));
  const { id, sizeBytes } = artifact;
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      const members = uri && await inspectArchive(uri, signal);
      if (members) {
        if (!signal.aborted) setEntries(members);
      } else {
        const listing = await archiveListing(id, Number(sizeBytes), signal);
        if (!signal.aborted) setMessage(listing);
      }
    }
    load().catch(err => { if (!signal.aborted) setMessage(String(err)); });
    return () => controller.abort();
  }, [uri, id, sizeBytes]);
  return entries ? <Directory entries={entries} /> : <pre>{message}</pre>;
}

function Directory({ entries }: { entries: ArchiveEntry[] }) {
  const route = useRoute();
  const [filter, setFilter] = useState("");
  const [extension, setExtension] = useState("");
  const [page, setPage] = useState(0);
  const types = useMemo(() => {
    const counts = new Map<string, number>();
    for (const { name } of entries) {
      const ext = name.match(/\.[a-z0-9]+$/i)?.[0].toLowerCase();
      if (ext) counts.set(ext, (counts.get(ext) ?? 0) + 1);
    }
    return [...counts].sort();
  }, [entries]);
  const needle = filter.trim().toLowerCase();
  const matches = useMemo(() => entries.filter(e =>
    e.name.toLowerCase().endsWith(extension) && e.name.toLowerCase().includes(needle)),
    [entries, extension, needle]);
  const selected = route.get("member");
  const current = entries.find(e => e.name === selected) ??
    entries.find(e => e.url && /\.jpe?g$/i.test(e.name)) ??
    entries.find(e => e.url && image.test(e.name));
  const start = page * pageSize;
  return <div className="zip-browser">
    <div className="zip-directory">
      <div className="zip-toolbar">
        <input type="search" aria-label="Find a file" placeholder="Find a file"
          value={filter} onChange={e => { setFilter(e.target.value); setPage(0); }} />
        <select aria-label="File type" value={extension}
          onChange={e => { setExtension(e.target.value); setPage(0); }}>
          <option value="">All files ({entries.length.toLocaleString()})</option>
          {types.map(([ext, count]) =>
            <option value={ext} key={ext}>{ext.slice(1).toUpperCase()} ({count.toLocaleString()})</option>)}
        </select>
      </div>
      <div className="zip-list">
        {matches.slice(start, start + pageSize).map(entry => {
          const Icon = image.test(entry.name) ? Image : File;
          return <button key={entry.name} title={entry.name} aria-pressed={entry === current}
            onClick={() => { route.set("member", entry.name); navigate(route, true); }}>
            <Icon size={14} />
            <span dir="rtl"><bdi>{entry.name}</bdi></span>
            <small>{fileSize(entry.size)}</small>
          </button>;
        })}
      </div>
      <div className="zip-pagination">
        {matches.length ? (start + 1) + "–" + Math.min(start + pageSize, matches.length) +
          " of " + matches.length.toLocaleString() : "No matching files"}
        <button aria-label="Previous files" disabled={!page} onClick={() => setPage(page - 1)}><ChevronLeft size={16} /></button>
        <button aria-label="Next files" disabled={start + pageSize >= matches.length} onClick={() => setPage(page + 1)}><ChevronRight size={16} /></button>
      </div>
    </div>
    {current ? <MemberPreview entry={current} key={current.name} /> :
      <p>{entries.length ? "Choose a file to preview." : "Empty archive"}</p>}
  </div>;
}

function MemberPreview({ entry }: { entry: ArchiveEntry }) {
  const [message, setMessage] = useState("Loading…");
  const isText = text.test(entry.name);
  useEffect(() => {
    if (!entry.url || !isText) return;
    const controller = new AbortController();
    readMemberText(entry, controller.signal)
      .then(setMessage)
      .catch(err => { if (!controller.signal.aborted) setMessage(String(err)); });
    return () => controller.abort();
  }, [entry, isText]);
  return <div className="zip-preview">
    <header>
      <strong>{entry.name}</strong>
      {entry.url && <a download={entry.name.split("/").pop()} href={entry.url}>
        <Download size={14} /> {fileSize(entry.size)}
      </a>}
    </header>
    {!entry.url ? <p>The server cannot open this entry.</p> :
      image.test(entry.name) ? <>
        {message && <p>{message}</p>}
        <img alt={entry.name} src={entry.url} onLoad={() => setMessage("")}
          onError={() => setMessage("Could not load image.")} />
      </> : isText ? <pre>{message}</pre> : <p>Download this file to open it.</p>}
  </div>;
}
