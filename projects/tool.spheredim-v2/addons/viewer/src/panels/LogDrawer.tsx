import { useState } from "react";
import { ChevronDown, ChevronUp, Terminal } from "lucide-react";
import { nodeTitle, Progress, type Job } from "./ActivityPanel";
import { LogTail } from "./LogTail";
import type { PanelContext } from "../workspace";
export function LogDrawer({
  job,
  context,
}: {
  job?: Job;
  context: PanelContext;
}) {
  const { attempts, project } = context;
  const [open, setOpen] = useState(false);
  const [choice, choose] = useState<{ source?: string; id: string }>();
  const [height, setHeight] = useState(32);
  const selected =
    (choice?.source === job?.id && attempts.find((a) => a.id === choice?.id)) ||
    job;
  const live = attempts.filter((a) => a.status === "running");
  const resize = (v: number) => setHeight(Math.min(75, Math.max(16, v)));
  return (
    <section
      className="console"
      style={open ? { height: height + "dvh" } : undefined}
    >
      {open && (
        <div
          role="separator"
          className="log-grip"
          aria-orientation="horizontal"
          aria-label="Resize logs"
          tabIndex={0}
          aria-valuenow={Math.round(height)}
          aria-valuemin={16}
          aria-valuemax={75}
          onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId))
              resize(100 * (1 - e.clientY / window.innerHeight));
          }}
          onKeyDown={(e) => {
            if (["ArrowUp", "ArrowDown"].includes(e.key)) {
              e.preventDefault();
              resize(height + (e.key === "ArrowUp" ? 4 : -4));
            }
          }}
        />
      )}
      <div className="console-bar">
        <button onClick={() => setOpen(!open)} aria-expanded={open}>
          <Terminal size={14} />
          Logs{open ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
        </button>
        {open ? (
          <select
            value={selected?.id || ""}
            aria-label="Log source"
            onChange={(e) => choose({ source: job?.id, id: e.target.value })}
          >
            {!job && <option value="">Choose a job</option>}
            {attempts.map((a) => (
              <option key={a.id} value={a.id}>
                {nodeTitle(project, a)} · {a.status} · {a.id}
              </option>
            ))}
          </select>
        ) : (
          job && <span className="job-name">{nodeTitle(project, job)}</span>
        )}
        {(open ? selected : job) && (
          <span
            data-status={(open ? selected : job)?.status}
            className="job-state"
          >
            {(open ? selected : job)?.status}
          </span>
        )}
        {live.length > 0 && (
          <span className="live-job">
            {live.length} running · {nodeTitle(project, live[0])}
            <Progress progress={(live[0] as Job).progress} />
          </span>
        )}
      </div>
      {open &&
        (selected ? (
          <LogTail
            key={selected.id}
            id={selected.id}
            running={selected.status === "running"}
          />
        ) : (
          <div className="empty">No job recorded for this selection.</div>
        ))}
    </section>
  );
}
