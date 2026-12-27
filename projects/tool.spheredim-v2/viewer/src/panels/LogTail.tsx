import { logUrl } from "../client/api";
import { useEffect, useRef, useState } from "react";
import "./activity.css";
export function LogTail({ id, running }: { id: string; running: boolean }) {
  const [text, setText] = useState("");
  const [message, setMessage] = useState("Loading log…");
  const log = useRef<HTMLPreElement>(null);
  const follow = useRef(true);
  const url = logUrl(id);

  useEffect(() => {
    const abort = new AbortController();
    let timer: number;
    async function readTail() {
      try {
        const response = await fetch(url, {
          headers: { Range: "bytes=-16384" },
          signal: abort.signal,
          cache: "no-store",
        });
        if (response.status === 404 || response.status === 416) {
          setMessage(running ? "Waiting for output…" : "No log output.");
          return;
        }
        if (!response.ok) throw Error("HTTP " + response.status);
        const body = await response.text();
        if (abort.signal.aborted) return;
        const partial = /^bytes [1-9]/.test(
          response.headers.get("Content-Range") || "",
        );
        const tail = partial
          ? body.slice(body.indexOf("\n") + 1) || body
          : body;
        setText(tail.trimEnd());
        setMessage(tail.trim() ? "" : "No log output.");
      } catch (error) {
        if (!abort.signal.aborted)
          setMessage("Log unavailable · " + String(error));
      } finally {
        if (running && !abort.signal.aborted)
          timer = window.setTimeout(readTail, 2000);
      }
    }
    readTail();
    return () => {
      abort.abort();
      window.clearTimeout(timer);
    };
  }, [url, running]);

  useEffect(() => {
    if (follow.current && log.current)
      log.current.scrollTop = log.current.scrollHeight;
  }, [text]);

  return (
    <div className="activity-log">
      <div>
        <strong>Log tail</strong>
        <a href={url} target="_blank" rel="noreferrer">
          Full log ↗
        </a>
      </div>
      <pre
        ref={log}
        tabIndex={0}
        aria-label="Recent log output"
        onScroll={({ currentTarget: el }) => {
          follow.current =
            el.scrollHeight - el.clientHeight - el.scrollTop < 12;
        }}
      >
        {message || text}
      </pre>
    </div>
  );
}
