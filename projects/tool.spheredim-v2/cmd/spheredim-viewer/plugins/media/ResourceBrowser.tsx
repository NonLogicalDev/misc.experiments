import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ArrowLeft, Check, ChevronRight, Copy, Download, File, FileArchive,
  Folder, FolderOpen, RefreshCw, Search, X,
} from "lucide-react";
import { resourceUrl } from "../../src/client/api";
import { copyText } from "../../src/client/copy";
import { resourcePrefix } from "../../src/client/resources";
import { fileSize } from "../../src/model/fileSize";
import type { ServiceDetailProps } from "../../src/panels/serviceDetails";
import { listResources, type ResourceEntry } from "./resources";
import { ResourcePreview } from "./ResourcePreview";
import "./resource-browser.css";

export function BrowseResources({ server, implementation }: ServiceDetailProps) {
  const [open, setOpen] = useState(false);
  const prefix = implementation.prefix;
  const mount = [server.id, prefix].filter(Boolean).join("/");
  return <>
    <button type="button" className="browse-resources" aria-haspopup="dialog"
      aria-label={"Browse files on " + mount} onClick={() => setOpen(true)}>
      <FolderOpen size={16} /> Browse{prefix && " " + prefix}
    </button>
    {open && createPortal(
      <Browser provider={server.id} prefix={prefix} mount={mount} close={() => setOpen(false)} />,
      document.body,
    )}
  </>;
}

type Location = { path: string; query: string; limit: number; scroll: number; selected?: string };
const initial: Location = { path: "", query: "", limit: 80, scroll: 0 };

function Browser({ provider, prefix, mount, close }: {
  provider: string; prefix?: string; mount: string; close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [folders, setFolders] = useState([initial]);
  const [file, setFile] = useState<ResourceEntry>();
  const [refresh, setRefresh] = useState(0);
  const [rows, setRows] = useState<ResourceEntry[]>();
  const [error, setError] = useState("");
  const here = folders[folders.length - 1];
  const update = (changes: Partial<Location>) =>
    setFolders([...folders.slice(0, -1), { ...here, ...changes }]);
  const label = file?.path ?? here.path;
  const path = mount + "/" + label;
  const query = here.query.trim().toLowerCase();
  const visible = rows?.filter(row => row.name.toLowerCase().includes(query));
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setError("");
    setRows(undefined);
    listResources(provider, prefix, here.path, signal).then(
      items => { if (!signal.aborted) setRows(items); },
      err => { if (!signal.aborted) setError(String(err)); },
    );
    return () => controller.abort();
  }, [provider, prefix, here.path, refresh]);
  useLayoutEffect(() => {
    if (file) {
      dialog.current?.querySelector<HTMLButtonElement>("header button")?.focus();
    } else if (rows && list.current) {
      list.current.scrollTop = here.scroll;
      if (here.selected)
        Array.from(list.current.querySelectorAll("button")).find(button => button.title === here.selected)
          ?.focus({ preventScroll: true });
    }
  }, [rows, file, here.selected, here.scroll]);
  function back() {
    if (file) setFile(undefined);
    else {
      setRows(undefined);
      setFolders(folders.slice(0, -1));
    }
  }
  function select(entry: ResourceEntry) {
    const current = { ...here, scroll: list.current?.scrollTop ?? 0, selected: entry.path };
    const stack = [...folders.slice(0, -1), current];
    if (entry.directory) {
      setRows(undefined);
      setFolders([...stack, { ...initial, path: entry.path }]);
    } else {
      setFolders(stack);
      setFile(entry);
    }
  }
  return <dialog className="resource-browser" ref={dialog} aria-label={"Files on " + mount}
    onCancel={close} onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <div className="resource-frame">
      <header>
        {label ? <button type="button" onClick={back} aria-label="Back to files"><ArrowLeft size={19} /></button>
          : <FolderOpen size={21} />}
        <h2>{mount}</h2>
        {!file && <button type="button" aria-label="Refresh files" onClick={() => setRefresh(refresh + 1)}>
          <RefreshCw size={16} /></button>}
        <button type="button" onClick={close} aria-label="Close file browser"><X size={20} /></button>
      </header>
      {label && <LocationBar key={path} path={path} file={file} />}
      {file ? <div className="resource-content">
        <ResourcePreview uri={resourcePrefix + path} name={file.name} size={file.size} contentType={file.contentType} />
      </div> : <>
        <div className="resource-filter">
          <Search size={16} />
          <input type="search" aria-label="Search files" placeholder="Search files and folders"
            value={here.query} onChange={e => {
              list.current?.scrollTo(0, 0);
              update({ query: e.target.value, limit: initial.limit, scroll: 0, selected: undefined });
            }} />
          <span role="status">{visible && visible.length.toLocaleString() + (visible.length === 1 ? " item" : " items")}</span>
        </div>
        <div className="resource-files" ref={list}>
          {error ? <p role="alert">Could not list files. {error}</p>
            : !visible ? <p role="status">Loading files…</p>
            : !visible.length && <p>{query ? "No matching files." : "No files published here."}</p>}
          {visible?.slice(0, here.limit).map(entry =>
            <FileRow entry={entry} key={entry.path} onSelect={select} />)}
          {visible && visible.length > here.limit &&
            <button className="resource-more" onClick={() => update({ limit: here.limit + initial.limit })}>
              Show more
            </button>}
        </div>
      </>}
    </div>
  </dialog>;
}

function FileRow({ entry, onSelect }: { entry: ResourceEntry; onSelect: (entry: ResourceEntry) => void }) {
  const Icon = entry.directory ? Folder : /\.(zip|usdz)$/i.test(entry.name) ? FileArchive : File;
  const at = entry.name.lastIndexOf("/") + 1;
  return <button type="button" onClick={() => onSelect(entry)} title={entry.path}>
    <Icon size={19} />
    <span><bdi>{entry.name.slice(at)}</bdi>{at > 0 && <small>{entry.name.slice(0, at)}</small>}</span>
    {entry.size != null && <small>{fileSize(entry.size)}</small>}
    <ChevronRight size={16} />
  </button>;
}

function LocationBar({ path, file }: { path: string; file?: ResourceEntry }) {
  const [result, setResult] = useState("");
  const uri = resourcePrefix + path;
  return <div className="resource-location">
    <code>{uri}</code>
    <button type="button" aria-label="Copy resource URI" title="Copy resource URI"
      onClick={async () => setResult(await copyText(uri) ? "Copied" : "Copy failed")}>
      {result === "Copied" ? <Check size={16} /> : <Copy size={16} />}
      <span role="status">{result}</span>
    </button>
    {file && <a href={resourceUrl(path)} download={file.name.split("/").pop()} aria-label="Download file" title="Download file">
      <Download size={16} />{file.size != null && fileSize(file.size)}
    </a>}
  </div>;
}
