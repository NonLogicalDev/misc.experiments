import { useEffect, useState } from "react";
import type { Attempt } from "../model/types";

const clock = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

// Older local workers named each attempt directory at the start of execution.
// Only recognize that precise format. An arbitrary worker ID carries no timing.
function startTime(job: Attempt) {
  if (job.started_at) return Date.parse(job.started_at);
  const old = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)\.(\d{3})\d{6}Z-\d+$/.exec(job.id);
  if (!old) return NaN;
  const [, year, month, day, hour, minute, second, milli] = old;
  return Date.parse(`${year}-${month}-${day}T${hour}:${minute}:${second}.${milli}Z`);
}

function duration(ms: number) {
  if (ms < 1000) return ms ? ms + " ms" : "<1 ms";
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  return (hours ? hours + "h " : "") + (minutes ? minutes % 60 + "m " : "") + seconds % 60 + "s";
}

function LiveTime({ start, showLabel }: { start: number; showLabel?: boolean }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - start) / 1000));
  const label = seconds ? duration(seconds * 1000) : "0s";
  return (
    <time className="job-elapsed" dateTime={`PT${seconds}S`} aria-label={`Elapsed ${label}`}
      title={`Started ${new Date(start).toLocaleString()}`}>{showLabel && "Elapsed "}{label}</time>
  );
}

export function Elapsed({ job }: { job: Attempt }) {
  if (job.status !== "running") return null;
  const start = startTime(job);
  return Number.isFinite(start) ? <LiveTime start={start} /> : null;
}

export function JobTime({ job }: { job: Attempt }) {
  const start = startTime(job);
  const end = Date.parse(job.updated_at ?? "");
  const terminal = ["complete", "completed", "succeeded", "failed", "error", "canceled", "cancelled"].includes(job.status);
  const known = Number.isFinite(start) && (terminal || job.status === "running");
  const date = new Date(known ? start : end);
  if (!Number.isFinite(date.getTime())) return null;
  const prefix = known ? "Started" : "Updated";
  const today = date.toDateString() === new Date().toDateString();
  const finished = known && terminal && end >= start;
  return (
    <span className="job-time">
      <time dateTime={date.toISOString()} title={prefix + " " + date.toLocaleString()}>
        {prefix} {!today && date.toLocaleDateString() + " "}{clock.format(date)}
      </time>
      {finished && (
        <time dateTime={`PT${(end - start) / 1000}S`} title={"Finished " + new Date(end).toLocaleString()}>
          Ran {duration(end - start)}
        </time>
      )}
      {known && job.status === "running" && <LiveTime start={start} showLabel />}
    </span>
  );
}
