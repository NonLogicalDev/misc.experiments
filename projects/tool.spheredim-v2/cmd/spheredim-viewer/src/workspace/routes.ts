import { useSyncExternalStore } from "react";
import type { LayoutSpec } from "./context";
import type { Project, Selection } from "../model/types";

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

export const artifactPanelId = (id: string) => "asset-" + id;

// A saved panel may itself be called "preview". Only links with an explicit
// artifact address the temporary viewer, leaving saved model URLs untouched.
export function selectedTab(
  tabs: {
    root?: LayoutSpec;
    title?: string;
    initial?: boolean;
    group?: string;
  }[],
  route: URLSearchParams,
) {
  const keys = tabKeys(tabs);
  const tab = route.get("tab");
  const asset = tab === "preview" ? route.get("asset") : null;
  const requested = asset
    ? tabs.findIndex(
        (t) =>
          t.group === "temporary" &&
          t.root?.panel?.id === artifactPanelId(asset),
      )
    : keys.indexOf(tab ?? "");
  const index =
    requested >= 0
      ? requested
      : Math.max(
          0,
          tabs.findIndex((t) => t.initial),
        );
  return { keys, index };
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
    "dots",
    "omit",
    "mesh",
    "scene",
    "stage",
    "points",
    "hidden",
    "tint",
    "size",
    "shape",
    "panel",
    "camera",
    "pose",
    "track",
    "follow",
    "lens",
    "up",
    "member",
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

// A saved composition selects both the viewer revision and the layout file.
// A leftover node or resource URL must not replace either on reload.
export function compositionRoute(route: URLSearchParams, project: Project | null) {
  const id = route.get("checkpoint");
  if (!id || !route.get("tab")?.startsWith("node-") ||
      !project?.checkpoints?.some((cp) => cp.id === id && cp.composed))
    return route;
  const conflicts = ["node", "graph", "revision", "stage", "asset", "port", "side"];
  if (!conflicts.some((key) => route.has(key))) return route;
  const clean = new URLSearchParams(route);
  for (const key of conflicts) clean.delete(key);
  return clean;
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
