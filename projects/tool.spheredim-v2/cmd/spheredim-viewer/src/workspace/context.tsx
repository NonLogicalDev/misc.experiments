import { resolveCheckpoint } from "../model/checkpoints";
import React, { createContext, useContext } from "react";
import type {
  Attempt,
  Checkpoint,
  Extension,
  Media,
  Project,
  Resource,
  Selection,
} from "../model/types";
import { canonicalType } from "../model/registry";
import type { ChannelLink } from "./channels";
export type PanelSpec = {
  id?: string;
  checkpointId?: string;
  // Local previews and terminal viewer nodes bind only these named artifacts.
  inputs?: Record<string, string>;
  missing?: string[];
  preview?: boolean;
  hint?: Media;
  component?: Extension;
};
export type LayoutSpec = {
  panel?: PanelSpec;
  split?: {
    vertical?: boolean;
    fraction?: number;
    first?: LayoutSpec;
    second?: LayoutSpec;
  };
};
export type WorkspaceSpec = {
  links?: ChannelLink[];
  windows?: {
    id?: string;
    tabs?: {
      title?: string;
      root?: LayoutSpec;
      group?: string;
      initial?: boolean;
    }[];
  }[];
};
export interface PanelContext {
  project: Project;
  workspace?: WorkspaceSpec;
  attempts: Attempt[];
  selection: Selection | null;
  selectedCheckpoint?: Checkpoint;
  selectedAttempt?: Attempt;
  inspector: React.ReactNode;
  checkpointList: React.ReactNode;
  renderHistory?: (
    graph: Resource,
    revisions: Resource[],
    running: Set<string>,
  ) => React.ReactNode;
  renderGraph: (resource: Resource) => React.ReactNode;
}
const ViewerContext = createContext<PanelContext | null>(null);
export function WorkspaceProvider({
  value,
  children,
}: {
  value: PanelContext;
  children: React.ReactNode;
}) {
  return (
    <ViewerContext.Provider value={value}>{children}</ViewerContext.Provider>
  );
}
export function useViewer(): PanelContext {
  const context = useContext(ViewerContext);
  if (!context) throw new Error("useViewer must be used inside a workspace");
  return context;
}
export interface PanelProps {
  panel: PanelSpec;
  context: PanelContext;
}
export type PanelComponent = React.ComponentType<PanelProps>;
/** Applications can register additional versioned protobuf panel types here. */
export const panelRegistry = new Map<string, PanelComponent>();
export function registerPanel(
  typeUrl: string,
  component: PanelComponent,
): void {
  const name = canonicalType(typeUrl);
  if (!name) throw new Error("Panel type must have a canonical protobuf name");
  panelRegistry.set(name, component);
}

export function checkpointFor(
  panel: PanelSpec,
  context: PanelContext,
): Checkpoint | undefined {
  if (panel.inputs)
    return { id: panel.checkpointId ?? panel.id ?? "preview", outputs: panel.inputs };
  return resolveCheckpoint(
    context.project,
    panel.checkpointId
      ? context.project.checkpoints?.find((c) => c.id === panel.checkpointId)
      : context.selectedCheckpoint,
  );
}
