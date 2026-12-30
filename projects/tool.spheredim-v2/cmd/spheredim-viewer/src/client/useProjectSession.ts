import { useEffect, useState } from "react";
import type { Project, Attempt, Selection } from "../model/types";
import { readProject, readAttempts } from "./api";
export function useProjectSession(pollMs = 3000) {
  const [project, setProject] = useState<Project | null>(null),
    [attempts, setAttempts] = useState<Attempt[]>([]),
    [selection, setSelection] = useState<Selection | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    let projectSignature = "";
    async function poll() {
      try {
        const [p, a] = await Promise.all([
          readProject(controller.signal),
          readAttempts(controller.signal),
        ]);
        if (controller.signal.aborted) return;
        const nextSignature = JSON.stringify(p);
        if (projectSignature !== nextSignature) {
          projectSignature = nextSignature;
          setProject(p);
        }
        setAttempts(a);
        setError("");
        setSelection(
          (s) =>
            s ||
            (p.preferredCheckpointId || p.checkpoints?.[0]?.id
              ? {
                  kind: "checkpoint",
                  id: p.preferredCheckpointId || p.checkpoints![0].id,
                }
              : null),
        );
      } catch (e) {
        if (!controller.signal.aborted) setError(String(e));
      } finally {
        if (!controller.signal.aborted && pollMs > 0)
          timer = window.setTimeout(poll, pollMs);
      }
    }
    poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [pollMs]);
  return {
    project,
    attempts,
    selection,
    setSelection,
    error,
  };
}
