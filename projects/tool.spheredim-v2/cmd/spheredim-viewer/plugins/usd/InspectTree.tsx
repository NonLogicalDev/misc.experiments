import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronRight, FileBox, Folder, FolderOpen, ListTree, Search, X } from "lucide-react";
import type { FileActionProps } from "../../src/panels/FileActions";
import { useViewer } from "../../src/workspace";
import { sources } from "./provenance";
import { stageInputs } from "./inputs";
import { PrimDetails, dataType, sourceName } from "./PrimDetails";
import type { TreePrim } from "./tree";
import "./inspect-tree.css";

function isUSD(file: FileActionProps) {
  if (/\.usd[acz]?$/i.test(file.name)) return true;
  return [file, file.hint].some(info =>
    [info?.artifactType, info?.contentType, info?.mediaType].some(type =>
      type && (/^model\/(?:vnd\.)?usd[acz]?(?:\+zip)?(?:;|$)/i.test(type) ||
        /^io\.github\.nonlogicaldev\.spheredim\.v1\/Usd(Stage|Package)$/.test(type))));
}

export function InspectTree(file: FileActionProps) {
  const [open, setOpen] = useState(false);
  if (!isUSD(file)) return null;
  return <>
    <button type="button" className="usd-inspect" aria-label="Inspect USD tree"
      aria-haspopup="dialog" title="Inspect USD tree" onClick={() => setOpen(true)}>
      <ListTree size={16} /> <span>Inspect tree</span>
    </button>
    {open && createPortal(
      <TreeDialog key={file.url} {...file} close={() => setOpen(false)} />, document.body)}
  </>;
}

function TreeDialog({ url, name, close, source, inputs }: FileActionProps & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [prims, setPrims] = useState<TreePrim[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    const controller = new AbortController();
    const { signal } = controller;
    import("./tree").then(reader => reader.openTree(url, name, signal)).then(
      data => { if (!signal.aborted) setPrims(data); },
      err => { if (!signal.aborted) setError(String(err)); },
    );
    return () => { controller.abort(); node.close(); };
  }, [url, name]);
  return <dialog className="usd-tree" aria-label="USD scene tree" ref={dialog}
    onCancel={close} onClick={e => { if (e.target === e.currentTarget) close(); }}>
    <div className="usd-tree-frame">
      <header>
        <ListTree size={20} />
        <h2>USD scene tree</h2>
        <span title={name}>{name.split("/").at(-1)}</span>
        <button type="button" aria-label="Close USD scene tree" onClick={close}><X size={19} /></button>
      </header>
      {error ? <p role="alert">Could not read the scene tree. {error}</p>
        : !prims ? <p role="status">Reading the scene hierarchy…</p>
        : !prims.length ? <p>No prims in this layer.</p>
        : <Tree prims={prims} source={source} inputs={inputs} />}
    </div>
  </dialog>;
}

const parent = (path: string) => path.slice(0, path.lastIndexOf("/"));
const label = (path: string) => path.slice(path.lastIndexOf("/") + 1);

function Tree({ prims, source, inputs }: { prims: TreePrim[] } & Pick<FileActionProps, "source" | "inputs">) {
  const { project, attempts } = useViewer();
  const catalog = useMemo(() => sources(project, attempts), [project, attempts]);
  const bindings = useMemo(() => inputs ?? (source ? stageInputs(project, catalog.find(source).id) : undefined) ?? {},
    [catalog, inputs, project, source]);
  const children = useMemo(() => {
    const groups = new Map<string, TreePrim[]>();
    for (const prim of prims) {
      const key = parent(prim.path);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(prim);
    }
    return groups;
  }, [prims]);
  const roots = children.get("") ?? [];
  const [expanded, setExpanded] = useState(() => new Set(roots.length === 1 ? [roots[0].path] : []));
  const [selected, select] = useState(prims.find(p => !!p.attributes?.["spheredim:port"]) ?? roots[0]);
  const [filter, setFilter] = useState("");
  const [limit, setLimit] = useState(150);
  const list = useRef<HTMLDivElement>(null);
  const query = filter.toLowerCase().trim();
  const visible = useMemo(() => {
    if (query) return prims.filter(p =>
      [p.path, p.type, p.attributes?.["spheredim:title"], dataType(p), sourceName(p)].some(s => s?.toLowerCase().includes(query)));
    const rows = [];
    const stack = roots.slice().reverse();
    while (stack.length) {
      const p = stack.pop()!;
      rows.push(p);
      if (!expanded.has(p.path)) continue;
      const branch = children.get(p.path);
      if (branch) for (let i = branch.length - 1; i >= 0; --i) stack.push(branch[i]);
    }
    return rows;
  }, [prims, children, expanded, roots, query]);
  function toggle(path: string) {
    const next = new Set(expanded);
    if (!next.delete(path)) next.add(path);
    setExpanded(next);
  }
  const current = visible.includes(selected) ? selected : visible[0];
  return <>
    <div className="usd-tree-filter">
      <Search size={16} />
      <input type="search" aria-label="Find prim" placeholder="Find by name, path or type" value={filter}
        onChange={e => { setFilter(e.target.value); setLimit(150); list.current?.scrollTo(0, 0); }} />
      <span role="status">{query && visible.length.toLocaleString() + " / "}{prims.length.toLocaleString()} {prims.length === 1 ? "prim" : "prims"}</span>
    </div>
    <div className="usd-tree-body">
      <div className="usd-branches" ref={list} role="group" aria-label="Prims">
        {!visible.length && <p>No matching prims.</p>}
        {visible.slice(0, limit).map(prim => {
          const { path } = prim;
          const open = expanded.has(path);
          const branch = !query && children.has(path);
          const Icon = !branch ? FileBox : open ? FolderOpen : Folder;
          return <div key={path} className="usd-row" data-selected={prim === current}
            style={{ paddingLeft: query ? 0 : Math.min(7, path.split("/").length - 2) * 15 }}>
            {branch ? <button type="button" aria-expanded={open}
              aria-label={(open ? "Collapse " : "Expand ") + path} onClick={() => toggle(path)}>
              <ChevronRight size={15} />
            </button> : <span />}
            <button type="button" title={path} aria-pressed={prim === current} onClick={() => select(prim)}>
              <Icon size={14} /><bdi>{query ? path : label(path)}</bdi><small>{dataType(prim)}</small>
              {sourceName(prim) && <code>{sourceName(prim)}</code>}
            </button>
          </div>;
        })}
        {visible.length > limit && <button type="button" onClick={() => setLimit(limit + 150)}>Show more</button>}
      </div>
      {current && <PrimDetails key={current.path} prim={current} count={children.get(current.path)?.length}
        catalog={catalog} bindings={bindings} />}
    </div>
  </>;
}
