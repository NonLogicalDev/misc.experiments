import { useEffect, useState } from "react";
import { Globe, ChevronsUpDown } from "lucide-react";
import { readCatalog, type CatalogEntry } from "../client/api";
import type { Project } from "../model/types";

export function ProjectPicker({ project }: { project?: Project }) {
  const [list, setList] = useState<CatalogEntry[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    let pending = false;
    async function refresh() {
      if (pending) return;
      pending = true;
      try {
        const entries = await readCatalog(abort.signal);
        if (!abort.signal.aborted) {
          setList(entries);
          setFailed(false);
        }
      } catch {
        if (!abort.signal.aborted) setFailed(true);
      } finally {
        pending = false;
      }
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

  const current = list.some((p) => p.id === project?.id);
  const canSwitch = list.length > (current ? 1 : 0);
  const titles = new Set<string>();
  const duplicates = new Set<string>();
  for (const p of list) {
    const label = p.title || p.id;
    if (titles.has(label)) duplicates.add(label);
    titles.add(label);
  }
  return (
    <div className="project-picker">
      <div className="logo">
        <Globe size={18} />
        <b>SphereDim</b>
      </div>
      <label>
        <select
          aria-label="Project"
          value={current ? project?.id : ""}
          disabled={!canSwitch}
          onChange={(e) => {
            const item = list.find((p) => p.id === e.currentTarget.value);
            if (item) location.assign("/projects/" + encodeURIComponent(item.id) + "/");
          }}
        >
          {!current && <option disabled value="">{project?.title || project?.id || "Choose a project"}</option>}
          {list.map((p) => (
            <option key={p.id} value={p.id}>
              {p.title || p.id}{duplicates.has(p.title || p.id) && " · " + p.id}
            </option>
          ))}
        </select>
        {canSwitch && <ChevronsUpDown size={13} />}
      </label>
      {failed && <span role="status">Project list unavailable</span>}
    </div>
  );
}
