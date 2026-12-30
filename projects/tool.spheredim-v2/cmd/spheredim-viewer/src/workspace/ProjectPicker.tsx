import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Box, Check, ChevronsUpDown, Globe, X } from "lucide-react";
import { readCatalog, type CatalogEntry } from "../client/api";
import { readThumbnails } from "../client/thumbnails";
import type { Project } from "../model/types";

function ProjectImage({ src }: { src?: string }) {
  const [failed, setFailed] = useState(false);
  return src && !failed ? (
    <img alt="" src={src} loading="lazy" decoding="async" onError={() => setFailed(true)} />
  ) : <Box size={32} aria-hidden="true" />;
}

function moveFocus(event: KeyboardEvent<HTMLElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
  const grid = event.currentTarget;
  const cards = Array.from(grid.querySelectorAll("a"));
  const index = cards.findIndex(card => card === document.activeElement);
  if (index < 0) return;
  const columns = getComputedStyle(grid).gridTemplateColumns.split(" ").length;
  const target: Record<string, number> = {
    ArrowLeft: index - 1, ArrowRight: index + 1,
    ArrowUp: index - columns, ArrowDown: index + columns,
    Home: 0, End: cards.length - 1,
  };
  event.preventDefault();
  cards[target[event.key]]?.focus();
}

export function ProjectCards({ projects, thumbnails, current }: {
  projects: CatalogEntry[];
  thumbnails: Record<string, string>;
  current?: string;
}) {
  return (
    <nav className="project-cards" aria-label="Projects" onKeyDown={moveFocus}>
      {projects.map(({ id, title }) => {
        const src = Object.hasOwn(thumbnails, id) ? thumbnails[id] : undefined;
        const active = id === current;
        return (
          <a key={id} href={"/projects/" + encodeURIComponent(id) + "/"}
            aria-current={active ? "page" : undefined}
            onClick={(event) => {
              if (!active || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              event.currentTarget.closest("dialog")?.close();
            }}
          >
            <span className="project-image">
              <ProjectImage key={src} src={src} />
              {active && <span><Check size={12} aria-hidden="true" /> Current</span>}
            </span>
            <strong>{title || id}</strong>
            {title && title !== id && <small>{id}</small>}
          </a>
        );
      })}
    </nav>
  );
}

export function ProjectPicker({ project }: { project?: Project }) {
  const [list, setList] = useState<CatalogEntry[]>([]);
  const [thumbnails, setThumbnails] = useState<Record<string, string>>({});
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    const abort = new AbortController();
    let pending = false;
    async function refresh() {
      if (pending) return;
      pending = true;
      const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(10000)]);
      // The catalog stays usable even if thumbnails are slow or unavailable.
      await Promise.allSettled([
        readCatalog(signal).then(entries => {
          if (abort.signal.aborted) return;
          setList(entries);
          setFailed(false);
        }, () => { if (!abort.signal.aborted) setFailed(true); }),
        readThumbnails(signal).then(images => {
          if (!abort.signal.aborted) setThumbnails(images);
        }, () => { if (!abort.signal.aborted) setThumbnails({}); }),
      ]);
      pending = false;
    }
    refresh();
    const timer = window.setInterval(refresh, 30000);
    window.addEventListener("focus", refresh);
    return () => {
      abort.abort();
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, []);
  useEffect(() => {
    document.title = project ? (project.title || project.id) + " · SphereDim" : "SphereDim";
  }, [project?.id, project?.title]);
  useEffect(() => {
    const picker = dialog.current;
    if (!open || !picker) return;
    picker.showModal();
    (picker.querySelector<HTMLAnchorElement>("a[aria-current]") ?? picker.querySelector("a"))?.focus();
  }, [open]);

  const name = project?.title || project?.id;
  const duplicate = list.some(p => p.id !== project?.id && (p.title || p.id) === name);
  const label = duplicate && project?.id !== name ? name + " · " + project?.id : name;
  return (
    <div className="project-picker">
      <div className="logo">
        <Globe size={18} />
        <b>SphereDim</b>
      </div>
      <button type="button" className="project-trigger" ref={trigger}
        aria-label={label ? "Switch project, current project " + label : "Choose a project"}
        aria-haspopup="dialog" aria-controls={id} aria-expanded={open}
        disabled={!list.length} onClick={() => setOpen(true)}
      >
        <span>{label || "Choose a project"}</span>
        {!!list.length && <ChevronsUpDown size={13} />}
      </button>
      {failed && <span role="status">Project list unavailable</span>}
      <dialog className="project-catalog" id={id} ref={dialog} aria-label="Choose a project"
        onClose={() => {
          setOpen(false);
          trigger.current?.focus({ preventScroll: true });
        }}
        onClick={e => { if (e.target === e.currentTarget) e.currentTarget.close(); }}
        onKeyDown={e => e.stopPropagation()}
      >
        {open && <section>
          <header>
            <h2>Projects</h2>
            <span>{list.length}</span>
            <button type="button" aria-label="Close projects" onClick={() => dialog.current?.close()}>
              <X size={17} />
            </button>
          </header>
          <ProjectCards projects={list} thumbnails={thumbnails} current={project?.id} />
        </section>}
      </dialog>
    </div>
  );
}
