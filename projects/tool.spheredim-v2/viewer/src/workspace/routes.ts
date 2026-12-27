import { useSyncExternalStore } from "react";
import type { LayoutSpec } from "./context";
import type { Selection } from "../model/types";

export function tabKeys(tabs: { root?: LayoutSpec; title?: string }[]) {
  const taken = new Set<string>();
  return tabs.map((tab) => {
    const base =
      tab.root?.panel?.id ||
      tab.title?.toLowerCase().replace(/\s+/g, "-") ||
      "tab";
    let key = base;
    for (let i = 2; taken.has(key); i++) key = base + "-" + i;
    taken.add(key);
    return key;
  });
}
function subscribe(listener: () => void) {
  window.addEventListener("popstate", listener);
  window.addEventListener("workspacechange", listener);
  return () => {
    window.removeEventListener("popstate", listener);
    window.removeEventListener("workspacechange", listener);
  };
}
export function useRoute() {
  const search = useSyncExternalStore(
    subscribe,
    () => window.location.search,
    () => "",
  );
  return new URLSearchParams(search);
}
export function navigate(params: URLSearchParams, replace = false) {
  const url = new URL(location.href);
  url.search = params.toString();
  if (url.href === location.href) return;
  if (replace) history.replaceState(history.state, "", url);
  else history.pushState(history.state, "", url);
  window.dispatchEvent(new Event("workspacechange"));
}
export function tabRoute(current: URLSearchParams, tab: string) {
  const route = new URLSearchParams(current);
  route.set("tab", tab);
  for (const k of [
    "splat",
    "mesh",
    "points",
    "hidden",
    "tint",
    "size",
    "panel",
    "camera",
    "up",
    "asset",
    "port",
    "side",
    "backTab",
  ])
    route.delete(k);
  return route;
}
export function selectionRoute(current: URLSearchParams, s: Selection) {
  const route = new URLSearchParams(current);
  for (const k of ["node", "graph", "revision", "checkpoint"]) route.delete(k);
  if (s.kind === "checkpoint") route.set("checkpoint", s.id);
  else {
    route.set("node", s.id);
    route.set("graph", s.graph);
    route.set("revision", s.revision);
  }
  return route;
}
export function routeSelection(route: URLSearchParams): Selection | undefined {
  const node = route.get("node"),
    graph = route.get("graph"),
    revision = route.get("revision");
  if (node && graph && revision)
    return { kind: "node", id: node, graph, revision };
  const id = route.get("checkpoint");
  if (id) return { kind: "checkpoint", id };
}
