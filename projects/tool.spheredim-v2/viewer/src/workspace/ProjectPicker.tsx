import { useEffect, useState } from "react";
import { Globe, ChevronsUpDown } from "lucide-react";
import { readCatalog, type CatalogEntry } from "../client/api";
import type { Project } from "../model/types";
export function ProjectPicker({ project }: { project: Project }) {
  const [list, setList] = useState<CatalogEntry[]>([]);
  useEffect(() => {
    const abort = new AbortController();
    readCatalog(abort.signal)
      .then(setList)
      .catch(() => {});
    return () => abort.abort();
  }, []);
  useEffect(() => {
    document.title = (project.title || project.id) + " · SphereDim";
  }, [project.id, project.title]);
  return (
    <div className="project-picker">
      <div className="logo">
        <Globe size={18} />
        <b>SphereDim</b>
      </div>
      <label>
        <select
          aria-label="Project"
          value={project.id}
          disabled={list.length < 2}
          onChange={(e) => {
            const item = list.find((p) => p.id === e.currentTarget.value);
            if (item) location.assign(item.url);
          }}
        >
          {(list.length ? list : [project]).map((p) => (
            <option key={p.id} value={p.id}>
              {p.title || p.id}
            </option>
          ))}
        </select>
        {list.length > 1 && <ChevronsUpDown size={13} />}
      </label>
    </div>
  );
}
