import { useEffect, useId, useRef, useState } from "react";
import { Check, ChevronDown, Search } from "lucide-react";
import type { SplatTarget } from "./splatTargets";
import { RetentionBadge, retentionLabel } from "./RetentionBadge";
import "./source-picker.css";

type Source = Pick<SplatTarget, "id" | "title"> & Partial<SplatTarget>;
const date = new Intl.DateTimeFormat(undefined, {
  year: "numeric", month: "short", day: "numeric",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});
const short = new Intl.DateTimeFormat(undefined, {
  month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const label = (s: Source) => s.number ? "#" + s.number + " · " + s.title : s.title;
const time = (s: Source) => s.published == null ? "Date unknown" : date.format(s.published);

export function sourceRows(targets: Source[], query: string) {
  const terms = query.toLowerCase().trim().split(/\s+/);
  return targets.filter(s => {
    const index = [label(s), s.id, s.checkpoint, s.origin, s.port, time(s),
      retentionLabel(s.checkpointTag), retentionLabel(s.artifactTag)].join(" ").toLowerCase();
    return terms.every(t => /^#\d+$/.test(t) ? t === "#" + s.number : index.includes(t));
  }).sort((a, b) =>
    (b.published ?? -Infinity) - (a.published ?? -Infinity) ||
    (b.number ?? 0) - (a.number ?? 0)
  );
}

export function SourcePicker({ targets, value, name, choose }: {
  targets: Source[];
  value: string;
  name: string;
  choose: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useId();
  const current = targets.find(s => s.id === value);
  const checkpoints = targets.some(s => s.checkpoint);
  const tagged = targets.some(s => retentionLabel(s.checkpointTag) || retentionLabel(s.artifactTag));
  const rows = open ? sourceRows(targets, query) : [];
  const highlighted = Math.min(cursor, rows.length - 1);
  useEffect(() => {
    if (!open) return;
    search.current?.focus({ preventScroll: true });
    const close = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close, true);
    document.addEventListener("focusin", close);
    return () => {
      document.removeEventListener("pointerdown", close, true);
      document.removeEventListener("focusin", close);
    };
  }, [open]);
  useEffect(() => {
    if (open) document.getElementById(list + highlighted)?.scrollIntoView({block:"nearest"});
  }, [open, highlighted, list, query]);
  function select(id: string) {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
    if (id !== value) choose(id);
  }
  return (
    <div ref={root} className="splat-target" onKeyDown={e => {
      if (!open) return;
      e.stopPropagation();
      if (e.key === "Escape") { e.preventDefault(); select(value); }
      if (e.key === "Enter" && rows[highlighted]) { e.preventDefault(); select(rows[highlighted].id); }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setCursor(Math.max(0,Math.min(rows.length-1, highlighted + (e.key === "ArrowUp" ? -1 : 1))));
      }
    }}>
      <button className="source-trigger" ref={trigger} type="button" aria-label={name}
        aria-expanded={open} aria-haspopup="listbox" aria-controls={open ? list : undefined}
        title={current && [label(current), checkpoints && time(current), current.checkpoint].filter(Boolean).join("\n")}
        onClick={() => {
          setQuery("");
          setCursor(0);
          setOpen(!open);
        }}>
        <span>Source</span>
        {current?.number && <b>#{current.number}</b>}
        <strong>{current?.title ?? "Choose source"}</strong>
        <RetentionBadge tag={current?.checkpointTag} scope="Checkpoint" />
        {current?.published != null && <time>{short.format(current.published)}</time>}
        <ChevronDown size={13} />
      </button>
      {open && <div className="source-popup">
        <label>
          <Search size={15} />
          <input ref={search} role="combobox" aria-label="Search sources" aria-expanded="true"
            aria-controls={list} aria-activedescendant={rows.length ? list + highlighted : undefined}
            placeholder={tagged ? "Search name, #, tag, date or ID" : checkpoints ? "Search name, #, date or ID" : "Search layers"}
            value={query} onChange={(e) => { setQuery(e.target.value); setCursor(0); }} />
        </label>
        <header><strong>{rows.length} {checkpoints ? "checkpoint" : "layer"}{rows.length === 1 ? "" : "s"}</strong>
          {checkpoints && <span>Newest first · Local time</span>}
        </header>
        <div role="listbox" id={list} aria-label={name}>
          {rows.map((s,i) => (
            <button type="button" role="option" aria-selected={s.id === value}
              tabIndex={-1} data-cursor={i === highlighted} key={s.id} id={list + i}
              onMouseDown={e => e.preventDefault()} onClick={() => select(s.id)}
              title={[s.checkpoint, s.id].filter(Boolean).join("\n")}>
              {s.number && <b>#{s.number}</b>}
              <span>
                <strong>{s.title}</strong>
                {(retentionLabel(s.checkpointTag) || retentionLabel(s.artifactTag)) && (
                  <small className="source-retention">
                    {retentionLabel(s.checkpointTag) && <>Checkpoint <RetentionBadge tag={s.checkpointTag} scope="Checkpoint" /></>}
                    {retentionLabel(s.artifactTag) && <>Artifact <RetentionBadge tag={s.artifactTag} scope="Artifact" /></>}
                  </small>
                )}
                {checkpoints && <small><time>{time(s)}</time>{s.origin && <span>{s.origin}</span>}</small>}
              </span>
              {s.id === value && <Check size={15} />}
            </button>
          ))}
        </div>
        {!rows.length && <p>No matching sources</p>}
      </div>}
    </div>
  );
}
