import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import { logUrl } from "../client/api";
import { contentRange, parseLog, type LogLine } from "./log-parser";
import "./log.css";
const CHUNK = 65536;
function Line({ line }: { line: LogLine }) {
  return (
    <div className="log-line">
      {line.time && <time dateTime={line.time}>{line.time}</time>}
      <span>{line.text || "\u00a0"}</span>
    </div>
  );
}

export function LogTail({ id, running }: { id: string; running: boolean }) {
  const url = logUrl(id),
    scroll = useRef<HTMLDivElement>(null),
    follow = useRef(true),
    busy = useRef(false);
  const runningRef = useRef(running);
  runningRef.current = running;
  const requestController = useRef<AbortController | null>(null);
  const activeUrl = useRef("");
  const bytes = useRef(new Uint8Array()),
    start = useRef(0),
    end = useRef(0),
    total = useRef(0);
  const preserve = useRef<{ height: number; top: number } | null>(null);
  const [text, setText] = useState(""),
    [message, setMessage] = useState("Loading log…"),
    [hasEarlier, setHasEarlier] = useState(false),
    [following, setFollowing] = useState(true),
    [loadingEarlier, setLoadingEarlier] = useState(false);
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  const sections = useMemo(() => parseLog(text), [text]);
  const read = async (
    signal: AbortSignal,
    mode: "initial" | "append" | "earlier",
  ) => {
    if (busy.current) return;
    busy.current = true;
    if (mode === "earlier") setLoadingEarlier(true);
    try {
      const range =
        mode === "initial"
          ? `bytes=-${CHUNK}`
          : mode === "append"
            ? `bytes=${end.current}-`
            : `bytes=${Math.max(0, start.current - CHUNK)}-${start.current - 1}`;
      const response = await fetch(url, {
        headers: { Range: range },
        signal,
        cache: "no-store",
      });
      if (response.status === 416 && mode === "append") return;
      if (response.status === 404 || response.status === 416) {
        setMessage(
          runningRef.current ? "Waiting for output…" : "No log output.",
        );
        return;
      }
      if (!response.ok) throw Error(`HTTP ${response.status}`);
      const chunk = new Uint8Array(await response.arrayBuffer());
      if (signal.aborted) return;
      const rangeInfo = contentRange(response.headers.get("Content-Range"));
      if (response.status === 206 && !rangeInfo)
        throw Error("Invalid log range");
      if (mode === "earlier" && response.status !== 206)
        throw Error("Earlier ranges unavailable");
      if (
        mode === "earlier" &&
        rangeInfo &&
        rangeInfo.end + 1 !== start.current
      )
        throw Error("Log changed while reading earlier output");
      if (mode === "append" && rangeInfo && rangeInfo.start !== end.current)
        throw Error("Log changed while following output");
      if (mode === "earlier") {
        const skip = rangeInfo!.start > 0 ? chunk.indexOf(10) + 1 : 0;
        if (scroll.current)
          preserve.current = {
            height: scroll.current.scrollHeight,
            top: scroll.current.scrollTop,
          };
        const part = chunk.subarray(skip),
          joined = new Uint8Array(part.length + bytes.current.length);
        joined.set(part);
        joined.set(bytes.current, part.length);
        bytes.current = joined;
        start.current = rangeInfo!.start + skip;
      } else if (mode === "append" && response.status === 206) {
        const joined = new Uint8Array(bytes.current.length + chunk.length);
        joined.set(bytes.current);
        joined.set(chunk, bytes.current.length);
        bytes.current = joined;
        end.current = rangeInfo!.end + 1;
        total.current = rangeInfo!.total;
      } else {
        const first = rangeInfo?.start || 0;
        const skip = first > 0 ? chunk.indexOf(10) + 1 : 0;
        bytes.current = chunk.slice(skip);
        start.current = first + skip;
        end.current = rangeInfo ? rangeInfo.end + 1 : chunk.length;
        total.current = rangeInfo?.total ?? chunk.length;
      }
      setText(new TextDecoder().decode(bytes.current));
      setHasEarlier(start.current > 0);
      setMessage(bytes.current.length ? "" : "No log output.");
    } catch (error) {
      if (!signal.aborted) setMessage("Log unavailable · " + String(error));
    } finally {
      if (!signal.aborted) {
        busy.current = false;
        if (mode === "earlier") setLoadingEarlier(false);
      }
    }
  };
  const readRef = useRef(read);
  readRef.current = read;
  useEffect(() => {
    const controller = new AbortController();
    requestController.current = controller;
    let timer: number;
    busy.current = false;
    setLoadingEarlier(false);
    if (activeUrl.current !== url) {
      activeUrl.current = url;
      bytes.current = new Uint8Array();
      start.current = end.current = total.current = 0;
      follow.current = true;
      setFollowing(true);
      setText("");
      setMessage("Loading log…");
      setOverrides({});
    }
    async function poll() {
      await readRef.current(
        controller.signal,
        end.current ? "append" : "initial",
      );
      if (runningRef.current && !controller.signal.aborted)
        timer = window.setTimeout(poll, 2000);
    }
    poll();
    return () => {
      controller.abort();
      if (requestController.current === controller)
        requestController.current = null;
      window.clearTimeout(timer);
    };
  }, [url, running]);
  useLayoutEffect(() => {
    const el = scroll.current;
    if (!el) return;
    if (preserve.current) {
      el.scrollTop =
        preserve.current.top + (el.scrollHeight - preserve.current.height);
      preserve.current = null;
    } else if (follow.current) el.scrollTop = el.scrollHeight;
  }, [text]);
  return (
    <div className="log-tail">
      <div className="log-header">
        <strong>Log</strong>
        <div>
          {hasEarlier && (
            <button
              type="button"
              disabled={loadingEarlier}
              onClick={() => {
                if (requestController.current)
                  readRef.current(requestController.current.signal, "earlier");
              }}
            >
              {loadingEarlier ? "Loading…" : "Load earlier"}
            </button>
          )}
          {running && (
            <label>
              <input
                type="checkbox"
                checked={following}
                onChange={(event) => {
                  follow.current = event.target.checked;
                  setFollowing(event.target.checked);
                  if (follow.current && scroll.current)
                    scroll.current.scrollTop = scroll.current.scrollHeight;
                }}
              />{" "}
              Follow
            </label>
          )}
          <a href={url} download>
            Download log
          </a>
        </div>
      </div>
      <div
        className="log-scroll"
        ref={scroll}
        tabIndex={0}
        aria-label="Log output"
        onScroll={(event) => {
          const el = event.currentTarget;
          const atBottom =
            el.scrollHeight - el.clientHeight - el.scrollTop < 12;
          if (follow.current && !atBottom) {
            follow.current = false;
            setFollowing(false);
          }
        }}
      >
        {message && <div className="log-message">{message}</div>}
        {text &&
          sections.map((section, i) => {
            const expanded =
              overrides[section.id] ??
              (section.kind === "expanded" ||
                (section.kind === "normal" && i === sections.length - 1));
            return section.title ? (
              <section key={section.id} className="log-section">
                <button
                  className="log-section-header"
                  aria-expanded={expanded}
                  onClick={() => {
                    if (running) {
                      follow.current = false;
                      setFollowing(false);
                    }
                    setOverrides((old) => ({
                      ...old,
                      [section.id]: !expanded,
                    }));
                  }}
                >
                  <ChevronRight className="log-chevron" size={12} />
                  <strong>{section.title}</strong>
                  {section.time && (
                    <time dateTime={section.time} title={section.time}>
                      {section.time}
                    </time>
                  )}
                  <small>
                    {section.lines.length}{" "}
                    {section.lines.length === 1 ? "line" : "lines"}
                  </small>
                </button>
                {expanded &&
                  section.lines.map((line, n) => <Line key={n} line={line} />)}
              </section>
            ) : (
              <section key={section.id}>
                {section.lines.map((line, n) => (
                  <Line key={n} line={line} />
                ))}
              </section>
            );
          })}
      </div>
    </div>
  );
}
