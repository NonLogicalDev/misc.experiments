import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Layers3 } from "lucide-react";
import { projectBase } from "../client/api";
import { hiddenCodes, hiddenFeatures, readFeatures, readLabels, type Feature, type SceneFeatures } from "../scene/features";
import { navigate, useRoute } from "../workspace/routes";
import "./scene-features.css";

export function useSceneFeatures(project: string, artifact?: string) {
  const route = useRoute();
  const omit = route.get("omit") ?? "";
  const [loaded, setLoaded] = useState<SceneFeatures>();
  const manifest = loaded?.artifact === artifact && loaded?.project === project ? loaded : undefined;
  const [data, setData] = useState<{ source: SceneFeatures; labels?: Uint8Array; failed?: boolean }>();
  const base = projectBase + "/features/" + encodeURIComponent(artifact ?? "");
  useEffect(() => {
    setLoaded(undefined);
    setData(undefined);
    if (!artifact) return;
    const controller = new AbortController();
    const { signal } = controller;
    fetch(base + ".json", { signal })
      .then(r => r.ok ? r.json() : undefined)
      .then(json => {
        if (!signal.aborted) setLoaded(readFeatures(json, project, artifact));
      })
      .catch(() => {}); // Scene metadata is optional.
    return () => controller.abort();
  }, [base, project, artifact]);

  const hidden = useMemo(() => {
    return manifest ? hiddenFeatures(manifest, omit) : [];
  }, [manifest, omit]);
  const enabled = hidden.length > 0;
  const current = data?.source === manifest ? data : undefined;
  useEffect(() => {
    if (!manifest || !enabled || current?.labels) return;
    const controller = new AbortController();
    const { signal } = controller;
    fetch(base + ".bin", { signal })
      .then(r => readLabels(r, manifest))
      .then(labels => {
        if (!signal.aborted) setData({ source: manifest, labels });
      })
      .catch(() => {
        if (!signal.aborted) setData({ source: manifest, failed: true });
      });
    return () => controller.abort();
  }, [base, manifest, enabled, current?.labels]);
  const filter = useMemo(() => manifest && current?.labels && enabled
    ? { labels: current.labels, hidden: hiddenCodes(manifest, hidden) }
    : undefined, [current, manifest, hidden, enabled]);

  function change(items: Feature[], visible: boolean) {
    if (!manifest) return;
    const next = manifest.features.filter(f => items.includes(f) ? !visible : hidden.includes(f));
    if (next.length) route.set("omit", next.map(f => f.id).join(","));
    else route.delete("omit");
    navigate(route, true);
  }
  const status = !enabled || filter ? "" : current?.failed
    ? "Feature data unavailable. All features are visible." : "Loading feature data…";
  return {
    filter,
    controls: manifest && <FeatureMenu key={artifact} items={manifest.features}
      hidden={hidden} change={change} status={status} />,
  };
}

function FeatureMenu({ items, hidden, change, status }: {
  items: Feature[]; hidden: Feature[]; status: string;
  change: (items: Feature[], visible: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const viewer = panel.current?.closest(".model-panel");
    const resize = new ResizeObserver(() => {
      if (!panel.current || !viewer) return;
      const available = viewer.getBoundingClientRect().bottom - panel.current.getBoundingClientRect().top;
      panel.current.style.maxHeight = Math.min(440, Math.max(90, available - 10)) + "px";
    });
    if (viewer) resize.observe(viewer);
    const close = (e: Event) => {
      if (!panel.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node))
        setOpen(false);
    };
    document.addEventListener("pointerdown", close, true);
    document.addEventListener("focusin", close);
    return () => {
      resize.disconnect();
      document.removeEventListener("pointerdown", close, true);
      document.removeEventListener("focusin", close);
    };
  }, [open]);
  function escape(e: React.KeyboardEvent) {
    if (e.key === "Escape") {
      setOpen(false);
      button.current?.focus();
    }
    e.stopPropagation();
  }
  const groups = new Set(items.map(f => f.group));
  return <>
    <button className="feature-button" ref={button} type="button" aria-expanded={open}
      aria-label="Scene features" aria-controls={open ? id : undefined}
      title={status || (hidden.length ? `Scene features · ${hidden.length} hidden` : "Scene features")}
      data-filtered={!!hidden.length} onClick={() => setOpen(!open)} onKeyDown={escape}>
      <Layers3 size={15}/><span>Features{hidden.length ? " · " + hidden.length : ""}</span>
    </button>
    {open && <div ref={panel} className="feature-menu" id={id} role="group" aria-label="Scene features"
      onKeyDown={escape}>
      <header>Scene features<button type="button" disabled={!hidden.length}
        onClick={() => change(items, true)}>Show all</button></header>
      {status && <div role="status">{status}</div>}
      {Array.from(groups, group => {
        const members = items.filter(f => f.group === group);
        const count = members.filter(f => !hidden.includes(f)).length;
        return <section key={group ?? ""}>
          {group && <label className="feature-group"><input type="checkbox"
            ref={el => { if (el) el.indeterminate = count > 0 && count < members.length; }}
            checked={count === members.length} onChange={e => change(members, e.target.checked)} />
            {group}</label>}
          {members.map(f => <label key={f.id}>
            <input type="checkbox" checked={!hidden.includes(f)} data-feature={f.id}
              onChange={e => change([f], e.target.checked)} />
            <span>{f.label}{f.note && <small>{f.note}</small>}</span>
          </label>)}
        </section>;
      })}
    </div>}
  </>;
}
