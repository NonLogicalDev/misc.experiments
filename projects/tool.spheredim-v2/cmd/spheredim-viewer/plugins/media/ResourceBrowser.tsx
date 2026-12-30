import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ArrowLeft, Check, ChevronRight, Copy, Download, File, FileArchive,
  Folder, FolderOpen, RefreshCw, Search, X,
} from "lucide-react";
import { assetUrl, resourceUrl } from "../../src/client/api";
import { copyText } from "../../src/client/copy";
import { resourcePrefix } from "../../src/client/resources";
import type { Project } from "../../src/model/types";
import { FileActions } from "../../src/panels/FileActions";
import { fileSize } from "../../src/model/fileSize";
import type { ServiceDetailProps } from "../../src/panels/serviceDetails";
import { listResources, projectFilter, projectFiles, type ResourceEntry } from "./resources";
import { ProjectFilePreview, ResourcePreview } from "./ResourcePreview";
import "./resource-browser.css";

export function BrowseProjectFiles({ project }: { project: Project }) {
  const [open, setOpen] = useState(false);
  const files = useMemo(() => projectFiles(project), [project.artifacts]);
  if (!files.length) return null;
  return <section aria-label="Project storage">
    <header>
      <Folder size={16} />
      <h3>Project storage</h3>
      <span className="registry-count">{files.length.toLocaleString()} local {files.length === 1 ? "file" : "files"}</span>
      <button type="button" className="browse-resources" aria-haspopup="dialog"
        aria-label="Browse local project files" onClick={() => setOpen(true)}>
        <FolderOpen size={16} /> Browse
      </button>
    </header>
    {open && createPortal(
      <Browser project={project} local={files} mount="Project storage" close={() => setOpen(false)} />,
      document.body,
    )}
  </section>;
}

export function BrowseResources({ project, server, implementation }: ServiceDetailProps) {
  const [open, setOpen] = useState(false);
  const prefix = implementation.prefix;
  const mount = [server.id, prefix].filter(Boolean).join("/");
  return <>
    <button type="button" className="browse-resources" aria-haspopup="dialog"
      aria-label={"Browse files on " + mount} onClick={() => setOpen(true)}>
      <FolderOpen size={16} /> Browse{prefix && " " + prefix}
    </button>
    {open && createPortal(
      <Browser project={project} provider={server.id} prefix={prefix} mount={mount} close={() => setOpen(false)} />,
      document.body,
    )}
  </>;
}

type Location = { path: string; query: string; limit: number; scroll: number; selected?: string };
const initial: Location = { path: "", query: "", limit: 80, scroll: 0 };

function Browser({ project, provider, local, prefix, mount, close }: {
  project: Project; local?: ResourceEntry[];
  provider?: string; prefix?: string; mount: string; close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [folders, setFolders] = useState([initial]);
  const [file, setFile] = useState<ResourceEntry>();
  const [refresh, setRefresh] = useState(0);
  const [published, setRows] = useState<ResourceEntry[]>();
  const [projectOnly, setProjectOnly] = useState(true);
  const rows = local ?? published;
  const matches = useMemo(() => projectFilter(project, mount), [project.artifacts, mount]);
  const associated = useMemo(() => local ?? published?.filter(matches), [local, published, matches]);
  const [error, setError] = useState("");
  const here = folders[folders.length - 1];
  const update = (changes: Partial<Location>) =>
    setFolders([...folders.slice(0, -1), { ...here, ...changes }]);
  const label = file?.path ?? here.path;
  const path = mount + "/" + label;
  const query = here.query.trim().toLowerCase();
  const visible = (projectOnly ? associated : rows)?.filter(row => row.name.toLowerCase().includes(query));
  function scope(enabled: boolean) {
    setProjectOnly(enabled);
    list.current?.scrollTo(0, 0);
    update({ scroll: 0, selected: undefined, limit: initial.limit });
  }
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  useEffect(() => {
    if (!provider) return;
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
        {provider && !file && <button type="button" aria-label="Refresh files" onClick={() => setRefresh(refresh + 1)}>
          <RefreshCw size={16} /></button>}
        <button type="button" onClick={close} aria-label="Close file browser"><X size={20} /></button>
      </header>
      {label && <LocationBar key={path} path={path} file={file} />}
      {file ? <div className="resource-content">
        {file.local ? <ProjectFilePreview artifact={file.local} name={file.name} /> :
          <ResourcePreview uri={resourcePrefix + path} name={file.name} size={file.size} contentType={file.contentType} />}
      </div> : <>
        {!local && <div className="resource-scope" role="group" aria-label="Filter by project">
          <button aria-pressed={projectOnly} onClick={() => scope(true)}>
            This project {associated && <span>{associated.length.toLocaleString()}</span>}
          </button>
          <button aria-pressed={!projectOnly} onClick={() => scope(false)}>
            All files {rows && <span>{rows.length.toLocaleString()}</span>}
          </button>
        </div>}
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
            : projectOnly && !associated?.length && !!rows?.length
              ? <div className="resource-empty">
                  <p>No files here are linked to {project.title || project.id}.</p>
                  <button type="button" onClick={() => scope(false)}>Show all files</button>
                </div>
            : !visible.length && <p>{query ? "No matching files." : "No files published here."}</p>}
          {visible?.slice(0, here.limit).map(entry =>
            <FileRow entry={entry} key={entry.local?.id ?? entry.path} onSelect={select} />)}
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
  const uri = file?.local ? file.path : resourcePrefix + path;
  const copy = file?.local ? "Copy project path" : "Copy resource URI";
  return <div className="resource-location">
    <code>{uri}</code>
    <button type="button" aria-label={copy} title={copy}
      onClick={async () => setResult(await copyText(uri) ? "Copied" : "Copy failed")}>
      {result === "Copied" ? <Check size={16} /> : <Copy size={16} />}
      <span role="status">{result}</span>
    </button>
    {file && file.size !== 0 && <FileActions {...(file.local ?? file)} source={file.local?.id ?? uri} name={file.name}
      url={file.local ? assetUrl(file.local.id) : resourceUrl(path)} />}
    {file && <a href={file.local ? assetUrl(file.local.id) : resourceUrl(path)} download={file.name.split("/").pop()} aria-label="Download file" title="Download file">
      <Download size={16} />{file.size != null && fileSize(file.size)}
    </a>}
  </div>;
}
