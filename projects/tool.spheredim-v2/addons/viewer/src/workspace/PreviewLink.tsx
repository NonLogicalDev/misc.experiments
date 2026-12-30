import type { ReactNode } from "react";
import type { Selection } from "../model/types";
import { navigate, selectionRoute, tabRoute, useRoute } from "./routes";

export function PreviewLink({
  id,
  port,
  side,
  selection,
  children,
  className,
}: {
  id: string;
  port: string;
  side?: "input" | "output";
  selection?: Selection;
  children: ReactNode;
  className?: string;
}) {
  const current = useRoute();
  const dest = tabRoute(
    selection ? selectionRoute(current, selection) : current,
    "preview",
  );
  dest.set("asset", id);
  dest.set("port", port);
  if (side) dest.set("side", side);
  if (current.has("tab")) dest.set("backTab", current.get("tab")!);
  return (
    <a
      href={"?" + dest}
      className={className}
      title={"Inspect " + id}
      aria-label={side ? "Preview " + side + " " + port : port}
      onClick={(e) => {
        if (e.button !== 0 || e.altKey || e.ctrlKey || e.shiftKey || e.metaKey)
          return;
        e.preventDefault();
        navigate(dest);
      }}
    >
      {children}
    </a>
  );
}
